import { useState } from 'react';
import { Download, FileSpreadsheet, FileText, Printer, RefreshCw } from 'lucide-react';
import { api, qs, useApi } from '../api';
import { useAuth } from '../auth';
import { Empty, MultiSelect, PageHead, Pill } from '../components';
import { useMeta } from '../store';

type Saved = { name: string; size: number; modified: string; type: 'pdf' | 'xlsx' };

const PERIODS = [
  { days: 7, label: '7 ngày' }, { days: 14, label: '14 ngày' }, { days: 30, label: '30 ngày' }, { days: 90, label: '90 ngày' },
];

export default function ReportPage() {
  const { competitors, platforms } = useMeta();
  const { canEdit } = useAuth();
  const [days, setDays] = useState(7);
  // Khoảng tuỳ chỉnh: bật thì dùng from/to thay cho số ngày.
  const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  const [custom, setCustom] = useState(false);
  const [from, setFrom] = useState(new Date(Date.now() + 7 * 3600_000 - 6 * 86_400_000).toISOString().slice(0, 10));
  const [to, setTo] = useState(today);
  const rangeOk = !custom || (!!from && !!to && from <= to);
  const dd = (s: string) => `${s.slice(8, 10)}/${s.slice(5, 7)}`;
  const periodText = custom ? `${dd(from)} – ${dd(to)}` : `${days} ngày`;
  const [comps, setComps] = useState<string[]>([]);
  const [plats, setPlats] = useState<string[]>([]);
  const saved = useApi<Saved[]>('/reports');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const query = qs(custom ? { from, to, competitor: comps, platform: plats } : { days, competitor: comps, platform: plats });
  const compOpts = competitors.filter((c) => !c.archived).map((c) => ({ value: String(c.id), label: c.name, color: c.color }));
  const platOpts = Object.entries(platforms).filter(([k, p]) => p.ready && !['ad_library', 'website', 'other'].includes(k)).map(([k, p]) => ({ value: k, label: p.label, color: p.color }));

  return (
    <div className="page" style={{ maxWidth: 1100 }}>
      <PageHead title="Báo cáo" sub="Xuất báo cáo theo khoảng thời gian, đối thủ và kênh. PDF để gửi sếp hoặc khách, Excel để team tự lọc số liệu." />

      <section className="panel col gap16">
        <div><span className="eyebrow">Tạo báo cáo</span><h3 style={{ fontSize: 15, marginTop: 2 }}>Chọn phạm vi</h3></div>
        <div className="row gap12 wrap">
          <div className="seg" role="group" aria-label="Khoảng thời gian">
            {PERIODS.map((p) => <button type="button" key={p.days} className={!custom && days === p.days ? 'on' : ''} onClick={() => { setDays(p.days); setCustom(false); }}>{p.label}</button>)}
            <button type="button" className={custom ? 'on' : ''} onClick={() => setCustom(true)}>Tuỳ chỉnh</button>
          </div>
          {custom && (
            <span className="row gap8 small">
              <label className="row gap4">Từ <input className="input" type="date" value={from} max={to || today} onChange={(e) => setFrom(e.target.value)} aria-label="Từ ngày" /></label>
              <label className="row gap4">đến <input className="input" type="date" value={to} min={from || undefined} max={today} onChange={(e) => setTo(e.target.value)} aria-label="Đến ngày" /></label>
              {!rangeOk && <span style={{ color: 'var(--bad)' }}>“Từ” phải trước “đến”.</span>}
            </span>
          )}
          <MultiSelect label="Tất cả đối thủ" options={compOpts} value={comps} onChange={setComps} />
          <MultiSelect label="Mọi kênh" options={platOpts} value={plats} onChange={setPlats} />
        </div>
        <div className="grid g-2">
          <div className="report-option">
            <span className="mini-ico"><FileText size={16} /></span>
            <div className="grow">
              <b>Báo cáo PDF</b>
              <p className="small muted" style={{ margin: '2px 0 10px' }}>Bản trình bày khổ A4: nhận định của AI, so sánh đối thủ, xu hướng, content, quảng cáo, sản phẩm, KOC/KOL, khách hàng, khuyến mãi.</p>
              <a className={'btn primary sm' + (rangeOk ? '' : ' disabled')} aria-disabled={!rangeOk} href={rangeOk ? `/bao-cao/in${query}` : undefined} target="_blank" rel="noreferrer"><Printer size={13} />Mở bản in, lưu PDF</a>
            </div>
          </div>
          <div className="report-option">
            <span className="mini-ico"><FileSpreadsheet size={16} /></span>
            <div className="grow">
              <b>File Excel</b>
              <p className="small muted" style={{ margin: '2px 0 10px' }}>8 sheet số liệu thô: tổng quan, bài đăng, quảng cáo, sản phẩm, KOC/KOL, comment khách hàng, khuyến mãi, story. Có sẵn bộ lọc ở mỗi cột.</p>
              <a className={'btn sm' + (rangeOk ? '' : ' disabled')} aria-disabled={!rangeOk} href={rangeOk ? `/api/export/xlsx${query}` : undefined}><Download size={13} />Tải Excel</a>
            </div>
          </div>
        </div>
      </section>

      <section className="panel col gap12">
        <div className="panel-head" style={{ marginBottom: 0 }}>
          <div><span className="eyebrow">Tự động</span><h3>Báo cáo đã lưu</h3></div>
          {canEdit && (
            <button type="button" className="btn sm" disabled={busy || !rangeOk} onClick={async () => {
              setBusy(true); setMsg(null);
              try { setMsg((await api<{ message: string }>('/reports/generate', { body: custom ? { from, to } : { days } })).message); saved.reload(); }
              catch (e) { setMsg((e as Error).message); }
              finally { setBusy(false); }
            }}><RefreshCw size={13} />{busy ? 'Đang tạo… (khoảng 1 phút)' : `Tạo báo cáo ${periodText} ngay`}</button>
          )}
        </div>
        <p className="small muted" style={{ margin: 0 }}>Báo cáo chỉ tạo khi bạn bấm. Bản tạo bằng nút trên được lưu ở đây để tải lại; muốn tải ngay theo bộ lọc thì dùng nút PDF/Excel phía trên.</p>
        {msg && <div className="notice small">{msg}</div>}
        {saved.data?.length ? (
          <div className="table-wrap">
            <table>
              <thead><tr><th>File</th><th>Loại</th><th>Dung lượng</th><th>Tạo lúc</th><th></th></tr></thead>
              <tbody>
                {saved.data.map((f) => (
                  <tr key={f.name}>
                    <td className="mono small">{f.name}</td>
                    <td>{f.type === 'pdf' ? <Pill tone="bad">PDF</Pill> : <Pill tone="good">Excel</Pill>}</td>
                    <td className="small muted num">{(f.size / 1024).toFixed(0)} KB</td>
                    <td className="small muted">{new Date(f.modified).toLocaleString('vi-VN')}</td>
                    <td style={{ textAlign: 'right' }}><a className="btn sm" href={`/api/reports/${encodeURIComponent(f.name)}`}><Download size={13} />Tải</a></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <Empty title="Chưa có báo cáo đã lưu">Bấm “Tạo báo cáo ngay” để tạo và lưu một bản PDF + Excel.</Empty>}
      </section>
    </div>
  );
}
