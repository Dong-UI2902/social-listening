import { useEffect, useState } from 'react';
import { NavLink, useParams } from 'react-router-dom';
import { Activity, BarChart3, ExternalLink, Gift, Image, Layers, Megaphone, MessageSquare, Package, Search, UserRound } from 'lucide-react';
import { qs, useApi } from '../api';
import { AdCard, Avatar, Drawer, Empty, GlobalFilters, MultiSelect, Pill, PlatformBadge, PostCard, type Ad, type Post } from '../components';
import { FORMAT_LABEL, KIND_LABEL, KIND_TONE, fmtDate, fmtNum, placeholderBg, timeAgo } from '../lib';
import { useFilters } from '../store';
import { ContentInsights } from './ContentInsights';
import type { OverviewData } from './overviewTypes';
import { PostDrawer } from './PostDrawer';

const TABS = [
  { id: 'posts', label: 'Bài đăng', icon: Layers },
  { id: 'ads', label: 'Quảng cáo', icon: Megaphone },
  { id: 'stories', label: 'Story', icon: Image },
  { id: 'products', label: 'Sản phẩm', icon: Package },
  { id: 'creators', label: 'KOC/KOL', icon: UserRound },
  { id: 'comments', label: 'Khách hàng', icon: MessageSquare },
  { id: 'promos', label: 'Khuyến mãi', icon: Gift },
];

function useDebounced<T>(v: T, ms = 350): T {
  const [d, setD] = useState(v);
  useEffect(() => {
    const t = setTimeout(() => setD(v), ms);
    return () => clearTimeout(t);
  }, [v, ms]);
  return d;
}

export default function Explorer() {
  const { tab = 'posts' } = useParams();
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  return (
    <div className="page">
      <div className="row gap12 wrap" style={{ justifyContent: 'space-between' }}>
        <nav className="tabs" aria-label="Loại dữ liệu">
          {TABS.map(({ id, label, icon: Icon }) => (
            <NavLink key={id} to={`/explorer/${id}`} className={() => (tab === id ? 'on' : '')}>
              <Icon size={15} />{label}
            </NavLink>
          ))}
        </nav>
        {(tab === 'posts' || tab === 'ads') && (
          <label className="search">
            <Search size={15} />
            <input className="input" placeholder={tab === 'ads' ? 'Tìm headline, nội dung, angle…' : 'Tìm caption, hook, chủ đề…'} value={q} onChange={(e) => setQ(e.target.value)} aria-label="Tìm kiếm" />
          </label>
        )}
      </div>
      {tab === 'posts' && <PostsTab q={dq} />}
      {tab === 'ads' && <AdsTab q={dq} />}
      {tab === 'stories' && <StoriesTab />}
      {tab === 'products' && <ProductsTab />}
      {tab === 'creators' && <CreatorsTab />}
      {tab === 'comments' && <CommentsTab />}
      {tab === 'promos' && <PromosTab />}
    </div>
  );
}

function PostsTab({ q }: { q: string }) {
  const f = useFilters();
  const [formats, setFormats] = useState<string[]>([]);
  const [sort, setSort] = useState('engagement');
  const [open, setOpen] = useState<number | null>(null);
  const { data, loading } = useApi<{ total: number; items: Post[] }>('/posts' + qs({ ...f.query, format: formats, sort, q, limit: 120 }));
  const insights = useApi<OverviewData>('/overview' + qs(f.query));
  const [showInsights, setShowInsights] = useState(() => {
    try {
      return localStorage.getItem('radar.insights') !== '0';
    } catch {
      return true;
    }
  });
  const toggleInsights = () => {
    setShowInsights((v) => {
      try {
        localStorage.setItem('radar.insights', v ? '0' : '1');
      } catch {
        /* bỏ qua */
      }
      return !v;
    });
  };
  return (
    <>
      <div className="filter-panel">
        <div className="filter-group">
          <div className="filter-group-title"><Layers size={14} />Bài đăng</div>
          <GlobalFilters>
            <MultiSelect icon={<Activity size={14} />} label="Format" options={Object.entries(FORMAT_LABEL).map(([value, label]) => ({ value, label }))} value={formats} onChange={setFormats} />
          </GlobalFilters>
        </div>
      </div>
      <button type="button" className="btn sm insights-toggle" onClick={toggleInsights} aria-expanded={showInsights}>
        <BarChart3 size={14} />{showInsights ? 'Ẩn phân tích nội dung' : 'Hiện phân tích nội dung: format, chủ đề, khung giờ, share of voice'}
      </button>
      {showInsights && insights.data && <ContentInsights data={insights.data} />}
      <div className="sort-row">
        <label className="small">Sắp xếp:{' '}
          <select value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="engagement">Tương tác cao nhất</option>
            <option value="views">View cao nhất</option>
            <option value="recent">Mới nhất</option>
          </select>
        </label>
        <span className="small muted">Đang hiện <b className="num" style={{ color: 'var(--fg)' }}>{data?.items.length ?? 0}</b> / {data?.total ?? 0} bài</span>
      </div>
      {loading && !data ? <Skeletons /> : data?.items.length ? (
        <div className="cards">{data.items.map((p) => <PostCard key={p.id} post={p} onOpen={() => setOpen(p.id)} />)}</div>
      ) : <div className="panel"><Empty title="Không có bài nào khớp bộ lọc" /></div>}
      <PostDrawer id={open} onClose={() => setOpen(null)} />
    </>
  );
}

function AdsTab({ q }: { q: string }) {
  const f = useFilters();
  const [sort, setSort] = useState('days_running');
  const [status, setStatus] = useState<string[]>(['1']);
  const [open, setOpen] = useState<Ad | null>(null);
  const { data, loading } = useApi<{ total: number; items: Ad[] }>('/ads' + qs({ ...f.query, active: status[0], sort, q, limit: 120 }));
  return (
    <>
      <div className="filter-panel">
        <div className="filter-group">
          <div className="filter-group-title"><Megaphone size={14} />Quảng cáo · Meta Ad Library</div>
          <GlobalFilters>
            <MultiSelect single icon={<Activity size={14} />} label="Mọi trạng thái" options={[{ value: '1', label: 'Đang chạy' }]} value={status} onChange={setStatus} />
          </GlobalFilters>
        </div>
      </div>
      <div className="sort-row">
        <label className="small">Sắp xếp:{' '}
          <select value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="days_running">Chạy lâu nhất</option>
            <option value="recent">Mới chạy</option>
          </select>
        </label>
        <span className="small muted">Đang hiện <b className="num" style={{ color: 'var(--fg)' }}>{data?.items.length ?? 0}</b> / {data?.total ?? 0} quảng cáo · chạy càng lâu thường là mẫu đang có lãi</span>
      </div>
      {loading && !data ? <Skeletons /> : data?.items.length ? (
        <div className="cards">{data.items.map((a) => <AdCard key={a.id} ad={a} onOpen={() => setOpen(a)} />)}</div>
      ) : <div className="panel"><Empty title="Không có quảng cáo nào khớp bộ lọc" /></div>}
      <Drawer open={!!open} onClose={() => setOpen(null)} title={open && <div className="row gap8"><Avatar name={open.competitor_name} color={open.competitor_color} /><b>{open.competitor_name}</b></div>}>
        {open && (
          <>
            <div className="row gap8 wrap">
              {open.active ? <Pill tone="good">Đang chạy {open.days_running} ngày</Pill> : <Pill>Đã dừng sau {open.days_running} ngày</Pill>}
              {open.platforms.map((p) => <PlatformBadge key={p} platform={p} />)}
            </div>
            <div className="pv-media" style={{ aspectRatio: '1', ...(open.screenshot || open.media_url ? { backgroundImage: `url(${open.screenshot || open.media_url})` } : { background: placeholderBg(open.competitor_color, open.id) }) }}>
              {!(open.screenshot || open.media_url) && <span className="pv-media-text">{open.headline}</span>}
            </div>
            <dl className="kv">
              <dt>Angle</dt><dd>{open.angle ?? '—'}</dd>
              <dt>Sản phẩm</dt><dd>{open.product ?? '—'}</dd>
              <dt>Ưu đãi</dt><dd>{open.offer ?? '—'}</dd>
              <dt>Headline</dt><dd>{open.headline ?? '—'}</dd>
              <dt>CTA</dt><dd>{open.cta ?? '—'}</dd>
              <dt>Bắt đầu</dt><dd>{fmtDate(open.started_at)}</dd>
              <dt>Thấy gần nhất</dt><dd>{fmtDate(open.last_seen_at, true)}</dd>
              <dt>Phiên bản</dt><dd>{open.versions ?? '—'}</dd>
              <dt>Link đích</dt><dd>{open.landing_url ? <a href={open.landing_url} target="_blank" rel="noreferrer">{open.landing_url}</a> : '—'}</dd>
              <dt>ID thư viện</dt><dd className="mono small">{open.library_id}</dd>
            </dl>
            <div><div className="eyebrow">Nội dung</div><p style={{ whiteSpace: 'pre-wrap' }}>{open.body}</p></div>
            {/^\d+$/.test(open.library_id) && (
              <a className="btn" style={{ alignSelf: 'flex-start' }} href={`https://www.facebook.com/ads/library/?id=${open.library_id}`} target="_blank" rel="noreferrer">
                <ExternalLink size={14} />Xem quảng cáo trên Ad Library
              </a>
            )}
          </>
        )}
      </Drawer>
    </>
  );
}

function StoriesTab() {
  const f = useFilters();
  const { data } = useApi<Array<{ id: number; competitor_name: string; competitor_color: string; platform: string; observed_at: string; text: string | null; link: string | null; promo_code: string | null; screenshot: string | null }>>('/stories' + qs(f.query));
  return (
    <>
      <div className="filter-panel"><GlobalFilters /></div>
      {data?.length ? (
        <div className="cards">
          {data.map((s) => (
            <article className="card" key={s.id}>
              <div className="card-top"><span className="run-pill">{timeAgo(s.observed_at)}</span></div>
              <div className="pv-media" style={{ aspectRatio: '9/16', ...(s.screenshot ? { backgroundImage: `url(${s.screenshot})` } : { background: placeholderBg(s.competitor_color, s.id) }) }}>
                {!s.screenshot && <span className="pv-media-text">{s.text}</span>}
                {s.promo_code && <span className="pv-tag">Mã {s.promo_code}</span>}
              </div>
              <div className="card-bottom"><Avatar name={s.competitor_name} color={s.competitor_color} size={22} /><span className="grow truncate">{s.competitor_name}</span><PlatformBadge platform={s.platform} /></div>
            </article>
          ))}
        </div>
      ) : <div className="panel"><Empty title="Chưa có Story">Story do Agent chụp lại mỗi lần quét. Story biến mất sau 24 giờ nên cần Agent chạy ít nhất 1 lần/ngày.</Empty></div>}
    </>
  );
}

function ProductsTab() {
  const f = useFilters();
  const { data } = useApi<Array<{ name: string; competitor_name: string; competitor_color: string; posts: number; ads: number; questions: number; first_seen: string }>>('/products' + qs(f.query));
  const fresh = (d: string) => Date.now() - new Date(d.replace(' ', 'T') + 'Z').getTime() < 14 * 86400000;
  return (
    <>
      <div className="filter-panel"><GlobalFilters /></div>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Sản phẩm</th><th>Đối thủ</th><th>Bài</th><th>Quảng cáo</th><th>Câu hỏi từ khách</th><th>Lần đầu thấy</th><th>Trạng thái</th></tr></thead>
          <tbody>
            {data?.map((p, i) => (
              <tr key={i}>
                <td><b>{p.name}</b></td>
                <td><span className="row gap8"><i className="dot" style={{ background: p.competitor_color }} />{p.competitor_name}</span></td>
                <td className="num">{p.posts}</td><td className="num">{p.ads}</td><td className="num">{p.questions}</td>
                <td>{fmtDate(p.first_seen)}</td>
                <td>{p.ads >= 3 ? <Pill tone="bad">Đang được đẩy</Pill> : fresh(p.first_seen) ? <Pill tone="info">Mới</Pill> : p.questions >= 5 ? <Pill tone="good">Khách quan tâm</Pill> : <Pill>Bình thường</Pill>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!data?.length && <Empty title="Chưa có sản phẩm">AI gắn tên sản phẩm cho từng bài và quảng cáo sau khi phân tích.</Empty>}
      </div>
    </>
  );
}

function CreatorsTab() {
  const f = useFilters();
  const { data } = useApi<Array<{ handle: string; competitor_name: string; competitor_color: string; posts: number; paid: number; formats: string | null; last_at: string; engagement: number }>>('/creators' + qs(f.query));
  const byComp = new Map<string, number>();
  data?.forEach((c) => byComp.set(c.competitor_name, (byComp.get(c.competitor_name) ?? 0) + 1));
  return (
    <>
      <div className="filter-panel"><GlobalFilters /></div>
      <div className="grid g-kpi">
        {[...byComp.entries()].map(([name, n]) => (
          <div className="panel kpi" key={name}><div className="lbl">Creator của {name}</div><div className="val">{n}</div></div>
        ))}
      </div>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Creator</th><th>Hợp tác với</th><th>Bài</th><th>Có nhãn tài trợ</th><th>Kiểu nội dung</th><th>Tương tác</th><th>Gần nhất</th></tr></thead>
          <tbody>
            {data?.map((c, i) => (
              <tr key={i}>
                <td><b>{c.handle}</b></td>
                <td><span className="row gap8"><i className="dot" style={{ background: c.competitor_color }} />{c.competitor_name}</span></td>
                <td className="num">{c.posts}</td>
                <td>{c.paid ? <Pill tone="brand">{c.paid} bài</Pill> : '—'}</td>
                <td>{(c.formats ?? '').split(',').filter(Boolean).map((x) => FORMAT_LABEL[x] ?? x).join(', ') || '—'}</td>
                <td className="num">{fmtNum(c.engagement)}</td>
                <td>{fmtDate(c.last_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!data?.length && <Empty title="Chưa thấy creator nào">Creator được nhận ra qua tag, mention và nhãn “Paid partnership”.</Empty>}
      </div>
    </>
  );
}

function CommentsTab() {
  const f = useFilters();
  const [kinds, setKinds] = useState<string[]>([]);
  const { data } = useApi<{ summary: Array<{ kind: string | null; n: number }>; groups: Array<{ kind: string | null; text: string; n: number; competitor_name: string; competitor_color: string }> }>('/comments' + qs({ ...f.query, kind: kinds }));
  const total = data?.summary.reduce((a, s) => a + s.n, 0) ?? 0;
  return (
    <>
      <div className="filter-panel"><GlobalFilters /></div>
      <div className="grid g-3">
        {data?.summary.filter((s) => s.kind).map((s) => (
          <button type="button" key={s.kind} className="panel kpi" style={{ textAlign: 'left', cursor: 'pointer', outline: kinds.includes(s.kind!) ? '2px solid var(--accent)' : undefined }}
            onClick={() => setKinds(kinds.includes(s.kind!) ? kinds.filter((k) => k !== s.kind) : [...kinds, s.kind!])}>
            <div className="lbl"><Pill tone={KIND_TONE[s.kind!]}>{KIND_LABEL[s.kind!] ?? s.kind}</Pill></div>
            <div className="val">{s.n}</div>
            <div className="small muted">{total ? Math.round((s.n / total) * 100) : 0}% số comment</div>
          </button>
        ))}
      </div>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Comment</th><th>Loại</th><th>Đối thủ</th><th>Số lần gặp</th></tr></thead>
          <tbody>
            {data?.groups.map((g, i) => (
              <tr key={i}>
                <td>{g.text}</td>
                <td>{g.kind ? <Pill tone={KIND_TONE[g.kind]}>{KIND_LABEL[g.kind] ?? g.kind}</Pill> : <Pill>Chưa phân loại</Pill>}</td>
                <td><span className="row gap8"><i className="dot" style={{ background: g.competitor_color }} />{g.competitor_name}</span></td>
                <td className="num">{g.n}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!data?.groups.length && <Empty title="Chưa có comment" />}
      </div>
    </>
  );
}

function PromosTab() {
  const f = useFilters();
  const { data } = useApi<{
    posts: Array<Post & { promo: Post['promo'] }>;
    ads: Array<{ id: number; offer: string; headline: string; started_at: string; active: number; competitor_name: string; competitor_color: string }>;
    livestreams: Array<{ id: number; at: string; title: string; url: string; platform: string; competitor_name: string; competitor_color: string }>;
    stories: Array<{ id: number; promo_code: string; text: string; observed_at: string; competitor_name: string; competitor_color: string }>;
  }>('/promos' + qs(f.query));
  const Who = ({ n, c }: { n: string; c: string }) => <span className="row gap8"><i className="dot" style={{ background: c }} />{n}</span>;
  return (
    <>
      <div className="filter-panel"><GlobalFilters /></div>
      <div className="grid g-2">
        <section className="panel">
          <div className="panel-head"><div><span className="eyebrow">Bài đăng</span><h3>Campaign, giảm giá, voucher</h3></div></div>
          <div className="table-wrap"><table>
            <thead><tr><th>Đối thủ</th><th>Campaign</th><th>Hình thức</th><th>Mức giảm</th><th>Ngày</th></tr></thead>
            <tbody>{data?.posts.map((p) => (
              <tr key={p.id}><td><Who n={p.competitor_name} c={p.competitor_color} /></td><td>{p.promo?.campaign ?? '—'}</td><td>{p.promo?.type ?? '—'}</td><td>{p.promo?.discount ?? '—'}{p.promo?.code ? ` · ${p.promo.code}` : ''}</td><td>{fmtDate(p.posted_at)}</td></tr>
            ))}</tbody>
          </table>{!data?.posts.length && <Empty title="Chưa thấy khuyến mãi trong bài" />}</div>
        </section>
        <section className="panel">
          <div className="panel-head"><div><span className="eyebrow">Quảng cáo</span><h3>Ưu đãi trong quảng cáo</h3></div></div>
          <div className="table-wrap"><table>
            <thead><tr><th>Đối thủ</th><th>Ưu đãi</th><th>Headline</th><th>Từ ngày</th></tr></thead>
            <tbody>{data?.ads.map((a) => (
              <tr key={a.id}><td><Who n={a.competitor_name} c={a.competitor_color} /></td><td><b>{a.offer}</b></td><td>{a.headline}</td><td>{fmtDate(a.started_at)}</td></tr>
            ))}</tbody>
          </table>{!data?.ads.length && <Empty title="Chưa có" />}</div>
        </section>
        <section className="panel">
          <div className="panel-head"><div><span className="eyebrow">Livestream</span><h3>Lịch livestream</h3></div></div>
          <div className="table-wrap"><table>
            <thead><tr><th>Đối thủ</th><th>Tiêu đề</th><th>Lúc</th></tr></thead>
            <tbody>{data?.livestreams.map((l) => (
              <tr key={l.id}><td><Who n={l.competitor_name} c={l.competitor_color} /></td><td>{l.title}</td><td>{fmtDate(l.at, true)}</td></tr>
            ))}</tbody>
          </table>{!data?.livestreams.length && <Empty title="Chưa có" />}</div>
        </section>
        <section className="panel">
          <div className="panel-head"><div><span className="eyebrow">Story</span><h3>Mã giảm giá trên Story</h3></div></div>
          <div className="table-wrap"><table>
            <thead><tr><th>Đối thủ</th><th>Mã</th><th>Nội dung</th><th>Lúc</th></tr></thead>
            <tbody>{data?.stories.map((s) => (
              <tr key={s.id}><td><Who n={s.competitor_name} c={s.competitor_color} /></td><td className="mono">{s.promo_code}</td><td>{s.text}</td><td>{timeAgo(s.observed_at)}</td></tr>
            ))}</tbody>
          </table>{!data?.stories.length && <Empty title="Chưa có" />}</div>
        </section>
      </div>
    </>
  );
}

function Skeletons() {
  return <div className="cards">{Array.from({ length: 8 }, (_, i) => <div key={i} className="skeleton" style={{ minHeight: 420 }} />)}</div>;
}
