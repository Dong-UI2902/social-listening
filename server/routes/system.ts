import { Router } from 'express';
import { all, get, run } from '../db.ts';
import { CONTEXT_SCOPES } from '../registry.ts';
import { nowDb, parseJson } from '../util.ts';
import { createSession, sendMessage, dataDigest, type Session } from '../services/chat.ts';
import { listContexts, renderContext, setDefault, type ContextProfile } from '../services/contexts.ts';
import { seedDemo, removeDemo } from '../services/demo.ts';
import { importJson, recentImports } from '../services/importer.ts';
import { llmChat } from '../services/llm.ts';
import { buildMuseSkill } from '../services/museSkill.ts';
import { listJobs, runJob, schedule, validCron } from '../services/scheduler.ts';
import { publicSettings, saveSettings } from '../services/settings.ts';
import { h } from './h.ts';
import { isOperator, userOf } from '../services/auth.ts';
import { ws } from '../services/workspace.ts';

export const system = Router();
const bad = (msg: string, status = 400) => Object.assign(new Error(msg), { status });

// ---------- ngữ cảnh theo dõi ----------
system.get('/contexts', (_req, res) => res.json({ scopes: CONTEXT_SCOPES, items: listContexts() }));

system.post('/contexts', h((req, res) => {
  const b = req.body as Partial<ContextProfile>;
  if (!b.name?.trim()) throw bad('Cần tên ngữ cảnh');
  const scope = b.scope && b.scope in CONTEXT_SCOPES ? b.scope : 'chat';
  const id = Number(run('INSERT INTO context_profiles(name, description, scope, prompt, workspace_id) VALUES (@n, @d, @s, @p, @ws)', {
    ws: ws(),
    n: b.name.trim(), d: b.description ?? null, s: scope, p: b.prompt ?? '',
  }).lastInsertRowid);
  if (!get('SELECT id FROM context_profiles WHERE scope = @s AND is_default = 1 AND workspace_id = @w', { s: scope, w: ws() })) setDefault(id);
  res.json(get('SELECT * FROM context_profiles WHERE id = @id AND workspace_id = @w', { id, w: ws() }));
}));

system.patch('/contexts/:id', h((req, res) => {
  const id = Number(req.params.id);
  const cur = get<ContextProfile>('SELECT * FROM context_profiles WHERE id = @id AND workspace_id = @w', { id, w: ws() });
  if (!cur) throw bad('Không tìm thấy ngữ cảnh', 404);
  const b = req.body as Partial<ContextProfile>;
  run('UPDATE context_profiles SET name = @n, description = @d, prompt = @p, updated_at = @at WHERE id = @id AND workspace_id = @ws', {
    ws: ws(),
    id, n: b.name ?? cur.name, d: b.description ?? cur.description, p: b.prompt ?? cur.prompt, at: nowDb(),
  });
  res.json(get('SELECT * FROM context_profiles WHERE id = @id AND workspace_id = @w', { id, w: ws() }));
}));

system.post('/contexts/:id/default', h((req, res) => {
  setDefault(Number(req.params.id));
  res.json({ ok: true });
}));

system.post('/contexts/:id/duplicate', h((req, res) => {
  const cur = get<ContextProfile>('SELECT * FROM context_profiles WHERE id = @id AND workspace_id = @w', { id: Number(req.params.id), w: ws() });
  if (!cur) throw bad('Không tìm thấy ngữ cảnh', 404);
  const id = Number(run('INSERT INTO context_profiles(name, description, scope, prompt, workspace_id) VALUES (@n, @d, @s, @p, @ws)', {
    ws: ws(),
    n: `${cur.name} (bản sao)`, d: cur.description, s: cur.scope, p: cur.prompt,
  }).lastInsertRowid);
  res.json(get('SELECT * FROM context_profiles WHERE id = @id AND workspace_id = @w', { id, w: ws() }));
}));

system.delete('/contexts/:id', h((req, res) => {
  const id = Number(req.params.id);
  const cur = get<ContextProfile>('SELECT * FROM context_profiles WHERE id = @id AND workspace_id = @w', { id, w: ws() });
  if (!cur) throw bad('Không tìm thấy ngữ cảnh', 404);
  if (cur.is_default) throw bad('Đây là ngữ cảnh mặc định. Đặt ngữ cảnh khác làm mặc định trước khi xoá.');
  run('DELETE FROM context_profiles WHERE id = @id AND workspace_id = @w', { id, w: ws() });
  res.json({ ok: true });
}));

system.post('/contexts/preview', h((req, res) => {
  res.json({ text: renderContext(String(req.body?.prompt ?? ''), { days: Number(req.body?.days) || 30 }) });
}));

// ---------- chat ----------
const sessionOut = (s: Session) => ({ ...s, competitor_ids: parseJson<number[]>(s.competitor_ids, []) });

// Mỗi người chỉ thấy và sửa cuộc chat của mình.
system.use('/chat/sessions/:id', (req, res, next) => {
  const s = get<{ user_id: number; workspace_id: number }>('SELECT user_id, workspace_id FROM chat_sessions WHERE id = @id', { id: Number(req.params.id) });
  if (s && (s.user_id !== userOf(req).id || s.workspace_id !== ws())) {
    res.status(404).json({ error: 'Không tìm thấy cuộc trò chuyện' });
    return;
  }
  next();
});

system.get('/chat/sessions', (req, res) =>
  res.json(all<Session>('SELECT * FROM chat_sessions WHERE user_id = @u AND workspace_id = @w ORDER BY updated_at DESC', { u: userOf(req).id, w: ws() }).map(sessionOut)));

system.post('/chat/sessions', h((req, res) => res.json(sessionOut(createSession(req.body ?? {}, userOf(req).id)))));

system.get('/chat/sessions/:id', h((req, res) => {
  const id = Number(req.params.id);
  const s = get<Session>('SELECT * FROM chat_sessions WHERE id = @id', { id });
  if (!s) throw bad('Không tìm thấy cuộc trò chuyện', 404);
  res.json({ ...sessionOut(s), messages: all('SELECT * FROM chat_messages WHERE session_id = @id ORDER BY id', { id }) });
}));

system.patch('/chat/sessions/:id', h((req, res) => {
  const id = Number(req.params.id);
  const s = get<Session>('SELECT * FROM chat_sessions WHERE id = @id', { id });
  if (!s) throw bad('Không tìm thấy cuộc trò chuyện', 404);
  const b = req.body as { title?: string; context_text?: string; context_id?: number | null; competitor_ids?: number[]; days?: number; apply_context_id?: number; engine?: string };
  if (b.engine !== undefined) run('UPDATE chat_sessions SET engine = @e WHERE id = @id', { id, e: b.engine === 'agent' ? 'agent' : 'llm' });
  let contextText = b.context_text ?? s.context_text;
  let contextId = b.context_id === undefined ? s.context_id : b.context_id;
  if (b.apply_context_id) {
    const c = get<ContextProfile>('SELECT * FROM context_profiles WHERE id = @id AND workspace_id = @w', { id: b.apply_context_id, w: ws() });
    if (!c) throw bad('Không tìm thấy ngữ cảnh', 404);
    contextText = c.prompt;
    contextId = c.id;
  }
  run('UPDATE chat_sessions SET title = @t, context_text = @ct, context_id = @cid, competitor_ids = @comps, days = @days, updated_at = @at WHERE id = @id', {
    id, t: b.title ?? s.title, ct: contextText, cid: contextId, comps: b.competitor_ids ?? parseJson(s.competitor_ids, []), days: b.days ?? s.days, at: nowDb(),
  });
  res.json(sessionOut(get<Session>('SELECT * FROM chat_sessions WHERE id = @id', { id })!));
}));

/** Lưu ngữ cảnh đang sửa trong cuộc chat về thư viện: ghi đè ngữ cảnh gốc hoặc tạo ngữ cảnh mới. */
system.post('/chat/sessions/:id/save-context', h((req, res) => {
  const id = Number(req.params.id);
  const s = get<Session>('SELECT * FROM chat_sessions WHERE id = @id', { id });
  if (!s) throw bad('Không tìm thấy cuộc trò chuyện', 404);
  if (userOf(req).role === 'viewer') throw bad('Chỉ quản trị viên được lưu vào thư viện ngữ cảnh dùng chung. Bạn vẫn sửa riêng cho cuộc chat này được.', 403);
  const mode = req.body?.mode === 'update' ? 'update' : 'new';
  let ctxId: number;
  if (mode === 'update') {
    if (!s.context_id) throw bad('Cuộc chat chưa gắn ngữ cảnh gốc. Chọn "Lưu thành ngữ cảnh mới".');
    run('UPDATE context_profiles SET prompt = @p, updated_at = @at WHERE id = @id AND workspace_id = @w', { id: s.context_id, p: s.context_text, at: nowDb(), w: ws() });
    ctxId = s.context_id;
  } else {
    const name = String(req.body?.name ?? '').trim() || `Ngữ cảnh từ chat #${id}`;
    ctxId = Number(run("INSERT INTO context_profiles(name, scope, prompt, workspace_id) VALUES (@n, 'chat', @p, @w)", { n: name, p: s.context_text, w: ws() }).lastInsertRowid);
    run('UPDATE chat_sessions SET context_id = @c WHERE id = @id', { id, c: ctxId });
  }
  res.json(get('SELECT * FROM context_profiles WHERE id = @id AND workspace_id = @w', { id: ctxId, w: ws() }));
}));

system.delete('/chat/sessions/:id', h((req, res) => {
  run('DELETE FROM chat_sessions WHERE id = @id', { id: Number(req.params.id) });
  res.json({ ok: true });
}));

system.post('/chat/sessions/:id/messages', h(async (req, res) => {
  const content = String(req.body?.content ?? '').trim();
  if (!content) throw bad('Tin nhắn trống');
  res.json(await sendMessage(Number(req.params.id), content));
}));

system.get('/chat/digest', h((req, res) => {
  const ids = String(req.query.competitor ?? '').split(',').map(Number).filter((n) => n > 0);
  res.json({ text: dataDigest(ids, Number(req.query.days) || 30) });
}));

// ---------- tự động hoá ----------
system.get('/jobs', (_req, res) => res.json({ jobs: listJobs(), runs: all('SELECT * FROM runs ORDER BY id DESC LIMIT 40') }));

system.patch('/jobs/:name', h((req, res) => {
  const name = req.params.name;
  if (!get('SELECT name FROM jobs WHERE name = @name', { name })) throw bad('Không có tác vụ này', 404);
  const b = req.body as { cron?: string; enabled?: boolean };
  if (b.cron !== undefined && !validCron(b.cron)) throw bad('Biểu thức lịch không hợp lệ. Ví dụ: "0 7 * * *" là 7 giờ sáng mỗi ngày.');
  if (b.cron !== undefined) run('UPDATE jobs SET cron = @c WHERE name = @name', { name, c: b.cron });
  if (b.enabled !== undefined) run('UPDATE jobs SET enabled = @e WHERE name = @name', { name, e: b.enabled });
  schedule(name);
  res.json(listJobs().find((j) => j.name === name));
}));

system.post('/jobs/:name/run', h(async (req, res) => res.json(await runJob(req.params.name))));

system.get('/imports', (_req, res) => res.json(recentImports()));

system.post('/import', h((req, res) => {
  const { filename, content } = req.body as { filename?: string; content?: unknown };
  if (!content) throw bad('Thiếu nội dung file');
  const stats = importJson(content, filename ?? 'tai-len.json', 'upload');
  void runJob('alerts');
  res.json({ ok: true, stats });
}));

system.get('/muse-skill', (req, res) => res.json({ text: buildMuseSkill(Number(req.query.context) || undefined) }));

// ---------- cảnh báo ----------
const alertScope = (req: Parameters<typeof userOf>[0]) => `(al.workspace_id = ${ws()}${isOperator(userOf(req)) ? ' OR al.workspace_id IS NULL' : ''})`;
system.get('/alerts', (req, res) => {
  const unread = req.query.unread === '1';
  const scope = alertScope(req);
  res.json({
    unread: get<{ n: number }>(`SELECT COUNT(*) n FROM alerts al WHERE al.read = 0 AND ${scope}`)!.n,
    items: all(`SELECT al.*, c.name competitor_name, c.color competitor_color FROM alerts al LEFT JOIN competitors c ON c.id = al.competitor_id
      WHERE ${scope} ${unread ? 'AND al.read = 0' : ''} ORDER BY al.id DESC LIMIT 200`),
  });
});
system.post('/alerts/:id/read', (req, res) => {
  run(`UPDATE alerts SET read = 1 WHERE id = @id AND id IN (SELECT al.id FROM alerts al WHERE ${alertScope(req)})`, { id: Number(req.params.id) });
  res.json({ ok: true });
});
system.post('/alerts/read-all', (req, res) => {
  run(`UPDATE alerts SET read = 1 WHERE id IN (SELECT al.id FROM alerts al WHERE ${alertScope(req)})`);
  res.json({ ok: true });
});

// ---------- cài đặt ----------
system.get('/settings', (_req, res) => res.json(publicSettings()));
system.put('/settings', h((req, res) => {
  saveSettings(req.body ?? {});
  res.json(publicSettings());
}));
system.post('/settings/test-llm', h(async (_req, res) => {
  // Để dư độ dài: model có chế độ suy nghĩ tính cả phần suy nghĩ vào giới hạn, 10 token có thể trả về rỗng.
  const started = Date.now();
  const t = await llmChat([{ role: 'user', content: 'Trả lời đúng một chữ: OK' }], 400);
  res.json({ ok: true, reply: t.trim() || '(rỗng: model có thể đang dùng hết độ dài cho phần suy nghĩ)', ms: Date.now() - started });
}));

// ---------- dữ liệu mẫu ----------
system.post('/demo', h((_req, res) => res.json({ message: seedDemo() })));
system.delete('/demo', h((_req, res) => res.json({ message: removeDemo() })));
