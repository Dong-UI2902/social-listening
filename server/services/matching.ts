import { createHash } from 'node:crypto';
import { all, get, run } from '../db.ts';
import { nowDb, parseJson } from '../util.ts';
import { policiesOf, policyFor, skusOf, type CapSpec, type DataKind, type Ev, type Sku } from './capability.ts';
import { INCIDENT_LABEL, type IncidentType } from './incidents.ts';
import { readTitle } from './reviewProducts.ts';

/**
 * So khớp cơ hội (docs/thiet-ke-nen-mong-ffm.md mục 11 và 20). Đơn vị: biến thể của seller × SKU × thời điểm xét.
 * Thông số seller đang bán và yêu cầu bắt buộc của seller là HAI dữ kiện: khác thông số chưa phải là vi phạm.
 * Kỹ thuật, tiến độ, chi phí đánh giá riêng; không có đủ hai giá thì không nói tiết kiệm.
 */
export const MATCH_VERSION = 'match-1';

export type State = 'Exact' | 'Compatible' | 'Alternative' | 'Unknown' | 'Incompatible';
export type CompareKind = 'bằng nhau' | 'bao gồm năng lực' | 'nằm trong khoảng' | 'có thể nâng cấp' | 'khác' | 'chưa so được';
export type UnknownWhy = 'thiếu dữ liệu seller' | 'thiếu dữ liệu nhà fulfillment' | 'thiếu cả hai phía' | 'nguồn mâu thuẫn';
export type SellerValue = { num?: number; text?: string; pair?: [number, number]; approx?: boolean; ev: Ev; conflict?: boolean };
/** by: ai nói đây là điều bắt buộc. Chỉ nhận lời seller, hoặc lời seller hứa rõ với người mua. */
export type Requirement = { value: string | number; accept?: Array<string | number>; by: 'seller' | 'promise_to_buyer'; quote: string };
export type SellerVariant = { shop_id: number; shop: string; listing_id: number | null; title: string; product_type: string; subtype: string | null; variant: string | null; specs: Record<string, SellerValue>; requirements: Record<string, Requirement>; approved?: string[]; cost?: { price: number; currency: string; ev: Ev } | null; ship_within_days?: number | null };
export type Check = { field: string; label: string; decisive: boolean; seller: string | null; ffm: string | null; seller_ev: Ev | null; ffm_ev: Ev | null; kind: CompareKind; result: 'khớp' | 'khớp, cần xác nhận' | 'khác nhỏ' | 'khác lớn' | 'vi phạm' | 'chưa rõ'; unknown_why: UnknownWhy | null; reason: string; verify: string | null };
export type Match = { sku: string; sku_name: string; state: State; summary: string; checks: Check[]; ask_seller: string[]; ask_ffm: string[]; delivery: { status: 'đạt' | 'rủi ro' | 'chưa rõ'; reason: string }; cost: { status: 'so được' | 'chưa rõ'; reason: string; saving: number | null } };

type Def = { field: string; label: string; kind: 'cat' | 'num' | 'size' | 'accessory'; decisive: boolean; diff: 'minor' | 'major'; tolerance?: number; higherIsUpgrade?: boolean };
const DEFS: Record<string, Def[]> = {
  ornament: [
    { field: 'material', label: 'Chất liệu', kind: 'cat', decisive: true, diff: 'major' }, { field: 'shape', label: 'Hình dạng', kind: 'cat', decisive: true, diff: 'major' },
    { field: 'size', label: 'Kích thước phôi', kind: 'size', decisive: true, diff: 'major', tolerance: 3 }, { field: 'thickness', label: 'Độ dày', kind: 'num', decisive: true, diff: 'major', tolerance: 0.2 },
    { field: 'print_sides', label: 'Số mặt in', kind: 'cat', decisive: true, diff: 'major' }, { field: 'hanger', label: 'Dây treo', kind: 'accessory', decisive: false, diff: 'minor' },
  ],
  drinkware: [
    { field: 'capacity', label: 'Dung tích', kind: 'num', decisive: true, diff: 'major', tolerance: 0 }, { field: 'material', label: 'Chất liệu', kind: 'cat', decisive: true, diff: 'major' },
    { field: 'print_method', label: 'Cách in, khắc', kind: 'cat', decisive: true, diff: 'major' }, { field: 'lid', label: 'Nắp', kind: 'cat', decisive: false, diff: 'minor' }, { field: 'handle', label: 'Quai', kind: 'cat', decisive: false, diff: 'minor' },
  ],
  textile: [
    { field: 'material', label: 'Chất liệu', kind: 'cat', decisive: true, diff: 'major' }, { field: 'gsm', label: 'Định lượng vải', kind: 'num', decisive: true, diff: 'major', tolerance: 5, higherIsUpgrade: true }, { field: 'size', label: 'Kích thước', kind: 'size', decisive: true, diff: 'major', tolerance: 10 },
  ],
};
export const defsOf = (pt: string): Def[] => DEFS[pt] ?? [];

const showSeller = (v: SellerValue | undefined) => (!v ? null : `${v.approx ? '≈ ' : ''}${v.pair ? `${v.pair[0]} × ${v.pair[1]} mm` : v.num ?? v.text}`);
const showCap = (c: CapSpec | undefined) => (!c ? null : c.options ? c.options.join(' / ') : c.pairs ? c.pairs.map((p) => `${p[0]} × ${p[1]} mm`).join(' / ') : c.bounds ? `${c.bounds.min.join(' × ')} đến ${c.bounds.max.join(' × ')} mm` : c.lengths ? `${c.lengths.join(' / ')} mm` : c.range ? `${c.range.min} đến ${c.range.max}` : String(c.num));
const has = (opts: string[], v: string) => { const x = v.toLowerCase(); return opts.some((o) => o.toLowerCase() === x); };
/** Phụ kiện so theo từng từ: "red string" cần cả "red" và "string". */
const hasWords = (opts: string[], v: string) => { const ws = v.toLowerCase().split(/\s+/); return opts.some((o) => ws.every((w) => o.toLowerCase().split(/\s+/).includes(w))); };

/** So một trường. Không bao giờ tự kết luận "tốt hơn" hay "seller chấp nhận". */
export function compareField(d: Def, s: SellerValue | undefined, c: CapSpec | undefined, req: Requirement | undefined, approved: boolean): Check {
  const base = { field: d.field, label: d.label, decisive: d.decisive || !!req, seller: req ? `${req.value} (bắt buộc)` : showSeller(s), ffm: showCap(c), seller_ev: s?.ev ?? null, ffm_ev: c?.ev ?? null };
  const unk = (why: UnknownWhy, reason: string, verify: string): Check => ({ ...base, kind: 'chưa so được', result: 'chưa rõ', unknown_why: why, reason, verify });
  const done = (kind: CompareKind, result: Check['result'], reason: string, verify: string | null = null): Check => ({ ...base, kind, result, unknown_why: null, reason, verify });
  const low = d.label.toLowerCase();
  // Điều kiện bắt buộc xét trước.
  if (req) {
    if (!c) return unk('thiếu dữ liệu nhà fulfillment', `Seller yêu cầu ${req.value}, catalog không ghi`, `Hỏi nhà fulfillment: có làm được ${low} ${req.value} không?`);
    const okVals = [req.value, ...(req.accept ?? [])];
    const ok = okVals.some((v) => (typeof v === 'number' ? (c.num != null && Math.abs(c.num - v) <= (d.tolerance ?? 0)) || !!c.range && v >= c.range.min && v <= c.range.max : (d.kind === 'accessory' ? hasWords : has)(c.options ?? [], v)));
    return ok ? done(c.options && c.options.length > 1 ? 'bao gồm năng lực' : 'bằng nhau', 'khớp', 'Đáp ứng điều kiện bắt buộc của seller')
      : done('khác', 'vi phạm', `Seller bắt buộc ${req.value}, nhà fulfillment chỉ có ${showCap(c)}`);
  }
  if (!s && !c) return unk('thiếu cả hai phía', 'Cả hai phía chưa công khai', `Hỏi cả seller và nhà fulfillment về ${low}`);
  if (!s) return unk('thiếu dữ liệu seller', 'Listing không ghi', `Hỏi seller: ${low} đang dùng là gì?`);
  if (s.conflict) return unk('nguồn mâu thuẫn', 'Các nguồn của seller ghi khác nhau', `Hỏi seller: ${low} nào đúng?`);
  if (!c) return unk('thiếu dữ liệu nhà fulfillment', 'Catalog không ghi', `Hỏi nhà fulfillment: ${low} của SKU này?`);
  const differ = (why: string): Check => (d.diff === 'minor' || approved ? done('khác', approved ? 'khớp, cần xác nhận' : 'khác nhỏ', approved ? `${why}. Seller đã đồng ý thay đổi này` : why, approved ? null : `Hỏi seller có chấp nhận đổi ${low} không`) : done('khác', 'khác lớn', why, `Chỉ chào như phương án thay thế, nói rõ khác ${low}`));

  if (d.kind === 'size') {
    if (!s.pair) return unk('thiếu dữ liệu seller', 'Listing không ghi đủ rộng × cao', 'Hỏi seller kích thước rộng × cao');
    const tol = (d.tolerance ?? 0) + (s.approx ? 3 : 0), [w, h] = [Math.max(...s.pair), Math.min(...s.pair)];
    if (c.pairs) {
      const hit = c.pairs.find((p) => Math.abs(Math.max(...p) - w) <= tol && Math.abs(Math.min(...p) - h) <= tol);
      return hit ? done('bằng nhau', s.approx ? 'khớp, cần xác nhận' : 'khớp', s.approx ? 'Seller ghi kích thước xấp xỉ' : 'Trùng một cỡ có sẵn', s.approx ? 'Xin seller kích thước chính xác' : null) : differ('Không có cỡ này trong danh sách cỡ có sẵn');
    }
    if (c.bounds) {
      const [bw, bh] = [Math.max(...c.bounds.max), Math.min(...c.bounds.max)];
      return w <= bw && h <= bh ? done('nằm trong khoảng', 'khớp, cần xác nhận', 'Vừa trong cỡ lớn nhất; nguồn không nói bước cỡ và cách tính cỡ cho hình cắt riêng', 'Hỏi nhà fulfillment: cỡ này tính vào bậc nào, dung sai cắt bao nhiêu?') : differ('Lớn hơn cỡ tối đa');
    }
    if (c.lengths) return unk('thiếu dữ liệu nhà fulfillment', `Catalog chỉ ghi một con số cho mỗi cỡ, không nói đo cạnh nào${c.lengths.some((x) => Math.abs(x - w) <= tol) ? ' (có cỡ trùng cạnh dài của seller)' : ''}`, 'Hỏi nhà fulfillment: con số cỡ là cạnh dài, cạnh rộng hay đường kính?');
    return unk('thiếu dữ liệu nhà fulfillment', 'Catalog không ghi cỡ dùng được', 'Hỏi nhà fulfillment danh sách cỡ rộng × cao');
  }
  if (d.kind === 'num') {
    const v = s.num, tol = d.tolerance ?? 0;
    if (v == null) return unk('thiếu dữ liệu seller', 'Listing không ghi con số', `Hỏi seller ${low}`);
    if (c.range) {
      const { min, max, step } = c.range;
      if (v < min || v > max) return differ('Ngoài khoảng làm được');
      const onStep = !step || Math.abs((v - min) / step - Math.round((v - min) / step)) < 1e-6;
      return onStep ? done('nằm trong khoảng', step ? 'khớp' : 'khớp, cần xác nhận', step ? 'Đúng bước cỡ' : 'Trong khoảng, nguồn chưa nói bước', step ? null : `Hỏi nhà fulfillment bước ${low}`) : differ(`Trong khoảng nhưng không đúng bước ${step}`);
    }
    if (c.num == null) return unk('thiếu dữ liệu nhà fulfillment', 'Catalog không ghi con số', `Hỏi nhà fulfillment ${low}`);
    if (Math.abs(c.num - v) <= tol) return done('bằng nhau', s.approx ? 'khớp, cần xác nhận' : 'khớp', s.approx ? 'Seller ghi xấp xỉ' : 'Cùng giá trị', s.approx ? `Xin seller ${low} chính xác` : null);
    return d.higherIsUpgrade && c.num > v ? done('có thể nâng cấp', 'khác lớn', `SKU cao hơn (${c.num} so với ${v}). Đây là khác cấu hình, chưa chắc seller muốn`, `Hỏi seller có muốn đổi ${low} không`) : differ(`${c.num} so với ${v}`);
  }
  const text = s.text ?? '', opts = c.options ?? [];
  if (!opts.length || !text) return unk(!text ? 'thiếu dữ liệu seller' : 'thiếu dữ liệu nhà fulfillment', 'Chưa đủ chữ để so', `Hỏi lại ${low}`);
  if (d.kind === 'accessory') {
    if (hasWords(opts, text)) return /\s/.test(text) ? done('bao gồm năng lực', 'khớp', 'Có sẵn phụ kiện này') : unk('thiếu dữ liệu seller', `Cùng loại "${text}" nhưng listing không nói màu`, `Hỏi seller màu ${low}`);
    return differ('Khác loại phụ kiện');
  }
  if (has(opts, text)) return opts.length > 1 ? done('bao gồm năng lực', 'khớp', 'SKU có lựa chọn này trong nguồn') : done('bằng nhau', 'khớp', 'Cùng giá trị');
  if (d.field === 'shape' && has(opts, 'custom')) return done('bao gồm năng lực', 'khớp, cần xác nhận', 'SKU cắt theo hình riêng', 'Gửi nhà fulfillment file hình để xác nhận cắt được');
  if (d.field === 'print_sides') return unk('thiếu dữ liệu nhà fulfillment', `Nguồn chỉ nói in ${opts.join(', ')}; không suy ra lựa chọn còn lại`, 'Hỏi nhà fulfillment: có bán bản in một mặt / hai mặt riêng không?');
  return differ(`Seller dùng ${text}, SKU là ${opts.join(' / ')}`);
}

const SAME_LINE: Record<string, string> = { ornament: 'material', drinkware: 'subtype' };
/** Khác dòng sản phẩm thì không so: ornament acrylic với ornament ceramic, tumbler với mug. */
export function sameLine(v: SellerVariant, sku: Sku): boolean {
  if (v.product_type !== sku.product_type) return false;
  const by = SAME_LINE[v.product_type];
  if (by === 'subtype') return !v.subtype || !sku.subtype || v.subtype === sku.subtype;
  if (by === 'material') { const m = v.specs.material?.text, o = sku.specs.material?.options; return !m || !o || has(o, m); }
  return true;
}

export function matchSku(v: SellerVariant, sku: Sku, at: string): Match {
  const checks = defsOf(v.product_type).map((d) => compareField(d, v.specs[d.field], sku.specs[d.field], v.requirements[d.field], !!v.approved?.includes(d.field)));
  const any = (r: Check['result']) => checks.some((c) => c.result === r);
  const unknown = checks.filter((c) => c.decisive && c.result === 'chưa rõ');
  const state: State = any('vi phạm') ? 'Incompatible' : unknown.length || !checks.length ? 'Unknown' : any('khác lớn') ? 'Alternative' : any('khác nhỏ') || checks.some((c) => v.approved?.includes(c.field) && c.kind === 'khác') ? 'Compatible' : 'Exact';
  const open = checks.filter((c) => c.verify);
  const forFfm = (c: Check) => c.unknown_why === 'thiếu dữ liệu nhà fulfillment' || c.unknown_why === 'thiếu cả hai phía' || /nhà fulfillment/.test(c.verify ?? '');
  const forSeller = (c: Check) => c.unknown_why === 'thiếu cả hai phía' || !forFfm(c);
  const summary = state === 'Incompatible' ? `Vi phạm: ${checks.filter((c) => c.result === 'vi phạm').map((c) => c.label).join(', ')}`
    : state === 'Unknown' ? (any('khác lớn') ? `Có điểm khác, và còn thiếu ${unknown.map((c) => c.label.toLowerCase()).join(', ')}` : `${checks.some((c) => c.result.startsWith('khớp')) ? 'Khớp phần đã công khai. ' : ''}Còn thiếu ${unknown.map((c) => c.label.toLowerCase()).join(', ') || 'bộ tiêu chí cho nhóm hàng này'}`)
    : state === 'Exact' ? `Khớp mọi tiêu chí quyết định đã công khai${checks.some((c) => c.result === 'chưa rõ') ? `; còn hỏi ${checks.filter((c) => c.result === 'chưa rõ').map((c) => c.label.toLowerCase()).join(', ')}` : ''}` : `Khác: ${checks.filter((c) => c.kind === 'khác' || c.kind === 'có thể nâng cấp').map((c) => c.label.toLowerCase()).join(', ')}`;
  return { sku: sku.code, sku_name: sku.name, state, summary, checks, ask_seller: [...new Set(open.filter(forSeller).map((c) => c.verify!))], ask_ffm: [...new Set(open.filter(forFfm).map((c) => c.verify!))], delivery: assessDelivery(v, sku), cost: assessCost(v, sku, at) };
}

function assessDelivery(v: SellerVariant, sku: Sku): Match['delivery'] {
  const p = sku.commercial?.production_days, sh = sku.commercial?.shipping_days;
  if (!p) return { status: 'chưa rõ', reason: 'Nhà fulfillment chưa cho thời gian sản xuất' };
  if (v.ship_within_days == null) return { status: 'chưa rõ', reason: `Sản xuất ${p[0]}–${p[1]} ngày; chưa biết seller cần giao trong bao lâu` };
  if (!sh) return { status: 'chưa rõ', reason: `Sản xuất ${p[0]}–${p[1]} ngày; chưa có thời gian vận chuyển` };
  const worst = p[1] + sh[1];
  return worst <= v.ship_within_days ? { status: 'đạt', reason: `Chậm nhất ${worst} ngày, seller cần ${v.ship_within_days} ngày` } : { status: 'rủi ro', reason: `Chậm nhất ${worst} ngày, quá hạn ${v.ship_within_days} ngày của seller` };
}

function assessCost(v: SellerVariant, sku: Sku, at: string): Match['cost'] {
  const c = sku.commercial, no = (reason: string): Match['cost'] => ({ status: 'chưa rõ', reason, saving: null });
  if (c?.price == null) return no('Nhà fulfillment chưa cho giá dùng được');
  if ((c.valid_to && c.valid_to < at) || (c.valid_from && c.valid_from > at)) return no(`Giá ngoài thời gian hiệu lực (${c.valid_from ?? '?'} đến ${c.valid_to ?? '?'})`);
  if (!v.cost) return no(`Giá SKU ${c.price} ${c.currency}; chưa biết seller đang trả bao nhiêu nên không nói tiết kiệm`);
  if (v.cost.currency !== c.currency) return no('Hai giá khác loại tiền');
  if (!c.markets.length) return no('Chưa rõ giá áp cho thị trường nào');
  const d = +(v.cost.price - c.price).toFixed(2);
  return { status: 'so được', reason: `Seller đang trả ${v.cost.price}, SKU ${c.price} ${c.currency} (chưa gồm phí ship và phụ phí)`, saving: d };
}

// ---------- phía seller ----------

type FactRow = { signal: string; raw_value: string; value_num: number | null; value_text: string | null; qualifier: string | null; value_status: string; evidence_text: string | null; source_url: string | null; observed_at: string; context: string | null };
/**
 * Các biến thể của một listing. Mỗi biến thể chỉ mang thông số ghi cho chính nó và thông số chung của listing; không chuyển thông số giữa hai biến thể.
 * Kích thước hộp và vùng in không dùng làm kích thước phôi.
 */
export function sellerVariants(listingId: number): SellerVariant[] {
  const l = get<{ id: number; shop_id: number; title: string; product_type: string | null; shop: string }>('SELECT l.id, l.shop_id, l.title, l.product_type, s.name shop FROM lead_listings l JOIN lead_shops s ON s.id = l.shop_id WHERE l.id = @id', { id: listingId });
  if (!l?.product_type) return [];
  const rows = all<FactRow>("SELECT signal, raw_value, value_num, value_text, qualifier, value_status, evidence_text, source_url, observed_at, context FROM lead_obs_active WHERE entity_type = 'listing' AND entity_id = @id AND signal LIKE 'spec.%' AND value_status = 'observed' ORDER BY id", { id: listingId })
    .filter((r) => !r.qualifier || r.qualifier === 'blank').map((r) => ({ ...r, ctx: parseJson<{ variant?: string | null; approx?: boolean }>(r.context, {}) }));
  const norm = (x: string | null | undefined) => x?.toLowerCase().replace(/\s+/g, '') ?? null;
  const names = [...new Set(rows.map((r) => norm(r.ctx.variant)).filter((x): x is string => !!x))];
  const t = readTitle(l.title);
  return (names.length > 1 ? names : [null]).map((name) => {
    const specs: Record<string, SellerValue> = {};
    for (const r of rows) {
      if (name && r.ctx.variant && norm(r.ctx.variant) !== name) continue;
      const f = r.signal.slice(5), wh = parseJson<{ w?: number; h?: number } | null>(r.value_text?.startsWith('{') ? r.value_text : null, null);
      const v: SellerValue = { ev: { source: 'Trang listing Etsy', url: r.source_url, quote: r.evidence_text, read_at: r.observed_at, status: 'verified' }, ...(r.ctx.approx ? { approx: true } : {}), ...(wh?.w && wh.h ? { pair: [wh.w, wh.h] } : r.value_num != null ? { num: r.value_num } : { text: r.value_text ?? r.raw_value }) };
      if (f === 'print_sides') { delete v.num; v.text = r.value_text ?? undefined; }
      const old = specs[f];
      if (!old) specs[f] = v; else if (showSeller({ ...old, approx: false }) !== showSeller({ ...v, approx: false })) old.conflict = true;
    }
    return { shop_id: l.shop_id, shop: l.shop, listing_id: l.id, title: l.title, product_type: l.product_type!, subtype: t.subtype === 'plaque' || t.kind !== 'physical' ? null : t.subtype, variant: name, specs, requirements: {}, cost: null, ship_within_days: null };
  });
}

// ---------- rủi ro vận hành ----------

export type RiskRow = { incident: IncidentType; label: string; independent: number; same_product: number; unresolved: number; too_late: number; policy: 'có xử lý' | 'không xử lý' | 'chưa có'; detail: string; question: string | null; review_ids: number[] };
/** Sự cố trong review của seller ghép với chính sách của nhà fulfillment. Chỉ nói "có quy trình cho việc này", không hứa bồi thường, không suy ra lỗi của ai. */
export function riskRows(ws: number, shopId: number, subtype: string | null, clientKey: string, kind: DataKind, skuCode: string | null, at: string): RiskRow[] {
  const inc = all<{ raw_value: IncidentType; qualifier: string; locator: string; source_group: string; context: string | null }>(
    "SELECT raw_value, qualifier, locator, source_group, context FROM lead_obs_active WHERE workspace_id = @w AND entity_type = 'shop' AND entity_id = @s AND signal = 'pain.incident' AND value_status = 'observed' AND rule_version LIKE 'incident-2%'", { w: ws, s: shopId });
  const pol = policiesOf(ws, clientKey, kind, at);
  return [...new Set(inc.map((i) => i.raw_value))].map((t) => {
    const xs = inc.filter((i) => i.raw_value === t), uniq = (ys: typeof xs) => new Set(ys.map((y) => y.source_group)).size;
    const p = policyFor(pol, t, skuCode), tm = p.policy?.terms;
    return { incident: t, label: INCIDENT_LABEL[t] ?? t, independent: uniq(xs), same_product: subtype ? uniq(xs.filter((x) => readTitle(parseJson<{ listing_title?: string }>(x.context, {}).listing_title).subtype === subtype)) : 0,
      unresolved: uniq(xs.filter((x) => x.qualifier === 'unresolved')), too_late: uniq(xs.filter((x) => x.qualifier === 'resolved_late')),
      policy: !tm ? 'chưa có' as const : tm.covers ? 'có xử lý' as const : 'không xử lý' as const,
      detail: tm ? [tm.conditions, tm.exclusions && `trừ: ${tm.exclusions}`, tm.payer && `chi phí: ${tm.payer}`, tm.evidence_needed && `cần: ${tm.evidence_needed}`, tm.resend_days != null && `gửi lại trong ${tm.resend_days} ngày`].filter(Boolean).join('; ') : p.reason!,
      question: tm ? null : p.question, review_ids: xs.map((x) => Number(x.locator.split(':')[1])) };
  }).sort((a, b) => b.same_product - a.same_product || b.independent - a.independent);
}

// ---------- quyết định ----------

/** Loại sự cố mà khâu sản xuất / giao hàng tác động được. Chê dịch vụ của shop hay kỳ vọng kích thước chỉ ghi chú, không thành cơ hội. */
const FFM_RELEVANT = new Set<IncidentType>(['not_received', 'late', 'personalization', 'wrong_item', 'damaged', 'print_defect', 'color_mismatch', 'durability', 'missing_part']);

export type Action = 'open_card' | 'verify' | 'stop';
export type Decision = {
  client_key: string; data_kind: DataKind; shop_id: number; shop: string; listing_id: number; title: string; variant: string | null; at: string; rule_version: string;
  compared: number; excluded: number; best: Match | null; others: Array<{ sku: string; state: State; summary: string }>; risks: RiskRow[];
  opportunities: Array<{ type: 'sku_replacement' | 'reduce_risk'; action: Action; why: string }>; action: Action; headline: string; next: string[];
};
const RANK: State[] = ['Exact', 'Compatible', 'Alternative', 'Unknown', 'Incompatible'];

export function decide(ws: number, v: SellerVariant, clientKey: string, kind: DataKind, at = nowDb().slice(0, 10)): Decision {
  if (get<{ w: number }>('SELECT workspace_id w FROM lead_shops WHERE id = @s', { s: v.shop_id })?.w !== ws) throw new Error('Shop không thuộc workspace này.');
  const skus = skusOf(ws, clientKey, kind, at), same = skus.filter((s) => sameLine(v, s));
  const known = (m: Match) => m.checks.filter((c) => c.result !== 'chưa rõ').length;
  const ms = same.map((s) => matchSku(v, s, at)).sort((a, b) => RANK.indexOf(a.state) - RANK.indexOf(b.state) || known(b) - known(a) || a.sku.localeCompare(b.sku));
  const best = ms[0] ?? null, risks = riskRows(ws, v.shop_id, v.subtype, clientKey, kind, best?.sku ?? null, at);
  const opp: Decision['opportunities'] = [];
  opp.push(!best ? { type: 'sku_replacement', action: 'stop', why: skus.length ? 'Nhà fulfillment không có SKU cùng dòng sản phẩm' : 'Nhà fulfillment chưa có SKU nào trong hệ thống' }
    : best.state === 'Unknown' ? { type: 'sku_replacement', action: 'verify', why: best.summary } : best.state === 'Incompatible' ? { type: 'sku_replacement', action: 'stop', why: best.summary }
    : { type: 'sku_replacement', action: 'open_card', why: `${best.state}: ${best.summary}` });
  // Rủi ro: từ 2 nguồn độc lập trên cùng dòng sản phẩm, hoặc 3 trên cả shop. Một review lẻ chỉ là ghi chú.
  const strong = risks.filter((r) => FFM_RELEVANT.has(r.incident) && (r.same_product >= 2 || r.independent >= 3)), covered = strong.filter((r) => r.policy === 'có xử lý'), gap = strong.filter((r) => r.policy === 'chưa có');
  // Không có SKU cùng dòng thì chính sách sự cố cũng không có gì để gắn vào: không hỏi thêm nhà fulfillment.
  if (strong.length) opp.push(!best ? { type: 'reduce_risk', action: 'stop', why: 'Nhà fulfillment không làm dòng sản phẩm này' } : covered.length && best && best.state !== 'Incompatible' && best.state !== 'Unknown'
    ? { type: 'reduce_risk', action: 'open_card', why: covered.map((r) => `${r.label}: ${r.independent} nguồn trên cả shop, ${r.same_product} trên dòng sản phẩm này`).join('; ') + '. Là số vụ đã đọc được, không phải tỉ lệ lỗi.' }
    : gap.length ? { type: 'reduce_risk', action: 'verify', why: `Có sự cố lặp lại nhưng chưa có chính sách: ${gap.map((r) => r.label.toLowerCase()).join(', ')}` } : { type: 'reduce_risk', action: 'stop', why: covered.length ? 'Có chính sách nhưng chưa có SKU phù hợp để gắn vào' : 'Nhà fulfillment không nhận xử lý các sự cố này' });
  const action: Action = opp[0].action === 'open_card' ? 'open_card' : opp.some((o) => o.action === 'verify') ? 'verify' : 'stop';
  const next = [...new Set([...(best && best.state !== 'Incompatible' ? [...best.ask_seller, ...best.ask_ffm] : []), ...(best ? gap.map((r) => r.question!) : [])])];
  return { client_key: clientKey, data_kind: kind, shop_id: v.shop_id, shop: v.shop, listing_id: v.listing_id ?? 0, title: v.title, variant: v.variant, at, rule_version: MATCH_VERSION, compared: same.length, excluded: skus.length - same.length, best,
    others: ms.slice(1).map((m) => ({ sku: m.sku, state: m.state, summary: m.summary })), risks, opportunities: opp, action,
    headline: action === 'open_card' ? 'Đủ căn cứ để Sales mở lời' : action === 'verify' ? 'Chưa đủ căn cứ: xác minh trước, chưa giao Sales' : 'Dừng: không có sản phẩm phù hợp', next };
}

/** Lưu kết quả. Cùng đầu vào chạy lại không thêm dòng. */
export function saveDecision(ws: number, d: Decision): boolean {
  const { at: _at, ...body } = d; void _at;
  const h = createHash('sha1').update(JSON.stringify(body)).digest('hex').slice(0, 16);
  return Number(run(`INSERT INTO opportunity_results(workspace_id, client_key, data_kind, shop_id, listing_id, action, result, rule_version, input_hash)
    VALUES (@w, @c, @k, @s, @l, @a, @r, @v, @h) ON CONFLICT DO NOTHING`, { w: ws, c: d.client_key, k: d.data_kind, s: d.shop_id, l: d.listing_id, a: d.action, r: JSON.stringify(d), v: MATCH_VERSION, h }).changes) > 0;
}
/** Danh sách cho Sales: CHỈ dữ liệu thật. Kết quả giả lập và xưởng đóng vai khách không bao giờ ra tới đây. */
export const salesCards = (ws: number, clientKey: string): Decision[] =>
  all<{ result: string }>("SELECT result FROM opportunity_results WHERE workspace_id = @w AND client_key = @c AND data_kind = 'real' AND action = 'open_card' ORDER BY id DESC", { w: ws, c: clientKey }).map((r) => JSON.parse(r.result) as Decision);
