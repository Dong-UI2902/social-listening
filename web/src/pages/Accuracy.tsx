import { Link } from 'react-router-dom';
import { useApi } from '../api';
import { Empty, PageHead, Pill } from '../components';

type Tally = { key: string; n: number; good: number; rate: number | null; label?: string; weight?: number };
type Report = {
  totals: { items: { n: number; good: number }; shops: { n: number; good: number } };
  by_source: Tally[]; by_level: Tally[]; by_ai_level: Tally[]; by_grade: Tally[];
  by_rule: Array<{ id: string; label: string; weight: number; n: number; good: number; rate: number | null }>;
  matrix: { tp: number; fp: number; fn: number; tn: number; precision: number | null; recall: number | null };
  reasons: { items: Tally[]; shops: Tally[] };
  filtered: Array<{ key: string; label: string; n: number }>;
  guess: { confirmed: number; top1: number; top3: number };
  recent: Array<{ ref_type: string; ref_id: number; verdict: string; reason_label: string | null; source: string | null; level: string | null; text: string | null; at: string }>;
};

const pct = (r: number | null) => (r == null ? '—' : `${r}%`);
const tone = (r: number | null) => (r == null ? 'muted' : r >= 60 ? 'good' : r >= 35 ? 'warn' : 'bad');
const day = (s: string) => s.slice(0, 10).split('-').reverse().join('/');

function TallyTable({ title, rows, first, extra }: { title: string; rows: Tally[]; first: string; extra?: (t: Tally) => React.ReactNode }) {
  return (
    <div className="panel col gap8">
      <b>{title}</b>
      {rows.length ? (
        <div className="table-wrap">
          <table>
            <thead><tr><th>{first}</th><th className="num">Đã chấm</th><th className="num">Đạt</th><th>Tỉ lệ đạt</th>{extra && <th />}</tr></thead>
            <tbody>
              {rows.map((t) => (
                <tr key={t.key}>
                  <td className="small">{t.label ?? t.key}</td><td className="num">{t.n}</td><td className="num">{t.good}</td>
                  <td><Pill tone={tone(t.rate)}>{pct(t.rate)}</Pill></td>{extra && <td className="small muted">{extra(t)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <span className="small muted">Chưa có dữ liệu.</span>}
    </div>
  );
}

/** Độ chính xác: tỉ lệ lead Sales chấm Đạt theo nguồn, luật, mức; tool đã lọc gì. Minh bạch thay cho cam kết hoàn tiền. */
export default function AccuracyPage() {
  const { data } = useApi<Report>('/ffm/accuracy');
  if (!data) return <div className="page"><PageHead title="Độ chính xác" /></div>;
  const all = data.totals.items.n + data.totals.shops.n;
  const m = data.matrix;
  return (
    <div className="page">
      <PageHead
        title="Độ chính xác"
        sub={<>Mỗi khi Sales bấm <b>Đạt / Không đạt</b> ở trang <Link to="/khach-dang-buc">Khách đang bực</Link> hoặc đổi trạng thái shop ở trang <Link to="/lead">Lead</Link>, tool ghi lại để đo: nguồn nào, luật nào, mức nào cho lead thật. Nguồn hay bị chấm Không đạt tự giảm độ tin, AI học từ ví dụ và ghi chú của Sales.</>}
      />
      {!all && (
        <div className="panel">
          <Empty title="Chưa có lead nào được chấm">Chấm khoảng 30–50 mục đầu tiên để số đo có ý nghĩa. Mục bị loại sai cũng nên chấm (tab “Đã loại”), để tool biết luật nào đang lọc nhầm.</Empty>
        </div>
      )}
      <div className="grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
        <div className="panel col gap4">
          <span className="small muted">Comment / bài trong group</span>
          <b style={{ fontSize: 24 }}>{pct(data.totals.items.n ? Math.round((data.totals.items.good / data.totals.items.n) * 100) : null)}</b>
          <span className="small muted">đạt trên {data.totals.items.n} mục đã chấm</span>
        </div>
        <div className="panel col gap4">
          <span className="small muted">Shop Etsy</span>
          <b style={{ fontSize: 24 }}>{pct(data.totals.shops.n ? Math.round((data.totals.shops.good / data.totals.shops.n) * 100) : null)}</b>
          <span className="small muted">đạt trên {data.totals.shops.n} shop đã chấm</span>
        </div>
        <div className="panel col gap4" title="Gợi ý gọi = mức P1–P3. Độ chính xác: trong các mục tool gợi ý, bao nhiêu % Sales chấm Đạt. Độ phủ: trong các mục Sales chấm Đạt, tool đã gợi ý bao nhiêu %.">
          <span className="small muted">Bộ chấm comment/bài (trên mục đã chấm)</span>
          <b style={{ fontSize: 24 }}>{pct(m.precision)} <span className="small muted">chính xác</span></b>
          <span className="small muted">phủ {pct(m.recall)} · gợi ý đúng {m.tp}, gợi ý sai {m.fp}, bỏ sót {m.fn}, loại đúng {m.tn}</span>
        </div>
        <div className="panel col gap4">
          <span className="small muted">Đoán xưởng đang dùng</span>
          <b style={{ fontSize: 24 }}>{data.guess.confirmed ? pct(Math.round((data.guess.top1 / data.guess.confirmed) * 100)) : '—'}</b>
          <span className="small muted">{data.guess.confirmed ? `đúng ngay lựa chọn đầu trên ${data.guess.confirmed} shop đã xác nhận; trong top 3: ${pct(Math.round((data.guess.top3 / data.guess.confirmed) * 100))}` : 'chưa có shop nào sales xác nhận xưởng'}</span>
        </div>
      </div>

      <div className="grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(380px, 1fr))', gap: 12 }}>
        <TallyTable title="Theo nguồn" first="Nguồn" rows={data.by_source} extra={(t) => (t.weight != null && t.weight !== 1 ? `độ tin ×${t.weight}` : null)} />
        <TallyTable title="Theo mức (comment / bài)" first="Mức" rows={data.by_level} />
        <TallyTable title="Theo hạng (shop)" first="Hạng" rows={data.by_grade} />
        {data.by_ai_level.length > 0 && <TallyTable title="Theo mức AI chấm" first="Mức AI" rows={data.by_ai_level} />}
      </div>

      <div className="panel col gap8">
        <b>Theo luật (chấm lại bằng luật hiện tại)</b>
        {data.by_rule.length ? (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Luật</th><th className="num">Điểm</th><th className="num">Khớp ở mục đã chấm</th><th className="num">Đạt</th><th>Tỉ lệ đạt</th></tr></thead>
              <tbody>
                {data.by_rule.map((r) => (
                  <tr key={r.id}>
                    <td className="small">{r.label}</td><td className="num">{r.weight > 0 ? `+${r.weight}` : r.weight}</td><td className="num">{r.n}</td><td className="num">{r.good}</td>
                    <td><Pill tone={r.weight < 0 ? (r.rate != null && r.rate >= 50 ? 'bad' : 'good') : tone(r.rate)}>{pct(r.rate)}</Pill></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <span className="small muted">Chưa có dữ liệu.</span>}
        <span className="small muted">Luật cộng điểm nên có tỉ lệ đạt cao; luật loại (điểm âm) mà tỉ lệ đạt cao nghĩa là đang lọc nhầm lead thật, cần sửa.</span>
      </div>

      <div className="grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 12 }}>
        <TallyTable title="Lý do Không đạt (comment / bài)" first="Lý do" rows={data.reasons.items} />
        <TallyTable title="Lý do Không đạt (shop)" first="Lý do" rows={data.reasons.shops} />
        <div className="panel col gap8">
          <b>Tool đã lọc (30 ngày)</b>
          {data.filtered.length ? data.filtered.map((f) => <div key={f.key} className="row gap8 small" style={{ justifyContent: 'space-between' }}><span>{f.label}</span><b className="num">{f.n}</b></div>)
            : <span className="small muted">Chưa có mục nào bị loại.</span>}
        </div>
      </div>

      {data.recent.length > 0 && (
        <div className="panel col gap8">
          <b>Chấm gần đây</b>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Ngày</th><th>Loại</th><th>Nội dung</th><th>Nguồn</th><th>Kết quả</th></tr></thead>
              <tbody>
                {data.recent.map((r) => (
                  <tr key={`${r.ref_type}:${r.ref_id}`}>
                    <td className="small muted">{day(r.at)}</td>
                    <td className="small">{r.ref_type === 'shop' ? 'Shop' : r.ref_type === 'post' ? 'Bài' : 'Comment'}{r.level && <span className="muted"> · {r.level}</span>}</td>
                    <td className="small" style={{ maxWidth: 420 }}>{(r.text ?? '').slice(0, 160)}</td>
                    <td className="small">{r.source ?? '—'}</td>
                    <td><Pill tone={r.verdict === 'good' ? 'good' : 'bad'}>{r.verdict === 'good' ? 'Đạt' : `Không đạt${r.reason_label ? `: ${r.reason_label}` : ''}`}</Pill></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
