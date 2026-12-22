import { useEffect, useState } from 'react';
import { Download, ExternalLink, Plus, RefreshCw, Search, Trash2, Upload } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { ImportDrawer, QueueStrip, TodayBox, SupplierTab, CareTab, type Queue } from './LeadsExtra';
import { PerDayCell, RuleHits, SellerBlock, SellerSuggest, VolumeBlock, type RuleHit, type SellerInfo, type Vitality, type Volume } from './LeadsVolume';
import { api, qs, useApi } from '../api';
import { Drawer, Empty, PageHead, Pill } from '../components';
import { fmtNum } from '../lib';
import { useAuth } from '../auth';

type Shop = {
  id: number; ext_id: string; name: string | null; title: string | null; url: string | null; icon_url: string | null; country: string | null;
  category: string | null; sub_category: string | null; opened_at: string | null; active_listings: number | null; digital_listings: number | null;
  avg_price_usd: number | null; favorites: number | null; reviews: number | null; rating: number | null; sales_lifetime: number | null;
  est_monthly: number | null; est_last_month: number | null; est_trend_3m: number | null; data_as_of: string | null; status: string; note: string | null;
  source: string | null; first_seen: string; last_checked: string | null; snapshots: number; platform: string;
  contact_name: string | null; contact_url: string | null; pain: string | null; pain_text: string | null;
  per_day: number | null; per_day_kind: 'observed' | 'estimated' | 'unknown'; observed_days: number | null; tier: 'A' | 'B' | 'C' | 'unknown'; fit: 'high' | 'partial' | 'low';
  owner_name: string | null; links: string[]; reviews_read_at: string | null; profile_read_at?: string | null;
  supplier?: { name: string | null; p: number; confirmed: boolean; place: string | null } | null; assignee?: string | null; next_action_at?: string | null;
  last_contact_at?: string | null; group_name?: string | null; contact_email?: string | null; contact_phone?: string | null; supplier_confirmed?: string | null;
  score: number; fit_score?: number | null; intent_score?: number | null; coverage?: number; production_mode?: string | null;
  grade: Grade; score_parts: Array<{ key: string; label: string; points: number; max: number; reason: string; missing?: boolean }>; fit_products: string[];
  excluded_reason?: string | null;
  volume?: Volume; vitality?: Vitality; seller?: SellerInfo | null; rule_hits?: RuleHit[]; tags?: string[];
};
type Grade = 'hot' | 'warm' | 'later' | 'below' | 'dead' | 'digital' | 'excluded' | 'customer';
type Summary = {
  ready: boolean; credits: { remaining: number | null; at: string | null }; tiers: { A: number; B: number; min: number }; total: number; profile_configured: boolean;
  by_tier: Record<string, number>; by_grade: Record<Grade, number>; reviews_read: number; profile_read?: number; supplier_known?: number; queue?: Queue; by_status: Record<string, number>; searches: Array<{ query: string; results: number; credits: number; created_at: string }>;
};
const GRADE: Record<Grade, [string, string]> = {
  hot: ['Nóng', 'bad'], warm: ['Ấm', 'warn'], later: ['Để sau', 'muted'], below: ['Dưới ngưỡng', 'muted'], dead: ['Không có đơn', 'muted'], digital: ['Bán file số', 'muted'],
  excluded: ['Ngoài khả năng xưởng', 'muted'], customer: ['Đang là khách', 'good'],
};
type Review = { rating: number | null; text: string; item: string | null; author: string | null; reviewed_at: string | null; pains: string[] };

const MISSING_LABEL: Record<string, string> = { scale: 'volume', growth: 'xu hướng', fit: 'link shop', pain: 'review', contact: 'trang shop' };
export const MODE_LABEL: Record<string, string> = { digital: 'Bán file số', self: 'Tự sản xuất', outsourced: 'Thuê xưởng' };

/** Hai điểm tách riêng: Fit (hợp với xưởng) và Intent (dấu hiệu cần đổi xưởng). Chưa đo thì ghi "?" chứ không chấm 0. */
function ScoreCell({ s }: { s: Shop }) {
  const missing = (s.score_parts ?? []).filter((x) => x.missing).map((x) => MISSING_LABEL[x.key] ?? x.label);
  const fit = s.fit_score ?? null, intent = s.intent_score ?? null;
  return (
    <span title={(s.score_parts ?? []).map((x) => `${x.label}: ${x.missing ? 'chưa đo' : `${x.points}/${x.max}`} · ${x.reason}`).join('\n')} style={{ whiteSpace: 'nowrap' }}>
      <span className="small muted">Fit</span> <b style={{ fontSize: 15 }}>{fit ?? '?'}</b>{' '}
      <span className="small muted">· Intent</span> <b style={{ fontSize: 15 }}>{intent ?? '?'}</b>{' '}
      {s.grade && <Pill tone={GRADE[s.grade][1]}>{GRADE[s.grade][0]}</Pill>}
      {s.grade === 'excluded' && s.excluded_reason && <div className="small muted">{s.excluded_reason}</div>}
      {missing.length > 0 && s.grade !== 'excluded' && <div className="small muted">chưa đo: {missing.join(', ')}</div>}
    </span>
  );
}

export const STATUS: Record<string, string> = {
  new: 'Mới', watching: 'Đang theo dõi', qualified: 'Đủ chuẩn', rejected: 'Không đạt', contacted: 'Đã liên hệ', customer: 'Thành khách',
};
/** Lý do Không đạt (khớp server/services/feedback.ts). */
const SHOP_REASONS: Record<string, string> = {
  small: 'Quá nhỏ', product: 'Sai sản phẩm', self: 'Tự sản xuất', happy: 'Hài lòng xưởng hiện tại', nocontact: 'Không liên hệ được',
  digital: 'Bán file số', closed: 'Shop ngừng bán', other: 'Khác',
};
const STATUS_TONE: Record<string, string> ={ new: 'info', watching: 'muted', qualified: 'good', rejected: 'bad', contacted: 'brand', customer: 'good' };
const FIT: Record<string, [string, string]> = { high: ['Cao', 'good'], partial: ['Một phần', 'warn'], low: ['Thấp', 'muted'] };
const TIER_TONE: Record<string, string> = { A: 'good', B: 'brand', C: 'muted', unknown: 'muted' };
const n = (x: number) => x.toLocaleString('vi-VN');
const day = (s: string | null | undefined) => (s ? s.slice(0, 10).split('-').reverse().join('/') : '—');
const ageDays = (s: string | null) => (s ? Math.max(0, Math.floor((Date.now() - Date.parse(s)) / 86_400_000)) : null);

function PerDay({ s }: { s: Shop }) {
  if (s.volume) return <PerDayCell v={s.volume} vit={s.vitality} />;
  if (s.per_day == null) return <span className="muted small">chưa biết</span>;
  return <b>{fmtNum(s.per_day)}</b>;
}

export default function LeadsPage() {
  const { canEdit } = useAuth();
  const [params, setParams] = useSearchParams();
  const supplier = params.get('supplier') ?? '';
  const [importing, setImporting] = useState(false);
  const sum = useApi<Summary>('/leads/summary');
  const [status, setStatus] = useState('');
  const [tier, setTier] = useState('');
  const [fit, setFit] = useState('');
  const [grade, setGrade] = useState('');
  const [sort, setSort] = useState('score');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<number | null>(() => Number(params.get('open')) || null);
  const [finder, setFinder] = useState(false);
  const list = useApi<Shop[]>('/leads/shops' + qs({ status, tier, fit, grade, sort, q, supplier }));
  const reload = () => { list.reload(); sum.reload(); };
  const s = sum.data;

  return (
    <div className="page">
      <PageHead
        title="Lead"
        sub={<>Shop Etsy của seller tiềm năng, chấm 2 điểm riêng theo <Link to="/ho-so-xuong">hồ sơ xưởng</Link>: <b>Fit</b> (quy mô, đà tăng, hợp với xưởng, liên hệ được) và <b>Intent</b> (review chê khâu xưởng, dấu hiệu đổi xưởng). Phần chưa đo không bị tính 0 điểm. Nóng = hợp xưởng và có dấu hiệu cần đổi xưởng. Hạng volume: A từ {n(s?.tiers.A ?? 500)} đơn/ngày, B từ {n(s?.tiers.B ?? 100)}, C dưới {n(s?.tiers.B ?? 100)}.</>}
        right={<div className="row gap8 wrap">
          {s && s.credits.remaining != null && <span className="small muted">Còn {fmtNum(s.credits.remaining)} lượt tra cứu</span>}
          <a className="btn sm" href="/api/leads/export.csv"><Download size={14} />Xuất Excel</a>
          {canEdit && <Link className="btn sm" to="/gui-trang-etsy" title="Gửi trang Etsy đang xem vào tool để đoán xưởng chính xác hơn"><Upload size={14} />Gửi trang Etsy</Link>}
          {canEdit && <button type="button" className="btn sm" onClick={() => setImporting(true)} disabled={s ? !s.ready : true}><Upload size={14} />Nhập list</button>}
          {canEdit && <button type="button" className="btn brand sm" onClick={() => setFinder(true)} disabled={s ? !s.ready : true}><Search size={14} />Tìm / thêm shop</button>}
        </div>}
      />
      {s && !s.ready && <div className="notice">Chưa có khoá dữ liệu Etsy. Vận hành điền ở Cài đặt.</div>}
      {s && !s.profile_configured && <div className="notice small">Chưa có hồ sơ xưởng nên điểm đang tính theo mặc định. Vào <Link to="/ho-so-xuong"><b>Hồ sơ xưởng</b></Link> chọn sản phẩm in được và ngưỡng volume.</div>}
      {s && s.total > 0 && s.reviews_read === 0 && <div className="notice small">Chưa đọc review shop nào, nên nhóm “Dấu hiệu lỗi FFM” chưa có điểm. Mỗi sáng tool tự xếp việc đọc review 90 ngày cho các shop đủ ngưỡng volume (trong ngân sách lượt tra ở Hồ sơ xưởng); Agent đọc trang shop để lấy tên chủ shop, link liên hệ và dấu vết xưởng.</div>}
      {s?.queue && <QueueStrip q={s.queue} canEdit={canEdit} onRan={reload} />}
      {s && s.total > 0 && <TodayBox onOpen={setOpen} />}
      {s && s.total > 1 && <SellerSuggest canEdit={canEdit} onDone={reload} />}
      {supplier && <div className="notice small">Đang lọc shop đoán dùng xưởng <b>{supplier}</b>. <button type="button" className="btn sm" onClick={() => { params.delete('supplier'); setParams(params); }}>Bỏ lọc</button></div>}

      {s && s.total > 0 && (
        <div className="row gap8 wrap">
          {(Object.keys(GRADE) as Grade[]).map((g) => s.by_grade[g] ? (
            <button key={g} type="button" className={'pill t-' + (grade === g ? 'brand' : GRADE[g][1])} onClick={() => setGrade(grade === g ? '' : g)}>{GRADE[g][0]}: {s.by_grade[g]}</button>
          ) : null)}
          <span className="small muted">·</span>
          {(['A', 'B', 'C'] as const).map((t) => (
            <button key={t} type="button" className={'pill t-' + (tier === t ? 'brand' : 'muted')} onClick={() => setTier(tier === t ? '' : t)}>Hạng {t}: {s.by_tier[t]}</button>
          ))}
          <span className="small muted">·</span>
          {Object.entries(STATUS).map(([k, label]) => s.by_status[k] ? (
            <button key={k} type="button" className={'pill t-' + (status === k ? 'brand' : 'muted')} onClick={() => setStatus(status === k ? '' : k)}>{label}: {s.by_status[k]}</button>
          ) : null)}
        </div>
      )}

      <div className="row gap8 wrap">
        <select className="select" style={{ width: 'auto' }} value={fit} onChange={(e) => setFit(e.target.value)} aria-label="Mức phù hợp">
          <option value="">Mọi mức phù hợp</option>
          <option value="high">Phù hợp cao</option>
          <option value="partial">Một phần</option>
          <option value="low">Thấp</option>
        </select>
        <select className="select" style={{ width: 'auto' }} value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sắp xếp">
          <option value="score">Xếp loại, rồi Fit cao nhất</option>
          <option value="intent">Intent cao nhất (cần đổi xưởng)</option>
          <option value="fit">Phù hợp nhất, rồi đơn/ngày</option>
          <option value="per_day">Đơn/ngày cao nhất</option>
          <option value="sales">Tổng đã bán</option>
          <option value="newest">Mới thêm</option>
        </select>
        <label className="search"><Search size={15} /><input className="input" placeholder="Tìm tên shop, ghi chú…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Tìm shop" /></label>
      </div>

      {list.data?.length ? (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Shop</th><th>Fit · Intent</th><th>Nước</th><th>Ngành</th><th>Sản phẩm</th><th>Tổng đã bán</th><th>Đơn/ngày</th><th>Xu hướng 3 tháng</th><th>Hạng</th><th>Phù hợp</th><th>Lỗi FFM</th><th>Xưởng (đoán)</th><th>Trạng thái</th><th>Số liệu</th></tr></thead>
            <tbody>
              {list.data.map((x) => (
                <tr key={x.id} onClick={() => setOpen(x.id)} style={{ cursor: 'pointer' }}>
                  <td><ShopCell s={x} /></td>
                  <td><ScoreCell s={x} /></td>
                  <td>{x.country ?? '—'}</td>
                  <td className="small">{x.category ?? '—'}{x.sub_category && <div className="muted">{x.sub_category}</div>}</td>
                  <td className="num">{fmtNum(x.active_listings)}</td>
                  <td className="num">{fmtNum(x.sales_lifetime)}</td>
                  <td className="num"><PerDay s={x} /></td>
                  <td className="num">{x.est_trend_3m == null ? '—' : <span style={{ color: x.est_trend_3m >= 0 ? 'var(--good)' : 'var(--bad)' }}>{x.est_trend_3m >= 0 ? '+' : ''}{Math.round(x.est_trend_3m * 100)}%</span>}</td>
                  <td><Pill tone={TIER_TONE[x.tier]}>{x.tier === 'unknown' ? '?' : x.tier}</Pill></td>
                  <td><Pill tone={FIT[x.fit][1]}>{FIT[x.fit][0]}</Pill></td>
                  <td className="small">{painCell(x)}</td>
                  <td className="small">{supplierCell(x)}</td>
                  <td><Pill tone={STATUS_TONE[x.status]}>{STATUS[x.status] ?? x.status}</Pill></td>
                  <td className="small muted" title={`Nguồn cập nhật ngày ${day(x.data_as_of)} · ${x.snapshots} lần đo`}>{day(x.data_as_of)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="panel"><Empty title={list.loading ? 'Đang tải…' : 'Chưa có shop nào'}>Bấm <b>Tìm / thêm shop</b>: tìm theo ngành hàng và số đơn tối thiểu mỗi ngày, hoặc dán link shop Etsy có sẵn.</Empty></div>
      )}

      <p className="small muted">
        <b>Đơn/ngày</b> ước từ nhiều nguồn, chọn cách tin nhất: <b>đo thật</b> (tổng đã bán Etsy công khai tăng giữa 2 lần chép cách ≥2 ngày; Agent và trang “Gửi trang Etsy” chép miễn phí) → <b>tháng trước</b> → <b>theo review</b> (số review mỗi ngày ÷ tỉ lệ review trên đơn) → <b>TB cả đời</b> (shop đang giảm sẽ bị thổi phồng, nên điểm Quy mô tối đa bậc tối thiểu). Chấm màu là độ tin: xanh cao, vàng vừa, đỏ thấp; rê chuột để xem mọi cách đo.
        Số đơn trên Etsy là đơn bán ra của shop, chưa chắc là đơn gửi xưởng (shop có thể tự làm hoặc dùng nhiều xưởng).
      </p>

      <ShopDrawer id={open} onClose={() => setOpen(null)} onChange={reload} onLinked={setOpen} canEdit={canEdit} />
      {importing && <ImportDrawer onClose={() => setImporting(false)} onDone={reload} />}
      {finder && <Finder onClose={() => setFinder(false)} onDone={reload} searches={s?.searches ?? []} />}
    </div>
  );
}

function supplierCell(s: Shop) {
  const g = s.supplier;
  if (s.production_mode === 'digital' && !g?.confirmed) return <span className="muted" title="Sản phẩm là file tải về, không có hàng in">Bán file số</span>;
  if (!g) return <span className="muted">{s.profile_read_at ? 'chưa đủ dấu vết' : 'chưa đọc trang shop'}</span>;
  if (!g.name) return <span className="muted" title="Biết nơi gửi hàng nhưng chưa khớp xưởng nào trong danh bạ">gửi từ {g.place}</span>;
  return <span title={g.place ? `Gửi từ ${g.place}` : undefined}><b>{g.name}</b> {g.confirmed ? <Pill tone="good">đã xác nhận</Pill> : <span className="muted">{Math.round(g.p * 100)}%</span>}</span>;
}

function painCell(s: Shop) {
  const p = (s.score_parts ?? []).find((x) => x.key === 'pain');
  if (!p || p.missing) return <span className="muted">{s.reviews_read_at ? p?.reason : 'chưa đọc review'}</span>;
  return <span style={{ color: p.points ? 'var(--bad)' : undefined }} title={p.reason}>{p.reason.split(' · ')[0]}</span>;
}

function ShopCell({ s }: { s: Shop }) {
  return (
    <div className="row gap8" style={{ minWidth: 200, maxWidth: 320 }}>
      {s.icon_url ? <img src={s.icon_url} alt="" width={36} height={36} style={{ borderRadius: 6, objectFit: 'cover', flex: 'none' }} loading="lazy" referrerPolicy="no-referrer" /> : <span style={{ width: 36, height: 36, borderRadius: 6, background: 'var(--line, #e7e5e0)', flex: 'none', display: 'grid', placeItems: 'center', fontWeight: 600, fontSize: 13 }}>{(s.name ?? '?').slice(0, 1)}</span>}
      <span className="small" style={{ minWidth: 0 }}>
        <b>{s.name}</b>
        {s.url && <a href={s.url} target="_blank" rel="noreferrer" aria-label="Mở trên Etsy" onClick={(e) => e.stopPropagation()} style={{ marginLeft: 4 }}><ExternalLink size={12} /></a>}
        {s.platform === 'contact' ? <div className="muted">Chưa có link shop</div> : s.title && <div className="muted truncate">{s.title}</div>}
        {s.contact_url && (
          <div><a href={s.contact_url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>{s.platform === 'contact' ? 'Hồ sơ liên hệ' : `Liên hệ: ${s.contact_name ?? 'hồ sơ'}`}</a></div>
        )}
        {s.pain && <div><Pill tone="bad">{s.pain}</Pill></div>}
        {s.seller && <div className="muted">Seller: {s.seller.name} · {s.seller.shops} shop</div>}
        {!!s.tags?.length && <div>{s.tags.map((t) => <Pill key={t} tone="info">{t}</Pill>)}</div>}
      </span>
    </div>
  );
}

function ShopDrawer({ id, onClose, onChange, onLinked, canEdit }: { id: number | null; onClose: () => void; onChange: () => void; onLinked: (id: number) => void; canEdit: boolean }) {
  const [tab, setTab] = useState<'overview' | 'supplier' | 'reviews' | 'care'>('overview');
  useEffect(() => setTab('overview'), [id]);
  const { data, reload } = useApi<{ shop: Shop; supplier_guess?: Parameters<typeof SupplierTab>[0]['guess']; evidence?: Parameters<typeof SupplierTab>[0]['evidence']; capture?: Parameters<typeof SupplierTab>[0]['capture']; activities?: Parameters<typeof CareTab>[0]['activities']; activity_kinds?: Record<string, string>; reviews: { pain: Review[]; runs: Array<{ read_at: string; n: number; pain_n: number; low_n: number; avg_rating: number | null; method?: string | null; window_days?: number | null; est_pain?: number | null }> }; history: Array<{ as_of: string; sales_lifetime: number | null; reviews: number | null; est_monthly: number | null; active_listings: number | null }> }>(id ? `/leads/shops/${id}` : null);
  const [note, setNote] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [rejectNote, setRejectNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const s = data?.shop;
  const save = async (body: Record<string, unknown>) => {
    setErr(null);
    try { await api(`/leads/shops/${id}`, { method: 'PATCH', body }); reload(); onChange(); } catch (e) { setErr((e as Error).message); }
  };
  const age = ageDays(s?.data_as_of ?? null);
  return (
    <Drawer wide open={id != null} onClose={() => { setNote(null); onClose(); }} title={<b>{s?.name ?? 'Shop'}</b>}>
      {s && data && (
        <div className="col gap12">
          {s.platform !== 'contact' && (
            <div className="row gap4 wrap" role="tablist">
              {([['overview', 'Tổng quan'], ['supplier', 'Xưởng đang dùng'], ['reviews', 'Review chê'], ['care', 'Chăm sóc']] as const).map(([k, label]) => (
                <button key={k} type="button" role="tab" aria-selected={tab === k} className={'btn sm' + (tab === k ? ' primary' : '')} onClick={() => setTab(k)}>{label}</button>
              ))}
            </div>
          )}
          {tab === 'supplier' && <SupplierTab shopId={s.id} guess={data.supplier_guess ?? null} evidence={data.evidence ?? []} capture={data.capture ?? null} confirmed={s.supplier_confirmed ?? null} canEdit={canEdit} onChange={() => { reload(); onChange(); }} />}
          {tab === 'care' && <CareTab shop={s} activities={data.activities ?? []} kinds={data.activity_kinds ?? {}} canEdit={canEdit} onChange={() => { reload(); onChange(); }} />}
          {tab === 'reviews' && <>
            {canEdit && <ReadReviews id={s.id} readAt={s.reviews_read_at} onDone={() => { reload(); onChange(); }} />}
          {data.reviews?.pain.length > 0 && (
            <>
              <b>Review chê khâu xưởng</b>
              <div className="col gap8">
                {data.reviews.pain.slice(0, 8).map((r, i) => (
                  <div key={i} className="small" style={{ borderLeft: '3px solid var(--bad)', paddingLeft: 8 }}>
                    <div>{'★'.repeat(r.rating ?? 0)}{'☆'.repeat(5 - (r.rating ?? 0))} {r.pains.map((p) => <Pill key={p} tone="bad">{p}</Pill>)} <span className="muted">{r.reviewed_at ? day(r.reviewed_at) : ''}{r.item ? ` · ${r.item}` : ''}</span></div>
                    <div>“{r.text}”</div>
                  </div>
                ))}
              </div>
              <p className="small muted" style={{ margin: 0 }}>Dùng làm câu mở lời: nêu đúng vấn đề khách của họ đang gặp, không chép nguyên tên người mua.</p>
            </>
          )}
          {data.reviews?.runs.length > 0 && <p className="small muted" style={{ margin: 0 }}>Các lần đọc review: {data.reviews.runs.map((r) => r.method === 'window' ? `${day(r.read_at)}: ~${Math.round(r.est_pain ?? r.pain_n)}/${r.n} review ${r.window_days ?? 90} ngày chê khâu xưởng${r.avg_rating ? `, TB ${r.avg_rating} sao` : ''}` : `${day(r.read_at)}: ${r.pain_n}/${r.n} chê${r.avg_rating ? `, TB ${r.avg_rating} sao` : ''}`).join(' · ')}</p>}
            {!data.reviews?.pain.length && <p className="small muted">{s.reviews_read_at ? 'Không có review 1–3 sao nào chê khâu xưởng trong lần đọc gần nhất.' : 'Chưa đọc review shop này.'}</p>}
          </>}
          {tab === 'overview' && <>
          <ShopCell s={s} />
          {s.pain_text && (
            <div className="notice small">
              <b>Họ đã viết</b> ({s.source ?? 'comment'}): “{s.pain_text}”
              {s.contact_url && <div style={{ marginTop: 4 }}>Liên hệ tay qua <a href={s.contact_url} target="_blank" rel="noreferrer">hồ sơ của {s.contact_name ?? 'người này'}</a>. Tool không tự nhắn tin.</div>}
            </div>
          )}
          {s.platform === 'contact' && canEdit && <LinkShop id={s.id} onDone={(nid) => { onChange(); onLinked(nid); }} />}
          {s.score_parts && <><div className="row gap12 wrap" style={{ alignItems: 'baseline' }}>
            <span title="Shop có hợp với xưởng không: quy mô, đà tăng, sản phẩm/thị trường/cách làm hàng, liên hệ được. Chỉ tính phần đã đo.">
              <span className="muted">Fit</span> <b style={{ fontSize: 22 }}>{s.fit_score ?? '?'}</b><span className="muted">/100</span>
            </span>
            <span title="Shop có dấu hiệu cần đổi xưởng không: tỉ lệ review chê khâu xưởng, xu hướng tăng, nghi đang đổi xưởng.">
              <span className="muted">Intent</span> <b style={{ fontSize: 22 }}>{s.intent_score ?? '?'}</b><span className="muted">/100</span>
            </span>
            <Pill tone={GRADE[s.grade][1]}>{GRADE[s.grade][0]}</Pill>
            {s.production_mode && <Pill tone={s.production_mode === 'outsourced' ? 'brand' : 'muted'}>{MODE_LABEL[s.production_mode]}{s.supplier_confirmed ? ' (đã xác nhận)' : ' (đoán)'}</Pill>}
            {s.coverage != null && s.coverage < 1 && <span className="small muted">đã đo {Math.round(s.coverage * 100)}% dữ liệu</span>}
          </div>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Nhóm</th><th>Thuộc</th><th>Điểm</th><th>Vì sao</th></tr></thead>
              <tbody>
                {s.score_parts.map((x) => (
                  <tr key={x.key}><td>{x.label}</td><td className="small muted">{x.key === 'pain' ? 'Intent' : 'Fit'}</td><td className="num">{x.missing ? <span className="muted">chưa đo</span> : `${x.points}/${x.max}`}</td><td className={'small' + (x.missing ? ' muted' : '')}>{x.reason}</td></tr>
                ))}
              </tbody>
            </table>
          </div></>}
          <RuleHits hits={s.rule_hits} />
          {s.platform !== 'contact' && s.volume && s.vitality && <VolumeBlock v={s.volume} vit={s.vitality} />}
          {s.platform !== 'contact' && <SellerBlock shopId={s.id} seller={s.seller ?? null} canEdit={canEdit} onChange={() => { reload(); onChange(); }} />}
          {(s.owner_name || s.links?.length > 0) && (
            <div className="small">
              {s.owner_name && <div>Chủ shop: <b>{s.owner_name}</b></div>}
              {s.links.length > 0 && <div className="row gap8 wrap">Link công khai: {s.links.map((l) => <a key={l} href={l} target="_blank" rel="noreferrer">{l.replace(/^https?:\/\/(www\.)?/, '').slice(0, 40)}</a>)}</div>}
              <div className="muted">Liên hệ tay, từng người một. Không dùng nút nhắn tin của Etsy để chào hàng.</div>
            </div>
          )}
          {s.platform !== 'contact' && <dl className="kv">
            <dt>Nước / Ngành</dt><dd>{s.country ?? '—'} · {s.category ?? '—'}{s.sub_category ? ` / ${s.sub_category}` : ''}</dd>
            <dt>Mở shop</dt><dd>{day(s.opened_at)}</dd>
            <dt>Sản phẩm</dt><dd>{fmtNum(s.active_listings)} đang bán{s.digital_listings ? ` (${fmtNum(s.digital_listings)} sản phẩm số)` : ''}{s.avg_price_usd ? ` · giá TB $${s.avg_price_usd.toFixed(2)}` : ''}</dd>
            <dt>Đánh giá</dt><dd>{fmtNum(s.reviews)} lượt · {s.rating ?? '—'} sao · {fmtNum(s.favorites)} lượt thích shop</dd>
            <dt>Tổng đã bán</dt><dd><b>{fmtNum(s.sales_lifetime)}</b> <span className="small muted">(Etsy công khai)</span></dd>
            <dt>Đơn/ngày</dt><dd><PerDay s={s} /></dd>
            <dt>Ước tính tháng</dt><dd>TB cả đời {fmtNum(s.est_monthly)}/tháng · tháng trước {fmtNum(s.est_last_month)}{s.est_trend_3m != null ? ` · 3 tháng ${s.est_trend_3m >= 0 ? '+' : ''}${Math.round(s.est_trend_3m * 100)}%` : ''}</dd>
            <dt>Hạng / Phù hợp</dt><dd><Pill tone={TIER_TONE[s.tier]}>{s.tier === 'unknown' ? 'Chưa biết' : `Hạng ${s.tier}`}</Pill> <Pill tone={FIT[s.fit][1]}>Phù hợp {FIT[s.fit][0].toLowerCase()}</Pill></dd>
            <dt>Nguồn</dt><dd className="small">{s.source ?? '—'} · thêm {day(s.first_seen)}</dd>
          </dl>}
          <div className="row gap8 wrap">
            <label className="small muted" htmlFor="lead-status">Trạng thái</label>
            <select id="lead-status" className="select" style={{ width: 'auto' }} value={s.status} disabled={!canEdit} onChange={(e) => (e.target.value === 'rejected' ? setRejecting(true) : save({ status: e.target.value }))}>
              {Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
            {canEdit && s.platform !== 'contact' && (
              <button type="button" className="btn sm" disabled={busy} title="Tốn 1 lượt tra cứu" onClick={async () => {
                setBusy(true); setErr(null);
                try { await api(`/leads/shops/${id}/refresh`, { body: {} }); reload(); onChange(); } catch (e) { setErr((e as Error).message); }
                setBusy(false);
              }}><RefreshCw size={13} />{busy ? 'Đang cập nhật…' : 'Cập nhật số liệu'}</button>
            )}
            {canEdit && (
              <button type="button" className="icon-btn sm" aria-label="Xoá shop khỏi danh sách" onClick={async () => {
                if (!window.confirm(`Xoá ${s.name} khỏi danh sách lead?`)) return;
                await api(`/leads/shops/${id}`, { method: 'DELETE' }); onChange(); onClose();
              }}><Trash2 size={14} /></button>
            )}
          </div>
          {rejecting && canEdit && (
            <div className="notice small col gap8">
              <b>Vì sao không đạt?</b>
              <div className="row gap4 wrap">
                {Object.entries(SHOP_REASONS).map(([k, v]) => (
                  <button key={k} type="button" className={'pill t-' + (rejectReason === k ? 'brand' : 'muted')} onClick={() => setRejectReason(k)}>{v}</button>
                ))}
              </div>
              <input className="input" value={rejectNote} onChange={(e) => setRejectNote(e.target.value)} placeholder="Ghi chú thêm (không bắt buộc)" aria-label="Ghi chú lý do không đạt" />
              <span className="muted">Lý do được tính vào trang Độ chính xác và giúp tool chấm lead sau tốt hơn.</span>
              <div className="row gap8">
                <button type="button" className="btn primary sm" disabled={!rejectReason} onClick={async () => { await save({ status: 'rejected', reason: rejectReason, reason_note: rejectNote }); setRejecting(false); setRejectReason(''); setRejectNote(''); }}>Đánh Không đạt</button>
                <button type="button" className="btn sm" onClick={() => setRejecting(false)}>Huỷ</button>
              </div>
            </div>
          )}
          {age != null && age > 7 && <div className="notice small">Số liệu đã cũ {age} ngày. Bấm “Cập nhật số liệu”; nếu nguồn đang xếp hàng cập nhật, vài giờ sau bấm lại sẽ có số mới.</div>}
          {err && <div className="notice bad small">{err}</div>}
          <b>Ghi chú</b>
          <textarea className="textarea" style={{ minHeight: 70 }} disabled={!canEdit} value={note ?? s.note ?? ''} onChange={(e) => setNote(e.target.value)} placeholder="Người liên hệ, kênh, đang dùng xưởng nào, phản hồi…" aria-label="Ghi chú" />
          {canEdit && note != null && note !== (s.note ?? '') && <button type="button" className="btn primary sm" style={{ alignSelf: 'flex-start' }} onClick={async () => { await save({ note }); setNote(null); }}>Lưu ghi chú</button>}
          {s.platform !== 'contact' && <>
          <b>Các lần đo</b>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Ngày số liệu</th><th>Tổng đã bán</th><th>Tăng thêm</th><th>Đánh giá</th><th>Sản phẩm</th></tr></thead>
              <tbody>
                {data.history.map((h, i) => {
                  const prev = data.history[i + 1];
                  const inc = prev && h.sales_lifetime != null && prev.sales_lifetime != null ? h.sales_lifetime - prev.sales_lifetime : null;
                  return <tr key={h.as_of}><td>{day(h.as_of)}</td><td className="num">{fmtNum(h.sales_lifetime)}</td><td className="num">{inc == null || inc < 0 ? '—' : `+${fmtNum(inc)}`}</td><td className="num">{fmtNum(h.reviews)}</td><td className="num">{fmtNum(h.active_listings)}</td></tr>;
                })}
              </tbody>
            </table>
          </div>
          <p className="small muted">Cần ít nhất 2 lần đo cách nhau từ 2 ngày để có số đơn/ngày đo thật. Lần đo có thể từ nguồn dữ liệu, Agent đọc trang shop, hoặc Sales gửi trang shop ở “Gửi trang Etsy” (2 cách sau không tốn lượt tra).</p>
          </>}
          </>}
        </div>
      )}
    </Drawer>
  );
}

/** Lead từ comment: sales xin được link shop thì dán vào đây để kiểm volume (1 lượt). */
function LinkShop({ id, onDone }: { id: number; onDone: (newId: number) => void }) {
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="col gap8">
      <b>Đã xin được link shop?</b>
      <div className="row gap8">
        <input className="input" style={{ flex: 1 }} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://www.etsy.com/shop/TenShop" aria-label="Link shop Etsy" />
        <button type="button" className="btn primary sm" disabled={busy || !url.trim()} onClick={async () => {
          setBusy(true); setErr(null);
          try { const r = await api<{ id: number }>(`/leads/shops/${id}/link`, { body: { url } }); onDone(r.id); } catch (e) { setErr((e as Error).message); }
          setBusy(false);
        }}>{busy ? 'Đang kiểm…' : 'Kiểm volume (1 lượt)'}</button>
      </div>
      {err && <div className="notice bad small">{err}</div>}
    </div>
  );
}

function Finder({ onClose, onDone, searches }: { onClose: () => void; onDone: () => void; searches: Summary['searches'] }) {
  const [q, setQ] = useState('personalized gift');
  const [minDay, setMinDay] = useState(200);
  const [country, setCountry] = useState('');
  const [urls, setUrls] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: string; text: string } | null>(null);
  async function search() {
    setBusy(true); setMsg(null);
    try {
      const r = await api<{ found: number; total: number | null; cost: number }>('/leads/search', { body: { q, min_per_day: minDay, country } });
      setMsg({ tone: '', text: r.found ? `Đã thêm/cập nhật ${r.found} shop (có ${r.total ?? r.found} shop khớp). Tốn ${r.cost} lượt.` : 'Không có shop nào khớp (không tốn lượt). Thử từ khoá rộng hơn hoặc hạ số đơn tối thiểu.' });
      onDone();
    } catch (e) { setMsg({ tone: 'bad', text: (e as Error).message }); }
    setBusy(false);
  }
  async function add() {
    setBusy(true); setMsg(null);
    try {
      const r = await api<Array<{ url: string; id?: number; error?: string }>>('/leads/shops', { body: { url: urls } });
      const bad = r.filter((x) => x.error);
      setMsg({ tone: bad.length ? 'bad' : '', text: `Đã thêm ${r.length - bad.length} shop.${bad.length ? ' Lỗi: ' + bad.map((x) => `${x.url} (${x.error})`).join('; ') : ''}` });
      if (!bad.length) setUrls('');
      onDone();
    } catch (e) { setMsg({ tone: 'bad', text: (e as Error).message }); }
    setBusy(false);
  }
  return (
    <Drawer open onClose={onClose} title={<b>Tìm / thêm shop</b>}>
      <div className="col gap12">
        <b>Tìm theo ngành hàng</b>
        <label className="col gap4 small">Từ khoá (tiếng Anh, như khách Mỹ tìm trên Etsy)
          <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="vd personalized gift, custom canvas, family ornament" />
        </label>
        <div className="row gap8">
          <label className="col gap4 small" style={{ flex: 1 }}>Số đơn tối thiểu mỗi ngày (ước tính)
            <input className="input" type="number" min={0} value={minDay} onChange={(e) => setMinDay(Number(e.target.value))} />
          </label>
          <label className="col gap4 small" style={{ width: 110 }}>Nước shop
            <input className="input" value={country} maxLength={2} onChange={(e) => setCountry(e.target.value)} placeholder="US, GB…" />
          </label>
        </div>
        <button type="button" className="btn primary" disabled={busy || !q.trim()} onClick={search}><Search size={14} />{busy ? 'Đang tìm…' : 'Tìm (tối đa 25 shop, 10 lượt)'}</button>
        <p className="small muted" style={{ margin: 0 }}>Gợi ý: shop thuần canvas hay ornament hiếm khi đạt 200 đơn/ngày; seller lớn thường bán quà cá nhân hoá nhiều loại. Thử “personalized gift”, “custom”, “home decor”, “wedding gift”, “tumbler”.</p>

        <b>Thêm bằng link shop</b>
        <textarea className="textarea" style={{ minHeight: 70 }} value={urls} onChange={(e) => setUrls(e.target.value)} placeholder={'Mỗi dòng một link, vd\nhttps://www.etsy.com/shop/TenShop'} aria-label="Link shop Etsy" />
        <button type="button" className="btn" disabled={busy || !urls.trim()} onClick={add}><Plus size={14} />Thêm (1 lượt mỗi shop)</button>
        {msg && <div className={'notice small ' + msg.tone}>{msg.text}</div>}

        {searches.length > 0 && (
          <>
            <b>Lần tìm gần đây</b>
            <div className="col gap4 small">
              {searches.map((x, i) => <div key={i}>“{x.query}” · {x.results} shop · {x.credits} lượt · {day(x.created_at)}</div>)}
            </div>
          </>
        )}
      </div>
    </Drawer>
  );
}

function ReadReviews({ id, readAt, onDone }: { id: number; readAt: string | null; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: string; text: string } | null>(null);
  return (
    <div className="row gap8 wrap">
      <button type="button" className="btn sm" disabled={busy} title="Khoảng 2–4 lượt tra cứu" onClick={async () => {
        setBusy(true); setMsg(null);
        try {
          const r = await api<{ total: number; low: number; est_pain: number }>(`/leads/shops/${id}/reviews`, { body: {} });
          setMsg({ tone: '', text: `90 ngày: ${r.total} review, ${r.low} review 1–3 sao, khoảng ${Math.round(r.est_pain)} review chê khâu xưởng.` });
          onDone();
        } catch (e) { setMsg({ tone: 'bad', text: (e as Error).message }); }
        setBusy(false);
      }}><RefreshCw size={13} />{busy ? 'Đang đọc…' : readAt ? 'Đọc lại review 90 ngày' : 'Đọc review 90 ngày'}</button>
      {readAt && <span className="small muted">Lần đọc gần nhất {day(readAt)}</span>}
      {msg && <span className={'small ' + (msg.tone === 'bad' ? 'bad' : 'muted')}>{msg.text}</span>}
    </div>
  );
}
