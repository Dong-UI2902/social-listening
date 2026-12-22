import { useRef, useState } from 'react';
import { CheckCheck, Copy, Play, Upload } from 'lucide-react';
import { api, useApi } from '../api';
import { Empty, PageHead, Pill } from '../components';
import { fmtDate, timeAgo } from '../lib';
import { useMeta } from '../store';

type Job = { name: string; label: string; description: string; cron: string; default_cron: string; enabled: number; last_run_at: string | null; last_status: string | null; last_message: string | null; running: boolean };
type Run = { id: number; job: string; started_at: string; finished_at: string | null; status: string; message: string | null };
type Imp = { id: number; filename: string; competitor: string | null; source: string; imported_at: string; status: string; stats: string | null; error: string | null };
type Alert = { id: number; severity: string; title: string; body: string | null; created_at: string; read: number; competitor_name: string | null };

const CRON_HINT: Record<string, string> = {
  '*/5 * * * *': 'mỗi 5 phút', '*/10 * * * *': 'mỗi 10 phút', '*/30 * * * *': 'mỗi 30 phút', '0 * * * *': 'đầu mỗi giờ', '10 * * * *': 'phút 10 mỗi giờ',
  '0 6 * * *': '6:00 sáng mỗi ngày', '0 7 * * *': '7:00 sáng mỗi ngày', '0 8 * * *': '8:00 sáng mỗi ngày',
};

export default function Automation() {
  const jobs = useApi<{ jobs: Job[]; runs: Run[] }>('/jobs');
  const imports = useApi<Imp[]>('/imports');
  const alerts = useApi<{ unread: number; items: Alert[] }>('/alerts');
  const skill = useApi<{ text: string }>('/muse-skill');
  const settings = useApi<Record<string, string>>('/settings');
  const { reloadAlerts, reloadCompetitors } = useMeta();
  const [busy, setBusy] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [cronEdit, setCronEdit] = useState<Record<string, string>>({});
  const fileRef = useRef<HTMLInputElement>(null);

  const flash = (m: string) => { setToast(m); setTimeout(() => setToast(null), 3500); };

  async function runNow(name: string) {
    setBusy(name);
    try {
      const r = await api<{ status: string; message: string }>(`/jobs/${name}/run`, { method: 'POST' });
      flash(r.message.split('\n')[0]);
      jobs.reload(); imports.reload(); alerts.reload(); reloadAlerts(); reloadCompetitors();
    } finally {
      setBusy(null);
    }
  }
  async function patchJob(name: string, body: Record<string, unknown>) {
    try {
      await api(`/jobs/${name}`, { method: 'PATCH', body });
      jobs.reload();
      flash('Đã cập nhật lịch');
    } catch (e) {
      flash((e as Error).message);
    }
  }
  async function upload(files: FileList | null) {
    if (!files?.length) return;
    for (const f of Array.from(files)) {
      try {
        const content = JSON.parse(await f.text());
        const r = await api<{ stats: Array<{ competitor: string; new_posts: number; new_ads: number }> }>('/import', { body: { filename: f.name, content } });
        flash(r.stats.map((s) => `${s.competitor}: +${s.new_posts} bài, +${s.new_ads} ads`).join(' · '));
      } catch (e) {
        flash(`${f.name}: ${(e as Error).message}`);
      }
    }
    imports.reload(); reloadCompetitors(); alerts.reload(); reloadAlerts();
    if (fileRef.current) fileRef.current.value = '';
  }

  return (
    <div className="page">
      <PageHead title="Tự động hoá" sub="Lịch chạy của tool: lên việc cho Agent, thu thập qua API, AI phân tích, tính cảnh báo." />
      <div className="notice">Agent nhận việc và nộp kết quả qua connector. Cài đặt connector, chỉnh khoảng chờ giữa các lần quét và xem hàng đợi ở trang <a href="/agent"><b>Agent</b></a>.</div>

      <section className="panel">
        <div className="panel-head">
          <div><span className="eyebrow">Lịch chạy</span><h3>Tác vụ tự động</h3></div>
          <span className="small muted">Giờ Việt Nam · cú pháp cron: phút giờ ngày tháng thứ</span>
        </div>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Bật</th><th>Tác vụ</th><th>Lịch</th><th>Lần chạy gần nhất</th><th></th></tr></thead>
            <tbody>
              {jobs.data?.jobs.map((j) => {
                const val = cronEdit[j.name] ?? j.cron;
                return (
                  <tr key={j.name}>
                    <td><button type="button" className={'switch' + (j.enabled ? ' on' : '')} aria-pressed={!!j.enabled} aria-label={`Bật ${j.label}`} onClick={() => patchJob(j.name, { enabled: !j.enabled })} /></td>
                    <td><b>{j.label}</b><div className="small muted">{j.description}</div></td>
                    <td style={{ minWidth: 190 }}>
                      <div className="row gap4">
                        <input className="input mono" style={{ width: 130 }} value={val} aria-label={`Lịch ${j.label}`} onChange={(e) => setCronEdit({ ...cronEdit, [j.name]: e.target.value })} />
                        {val !== j.cron && <button type="button" className="btn sm" onClick={() => patchJob(j.name, { cron: val })}>Lưu</button>}
                      </div>
                      <div className="small muted">{CRON_HINT[val] ?? ''}</div>
                    </td>
                    <td>
                      {j.last_run_at ? (
                        <div className="col">
                          <span className="row gap8">{j.last_status === 'ok' ? <Pill tone="good">Ổn</Pill> : j.last_status === 'error' ? <Pill tone="bad">Lỗi</Pill> : <Pill>{j.last_status}</Pill>}<span className="small muted">{timeAgo(j.last_run_at)}</span></span>
                          <span className="small muted clamp2" style={{ maxWidth: 380 }}>{j.last_message}</span>
                        </div>
                      ) : <span className="muted small">Chưa chạy</span>}
                    </td>
                    <td><button type="button" className="btn sm" disabled={busy === j.name} onClick={() => runNow(j.name)}><Play size={13} />{busy === j.name ? 'Đang chạy…' : 'Chạy ngay'}</button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <div className="grid g-2">
        <section className="panel col gap12">
          <div className="panel-head" style={{ marginBottom: 0 }}>
            <div><span className="eyebrow">Dự phòng</span><h3>Skill lưu file lên Drive</h3></div>
            <button type="button" className="btn primary sm" onClick={async () => {
              try { await navigator.clipboard.writeText(skill.data?.text ?? ''); flash('Đã sao chép skill. Dán vào Agent.'); } catch { flash('Không sao chép được, hãy bôi đen và copy tay.'); }
            }}><Copy size={13} />Sao chép</button>
          </div>
          <p className="small muted" style={{ margin: 0 }}>Chỉ dùng khi không thêm được connector. Agent lưu file JSON vào Google Drive, tool đọc từ thư mục inbox (<span className="mono">{settings.data?.inbox_dir}</span>, đổi ở Cài đặt).</p>
          <div className="code-box">{skill.data?.text}</div>
        </section>

        <section className="panel col gap12">
          <div className="panel-head" style={{ marginBottom: 0 }}>
            <div><span className="eyebrow">Nhập dữ liệu</span><h3>File đã nhập</h3></div>
            <div className="row gap8">
              <input ref={fileRef} type="file" accept=".json,application/json" multiple hidden onChange={(e) => upload(e.target.files)} />
              <button type="button" className="btn sm" onClick={() => fileRef.current?.click()}><Upload size={13} />Tải file JSON lên</button>
            </div>
          </div>
          <div className="table-wrap">
            <table>
              <thead><tr><th>File</th><th>Đối thủ</th><th>Kết quả</th><th>Lúc</th></tr></thead>
              <tbody>
                {imports.data?.map((i) => {
                  const s = i.stats ? JSON.parse(i.stats) : null;
                  return (
                    <tr key={i.id}>
                      <td className="small"><span className="truncate" style={{ maxWidth: 180 }}>{i.filename}</span><span className="muted">{i.source}</span></td>
                      <td>{i.competitor ?? '—'}</td>
                      <td className="small">{i.status === 'ok' ? `+${s?.new_posts ?? 0} bài · +${s?.new_ads ?? 0} ads · ${s?.comments ?? 0} cmt` : <span style={{ color: 'var(--bad)' }}>{i.error}</span>}</td>
                      <td className="small muted">{fmtDate(i.imported_at, true)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {!imports.data?.length && <Empty title="Chưa nhập file nào" />}
          </div>
        </section>
      </div>

      <section className="panel">
        <div className="panel-head">
          <div><span className="eyebrow">Cảnh báo</span><h3>Tất cả cảnh báo {alerts.data?.unread ? <Pill tone="brand">{alerts.data.unread} chưa đọc</Pill> : null}</h3></div>
          <button type="button" className="btn sm" onClick={async () => { await api('/alerts/read-all', { method: 'POST' }); alerts.reload(); reloadAlerts(); }}><CheckCheck size={13} />Đánh dấu đã đọc</button>
        </div>
        {alerts.data?.items.length ? (
          <div className="alert-list">
            {alerts.data.items.map((a) => (
              <div key={a.id} className={'alert-item' + (a.read ? ' read' : '')}>
                <span className={`sev s-${a.severity}`} />
                <div className="row gap12">
                  <div className="grow"><div>{a.title}</div>{a.body && <div className="small muted clamp2">{a.body}</div>}<div className="small muted">{timeAgo(a.created_at)}</div></div>
                  {!a.read && <button type="button" className="btn sm" onClick={async () => { await api(`/alerts/${a.id}/read`, { method: 'POST' }); alerts.reload(); reloadAlerts(); }}>Đã xem</button>}
                </div>
              </div>
            ))}
          </div>
        ) : <Empty title="Chưa có cảnh báo" />}
      </section>

      <section className="panel">
        <div className="panel-head"><div><span className="eyebrow">Nhật ký</span><h3>Các lần chạy gần đây</h3></div></div>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Tác vụ</th><th>Bắt đầu</th><th>Kết quả</th><th>Chi tiết</th></tr></thead>
            <tbody>
              {jobs.data?.runs.map((r) => (
                <tr key={r.id}>
                  <td>{jobs.data?.jobs.find((j) => j.name === r.job)?.label ?? r.job}</td>
                  <td className="small">{fmtDate(r.started_at, true)}</td>
                  <td>{r.status === 'ok' ? <Pill tone="good">Ổn</Pill> : r.status === 'error' ? <Pill tone="bad">Lỗi</Pill> : <Pill>{r.status}</Pill>}</td>
                  <td className="small muted" style={{ whiteSpace: 'pre-wrap' }}>{r.message}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!jobs.data?.runs.length && <Empty title="Chưa có lần chạy nào" />}
        </div>
      </section>
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}
