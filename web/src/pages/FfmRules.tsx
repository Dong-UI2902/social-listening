import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { api, useApi } from '../api';
import { Pill } from '../components';
import { fmtNum } from '../lib';

/** Luật riêng + Chỉnh theo số đơn thật (Hồ sơ xưởng). Khớp server/services/leadRules.ts, calibration.ts. */

export type Rule = { id: string; label: string; field: string; op: string; value: string; points: number; kind: 'score' | 'veto' | 'flag'; on: boolean };
export type RuleField = { key: string; label: string; type: 'num' | 'text' | 'enum'; options?: Array<{ key: string; label: string }>; unit?: string };
export type RuleMeta = { rule_fields: RuleField[]; rule_ops: Record<string, Array<{ key: string; label: string }>>; rule_kinds: Record<string, string> };

const newRule = (f: RuleField): Rule => ({ id: `r${Date.now().toString(36)}`, label: '', field: f.key, op: f.type === 'num' ? '>=' : f.type === 'text' ? 'contains' : '=', value: f.options?.[0]?.key ?? '', points: 10, kind: 'score', on: true });

/** Bảng luật: sửa ngay trên hồ sơ (bấm "Lưu hồ sơ" để lưu), "Chạy thử" để xem trước. */
export function RulesPanel({ rules, meta, canEdit, onChange }: { rules: Rule[]; meta: RuleMeta; canEdit: boolean; onChange: (r: Rule[]) => void }) {
  const [test, setTest] = useState<{ matched: Record<string, number>; changed: Array<{ id: number; name: string; from: string; to: string; fit_from: number | null; fit_to: number | null; hits: string[] }>; total: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const fieldOf = (k: string) => meta.rule_fields.find((f) => f.key === k) ?? meta.rule_fields[0];
  const set = (i: number, patch: Partial<Rule>) => { onChange(rules.map((r, j) => (j === i ? { ...r, ...patch } : r))); setTest(null); };
  return (
    <div className="panel col gap12">
      <div className="col gap4">
        <b>Luật riêng của xưởng</b>
        <span className="small muted">Thêm kinh nghiệm riêng: “trường + điều kiện + giá trị” thì cộng/trừ điểm Fit, loại hẳn hoặc gắn nhãn. Shop thiếu dữ liệu của trường đó thì luật <b>không khớp</b> (chưa biết không phải là sai). Bấm Chạy thử để xem bao nhiêu shop đổi hạng, rồi Lưu hồ sơ.</span>
      </div>
      {rules.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Bật</th><th>Tên luật</th><th>Trường</th><th>Điều kiện</th><th>Giá trị</th><th>Kết quả</th><th>Điểm</th><th /></tr></thead>
            <tbody>
              {rules.map((r, i) => {
                const f = fieldOf(r.field);
                return (
                  <tr key={r.id}>
                    <td><input type="checkbox" checked={r.on} disabled={!canEdit} onChange={(e) => set(i, { on: e.target.checked })} aria-label="Bật luật" /></td>
                    <td><input className="input" style={{ minWidth: 140 }} value={r.label} disabled={!canEdit} onChange={(e) => set(i, { label: e.target.value })} placeholder="tự đặt tên" aria-label="Tên luật" /></td>
                    <td>
                      <select className="select" style={{ minWidth: 190 }} value={r.field} disabled={!canEdit} aria-label="Trường" onChange={(e) => { const nf = fieldOf(e.target.value); set(i, { field: nf.key, op: meta.rule_ops[nf.type][0].key, value: nf.options?.[0]?.key ?? '' }); }}>
                        {meta.rule_fields.map((x) => <option key={x.key} value={x.key}>{x.label}{x.unit ? ` (${x.unit})` : ''}</option>)}
                      </select>
                    </td>
                    <td>
                      <select className="select" value={r.op} disabled={!canEdit} onChange={(e) => set(i, { op: e.target.value })} aria-label="Điều kiện">
                        {meta.rule_ops[f.type].map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
                      </select>
                    </td>
                    <td>
                      {f.type === 'enum' && r.op !== 'in' ? (
                        <select className="select" value={r.value} disabled={!canEdit} onChange={(e) => set(i, { value: e.target.value })} aria-label="Giá trị">
                          {f.options!.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
                        </select>
                      ) : <input className="input" style={{ width: f.type === 'num' ? 90 : 160 }} type={f.type === 'num' ? 'number' : 'text'} value={r.value} disabled={!canEdit} onChange={(e) => set(i, { value: e.target.value })} placeholder={r.op === 'in' || r.op === 'contains' ? 'cách nhau dấu phẩy' : ''} aria-label="Giá trị" />}
                    </td>
                    <td>
                      <select className="select" value={r.kind} disabled={!canEdit} onChange={(e) => set(i, { kind: e.target.value as Rule['kind'] })} aria-label="Kết quả">
                        {Object.entries(meta.rule_kinds).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                      </select>
                    </td>
                    <td>{r.kind === 'score' ? <input className="input" style={{ width: 70 }} type="number" min={-50} max={50} value={r.points} disabled={!canEdit} onChange={(e) => set(i, { points: Number(e.target.value) })} aria-label="Điểm" /> : <span className="muted">—</span>}</td>
                    <td>
                      {test && <span className="small muted" style={{ marginRight: 6 }}>{test.matched[r.id] ?? 0} shop</span>}
                      {canEdit && <button type="button" className="icon-btn sm" aria-label="Xoá luật" onClick={() => { onChange(rules.filter((_, j) => j !== i)); setTest(null); }}><Trash2 size={14} /></button>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {canEdit && (
        <div className="row gap8 wrap">
          <button type="button" className="btn sm" onClick={() => onChange([...rules, newRule(meta.rule_fields[0])])}><Plus size={14} />Thêm luật</button>
          {rules.length > 0 && <button type="button" className="btn sm" disabled={busy} onClick={async () => {
            setBusy(true); setErr(null);
            try { setTest(await api('/ffm/rules/test', { body: { rules } })); } catch (e) { setErr((e as Error).message); }
            setBusy(false);
          }}>{busy ? 'Đang chạy thử…' : 'Chạy thử'}</button>}
          <span className="small muted">Ví dụ: “Đơn/ngày cả seller ≥ 300 → +10”, “Sức sống là Gần như dừng → Loại hẳn”, “Nước của shop là một trong CN, HK → Gắn nhãn”.</span>
        </div>
      )}
      {err && <div className="notice bad small">{err}</div>}
      {test && (
        <div className="notice small col gap4">
          <b>Chạy thử trên {test.total} shop (chưa lưu): {test.changed.length} shop đổi hạng hoặc điểm Fit</b>
          {test.changed.slice(0, 15).map((c) => <div key={c.id}>{c.name}: {c.from} → <b>{c.to}</b>{c.fit_from !== c.fit_to ? ` · Fit ${c.fit_from ?? '?'} → ${c.fit_to ?? '?'}` : ''} <span className="muted">({c.hits.join(', ')})</span></div>)}
          {test.changed.length > 15 && <span className="muted">… và {test.changed.length - 15} shop khác</span>}
          <span className="muted">Đúng ý thì bấm “Lưu hồ sơ”.</span>
        </div>
      )}
    </div>
  );
}

type Calib = {
  rows: Array<{ name: string; kind: 'shop' | 'seller' | 'missing'; id: number | null; actual: number; main: number | null; main_method: string | null; by: Record<string, number> }>;
  methods: Array<{ key: string; label: string; n: number; median_ratio: number | null; typical_error: number | null; current_factor: number | null; suggested_factor: number | null }>;
  weights: { ready: boolean; good: number; bad: number; parts: Array<{ key: string; good: number | null; bad: number | null; separation: number | null; current: number }>; suggested: Record<string, number> | null };
  min_pairs: number;
};
const PART_LABEL: Record<string, string> = { scale: 'Quy mô', growth: 'Đà tăng', fit: 'Hợp với xưởng', pain: 'Dấu hiệu lỗi FFM', contact: 'Liên hệ được' };

/** Nhập số đơn thật của khách → so với ước tính → hệ số + trọng số gợi ý. */
export function CalibrationPanel({ text, onText, canEdit, onApplied }: { text: string; onText: (t: string) => void; canEdit: boolean; onApplied: () => void }) {
  const c = useApi<Calib>('/ffm/calibration');
  const [msg, setMsg] = useState<string | null>(null);
  const apply = async (body: Record<string, unknown>, what: string) => {
    setMsg(null);
    try { await api('/ffm/calibration/apply', { body }); setMsg(`Đã áp dụng ${what}. Điểm ở trang Lead đã tính lại.`); c.reload(); onApplied(); } catch (e) { setMsg((e as Error).message); }
  };
  const d = c.data;
  const factors = d ? Object.fromEntries(d.methods.filter((m) => m.suggested_factor != null && m.suggested_factor !== m.current_factor).map((m) => [m.key, m.suggested_factor])) : {};
  return (
    <div className="panel col gap12">
      <div className="col gap4">
        <b>Chỉnh theo số đơn thật</b>
        <span className="small muted">Mỗi dòng: tên shop Etsy (hoặc tên seller đã gộp), dấu phẩy, số đơn/ngày thật xưởng biết (thường là khách đang làm). Lưu hồ sơ xong, bảng dưới so số thật với từng cách ước của tool để gợi ý hệ số chỉnh. Cần ít nhất {d?.min_pairs ?? 3} khách có trong Lead cho mỗi cách ước.</span>
      </div>
      <textarea className="textarea" style={{ minHeight: 90 }} value={text} disabled={!canEdit} onChange={(e) => onText(e.target.value)} placeholder={'TenShop, 350\nSeller ABC, 1200'} aria-label="Số đơn thật của khách" />
      {d && d.rows.length > 0 && (
        <>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Khách</th><th>Thật</th><th>Tool đang dùng</th><th>Đo thật</th><th>Tháng trước</th><th>Theo review</th><th>TB cả đời</th></tr></thead>
              <tbody>
                {d.rows.map((r) => (
                  <tr key={r.name}>
                    <td>{r.name} {r.kind === 'missing' ? <Pill tone="muted">chưa có trong Lead</Pill> : r.kind === 'seller' ? <Pill tone="info">seller</Pill> : null}</td>
                    <td className="num"><b>{fmtNum(r.actual)}</b></td>
                    <td className="num">{r.main == null ? '—' : fmtNum(r.main)}</td>
                    {(['observed', 'last_month', 'reviews', 'lifetime'] as const).map((k) => <td key={k} className="num">{r.by[k] == null ? '—' : fmtNum(r.by[k])}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Cách ước</th><th>Số khách so được</th><th>Thật ÷ ước (trung vị)</th><th>Lệch thường gặp</th><th>Hệ số đang dùng</th><th>Hệ số gợi ý</th></tr></thead>
              <tbody>
                {d.methods.map((m) => (
                  <tr key={m.key}>
                    <td>{m.label}</td><td className="num">{m.n}</td>
                    <td className="num">{m.median_ratio ?? '—'}</td>
                    <td className="num">{m.typical_error == null ? '—' : `~${m.typical_error} lần`}</td>
                    <td className="num">{m.current_factor ?? 'không chỉnh'}</td>
                    <td className="num">{m.suggested_factor ?? <span className="muted">{m.key === 'observed' ? 'không chỉnh' : 'chưa đủ'}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {canEdit && Object.keys(factors).length > 0 && <button type="button" className="btn sm" style={{ alignSelf: 'flex-start' }} onClick={() => apply({ factors }, 'hệ số mới')}>Áp dụng hệ số gợi ý</button>}
        </>
      )}
      <div className="col gap8">
        <b style={{ fontSize: 14 }}>Trọng số gợi ý từ phản hồi Đạt / Không đạt</b>
        {!d ? null : !d.weights.ready ? (
          <span className="small muted">Cần ít nhất 3 shop Đạt và 3 shop Không đạt (đổi trạng thái ở trang Lead). Hiện có {d.weights.good} Đạt, {d.weights.bad} Không đạt.</span>
        ) : (
          <>
            <div className="table-wrap">
              <table>
                <thead><tr><th>Nhóm</th><th>Shop Đạt (TB)</th><th>Shop Không đạt (TB)</th><th>Độ tách</th><th>Đang dùng</th><th>Gợi ý</th></tr></thead>
                <tbody>
                  {d.weights.parts.map((x) => (
                    <tr key={x.key}><td>{PART_LABEL[x.key] ?? x.key}</td>
                      <td className="num">{x.good == null ? '—' : `${Math.round(x.good * 100)}%`}</td><td className="num">{x.bad == null ? '—' : `${Math.round(x.bad * 100)}%`}</td>
                      <td className="num">{x.separation == null ? '—' : x.separation}</td><td className="num">{x.current}</td><td className="num"><b>{d.weights.suggested?.[x.key]}</b></td></tr>
                  ))}
                </tbody>
              </table>
            </div>
            <span className="small muted">Nhóm nào shop Đạt điểm cao hơn rõ rệt thì tăng trọng số, nhóm không phân biệt được thì giảm. Dựa trên {d.weights.good} Đạt và {d.weights.bad} Không đạt: ít mẫu thì chỉ nên tham khảo.</span>
            {canEdit && d.weights.suggested && <button type="button" className="btn sm" style={{ alignSelf: 'flex-start' }} onClick={() => apply({ weights: d.weights.suggested }, 'trọng số mới')}>Áp dụng trọng số gợi ý</button>}
          </>
        )}
      </div>
      {msg && <div className="notice small">{msg}</div>}
    </div>
  );
}

export const parseRealVolumes = (t: string) => t.split('\n').map((l) => l.trim()).filter(Boolean).flatMap((l) => {
  const m = l.match(/^(.+?)[,;\t]\s*([\d.,]+)\s*$/);
  if (!m) return [];
  // "1,200" là nghìn; "12,5" là số thập phân.
  const n = /^\d{1,3}(,\d{3})+$/.test(m[2]) ? Number(m[2].replace(/,/g, '')) : Number(m[2].replace(/,/g, '.'));
  return Number.isFinite(n) ? [{ name: m[1].trim(), per_day: n }] : [];
});
export const realVolumesText = (rv: Array<{ name: string; per_day: number }>) => rv.map((x) => `${x.name}, ${x.per_day}`).join('\n');
