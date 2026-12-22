import { useState } from 'react';
import { Link2, Unlink } from 'lucide-react';
import { api, useApi } from '../api';
import { Pill } from '../components';
import { fmtNum } from '../lib';

/** Quy mô đa nguồn, sức sống, gộp seller (khớp server/services/volume.ts, sellers.ts). */

export type VolMethod = 'observed' | 'last_month' | 'reviews' | 'lifetime';
export type Confidence = 'high' | 'medium' | 'low';
export type Volume = {
  per_day: number | null; method: VolMethod | null; confidence: Confidence | null; range: [number, number] | null;
  methods: Array<{ key: VolMethod; label: string; per_day: number; range: [number, number] | null; confidence: Confidence; detail: string }>;
  agree: boolean | null; note: string | null; momentum: number | null; lifetime_per_day: number | null; observed_days: number | null;
};
export type Vitality = { level: 'active' | 'slowing' | 'inactive' | 'unknown'; reasons: string[]; last_review_days: number | null };
export type SellerInfo = { id: number; name: string; shops: number; per_day: number | null; known: number };
export type RuleHit = { id: string; label: string; kind: 'score' | 'veto' | 'flag'; points: number };

const SHORT: Record<VolMethod, string> = { observed: 'đo thật', last_month: 'tháng trước', reviews: 'theo review', lifetime: 'TB cả đời' };
const CONF: Record<Confidence, [string, string]> = { high: ['cao', 'var(--good, #15803d)'], medium: ['vừa', 'var(--warn, #b45309)'], low: ['thấp', 'var(--bad, #b91c1c)'] };
export const VITALITY: Record<Vitality['level'], [string, string]> = { active: ['Đang chạy', 'good'], slowing: ['Chậm lại', 'warn'], inactive: ['Gần như dừng', 'bad'], unknown: ['Chưa rõ', 'muted'] };

function ConfDot({ c }: { c: Confidence | null }) {
  if (!c) return null;
  return <span aria-label={`Độ tin ${CONF[c][0]}`} title={`Độ tin ${CONF[c][0]}`} style={{ display: 'inline-block', width: 7, height: 7, borderRadius: 4, background: CONF[c][1], marginLeft: 4, verticalAlign: 'middle' }} />;
}

/** Ô Đơn/ngày: số chính + cách đo + chấm độ tin; rê chuột xem mọi cách đo. */
export function PerDayCell({ v, vit }: { v: Volume | undefined; vit?: Vitality }) {
  if (!v || v.per_day == null) return <span className="muted small">chưa biết</span>;
  const tip = [...v.methods.map((m) => `${m.label}: ${fmtNum(m.per_day)}${m.range ? ` (${fmtNum(m.range[0])}–${fmtNum(m.range[1])})` : ''} · ${m.detail}`), v.note ?? ''].filter(Boolean).join('\n');
  return (
    <span title={tip} style={{ whiteSpace: 'nowrap' }}>
      <b>{fmtNum(v.per_day)}</b>
      <ConfDot c={v.confidence} />
      <div className="small muted">{SHORT[v.method!]}{v.agree === false ? ' · lệch' : ''}</div>
      {vit && vit.level !== 'unknown' && <Pill tone={VITALITY[vit.level][1]}>{VITALITY[vit.level][0]}</Pill>}
    </span>
  );
}

/** Bảng các cách đo trong ngăn chi tiết. */
export function VolumeBlock({ v, vit }: { v: Volume; vit: Vitality }) {
  return (
    <div className="col gap8">
      <div className="row gap8 wrap" style={{ alignItems: 'baseline' }}>
        <b>Quy mô: các cách đo</b>
        {v.per_day != null && <span className="small">Số dùng để chấm: <b>{fmtNum(v.per_day)} đơn/ngày</b> ({SHORT[v.method!]}, độ tin {CONF[v.confidence ?? 'low'][0]})</span>}
      </div>
      {v.methods.length ? (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Cách đo</th><th>Đơn/ngày</th><th>Khoảng</th><th>Độ tin</th><th>Tính từ</th></tr></thead>
            <tbody>
              {v.methods.map((m) => (
                <tr key={m.key} style={m.key === v.method ? { fontWeight: 600 } : undefined}>
                  <td>{m.label}</td><td className="num">{fmtNum(m.per_day)}</td>
                  <td className="num small">{m.range ? `${fmtNum(m.range[0])}–${fmtNum(m.range[1])}` : '—'}</td>
                  <td className="small">{CONF[m.confidence][0]}</td><td className="small muted">{m.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="small muted" style={{ margin: 0 }}>Chưa có cách đo nào. Agent đọc trang shop sẽ chép số “sales” và review mới nhất để ước số đơn.</p>}
      {v.note && <div className={'small ' + (v.agree === false ? 'notice' : 'muted')}>{v.note}</div>}
      <div className="small">
        Sức sống: <Pill tone={VITALITY[vit.level][1]}>{VITALITY[vit.level][0]}</Pill>{' '}
        <span className="muted">{vit.reasons.join(' · ') || 'chưa có dấu vết (review có ngày, số đơn gần đây)'}</span>
      </div>
      <p className="small muted" style={{ margin: 0 }}>
        Thứ tự tin: đo thật (tổng đã bán tăng giữa 2 lần chép cách ≥2 ngày) → tháng trước → theo review (số review/ngày ÷ tỉ lệ review trên đơn) → trung bình cả đời (chỉ dùng khi không còn gì khác vì shop đang giảm sẽ bị thổi phồng). Hai cách đo khớp nhau thì độ tin tăng, lệch nhau thì giảm.
      </p>
    </div>
  );
}

/** Khối seller trong ngăn chi tiết: tổng cả seller, gộp/tách. */
export function SellerBlock({ shopId, seller, canEdit, onChange }: { shopId: number; seller: SellerInfo | null; canEdit: boolean; onChange: () => void }) {
  const list = useApi<Array<{ id: number; name: string; shops: number }>>(canEdit ? '/leads/sellers' : null);
  const [pick, setPick] = useState('');
  const [name, setName] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const go = async (f: () => Promise<unknown>) => { setErr(null); try { await f(); onChange(); list.reload(); setPick(''); setName(''); } catch (e) { setErr((e as Error).message); } };
  return (
    <div className="col gap8 small">
      <b style={{ fontSize: 14 }}>Seller</b>
      {seller ? (
        <div className="row gap8 wrap">
          <span>Thuộc seller <b>{seller.name}</b> · {seller.shops} shop · tổng {seller.per_day == null ? 'chưa biết' : `${fmtNum(seller.per_day)} đơn/ngày`}{seller.known < seller.shops ? ` (mới biết số của ${seller.known} shop)` : ''}</span>
          {canEdit && <button type="button" className="btn sm" onClick={() => go(() => api(`/leads/shops/${shopId}/seller`, { body: { seller_id: null } }))}><Unlink size={13} />Tách khỏi seller</button>}
        </div>
      ) : <span className="muted">Chưa gộp vào seller nào. Seller chạy nhiều shop thì gộp lại để quy mô tính theo tổng cả seller.</span>}
      {canEdit && !seller && (
        <div className="row gap8 wrap">
          {!!list.data?.length && (
            <>
              <select className="select" style={{ width: 'auto' }} value={pick} onChange={(e) => setPick(e.target.value)} aria-label="Chọn seller có sẵn">
                <option value="">Gộp vào seller có sẵn…</option>
                {list.data.map((x) => <option key={x.id} value={x.id}>{x.name} ({x.shops} shop)</option>)}
              </select>
              <button type="button" className="btn sm" disabled={!pick} onClick={() => go(() => api(`/leads/shops/${shopId}/seller`, { body: { seller_id: Number(pick) } }))}><Link2 size={13} />Gộp</button>
            </>
          )}
          <input className="input" style={{ width: 180 }} value={name} onChange={(e) => setName(e.target.value)} placeholder="hoặc tên seller mới" aria-label="Tên seller mới" />
          <button type="button" className="btn sm" disabled={!name.trim()} onClick={() => go(() => api('/leads/sellers', { body: { name, shop_ids: [shopId] } }))}>Tạo seller</button>
        </div>
      )}
      {err && <div className="notice bad small">{err}</div>}
    </div>
  );
}

/** Gợi ý gộp seller ở đầu trang Lead. */
export function SellerSuggest({ canEdit, onDone }: { canEdit: boolean; onDone: () => void }) {
  const sug = useApi<Array<{ shop_ids: number[]; shops: string[]; reasons: string[]; seller_id: number | null }>>('/leads/sellers/suggest');
  const [names, setNames] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);
  if (!sug.data?.length) return null;
  return (
    <div className="notice small col gap8">
      <b>Gợi ý gộp seller ({sug.data.length})</b>
      <span className="muted">Các shop dưới đây có dấu vết chung. Gộp lại thì quy mô tính theo tổng cả seller. Kiểm tra trước khi gộp: tool không tự gộp.</span>
      {sug.data.map((g) => {
        const k = g.shop_ids.join('-');
        return (
          <div key={k} className="row gap8 wrap" style={{ alignItems: 'center' }}>
            <span><b>{g.shops.join(', ')}</b> <span className="muted">· {g.reasons.join(' · ')}</span></span>
            {canEdit && (
              <>
                {!g.seller_id && <input className="input" style={{ width: 160 }} value={names[k] ?? g.shops[0] ?? ''} onChange={(e) => setNames({ ...names, [k]: e.target.value })} aria-label="Tên seller" />}
                <button type="button" className="btn sm" onClick={async () => {
                  setErr(null);
                  try { await api('/leads/sellers', { body: { shop_ids: g.shop_ids, seller_id: g.seller_id, name: names[k] ?? g.shops[0] } }); sug.reload(); onDone(); } catch (e) { setErr((e as Error).message); }
                }}><Link2 size={13} />Gộp</button>
              </>
            )}
          </div>
        );
      })}
      {err && <div className="notice bad small">{err}</div>}
    </div>
  );
}

export function RuleHits({ hits }: { hits: RuleHit[] | undefined }) {
  if (!hits?.length) return null;
  return (
    <div className="row gap4 wrap small">
      <span className="muted">Luật riêng:</span>
      {hits.map((h) => <Pill key={h.id} tone={h.kind === 'veto' ? 'bad' : h.kind === 'flag' ? 'info' : 'brand'}>{h.label}{h.kind === 'score' ? ` (${h.points > 0 ? '+' : ''}${h.points})` : ''}</Pill>)}
    </div>
  );
}
