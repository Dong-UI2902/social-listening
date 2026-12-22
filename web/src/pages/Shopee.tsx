import { useState } from 'react';
import { Link, NavLink, useParams } from 'react-router-dom';
import { ExternalLink, Flame, Gift, KeyRound, Megaphone, Package, Plus, Search, Trash2 } from 'lucide-react';
import { api, qs, useApi } from '../api';
import { Drawer, Empty, PageHead, Pill } from '../components';
import { fmtDate, fmtNum, timeAgo } from '../lib';
import { useMeta } from '../store';
import { useAuth } from '../auth';

type Summary = {
  shops: Array<{ competitor_id: number; name: string; color: string; url: string | null; ext_id: string | null; enabled: number; products: number }>;
  products: number; keywords: number; affiliate_ready: boolean; last_shop_scan: string | null; last_keyword_scan: string | null;
};
type Product = {
  id: number; item_id: string; shop_id: string | null; competitor_id: number | null; competitor: string | null; color: string | null; shop_name: string | null;
  name: string | null; url: string | null; image: string | null; price: number | null; price_max: number | null; price_before: number | null; discount_pct: number | null;
  sold: number | null; sold_raw: string | null; rating: number | null; is_mall: number | null; last_seen: string | null; sold_delta: number | null; price_change: number | null; is_new: boolean;
};
type Hit = Pick<Product, 'name' | 'url' | 'image' | 'price' | 'price_before' | 'discount_pct' | 'sold' | 'sold_raw' | 'rating' | 'shop_id' | 'shop_name' | 'competitor_id' | 'competitor' | 'color'> & { position: number; sponsored: number; product_id: number };

const TABS = [
  { id: 'san-pham', label: 'Sản phẩm đối thủ', icon: Package },
  { id: 'hang-hot', label: 'Hàng hot', icon: Flame },
  { id: 'tai-tro', label: 'Đang quảng cáo', icon: Megaphone },
  { id: 'khuyen-mai', label: 'Voucher & Flash Sale', icon: Gift },
  { id: 'tu-khoa', label: 'Từ khoá', icon: KeyRound },
];

const vnd = (n: number | null | undefined) => (n == null ? '—' : n.toLocaleString('vi-VN') + 'đ');
const soldText = (p: { sold: number | null; sold_raw: string | null }) => p.sold_raw || fmtNum(p.sold);

export default function ShopeePage() {
  const { tab = 'san-pham' } = useParams();
  const sum = useApi<Summary>('/shopee/summary');
  const s = sum.data;
  return (
    <div className="page">
      <PageHead
        title="Shopee"
        sub="Sản phẩm bán chạy và giá của shop đối thủ, hàng hot theo từ khoá, sản phẩm đang chạy quảng cáo (nhãn “Tài trợ”), voucher và flash sale."
        right={s && <div className="row gap8 wrap small muted">
          <span>Quét shop: {s.last_shop_scan ? timeAgo(s.last_shop_scan) : 'chưa'}</span>
          <span>· Tìm từ khoá: {s.last_keyword_scan ? timeAgo(s.last_keyword_scan) : 'chưa'}</span>
          <Pill tone={s.affiliate_ready ? 'good' : 'muted'}>{s.affiliate_ready ? 'Affiliate API: bật' : 'Affiliate API: chưa có khoá'}</Pill>
        </div>}
      />
      {s && !s.shops.length && (
        <div className="notice">Chưa có shop Shopee nào để theo dõi. Vào <Link to="/doi-thu">Đối thủ</Link>, sửa đối thủ, thêm kênh <b>Shopee</b> và dán link shop (vd https://shopee.vn/ten-shop), cách thu thập để <b>Agent</b>.</div>
      )}
      {s && s.shops.length > 0 && (
        <div className="row gap8 wrap small">
          {s.shops.map((x) => (
            <span key={x.competitor_id} className="pill" style={{ borderLeft: `3px solid ${x.color}` }} title={x.ext_id ? `Shop ID ${x.ext_id}` : 'Chưa biết shop ID, Agent sẽ đọc ở lượt quét đầu'}>
              {x.name}: {x.products} sản phẩm{!x.enabled && ' (đang tắt)'}
            </span>
          ))}
        </div>
      )}
      <nav className="tabs" aria-label="Dữ liệu Shopee">
        {TABS.map(({ id, label, icon: Icon }) => (
          <NavLink key={id} to={`/shopee/${id}`} className={() => (tab === id ? 'on' : '')}><Icon size={15} />{label}</NavLink>
        ))}
      </nav>
      {tab === 'san-pham' && <ProductsTab />}
      {tab === 'hang-hot' && <HotTab />}
      {tab === 'tai-tro' && <AdsTab />}
      {tab === 'khuyen-mai' && <PromosTab />}
      {tab === 'tu-khoa' && <KeywordsTab onChange={sum.reload} />}
    </div>
  );
}

function ProductCell({ p }: { p: { name: string | null; url: string | null; image: string | null } }) {
  return (
    <div className="row gap8" style={{ minWidth: 240, maxWidth: 380 }}>
      {p.image ? <img src={p.image} alt="" width={44} height={44} style={{ borderRadius: 6, objectFit: 'cover', flex: 'none' }} loading="lazy" referrerPolicy="no-referrer" /> : <span style={{ width: 44, height: 44, borderRadius: 6, background: 'var(--line)', flex: 'none' }} />}
      <span className="small" style={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
        {p.name ?? '—'}
        {p.url && <a href={p.url} target="_blank" rel="noreferrer" aria-label="Mở trên Shopee" onClick={(e) => e.stopPropagation()} style={{ marginLeft: 4 }}><ExternalLink size={12} /></a>}
      </span>
    </div>
  );
}

function ShopCell({ p }: { p: { competitor: string | null; color: string | null; shop_name: string | null; shop_id: string | null } }) {
  return p.competitor
    ? <span className="pill" style={{ borderLeft: `3px solid ${p.color ?? '#999'}` }}>{p.competitor}</span>
    : <span className="small muted">{p.shop_name ?? (p.shop_id ? `Shop ${p.shop_id}` : '—')}</span>;
}

function ProductsTab() {
  const { competitors } = useMeta();
  const [days, setDays] = useState(7);
  const [comp, setComp] = useState('');
  const [sort, setSort] = useState('sold_delta');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<number | null>(null);
  const { data, loading } = useApi<{ days: number; items: Product[] }>('/shopee/products' + qs({ days, competitor_id: comp, sort, q }));
  return (
    <>
      <div className="row gap8 wrap">
        <select className="select" style={{ width: 'auto' }} value={comp} onChange={(e) => setComp(e.target.value)} aria-label="Đối thủ">
          <option value="">Mọi đối thủ</option>
          {competitors.filter((c) => !c.archived).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <select className="select" style={{ width: 'auto' }} value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Khoảng thời gian">
          {[1, 7, 14, 30].map((d) => <option key={d} value={d}>So với {d} ngày trước</option>)}
        </select>
        <select className="select" style={{ width: 'auto' }} value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sắp xếp">
          <option value="sold_delta">Bán thêm nhiều nhất</option>
          <option value="sold">Tổng đã bán</option>
          <option value="discount">Giảm giá sâu nhất</option>
          <option value="price">Giá thấp nhất</option>
        </select>
        <label className="search"><Search size={15} /><input className="input" placeholder="Tìm tên sản phẩm…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Tìm sản phẩm" /></label>
      </div>
      {data?.items.length ? (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Sản phẩm</th><th>Đối thủ</th><th>Giá</th><th>Đã bán</th><th title="Số đã bán tăng thêm so với mốc đã chọn">Bán thêm</th><th>Đánh giá</th><th>Cập nhật</th></tr></thead>
            <tbody>
              {data.items.map((p) => (
                <tr key={p.id} onClick={() => setOpen(p.id)} style={{ cursor: 'pointer' }}>
                  <td><ProductCell p={p} />{p.is_new && <Pill tone="info">mới</Pill>}</td>
                  <td><ShopCell p={p} /></td>
                  <td className="num">
                    <b>{vnd(p.price)}</b>{p.price_max ? <span className="small muted"> – {vnd(p.price_max)}</span> : null}
                    <div className="small muted">
                      {p.price_before ? <s>{vnd(p.price_before)}</s> : null}{p.discount_pct ? ` -${Math.round(p.discount_pct)}%` : ''}
                      {p.price_change ? <span style={{ color: p.price_change < 0 ? 'var(--good)' : 'var(--bad)', marginLeft: 4 }}>{p.price_change < 0 ? '▼' : '▲'} {vnd(Math.abs(p.price_change))}</span> : null}
                    </div>
                  </td>
                  <td className="num">{soldText(p)}</td>
                  <td className="num">{p.sold_delta == null ? <span className="muted small">chưa đủ dữ liệu</span> : <b>+{fmtNum(p.sold_delta)}</b>}</td>
                  <td className="num">{p.rating ?? '—'}</td>
                  <td className="small muted">{timeAgo(p.last_seen)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="panel"><Empty title={loading ? 'Đang tải…' : 'Chưa có sản phẩm'}>Sản phẩm xuất hiện sau lượt quét shop Shopee đầu tiên của Agent. “Bán thêm” cần ít nhất 2 ngày dữ liệu.</Empty></div>
      )}
      <ProductDrawer id={open} onClose={() => setOpen(null)} />
    </>
  );
}

function ProductDrawer({ id, onClose }: { id: number | null; onClose: () => void }) {
  const { data } = useApi<{ product: Product; history: Array<{ day: string; price: number | null; price_before: number | null; discount_pct: number | null; sold: number | null; rating: number | null }>; keywords: Array<{ keyword: string; sort: string; last_day: string; best_position: number; sponsored: number }> }>(id ? `/shopee/products/${id}` : null);
  const p = data?.product;
  return (
    <Drawer wide open={id != null} onClose={onClose} title={<b>{p?.name ?? 'Sản phẩm'}</b>}>
      {p && data && (
        <div className="col gap12">
          <ProductCell p={p} />
          <div className="small muted">{p.competitor ?? p.shop_name ?? ''} · Shop ID {p.shop_id ?? '—'} · Item ID {p.item_id}</div>
          <b>Lịch sử theo ngày</b>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Ngày</th><th>Giá</th><th>Giá gạch</th><th>Giảm</th><th>Đã bán</th><th>Sao</th></tr></thead>
              <tbody>
                {[...data.history].reverse().map((h) => (
                  <tr key={h.day}><td>{h.day.split('-').reverse().join('/')}</td><td className="num">{vnd(h.price)}</td><td className="num">{vnd(h.price_before)}</td><td className="num">{h.discount_pct ? `${Math.round(h.discount_pct)}%` : '—'}</td><td className="num">{fmtNum(h.sold)}</td><td className="num">{h.rating ?? '—'}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
          {data.keywords.length > 0 && (
            <>
              <b>Xuất hiện khi tìm</b>
              <div className="col gap4 small">
                {data.keywords.map((k) => <div key={k.keyword + k.sort}>“{k.keyword}” · {k.sort === 'relevance' ? 'Liên quan' : 'Bán chạy'} · vị trí tốt nhất {k.best_position} · {k.last_day.split('-').reverse().join('/')} {k.sponsored ? <Pill tone="warn">Tài trợ</Pill> : null}</div>)}
              </div>
            </>
          )}
        </div>
      )}
    </Drawer>
  );
}

function HotTab() {
  const [sort, setSort] = useState('sales');
  const { data, loading } = useApi<{ groups: Array<{ keyword: string; day: string; items: Hit[] }> }>('/shopee/search' + qs({ sort }));
  return (
    <>
      <div className="row gap8 wrap">
        <select className="select" style={{ width: 'auto' }} value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Nguồn">
          <option value="sales">Sắp theo “Bán chạy” (Agent)</option>
          <option value="relevance">Kết quả “Liên quan” (Agent)</option>
          <option value="aff_sales">Bán chạy theo Affiliate API</option>
        </select>
        <span className="small muted">Theo từ khoá ở tab Từ khoá. Sản phẩm của đối thủ được tô màu.</span>
      </div>
      {data?.groups.length ? data.groups.map((g) => (
        <section key={g.keyword} className="panel col gap8">
          <div className="row gap8"><b>“{g.keyword}”</b><span className="small muted">{g.day.split('-').reverse().join('/')} · {g.items.length} sản phẩm</span></div>
          <div className="table-wrap">
            <table>
              <thead><tr><th>#</th><th>Sản phẩm</th><th>Shop</th><th>Giá</th><th>Đã bán</th><th>Sao</th></tr></thead>
              <tbody>
                {g.items.map((it) => (
                  <tr key={it.product_id + '-' + it.position} style={it.competitor ? { background: 'var(--brand-soft, rgba(255,90,31,.06))' } : undefined}>
                    <td className="num">{it.position}</td>
                    <td><ProductCell p={it} />{it.sponsored ? <Pill tone="warn">Tài trợ</Pill> : null}</td>
                    <td><ShopCell p={it} /></td>
                    <td className="num">{vnd(it.price)}{it.discount_pct ? <div className="small muted">-{Math.round(it.discount_pct)}%</div> : null}</td>
                    <td className="num">{soldText(it)}</td>
                    <td className="num">{it.rating ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )) : <div className="panel"><Empty title={loading ? 'Đang tải…' : 'Chưa có kết quả'}>Thêm từ khoá ở tab <Link to="/shopee/tu-khoa">Từ khoá</Link>. Agent tìm mỗi ngày và ghi lại kết quả.</Empty></div>}
    </>
  );
}

function AdsTab() {
  const [days, setDays] = useState(7);
  const { data, loading } = useApi<{ items: Array<Hit & { keyword: string; days_seen: number; best_position: number; last_day: string; first_day: string }> }>('/shopee/ads' + qs({ days }));
  return (
    <>
      <div className="row gap8 wrap">
        <select className="select" style={{ width: 'auto' }} value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Khoảng thời gian">
          {[7, 14, 30].map((d) => <option key={d} value={d}>{d} ngày gần đây</option>)}
        </select>
        <span className="small muted">Sản phẩm có nhãn “Tài trợ” khi tìm các từ khoá: shop đó đang trả tiền quảng cáo cho từ khoá này. Đối thủ xếp trước.</span>
      </div>
      {data?.items.length ? (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Từ khoá</th><th>Sản phẩm</th><th>Shop</th><th>Giá</th><th>Đã bán</th><th>Số ngày thấy</th><th>Vị trí tốt nhất</th><th>Lần cuối</th></tr></thead>
            <tbody>
              {data.items.map((a) => (
                <tr key={a.keyword + a.product_id}>
                  <td><b>{a.keyword}</b></td>
                  <td><ProductCell p={a} /></td>
                  <td><ShopCell p={a} /></td>
                  <td className="num">{vnd(a.price)}</td>
                  <td className="num">{soldText(a)}</td>
                  <td className="num">{a.days_seen}</td>
                  <td className="num">{a.best_position}</td>
                  <td className="small">{a.last_day.split('-').reverse().join('/')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <div className="panel"><Empty title={loading ? 'Đang tải…' : 'Chưa thấy sản phẩm “Tài trợ”'}>Kết quả có sau lượt tìm từ khoá đầu tiên của Agent.</Empty></div>}
    </>
  );
}

function PromosTab() {
  const { data, loading } = useApi<Array<{ id: number; kind: string; title: string; code: string; detail: string | null; ends_at: string | null; first_seen: string; last_seen: string | null; competitor: string | null; color: string | null }>>('/shopee/promos');
  const label: Record<string, string> = { voucher: 'Voucher', flash_sale: 'Flash Sale', deal: 'Deal' };
  return data?.length ? (
    <div className="table-wrap">
      <table>
        <thead><tr><th>Đối thủ</th><th>Loại</th><th>Khuyến mãi</th><th>Điều kiện</th><th>Hạn</th><th>Thấy từ</th><th>Lần cuối</th></tr></thead>
        <tbody>
          {data.map((p) => (
            <tr key={p.id}>
              <td><ShopCell p={{ ...p, shop_name: null, shop_id: null }} /></td>
              <td><Pill tone={p.kind === 'flash_sale' ? 'bad' : p.kind === 'deal' ? 'info' : 'warn'}>{label[p.kind] ?? p.kind}</Pill></td>
              <td><b>{p.title}</b>{p.code && <div className="small muted">Mã {p.code}</div>}</td>
              <td className="small">{p.detail ?? '—'}</td>
              <td className="small">{p.ends_at ? fmtDate(p.ends_at) : '—'}</td>
              <td className="small">{fmtDate(p.first_seen)}</td>
              <td className="small muted">{timeAgo(p.last_seen)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  ) : <div className="panel"><Empty title={loading ? 'Đang tải…' : 'Chưa có voucher hay flash sale'}>Agent đọc voucher và flash sale ở trang shop mỗi lượt quét shop.</Empty></div>;
}

function KeywordsTab({ onChange }: { onChange: () => void }) {
  const { canEdit } = useAuth();
  const { data, reload } = useApi<Array<{ id: number; keyword: string; enabled: number; last_searched_at: string | null }>>('/shopee/keywords');
  const [text, setText] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const refresh = () => { reload(); onChange(); };
  async function add() {
    setErr(null);
    try {
      await api('/shopee/keywords', { body: { keyword: text } });
      setText('');
      refresh();
    } catch (e) { setErr((e as Error).message); }
  }
  return (
    <div className="col gap12">
      <div className="notice small">
        Mỗi ngày Agent tìm các từ khoá này trên Shopee: ghi sản phẩm có nhãn <b>“Tài trợ”</b> (đang chạy quảng cáo) và top sản phẩm khi sắp “Bán chạy”.
        Mỗi lượt tìm tối đa 8 từ khoá (từ khoá lâu chưa tìm được ưu tiên); nên giữ 5–15 từ khoá để tài khoản Shopee phụ không bị chặn.
        Nên chọn từ khoá khách hay gõ cho sản phẩm chủ lực, vd “kem chống nắng”, “serum vitamin c”, “toner cho da dầu”.
      </div>
      {canEdit && (
        <div className="row gap8 wrap">
          <textarea className="textarea" style={{ minHeight: 60, flex: 1, minWidth: 260 }} placeholder="Mỗi dòng một từ khoá (hoặc cách nhau bằng dấu phẩy)" value={text} onChange={(e) => setText(e.target.value)} aria-label="Từ khoá mới" />
          <button type="button" className="btn primary" disabled={!text.trim()} onClick={add}><Plus size={14} />Thêm</button>
        </div>
      )}
      {err && <div className="notice bad">{err}</div>}
      {data?.length ? (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Từ khoá</th><th>Tìm lần cuối</th><th>Bật</th><th></th></tr></thead>
            <tbody>
              {data.map((k) => (
                <tr key={k.id} style={{ opacity: k.enabled ? 1 : 0.5 }}>
                  <td><b>{k.keyword}</b></td>
                  <td className="small muted">{k.last_searched_at ? timeAgo(k.last_searched_at) : 'chưa tìm'}</td>
                  <td>{canEdit ? <button type="button" className={'switch' + (k.enabled ? ' on' : '')} aria-pressed={!!k.enabled} aria-label="Bật từ khoá" onClick={async () => { await api(`/shopee/keywords/${k.id}`, { method: 'PATCH', body: { enabled: !k.enabled } }); refresh(); }} /> : (k.enabled ? 'Bật' : 'Tắt')}</td>
                  <td style={{ textAlign: 'right' }}>{canEdit && <button type="button" className="icon-btn sm" aria-label="Xoá từ khoá" onClick={async () => { await api(`/shopee/keywords/${k.id}`, { method: 'DELETE' }); refresh(); }}><Trash2 size={14} /></button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <div className="panel"><Empty title="Chưa có từ khoá">Thêm vài từ khoá ngành để theo dõi hàng hot và sản phẩm đang quảng cáo.</Empty></div>}
    </div>
  );
}
