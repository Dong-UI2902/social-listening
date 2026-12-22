import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Bookmark } from 'lucide-react';
import { api, useApi } from '../api';
import { PageHead, Pill } from '../components';
import { useAuth } from '../auth';

type Parsed = {
  url: string | null; shop: string | null; title: string | null; ships_from: string | null; delivery: string | null; delivery_us: boolean; processing: string | null;
  partners: Array<{ name: string; location: string | null }>; gpsr: string | null; shop_location: string | null; description: string | null; description_len: number;
  header?: { sales: number | null; reviews: number | null; years: number | null } | null;
  quality: 'ok' | 'suspect' | 'page';
};
type Pick3 = Array<{ id: number; name: string; p: number; reasons: string[] }>;
type Guess = { top: Pick3; unknown_p: number; notes?: string[] };
type Payload = { url: string; text: string; desc?: string; shop?: string; title?: string };
type LeadRow = { id: number; name: string | null; platform: string };

const QUALITY: Record<Parsed['quality'], [string, string]> = {
  ok: ['Nguyên văn', 'good'], suspect: ['Ngắn, có thể thiếu phần thông số', 'warn'], page: ['Cả trang (không tách được mô tả)', 'muted'],
};

/** Bookmarklet: trang Etsy mở tab tool và gửi chữ của trang qua postMessage (Etsy chặn gọi thẳng ra ngoài); đồng thời chép vào clipboard để dán nếu tab không nhận được. */
function bookmarklet(origin: string): string {
  const js = `(()=>{const O=${JSON.stringify(origin)};const q=s=>{for(const x of s){const e=document.querySelector(x);if(e&&e.innerText.trim())return e.innerText}return''};`
    + `const a=document.querySelector('a[href*="/shop/"]');const m=a&&a.href.match(/\\/shop\\/([A-Za-z0-9]+)/);`
    + `const d={type:'radar-page',url:location.href,title:document.title,text:document.body.innerText.slice(0,200000),`
    + `desc:q(['[data-id="description-text"]','[data-product-details-description-text-content]','#wt-content-toggle-product-details-read-more']),shop:m?m[1]:''};`
    + `const s=JSON.stringify(d);try{navigator.clipboard.writeText(s).catch(()=>{})}catch(e){}`
    + `const w=window.open(O+'/gui-trang-etsy?bm=1','radar_capture');`
    + `const on=e=>{if(e.origin!==O||e.data!=='radar-ready'||!w)return;w.postMessage(d,O);window.removeEventListener('message',on)};window.addEventListener('message',on)})();`;
  return `javascript:${encodeURIComponent(js)}`;
}

/** Sales gửi trang Etsy đang xem vào tool: tool tách dấu vết (nơi gửi, đối tác, mô tả nguyên văn…) và đoán lại xưởng. Người thật đang xem trang, không phải cào. */
export default function CaptureEtsyPage() {
  const { canEdit } = useAuth();
  const [params] = useSearchParams();
  const fromBm = params.get('bm') === '1';
  const leads = useApi<LeadRow[]>('/leads/shops');
  const [url, setUrl] = useState('');
  const [text, setText] = useState('');
  const [extra, setExtra] = useState<{ desc?: string; shop?: string; title?: string }>({});
  const [shopName, setShopName] = useState('');
  const [preview, setPreview] = useState<{ parsed: Parsed; shop: { id: number; name: string } | null } | null>(null);
  const [saved, setSaved] = useState<{ shop: { id: number; name: string }; guess: Guess | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(fromBm);
  const link = useRef<HTMLAnchorElement>(null);
  const shopId = (leads.data ?? []).find((l) => l.platform === 'etsy' && (l.name ?? '').toLowerCase() === shopName.trim().toLowerCase())?.id ?? null;

  // React chặn href javascript: trong JSX, nên gắn bằng ref.
  useEffect(() => { link.current?.setAttribute('href', bookmarklet(window.location.origin)); }, []);

  async function read(p: Payload) {
    setBusy(true); setErr(null); setSaved(null);
    try {
      const r = await api<{ parsed: Parsed; shop: { id: number; name: string } | null }>('/leads/capture/parse', { body: { ...p, shop_id: null } });
      setPreview(r);
      setShopName(r.shop?.name ?? r.parsed.shop ?? '');
    } catch (e) { setErr((e as Error).message); }
    setBusy(false);
  }
  /** Dữ liệu bookmarklet dán từ clipboard: JSON {type:'radar-page', …}. */
  function accept(raw: unknown) {
    const d = raw as Partial<Payload> & { type?: string };
    if (!d || d.type !== 'radar-page' || typeof d.text !== 'string') return false;
    const p: Payload = { url: String(d.url ?? ''), text: d.text, desc: d.desc, shop: d.shop, title: d.title };
    setUrl(p.url); setText(p.text); setExtra({ desc: p.desc, shop: p.shop, title: p.title }); setWaiting(false);
    void read(p);
    return true;
  }

  // Mở từ bookmarklet: báo "sẵn sàng" cho tab Etsy rồi nhận dữ liệu (chỉ nhận từ etsy.com).
  useEffect(() => {
    if (!fromBm) return;
    const on = (e: MessageEvent) => { if (/^https:\/\/([a-z0-9-]+\.)?etsy\.com$/i.test(e.origin)) accept(e.data); };
    window.addEventListener('message', on);
    let n = 0;
    const t = window.setInterval(() => {
      n++;
      try { window.opener?.postMessage('radar-ready', '*'); } catch { /* tab Etsy đã đóng */ }
      if (n > 12) { window.clearInterval(t); setWaiting(false); }
    }, 400);
    return () => { window.removeEventListener('message', on); window.clearInterval(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromBm]);

  function onPasteText(v: string) {
    const t = v.trim();
    if (t.startsWith('{') && t.includes('"radar-page"')) { try { if (accept(JSON.parse(t))) return; } catch { /* không phải JSON của nút */ } }
    setText(v); setExtra({});
  }

  async function save() {
    if (!shopId) { setErr('Chọn shop trong Lead để gắn trang này.'); return; }
    setBusy(true); setErr(null);
    try {
      const r = await api<{ shop: { id: number; name: string }; guess: Guess | null }>('/leads/capture', { body: { url, text, ...extra, shop_id: shopId } });
      setSaved(r); setPreview(null);
    } catch (e) { setErr((e as Error).message); }
    setBusy(false);
  }

  const p = preview?.parsed;
  return (
    <div className="page">
      <PageHead
        title="Gửi trang Etsy"
        sub={<>Đang xem trang sản phẩm hoặc trang shop trên Etsy, bấm nút <b>Gửi vào Social Listening</b> (hoặc dán nội dung trang): tool chép nguyên văn, tách nơi gửi hàng, đối tác sản xuất, ngày giao, mô tả và đoán lại xưởng shop đang dùng. Bạn đang xem trang như người dùng bình thường, tool không tự mở Etsy.</>}
      />
      {!canEdit && <div className="notice small">Cần quyền Biên tập để gửi trang.</div>}

      <div className="grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 12 }}>
        <div className="panel col gap8">
          <b>1. Cài nút (một lần)</b>
          <span className="small muted">Kéo nút dưới đây lên thanh dấu trang của Chrome (Ctrl+Shift+B để hiện thanh). Nút chỉ chạy khi bạn bấm.</span>
          <div><a ref={link} className="btn brand sm" onClick={(e) => e.preventDefault()} draggable title="Kéo lên thanh dấu trang"><Bookmark size={14} />Gửi vào Social Listening</a></div>
          <span className="small muted">Mở trang Etsy, chọn nơi nhận United States 10001 nếu muốn tool dùng cả ngày giao, rồi bấm nút trên thanh dấu trang. Tab này mở ra và tự điền. Nếu không tự điền, bấm vào ô nội dung bên cạnh và nhấn Ctrl+V (nút đã chép sẵn).</span>
        </div>
        <div className="panel col gap8">
          <b>2. Hoặc dán nội dung trang</b>
          <input className="input" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="Link trang Etsy (https://www.etsy.com/listing/…)" aria-label="Link trang Etsy" />
          <textarea className="textarea" style={{ minHeight: 120 }} value={text} onChange={(e) => onPasteText(e.target.value)} placeholder="Trên trang Etsy: Ctrl+A, Ctrl+C rồi dán vào đây" aria-label="Nội dung trang Etsy" />
          {waiting && <span className="small muted">Đang chờ dữ liệu từ tab Etsy…</span>}
          <div><button type="button" className="btn primary sm" disabled={busy || !text.trim() || !canEdit} onClick={() => read({ url, text, ...extra })}>{busy ? 'Đang đọc…' : 'Đọc'}</button></div>
        </div>
      </div>

      {err && <div className="notice bad small">{err}</div>}

      {p && (
        <div className="panel col gap8">
          <b>3. Kiểm tra rồi lưu</b>
          <div className="row gap8 wrap" style={{ alignItems: 'center' }}>
            <label className="small muted" htmlFor="cap-shop">Gắn vào shop</label>
            <input id="cap-shop" className="input" style={{ maxWidth: 240 }} value={shopName} onChange={(e) => setShopName(e.target.value)} list="cap-leads" placeholder="Tên shop trong Lead" />
            <datalist id="cap-leads">{(leads.data ?? []).filter((l) => l.platform === 'etsy' && l.name).map((l) => <option key={l.id} value={l.name!} />)}</datalist>
            {shopId ? <Pill tone="good">Có trong Lead</Pill> : <span className="small muted">Shop chưa có trong Lead: thêm ở trang <Link to="/lead">Lead</Link> trước.</span>}
          </div>
          <dl className="kv">
            <dt>Trang</dt><dd className="small">{p.title ?? '—'}{p.url && <> · <a href={p.url} target="_blank" rel="noreferrer">mở</a></>}</dd>
            <dt>Gửi từ</dt><dd>{p.ships_from ?? <span className="muted">không thấy</span>}</dd>
            <dt>Ngày giao</dt><dd>{p.delivery ?? <span className="muted">không thấy</span>}{p.delivery && !p.delivery_us && <span className="small muted"> (nơi nhận không phải Mỹ nên không dùng để chấm)</span>}</dd>
            <dt>Xử lý</dt><dd>{p.processing ?? <span className="muted">—</span>}</dd>
            <dt>Đối tác sản xuất</dt><dd>{p.partners.length ? p.partners.map((x) => `${x.name}${x.location ? ` (${x.location})` : ''}`).join('; ') : <span className="muted">không thấy</span>}</dd>
            <dt>Nhà sản xuất (GPSR)</dt><dd>{p.gpsr ?? <span className="muted">không thấy (chỉ hiện khi nơi nhận ở EU)</span>}</dd>
            <dt>Nơi shop đặt</dt><dd>{p.shop_location ?? <span className="muted">—</span>}</dd>
            {p.header && <><dt>Số trên trang shop</dt><dd>{p.header.sales != null ? <><b>{p.header.sales.toLocaleString('vi-VN')}</b> đã bán{p.header.reviews != null ? ` · ${p.header.reviews.toLocaleString('vi-VN')} đánh giá` : ''} <span className="small muted">(lưu thành một lần đo, gửi lại sau ≥2 ngày sẽ có đơn/ngày đo thật)</span></> : <span className="muted">không thấy số “sales” (shop ẩn hoặc trang chưa tải hết)</span>}</dd></>}
            <dt>Mô tả</dt><dd><Pill tone={QUALITY[p.quality][1]}>{QUALITY[p.quality][0]}</Pill> <span className="small muted">{p.description_len} ký tự</span></dd>
          </dl>
          {p.description && <pre className="small" style={{ whiteSpace: 'pre-wrap', maxHeight: 220, overflow: 'auto', margin: 0 }}>{p.description}</pre>}
          <div className="row gap8">
            <button type="button" className="btn primary sm" disabled={busy || !shopId || !canEdit} onClick={save}>{busy ? 'Đang lưu…' : 'Lưu vào lead'}</button>
            <button type="button" className="btn sm" onClick={() => setPreview(null)}>Huỷ</button>
          </div>
        </div>
      )}

      {saved && (
        <div className="panel col gap8">
          <b>Đã lưu vào {saved.shop.name}</b>
          {saved.guess?.top.length ? (
            <div className="small">Đoán xưởng mới: {saved.guess.top.map((x) => `${x.name} ${Math.round(x.p * 100)}%`).join(' · ')} · chưa rõ {Math.round(saved.guess.unknown_p * 100)}%</div>
          ) : <div className="small muted">Dấu vết chưa khớp xưởng nào trong danh bạ.</div>}
          {saved.guess?.notes?.map((n, i) => <div key={i} className="small muted">{n}</div>)}
          <div><Link className="btn sm" to={`/lead?open=${saved.shop.id}`}>Mở lead</Link></div>
        </div>
      )}
    </div>
  );
}
