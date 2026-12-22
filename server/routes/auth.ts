import { Router, type Request } from 'express';
import { all, get, run } from '../db.ts';
import {
  clearLoginFails, COOKIE, createSession, destroySession, destroyUserSessions, hashPassword, isRemote, loginWait,
  parseCookies, passwordProblem, recordLoginFail, setSessionCookie, userOf, verifyPassword, ROLES, type Role,
} from '../services/auth.ts';
import { wsOrNull } from '../services/workspace.ts';
import { nowDb } from '../util.ts';
import { h } from './h.ts';

export const auth = Router();
const bad = (msg: string, status = 400) => Object.assign(new Error(msg), { status });
// Lấy phần cuối X-Forwarded-For (do ngrok thêm); phần đầu người gọi tự điền được nên không tin.
const clientIp = (req: Request) => String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? '').split(',').pop()!.trim();
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type UserRow = { id: number; email: string; name: string; role: Role; password_hash: string; disabled: number; created_at: string; last_login_at: string | null; workspace_id: number | null; workspace_name?: string | null };
const publicUser = (u: UserRow) => ({ id: u.id, email: u.email, name: u.name, role: u.role, disabled: u.disabled, created_at: u.created_at, last_login_at: u.last_login_at, workspace_id: u.workspace_id, workspace_name: u.workspace_name ?? null });
const USER_SQL = 'SELECT u.*, w.name workspace_name FROM users u LEFT JOIN workspaces w ON w.id = u.workspace_id';
const userById = (id: number) => get<UserRow>(`${USER_SQL} WHERE u.id = @id`, { id });
/** Vận hành (admin) không gắn workspace; Biên tập/Xem phải gắn đúng một workspace có thật. */
function workspaceFor(role: Role, raw: unknown, current: number | null = null): number | null {
  if (role === 'admin') return null;
  const id = raw === undefined ? current : Number(raw) || null;
  if (!id || !get('SELECT id FROM workspaces WHERE id = @id', { id })) throw bad('Chọn workspace (khách hàng) cho tài khoản Biên tập / Xem.');
  return id;
}

// ---------- đăng nhập ----------
auth.get('/auth/me', (req, res) => {
  const user = (req as Request & { user: ReturnType<typeof userOf> | null }).user;
  res.json({
    user: user ?? null,
    remote: isRemote(req),
    hasUsers: !!get('SELECT id FROM users WHERE disabled = 0 LIMIT 1'),
    // Workspace đang xem: khách là workspace của mình; Vận hành là workspace đang chọn ở ô chuyển.
    workspace: wsOrNull() ? get<{ id: number; name: string; leads_enabled: number; pain_enabled: number; social_enabled: number; shopee_enabled: number }>('SELECT id, name, leads_enabled, pain_enabled, social_enabled, shopee_enabled FROM workspaces WHERE id = @id', { id: wsOrNull() }) ?? null : null,
  });
});

auth.post('/auth/login', h((req, res) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  const password = String(req.body?.password ?? '');
  const ip = clientIp(req);
  const keys = [`${ip}|${email}`, `ip:${ip}`];
  const wait = loginWait(keys);
  if (wait) throw bad(`Sai quá nhiều lần. Thử lại sau ${Math.ceil(wait / 60)} phút.`, 429);
  const u = get<UserRow>('SELECT * FROM users WHERE email = @e', { e: email });
  // Luôn chạy so khớp mật khẩu để thời gian trả lời không lộ email nào tồn tại.
  const ok = verifyPassword(password, u?.password_hash ?? 'scrypt$AAAAAAAAAAAAAAAAAAAAAA==$' + 'A'.repeat(86) + '==');
  if (!u || !ok || u.disabled) {
    recordLoginFail(keys, [5, 20]);
    throw bad('Email hoặc mật khẩu không đúng.', 401);
  }
  clearLoginFails(keys[0]);
  const token = createSession(u.id, ip, String(req.headers['user-agent'] ?? ''));
  run('UPDATE users SET last_login_at = @at WHERE id = @id', { id: u.id, at: nowDb() });
  setSessionCookie(req, res, token);
  res.json({ user: { id: u.id, email: u.email, name: u.name, role: u.role, workspace_id: u.workspace_id } });
}));

auth.post('/auth/logout', (req, res) => {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  if (token) destroySession(token);
  setSessionCookie(req, res, null);
  res.json({ ok: true });
});

auth.post('/auth/password', h((req, res) => {
  const me = userOf(req);
  if (!me || me.local) throw bad('Đổi mật khẩu cho từng thành viên ở trang Cài đặt.');
  const u = get<UserRow>('SELECT * FROM users WHERE id = @id', { id: me.id })!;
  if (!verifyPassword(String(req.body?.current ?? ''), u.password_hash)) throw bad('Mật khẩu hiện tại không đúng.');
  const problem = passwordProblem(req.body?.next);
  if (problem) throw bad(problem);
  run('UPDATE users SET password_hash = @p WHERE id = @id', { id: u.id, p: hashPassword(req.body.next) });
  destroyUserSessions(u.id);
  const token = createSession(u.id, clientIp(req), String(req.headers['user-agent'] ?? ''));
  setSessionCookie(req, res, token);
  res.json({ ok: true });
}));

// ---------- quản lý thành viên (chỉ quản trị viên, middleware đã chặn) ----------
const activeAdmins = () => get<{ n: number }>("SELECT COUNT(*) n FROM users WHERE role = 'admin' AND disabled = 0")!.n;

auth.get('/users', (req, res) => {
  const w = Number(req.query.workspace) || null;
  res.json(all<UserRow>(`${USER_SQL} ${w ? 'WHERE u.workspace_id = @w' : ''} ORDER BY u.role, u.name`, w ? { w } : {}).map(publicUser));
});

auth.post('/users', h((req, res) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  const name = String(req.body?.name ?? '').trim();
  const role: Role = ROLES.includes(req.body?.role) ? req.body.role : 'viewer';
  if (!EMAIL.test(email)) throw bad('Email không hợp lệ.');
  if (!name) throw bad('Cần tên hiển thị.');
  const problem = passwordProblem(req.body?.password);
  if (problem) throw bad(problem);
  if (get('SELECT id FROM users WHERE email = @e', { e: email })) throw bad('Email này đã có tài khoản.', 409);
  const wsId = workspaceFor(role, req.body?.workspace_id);
  const id = Number(run('INSERT INTO users(email, name, role, password_hash, workspace_id) VALUES (@e, @n, @r, @p, @w)', {
    e: email, n: name, r: role, p: hashPassword(req.body.password), w: wsId,
  }).lastInsertRowid);
  res.json(publicUser(userById(id)!));
}));

auth.patch('/users/:id', h((req, res) => {
  const id = Number(req.params.id);
  const u = get<UserRow>('SELECT * FROM users WHERE id = @id', { id });
  if (!u) throw bad('Không tìm thấy thành viên.', 404);
  const b = req.body as { name?: string; role?: Role; disabled?: boolean; password?: string; workspace_id?: number | null };
  const role: Role = b.role === undefined ? u.role : ROLES.includes(b.role) ? b.role : 'viewer';
  const disabled = b.disabled === undefined ? !!u.disabled : !!b.disabled;
  const losingAdmin = u.role === 'admin' && !u.disabled && (role !== 'admin' || disabled);
  if (losingAdmin && activeAdmins() <= 1) throw bad('Cần giữ ít nhất một quản trị viên đang hoạt động.');
  if (b.password !== undefined) {
    const problem = passwordProblem(b.password);
    if (problem) throw bad(problem);
  }
  const wsId = workspaceFor(role, b.workspace_id, u.workspace_id);
  run('UPDATE users SET name = @n, role = @r, disabled = @d, workspace_id = @w WHERE id = @id', { id, n: b.name?.trim() || u.name, r: role, d: disabled, w: wsId });
  if (b.password !== undefined) run('UPDATE users SET password_hash = @p WHERE id = @id', { id, p: hashPassword(b.password) });
  if (disabled || b.password !== undefined || role !== u.role || wsId !== u.workspace_id) destroyUserSessions(id); // buộc đăng nhập lại
  res.json(publicUser(userById(id)!));
}));

auth.delete('/users/:id', h((req, res) => {
  const id = Number(req.params.id);
  const u = get<UserRow>('SELECT * FROM users WHERE id = @id', { id });
  if (!u) throw bad('Không tìm thấy thành viên.', 404);
  if (u.role === 'admin' && !u.disabled && activeAdmins() <= 1) throw bad('Cần giữ ít nhất một quản trị viên đang hoạt động.');
  run('DELETE FROM users WHERE id = @id', { id });
  res.json({ ok: true });
}));
