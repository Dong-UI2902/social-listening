import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowDownRight, ArrowRight, ArrowUpRight, Gift, MessageSquare, Package, Radio, UserRound } from 'lucide-react';
import { api, qs, useApi } from '../api';
import { BrandNudge, Empty, GlobalFilters, PageHead, Pill, PostCard, Spark, TrendChart } from '../components';
import { KIND_LABEL, KIND_TONE, fmtDate, fmtNum, pct, timeAgo } from '../lib';
import { useFilters, useMeta } from '../store';
import type { OverviewData } from './overviewTypes';
import { PostDrawer } from './PostDrawer';
import { MuseSyncBanner } from '../museSync';

export default function OverviewPage() {
  const f = useFilters();
  const { competitors, compById, reloadCompetitors, reloadAlerts } = useMeta();
  const { data, loading, reload } = useApi<OverviewData>('/overview' + qs(f.query));
  const [open, setOpen] = useState<number | null>(null);
  const [seeding, setSeeding] = useState(false);
  const [seedErr, setSeedErr] = useState<string | null>(null);

  const chart = useMemo(() => {
    if (!data) return { dates: [] as string[], series: [] as Array<{ name: string; color: string; values: number[] }> };
    const dates: string[] = [];
    // Trục ngày kết thúc ở "đến ngày" của khoảng tuỳ chỉnh, không thì ở hôm nay.
    const endMs = data.to ? Date.parse(data.to + 'T00:00:00Z') : Date.now() + 7 * 3600000;
    for (let i = data.days - 1; i >= 0; i--) dates.push(new Date(endMs - i * 86400000).toISOString().slice(0, 10));
    const ids = [...new Set(data.series.map((s) => s.competitor_id))];
    return {
      dates,
      series: ids.map((id) => {
        const c = compById(id);
        const map = new Map(data.series.filter((s) => s.competitor_id === id).map((s) => [s.d, s.e]));
        return { name: c?.name ?? `#${id}`, color: c?.color ?? '#999', values: dates.map((d) => map.get(d) ?? 0) };
      }),
    };
  }, [data, compById]);

  if (!competitors.length && !loading) {
    return (
      <div className="page">
        <PageHead title="Tổng quan" />
        <div className="panel">
          <Empty title="Chưa có đối thủ nào">
            <p>Thêm đối thủ đầu tiên, hoặc tạo dữ liệu mẫu để xem giao diện trước.</p>
            <div className="row gap8" style={{ justifyContent: 'center' }}>
              <Link className="btn primary" to="/doi-thu">Thêm đối thủ</Link>
              <button
                type="button" className="btn" disabled={seeding}
                onClick={async () => {
                  setSeeding(true);
                  try {
                    await api('/demo', { method: 'POST' });
                    reloadCompetitors();
                    reloadAlerts();
                    reload();
                  } catch (e) {
                    setSeedErr((e as Error).message);
                  } finally {
                    setSeeding(false);
                  }
                }}
              >
                {seeding ? 'Đang tạo…' : 'Tạo dữ liệu mẫu'}
              </button>
            </div>
            {seedErr && <div className="notice bad" style={{ marginTop: 12 }}>Không tạo được: {seedErr}. Kiểm tra cửa sổ chạy server (npm run dev).</div>}
          </Empty>
        </div>
      </div>
    );
  }

  const k = data?.kpis;
  const totalSeries = chart.dates.map((_, i) => chart.series.reduce((a, s) => a + s.values[i], 0));
  const postsSeries = chart.dates.map((d) => (data?.series ?? []).filter((s) => s.d === d).reduce((a, s) => a + s.n, 0));
  const Who = ({ id }: { id: number }) => {
    const c = compById(id);
    return <span className="row gap4 small muted minw0"><i className="dot" style={{ background: c?.color }} /><span className="truncate">{c?.name}</span></span>;
  };
  const voiceTotal = data?.voice.kinds.reduce((a, x) => a + x.n, 0) ?? 0;
  const negative = data?.voice.kinds.filter((x) => x.kind === 'complaint' || x.kind === 'objection').reduce((a, x) => a + x.n, 0) ?? 0;

  return (
    <div className="page">
      <PageHead title="Tổng quan" sub="Những gì đáng chú ý ở đối thủ trong khoảng thời gian đang chọn" right={<GlobalFilters />} />
      <MuseSyncBanner />
      <BrandNudge />
      {(() => {
        const real = competitors.filter((c) => !c.is_demo && !c.archived);
        if (!real.length || real.some((c) => c.posts > 0)) return null;
        const waiting = real.filter((c) => c.scan && ['backfill_waiting', 'backfill_running', 'waiting'].includes(c.scan.state)).length;
        return (
          <div className="notice">
            <b>Chưa có dữ liệu.</b> {waiting ? `${waiting}/${real.length} đối thủ đang chờ hoặc đang quét lùi lần đầu.` : 'Agent chưa nộp kết quả nào.'}{' '}
            Dữ liệu hiện ở đây sau khi Agent nộp kết quả lượt đầu. <Link to="/doi-thu">Xem tiến độ từng đối thủ</Link>
          </div>
        );
      })()}

      <div className="grid g-kpi">
        <Kpi label="Bài đăng của đối thủ" cur={k?.current.posts} prev={k?.previous.posts} spark={postsSeries} />
        <Kpi label="Tổng tương tác" cur={k?.current.eng} prev={k?.previous.eng} spark={totalSeries} />
        <Kpi label="Quảng cáo mới" cur={k?.current.ads_new} prev={k?.previous.ads_new} extra={k ? `${k.current.ads_active} quảng cáo đang chạy` : undefined} />
        <Kpi label="Creator được tag" cur={k?.current.creators} prev={k?.previous.creators} />
      </div>

      <div className="grid g-main">
        <section className="panel">
          <div className="panel-head">
            <div><span className="eyebrow">Xu hướng</span><h3>Tương tác theo ngày</h3></div>
            <Link to="/explorer/posts" className="small">Phân tích nội dung</Link>
          </div>
          <TrendChart dates={chart.dates} series={chart.series} />
        </section>
        <section className="panel">
          <div className="panel-head">
            <div><span className="eyebrow">Cảnh báo</span><h3>Thay đổi đáng chú ý</h3></div>
            <Link to="/tu-dong" className="small">Xem tất cả</Link>
          </div>
          {data?.alerts.length ? (
            <div className="alert-list">
              {data.alerts.map((a) => (
                <div key={a.id} className={'alert-item' + (a.read ? ' read' : '')}>
                  <span className={`sev s-${a.severity}`} />
                  <div><div>{a.title}</div><div className="small muted">{timeAgo(a.created_at)}</div></div>
                </div>
              ))}
            </div>
          ) : (
            <Empty title="Chưa có cảnh báo">Cảnh báo xuất hiện khi có bài viral, đợt quảng cáo mới hoặc khuyến mãi.</Empty>
          )}
        </section>
      </div>

      <div className="grid g-4">
        <MiniCard icon={<Package size={15} />} title="Sản phẩm đang được đẩy" to="/explorer/products" empty="AI gắn tên sản phẩm sau khi phân tích."
          items={data?.products.map((p) => ({
            key: p.competitor_id + p.name,
            main: <span className="row gap8 minw0"><b className="truncate">{p.name}</b>{p.is_new ? <Pill tone="info">Mới</Pill> : null}</span>,
            sub: <Who id={p.competitor_id} />,
            right: <span className="small muted num">{p.ads} ads · {p.posts} bài</span>,
          }))} />
        <MiniCard icon={<UserRound size={15} />} title="KOC/KOL" to="/explorer/creators" empty="Chưa thấy creator nào được tag."
          head={data ? <span className="mini-stat"><b className="num">{data.creators.new_count}</b> creator mới trong kỳ</span> : null}
          items={data?.creators.top.map((c) => ({
            key: c.handle + c.competitor_id,
            main: <span className="row gap8 minw0"><b className="truncate">{c.handle}</b>{c.paid ? <Pill tone="brand">Tài trợ</Pill> : null}</span>,
            sub: <Who id={c.competitor_id} />,
            right: <span className="small muted num">{fmtNum(c.eng)}</span>,
          }))} />
        <MiniCard icon={<MessageSquare size={15} />} title="Khách hàng nói gì" to="/explorer/comments" empty="Chưa có comment được phân loại."
          head={data && voiceTotal ? <span className="mini-stat"><b className="num">{Math.round((negative / voiceTotal) * 100)}%</b> comment là phàn nàn hoặc lý do không mua</span> : null}
          items={data?.voice.top.map((v) => ({
            key: v.kind + v.text,
            main: <span className="clamp2">“{v.text}”</span>,
            sub: <Pill tone={KIND_TONE[v.kind]}>{KIND_LABEL[v.kind] ?? v.kind}</Pill>,
            right: <span className="small muted num">{v.n} lần</span>,
          }))} />
        <MiniCard icon={<Gift size={15} />} title="Khuyến mãi" to="/explorer/promos" empty="Chưa thấy khuyến mãi trong kỳ."
          items={data?.promos.map((p, i) => ({
            key: `${p.kind}-${i}`,
            main: <span className="row gap8 minw0">{p.kind === 'live' && <Radio size={13} color="var(--bad)" />}<b className="truncate">{p.title}</b></span>,
            sub: <span className="row gap8 minw0"><Who id={p.competitor_id} />{p.detail && <span className="small muted truncate">· {p.detail}</span>}</span>,
            right: <span className="small muted">{p.kind === 'live' ? fmtDate(p.at, true) : p.kind === 'ad' ? 'Quảng cáo' : timeAgo(p.at)}</span>,
          }))} />
      </div>

      <section className="col gap12">
        <div className="sort-row">
          <div><span className="eyebrow">Viral</span><h3 style={{ fontSize: 17 }}>Bài nhiều tương tác nhất</h3></div>
          <Link to="/explorer/posts" className="btn sm">Mở Explorer</Link>
        </div>
        {data?.top_posts.length ? (
          <div className="cards">{data.top_posts.map((p) => <PostCard key={p.id} post={p} onOpen={() => setOpen(p.id)} />)}</div>
        ) : (
          <div className="panel"><Empty title="Chưa có bài trong khoảng thời gian này" /></div>
        )}
      </section>
      <PostDrawer id={open} onClose={() => setOpen(null)} />
    </div>
  );
}

type MiniItem = { key: string | number; main: ReactNode; sub: ReactNode; right?: ReactNode };

function MiniCard({ icon, title, to, items, head, empty }: { icon: ReactNode; title: string; to: string; items?: MiniItem[]; head?: ReactNode; empty: string }) {
  return (
    <section className="panel mini">
      <div className="mini-head">
        <span className="mini-ico">{icon}</span>
        <h3 className="grow">{title}</h3>
      </div>
      {head}
      <div className="mini-list">
        {items?.length ? items.map((it) => (
          <div className="mini-item" key={it.key}>
            <div className="minw0 grow">{it.main}<div style={{ marginTop: 2 }}>{it.sub}</div></div>
            {it.right && <div className="mini-right">{it.right}</div>}
          </div>
        )) : <p className="small muted" style={{ margin: 0 }}>{empty}</p>}
      </div>
      <Link to={to} className="mini-more">Xem tất cả <ArrowRight size={13} /></Link>
    </section>
  );
}

function Kpi({ label, cur, prev, spark, extra }: { label: string; cur?: number; prev?: number; spark?: number[]; extra?: string }) {
  const d = cur != null && prev != null ? pct(cur, prev) : null;
  return (
    <section className="panel kpi">
      <div className="row gap8" style={{ justifyContent: 'space-between' }}>
        <span className="lbl">{label}</span>
        {d != null && (
          <span className={'delta ' + (d >= 0 ? 'up' : 'dn')}>
            {d >= 0 ? <ArrowUpRight size={12} /> : <ArrowDownRight size={12} />}
            {Math.abs(d)}%
          </span>
        )}
      </div>
      <div className="val">{cur == null ? '—' : fmtNum(cur)}</div>
      <div className="small muted">{extra ?? (prev ? `Kỳ trước: ${fmtNum(prev)}` : 'Chưa có dữ liệu kỳ trước')}</div>
      {spark && <Spark values={spark} color="var(--brand)" />}
    </section>
  );
}
