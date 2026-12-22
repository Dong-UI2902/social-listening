import { FORMAT_LABEL, fmtNum } from '../lib';
import { useMeta } from '../store';
import type { OverviewData } from './overviewTypes';

/** Phân tích sâu về nội dung: share of voice, format, chủ đề, khung giờ. Đặt trong tab Bài đăng của Explorer. */
export function ContentInsights({ data }: { data: OverviewData }) {
  const { platforms, compById } = useMeta();
  const totalSov = new Map<number, number>();
  data.sov.forEach((s) => totalSov.set(s.competitor_id, (totalSov.get(s.competitor_id) ?? 0) + s.e));
  const maxSov = Math.max(1, ...totalSov.values());
  const heatMax = Math.max(1, ...data.heatmap.map((h) => h.n));
  const maxFormat = Math.max(1, data.formats[0]?.avg_eng ?? 1);
  const maxTopic = Math.max(1, data.topics[0]?.n ?? 1);

  return (
    <>
      <div className="grid g-3">
        <section className="panel">
          <div className="panel-head"><div><span className="eyebrow">Share of voice</span><h3>Tương tác theo kênh</h3></div></div>
          {[...totalSov.entries()].sort((a, b) => b[1] - a[1]).map(([cid, total]) => {
            const c = compById(cid);
            return (
              <div className="sov-row" key={cid}>
                <span className="row gap8 minw0"><i className="dot" style={{ background: c?.color }} /><span className="truncate">{c?.name}</span></span>
                <div className="sov-bar">
                  {data.sov.filter((s) => s.competitor_id === cid).map((s) => (
                    <i key={s.platform} title={`${platforms[s.platform]?.label}: ${fmtNum(s.e)}`} style={{ width: `${(s.e / maxSov) * 100}%`, background: platforms[s.platform]?.color }} />
                  ))}
                </div>
                <span className="num muted" style={{ textAlign: 'right' }}>{fmtNum(total)}</span>
              </div>
            );
          })}
          <div className="legend">
            {[...new Set(data.sov.map((s) => s.platform))].map((p) => <span key={p}><i style={{ background: platforms[p]?.color }} />{platforms[p]?.label}</span>)}
          </div>
        </section>
        <section className="panel">
          <div className="panel-head"><div><span className="eyebrow">Format</span><h3>Format hiệu quả nhất</h3></div></div>
          <table>
            <thead><tr><th>Format</th><th>Bài</th><th>TB tương tác</th></tr></thead>
            <tbody>
              {data.formats.map((x) => (
                <tr key={x.format}>
                  <td>{FORMAT_LABEL[x.format] ?? x.format}</td>
                  <td className="num">{x.n}</td>
                  <td className="num">{fmtNum(x.avg_eng)}<span className="bar-in" style={{ width: `${(x.avg_eng / maxFormat) * 100}%` }} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <section className="panel">
          <div className="panel-head"><div><span className="eyebrow">Chủ đề</span><h3>Chủ đề đăng nhiều nhất</h3></div></div>
          <table>
            <tbody>
              {data.topics.map((t) => (
                <tr key={t.topic}>
                  <td>{t.topic}<span className="bar-in" style={{ width: `${(t.n / maxTopic) * 100}%`, background: 'var(--brand)' }} /></td>
                  <td className="num muted" style={{ textAlign: 'right' }}>{t.n} bài</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </div>
      <section className="panel">
        <div className="panel-head"><div><span className="eyebrow">Khung giờ</span><h3>Đối thủ đăng bài lúc nào</h3></div><span className="small muted">Giờ Việt Nam · đậm hơn là đăng nhiều hơn</span></div>
        <div style={{ overflowX: 'auto' }}>
          <div className="heat">
            <span />
            {Array.from({ length: 24 }, (_, h) => <span key={h} className="hl">{h % 3 === 0 ? h : ''}</span>)}
            {[1, 2, 3, 4, 5, 6, 0].map((dow) => <HeatRow key={dow} dow={dow} cells={data.heatmap} max={heatMax} />)}
          </div>
        </div>
      </section>
    </>
  );
}

function HeatRow({ dow, cells, max }: { dow: number; cells: OverviewData['heatmap']; max: number }) {
  const label = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'][dow];
  return (
    <>
      <span>{label}</span>
      {Array.from({ length: 24 }, (_, h) => {
        const n = cells.find((c) => c.dow === dow && c.hour === h)?.n ?? 0;
        return <div key={h} className="c" title={`${label} ${h}h: ${n} bài`} style={{ opacity: n ? 0.15 + (n / max) * 0.85 : 0.05 }} />;
      })}
    </>
  );
}
