import { useState } from 'react';
import { NavLink, useParams } from 'react-router-dom';
import { Bot, Building2, Copy, Eye, EyeOff, Plus, RefreshCw } from 'lucide-react';
import { api, useApi } from '../api';
import { useAuth } from '../auth';
import { Drawer, PageHead, Pill } from '../components';
import { timeAgo } from '../lib';
import { Members } from './Members';

type Ws = { id: number; name: string; muse_account_id: number | null; archived: number; leads_enabled: number; pain_enabled: number; social_enabled: number; shopee_enabled: number; created_at: string; account_name: string | null; competitors: number; users: number; pending: number; last_done: string | null };
type Account = {
  id: number; name: string; invi_profile_id: string | null; poll_hours: number; backfills_per_run: number; analysis_chat_url: string | null; archived: number;
  auto_kick: number; auto_kick_at: string | null; auto_kick_wait: string | null; api_key: string; connector_url: string | null; workspaces: Array<{ id: number; name: string }>; pending: number; claimed: number; last_call: string | null;
  login_needed: Record<string, string>; pauses: Record<string, string>; sync: { needs: string[] };
};

/** Trang Vận hành: khách hàng (workspace) và tài khoản Agent phục vụ họ. */
export default function Customers() {
  const { tab = 'khach' } = useParams();
  return (
    <div className="page">
      <PageHead title="Khách hàng" sub="Mỗi khách một workspace riêng: đối thủ, thương hiệu, ngữ cảnh, thành viên và dữ liệu tách biệt. Bên mình vận hành các tài khoản Agent và gán khách cho từng tài khoản." />
      <nav className="tabs" aria-label="Phần quản lý">
        <NavLink to="/khach-hang" className={() => (tab === 'khach' ? 'on' : '')}><Building2 size={15} />Khách hàng</NavLink>
        <NavLink to="/khach-hang/agent" className={() => (tab === 'agent' ? 'on' : '')}><Bot size={15} />Tài khoản Agent</NavLink>
      </nav>
      {tab === 'agent' ? <Accounts /> : <Workspaces />}
    </div>
  );
}

function useAct(reload: () => void) {
  const [err, setErr] = useState<string | null>(null);
  const act = async (fn: () => Promise<unknown>) => {
    setErr(null);
    try {
      await fn();
      reload();
      return true;
    } catch (e) {
      setErr((e as Error).message);
      return false;
    }
  };
  return { err, act };
}

function Workspaces() {
  const { workspace, switchWorkspace } = useAuth();
  const { data, reload } = useApi<Ws[]>('/workspaces');
  const { data: accounts } = useApi<Account[]>('/muse-accounts');
  const { err, act } = useAct(reload);
  const [draft, setDraft] = useState<{ name: string; muse_account_id: number | '' } | null>(null);
  const [rename, setRename] = useState<{ id: number; name: string } | null>(null);
  const [members, setMembers] = useState<Ws | null>(null);
  const liveAccounts = (accounts ?? []).filter((a) => !a.archived);

  return (
    <section className="panel col gap12">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div>
          <h3 style={{ fontSize: 15 }}>Danh sách khách</h3>
          <p className="small muted" style={{ margin: '2px 0 0' }}>Bấm <b>Mở</b> để xem và làm việc trong workspace của khách (đối thủ, thương hiệu, Agent, báo cáo đều đổi theo). Khách đăng nhập chỉ thấy workspace của mình.</p>
        </div>
        <button type="button" className="btn brand sm" onClick={() => setDraft({ name: '', muse_account_id: liveAccounts[0]?.id ?? '' })}><Plus size={13} />Thêm khách</button>
      </div>
      {err && <div className="notice bad small">{err}</div>}
      <div className="table-wrap">
        <table>
          <thead><tr><th>Khách</th><th>Tài khoản Agent</th><th>Đối thủ</th><th title="Tổng quan, Explorer, Thương hiệu, Đối thủ">Mạng XH</th><th title="Theo dõi shop và từ khoá Shopee">Shopee</th><th title="Khách đang bực, Lead, Xưởng đối thủ. Agent ghi thêm tên + link hồ sơ người comment">Tìm khách FFM</th><th>Thành viên</th><th>Việc chờ</th><th>Quét gần nhất</th><th></th></tr></thead>
          <tbody>
            {data?.map((w) => (
              <tr key={w.id} style={{ opacity: w.archived ? 0.5 : 1 }}>
                <td>
                  <b>{w.name}</b>{w.id === workspace?.id && <> <Pill tone="brand">Đang xem</Pill></>}{w.archived ? <> <Pill>Lưu trữ</Pill></> : null}
                </td>
                <td>
                  <select className="select" style={{ width: 'auto' }} value={w.muse_account_id ?? ''} aria-label={`Tài khoản Agent của ${w.name}`}
                    onChange={(e) => act(() => api(`/workspaces/${w.id}`, { method: 'PATCH', body: { muse_account_id: e.target.value ? Number(e.target.value) : null } }))}>
                    <option value="">Chưa gán</option>
                    {liveAccounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </select>
                </td>
                <td>{w.competitors}</td>
                {([['social_enabled', 'Mạng xã hội'], ['shopee_enabled', 'Shopee'], ['leads_enabled', 'Tìm khách FFM']] as const).map(([k, label]) => (
                  <td key={k}><button type="button" className={'switch' + (w[k] ? ' on' : '')} aria-pressed={!!w[k]} aria-label={`Bật phân hệ ${label} cho ${w.name}`}
                    onClick={() => act(async () => { await api(`/workspaces/${w.id}`, { method: 'PATCH', body: { [k]: !w[k] } }); if (w.id === workspace?.id) window.location.reload(); })} /></td>
                ))}
                <td><button type="button" className="btn sm" onClick={() => setMembers(w)}>{w.users} tài khoản</button></td>
                <td>{w.pending}</td>
                <td className="small muted">{w.last_done ? timeAgo(w.last_done) : 'Chưa quét'}</td>
                <td style={{ whiteSpace: 'nowrap', textAlign: 'right' }}>
                  {!w.archived && <button type="button" className="btn sm primary" onClick={() => switchWorkspace(w.id)}>Mở</button>}{' '}
                  <button type="button" className="btn sm" onClick={() => setRename({ id: w.id, name: w.name })}>Đổi tên</button>{' '}
                  {w.id !== 1 && (
                    <button type="button" className="btn sm" onClick={() => act(() => api(`/workspaces/${w.id}`, { method: 'PATCH', body: { archived: !w.archived } }))}>{w.archived ? 'Mở lại' : 'Lưu trữ'}</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="small muted" style={{ margin: 0 }}>Lưu trữ: tạm ngừng quét và ẩn khỏi ô chuyển khách, dữ liệu vẫn giữ. Đổi tài khoản Agent: việc đang chờ sẽ do tài khoản mới nhận ở lượt tới.</p>

      <Drawer open={!!draft} onClose={() => setDraft(null)} title={<b>Thêm khách</b>}>
        {draft && (
          <form className="col gap12" onSubmit={async (e) => {
            e.preventDefault();
            if (await act(() => api('/workspaces', { body: { name: draft.name, muse_account_id: draft.muse_account_id || null } }))) setDraft(null);
          }}>
            <label className="field"><span>Tên khách hàng</span><input id="ws-name" className="input" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} required /></label>
            <label className="field"><span>Tài khoản Agent phục vụ</span>
              <select id="ws-acc" className="select" value={draft.muse_account_id} onChange={(e) => setDraft({ ...draft, muse_account_id: e.target.value ? Number(e.target.value) : '' })}>
                <option value="">Chưa gán</option>
                {liveAccounts.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.workspaces.length} khách)</option>)}
              </select>
              <small>Agent chỉ nhận việc và đọc dữ liệu của các khách gán cho nó.</small>
            </label>
            <p className="small muted" style={{ margin: 0 }}>Social Listening tạo sẵn bộ ngữ cảnh mặc định và lịch quét mặc định cho khách mới. Sau khi tạo, bấm Mở để thêm đối thủ và thương hiệu của khách.</p>
            {err && <div className="notice bad small">{err}</div>}
            <div className="row gap8"><button type="submit" className="btn primary">Tạo khách</button><button type="button" className="btn" onClick={() => setDraft(null)}>Huỷ</button></div>
          </form>
        )}
      </Drawer>

      <Drawer open={!!rename} onClose={() => setRename(null)} title={<b>Đổi tên khách</b>}>
        {rename && (
          <form className="col gap12" onSubmit={async (e) => {
            e.preventDefault();
            if (await act(() => api(`/workspaces/${rename.id}`, { method: 'PATCH', body: { name: rename.name } }))) setRename(null);
          }}>
            <label className="field"><span>Tên</span><input id="ws-rename" className="input" value={rename.name} onChange={(e) => setRename({ ...rename, name: e.target.value })} required /></label>
            <div className="row gap8"><button type="submit" className="btn primary">Lưu</button><button type="button" className="btn" onClick={() => setRename(null)}>Huỷ</button></div>
          </form>
        )}
      </Drawer>

      <Drawer open={!!members} onClose={() => { setMembers(null); reload(); }} title={<b>Tài khoản đăng nhập · {members?.name}</b>} wide>
        {members && <Members workspaceId={members.id} />}
      </Drawer>
    </section>
  );
}

function Secret({ value }: { value: string }) {
  const [show, setShow] = useState(false);
  return (
    <span className="row gap8" style={{ minWidth: 0 }}>
      <code className="truncate" style={{ maxWidth: 360 }}>{show ? value : '•'.repeat(Math.min(24, value.length))}</code>
      <button type="button" className="icon-btn sm" aria-label={show ? 'Ẩn' : 'Hiện'} onClick={() => setShow(!show)}>{show ? <EyeOff size={13} /> : <Eye size={13} />}</button>
      <button type="button" className="icon-btn sm" aria-label="Chép" onClick={() => navigator.clipboard.writeText(value)}><Copy size={13} /></button>
    </span>
  );
}

type InviProfile = { id: string; label: string; status: string; group: string | null; tags: string[]; used_by: string | null };
type ProfilesApi = { data: InviProfile[] | null; error: string | null; loading: boolean; reload: () => void };

/** Chọn hồ sơ InviBrowser từ danh sách trên máy chạy Social Listening; không kết nối được InviBrowser thì nhập ID tay. */
function ProfilePicker({ value, onChange, profiles, accountId }: { value: string; onChange: (v: string) => void; profiles: ProfilesApi; accountId?: number }) {
  const [manual, setManual] = useState(false);
  const list = profiles.data ?? [];
  const known = !value || list.some((p) => p.id.toLowerCase() === value.toLowerCase());
  const typing = manual || !!profiles.error || (!!profiles.data && !known);
  return (
    <label className="field"><span>Hồ sơ InviBrowser</span>
      {typing ? (
        <input id="acc-profile" className="input mono" value={value} onChange={(e) => onChange(e.target.value.trim())} placeholder="vd b01950bd-…" />
      ) : (
        <select id="acc-profile" className="select" value={value} disabled={profiles.loading && !profiles.data} onChange={(e) => onChange(e.target.value)}>
          <option value="">{profiles.loading && !profiles.data ? 'Đang tải hồ sơ từ InviBrowser…' : 'Chọn hồ sơ'}</option>
          {list.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}{p.group ? ` · ${p.group}` : ''}{p.used_by && !(accountId && value.toLowerCase() === p.id.toLowerCase()) ? ` (đang dùng cho ${p.used_by})` : ''}
            </option>
          ))}
        </select>
      )}
      <small className="row gap8" style={{ flexWrap: 'wrap' }}>
        {profiles.error ? <span className="bad">{profiles.error} Tạm nhập ID tay.</span> : <span>Hồ sơ đã đăng nhập tài khoản Agent này. Social Listening mở hồ sơ để nhắn "làm ngay" và gọi chat phân tích.</span>}
        {!profiles.error && <button type="button" className="link-btn" onClick={() => { if (typing && !known) onChange(''); setManual(!typing); }}>{typing ? 'Chọn từ danh sách' : 'Nhập ID tay'}</button>}
        <button type="button" className="link-btn" onClick={profiles.reload}>Tải lại danh sách</button>
      </small>
    </label>
  );
}

function Accounts() {
  const { data, reload } = useApi<Account[]>('/muse-accounts');
  const profiles = useApi<InviProfile[]>('/muse-accounts/invi-profiles');
  const { err, act } = useAct(reload);
  const [edit, setEdit] = useState<Partial<Account> & { id?: number } | null>(null);
  const [skill, setSkill] = useState<{ name: string; text: string } | null>(null);
  const [test, setTest] = useState<Record<number, string>>({});
  const [confirmKey, setConfirmKey] = useState<number | null>(null);

  async function selfTest(a: Account) {
    setTest({ ...test, [a.id]: 'Đang kiểm tra…' });
    try {
      const r = await api<{ local_ok: boolean; public_ok: boolean | null; public_error: string | null; tools: string[] }>(`/muse-accounts/${a.id}/self-test`, { method: 'POST' });
      setTest({ ...test, [a.id]: `${r.local_ok ? 'Trong máy: chạy' : 'Trong máy: lỗi'} · ${r.public_ok == null ? 'chưa có địa chỉ công khai' : r.public_ok ? 'Qua tunnel: chạy' : `Qua tunnel: lỗi ${r.public_error ?? ''}`} · ${r.tools.length} tool` });
    } catch (e) {
      setTest({ ...test, [a.id]: (e as Error).message });
    }
  }

  return (
    <section className="col gap12">
      <div className="panel row" style={{ justifyContent: 'space-between' }}>
        <div>
          <h3 style={{ fontSize: 15 }}>Tài khoản Agent</h3>
          <p className="small muted" style={{ margin: '2px 0 0' }}>Mỗi tài khoản Agent có link connector và khoá riêng, một hồ sơ InviBrowser đã đăng nhập Agent, và tuỳ chọn một chat phân tích. Một tài khoản phục vụ được nhiều khách; Social Listening tự chia việc vừa sức cho từng tài khoản.</p>
        </div>
        <button type="button" className="btn brand sm" onClick={() => setEdit({ name: '', poll_hours: 3, backfills_per_run: 1, invi_profile_id: '', analysis_chat_url: '' })}><Plus size={13} />Thêm tài khoản</button>
      </div>
      {err && <div className="notice bad small">{err}</div>}
      {data?.map((a) => (
        <div key={a.id} className="panel col gap12" style={{ opacity: a.archived ? 0.55 : 1 }}>
          <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <div className="row gap8">
              <Bot size={16} /><b>{a.name}</b>
              {a.archived ? <Pill>Lưu trữ</Pill> : a.last_call ? <Pill tone="good">Ghé {timeAgo(a.last_call)}</Pill> : <Pill tone="warn">Chưa ghé lần nào</Pill>}
              {a.sync.needs.length > 0 && <Pill tone="warn">Cần cập nhật trong Agent: {a.sync.needs.map((n) => (n === 'skill' ? 'skill' : n === 'url' ? 'địa chỉ' : 'khoá')).join(', ')}</Pill>}
              {Object.keys(a.login_needed).length > 0 && <Pill tone="bad">Cần đăng nhập lại: {Object.keys(a.login_needed).join(', ')}</Pill>}
              {Object.keys(a.pauses).filter((p) => Date.parse(a.pauses[p]) > Date.now()).map((p) => <Pill key={p} tone="warn">Tạm dừng {p}</Pill>)}
            </div>
            <div className="row gap8">
              <button type="button" className="btn sm" onClick={() => setEdit(a)}>Sửa</button>
              <button type="button" className="btn sm" onClick={() => selfTest(a)}>Tự kiểm tra</button>
              <button type="button" className="btn sm" onClick={async () => setSkill({ name: a.name, text: (await api<{ text: string }>(`/muse-accounts/${a.id}/skill`)).text })}>Xem skill</button>
            </div>
          </div>
          {test[a.id] && <div className="notice small">{test[a.id]}</div>}
          <dl className="kv">
            <dt>Phục vụ</dt><dd>{a.workspaces.length ? a.workspaces.map((w) => w.name).join(', ') : <span className="muted">Chưa gán khách nào</span>}</dd>
            <dt>Việc</dt><dd>{a.pending} chờ · {a.claimed} đang làm · lịch chạy mỗi {a.poll_hours} giờ · quét lùi {a.backfills_per_run} đối thủ/lượt</dd>
            <dt>Tự gọi Agent</dt><dd>{a.auto_kick
              ? <>Bật{a.auto_kick_at ? ` · lần gần nhất ${new Date(a.auto_kick_at).toLocaleString('vi-VN')}` : ''}{a.pending > 0 && a.auto_kick_wait ? <span className="muted"> · chưa gọi: {a.auto_kick_wait}</span> : null}</>
              : <span className="muted">Tắt: chỉ đợi Agent tự ghé theo lịch</span>}</dd>
            <dt>Link connector</dt><dd>{a.connector_url ? <Secret value={a.connector_url} /> : <span className="muted">Chưa có địa chỉ công khai (Cài đặt / trang Agent)</span>}</dd>
            <dt>Khoá</dt><dd className="row gap8"><Secret value={a.api_key} />
              {confirmKey === a.id
                ? <button type="button" className="btn danger sm" onClick={async () => { if (await act(() => api(`/muse-accounts/${a.id}/rotate-key`, { method: 'POST' }))) setConfirmKey(null); }}>Đổi khoá? Agent phải dán lại link</button>
                : <button type="button" className="btn sm" onClick={() => setConfirmKey(a.id)}><RefreshCw size={12} />Đổi khoá</button>}
            </dd>
            <dt>Hồ sơ InviBrowser</dt><dd>{a.invi_profile_id
              ? (() => { const p = profiles.data?.find((x) => x.id.toLowerCase() === a.invi_profile_id!.toLowerCase()); return p ? <>{p.label}{p.group ? <span className="muted"> · {p.group}</span> : null}</> : <><code>{a.invi_profile_id}</code>{profiles.data ? <span className="muted"> · không thấy trong InviBrowser</span> : null}</>; })()
              : <span className="muted">Chưa có (không gọi Agent làm ngay được)</span>}</dd>
            <dt>Chat phân tích</dt><dd>{a.analysis_chat_url ? <a href={a.analysis_chat_url} target="_blank" rel="noreferrer">{a.analysis_chat_url}</a> : <span className="muted">Chưa có: khách của tài khoản này dùng AI trong Cài đặt để phân tích</span>}</dd>
          </dl>
          {a.sync.needs.length > 0 && (
            <div className="row gap8">
              <span className="small muted">Đã dán link/khoá/skill mới vào tài khoản Agent này?</span>
              <button type="button" className="btn sm" onClick={() => act(() => api(`/muse-accounts/${a.id}/synced`, { method: 'POST' }))}>Đã cập nhật</button>
            </div>
          )}
        </div>
      ))}

      <Drawer open={!!edit} onClose={() => setEdit(null)} title={<b>{edit?.id ? `Sửa ${edit.name}` : 'Thêm tài khoản Agent'}</b>}>
        {edit && (
          <form className="col gap12" onSubmit={async (e) => {
            e.preventDefault();
            const body = { name: edit.name, invi_profile_id: edit.invi_profile_id ?? '', analysis_chat_url: edit.analysis_chat_url ?? '', poll_hours: edit.poll_hours, backfills_per_run: edit.backfills_per_run, auto_kick: edit.auto_kick ?? 1, ...(edit.id ? { archived: edit.archived ?? 0 } : {}) };
            if (await act(() => (edit.id ? api(`/muse-accounts/${edit.id}`, { method: 'PATCH', body }) : api('/muse-accounts', { body })))) setEdit(null);
          }}>
            <label className="field"><span>Tên gợi nhớ</span><input id="acc-name" className="input" value={edit.name ?? ''} onChange={(e) => setEdit({ ...edit, name: e.target.value })} required /></label>
            <ProfilePicker value={edit.invi_profile_id ?? ''} accountId={edit.id} onChange={(v) => setEdit({ ...edit, invi_profile_id: v })} profiles={profiles} />
            <label className="field"><span>Link chat phân tích (tuỳ chọn)</span>
              <input id="acc-chat" className="input" value={edit.analysis_chat_url ?? ''} onChange={(e) => setEdit({ ...edit, analysis_chat_url: e.target.value })} placeholder="https://muse.ai/…" />
              <small>Một chat riêng trong tài khoản Agent này, chỉ dùng để gắn nhãn dữ liệu. Để trống thì dùng AI trong Cài đặt.</small>
            </label>
            <div className="row gap12">
              <label className="field" style={{ flex: 1 }}><span>Lịch chạy (giờ)</span><input id="acc-poll" className="input" type="number" min={1} max={24} value={edit.poll_hours ?? 3} onChange={(e) => setEdit({ ...edit, poll_hours: Number(e.target.value) })} /></label>
              <label className="field" style={{ flex: 1 }}><span>Quét lùi mỗi lượt</span><input id="acc-bf" className="input" type="number" min={1} max={3} value={edit.backfills_per_run ?? 1} onChange={(e) => setEdit({ ...edit, backfills_per_run: Number(e.target.value) })} /></label>
            </div>
            <label className="row gap8 small"><input type="checkbox" checked={(edit.auto_kick ?? 1) === 1} onChange={(e) => setEdit({ ...edit, auto_kick: e.target.checked ? 1 : 0 })} />Có việc chờ mà Agent đang rảnh thì Social Listening tự gọi Agent vào làm luôn (cần ID hồ sơ InviBrowser)</label>
            {edit.id && (
              <label className="row gap8 small"><input type="checkbox" checked={!!edit.archived} onChange={(e) => setEdit({ ...edit, archived: e.target.checked ? 1 : 0 })} />Lưu trữ tài khoản (chỉ được khi không còn phục vụ khách nào)</label>
            )}
            {err && <div className="notice bad small">{err}</div>}
            <div className="row gap8"><button type="submit" className="btn primary">{edit.id ? 'Lưu' : 'Tạo tài khoản'}</button><button type="button" className="btn" onClick={() => setEdit(null)}>Huỷ</button></div>
            {!edit.id && <p className="small muted" style={{ margin: 0 }}>Tạo xong: chép link connector vào phần Connectors của tài khoản Agent đó, dán skill, đặt lịch chạy, rồi bấm Tự kiểm tra.</p>}
          </form>
        )}
      </Drawer>

      <Drawer open={!!skill} onClose={() => setSkill(null)} title={<b>Skill cho {skill?.name}</b>} wide>
        {skill && (
          <div className="col gap8">
            <button type="button" className="btn sm" style={{ alignSelf: 'flex-start' }} onClick={() => navigator.clipboard.writeText(skill.text)}><Copy size={13} />Chép skill</button>
            <pre className="small" style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{skill.text}</pre>
          </div>
        )}
      </Drawer>
    </section>
  );
}
