import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ExternalLink, Plus, ThumbsDown, ThumbsUp } from 'lucide-react';
import { api, qs, useApi } from '../api';
import { Empty, PageHead, Pill } from '../components';
import { useAuth } from '../auth';
import { STATUS } from './Leads';

type Level = 'P1' | 'P2' | 'P3' | 'P4' | 'X';
type Hit = { id: string; cat: string; w: number; reason: string };
type Row = {
  ref_type: 'comment' | 'post'; id: number; text: string; likes: number | null; kind: string | null; author: string | null; author_url: string | null; seen_at: string | null;
  post_url: string | null; platform: string; competitor_id: number; competitor: string; is_group: boolean; pains: string[];
  rule_level: Level; rule_score: number; hits: Hit[]; veto: string | null;
  ai: { level: Level | null; stage: string | null; fit: string | null; score: number | null; quote: string | null; quote_ok: boolean; reason: string | null } | null;
  level: Level; score: number; fresh: number; weight: number; score_now: number; dupes: number; places: string[];
  lead_id: number | null; lead_status: string | null; feedback: { verdict: string; reason: string | null; note: string | null } | null;
};
type Data = {
  enabled: boolean; days: number; total: number; with_contact: number; by_level: Record<Level, number>;
  levels: Record<Level, string>; stages: Record<string, string>; fits: Record<string, string>; reasons: Record<string, string>;
  pains: Array<{ key: string; label: string; n: number }>;
  competitors: Array<{ id: number; name: string; n: number; recent: number; is_group: boolean; weight: number }>;
  filtered: Array<{ key: string; label: string; n: number }>;
  comments: Row[];
};

const day = (s: string | null) => (s ? s.slice(0, 10).split('-').reverse().join('/') : '—');
const LEVEL_TONE: Record<Level, string> = { P1: 'bad', P2: 'warn', P3: 'brand', P4: 'muted', X: 'muted' };
const TABS: Array<{ key: string; label: string }> = [
  { key: '', label: 'Cần xem (P1–P3)' }, { key: 'P1', label: 'P1 Đang tìm xưởng' }, { key: 'P2', label: 'P2 Đang tính đổi' },
  { key: 'P3', label: 'P3 Đang gặp lỗi' }, { key: 'P4', label: 'P4 Nhắc chung' }, { key: 'X', label: 'Đã loại' },
];

/** Comment dưới bài đối thủ và bài trong group: ai đang cần xưởng, mức nào, vì sao. Sales tự liên hệ tay, tool không nhắn tin. */
export default function PainsPage() {
  const { canEdit, workspace } = useAuth();
  const [days, setDays] = useState(30);
  const [level, setLevel] = useState('');
  const [pain, setPain] = useState('');
  const [competitor, setCompetitor] = useState('');
  const [contact, setContact] = useState(false);
  const [unrated, setUnrated] = useState(false);
  const [sort, setSort] = useState('score');
  const { data, loading, reload } = useApi<Data>('/pains' + qs({ days, level, pain, competitor, contact: contact ? '1' : '', unrated: unrated ? '1' : '', sort }));
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<string | null>(null);
  const label = Object.fromEntries((data?.pains ?? []).map((p) => [p.key, p.label]));
  const maxComp = Math.max(1, ...(data?.competitors ?? []).map((c) => c.n));
  const key = (r: Row) => `${r.ref_type}:${r.id}`;

  async function call(k: string, fn: () => Promise<unknown>) {
    setBusy(k); setErr(null);
    try { await fn(); reload(); } catch (e) { setErr((e as Error).message); }
    setBusy(null);
  }
  const toLead = (r: Row) => call(key(r), () => api(`/pains/${r.ref_type}/${r.id}/lead`, { body: {} }));
  const rate = (r: Row, verdict: string | null, reason?: string) => call(key(r), async () => { await api(`/pains/${r.ref_type}/${r.id}/feedback`, { body: { verdict, reason } }); setRejecting(null); });
  async function runAi() {
    setBusy('ai'); setErr(null); setMsg(null);
    try { const r = await api<{ message: string }>('/pains/ai', { body: {} }); setMsg(r.message); reload(); } catch (e) { setErr((e as Error).message); }
    setBusy(null);
  }

  return (
    <div className="page">
      <PageHead
        title="Khách đang bực"
        sub={<>Comment dưới bài của xưởng đối thủ và bài trong group seller, chấm theo mức: <b>P1</b> đang tìm xưởng, <b>P2</b> đang tính đổi xưởng, <b>P3</b> đang gặp lỗi với xưởng hiện tại. Bài quảng cáo của xưởng, tin tuyển dụng, bài đăng chéo đã được lọc. Sales liên hệ tay qua hồ sơ công khai; tool không tự nhắn tin.</>}
        right={
          <div className="row gap8">
            {canEdit && <button type="button" className="btn sm" disabled={busy === 'ai'} onClick={runAi} title="AI đọc lại các mục luật chưa chắc (tự chạy mỗi giờ)">{busy === 'ai' ? 'AI đang đọc…' : 'AI đọc lại'}</button>}
            <select className="select" style={{ width: 'auto' }} value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sắp xếp">
              <option value="score">Điểm cao trước</option>
              <option value="newest">Mới nhất</option>
            </select>
            <select className="select" style={{ width: 'auto' }} value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Khoảng thời gian">
              <option value={7}>7 ngày</option>
              <option value={30}>30 ngày</option>
              <option value={90}>90 ngày</option>
            </select>
          </div>
        }
      />
      {data && !data.enabled && <div className="notice small">Workspace này chưa bật ghi tên người comment. Vận hành bật ở trang Khách hàng, cột “Tìm khách FFM”; Agent sẽ ghi tên và link hồ sơ từ lượt quét sau.</div>}
      {err && <div className="notice bad small">{err}</div>}
      {msg && <div className="notice small">{msg}</div>}

      {data && (
        <div className="row gap8 wrap">
          {TABS.map((t) => {
            const n = t.key ? data.by_level[t.key as Level] ?? 0 : (data.by_level.P1 ?? 0) + (data.by_level.P2 ?? 0) + (data.by_level.P3 ?? 0);
            return <button key={t.key} type="button" className={'pill t-' + (level === t.key ? 'brand' : t.key ? LEVEL_TONE[t.key as Level] : 'muted')} aria-pressed={level === t.key} onClick={() => setLevel(t.key)}>{t.label}: {n}</button>;
          })}
        </div>
      )}

      {data && (data.total > 0 || data.filtered.length > 0) && (
        <div className="grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 12 }}>
          <div className="panel col gap8">
            <b>Bực chuyện gì</b>
            <div className="row gap8 wrap">
              {data.pains.filter((p) => p.n).sort((a, b) => b.n - a.n).map((p) => (
                <button key={p.key} type="button" className={'pill t-' + (pain === p.key ? 'brand' : 'bad')} onClick={() => setPain(pain === p.key ? '' : p.key)}>{p.label}: {p.n}</button>
              ))}
            </div>
            <span className="small muted">{data.total} mục còn lại sau lọc · {data.with_contact} có link hồ sơ để liên hệ</span>
          </div>
          <div className="panel col gap8">
            <b>Ở đâu</b>
            {data.competitors.slice(0, 8).map((c) => (
              <button key={c.id} type="button" className="row gap8" style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer', textAlign: 'left', opacity: competitor && competitor !== String(c.id) ? 0.45 : 1 }}
                onClick={() => setCompetitor(competitor === String(c.id) ? '' : String(c.id))} aria-pressed={competitor === String(c.id)}>
                <span className="small" style={{ width: 130, flex: 'none' }} title={`${c.name}${c.is_group ? ' (group)' : ''} · độ tin nguồn ×${c.weight}`}>{c.name}{c.is_group && <span className="muted"> · group</span>}</span>
                <span style={{ flex: 1, height: 8, borderRadius: 4, background: 'var(--line, #e7e5e0)' }}>
                  <span style={{ display: 'block', height: 8, borderRadius: 4, width: `${(c.n / maxComp) * 100}%`, background: 'var(--bad, #c2410c)' }} />
                </span>
                <span className="small num" style={{ width: 90, textAlign: 'right' }}>{c.n}{c.weight !== 1 && <span className="muted"> ×{c.weight}</span>}</span>
              </button>
            ))}
          </div>
          <div className="panel col gap8">
            <b>Tool đã lọc ({data.days} ngày)</b>
            {data.filtered.length ? data.filtered.map((f) => <div key={f.key} className="row gap8 small" style={{ justifyContent: 'space-between' }}><span>{f.label}</span><b className="num">{f.n}</b></div>)
              : <span className="small muted">Chưa có mục nào bị loại.</span>}
            <span className="small muted">Bài quảng cáo, tuyển dụng, “đã tìm được xưởng”, bài đăng chéo nhiều group không tính vào danh sách. Xem ở tab “Đã loại”.</span>
          </div>
        </div>
      )}

      <div className="row gap12 wrap small">
        <label className="row gap8"><input type="checkbox" checked={contact} onChange={(e) => setContact(e.target.checked)} />Chỉ người có link hồ sơ</label>
        <label className="row gap8"><input type="checkbox" checked={unrated} onChange={(e) => setUnrated(e.target.checked)} />Chỉ mục chưa chấm Đạt/Không đạt</label>
      </div>

      {data?.comments.length ? (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Mức</th><th>Người viết</th><th>Họ viết · vì sao</th><th>Ở đâu</th><th>Ngày</th><th></th></tr></thead>
            <tbody>
              {data.comments.map((r) => (
                <tr key={key(r)}>
                  <td style={{ whiteSpace: 'nowrap' }} title={`Điểm ${r.score} × độ mới ${r.fresh} × độ tin nguồn ${r.weight}`}>
                    <Pill tone={LEVEL_TONE[r.level]}>{r.level}</Pill> <b className="num">{r.score_now}</b>
                    <div className="small muted">{data.levels[r.level]}</div>
                  </td>
                  <td className="small" style={{ minWidth: 130 }}>
                    {r.author_url ? <a href={r.author_url} target="_blank" rel="noreferrer"><b>{r.author ?? 'Hồ sơ'}</b> <ExternalLink size={11} /></a> : <b>{r.author ?? <span className="muted">Chưa có tên</span>}</b>}
                    <div className="muted">{r.ref_type === 'post' ? 'Bài đăng' : 'Comment'}</div>
                  </td>
                  <td className="small" style={{ maxWidth: 460 }}>
                    <div>{r.text.length > 400 ? r.text.slice(0, 400) + '…' : r.text}</div>
                    <div className="muted" style={{ marginTop: 4 }}>
                      {r.hits.filter((h) => h.w !== 0 || h.id === 'exclude').map((h) => (
                        <span key={h.id} style={{ marginRight: 8, color: h.w < 0 || h.id === 'exclude' ? 'var(--bad, #c2410c)' : undefined }}>{h.w > 0 ? `+${h.w}` : h.w < 0 ? h.w : '×'} {h.reason}</span>
                      ))}
                    </div>
                    {r.ai && (
                      <div className="muted" style={{ marginTop: 2 }}>
                        AI: {r.ai.level ?? '—'}{r.ai.stage && ` · ${data.stages[r.ai.stage] ?? r.ai.stage}`}{r.ai.fit && ` · ${data.fits[r.ai.fit] ?? r.ai.fit}`}
                        {r.ai.quote && <> · “<i>{r.ai.quote}</i>”{!r.ai.quote_ok && <b style={{ color: 'var(--bad, #c2410c)' }}> (AI trích sai, −20)</b>}</>}
                        {r.ai.reason && <div>{r.ai.reason}</div>}
                      </div>
                    )}
                    {r.pains.length > 0 && <div style={{ marginTop: 4 }}>{r.pains.map((k) => <Pill key={k} tone="bad">{label[k] ?? k}</Pill>)}</div>}
                  </td>
                  <td className="small">
                    {r.competitor}{r.post_url && <> <a href={r.post_url} target="_blank" rel="noreferrer" aria-label="Mở bài"><ExternalLink size={11} /></a></>}
                    {r.dupes > 0 && <div className="muted" title={r.places.join(', ')}>đăng ở {r.places.length > 1 ? `${r.places.length} nơi` : `${r.dupes + 1} lần`}</div>}
                  </td>
                  <td className="small muted">{day(r.seen_at)}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    <div className="col gap4">
                      {r.lead_id ? <Link to="/lead" className="small"><Pill tone="good">Lead: {STATUS[r.lead_status ?? 'new'] ?? r.lead_status}</Pill></Link>
                        : canEdit && workspace?.leads_enabled && r.level !== 'X' ? <button type="button" className="btn sm" disabled={busy === key(r)} onClick={() => toLead(r)}><Plus size={12} />Thêm vào Lead</button> : null}
                      {canEdit && (r.feedback ? (
                        <span className="small">
                          <Pill tone={r.feedback.verdict === 'good' ? 'good' : 'bad'}>{r.feedback.verdict === 'good' ? 'Đạt' : `Không đạt${r.feedback.reason ? `: ${data.reasons[r.feedback.reason] ?? r.feedback.reason}` : ''}`}</Pill>
                          {' '}<button type="button" className="btn sm" disabled={busy === key(r)} onClick={() => rate(r, null)}>Bỏ</button>
                        </span>
                      ) : rejecting === key(r) ? (
                        <div className="col gap4 small" style={{ whiteSpace: 'normal', maxWidth: 220 }}>
                          <span className="muted">Vì sao không đạt?</span>
                          <div className="row gap4 wrap">
                            {Object.entries(data.reasons).map(([k, v]) => <button key={k} type="button" className="pill t-muted" disabled={busy === key(r)} onClick={() => rate(r, 'bad', k)}>{v}</button>)}
                          </div>
                          <button type="button" className="btn sm" onClick={() => setRejecting(null)}>Huỷ</button>
                        </div>
                      ) : (
                        <div className="row gap4">
                          <button type="button" className="btn sm" disabled={busy === key(r)} onClick={() => rate(r, 'good')} title="Đúng là seller cần xưởng"><ThumbsUp size={12} />Đạt</button>
                          <button type="button" className="btn sm" disabled={busy === key(r)} onClick={() => setRejecting(key(r))} title="Không phải lead"><ThumbsDown size={12} />Không đạt</button>
                        </div>
                      ))}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="panel">
          <Empty title={loading ? 'Đang tải…' : level ? 'Không có mục nào ở mức này' : 'Chưa có seller nào đang cần xưởng'}>
            Thêm fanpage của các xưởng đối thủ và group của seller (link facebook.com/groups/…) ở trang <Link to="/xuong-doi-thu"><b>Xưởng đối thủ</b></Link>. Agent đọc bài và comment; seller hỏi xưởng, than ship chậm, lỗi in, không hoàn tiền… sẽ hiện ở đây kèm tên và link hồ sơ người viết.
          </Empty>
        </div>
      )}
      <p className="small muted">
        Điểm hiện tại = điểm × độ mới (bài cũ giảm dần) × độ tin của nguồn (học từ Đạt/Không đạt của Sales, không đạt trừ nặng hơn). Luật chấm miễn phí; mục luật chưa chắc được AI đọc lại, AI phải trích nguyên văn câu làm bằng chứng.
        Thông tin người viết là công khai; chỉ dùng để liên hệ 1–1, không gửi hàng loạt, tôn trọng người không muốn nhận tin. Tỉ lệ đạt theo từng nguồn xem ở <Link to="/do-chinh-xac">Độ chính xác</Link>.
      </p>
    </div>
  );
}
