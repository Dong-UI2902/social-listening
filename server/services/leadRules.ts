/**
 * Luật riêng của xưởng: "trường + phép so + giá trị → cộng/trừ điểm, loại hẳn hoặc gắn nhãn".
 * Thiếu dữ liệu (null) thì luật không khớp (không coi là sai).
 */

export type RuleKind = 'score' | 'veto' | 'flag';
export type Rule = { id: string; label: string; field: string; op: string; value: string; points: number; kind: RuleKind; on: boolean };
type FieldType = 'num' | 'text' | 'enum';
export const RULE_FIELDS: Array<{ key: string; label: string; type: FieldType; options?: Array<{ key: string; label: string }>; unit?: string }> = [
  { key: 'per_day', label: 'Đơn/ngày của shop', type: 'num' },
  { key: 'seller_per_day', label: 'Đơn/ngày cả seller', type: 'num' },
  { key: 'shops_in_seller', label: 'Số shop của seller', type: 'num' },
  { key: 'volume_conf', label: 'Độ tin số đơn', type: 'enum', options: [{ key: 'high', label: 'Cao' }, { key: 'medium', label: 'Vừa' }, { key: 'low', label: 'Thấp' }, { key: 'none', label: 'Chưa có' }] },
  { key: 'vitality', label: 'Sức sống', type: 'enum', options: [{ key: 'active', label: 'Đang chạy' }, { key: 'slowing', label: 'Chậm lại' }, { key: 'inactive', label: 'Gần như dừng' }, { key: 'unknown', label: 'Chưa rõ' }] },
  { key: 'momentum', label: 'Đang bán so với TB cả đời', type: 'num', unit: '%' },
  { key: 'trend_3m', label: 'Xu hướng 3 tháng', type: 'num', unit: '%' },
  { key: 'active_listings', label: 'Số sản phẩm đang bán', type: 'num' },
  { key: 'reviews', label: 'Tổng review', type: 'num' },
  { key: 'rating', label: 'Số sao', type: 'num' },
  { key: 'shop_age_years', label: 'Tuổi shop (năm)', type: 'num' },
  { key: 'last_review_days', label: 'Review mới nhất cách (ngày)', type: 'num' },
  { key: 'pain_pct', label: 'Review chê khâu xưởng', type: 'num', unit: '%' },
  { key: 'fit_score', label: 'Điểm Fit (trước luật)', type: 'num' },
  { key: 'intent_score', label: 'Điểm Intent', type: 'num' },
  { key: 'production_mode', label: 'Cách làm hàng', type: 'enum', options: [{ key: 'outsourced', label: 'Thuê xưởng' }, { key: 'self', label: 'Tự sản xuất' }, { key: 'digital', label: 'Bán file số' }, { key: 'unknown', label: 'Chưa rõ' }] },
  { key: 'country', label: 'Nước của shop', type: 'text' },
  { key: 'supplier', label: 'Xưởng đang dùng (đoán/xác nhận)', type: 'text' },
  { key: 'text', label: 'Tên, tiêu đề, ngành của shop', type: 'text' },
];
export const RULE_OPS: Record<FieldType, Array<{ key: string; label: string }>> = {
  num: [{ key: '>=', label: '≥' }, { key: '<=', label: '≤' }, { key: '=', label: '=' }, { key: '!=', label: '≠' }],
  text: [{ key: 'contains', label: 'có chứa' }, { key: 'not_contains', label: 'không chứa' }, { key: '=', label: 'là' }, { key: 'in', label: 'là một trong' }],
  enum: [{ key: '=', label: 'là' }, { key: '!=', label: 'không là' }, { key: 'in', label: 'là một trong' }],
};
export const RULE_KIND_LABEL: Record<RuleKind, string> = { score: 'Cộng/trừ điểm Fit', veto: 'Loại hẳn', flag: 'Gắn nhãn' };

const FIELD = new Map(RULE_FIELDS.map((f) => [f.key, f]));

export function normalizeRules(v: unknown): Rule[] {
  if (!Array.isArray(v)) return [];
  const out: Rule[] = [];
  for (const [i, r] of v.slice(0, 50).entries()) {
    if (!r || typeof r !== 'object') continue;
    const x = r as Record<string, unknown>;
    const f = FIELD.get(String(x.field ?? ''));
    if (!f) continue;
    const op = String(x.op ?? '');
    if (!RULE_OPS[f.type].some((o) => o.key === op)) continue;
    const value = String(x.value ?? '').trim().slice(0, 200);
    if (!value) continue;
    if (f.type === 'num' && !Number.isFinite(Number(value))) continue;
    const kind: RuleKind = x.kind === 'veto' || x.kind === 'flag' ? x.kind : 'score';
    const pts = Math.round(Number(x.points));
    out.push({
      id: String(x.id ?? '').slice(0, 40) || `r${Date.now().toString(36)}${i}`,
      label: String(x.label ?? '').trim().slice(0, 80) || defaultLabel(f.label, op, value),
      field: f.key, op, value, kind, on: x.on !== false,
      points: kind === 'score' ? (Number.isFinite(pts) ? Math.max(-50, Math.min(50, pts)) : 0) : 0,
    });
  }
  return out;
}
const defaultLabel = (f: string, op: string, v: string) => `${f} ${op} ${v}`;

export type RuleFacts = Record<string, number | string | null>;
export type RuleHit = { id: string; label: string; kind: RuleKind; points: number };

const plain = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').toLowerCase().trim();
const list = (v: string) => v.split(/[,;\n]+/).map(plain).filter(Boolean);

export function ruleMatches(r: Rule, facts: RuleFacts): boolean {
  const f = FIELD.get(r.field);
  const raw = facts[r.field];
  if (!f || raw == null || raw === '') return false;
  if (f.type === 'num') {
    const a = Number(raw), b = Number(r.value);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
    return r.op === '>=' ? a >= b : r.op === '<=' ? a <= b : r.op === '=' ? a === b : r.op === '!=' ? a !== b : false;
  }
  const a = plain(String(raw));
  if (r.op === 'contains') return list(r.value).some((v) => a.includes(v));
  if (r.op === 'not_contains') return !list(r.value).some((v) => a.includes(v));
  if (r.op === 'in') return list(r.value).includes(a);
  if (r.op === '=') return a === plain(r.value);
  if (r.op === '!=') return a !== plain(r.value);
  return false;
}

export function applyRules(rules: Rule[], facts: RuleFacts): { hits: RuleHit[]; points: number; veto: RuleHit | null; flags: string[] } {
  const hits = rules.filter((r) => r.on && ruleMatches(r, facts)).map((r) => ({ id: r.id, label: r.label, kind: r.kind, points: r.points }));
  return {
    hits,
    points: hits.filter((h) => h.kind === 'score').reduce((a, h) => a + h.points, 0),
    veto: hits.find((h) => h.kind === 'veto') ?? null,
    flags: hits.filter((h) => h.kind === 'flag').map((h) => h.label),
  };
}
