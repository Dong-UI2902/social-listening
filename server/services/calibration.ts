import { all } from '../db.ts';
import { getProfile, saveProfile, shopKey, GRADE_LABEL, type FfmProfile, type Weights, type Grade } from './ffm.ts';
import { scoredShops } from './leads.ts';
import { DEFAULT_FACTOR, VOL_LABEL, type MethodFactor, type VolMethod } from './volume.ts';
import { normalizeRules } from './leadRules.ts';
import { ws } from './workspace.ts';

/**
 * Chỉnh theo thực tế:
 * - So số đơn/ngày thật xưởng biết với từng cách ước → hệ số chỉnh cho mỗi cách.
 * - So điểm từng nhóm giữa shop Đạt và Không đạt → trọng số gợi ý.
 * Chỉ gợi ý; xưởng bấm Áp dụng mới lưu.
 */

const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const r2 = (x: number) => Math.round(x * 100) / 100;

export function calibration() {
  const p = getProfile();
  // Ước tính CHƯA nhân hệ số, để hệ số gợi ý là con số tuyệt đối.
  const raw = scoredShops('1=1', {}, { profile: { ...p, method_factor: DEFAULT_FACTOR } });
  const byShop = new Map(raw.map((s) => [shopKey(s.name), s]));
  const bySeller = new Map<string, (typeof raw)[number]['seller']>();
  for (const s of raw) if (s.seller) bySeller.set(shopKey(s.seller.name), s.seller);

  type Row = { name: string; kind: 'shop' | 'seller' | 'missing'; id: number | null; actual: number; main: number | null; main_method: VolMethod | null; by: Partial<Record<VolMethod, number>> };
  const rows: Row[] = p.real_volumes.map((rv) => {
    const shop = byShop.get(rv.key);
    if (shop) {
      const by: Partial<Record<VolMethod, number>> = {};
      for (const m of shop.volume.methods) by[m.key] = m.per_day;
      return { name: rv.name, kind: 'shop', id: shop.id, actual: rv.per_day, main: shop.volume.per_day, main_method: shop.volume.method, by };
    }
    const seller = bySeller.get(rv.key);
    if (seller) return { name: rv.name, kind: 'seller', id: seller.id, actual: rv.per_day, main: seller.per_day, main_method: null, by: {} };
    return { name: rv.name, kind: 'missing', id: null, actual: rv.per_day, main: null, main_method: null, by: {} };
  });

  const methods = (['observed', 'last_month', 'reviews', 'lifetime'] as VolMethod[]).map((m) => {
    const pairs = rows.filter((r) => r.by[m] != null && r.by[m]! > 0 && r.actual > 0).map((r) => r.actual / r.by[m]!);
    const n = pairs.length;
    const med = n ? median(pairs) : null;
    const err = n ? Math.exp(median(pairs.map((x) => Math.abs(Math.log(x))))) : null;
    const adjustable = m !== 'observed';
    return {
      key: m, label: VOL_LABEL[m], n, median_ratio: med == null ? null : r2(med), typical_error: err == null ? null : r2(err),
      current_factor: adjustable ? p.method_factor[m as keyof MethodFactor] : null,
      suggested_factor: adjustable && med != null && n >= 3 ? r2(Math.min(5, Math.max(0.2, med))) : null,
    };
  });

  return { rows, methods, weights: weightSuggestion(p), min_pairs: 3 };
}

/** Trọng số gợi ý từ phản hồi Đạt / Không đạt (cần ≥3 mỗi bên). */
function weightSuggestion(p: FfmProfile) {
  const fb = new Map(all<{ ref_id: number; verdict: string }>("SELECT ref_id, verdict FROM lead_feedback WHERE workspace_id = @w AND ref_type = 'shop'", { w: ws() }).map((x) => [x.ref_id, x.verdict]));
  const shops = scoredShops().filter((s) => fb.has(s.id));
  const good = shops.filter((s) => fb.get(s.id) === 'good'), badS = shops.filter((s) => fb.get(s.id) === 'bad');
  const keys = Object.keys(p.weights) as Array<keyof Weights>;
  const ready = good.length >= 3 && badS.length >= 3;
  const meanOf = (list: typeof shops, k: keyof Weights) => {
    const xs = list.map((s) => s.score_parts.find((x) => x.key === k)).filter((x) => x && !x.missing && x.max > 0).map((x) => x!.points / x!.max);
    return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
  };
  const parts = keys.map((k) => {
    const g = meanOf(good, k), b = meanOf(badS, k);
    const sep = g != null && b != null ? g - b : null;
    return { key: k, good: g == null ? null : r2(g), bad: b == null ? null : r2(b), separation: sep == null ? null : r2(sep), current: p.weights[k] };
  });
  let suggested: Weights | null = null;
  if (ready) {
    const rawW = parts.map((x) => x.current * (x.separation == null ? 1 : Math.min(2, Math.max(0.2, 1 + 2 * x.separation))));
    const total = rawW.reduce((a, b) => a + b, 0) || 1;
    const rounded = rawW.map((x) => Math.round((x * 100) / total));
    rounded[rounded.indexOf(Math.max(...rounded))] += 100 - rounded.reduce((a, b) => a + b, 0);
    suggested = Object.fromEntries(keys.map((k, i) => [k, rounded[i]])) as Weights;
  }
  return { ready, good: good.length, bad: badS.length, parts, suggested };
}

export function applyCalibration(body: { factors?: Partial<MethodFactor>; weights?: Partial<Weights> }): FfmProfile {
  const p = getProfile();
  return saveProfile({
    ...p,
    method_factor: body.factors ? { ...p.method_factor, ...body.factors } : p.method_factor,
    weights: body.weights ? { ...p.weights, ...body.weights } : p.weights,
  });
}

/** Chạy thử luật chưa lưu: số shop khớp mỗi luật và các shop đổi hạng. */
export function testRules(rulesIn: unknown) {
  const p = getProfile();
  const rules = normalizeRules(rulesIn);
  const before = new Map(scoredShops().map((s) => [s.id, s]));
  const after = scoredShops('1=1', {}, { profile: { ...p, rules } });
  const matched = Object.fromEntries(rules.map((r) => [r.id, after.filter((s) => s.rule_hits.some((h) => h.id === r.id)).length]));
  const changed = after.flatMap((s) => {
    const b = before.get(s.id);
    if (!b || (b.grade === s.grade && b.fit_score === s.fit_score)) return [];
    return [{ id: s.id, name: s.name, from: GRADE_LABEL[b.grade as Grade], to: GRADE_LABEL[s.grade as Grade], fit_from: b.fit_score, fit_to: s.fit_score, hits: s.rule_hits.map((h) => h.label) }];
  });
  return { rules, matched, changed, total: after.length };
}
