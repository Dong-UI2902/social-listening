import { useEffect, useState, type ReactNode } from 'react';
import { Check, Copy, KeyRound, ListPlus, Play, RefreshCw, RotateCcw, ShieldCheck, X } from 'lucide-react';
import { api, useApi } from '../api';
import { Drawer, Empty, PageHead, Pill } from '../components';
import { fmtDate, timeAgo } from '../lib';
import { useMeta } from '../store';
import { MuseSyncBanner } from '../museSync';
import { useAuth } from '../auth';

type Status = {
  public_base_url: string; connector_url: string | null; connector_base: string | null; api_key: string; local_url: string; poll_hours: number;
  last_call: { at: string; method: string; tool: string | null; ok: number; note: string | null } | null;
  calls_24h: number; counts: Array<{ status: string; n: number }>;
  account?: { id: number; name: string } | null;
  paused?: Record<string, string>; run_budget?: number; backfills_per_run?: number; sync?: { needs: string[]; poll_hours: number }; login_needed?: Record<string, string>;
  auto_kick?: { on: boolean; last_at: string | null; wait: string | null } | null;
};
type Workflow = { key: string; label: string; description: string; enabled: number; interval_hours: number; options: number[]; params: { days?: number }; last_task_at: string | null; last_status: string | null };
type Task = {
  id: number; type: string; status: string; source: string; attempts: number; created_at: string; claimed_at: string | null; finished_at: string | null;
  competitor_name: string | null; competitor_color: string | null; error: string | null;
  payload: { request?: string; urls?: string[]; since?: string; channels?: Array<{ platform: string; url: string | null; handle: string | null }> };
  result: { posts?: number; new_posts?: number; new_ads?: number; stories?: number; comments?: number; summary?: string | null; notes?: string | null } | null;
  preview: Record<string, unknown>;
};

const STATUS: Record<string, { label: string; tone: string }> = {
  pending: { label: 'Đang chờ', tone: 'muted' }, claimed: { label: 'Agent đang làm', tone: 'info' }, done: { label: 'Xong', tone: 'good' },
  failed: { label: 'Lỗi', tone: 'bad' }, expired: { label: 'Quá hạn', tone: 'warn' }, cancelled: { label: 'Đã huỷ', tone: 'muted' },
};
const TYPE_LABEL: Record<string, string> = {
  daily_scan: 'Quét bài đăng', story_capture: 'Chụp Story', ad_library: 'Quét Ad Library', refresh_metrics: 'Đọc lại số liệu', backfill: 'Quét lùi', custom: 'Theo yêu cầu',
};
/** Khoảng chờ tối thiểu (giờ) cho quyền Biên tập, khớp với máy chủ. */
const EDITOR_MIN_HOURS: Record<string, number> = { daily_scan: 12, ad_library: 12, refresh_metrics: 12, story_capture: 6 };
const dur = (h: number) => (h < 24 ? `${h} giờ` : h % 24 === 0 ? `${h / 24} ngày` : `${h} giờ`);

async function copy(text: string, done: (m: string) => void) {
  try {
    await navigator.clipboard.writeText(text);
    done('Đã sao chép');
  } catch {
    done('Không sao chép được, hãy bôi đen và copy tay');
  }
}

export default function MusePage() {
  const status = useApi<Status>('/muse/status');
  const wfs = useApi<Workflow[]>('/muse/workflows');
  const [filter, setFilter] = useState('');
  const tasks = useApi<Task[]>('/muse/tasks' + (filter ? `?status=${filter}` : ''));
  const { isAdmin } = useAuth();
  const skill = useApi<{ text: string }>(isAdmin ? '/muse/skill' : null);
  const { competitors } = useMeta();
  const [toast, setToast] = useState<string | null>(null);
  const [baseUrl, setBaseUrl] = useState('');
  const [test, setTest] = useState<{ local_ok: boolean; public_ok: boolean | null; public_error: string | null; tools: string[] } | null>(null);
  const [newTask, setNewTask] = useState<{ competitor_id: string; request: string } | null>(null);
  const [view, setView] = useState<Task | null>(null);
  const [customHours, setCustomHours] = useState<Record<string, string>>({});
  const [kicking, setKicking] = useState(false);

  useEffect(() => { if (status.data) setBaseUrl(status.data.public_base_url); }, [status.data]);
  useEffect(() => {
    const t = setInterval(() => { status.reload(); tasks.reload(); }, 30_000);
    return () => clearInterval(t);
  }, [status.reload, tasks.reload]);

  const flash = (m: string) => { setToast(m); setTimeout(() => setToast(null), m.length > 60 ? 7000 : 3000); };
  const reloadAll = () => { status.reload(); wfs.reload(); tasks.reload(); skill.reload(); };

  async function saveSettings(body: Record<string, unknown>) {
    try {
      await api('/muse/settings', { method: 'PUT', body });
      reloadAll();
      flash('Đã lưu');
    } catch (e) {
      flash((e as Error).message);
    }
  }
  async function patchWf(key: string, body: Record<string, unknown>) {
    try {
      await api(`/muse/workflows/${key}`, { method: 'PATCH', body });
      wfs.reload();
    } catch (e) {
      flash((e as Error).message);
    }
  }

  const s = status.data;
  const lastSeen = s?.last_call?.at;
  const connected = !!lastSeen && Date.now() - new Date(lastSeen.replace(' ', 'T') + 'Z').getTime() < (s!.poll_hours * 2 + 1) * 3_600_000;
  const count = (st: string) => s?.counts.find((c) => c.status === st)?.n ?? 0;

  return (
    <div className="page">
      <PageHead
        title="Agent"
        sub={isAdmin ? 'Agent gọi vào connector Radar theo lịch, nhận việc tool giao, quét đối thủ rồi nộp kết quả thẳng vào tool.' : 'Hàng đợi việc của Agent và tần suất quét. Phần kết nối do bên vận hành quản lý.'}
        right={
          <>
            <span className="row gap8 small">
              {isAdmin && s?.account && <Pill tone="info">{s.account.name}</Pill>}
              {s && s.account === null && <Pill tone="bad">Chưa gán tài khoản Agent</Pill>}
              {connected ? <Pill tone="good"><Check size={12} />Agent đang hoạt động</Pill> : lastSeen ? <Pill tone="warn">Agent lâu chưa ghé</Pill> : <Pill>Chưa kết nối</Pill>}
              <span className="muted">{lastSeen ? `Ghé lần cuối ${timeAgo(lastSeen)} · ${s?.calls_24h} lần gọi/24h` : 'Agent chưa gọi lần nào'}</span>
            </span>
            <button type="button" className="btn" onClick={async () => { const r = await api<{ message: string }>('/muse/plan', { method: 'POST' }); flash(r.message); tasks.reload(); status.reload(); }}><RefreshCw size={14} />Lên việc ngay</button>
            <button type="button" className="btn brand" title="Nhắn Agent vào nhận việc luôn, không đợi tới lịch" disabled={kicking || !count('pending')} onClick={async () => {
              setKicking(true);
              try { const r = await api<{ message: string }>('/muse/kick', { method: 'POST' }); flash(r.message); setTimeout(() => { tasks.reload(); status.reload(); }, 60_000); }
              catch (e) { flash((e as Error).message); }
              finally { setKicking(false); }
            }}><Play size={14} />{kicking ? 'Đang gọi…' : 'Gọi Agent làm ngay'}</button>
          </>
        }
      />
      {s?.auto_kick?.on && count('pending') > 0 && (
        <div className="notice small">
          Social Listening tự gọi Agent vào làm khi có việc chờ mà Agent đang rảnh (kiểm tra 10 phút/lần, gom việc đến hạn gần nhau vào một lượt, không vượt giới hạn mỗi lượt).
          {s.auto_kick.wait ? ` Chưa gọi lúc này: ${s.auto_kick.wait}.` : ' Sẽ gọi ở lần kiểm tra tới.'}
          {s.auto_kick.last_at ? ` Lần tự gọi gần nhất ${timeAgo(s.auto_kick.last_at)}.` : ''}
        </div>
      )}
      <MuseSyncBanner key={JSON.stringify([s?.sync ?? null, s?.login_needed ?? null])} full onDone={reloadAll} />
      {Object.entries(s?.paused ?? {}).length > 0 && (
        <div className="notice warn small">
          <b>Đang tạm dừng vì bị chặn:</b>{' '}
          {Object.entries(s!.paused!).map(([p, until]) => `${p} tới ${new Date(until).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' })}`).join(' · ')}.
          {' '}Việc của nền tảng này nằm chờ, hết giờ dừng Social Listening tự giao lại.
        </div>
      )}

      <div className="grid g-kpi">
        <div className="panel kpi"><div className="lbl">Việc đang chờ</div><div className="val">{count('pending')}</div></div>
        <div className="panel kpi"><div className="lbl">Agent đang làm</div><div className="val">{count('claimed')}</div></div>
        <div className="panel kpi"><div className="lbl">Đã xong</div><div className="val">{count('done')}</div></div>
        <div className="panel kpi"><div className="lbl">Lỗi</div><div className="val" style={{ color: count('failed') ? 'var(--bad)' : undefined }}>{count('failed')}</div></div>
      </div>

      {isAdmin && <AnalysisPanel flash={flash} />}

      <div className={isAdmin ? 'grid g-2' : 'col gap12'}>
        {isAdmin && <section className="panel col gap12">
          <div><span className="eyebrow">Kết nối</span><h3 style={{ fontSize: 15 }}>Cài connector một lần</h3></div>
          <Step n={1} title="Chạy Social Listening và ngrok (tự động)">
            <p className="small muted" style={{ margin: 0 }}>
              Tác vụ Windows <b>Radar Doi Thu</b> tự chạy Social Listening và ngrok mỗi khi đăng nhập máy. Chạy tay nếu cần:
            </p>
            <Cmd text="npm run radar:start" onCopy={flash} />
          </Step>
          <Step n={2} title="Địa chỉ công khai">
            <div className="row gap8">
              <input id="m-base" className="input mono" placeholder="https://ten-mien.ngrok-free.dev" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} aria-label="Địa chỉ công khai" />
              <button type="button" className="btn primary" disabled={baseUrl === s?.public_base_url} onClick={() => saveSettings({ public_base_url: baseUrl })}>Lưu</button>
            </div>
            <div className="notice small">Tên miền ngrok cố định nên khởi động lại máy không đổi địa chỉ. Chỉ khi bạn sửa ô này thì mới phải sửa URL connector trong Agent (tool sẽ nhắc).</div>
          </Step>
          <Step n={3} title="Thêm connector vào Agent">
            {s?.connector_base ? (
              <>
                <p className="small muted" style={{ margin: 0 }}>Nhắn Agent đoạn dưới đây. Khi Agent hỏi cách đăng nhập, chọn <b>API key</b> và dán khoá vào link bảo mật Agent gửi, không dán khoá vào chat.</p>
                <div className="code-box" style={{ maxHeight: 'none' }}>{`Thêm custom connector MCP:
1. URL: ${s.connector_base}
2. Tên: Radar. Đây là tool theo dõi đối thủ của mình. Dùng để nhận việc quét Facebook, Instagram, Threads, TikTok, Ad Library (get_tasks), nộp kết quả (submit_results) và báo lỗi (report_problem).
3. Đăng nhập bằng API key, gửi trong header Authorization: Bearer <key>.`}</div>
                <div className="row gap8 wrap">
                  <button type="button" className="btn sm" onClick={() => copy(`Thêm custom connector MCP:\n1. URL: ${s.connector_base}\n2. Tên: Radar. Đây là tool theo dõi đối thủ của mình. Dùng để nhận việc quét Facebook, Instagram, Threads, TikTok, Ad Library (get_tasks), nộp kết quả (submit_results) và báo lỗi (report_problem).\n3. Đăng nhập bằng API key, gửi trong header Authorization: Bearer <key>.`, flash)}><Copy size={13} />Sao chép tin nhắn</button>
                </div>
                <span className="small" style={{ fontWeight: 600 }}>API key (chỉ dán vào link bảo mật của Agent)</span>
                <Cmd text={s.api_key} onCopy={flash} secret />
              </>
            ) : <p className="small" style={{ margin: 0, color: 'var(--warn)' }}>Lưu địa chỉ ở bước 2 trước.</p>}
            <div className="row gap8 wrap">
              <button type="button" className="btn sm" onClick={async () => setTest(await api('/muse/self-test', { method: 'POST' }))}><ShieldCheck size={13} />Kiểm tra connector</button>
              <button type="button" className="btn sm" onClick={async () => { await api('/muse/rotate-key', { method: 'POST' }); reloadAll(); flash('Đã đổi khoá. Cập nhật địa chỉ mới trong Agent.'); }}><KeyRound size={13} />Đổi khoá</button>
            </div>
            {test && (
              <div className={`notice small ${test.local_ok && test.public_ok !== false ? '' : 'bad'}`}>
                Trong máy: {test.local_ok ? `chạy được (${test.tools.join(', ')})` : 'lỗi'}.{' '}
                Qua tunnel: {test.public_ok == null ? 'chưa có địa chỉ công khai' : test.public_ok ? 'Agent gọi vào được' : `không gọi được (${test.public_error}). Kiểm tra cửa sổ tunnel còn chạy không.`}
              </div>
            )}
          </Step>
          <Step n={4} title="Dán skill vào Agent">
            <div className="row gap8 wrap small">
              <span>Agent ghé nhận việc mỗi</span>
              <select className="select" style={{ width: 'auto' }} value={s?.poll_hours ?? 3} onChange={(e) => saveSettings({ muse_poll_hours: Number(e.target.value) })} aria-label="Agent ghé mỗi">
                {[1, 2, 3, 4, 6, 8, 12].map((h) => <option key={h} value={h}>{h} giờ</option>)}
              </select>
              <span className="muted">Ghé dày thì việc theo yêu cầu được làm sớm hơn nhưng tốn hạn mức Agent hơn.</span>
            </div>
            <div className="notice warn small">Đổi số giờ ở đây <b>chưa đổi lịch của Agent</b>. Sau khi đổi, sao chép skill bên dưới dán đè vào Agent và sửa lịch chạy của Agent cho khớp. Tool sẽ nhắc ở đầu trang cho tới khi bạn bấm “Đã cập nhật trong Agent”.</div>
            <div className="code-box" style={{ maxHeight: 220 }}>{skill.data?.text}</div>
            <button type="button" className="btn primary sm" style={{ alignSelf: 'flex-start' }} onClick={() => copy(skill.data?.text ?? '', flash)}><Copy size={13} />Sao chép skill</button>
          </Step>
        </section>}

        <section className="panel col gap12">
          <div className="panel-head" style={{ marginBottom: 0 }}>
            <div><span className="eyebrow">Workflow</span><h3>Agent làm gì, cách nhau bao lâu</h3></div>
          </div>
          <p className="small muted" style={{ margin: 0 }}>Tool tự tạo việc khi tới hạn. Khoảng chờ tính từ lần làm xong trước.</p>
          <div className="notice small">Bật/tắt, đổi khoảng chờ hay số ngày quét lùi có hiệu lực trong 10 phút. <b>Không cần dán lại skill vào Agent.</b> Mỗi lượt Agent ghé chỉ nhận tối đa {s?.run_budget ?? 6} điểm việc (quét lùi 3, quét bài 2, việc khác 1) để tránh bị chặn.</div>
          {!isAdmin && <div className="notice small">Quyền Biên tập đặt được khoảng chờ tối thiểu: quét bài, Ad Library, đọc lại số liệu 12 giờ; Story 6 giờ. Muốn dày hơn, nhờ bên vận hành.</div>}
          {isAdmin && <div className="row gap12" style={{ alignItems: 'flex-start', padding: '10px 0', borderTop: '1px solid var(--line)' }}>
            <div className="grow minw0">
              <b>Số đối thủ quét lùi mỗi lượt</b>
              <div className="small muted">Quét lùi là việc nặng nhất. Đợt đầu có thể để 2–3 cho nhanh; chạy ổn thì hạ về 1 để tài khoản xem ít bị để ý.</div>
              {(s?.backfills_per_run ?? 1) > 1 && <div className="small" style={{ color: 'var(--warn)' }}>Đang để {s?.backfills_per_run}: mỗi lượt nặng hơn, dễ bị Facebook/Instagram chặn tạm thời hơn. Nhớ hạ về 1 sau đợt đầu.</div>}
            </div>
            <select className="select" style={{ width: 'auto' }} value={s?.backfills_per_run ?? 1} onChange={(e) => saveSettings({ muse_backfills_per_run: Number(e.target.value) })} aria-label="Số đối thủ quét lùi mỗi lượt">
              {[1, 2, 3].map((n) => <option key={n} value={n}>{n} đối thủ{n === 1 ? ' (an toàn)' : ''}</option>)}
            </select>
          </div>}
          {wfs.data?.map((w) => {
            // Biên tập không chọn được mốc dày hơn mức tối thiểu (máy chủ cũng chặn).
            const minH = isAdmin ? 0 : EDITOR_MIN_HOURS[w.key] ?? 0;
            const opts = [...new Set([...w.options.filter((h) => h >= minH), w.interval_hours])].sort((a, b) => a - b);
            const custom = customHours[w.key];
            return (
              <div key={w.key} className="row gap12" style={{ alignItems: 'flex-start', padding: '10px 0', borderTop: '1px solid var(--line)' }}>
                <button type="button" className={'switch' + (w.enabled ? ' on' : '')} style={{ marginTop: 2 }} aria-pressed={!!w.enabled} aria-label={`Bật ${w.label}`} onClick={() => patchWf(w.key, { enabled: !w.enabled })} />
                <div className="grow minw0">
                  <b>{w.label}</b>
                  <div className="small muted">{w.description}</div>
                  <div className="small muted">{w.last_task_at ? `Việc gần nhất ${timeAgo(w.last_task_at)} · ${STATUS[w.last_status ?? '']?.label ?? w.last_status}` : 'Chưa có việc nào'}</div>
                </div>
                {w.key === 'backfill' ? (
                  <label className="row gap4 small">Lùi
                    <select className="select" style={{ width: 'auto' }} value={w.params.days ?? 30} onChange={(e) => patchWf(w.key, { params: { days: Number(e.target.value) } })} aria-label="Số ngày quét lùi">
                      {[7, 14, 30, 60, 90].map((d) => <option key={d} value={d}>{d} ngày</option>)}
                    </select>
                  </label>
                ) : custom !== undefined ? (
                  <span className="row gap4 small">
                    <input className="input" type="number" min={1} max={336} style={{ width: 70 }} value={custom} onChange={(e) => setCustomHours({ ...customHours, [w.key]: e.target.value })} aria-label="Số giờ" />giờ
                    <button type="button" className="btn sm" onClick={async () => { await patchWf(w.key, { interval_hours: Number(custom) }); const c = { ...customHours }; delete c[w.key]; setCustomHours(c); }}>Lưu</button>
                  </span>
                ) : (
                  <label className="row gap4 small">Mỗi
                    <select className="select" style={{ width: 'auto' }} value={w.interval_hours}
                      onChange={(e) => (e.target.value === 'custom' ? setCustomHours({ ...customHours, [w.key]: String(w.interval_hours) }) : patchWf(w.key, { interval_hours: Number(e.target.value) }))}
                      aria-label={`Khoảng chờ ${w.label}`}>
                      {opts.map((h) => <option key={h} value={h}>{dur(h)}</option>)}
                      <option value="custom">Tự nhập…</option>
                    </select>
                  </label>
                )}
              </div>
            );
          })}
        </section>
      </div>

      <section className="panel col gap12">
        <div className="panel-head" style={{ marginBottom: 0 }}>
          <div><span className="eyebrow">Hàng đợi</span><h3>Việc giao cho Agent</h3></div>
          <div className="row gap8 wrap">
            <div className="seg" role="group" aria-label="Lọc trạng thái">
              {[['', 'Tất cả'], ['pending', 'Chờ'], ['claimed', 'Đang làm'], ['done', 'Xong'], ['failed', 'Lỗi']].map(([v, l]) => (
                <button type="button" key={v} className={filter === v ? 'on' : ''} onClick={() => setFilter(v)}>{l}</button>
              ))}
            </div>
            <button type="button" className="btn brand sm" onClick={() => setNewTask({ competitor_id: '', request: '' })}><ListPlus size={14} />Giao việc cho Agent</button>
          </div>
        </div>
        <div className="table-wrap">
          <table>
            <thead><tr><th>#</th><th>Việc</th><th>Đối thủ</th><th>Trạng thái</th><th>Tạo lúc</th><th>Kết quả</th><th></th></tr></thead>
            <tbody>
              {tasks.data?.map((t) => (
                <tr key={t.id} style={{ cursor: 'pointer' }} onClick={() => setView(t)}>
                  <td className="num muted">{t.id}</td>
                  <td><b>{TYPE_LABEL[t.type] ?? t.type}</b>{t.type === 'custom' && <div className="small muted clamp2" style={{ maxWidth: 320 }}>{t.payload.request}</div>}</td>
                  <td>{t.competitor_name ? <span className="row gap8"><i className="dot" style={{ background: t.competitor_color ?? '#999' }} />{t.competitor_name}</span> : '—'}</td>
                  <td><Pill tone={STATUS[t.status]?.tone}>{STATUS[t.status]?.label ?? t.status}</Pill>{t.attempts > 1 && <span className="small muted"> · lần {t.attempts}</span>}</td>
                  <td className="small">{fmtDate(t.created_at, true)}</td>
                  <td className="small">
                    {t.status === 'done' && t.result ? (t.result.summary ? <span className="clamp2" style={{ maxWidth: 280 }}>{t.result.summary}</span> : `${t.result.posts ?? 0} bài · ${t.result.new_ads ?? 0} ads · ${t.result.stories ?? 0} story`)
                      : t.error ? <span style={{ color: 'var(--bad)' }} className="clamp2">{t.error}</span> : '—'}
                  </td>
                  <td onClick={(e) => e.stopPropagation()} style={{ whiteSpace: 'nowrap' }}>
                    {(t.status === 'pending' || t.status === 'claimed') && <button type="button" className="icon-btn sm" aria-label="Huỷ việc" title="Huỷ" onClick={async () => { await api(`/muse/tasks/${t.id}/cancel`, { method: 'POST' }); tasks.reload(); status.reload(); }}><X size={14} /></button>}
                    {(t.status === 'failed' || t.status === 'expired' || t.status === 'cancelled') && <button type="button" className="icon-btn sm" aria-label="Giao lại" title="Giao lại" onClick={async () => { await api(`/muse/tasks/${t.id}/retry`, { method: 'POST' }); tasks.reload(); status.reload(); }}><RotateCcw size={14} /></button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!tasks.data?.length && <Empty title="Chưa có việc nào">Thêm đối thủ có kênh chọn cách thu thập “Agent”, tool sẽ tự lên việc. Hoặc bấm “Giao việc cho Agent”.</Empty>}
        </div>
      </section>

      <Drawer open={!!newTask} onClose={() => setNewTask(null)} title={<b>Giao việc cho Agent</b>}>
        {newTask && (
          <>
            <p className="small muted" style={{ margin: 0 }}>Agent nhận việc ở lần ghé tiếp theo (tối đa {s?.poll_hours ?? 3} giờ nữa). Kết quả hiện trong hàng đợi và đổ vào dashboard.</p>
            <label className="field"><span>Đối thủ</span>
              <select id="t-comp" className="select" value={newTask.competitor_id} onChange={(e) => setNewTask({ ...newTask, competitor_id: e.target.value })}>
                <option value="">(Không gắn đối thủ)</option>
                {competitors.filter((c) => !c.archived && !c.is_demo).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
            <label className="field"><span>Yêu cầu</span>
              <textarea id="t-req" className="textarea" style={{ minHeight: 160 }} value={newTask.request} onChange={(e) => setNewTask({ ...newTask, request: e.target.value })}
                placeholder="Ví dụ: Soi toàn bộ chiến dịch 12.12 của đối thủ này: bài đăng, quảng cáo, livestream, mức giảm giá, quà tặng. Tóm tắt thông điệp chính." />
            </label>
            <div className="suggest">
              {['Đọc hết comment bài viral nhất tuần này, gom lý do khen chê.', 'Liệt kê creator đang hợp tác và nội dung họ làm trong 14 ngày qua.', 'Kiểm tra trang web/Shopee của đối thủ: sản phẩm mới, giá, combo.'].map((x) => (
                <button type="button" key={x} className="btn sm" onClick={() => setNewTask({ ...newTask, request: x })}>{x}</button>
              ))}
            </div>
            <div className="row gap8">
              <button type="button" className="btn primary" disabled={!newTask.request.trim()} onClick={async () => {
                await api('/muse/tasks', { body: { competitor_id: newTask.competitor_id ? Number(newTask.competitor_id) : null, request: newTask.request } });
                setNewTask(null); tasks.reload(); status.reload(); flash('Đã giao việc');
              }}><Play size={14} />Giao việc</button>
              <button type="button" className="btn" onClick={() => setNewTask(null)}>Huỷ</button>
            </div>
          </>
        )}
      </Drawer>

      <Drawer open={!!view} onClose={() => setView(null)} title={view && <b>Việc #{view.id} · {TYPE_LABEL[view.type] ?? view.type}</b>}>
        {view && (
          <>
            <div className="row gap8 wrap"><Pill tone={STATUS[view.status]?.tone}>{STATUS[view.status]?.label}</Pill>{view.competitor_name && <span>{view.competitor_name}</span>}</div>
            <dl className="kv">
              <dt>Tạo lúc</dt><dd>{fmtDate(view.created_at, true)}</dd>
              <dt>Agent nhận</dt><dd>{view.claimed_at ? fmtDate(view.claimed_at, true) : '—'}</dd>
              <dt>Xong lúc</dt><dd>{view.finished_at ? fmtDate(view.finished_at, true) : '—'}</dd>
              <dt>Số lần nhận</dt><dd>{view.attempts}</dd>
            </dl>
            {view.error && <div className="notice bad">{view.error}</div>}
            {view.result?.summary && <div><div className="eyebrow">Nhận định của Agent</div><p style={{ whiteSpace: 'pre-wrap' }}>{view.result.summary}</p></div>}
            {view.result?.notes && <div><div className="eyebrow">Ghi chú của Agent</div><p style={{ whiteSpace: 'pre-wrap' }}>{view.result.notes}</p></div>}
            <div><div className="eyebrow">Agent nhận được</div><div className="code-box">{JSON.stringify(view.preview, null, 2)}</div></div>
          </>
        )}
      </Drawer>
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <div className="row gap12" style={{ alignItems: 'flex-start' }}>
      <span className="step-n">{n}</span>
      <div className="col gap8 grow minw0"><b>{title}</b>{children}</div>
    </div>
  );
}

function Cmd({ text, onCopy, secret }: { text: string; onCopy: (m: string) => void; secret?: boolean }) {
  const [show, setShow] = useState(!secret);
  return (
    <div className="cmd">
      <span className="mono truncate grow">{show ? text : /\/mcp\/.+$/.test(text) ? text.replace(/\/mcp\/.+$/, '/mcp/••••••••') : '••••••••••••' + text.slice(-4)}</span>
      {secret && <button type="button" className="btn sm" onClick={() => setShow(!show)}>{show ? 'Ẩn' : 'Hiện'}</button>}
      <button type="button" className="icon-btn sm" aria-label="Sao chép" onClick={() => copy(text, onCopy)}><Copy size={13} /></button>
    </div>
  );
}

type Analysis = {
  engine: string; chat_url: string; waiting_posts: number; last_kick: string | null;
  counts: Array<{ status: string; n: number }>;
  jobs: Array<{ id: number; status: string; attempts: number; created_at: string; finished_at: string | null; posts: number; ads: number; comments: number; error: string | null; result: string | null }>;
};


const ANALYSIS_FIRST_MSG =`Chat này chỉ dùng để phân tích dữ liệu cho Radar. Mỗi khi mình nhắn, bạn chỉ dùng 2 tool của connector Radar: get_analysis_tasks để nhận dữ liệu và submit_analysis để nộp kết quả dạng JSON đúng mẫu trong dữ liệu. Không gọi get_tasks, không mở trình duyệt. Trả lời "OK" nếu đã hiểu, chưa cần làm gì.`;

/** Phân tích bài bằng một chat Agent riêng (hoặc AI trong Cài đặt). */
function AnalysisPanel({ flash }: { flash: (m: string) => void }) {
  const a = useApi<Analysis>('/analysis');
  const st = useApi<Status & { analysis_engine?: string; analysis_chat_url?: string }>('/muse/status');
  const [chat, setChat] = useState('');
  useEffect(() => { setChat(st.data?.analysis_chat_url ?? ''); }, [st.data]);
  useEffect(() => { const t = setInterval(a.reload, 30_000); return () => clearInterval(t); }, [a.reload]);
  const n = (s: string) => a.data?.counts.find((c) => c.status === s)?.n ?? 0;
  const engine = st.data?.analysis_engine ?? 'muse';
  async function save(body: Record<string, unknown>) {
    try { await api('/muse/settings', { method: 'PUT', body }); st.reload(); a.reload(); flash('Đã lưu'); } catch (e) { flash((e as Error).message); }
  }
  const usingMuse = engine === 'muse' && !!st.data?.analysis_chat_url;
  return (
    <section className="panel col gap12">
      <div className="panel-head" style={{ marginBottom: 0 }}>
        <div><span className="eyebrow">Phân tích</span><h3>Gắn nhãn bài, comment, quảng cáo</h3></div>
        <div className="row gap8">
          <span className="small muted">{a.data?.waiting_posts ?? 0} bài chưa phân tích · {n('pending')} việc chờ · {n('claimed')} đang làm · {n('done')} xong{n('failed') ? ` · ${n('failed')} lỗi` : ''}</span>
          <button type="button" className="btn brand sm" disabled={!usingMuse} title={usingMuse ? 'Nhắn chat phân tích vào làm luôn' : 'Cần chọn Agent và dán link chat phân tích'} onClick={async () => {
            try { const r = await api<{ message: string }>('/analysis/kick', { method: 'POST' }); flash(r.message); setTimeout(a.reload, 60_000); } catch (e) { flash((e as Error).message); }
          }}><Play size={13} />Gọi chat phân tích</button>
        </div>
      </div>
      <div className="row gap12 wrap small">
        <label className="row gap4">Ai phân tích
          <select className="select" style={{ width: 'auto' }} value={engine} onChange={(e) => save({ analysis_engine: e.target.value })} aria-label="Ai phân tích">
            <option value="muse">Chat phân tích của Agent</option>
            <option value="llm">AI trong Cài đặt</option>
          </select>
        </label>
        <span className="muted">{usingMuse ? 'Mỗi 30 phút Social Listening chia bài mới thành việc (20 bài/việc) và nhắn chat phân tích vào làm.' : engine === 'muse' ? 'Chưa có link chat phân tích: tạm dùng AI trong Cài đặt.' : 'Mỗi 30 phút gửi bài mới cho AI trong Cài đặt.'}</span>
      </div>
      {engine === 'muse' && (
        <>
          <div className="notice small">
            Cách tạo chat phân tích: mở Agent trong hồ sơ InviBrowser, tạo chat mới, nhắn đoạn dưới đây, rồi chép địa chỉ chat trên thanh trình duyệt dán vào ô "Link chat phân tích".
            Nút "Gọi Agent làm ngay" (việc quét) luôn mở chat mới, không nhắn vào chat phân tích.
          </div>
          <div className="code-box" style={{ maxHeight: 'none' }}>{ANALYSIS_FIRST_MSG}</div>
          <button type="button" className="btn sm" style={{ alignSelf: 'flex-start' }} onClick={() => copy(ANALYSIS_FIRST_MSG, flash)}><Copy size={13} />Sao chép tin nhắn</button>
          <div className="row gap8">
            <input className="input mono" placeholder="Link chat phân tích " value={chat} onChange={(e) => setChat(e.target.value)} aria-label="Link chat phân tích" />
            <button type="button" className="btn primary" disabled={chat === (st.data?.analysis_chat_url ?? '')} onClick={() => save({ muse_analysis_chat_url: chat })}>Lưu</button>
          </div>
        </>
      )}
      {!!a.data?.jobs.length && (
        <div className="small muted">
          Việc gần nhất: {a.data.jobs.slice(0, 5).map((j) => `#${j.id} ${STATUS[j.status]?.label ?? j.status} (${j.posts ? `${j.posts} bài` : j.ads ? `${j.ads} QC` : `${j.comments} comment`}${j.error ? `, ${j.error}` : ''})`).join(' · ')}
          {a.data.last_kick && ` · gọi chat lần cuối ${timeAgo(a.data.last_kick)}`}
        </div>
      )}
    </section>
  );
}
