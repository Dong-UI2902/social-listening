import { useState } from 'react';
import { KeyRound, Plus, Trash2 } from 'lucide-react';
import { api, useApi } from '../api';
import { Drawer, Pill } from '../components';
import { timeAgo } from '../lib';

type Role = 'admin' | 'editor' | 'viewer';
type Member = { id: number; email: string; name: string; role: Role; disabled: number; created_at: string; last_login_at: string | null; workspace_id: number | null; workspace_name: string | null };
type Ws = { id: number; name: string; archived: number };

/**
 * Quản lý thành viên: ai được đăng nhập Social Listening từ xa, với quyền gì, thuộc khách nào.
 * workspaceId: chỉ hiện và tạo thành viên của một khách (dùng trong trang Khách hàng).
 */
export function Members({ workspaceId }: { workspaceId?: number }) {
  const { data, reload } = useApi<Member[]>(workspaceId ? `/users?workspace=${workspaceId}` : '/users');
  const { data: wss } = useApi<Ws[]>('/workspaces');
  const [draft, setDraft] = useState<{ email: string; name: string; role: Role; password: string; workspace_id: number | null } | null>(null);
  const [reset, setReset] = useState<{ id: number; name: string; password: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [confirmDel, setConfirmDel] = useState<number | null>(null);
  const activeWs = (wss ?? []).filter((w) => !w.archived);

  async function act(fn: () => Promise<unknown>) {
    setErr(null);
    try {
      await fn();
      reload();
      return true;
    } catch (e) {
      setErr((e as Error).message);
      return false;
    }
  }

  const wsSelect = (value: number | null, onChange: (v: number) => void, id?: string, label?: string) => (
    <select id={id} className="select" style={{ width: 'auto' }} value={value ?? ''} aria-label={label} onChange={(e) => onChange(Number(e.target.value))}>
      <option value="" disabled>Chọn khách hàng</option>
      {activeWs.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
    </select>
  );

  return (
    <section className="panel col gap12">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div>
          <h3 style={{ fontSize: 15 }}>Thành viên</h3>
          <p className="small muted" style={{ margin: '2px 0 0' }}>
            {workspaceId
              ? <>Tài khoản đăng nhập của khách này. Họ chỉ thấy dữ liệu của chính họ. <b>Xem</b>: dashboard, Explorer, chat AI. <b>Biên tập</b>: thêm sửa đối thủ, ngữ cảnh, lịch quét (tối thiểu 12 giờ).</>
              : <>Người được mở Social Listening từ xa. <b>Vận hành</b> (bên mình): thấy mọi khách, cài đặt, tài khoản Agent. <b>Biên tập</b>/<b>Xem</b>: gắn với đúng một khách, chỉ thấy dữ liệu của khách đó.</>}
          </p>
        </div>
        <button type="button" className="btn brand sm" onClick={() => setDraft({ email: '', name: '', role: workspaceId ? 'editor' : 'viewer', password: '', workspace_id: workspaceId ?? null })}><Plus size={13} />Thêm thành viên</button>
      </div>
      {err && <div className="notice bad small">{err}</div>}
      <div className="table-wrap">
        <table>
          <thead><tr><th>Tên</th><th>Email</th><th>Quyền</th>{!workspaceId && <th>Khách hàng</th>}<th>Đăng nhập gần nhất</th><th>Hoạt động</th><th></th></tr></thead>
          <tbody>
            {data?.map((m) => (
              <tr key={m.id} style={{ opacity: m.disabled ? 0.5 : 1 }}>
                <td><b>{m.name}</b></td>
                <td className="small">{m.email}</td>
                <td>
                  <select className="select" style={{ width: 'auto' }} value={m.role} aria-label={`Quyền của ${m.name}`}
                    onChange={(e) => {
                      const role = e.target.value as Role;
                      // Chuyển Vận hành thành Biên tập/Xem thì phải gắn một khách: mặc định khách đang mở.
                      const ws = role !== 'admin' && !m.workspace_id ? (workspaceId ?? activeWs[0]?.id) : undefined;
                      act(() => api(`/users/${m.id}`, { method: 'PATCH', body: { role, ...(ws ? { workspace_id: ws } : {}) } }));
                    }}>
                    <option value="viewer">Xem</option>
                    <option value="editor">Biên tập</option>
                    {!workspaceId && <option value="admin">Vận hành</option>}
                  </select>
                </td>
                {!workspaceId && (
                  <td>{m.role === 'admin' ? <span className="small muted">Mọi khách</span> : wsSelect(m.workspace_id, (v) => act(() => api(`/users/${m.id}`, { method: 'PATCH', body: { workspace_id: v } })), undefined, `Khách hàng của ${m.name}`)}</td>
                )}
                <td className="small muted">{m.last_login_at ? timeAgo(m.last_login_at) : 'Chưa đăng nhập'}</td>
                <td><button type="button" className={'switch' + (m.disabled ? '' : ' on')} aria-pressed={!m.disabled} aria-label={`Cho ${m.name} đăng nhập`}
                  onClick={() => act(() => api(`/users/${m.id}`, { method: 'PATCH', body: { disabled: !m.disabled } }))} /></td>
                <td style={{ whiteSpace: 'nowrap', textAlign: 'right' }}>
                  <button type="button" className="icon-btn sm" title="Đặt lại mật khẩu" aria-label="Đặt lại mật khẩu" onClick={() => setReset({ id: m.id, name: m.name, password: '' })}><KeyRound size={14} /></button>{' '}
                  {confirmDel === m.id ? (
                    <button type="button" className="btn danger sm" onClick={async () => { if (await act(() => api(`/users/${m.id}`, { method: 'DELETE' }))) setConfirmDel(null); }}>Xoá hẳn?</button>
                  ) : (
                    <button type="button" className="icon-btn sm" title="Xoá" aria-label="Xoá thành viên" onClick={() => setConfirmDel(m.id)}><Trash2 size={14} /></button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!data?.length && <p className="small muted" style={{ padding: 14, margin: 0 }}>{workspaceId ? 'Khách này chưa có tài khoản đăng nhập.' : 'Chưa có thành viên. Thêm ít nhất một tài khoản Vận hành để có thể đăng nhập từ xa.'}</p>}
      </div>

      <Drawer open={!!draft} onClose={() => setDraft(null)} title={<b>Thêm thành viên</b>}>
        {draft && (
          <form className="col gap12" onSubmit={async (e) => {
            e.preventDefault();
            if (await act(() => api('/users', { body: draft }))) setDraft(null);
          }}>
            <label className="field"><span>Tên hiển thị</span><input id="m-name" className="input" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} required /></label>
            <label className="field"><span>Email</span><input id="m-email" className="input" type="email" autoComplete="off" value={draft.email} onChange={(e) => setDraft({ ...draft, email: e.target.value })} required /></label>
            <label className="field"><span>Quyền</span>
              <select id="m-role" className="select" value={draft.role} onChange={(e) => setDraft({ ...draft, role: e.target.value as Role })}>
                <option value="viewer">Xem</option>
                <option value="editor">Biên tập</option>
                {!workspaceId && <option value="admin">Vận hành (bên mình)</option>}
              </select>
            </label>
            {draft.role !== 'admin' && !workspaceId && (
              <label className="field"><span>Khách hàng</span>
                {wsSelect(draft.workspace_id, (v) => setDraft({ ...draft, workspace_id: v }), 'm-ws')}
                <small>Tài khoản chỉ thấy dữ liệu của khách này.</small>
              </label>
            )}
            <label className="field"><span>Mật khẩu tạm</span>
              <input id="m-pass" className="input" type="text" autoComplete="new-password" minLength={8} value={draft.password} onChange={(e) => setDraft({ ...draft, password: e.target.value })} required />
              <small>Ít nhất 8 ký tự. Bạn tự đặt, gửi riêng cho người đó và dặn họ đổi ở mục Tài khoản sau khi đăng nhập.</small>
            </label>
            {err && <div className="notice bad small">{err}</div>}
            <div className="row gap8"><button type="submit" className="btn primary">Tạo tài khoản</button><button type="button" className="btn" onClick={() => setDraft(null)}>Huỷ</button></div>
          </form>
        )}
      </Drawer>

      <Drawer open={!!reset} onClose={() => setReset(null)} title={<b>Đặt lại mật khẩu {reset?.name}</b>}>
        {reset && (
          <form className="col gap12" onSubmit={async (e) => {
            e.preventDefault();
            if (await act(() => api(`/users/${reset.id}`, { method: 'PATCH', body: { password: reset.password } }))) setReset(null);
          }}>
            <p className="small muted" style={{ margin: 0 }}>Người này sẽ bị đăng xuất khỏi mọi thiết bị và phải đăng nhập lại bằng mật khẩu mới.</p>
            <label className="field"><span>Mật khẩu mới</span><input id="r-pass" className="input" type="text" autoComplete="new-password" minLength={8} value={reset.password} onChange={(e) => setReset({ ...reset, password: e.target.value })} required /></label>
            {err && <div className="notice bad small">{err}</div>}
            <div className="row gap8"><button type="submit" className="btn primary">Đặt lại</button><button type="button" className="btn" onClick={() => setReset(null)}>Huỷ</button></div>
          </form>
        )}
      </Drawer>
      <Pill tone="muted">Mật khẩu được mã hoá (scrypt), không ai đọc lại được, kể cả bên vận hành.</Pill>
    </section>
  );
}
