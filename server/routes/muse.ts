import { createHash } from 'node:crypto';
import { Router } from 'express';
import { all, get, run } from '../db.ts';
import { autoKickBlock, spawnScanKick } from '../services/museKick.ts';
import { newMcpKey } from '../services/bootstrap.ts';
import { buildConnectorSkill } from '../services/museSkill.ts';
import { activePauses, clearLoginNeeded, lastCallOf, loginNeeded, createCustomTask, listWorkflows, planTasks, runLimits, taskForMuse, WORKFLOWS, type TaskRow } from '../services/museTasks.ts';
import { accountOfWs, accountWsIds, connectorUrlOf, json, updateAccount, type MuseAccount } from '../services/museAccounts.ts';
import { getSettings, saveSettings } from '../services/settings.ts';
import { userOf } from '../services/auth.ts';
import { analysisStatus, kickAnalysis, planAnalysis } from '../services/analysis.ts';
import { ws } from '../services/workspace.ts';
import { parseJson } from '../util.ts';
import { h } from './h.ts';

export const muse = Router();

/** Khoảng chờ tối thiểu (giờ) mà quyền Biên tập được đặt. Quản trị viên không bị giới hạn. */
export const EDITOR_MIN_HOURS: Record<string, number> = { daily_scan: 12, ad_library: 12, refresh_metrics: 12, story_capture: 6 };
const bad = (msg: string, status = 400) => Object.assign(new Error(msg), { status });

/** Tài khoản Agent của workspace đang xem; chưa gán thì báo lỗi rõ ràng. */
function acc(): MuseAccount {
  const a = accountOfWs();
  if (!a) throw bad('Workspace này chưa gán tài khoản Agent. Vận hành gán ở trang Khách hàng.');
  return a;
}
const counts = () => all('SELECT status, COUNT(*) n FROM muse_tasks WHERE workspace_id = @w GROUP BY status', { w: ws() });

muse.get('/muse/status', h((req, res) => {
  const s = getSettings();
  const a = accountOfWs();
  const last = a ? lastCallOf(a.id) : null;
  const calls24 = a ? get<{ n: number }>("SELECT COUNT(*) n FROM muse_calls WHERE at >= datetime('now', '-1 day') AND (account_id = @a OR (account_id IS NULL AND @a = 1))", { a: a.id })!.n : 0;
  const base = {
    account: a ? { id: a.id, name: a.name } : null,
    poll_hours: Number(a?.poll_hours || 3),
    last_call: last ? { at: last } : null,
    calls_24h: calls24,
    counts: counts(),
    paused: activePauses(a),
    run_budget: runLimits(a).budget,
    backfills_per_run: runLimits(a).backfills,
    login_needed: loginNeeded(a),
    // Radar tự gọi Agent khi có việc chờ mà Agent rảnh: bật/tắt, lần gần nhất, lý do đang chưa gọi.
    auto_kick: a ? { on: !!a.auto_kick, last_at: a.auto_kick_at ? a.auto_kick_at.replace('T', ' ').slice(0, 19) : null, wait: autoKickBlock(a) } : null,
  };
  // Biên tập chỉ thấy phần hàng đợi: bỏ địa chỉ connector, khoá, link chat và nhắc cập nhật kết nối.
  if (userOf(req).role !== 'admin' || !a) {
    res.json(base);
    return;
  }
  res.json({
    ...base,
    last_call: get('SELECT * FROM muse_calls WHERE account_id = @a OR (account_id IS NULL AND @a = 1) ORDER BY id DESC LIMIT 1', { a: a.id }) ?? null,
    public_base_url: s.public_base_url,
    connector_url: connectorUrlOf(a),
    connector_base: s.public_base_url ? `${s.public_base_url.replace(/\/+$/, '')}/mcp` : null,
    api_key: a.mcp_key,
    local_url: `http://127.0.0.1:${process.env.API_PORT ?? 8787}/mcp/${a.mcp_key}`,
    sync: museSync(a),
    analysis_engine: s.analysis_engine,
    analysis_chat_url: a.analysis_chat_url,
  });
}));

/**
 * "Gọi Agent làm ngay": nhắn vào chat Agent (qua hồ sơ InviBrowser của tài khoản) bảo chạy task Radar luôn,
 * không đợi lịch. Tính là bắt đầu một lượt mới. Chống bấm liên tục: tối thiểu 10 phút giữa hai lần.
 */
muse.post('/muse/kick', h((_req, res) => {
  const a = acc();
  const wait = 10 * 60_000 - (Date.now() - (Date.parse(a.kick_at || '') || 0));
  if (wait > 0) throw bad(`Vừa gọi Agent rồi. Đợi thêm ${Math.ceil(wait / 60_000)} phút nữa hãy gọi lại.`);
  const ids = accountWsIds(a.id);
  const pending = get<{ n: number }>(`SELECT COUNT(*) n FROM muse_tasks WHERE status = 'pending' AND workspace_id IN (${ids.length ? ids.join(',') : '0'})`)!.n;
  if (!pending) throw bad('Không có việc nào đang chờ, không cần gọi Agent.');
  const analysisKick = Date.parse(a.analysis_kick_at || '') || 0;
  if (Date.now() - analysisKick < 3 * 60_000) throw bad('Radar vừa gọi chat phân tích, hồ sơ Agent đang bận. Đợi vài phút rồi gọi lại.');
  if (Date.now() - (Date.parse(a.auto_kick_at || '') || 0) < 5 * 60_000) throw bad('Radar vừa tự gọi Agent vào làm. Đợi vài phút xem Agent nhận việc chưa.');
  updateAccount(a.id, { kick_at: new Date().toISOString() });
  spawnScanKick(a);
  res.json({ message: `Đã nhắn Agent vào làm ngay (${pending} việc đang chờ). Agent thường nhận việc trong 1–2 phút; trang này tự cập nhật.` });
}));

muse.post('/muse/login-ok', (_req, res) => {
  clearLoginNeeded();
  res.json({ ok: true });
});

/** Những gì cần cập nhật lại trong tài khoản Agent so với lần xác nhận gần nhất. */
export function currentSync(a: MuseAccount) {
  const s = getSettings();
  return {
    skill: createHash('sha1').update(buildConnectorSkill(a.poll_hours)).digest('hex').slice(0, 12),
    connector_base: s.public_base_url ? `${s.public_base_url.replace(/\/+$/, '')}/mcp` : '',
    key: createHash('sha1').update(a.mcp_key || '').digest('hex').slice(0, 12),
  };
}
export function museSync(a: MuseAccount): { needs: Array<'skill' | 'url' | 'key'>; poll_hours: number } {
  const cur = currentSync(a);
  let saved = json<Partial<typeof cur>>(a.synced, {});
  if (!saved.skill) {
    // Tài khoản mới: coi địa chỉ và khoá hiện tại là đã khớp, còn skill thì cần cài.
    saved = { ...cur, skill: 'legacy' };
    updateAccount(a.id, { synced: saved });
  }
  const needs: Array<'skill' | 'url' | 'key'> = [];
  if (saved.skill !== cur.skill) needs.push('skill');
  if (saved.connector_base !== cur.connector_base) needs.push('url');
  if (saved.key !== cur.key) needs.push('key');
  return { needs, poll_hours: Number(a.poll_hours || 3) };
}

muse.post('/muse/synced', h((_req, res) => {
  const a = acc();
  updateAccount(a.id, { synced: currentSync(a) });
  res.json({ ok: true });
}));

// ---------- phân tích bằng chat Agent riêng ----------
muse.get('/analysis', (_req, res) => res.json(analysisStatus()));
muse.post('/analysis/kick', (_req, res) => res.json({ message: kickAnalysis(accountOfWs(), true) }));
muse.post('/analysis/plan', (_req, res) => res.json({ message: `Chia ${planAnalysis()} việc phân tích mới.` }));

export const museChatUrl = (v: unknown): string => {
  const u = String(v ?? '').trim();
  if (u && !/^https:\/\/(www\.)?muse\.ai\//.test(u)) throw bad('Link chat không hợp lệ: mở chat của agent rồi chép địa chỉ trên thanh trình duyệt.');
  return u;
};

muse.put('/muse/settings', h((req, res) => {
  const b = req.body as { public_base_url?: string; muse_poll_hours?: number; muse_backfills_per_run?: number; analysis_engine?: string; muse_analysis_chat_url?: string };
  // Cấu hình chung của Radar.
  if (b.analysis_engine !== undefined) saveSettings({ analysis_engine: b.analysis_engine === 'llm' ? 'llm' : 'muse' });
  if (b.public_base_url !== undefined) {
    const u = String(b.public_base_url).trim().replace(/\/+$/, '');
    if (u && !/^https:\/\/[^\s/]+/.test(u)) throw bad('Địa chỉ công khai phải bắt đầu bằng https://');
    saveSettings({ public_base_url: u });
  }
  // Cấu hình của tài khoản Agent gán cho workspace đang xem.
  const patch: Record<string, unknown> = {};
  if (b.muse_analysis_chat_url !== undefined) patch.analysis_chat_url = museChatUrl(b.muse_analysis_chat_url) || null;
  if (b.muse_backfills_per_run !== undefined) patch.backfills_per_run = Math.min(3, Math.max(1, Math.round(Number(b.muse_backfills_per_run) || 1)));
  if (b.muse_poll_hours !== undefined) patch.poll_hours = Math.max(1, Math.min(24, Number(b.muse_poll_hours) || 3));
  if (Object.keys(patch).length) updateAccount(acc().id, patch);
  res.json({ ok: true });
}));

muse.post('/muse/rotate-key', h((_req, res) => {
  const a = acc();
  updateAccount(a.id, { mcp_key: newMcpKey() });
  res.json({ connector_url: connectorUrlOf(accountOfWs()!) });
}));

muse.get('/muse/skill', h((_req, res) => res.json({ text: buildConnectorSkill(acc().poll_hours) })));

// ---------- workflow (lịch riêng từng workspace) ----------
muse.get('/muse/workflows', (_req, res) => res.json(listWorkflows()));

muse.patch('/muse/workflows/:key', h((req, res) => {
  const key = req.params.key;
  if (!(key in WORKFLOWS)) throw bad('Không có workflow này', 404);
  const b = req.body as { enabled?: boolean; interval_hours?: number; params?: Record<string, unknown> };
  const cur = get<{ enabled: number; interval_hours: number; params: string | null }>('SELECT * FROM ws_workflows WHERE key = @key AND workspace_id = @w', { key, w: ws() });
  if (!cur) throw bad('Không có workflow này', 404);
  const hours = b.interval_hours === undefined ? cur.interval_hours : Number(b.interval_hours);
  if (key !== 'backfill' && (!Number.isFinite(hours) || hours < 1 || hours > 24 * 14)) throw bad('Khoảng chờ phải từ 1 giờ tới 14 ngày');
  // Biên tập không được dồn lịch quá dày (dễ bị nền tảng chặn tài khoản xem, tốn hạn mức agent).
  const min = EDITOR_MIN_HOURS[key];
  if (userOf(req).role !== 'admin' && min && hours < min && hours !== cur.interval_hours) throw bad(`Quyền Biên tập chỉ đặt được tối thiểu ${min} giờ cho việc này. Muốn dày hơn, nhờ bên vận hành.`);
  run('UPDATE ws_workflows SET enabled = @e, interval_hours = @h, params = @p WHERE key = @key AND workspace_id = @w', {
    key, w: ws(), e: b.enabled ?? !!cur.enabled, h: hours, p: b.params ?? parseJson(cur.params, null),
  });
  res.json(listWorkflows().find((w) => w.key === key));
}));

muse.post('/muse/plan', (_req, res) => res.json({ message: planTasks() }));

// ---------- hàng đợi ----------
muse.get('/muse/tasks', (req, res) => {
  const status = String(req.query.status ?? '');
  const rows = all<TaskRow & { competitor_name: string | null; competitor_color: string | null }>(`
    SELECT t.*, c.name competitor_name, c.color competitor_color FROM muse_tasks t LEFT JOIN competitors c ON c.id = t.competitor_id
    WHERE t.workspace_id = @w ${/^[a-z]+$/.test(status) ? `AND t.status = '${status}'` : ''} ORDER BY t.id DESC LIMIT 200`, { w: ws() });
  res.json(rows.map((r) => ({ ...r, payload: parseJson(r.payload, {}), result: parseJson(r.result, null), preview: taskForMuse(r) })));
});

muse.post('/muse/tasks', h((req, res) => {
  const b = req.body as { competitor_id?: number | null; request?: string };
  if (!b.request?.trim()) throw bad('Viết yêu cầu cho Agent');
  res.json({ id: createCustomTask(b.competitor_id ?? null, b.request.trim()) });
}));

muse.post('/muse/tasks/:id/cancel', (req, res) => {
  run("UPDATE muse_tasks SET status = 'cancelled' WHERE id = @id AND workspace_id = @w AND status IN ('pending', 'claimed')", { id: Number(req.params.id), w: ws() });
  res.json({ ok: true });
});

muse.post('/muse/tasks/:id/retry', (req, res) => {
  run("UPDATE muse_tasks SET status = 'pending', attempts = 0, error = NULL, claimed_at = NULL, finished_at = NULL WHERE id = @id AND workspace_id = @w", { id: Number(req.params.id), w: ws() });
  res.json({ ok: true });
});

/** Tự gọi thử connector của một tài khoản qua địa chỉ nội bộ và địa chỉ công khai. */
export async function selfTest(a: MuseAccount) {
  const s = getSettings();
  const url = `http://127.0.0.1:${process.env.API_PORT ?? 8787}/mcp/${a.mcp_key}`;
  const call = async (body: unknown) => {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify(body) });
    return r.json() as Promise<{ result?: { tools?: Array<{ name: string }>; serverInfo?: { name: string } }; error?: { message: string } }>;
  };
  const init = await call({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'radar-self-test' } } });
  const list = await call({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  let publicOk: boolean | null = null;
  let publicError: string | null = null;
  if (s.public_base_url) {
    try {
      const r = await fetch(`${s.public_base_url.replace(/\/+$/, '')}/mcp/${a.mcp_key}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(15_000),
        body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'ping' }),
      });
      publicOk = r.ok;
      if (!r.ok) publicError = `HTTP ${r.status}`;
    } catch (e) {
      publicOk = false;
      publicError = (e as Error).message;
    }
  }
  run("DELETE FROM muse_calls WHERE note = 'radar-self-test'");
  return { local_ok: !!init.result && !!list.result?.tools?.length, tools: list.result?.tools?.map((t) => t.name) ?? [], public_ok: publicOk, public_error: publicError };
}

muse.post('/muse/self-test', h(async (_req, res) => res.json(await selfTest(acc()))));
