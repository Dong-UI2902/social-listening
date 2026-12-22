import { useEffect, useMemo, useState } from 'react';
import { Printer } from 'lucide-react';
import { api } from '../api';
import { TrendChart, type Ad, type Post } from '../components';
import { FORMAT_LABEL, KIND_LABEL, fmtDate, fmtNum } from '../lib';
import { useMeta } from '../store';
import type { OverviewData } from './overviewTypes';

type Row = { competitor_id: number; name: string; color: string; posts: number; eng: number; views: number; avg_eng: number; change: number | null; top_format: string | null; ads_active: number; ads_new: number; creators: number; promos: number };
type Product = { name: string; competitor_name: string; posts: number; ads: number; questions: number; first_seen: string };
type Creator = { handle: string; competitor_name: string; posts: number; paid: number; engagement: number };
type Comments = { summary: Array<{ kind: string | null; n: number }>; groups: Array<{ kind: string | null; text: string; n: number; competitor_name: string }> };
type Promos = { posts: Array<Post>; ads: Array<{ id: number; offer: string; headline: string; started_at: string; competitor_name: string }>; livestreams: Array<{ id: number; at: string; title: string; competitor_name: string }> };

/** Bản in A4 của báo cáo. Đặt window.__reportReady khi đã tải xong để in PDF tự động. */
export default function ReportPrint() {
  const params = new URLSearchParams(window.location.search);
  // Khoảng tuỳ chỉnh (from/to, giờ Việt Nam) hoặc N ngày gần nhất.
  const DAY = /^\d{4}-\d{2}-\d{2}$/;
  const rangeFrom = params.get('from') ?? '';
  const rangeTo = params.get('to') ?? '';
  const custom = DAY.test(rangeFrom) && DAY.test(rangeTo);
  const [rf, rt] = custom ? [rangeFrom, rangeTo].sort() : ['', ''];
  const days = custom ? Math.round((Date.parse(rt) - Date.parse(rf)) / 86400000) + 1 : Math.max(1, Number(params.get('days')) || 7);
  const vnDay = (s: string) => `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`;
  const periodLabel = custom ? `${vnDay(rf)} – ${vnDay(rt)}` : `${days} ngày`;
  const q = params.toString();
  const { compById, competitors, platforms } = useMeta();
  const [d, setD] = useState<{
    ov: OverviewData; rows: Row[]; ads: Ad[]; products: Product[]; creators: Creator[]; comments: Comments; promos: Promos;
  } | null>(null);
  const [ai, setAi] = useState<{ text: string | null; reason?: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    document.title = `Báo cáo đối thủ ${periodLabel}`;
    (async () => {
      try {
        const [ov, rows, ads, products, creators, comments, promos] = await Promise.all([
          api<OverviewData>(`/overview?${q}`), api<Row[]>(`/report/competitors?${q}`), api<{ items: Ad[] }>(`/ads?${q}&sort=days_running&limit=200`),
          api<Product[]>(`/products?${q}`), api<Creator[]>(`/creators?${q}`), api<Comments>(`/comments?${q}`), api<Promos>(`/promos?${q}`),
        ]);
        setD({ ov, rows, ads: ads.items, products, creators, comments, promos });
      } catch (e) {
        setErr((e as Error).message);
      }
      try {
        setAi(await api('/report/insights', { body: Object.fromEntries(params) }));
      } catch (e) {
        setAi({ text: null, reason: `Không tạo được nhận định: ${(e as Error).message}` });
      }
    })();
  }, [q]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if ((d || err) && ai) setTimeout(() => ((window as unknown as { __reportReady: boolean }).__reportReady = true), 600);
  }, [d, err, ai]);

  const chart = useMemo(() => {
    if (!d) return { dates: [] as string[], series: [] as Array<{ name: string; color: string; values: number[] }> };
    const dates: string[] = [];
    const endMs = custom ? Date.parse(rt + 'T00:00:00Z') : Date.now() + 7 * 3600000;
    for (let i = days - 1; i >= 0; i--) dates.push(new Date(endMs - i * 86400000).toISOString().slice(0, 10));
    const ids = [...new Set(d.ov.series.map((s) => s.competitor_id))];
    return {
      dates,
      series: ids.map((id) => {
        const map = new Map(d.ov.series.filter((s) => s.competitor_id === id).map((s) => [s.d, s.e]));
        return { name: compById(id)?.name ?? `#${id}`, color: compById(id)?.color ?? '#999', values: dates.map((x) => map.get(x) ?? 0) };
      }),
    };
  }, [d, days, compById]);

  const from = custom ? vnDay(rf) : new Date(Date.now() - (days - 1) * 86400000).toLocaleDateString('vi-VN');
  const to = custom ? vnDay(rt) : new Date().toLocaleDateString('vi-VN');
  const compNames = (params.get('competitor') ?? '').split(',').filter(Boolean).map((id) => compById(Number(id))?.name).filter(Boolean);
  const platNames = (params.get('platform') ?? '').split(',').filter(Boolean).map((p) => platforms[p]?.label ?? p);
  const angles = d ? Object.entries(d.ads.reduce<Record<string, number>>((acc, a) => { if (a.angle) acc[a.angle] = (acc[a.angle] ?? 0) + 1; return acc; }, {})).sort((a, b) => b[1] - a[1]).slice(0, 6) : [];
  const voiceTotal = d?.comments.summary.reduce((s, x) => s + x.n, 0) ?? 0;

  return (
    <div className="print-root">
      <div className="print-toolbar no-print">
        <span className="small muted">Bấm In rồi chọn “Lưu thành PDF” (Save as PDF). Nên bật “Đồ hoạ nền” (Background graphics).</span>
        <button type="button" className="btn primary sm" onClick={() => window.print()} disabled={!d}><Printer size={13} />In, lưu PDF</button>
      </div>
      <article className="sheet">
        <header className="rp-head">
          <div>
            <div className="eyebrow">Social Listening</div>
            <h1>Báo cáo đối thủ {custom ? `${days} ngày` : periodLabel}</h1>
            <p>{from} – {to} · {compNames.length ? compNames.join(', ') : `${competitors.filter((c) => !c.archived).length} đối thủ`} · {platNames.length ? platNames.join(', ') : 'mọi kênh'}</p>
          </div>
          <div className="rp-meta">Tạo lúc<br /><b>{new Date().toLocaleString('vi-VN')}</b></div>
        </header>

        {err && <p className="notice bad">{err}</p>}
        {!d && !err && <p className="muted">Đang tải số liệu…</p>}

        <section className="rp-sec">
          <h2>Nhận định và đề xuất</h2>
          {ai?.text ? <AiText text={ai.text} /> : <p className="muted small">{ai ? ai.reason : 'AI đang viết nhận định…'}</p>}
        </section>

        {d && (
          <>
            <section className="rp-sec">
              <div className="rp-kpis">
                <Kpi label="Bài đăng" value={d.ov.kpis.current.posts} prev={d.ov.kpis.previous.posts} />
                <Kpi label="Tương tác" value={d.ov.kpis.current.eng} prev={d.ov.kpis.previous.eng} />
                <Kpi label="Quảng cáo mới" value={d.ov.kpis.current.ads_new} prev={d.ov.kpis.previous.ads_new} />
                <Kpi label="Creator được tag" value={d.ov.kpis.current.creators} prev={d.ov.kpis.previous.creators} />
              </div>
            </section>

            <section className="rp-sec">
              <h2>So sánh đối thủ</h2>
              <table className="rp-table rp-compare">
                <thead><tr><th>Đối thủ</th><th>Bài</th><th>Tương tác</th><th>So kỳ trước</th><th>TB/bài</th><th>Format mạnh nhất</th><th>QC chạy</th><th>QC mới</th><th>Creator</th><th>Khuyến mãi</th></tr></thead>
                <tbody>
                  {d.rows.map((r) => (
                    <tr key={r.competitor_id}>
                      <td><span className="row gap4"><i className="dot" style={{ background: r.color }} />{r.name}</span></td>
                      <td className="num">{r.posts}</td><td className="num">{fmtNum(r.eng)}</td>
                      <td className="num" style={{ color: r.change == null ? undefined : r.change >= 0 ? 'var(--good)' : 'var(--bad)' }}>{r.change == null ? '—' : `${r.change >= 0 ? '+' : ''}${r.change}%`}</td>
                      <td className="num">{fmtNum(r.avg_eng)}</td><td>{r.top_format ? FORMAT_LABEL[r.top_format] ?? r.top_format : '—'}</td>
                      <td className="num">{r.ads_active}</td><td className="num">{r.ads_new}</td><td className="num">{r.creators}</td><td className="num">{r.promos}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>

            <section className="rp-sec">
              <h2>Tương tác theo ngày</h2>
              <TrendChart dates={chart.dates} series={chart.series} />
            </section>

            <section className="rp-sec">
              <h2>Content</h2>
              <div className="rp-cols">
                <table className="rp-table">
                  <thead><tr><th>Format</th><th>Bài</th><th>TB tương tác</th></tr></thead>
                  <tbody>{d.ov.formats.map((f) => <tr key={f.format}><td>{FORMAT_LABEL[f.format] ?? f.format}</td><td className="num">{f.n}</td><td className="num">{fmtNum(f.avg_eng)}</td></tr>)}</tbody>
                </table>
                <table className="rp-table">
                  <thead><tr><th>Chủ đề</th><th>Bài</th></tr></thead>
                  <tbody>{d.ov.topics.map((t) => <tr key={t.topic}><td>{t.topic}</td><td className="num">{t.n}</td></tr>)}</tbody>
                </table>
              </div>
              <h3>Bài nhiều tương tác nhất</h3>
              <table className="rp-table">
                <thead><tr><th>Ngày</th><th>Đối thủ</th><th>Kênh</th><th>Format</th><th>Hook</th><th>View</th><th>Tương tác</th></tr></thead>
                <tbody>{d.ov.top_posts.slice(0, 8).map((p) => (
                  <tr key={p.id}><td>{fmtDate(p.posted_at)}</td><td>{p.competitor_name}</td><td>{platforms[p.platform]?.label ?? p.platform}</td><td>{p.format ? FORMAT_LABEL[p.format] ?? p.format : '—'}</td>
                    <td>{p.hook ?? p.caption?.slice(0, 90)}</td><td className="num">{fmtNum(p.views)}</td><td className="num">{fmtNum(p.engagement)}</td></tr>
                ))}</tbody>
              </table>
            </section>

            <section className="rp-sec">
              <h2>Quảng cáo</h2>
              <div className="rp-cols">
                <table className="rp-table">
                  <thead><tr><th>Angle lặp lại</th><th>Số mẫu</th></tr></thead>
                  <tbody>{angles.map(([a, n]) => <tr key={a}><td>{a}</td><td className="num">{n}</td></tr>)}</tbody>
                </table>
                <table className="rp-table">
                  <thead><tr><th>Chạy lâu nhất</th><th>Đối thủ</th><th>Ngày</th></tr></thead>
                  <tbody>{d.ads.slice(0, 6).map((a) => <tr key={a.id}><td>{a.headline}</td><td>{a.competitor_name}</td><td className="num">{a.days_running}</td></tr>)}</tbody>
                </table>
              </div>
            </section>

            <section className="rp-sec rp-cols">
              <div>
                <h2>Sản phẩm được đẩy</h2>
                <table className="rp-table">
                  <thead><tr><th>Sản phẩm</th><th>Đối thủ</th><th>Bài</th><th>QC</th></tr></thead>
                  <tbody>{d.products.slice(0, 8).map((p, i) => <tr key={i}><td>{p.name}</td><td>{p.competitor_name}</td><td className="num">{p.posts}</td><td className="num">{p.ads}</td></tr>)}</tbody>
                </table>
              </div>
              <div>
                <h2>KOC/KOL</h2>
                <table className="rp-table">
                  <thead><tr><th>Creator</th><th>Đối thủ</th><th>Bài</th><th>Tương tác</th></tr></thead>
                  <tbody>{d.creators.slice(0, 8).map((c, i) => <tr key={i}><td>{c.handle}{c.paid ? ' · tài trợ' : ''}</td><td>{c.competitor_name}</td><td className="num">{c.posts}</td><td className="num">{fmtNum(c.engagement)}</td></tr>)}</tbody>
                </table>
              </div>
            </section>

            <section className="rp-sec rp-cols">
              <div>
                <h2>Khách hàng nói gì</h2>
                <p className="small muted" style={{ margin: '0 0 6px' }}>
                  {d.comments.summary.filter((s) => s.kind).map((s) => `${KIND_LABEL[s.kind!] ?? s.kind} ${voiceTotal ? Math.round((s.n / voiceTotal) * 100) : 0}%`).join(' · ')}
                </p>
                <table className="rp-table">
                  <thead><tr><th>Comment gặp nhiều</th><th>Loại</th><th>Lần</th></tr></thead>
                  <tbody>{topVoices(d.comments.groups).map((g, i) => (
                    <tr key={i}><td>“{g.text}”</td><td>{KIND_LABEL[g.kind] ?? '—'}</td><td className="num">{g.n}</td></tr>
                  ))}</tbody>
                </table>
              </div>
              <div>
                <h2>Khuyến mãi</h2>
                <table className="rp-table">
                  <thead><tr><th>Đối thủ</th><th>Chương trình</th><th>Ưu đãi</th></tr></thead>
                  <tbody>
                    {d.promos.posts.slice(0, 5).map((p) => <tr key={`p${p.id}`}><td>{p.competitor_name}</td><td>{p.promo?.campaign ?? p.promo?.type ?? 'Khuyến mãi'}</td><td>{[p.promo?.discount, p.promo?.code].filter(Boolean).join(' · ') || '—'}</td></tr>)}
                    {d.promos.ads.slice(0, 3).map((a) => <tr key={`a${a.id}`}><td>{a.competitor_name}</td><td>{a.headline}</td><td>{a.offer}</td></tr>)}
                    {d.promos.livestreams.slice(0, 3).map((l) => <tr key={`l${l.id}`}><td>{l.competitor_name}</td><td>Livestream: {l.title}</td><td>{fmtDate(l.at, true)}</td></tr>)}
                  </tbody>
                </table>
              </div>
            </section>

            <footer className="rp-foot">
              Số liệu thu từ Agent (đọc trang công khai, nên kiểm lại khi dùng số tuyệt đối) và API chính thức. Tương tác = like + comment + share. Báo cáo do Social Listening tạo.
            </footer>
          </>
        )}
      </article>
    </div>
  );
}

/** Gộp comment trùng nội dung giữa các đối thủ, giữ câu hỏi, phàn nàn, lý do không mua. */
function topVoices(groups: Comments['groups']) {
  const map = new Map<string, { kind: string; text: string; n: number }>();
  for (const g of groups) {
    if (!g.kind || !['question', 'complaint', 'objection'].includes(g.kind)) continue;
    const key = `${g.kind}|${g.text}`;
    const cur = map.get(key);
    if (cur) cur.n += g.n;
    else map.set(key, { kind: g.kind, text: g.text, n: g.n });
  }
  return [...map.values()].sort((a, b) => b.n - a.n).slice(0, 8);
}

function Kpi({ label, value, prev }: { label: string; value?: number; prev?: number }) {
  const pct = value != null && prev ? Math.round(((value - prev) / prev) * 100) : null;
  return (
    <div className="rp-kpi">
      <span>{label}</span>
      <b>{fmtNum(value ?? 0)}</b>
      <small style={{ color: pct == null ? undefined : pct >= 0 ? 'var(--good)' : 'var(--bad)' }}>{pct == null ? 'chưa có kỳ trước' : `${pct >= 0 ? '+' : ''}${pct}% so với kỳ trước`}</small>
    </div>
  );
}

/** Hiển thị đoạn chữ AI viết: gạch đầu dòng thành danh sách, **đậm** thành chữ đậm. */
function AiText({ text }: { text: string }) {
  const bold = (s: string) => s.split(/\*\*(.+?)\*\*/g).map((part, i) => (i % 2 ? <b key={i}>{part}</b> : part));
  const blocks: Array<{ type: 'p' | 'li' | 'h'; text: string }> = text.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
    if (/^[-*•]\s+/.test(l)) return { type: 'li', text: l.replace(/^[-*•]\s+/, '') };
    if (/^(#+\s+|\d+\.\s+)/.test(l)) return { type: 'h', text: l.replace(/^#+\s+/, '') };
    return { type: 'p', text: l };
  });
  return (
    <div className="rp-ai">
      {blocks.map((b, i) => (b.type === 'li' ? <div key={i} className="rp-li">{bold(b.text)}</div> : b.type === 'h' ? <h3 key={i}>{bold(b.text)}</h3> : <p key={i}>{bold(b.text)}</p>))}
    </div>
  );
}
