import { createContext, useCallback, useContext, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Radar } from 'lucide-react';
import { api } from './api';

export type Role = 'admin' | 'editor' | 'viewer';
export const ROLE_LABEL: Record<Role, string> = { admin: 'Vận hành', editor: 'Biên tập', viewer: 'Xem' };
export type Me = { id: number; email: string; name: string; role: Role; local?: boolean; workspace_id?: number | null };
export type WorkspaceRef = { id: number; name: string; leads_enabled?: number; pain_enabled?: number; social_enabled?: number; shopee_enabled?: number };
/** isAdmin: Vận hành (bên mình, thấy mọi khách). canEdit: Vận hành hoặc Biên tập. workspace: khách đang xem. */
type AuthState = { user: Me | null; remote: boolean; hasUsers: boolean; workspace: WorkspaceRef | null; isAdmin: boolean; canEdit: boolean; reload: () => void; logout: () => Promise<void>; switchWorkspace: (id: number) => void };
type MeResp = { user: Me | null; remote: boolean; hasUsers: boolean; workspace: WorkspaceRef | null };

/** Vận hành chuyển khách: lưu vào cookie (máy chủ đọc ở mọi yêu cầu) rồi tải lại trang để mọi dữ liệu đổi theo. */
function switchWorkspace(id: number) {
  document.cookie = `radar_ws=${id}; path=/; max-age=31536000; samesite=lax`;
  window.location.assign('/');
}

const AuthCtx = createContext<AuthState | null>(null);
export const useAuth = () => useContext(AuthCtx)!;

/** Bọc toàn bộ app: chưa đăng nhập (khi truy cập từ xa) thì hiện trang đăng nhập. */
export function AuthGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<MeResp | null>(null);
  const reload = useCallback(() => {
    api<MeResp>('/auth/me').then((r) => setState({ ...r, workspace: r.workspace ?? null })).catch(() => setState({ user: null, remote: true, hasUsers: true, workspace: null }));
  }, []);
  useEffect(() => {
    reload();
    const onUnauth = () => reload();
    window.addEventListener('radar:unauthorized', onUnauth);
    return () => window.removeEventListener('radar:unauthorized', onUnauth);
  }, [reload]);
  // Đăng xuất / đăng nhập đổi người dùng và workspace: tải lại cả trang để mọi dữ liệu đổi theo.
  const logout = useCallback(async () => {
    await api('/auth/logout', { method: 'POST' });
    window.location.assign('/');
  }, []);

  if (!state) return null;
  if (!state.user) return <Login hasUsers={state.hasUsers} onDone={reload} />;
  return (
    <AuthCtx.Provider value={{ ...state, isAdmin: state.user.role === 'admin', canEdit: state.user.role === 'admin' || state.user.role === 'editor', reload, logout, switchWorkspace }}>
      {children}
    </AuthCtx.Provider>
  );
}

/** Form đăng nhập gọn, dùng trong ngăn Tài khoản khi đang mở Social Listening trên máy chủ (để xem như một tài khoản khác). */
export function LoginForm({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form className="col gap12" onSubmit={async (e) => {
      e.preventDefault();
      setBusy(true);
      setErr(null);
      try {
        await api('/auth/login', { body: { email, password } });
        onDone();
      } catch (ex) {
        setErr((ex as Error).message);
      } finally {
        setBusy(false);
      }
    }}>
      <label className="field"><span>Email</span><input id="alt-email" className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required /></label>
      <label className="field"><span>Mật khẩu</span><input id="alt-password" className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
      {err && <div className="notice bad small">{err}</div>}
      <button type="submit" className="btn primary" style={{ alignSelf: 'flex-start' }} disabled={busy}>{busy ? 'Đang đăng nhập…' : 'Đăng nhập'}</button>
    </form>
  );
}

function Login({ hasUsers, onDone }: { hasUsers: boolean; onDone: () => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await api('/auth/login', { body: { email, password } });
      onDone();
    } catch (ex) {
      setErr((ex as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-wrap">
      <form className="login-card" onSubmit={submit}>
        <div className="row gap8">
          <span className="rail-logo" style={{ margin: 0, width: 34, height: 34 }}><Radar size={18} /></span>
          <b style={{ fontSize: 17 }}>Social Listening</b>
        </div>
        <div>
          <h1 style={{ fontSize: 20 }}>Đăng nhập</h1>
          <p className="muted small" style={{ margin: '4px 0 0' }}>Dùng tài khoản bên vận hành cấp cho bạn.</p>
        </div>
        {!hasUsers && <div className="notice warn small">Chưa có tài khoản nào. Quản trị viên mở Social Listening trên máy chủ (http://127.0.0.1:8787), vào Cài đặt → Thành viên để tạo.</div>}
        <label className="field"><span>Email</span>
          <input id="login-email" className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </label>
        <label className="field"><span>Mật khẩu</span>
          <input id="login-password" className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </label>
        {err && <div className="notice bad small">{err}</div>}
        <button type="submit" className="btn primary" style={{ justifyContent: 'center' }} disabled={busy}>{busy ? 'Đang đăng nhập…' : 'Đăng nhập'}</button>
      </form>
    </div>
  );
}
