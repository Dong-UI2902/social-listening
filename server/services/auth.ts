import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { get, run } from '../db.ts';
import { runInWorkspace } from './workspace.ts';

/** admin: toàn quyền. editor (Biên tập): quản lý đối thủ, ngữ cảnh, việc của agent; không đụng hệ thống. viewer: chỉ xem. */
export type Role = 'admin' | 'editor' | 'viewer';
export const ROLES: Role[] = ['admin', 'editor', 'viewer'];
/** workspace_id: workspace của tài khoản khách; NULL = Vận hành (quyền admin, xem mọi workspace). */
export type AuthUser = { id: number; email: string; name: string; role: Role; workspace_id?: number | null; local?: boolean };

/** Người dùng trực tiếp trên máy chạy Radar: không cần đăng nhập, có toàn quyền (Vận hành). */
export const LOCAL_ADMIN: AuthUser = { id: 0, email: '', name: 'Trên máy chủ', role: 'admin', workspace_id: null, local: true };

/** Vận hành (bên mình) = quyền admin; tài khoản khách luôn gắn một workspace. */
export const isOperator = (u: AuthUser | null | undefined) => u?.role === 'admin';
export const WS_COOKIE = 'radar_ws';

export const COOKIE = 'radar_session';
const SESSION_DAYS = 14;
const SCRYPT = { N: 16384, r: 8, p: 1 } as const;

// ---------- mật khẩu ----------
export function hashPassword(pw: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(pw, salt, 64, SCRYPT);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export function verifyPassword(pw: string, stored: string): boolean {
  const [alg, salt, hash] = stored.split('$');
  if (alg !== 'scrypt' || !salt || !hash) return false;
  const want = Buffer.from(hash, 'base64');
  const got = scryptSync(pw, Buffer.from(salt, 'base64'), want.length, SCRYPT);
  return got.length === want.length && timingSafeEqual(got, want);
}

export function passwordProblem(pw: unknown): string | null {
  if (typeof pw !== 'string' || pw.length < 8) return 'Mật khẩu cần ít nhất 8 ký tự.';
  if (pw.length > 200) return 'Mật khẩu quá dài.';
  return null;
}

// ---------- phiên đăng nhập ----------
const tokenHash = (t: string) => createHash('sha256').update(t).digest('hex');

export function createSession(userId: number, ip: string, ua: string): string {
  const token = randomBytes(32).toString('base64url');
  run(`INSERT INTO sessions(token_hash, user_id, expires_at, ip, ua) VALUES (@h, @u, datetime('now', '+${SESSION_DAYS} days'), @ip, @ua)`, {
    h: tokenHash(token), u: userId, ip: ip.slice(0, 64), ua: ua.slice(0, 200),
  });
  run("DELETE FROM sessions WHERE expires_at < datetime('now')");
  return token;
}

export function userFromToken(token: string | undefined): AuthUser | null {
  if (!token) return null;
  const u = get<AuthUser>(
    `SELECT u.id, u.email, u.name, u.role, u.workspace_id FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = @h AND s.expires_at > datetime('now') AND u.disabled = 0`,
    { h: tokenHash(token) },
  );
  return u ?? null;
}

export const destroySession = (token: string) => run('DELETE FROM sessions WHERE token_hash = @h', { h: tokenHash(token) });
export const destroyUserSessions = (userId: number) => run('DELETE FROM sessions WHERE user_id = @u', { u: userId });

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function setSessionCookie(req: Request, res: Response, token: string | null): void {
  const secure = req.headers['x-forwarded-proto'] === 'https';
  const attrs = ['Path=/', 'HttpOnly', 'SameSite=Lax', ...(secure ? ['Secure'] : [])];
  if (token) res.append('Set-Cookie', `${COOKIE}=${encodeURIComponent(token)}; Max-Age=${SESSION_DAYS * 86400}; ${attrs.join('; ')}`);
  else res.append('Set-Cookie', `${COOKIE}=; Max-Age=0; ${attrs.join('; ')}`);
}

// ---------- chống dò mật khẩu ----------
const fails = new Map<string, { n: number; first: number; until: number }>();
const WINDOW = 15 * 60_000;

/** Trả về số giây phải chờ, hoặc 0 nếu được thử. Khoá theo cả IP+email và theo IP. */
export function loginWait(keys: string[]): number {
  const now = Date.now();
  let wait = 0;
  for (const k of keys) {
    const f = fails.get(k);
    if (f && f.until > now) wait = Math.max(wait, Math.ceil((f.until - now) / 1000));
  }
  return wait;
}

export function recordLoginFail(keys: string[], limits: number[]): void {
  const now = Date.now();
  keys.forEach((k, i) => {
    const f = fails.get(k);
    const cur = f && now - f.first < WINDOW ? f : { n: 0, first: now, until: 0 };
    cur.n++;
    if (cur.n >= limits[i]) cur.until = now + WINDOW;
    fails.set(k, cur);
  });
}

export const clearLoginFails = (key: string) => fails.delete(key);

// ---------- quyền truy cập ----------
const LOCAL_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;

/** Yêu cầu đi qua tunnel (ngrok, Cloudflare…) hay gọi thẳng trên máy chủ. */
export function isRemote(req: Request): boolean {
  return (
    !LOCAL_HOST.test(String(req.headers.host ?? '')) ||
    !!(req.headers['cf-ray'] || req.headers['cf-connecting-ip'] || req.headers['ngrok-trace-id'] || req.headers['x-forwarded-host'])
  );
}

export const userOf = (req: Request): AuthUser => (req as Request & { user: AuthUser }).user;

// Những việc người chỉ có quyền xem vẫn được làm.
const VIEWER_WRITE = /^\/api\/(auth\/|chat\/sessions|alerts\/|report\/insights$)/;
// Những trang chỉ quản trị viên được đọc (có khoá bí mật hoặc thông tin thành viên).
const ADMIN_READ = /^\/api\/(settings|muse|users|workspaces|muse-accounts|analysis)(\/|$)/;
// Biên tập: thêm được việc đối thủ, ngữ cảnh, hàng đợi và tần suất quét của agent, tạo báo cáo.
const EDITOR_WRITE = /^\/api\/(competitors(\/|$)|contexts(\/|$)|shopee\/keywords(\/|$)|leads\/(search|shops|import|today)(\/|$)|ffm\/(profile|suppliers)(\/|$)|pains\/\d+\/lead$|muse\/(kick|plan|tasks(\/|$)|workflows\/)|analysis\/kick$|reports\/generate$)/;
// Biên tập không đọc được: cài đặt (khoá bí mật), thành viên, lịch hệ thống, nhập file, skill/kết nối agent.
const EDITOR_NO_READ = /^\/api\/(settings|users|jobs|imports|muse-skill|muse\/skill|workspaces|muse-accounts|analysis)(\/|$)/;

/** API riêng của từng phân hệ (API dùng chung như đối thủ, bài, comment, cảnh báo không chặn). */
const MODULE_API: Array<{ re: RegExp; col: 'leads_enabled' | 'shopee_enabled' | 'social_enabled'; label: string }> = [
  { re: /^\/api\/(leads|ffm|pains)(\/|$)/, col: 'leads_enabled', label: 'Tìm khách FFM' },
  { re: /^\/api\/shopee(\/|$)/, col: 'shopee_enabled', label: 'Shopee' },
  { re: /^\/api\/(ads|stories|overview|products|creators|promos)(\/|$)/, col: 'social_enabled', label: 'Mạng xã hội' },
];

/** Workspace Vận hành đang chọn:?ws= (bản in báo cáo do máy chủ mở) hoặc cookie của ô chuyển workspace, mặc định 1. */
function operatorWs(req: Request): number {
  const want = Number(req.query.ws ?? parseCookies(req.headers.cookie)[WS_COOKIE]) || 1;
  return get<{ id: number }>('SELECT id FROM workspaces WHERE id = @id', { id: want })?.id ?? 1;
}

export function authMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (req.path.startsWith('/mcp')) return next(); // connector của Muse có khoá riêng
  const remote = isRemote(req);
  const token = parseCookies(req.headers.cookie)[COOKIE];
  const user = userFromToken(token) ?? (remote ? null : LOCAL_ADMIN);
  (req as Request & { user: AuthUser | null }).user = user;

  const isApi = req.path.startsWith('/api/');
  const isMedia = req.path.startsWith('/media/');
  const mutating = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);

  // Chống CSRF: mọi yêu cầu thay đổi dữ liệu phải có header riêng của giao diện Radar.
  if (isApi && mutating && req.headers['x-radar'] !== '1') {
    res.status(403).json({ error: 'Yêu cầu không hợp lệ.' });
    return;
  }
  // Đăng nhập/đăng xuất/me: không chặn, nhưng vẫn gắn workspace (để /auth/me báo workspace đang xem).
  if (req.path.startsWith('/api/auth/')) {
    const w = user && !isOperator(user) ? user.workspace_id ?? null : user ? operatorWs(req) : null;
    if (w) runInWorkspace(w, () => next());
    else next();
    return;
  }
  if ((isApi || isMedia) && !user) {
    res.status(401).json({ error: 'Cần đăng nhập.' });
    return;
  }
  if (isApi && user?.role === 'viewer') {
    if ((mutating && !VIEWER_WRITE.test(req.path)) || (!mutating && ADMIN_READ.test(req.path))) {
      res.status(403).json({ error: 'Tài khoản của bạn chỉ có quyền xem.' });
      return;
    }
  }
  if (isApi && user?.role === 'editor') {
    if ((mutating && !VIEWER_WRITE.test(req.path) && !EDITOR_WRITE.test(req.path)) || (!mutating && EDITOR_NO_READ.test(req.path))) {
      res.status(403).json({ error: 'Quyền Biên tập không dùng được phần này. Liên hệ quản trị viên.' });
      return;
    }
  }
  // Workspace của yêu cầu: tài khoản khách cố định workspace của họ; Vận hành chọn qua cookie (ô chuyển workspace)
  // hoặc ?ws= (bản in báo cáo do máy chủ tự mở), mặc định workspace 1.
  let wsId: number | null = null;
  if (user && !isOperator(user)) {
    wsId = user.workspace_id ?? null;
    if (!wsId) {
      if (isApi && !req.path.startsWith('/api/auth/')) {
        res.status(403).json({ error: 'Tài khoản chưa được gán workspace. Liên hệ bên vận hành.' });
        return;
      }
    }
  } else if (user) {
    wsId = operatorWs(req);
  }
  // Khách chỉ gọi được API của phân hệ đã bật cho workspace của họ (Vận hành dùng được mọi phân hệ).
  if (isApi && wsId && user && !isOperator(user)) {
    const mod = MODULE_API.find((m) => m.re.test(req.path));
    if (mod) {
      const w = get<Record<string, number>>(`SELECT ${mod.col} v FROM workspaces WHERE id = @id`, { id: wsId });
      if (!w?.v) {
        res.status(403).json({ error: `Gói của bạn chưa có phân hệ ${mod.label}. Liên hệ bên vận hành để bật.` });
        return;
      }
    }
  }
  if (wsId) runInWorkspace(wsId, () => next());
  else next();
}
