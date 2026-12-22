import { Router } from 'express';
import { all, get, run } from '../db.ts';
import { newMcpKey, seedContexts } from '../services/bootstrap.ts';
import { buildConnectorSkill } from '../services/museSkill.ts';
import { accountById, connectorUrlOf, listAccounts, updateAccount, type MuseAccount } from '../services/museAccounts.ts';
import { ensureWorkflows, lastCallOf } from '../services/museTasks.ts';
import { autoKickBlock } from '../services/museKick.ts';
import { listInviProfiles } from '../services/invi.ts';
import { h } from './h.ts';
import { currentSync, museChatUrl, museSync, selfTest } from './muse.ts';

/** Quản lý khách hàng (workspace) và tài khoản Agent. Chỉ Vận hành: middleware chặn /api/workspaces, /api/muse-accounts. */
export const admin = Router();
const bad = (msg: string, status = 400) => Object.assign(new Error(msg), { status });

// ---------- workspace ----------
admin.get('/workspaces', (_req, res) => {
  res.json(all(`
    SELECT w.*, a.name account_name,
      (SELECT COUNT(*) FROM competitors c WHERE c.workspace_id = w.id AND c.archived = 0 AND c.is_self = 0) competitors,
      (SELECT COUNT(*) FROM users u WHERE u.workspace_id = w.id) users,
      (SELECT COUNT(*) FROM muse_tasks t WHERE t.workspace_id = w.id AND t.status = 'pending') pending,
      (SELECT MAX(finished_at) FROM muse_tasks t WHERE t.workspace_id = w.id AND t.status = 'done') last_done
    FROM workspaces w LEFT JOIN muse_accounts a ON a.id = w.muse_account_id ORDER BY w.archived, w.id`));
});

const accountIdOf = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const id = Number(v);
  if (!accountById(id)) throw bad('Không có tài khoản Agent này.');
  return id;
};

admin.post('/workspaces', h((req, res) => {
  const name = String(req.body?.name ?? '').trim();
  if (!name) throw bad('Cần tên khách hàng.');
  const id = Number(run('INSERT INTO workspaces(name, muse_account_id) VALUES (@n, @a)', { n: name, a: accountIdOf(req.body?.muse_account_id) }).lastInsertRowid);
  seedContexts(id);
  ensureWorkflows();
  res.json(get('SELECT * FROM workspaces WHERE id = @id', { id }));
}));

admin.patch('/workspaces/:id', h((req, res) => {
  const id = Number(req.params.id);
  const w = get<{ id: number; name: string; muse_account_id: number | null; archived: number }>('SELECT * FROM workspaces WHERE id = @id', { id });
  if (!w) throw bad('Không có workspace này.', 404);
  const b = req.body as { name?: string; muse_account_id?: number | null; archived?: boolean; leads_enabled?: boolean; pain_enabled?: boolean; social_enabled?: boolean; shopee_enabled?: boolean };
  if (b.archived && id === 1) throw bad('Không lưu trữ workspace nội bộ.');
  const flag = (v: boolean | undefined) => (v === undefined ? null : v ? 1 : 0);
  // Phân hệ "Tìm khách FFM" = Lead + Khách đang bực: bật/tắt cùng nhau (trừ khi gửi riêng pain_enabled).
  run(`UPDATE workspaces SET name = @n, muse_account_id = @a, archived = @ar, leads_enabled = COALESCE(@le, leads_enabled), pain_enabled = COALESCE(@pe, @le, pain_enabled),
         social_enabled = COALESCE(@se, social_enabled), shopee_enabled = COALESCE(@sh, shopee_enabled)
       WHERE id = @id`, {
    id, n: b.name?.trim() || w.name, a: b.muse_account_id === undefined ? w.muse_account_id : accountIdOf(b.muse_account_id), ar: b.archived === undefined ? w.archived : b.archived ? 1 : 0,
    le: flag(b.leads_enabled), pe: flag(b.pain_enabled), se: flag(b.social_enabled), sh: flag(b.shopee_enabled),
  });
  // Đổi tài khoản Agent: việc đang chờ của workspace sẽ do tài khoản mới nhận; việc tài khoản cũ đang làm thì để nó nộp nốt.
  res.json(get('SELECT * FROM workspaces WHERE id = @id', { id }));
}));

// ---------- tài khoản Agent ----------
function accountView(a: MuseAccount) {
  const wss = all<{ id: number; name: string }>('SELECT id, name FROM workspaces WHERE muse_account_id = @a AND archived = 0 ORDER BY id', { a: a.id });
  const ids = wss.map((w) => w.id).join(',') || '0';
  return {
    id: a.id, name: a.name, invi_profile_id: a.invi_profile_id, poll_hours: a.poll_hours, backfills_per_run: a.backfills_per_run,
    analysis_chat_url: a.analysis_chat_url, archived: a.archived, created_at: a.created_at,
    auto_kick: a.auto_kick, auto_kick_at: a.auto_kick_at, auto_kick_wait: autoKickBlock(a),
    api_key: a.mcp_key, connector_url: connectorUrlOf(a),
    workspaces: wss,
    pending: get<{ n: number }>(`SELECT COUNT(*) n FROM muse_tasks WHERE status = 'pending' AND workspace_id IN (${ids})`)!.n,
    claimed: get<{ n: number }>(`SELECT COUNT(*) n FROM muse_tasks WHERE status = 'claimed' AND workspace_id IN (${ids})`)!.n,
    last_call: lastCallOf(a.id),
    login_needed: JSON.parse(a.login_needed || '{}'),
    pauses: JSON.parse(a.pauses || '{}'),
    sync: museSync(a),
  };
}

admin.get('/muse-accounts', (_req, res) => res.json(listAccounts().map(accountView)));

/** Hồ sơ InviBrowser trên máy chạy Radar, kèm tài khoản Agent nào đang dùng hồ sơ đó. */
admin.get('/muse-accounts/invi-profiles', h(async (_req, res) => {
  const used = new Map(listAccounts().filter((a) => a.invi_profile_id).map((a) => [a.invi_profile_id!.toLowerCase(), a.name]));
  const list = await listInviProfiles();
  res.json(list.map((p) => ({ ...p, used_by: used.get(p.id.toLowerCase()) ?? null })));
}));

function accountPatch(b: Record<string, unknown>): Record<string, unknown> {
  const p: Record<string, unknown> = {};
  if (b.name !== undefined) { if (!String(b.name).trim()) throw bad('Cần tên tài khoản.'); p.name = String(b.name).trim(); }
  if (b.invi_profile_id !== undefined) {
    const v = String(b.invi_profile_id ?? '').trim();
    if (v && !/^[0-9a-f-]{8,64}$/i.test(v)) throw bad('ID hồ sơ InviBrowser không hợp lệ.');
    p.invi_profile_id = v || null;
  }
  if (b.analysis_chat_url !== undefined) p.analysis_chat_url = museChatUrl(b.analysis_chat_url) || null;
  if (b.poll_hours !== undefined) p.poll_hours = Math.max(1, Math.min(24, Number(b.poll_hours) || 3));
  if (b.backfills_per_run !== undefined) p.backfills_per_run = Math.min(3, Math.max(1, Math.round(Number(b.backfills_per_run) || 1)));
  if (b.archived !== undefined) p.archived = b.archived ? 1 : 0;
  if (b.auto_kick !== undefined) p.auto_kick = b.auto_kick ? 1 : 0;
  return p;
}

admin.post('/muse-accounts', h((req, res) => {
  const p = accountPatch(req.body ?? {});
  if (!p.name) throw bad('Cần tên tài khoản.');
  const id = Number(run('INSERT INTO muse_accounts(name, mcp_key) VALUES (@n, @k)', { n: p.name, k: newMcpKey() }).lastInsertRowid);
  updateAccount(id, p);
  res.json(accountView(accountById(id)!));
}));

admin.patch('/muse-accounts/:id', h((req, res) => {
  const a = accountById(Number(req.params.id));
  if (!a) throw bad('Không có tài khoản này.', 404);
  const p = accountPatch(req.body ?? {});
  if (p.archived && get('SELECT id FROM workspaces WHERE muse_account_id = @a AND archived = 0', { a: a.id })) throw bad('Tài khoản đang phục vụ khách. Chuyển khách sang tài khoản khác trước.');
  updateAccount(a.id, p);
  res.json(accountView(accountById(a.id)!));
}));

admin.post('/muse-accounts/:id/rotate-key', h((req, res) => {
  const a = accountById(Number(req.params.id));
  if (!a) throw bad('Không có tài khoản này.', 404);
  updateAccount(a.id, { mcp_key: newMcpKey() });
  res.json(accountView(accountById(a.id)!));
}));

admin.post('/muse-accounts/:id/synced', h((req, res) => {
  const a = accountById(Number(req.params.id));
  if (!a) throw bad('Không có tài khoản này.', 404);
  updateAccount(a.id, { synced: currentSync(a) });
  res.json(accountView(accountById(a.id)!));
}));

admin.get('/muse-accounts/:id/skill', h((req, res) => {
  const a = accountById(Number(req.params.id));
  if (!a) throw bad('Không có tài khoản này.', 404);
  res.json({ text: buildConnectorSkill(a.poll_hours) });
}));

admin.post('/muse-accounts/:id/self-test', h(async (req, res) => {
  const a = accountById(Number(req.params.id));
  if (!a) throw bad('Không có tài khoản này.', 404);
  res.json(await selfTest(a));
}));

/** Lần nhận việc gần nhất của tài khoản (scripts/muse-chat.mjs dùng để biết Agent đã vào lấy việc chưa). */
admin.get('/muse-accounts/:id/claims', (req, res) => {
  const id = Number(req.params.id);
  const sql = req.query.kind === 'analysis' ? 'SELECT MAX(claimed_at) at FROM analysis_jobs WHERE muse_account_id = @a'
    : 'SELECT MAX(claimed_at) at FROM muse_tasks WHERE claimed_by = @a';
  const at = get<{ at: string | null }>(sql, { a: id })?.at;
  res.json({ last_claim_at: at ?? null });
});
