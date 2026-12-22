import { all, get, run, tx } from '../db.ts';
import { nowDb, parseJson } from '../util.ts';
import { ws } from './workspace.ts';
import { addEvidence, descQuality, guessSupplier, parseDays, parseDelivery, type CaptureQuality } from './ffmSupplier.ts';
import { DEFAULT_FACTOR, parseShopHeader, VOL_LABEL, CONF_LABEL, type MethodFactor, type Volume, type Vitality } from './volume.ts';
import { normalizeRules, type Rule } from './leadRules.ts';
import { dual, recordRead, reviewPainsToObs, reviewRunToObs, snapshotToObs, upsertListing, type ReadStatus } from './obs.ts';

/**
 * Phân hệ Tìm khách FFM, dùng chung cho mọi xưởng fulfillment:
 * - Hồ sơ xưởng (mỗi workspace tự khai): sản phẩm in được, thị trường, ngưỡng volume, trọng số, khách hiện tại.
 * - Chấm điểm lead 100 theo 5 nhóm: Quy mô, Đà tăng, Hợp với xưởng, Dấu hiệu lỗi FFM (review người mua), Liên hệ được.
 * - Review người mua của shop: Agent đọc trang shop Etsy (chỉ đọc), tool phân loại lời chê theo khâu xưởng làm.
 */

// ---------- hồ sơ xưởng ----------

/** Danh mục sản phẩm POD phổ biến. Khớp trên ngành, nhóm, tiêu đề, tên shop (tiếng Anh, chữ thường). */
export const PRODUCTS: Array<{ key: string; label: string; re: RegExp }> = [
  { key: 'apparel', label: 'Áo thun, hoodie, sweater', re: /t-?shirts?|\btees?\b|hoodie|sweatshirt|sweater|apparel|clothing|onesie|bodysuit/ },
  { key: 'drinkware', label: 'Cốc, ly, tumbler', re: /\bmugs?\b|\bcups?\b|tumbler|glassware|wine glass|kitchen & dining|drinkware|bottle/ },
  { key: 'wallart', label: 'Tranh canvas, poster, print', re: /canvas|poster|wall art|\bprints?\b|wall decor|wall hanging|art & collectibles|drawing & illustration|photography/ },
  { key: 'ornament', label: 'Ornament, đồ trang trí Noel', re: /ornament|christmas|holiday decor/ },
  { key: 'textile', label: 'Chăn, gối, khăn', re: /blanket|throw|pillow|cushion|towel|bedding/ },
  { key: 'acrylic', label: 'Acrylic, plaque, đèn ngủ', re: /acrylic|plaque|night ?light|\blamps?\b|crystal|glass block|led sign/ },
  { key: 'sign', label: 'Biển gỗ, kim loại, home decor', re: /\bsigns?\b|wood(?:en)?|metal|home decor|door hanger/ },
  { key: 'jewelry', label: 'Trang sức khắc tên', re: /jewelry|necklace|bracelet|earring|\brings?\b|pendant|charm/ },
  { key: 'phonecase', label: 'Ốp điện thoại, phụ kiện', re: /phone case|iphone|airpods|accessor/ },
  { key: 'mat', label: 'Thảm, doormat', re: /doormat|\brugs?\b|\bmats?\b/ },
  { key: 'bag', label: 'Túi tote, túi vải', re: /tote|\bbags?\b|pouch|purse/ },
  { key: 'paper', label: 'Thiệp, sticker, giấy in', re: /\bcards?\b|sticker|invitation|stationery|paper|calendar|notebook|journal/ },
  { key: 'pet', label: 'Đồ thú cưng', re: /\bpets?\b|\bdogs?\b|\bcats?\b|collar|leash|pet supplies/ },
  { key: 'puzzle', label: 'Puzzle, đồ chơi', re: /puzzle|toys?|games?\b|plush/ },
];

/** Phương pháp in (để AI và câu mở lời hiểu xưởng làm được gì). */
export const METHODS: Array<{ key: string; label: string }> = [
  { key: 'dtg', label: 'DTG' }, { key: 'dtf', label: 'DTF' }, { key: 'sublimation', label: 'Sublimation' }, { key: 'embroidery', label: 'Thêu' },
  { key: 'uv', label: 'In UV' }, { key: 'laser', label: 'Khắc laser' }, { key: 'screen', label: 'In lụa' },
];
/** Nỗi đau xưởng giải quyết được (ghép 2 chiều): chỉ nỗi đau trong danh sách này mới cộng Intent cho lead. */
export const SOLVES: Array<{ key: string; label: string }> = [
  { key: 'ship', label: 'Giao nhanh' }, { key: 'quality', label: 'In đẹp, ít lỗi' }, { key: 'wrong', label: 'Đúng hàng, đúng tên' },
  { key: 'damaged', label: 'Đóng gói kỹ, ít vỡ' }, { key: 'tracking', label: 'Tracking rõ, ít thất lạc' }, { key: 'support', label: 'Support nhanh, hoàn tiền rõ' },
  { key: 'price', label: 'Giá tốt' }, { key: 'stock', label: 'Đủ phôi, đủ mẫu' },
];
/** Xưởng giải quyết được nỗi đau này không (hồ sơ chưa khai = coi như được). Nhận cả khoá nỗi đau của comment (quality gồm sai hàng, hàng vỡ). */
export function canSolve(p: Pick<FfmProfile, 'solves'>, pain: string): boolean {
  if (!p.solves.length) return true;
  if (pain === 'quality') return p.solves.some((k) => k === 'quality' || k === 'wrong' || k === 'damaged');
  return p.solves.includes(pain);
}
export const SOLVE_LABEL: Record<string, string> = Object.fromEntries(SOLVES.map((x) => [x.key, x.label]));

export type Weights = { scale: number; growth: number; fit: number; pain: number; contact: number };
export type FfmProfile = {
  products: string[];
  markets: string[];
  min_per_day: number;
  mid_per_day: number;
  big_per_day: number;
  weights: Weights;
  customers: string[];
  /** Lượt tra dữ liệu Etsy tối đa mỗi tháng cho việc tự động (nhập list, đo lại, đọc review, tự tìm). */
  budget_month: number;
  /** Đo lại volume shop đủ ngưỡng mỗi N ngày (shop Nóng/Ấm đo dày gấp đôi). 0 = tắt. */
  refresh_days: number;
  /** Điểm mạnh của xưởng, dùng cho câu mở lời. */
  usp: string;
  /** Tự tìm shop mới mỗi tuần: tối đa bao nhiêu lượt/tuần (0 = tắt). */
  auto_find_weekly: number;
  // ---- Năng lực xưởng (ghép 2 chiều) ----
  methods: string[];
  /** Mã nước xưởng gửi hàng. */
  ship_from: string[];
  /** Thời gian xử lý / giao tới khách thường gặp (ngày, 0 = chưa khai). */
  proc_days: number;
  ship_days: number;
  /** Nỗi đau xưởng giải quyết được (trống = chưa khai, coi như tất cả). */
  solves: string[];
  /** Từ khoá "không nhận": shop/comment khớp thì loại. */
  exclude: string[];
  /** Lọc cứng: shop không bán sản phẩm xưởng in được / ngoài thị trường ưu tiên thì loại hẳn (mặc định chỉ trừ điểm). */
  hard_products: boolean;
  hard_markets: boolean;
  // ---- Chỉnh theo thực tế + luật riêng ----
  /** Số đơn/ngày thật xưởng biết (thường là khách đang làm), để so với ước tính. key = tên shop/seller chuẩn hoá. */
  real_volumes: Array<{ key: string; name: string; per_day: number }>;
  /** Hệ số nhân cho từng cách ước số đơn (chỉnh theo số thật). */
  method_factor: MethodFactor;
  rules: Rule[];
};

export const DEFAULT_WEIGHTS: Weights = { scale: 35, growth: 10, fit: 20, pain: 25, contact: 10 };
export const DEFAULT_PROFILE: FfmProfile = {
  products: [], markets: [], min_per_day: 30, mid_per_day: 100, big_per_day: 500, weights: DEFAULT_WEIGHTS, customers: [],
  budget_month: 300, refresh_days: 7, usp: '', auto_find_weekly: 0,
  methods: [], ship_from: [], proc_days: 0, ship_days: 0, solves: [], exclude: [], hard_products: false, hard_markets: false,
  real_volumes: [], method_factor: DEFAULT_FACTOR, rules: [],
};
const factorOf = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.min(5, Math.max(0.2, Math.round(n * 100) / 100)) : 1; };

const num = (v: unknown, d: number, min = 0, max = 1_000_000) => { const n = Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : d; };

/** Chuẩn hoá hồ sơ (từ DB hoặc từ form). */
export function normalizeProfile(raw: unknown): FfmProfile {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<FfmProfile> & { weights?: Partial<Weights> };
  const keys = new Set(PRODUCTS.map((p) => p.key));
  const min = num(r.min_per_day, DEFAULT_PROFILE.min_per_day);
  const mid = Math.max(min, num(r.mid_per_day, DEFAULT_PROFILE.mid_per_day));
  const big = Math.max(mid, num(r.big_per_day, DEFAULT_PROFILE.big_per_day));
  const w: Partial<Weights> = r.weights ?? {};
  return {
    products: Array.isArray(r.products) ? [...new Set(r.products.map(String).filter((k) => keys.has(k)))] : [],
    markets: Array.isArray(r.markets) ? [...new Set(r.markets.map((m) => String(m).trim().toUpperCase()).filter((m) => /^[A-Z]{2}$/.test(m)))].slice(0, 30) : [],
    min_per_day: min, mid_per_day: mid, big_per_day: big,
    weights: {
      scale: num(w.scale, DEFAULT_WEIGHTS.scale, 0, 100), growth: num(w.growth, DEFAULT_WEIGHTS.growth, 0, 100), fit: num(w.fit, DEFAULT_WEIGHTS.fit, 0, 100),
      pain: num(w.pain, DEFAULT_WEIGHTS.pain, 0, 100), contact: num(w.contact, DEFAULT_WEIGHTS.contact, 0, 100),
    },
    customers: Array.isArray(r.customers) ? [...new Set(r.customers.map(shopKey).filter(Boolean))].slice(0, 2000) : [],
    budget_month: num(r.budget_month, DEFAULT_PROFILE.budget_month, 0, 100_000),
    refresh_days: num(r.refresh_days, DEFAULT_PROFILE.refresh_days, 0, 90),
    usp: String(r.usp ?? '').trim().slice(0, 1500),
    auto_find_weekly: num(r.auto_find_weekly, DEFAULT_PROFILE.auto_find_weekly, 0, 1000),
    methods: pick(r.methods, METHODS),
    ship_from: Array.isArray(r.ship_from) ? [...new Set(r.ship_from.map((m) => String(m).trim().toUpperCase()).filter((m) => /^[A-Z]{2}$/.test(m)))].slice(0, 20) : [],
    proc_days: num(r.proc_days, 0, 0, 60),
    ship_days: num(r.ship_days, 0, 0, 90),
    solves: pick(r.solves, SOLVES),
    exclude: Array.isArray(r.exclude) ? [...new Set(r.exclude.map((x) => String(x).trim().toLowerCase()).filter((x) => x.length >= 2))].slice(0, 50).map((x) => x.slice(0, 60)) : [],
    hard_products: r.hard_products === true,
    hard_markets: r.hard_markets === true,
    real_volumes: Array.isArray(r.real_volumes) ? r.real_volumes.flatMap((x) => {
      const o = (x && typeof x === 'object' ? x : {}) as { name?: unknown; key?: unknown; per_day?: unknown };
      const name = String(o.name ?? o.key ?? '').trim().slice(0, 120);
      const pd = Number(o.per_day);
      return name && shopKey(name) && Number.isFinite(pd) && pd >= 0 ? [{ key: shopKey(name), name, per_day: Math.round(pd * 10) / 10 }] : [];
    }).slice(0, 500) : [],
    method_factor: (() => { const f = (r.method_factor ?? {}) as Partial<MethodFactor>; return { last_month: factorOf(f.last_month), reviews: factorOf(f.reviews), lifetime: factorOf(f.lifetime) }; })(),
    rules: normalizeRules(r.rules),
  };
}
const pick = (v: unknown, opts: Array<{ key: string }>) => {
  const keys = new Set(opts.map((o) => o.key));
  return Array.isArray(v) ? [...new Set(v.map(String).filter((k) => keys.has(k)))] : [];
};

/** Bỏ dấu, chữ thường (cho so từ khoá "không nhận"). */
const plainLc = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();
/** Từ khoá "không nhận" đầu tiên khớp với văn bản (nguyên từ, bỏ dấu). */
export function excludedBy(p: Pick<FfmProfile, 'exclude'>, text: string): string | null {
  if (!p.exclude.length || !text) return null;
  const t = ` ${plainLc(text).replace(/[^a-z0-9]+/g, ' ')} `;
  return p.exclude.find((k) => { const w = plainLc(k).replace(/[^a-z0-9]+/g, ' ').trim(); return w && t.includes(` ${w} `); }) ?? null;
}

/** Tên shop chuẩn để so khớp: nhận cả link Etsy. */
export function shopKey(v: unknown): string {
  const s = String(v ?? '').trim();
  return (s.match(/etsy\.com\/(?:[a-z-]+\/)?shop\/([A-Za-z0-9]+)/)?.[1] ?? s).toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function getProfile(wsId = ws()): FfmProfile & { configured: boolean } {
  const raw = get<{ p: string | null }>('SELECT ffm_profile p FROM workspaces WHERE id = @w', { w: wsId })?.p;
  return { ...normalizeProfile(parseJson(raw, {})), configured: !!raw };
}

export function saveProfile(input: unknown): FfmProfile {
  const p = normalizeProfile(input);
  run('UPDATE workspaces SET ffm_profile = @p WHERE id = @w', { p, w: ws() });
  return p;
}

// ---------- review người mua: phân loại lời chê theo khâu xưởng ----------

export type ReviewPain = 'ship' | 'quality' | 'wrong' | 'damaged' | 'tracking';
export const REVIEW_PAINS: Array<{ key: ReviewPain; label: string; re: RegExp }> = [
  { key: 'ship', label: 'Giao chậm', re: /\b(?:took (?:forever|so long|too long|over|almost|nearly|\d+)|(?:arrived|came|showed up|delivered) (?:late|after|way after|too late|weeks)|(?:very|so|really|extremely) slow|slow (?:shipping|delivery|to (?:ship|arrive))|shipping (?:was|took) (?:slow|forever|long)|late (?:delivery|arrival|for)|delayed|still (?:waiting|haven'?t|not)|(?:missed|didn'?t (?:make|arrive (?:in time|by|before)))|weeks? (?:late|to (?:arrive|ship|get))|over (?:a|\d+) (?:month|weeks?)|a month to)\b/ },
  { key: 'quality', label: 'Chất lượng in kém', re: /\b(?:faded|fading|blurry|blurred|pixelated|grainy|peel(?:ed|ing|s)?|smudged?|crooked|off[- ]center|colou?rs? (?:(?:were|was|are|is) )?(?:off|wrong|different|dull|washed)|washed out|print(?:ing)? quality|poor(?:ly)? (?:quality|made|printed)|low quality|cheap(?:ly)? (?:made|looking|quality)|flimsy|thin (?:material|fabric|paper)|misprint(?:ed)?|ink (?:smeared|bled|came off)|cracked print|not as (?:pictured|shown|described)|looks nothing like|disappoint(?:ed|ing))\b/ },
  { key: 'wrong', label: 'Sai hàng, sai tên', re: /\b(?:wrong (?:size|colou?r|item|name|date|design|product|one|order|font|photo)|misspel(?:led|t)|spelling (?:error|mistake)|typo|incorrect|(?:name|date|text) was wrong|missing (?:item|piece|part|personali[sz]ation|name)|not what i ordered|sent the wrong|received the wrong)\b/ },
  { key: 'damaged', label: 'Hàng vỡ, hỏng', re: /\b(?:broken|broke|damaged|shattered|cracked|chipped|dented|bent|torn|ripped|scratched|arrived in pieces|fell apart)\b/ },
  { key: 'tracking', label: 'Thất lạc, không tracking', re: /\b(?:never (?:arrived|received|came|got)|not (?:yet )?(?:received|delivered|arrived)|lost (?:in|package|order)|no tracking|tracking (?:never|didn'?t|did not|wasn'?t|not) (?:update|work|move)|package (?:was )?lost|didn'?t (?:receive|get) (?:my|the|it))\b/ },
];
export const REVIEW_PAIN_LABEL: Record<string, string> = Object.fromEntries(REVIEW_PAINS.map((p) => [p.key, p.label]));

/** Review chê khâu xưởng: từ 3 sao trở xuống và khớp ít nhất một loại. 4–5 sao thì bỏ qua (khách vẫn hài lòng). */
export function reviewPains(text: string | null | undefined, rating: number | null | undefined): ReviewPain[] {
  if (rating != null && rating > 3) return [];
  const t = String(text ?? '').toLowerCase().replace(/[’`]/g, "'");
  return REVIEW_PAINS.filter((p) => p.re.test(t)).map((p) => p.key);
}

type SubmittedReview = { rating?: unknown; stars?: unknown; text?: unknown; item?: unknown; author?: unknown; date?: unknown; reviewed_at?: unknown };
type SubmittedListing = {
  url?: unknown; title?: unknown; description?: unknown; description_raw?: unknown; ships_from?: unknown; processing_time?: unknown;
  delivery_estimate?: unknown; processing_raw?: unknown; gpsr?: unknown;
};
export type EtsyShopSubmission = {
  lead_id?: unknown; shop?: unknown; owner_name?: unknown; links?: unknown; reviews?: SubmittedReview[];
  production_partners?: Array<{ name?: unknown; location?: unknown; description?: unknown; title?: unknown }>; ships_from?: unknown; processing_time?: unknown; listings?: SubmittedListing[];
  shop_location?: unknown; gpsr?: unknown; header_raw?: unknown;
};

/** Số trên đầu trang shop (Agent hoặc Sales chép): ghi một bản số liệu để có "đơn/ngày đo thật" không tốn lượt tra. */
export function saveHeaderSnapshot(shopId: number, headerRaw: unknown, src: 'agent' | 'sales' = 'agent', ctx: { readId?: number | null; pageId?: number | null } = {}): { sales: number | null; reviews: number | null } | null {
  const raw = String(headerRaw ?? '').slice(0, 2000);
  if (!raw.trim()) return null;
  const h = parseShopHeader(raw);
  const note = (status: ReadStatus, error: string) => dual('header read', () => recordRead({ entity_type: 'shop', entity_id: shopId, source_type: src === 'sales' ? 'sales_capture' : 'etsy_shop_header', status, error, page_id: ctx.pageId ?? null }));
  // Không tách được số sales: lần đọc chỉ được một phần, không tạo quan sát (không có số ≠ 0 đơn).
  if (h.sales == null) { note('partial', 'Không tách được số sales ở đầu trang shop'); return { sales: null, reviews: h.reviews }; }
  const cur = get<{ sales_lifetime: number | null; reviews: number | null }>('SELECT sales_lifetime, reviews FROM lead_shops WHERE id = @id', { id: shopId });
  // Số nhỏ hơn hẳn bản đang có thì nghi đọc nhầm (vd số sales của một sản phẩm): bỏ qua.
  if (cur?.sales_lifetime != null && h.sales < cur.sales_lifetime * 0.9) { note('partial', `Số sales ${h.sales} nhỏ hơn hẳn số đã có ${cur.sales_lifetime}: nghi đọc nhầm, bỏ qua`); return { sales: null, reviews: h.reviews }; }
  const asof = new Date().toISOString();
  run(`INSERT INTO lead_snapshots(shop_id, as_of, sales_lifetime, reviews, est_monthly, active_listings, src) VALUES (@id, @asof, @s, @r, NULL, NULL, @src)
       ON CONFLICT(shop_id, as_of) DO NOTHING`, { id: shopId, asof, s: h.sales, r: h.reviews, src });
  dual('header obs', () => snapshotToObs(shopId, { as_of: asof, sales_lifetime: h.sales, reviews: h.reviews }, src, { readId: ctx.readId ?? null, pageId: ctx.pageId ?? null, evidence: raw.split('\n').find((l) => /sales/i.test(l))?.trim().slice(0, 200) ?? null }));
  run(`UPDATE lead_shops SET sales_lifetime = CASE WHEN sales_lifetime IS NULL OR sales_lifetime < @s THEN @s ELSE sales_lifetime END,
       reviews = CASE WHEN @r IS NOT NULL AND (reviews IS NULL OR reviews < @r) THEN @r ELSE reviews END WHERE id = @id`, { id: shopId, s: h.sales, r: h.reviews });
  return { sales: h.sales, reviews: h.reviews };
}

/** Dòng ngày giao kiểu cũ (processing_time) có thể là "Ready to ship in 1–3 days" (xử lý) hoặc "Order today to get by Dec 16–28" (đặt → nhận). */
const timingKind = (v: string) => (parseDays(v) ? 'processing' : parseDelivery(v) ? 'delivery' : 'processing');

/** Ghi dấu vết của một sản phẩm (Agent hoặc Sales gửi). Trả chất lượng mô tả. */
export function addListingEvidence(shopId: number, l: { url: string | null; title: string | null; description: string | null; quality: CaptureQuality | null; ships_from: string | null; delivery: string | null; processing: string | null; gpsr: string | null },
  source: string, ctx: { pageId?: number | null; taskId?: number | null } = {}): CaptureQuality | null {
  const title = l.title || l.url || 'Sản phẩm';
  // Nền móng: listing là thực thể riêng; mỗi lần chép trang sản phẩm là một lần đọc có trang gốc.
  const listingId = dual('listing', () => upsertListing(shopId, l.url, l.title)) ?? null;
  const readId = listingId ? dual('listing read', () => recordRead({ entity_type: 'listing', entity_id: listingId, source_type: /^Sales gửi/.test(source) ? 'sales_capture' : 'etsy_listing_page',
    url: l.url, status: l.description || l.ships_from || l.delivery ? 'ok' : 'partial', page_id: ctx.pageId ?? null, task_id: ctx.taskId ?? null })) : null;
  const ec = { listingId, readId, pageId: ctx.pageId ?? null, url: l.url };
  // Nguồn của mô tả: link sản phẩm (Agent) hoặc "Sales gửi (tên)" để thấy ai đã chép.
  if (l.description) addEvidence(shopId, 'description', title, l.description, /^Sales gửi/.test(source) ? source : l.url || source, l.quality, ec);
  if (l.ships_from) addEvidence(shopId, 'ships_from', l.ships_from, title, source, null, ec);
  if (l.delivery) addEvidence(shopId, 'delivery', l.delivery, title, source, null, ec);
  if (l.processing) addEvidence(shopId, timingKind(l.processing), l.processing, title, source, null, ec);
  if (l.gpsr) addEvidence(shopId, 'gpsr', l.gpsr, title, source, null, ec);
  return l.description ? l.quality : null;
}

/** Lưu chữ thô (để tách lại dấu vết khi luật đổi, và để Vận hành kiểm tra Agent chép gì). Trả id trang. */
export function savePage(shopId: number, url: string | null, kind: string, by: 'agent' | 'sales', user: string | null, raw: unknown, quality: string | null): number {
  const id = Number(run('INSERT INTO lead_pages(shop_id, url, kind, captured_by, user, raw, quality) VALUES (@s, @u, @k, @b, @usr, @r, @q)',
    { s: shopId, u: url, k: kind, b: by, usr: user, r: typeof raw === 'string' ? raw.slice(0, 200_000) : raw, q: quality }).lastInsertRowid);
  // Giữ 20 bản gần nhất mỗi shop. (Quan sát giữ câu trích riêng nên không mất dấu khi trang cũ bị xoá.)
  run('DELETE FROM lead_pages WHERE shop_id = @s AND id NOT IN (SELECT id FROM lead_pages WHERE shop_id = @s ORDER BY id DESC LIMIT 20)', { s: shopId });
  return id;
}

/** Cập nhật cờ chất lượng chép của shop: 'suspect' nếu từ một nửa mô tả trở lên nghi bị tóm tắt (sẽ được xếp đọc lại một lần). */
function markCapture(shopId: number, qualities: Array<CaptureQuality | null>): boolean {
  const q = qualities.filter((x): x is CaptureQuality => !!x && x !== 'page');
  if (!q.length) return false;
  const suspect = q.filter((x) => x === 'suspect').length * 2 >= q.length;
  run('UPDATE lead_shops SET capture_quality = @q WHERE id = @id', { q: suspect ? 'suspect' : 'ok', id: shopId });
  return suspect;
}
const str = (v: unknown, n = 300) => (typeof v === 'string' ? v.trim().slice(0, n) : '');

const toDate = (v: unknown): string | null => {
  const s = String(v ?? '').trim();
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : null;
};

/** Nhận kết quả Agent đọc trang shop: chủ shop, link ngoài, review mới nhất. Ghi một lần đọc (để so xu hướng giữa các lần). */
export function importEtsyShops(items: EtsyShopSubmission[], taskId: number | null = null): { shops: number; reviews: number; pain_reviews: number; suspect: string[] } {
  let shops = 0, reviews = 0, painN = 0;
  const touched: number[] = [];
  const suspectShops: string[] = [];
  tx(() => {
    for (const it of items ?? []) {
      if (!it || typeof it !== 'object') continue;
      const byId = Number(it.lead_id);
      const s = (Number.isFinite(byId) && byId > 0
        ? get<{ id: number }>('SELECT id FROM lead_shops WHERE id = @id AND workspace_id = @w', { id: byId, w: ws() })
        : undefined) ?? get<{ id: number }>("SELECT id FROM lead_shops WHERE workspace_id = @w AND platform = 'etsy' AND lower(name) = @n", { w: ws(), n: shopKey(it.shop) });
      if (!s) continue;
      shops++;
      // Nền móng: một lần Agent đọc trang shop thành công (lỗi đọc đi qua report_problem, không vào đây).
      const shopRead = dual('shop read', () => recordRead({ entity_type: 'shop', entity_id: s.id, source_type: 'etsy_shop_page', status: 'ok', task_id: taskId,
        url: get<{ url: string | null }>('SELECT url FROM lead_shops WHERE id = @id', { id: s.id })?.url ?? null }));
      const links =Array.isArray(it.links) ? it.links.map((l) => String(l ?? '').trim()).filter((l) => /^https?:\/\//i.test(l) && !/etsy\.com/i.test(l)).slice(0, 10) : [];
      const owner = typeof it.owner_name === 'string' ? it.owner_name.trim().slice(0, 120) || null : null;
      run('UPDATE lead_shops SET owner_name = COALESCE(@o, owner_name), links = CASE WHEN @hasL THEN @l ELSE links END, profile_read_at = @now WHERE id = @id',
        { o: owner, hasL: links.length > 0, l: links, now: nowDb(), id: s.id });
      if (it.header_raw) {
        const pid = savePage(s.id, null, 'shop_header', 'agent', null, str(it.header_raw, 2000), null);
        saveHeaderSnapshot(s.id, it.header_raw, 'agent', { readId: shopRead, pageId: pid });
      }
      // Dấu vết xưởng: đối tác sản xuất tự khai, nơi gửi, thời gian xử lý, mô tả sản phẩm.
      // Tên đối tác giữ nguyên cách viết; shop ẩn tên thì Etsy hiện nhãn chung (title) → ghi nhãn đó.
      const sc = { readId: shopRead };
      for (const p of Array.isArray(it.production_partners) ? it.production_partners.slice(0, 10) : []) {
        const name = str(p?.name, 200) || str(p?.title, 200);
        if (name) addEvidence(s.id, 'partner', name, [str(p?.location, 200), str(p?.description, 500)].filter(Boolean).join(' · ') || null, 'Trang shop Etsy', null, sc);
      }
      if (str(it.shop_location)) addEvidence(s.id, 'shop_location', str(it.shop_location, 120), null, 'Trang shop Etsy', null, sc);
      if (str(it.ships_from)) addEvidence(s.id, 'ships_from', str(it.ships_from), null, 'Trang shop Etsy', null, sc);
      if (str(it.processing_time)) addEvidence(s.id, timingKind(str(it.processing_time)), str(it.processing_time), null, 'Trang shop Etsy', null, sc);
      const qualities: Array<CaptureQuality | null> = [];
      const listings = Array.isArray(it.listings) ? it.listings.slice(0, 6) : [];
      for (const [i, l] of listings.entries()) {
        // Ưu tiên bản chép thô (description_raw); bản cũ (description) vẫn nhận để không vỡ khi Agent dùng skill cũ.
        const desc = str(l?.description_raw, 4000) || str(l?.description, 4000) || null;
        const quality = desc ? descQuality(desc) : null;
        const gpsr = str(l?.gpsr, 300) || (i === 0 ? str(it.gpsr, 300) : '') || null;
        const pageId = savePage(s.id, str(l?.url, 300) || null, 'listing', 'agent', null, l, quality);
        qualities.push(addListingEvidence(s.id, {
          url: str(l?.url, 300) || null, title: str(l?.title, 300) || null, description: desc, quality,
          ships_from: str(l?.ships_from) || null, delivery: str(l?.delivery_estimate) || null,
          processing: str(l?.processing_raw) || str(l?.processing_time) || null, gpsr,
        }, 'Trang sản phẩm Etsy', { pageId, taskId }));
      }
      if (markCapture(s.id, qualities)) suspectShops.push(str(it.shop, 80) || `#${s.id}`);
      const list = (Array.isArray(it.reviews) ? it.reviews : []).slice(0, 200);
      if (list.length) run('UPDATE lead_shops SET reviews_read_at = @now WHERE id = @id', { now: nowDb(), id: s.id });
      let n = 0, pn = 0, low = 0, sum = 0, rated = 0;
      const counts: Record<string, number> = {};
      const dates: string[] = [];
      for (const r of list) {
        const text = String(r?.text ?? '').trim().slice(0, 2000);
        const ratingRaw = Number(r?.rating ?? r?.stars);
        const rating = Number.isFinite(ratingRaw) && ratingRaw >= 1 && ratingRaw <= 5 ? Math.round(ratingRaw) : null;
        if (!text && rating == null) continue;
        const date = toDate(r?.date ?? r?.reviewed_at);
        const author = String(r?.author ?? '').trim().slice(0, 80) || null;
        const pains = reviewPains(text, rating);
        n++;
        if (rating != null) { sum += rating; rated++; if (rating <= 3) low++; }
        if (pains.length) { pn++; for (const p of pains) counts[p] = (counts[p] ?? 0) + 1; }
        const key = `${date ?? ''}|${author ?? ''}|${text.slice(0, 80)}`;
        const ins = run(`INSERT INTO lead_reviews(shop_id, ext_key, rating, text, item, author, reviewed_at, pains, src) VALUES (@s, @k, @r, @t, @i, @a, @d, @p, 'agent')
                         ON CONFLICT(shop_id, ext_key) DO NOTHING`,
          { s: s.id, k: key, r: rating, t: text, i: String(r?.item ?? '').slice(0, 200) || null, a: author, d: date, p: pains.length ? pains : null });
        if (ins.changes) reviews++;
        if (ins.changes && pains.length) dual('review pains', () => reviewPainsToObs(s.id, { id: Number(ins.lastInsertRowid), rating, text, reviewed_at: date, pains, src: 'agent' }, { readId: shopRead }));
        if (date) { dates.push(date); }
      }
      painN += pn;
      if (n) {
        const rr = run("INSERT INTO lead_review_runs(shop_id, n, pain_n, low_n, avg_rating, counts, method) VALUES (@s, @n, @pn, @low, @avg, @c, 'sample')",
          { s: s.id, n, pn, low, avg: rated ? Math.round((sum / rated) * 100) / 100 : null, c: counts });
        dates.sort();
        dual('review window', () => reviewRunToObs(s.id, { id: Number(rr.lastInsertRowid), read_at: nowDb(), n, pain_n: pn, low_n: low, window_days: null, method: 'sample', est_pain: null },
          { from: dates[0] ?? null, to: dates.at(-1) ?? null }, { readId: shopRead }));
      }
      touched.push(s.id);
    }
  });
  for (const id of touched) guessSupplier(id);
  // Dữ kiện suy ra (luật, không gọi AI): thông số listing + sự cố trong review. Lỗi không làm hỏng luồng cũ.
  if (touched.length) void import('./derive.ts').then((m) => m.refreshDerivedLater(touched)).catch(() => {});
  return { shops, reviews, pain_reviews: painN, suspect: suspectShops };
}

// ---------- chấm điểm 100 ----------

export type ScorePart = { key: keyof Weights; label: string; points: number; max: number; reason: string; missing?: boolean };
export type Grade = 'hot' | 'warm' | 'later' | 'below' | 'dead' | 'digital' | 'excluded' | 'customer';
export const GRADE_LABEL: Record<Grade, string> = {
  hot: 'Nóng', warm: 'Ấm', later: 'Để sau', below: 'Dưới ngưỡng', dead: 'Không có đơn', digital: 'Bán file số', excluded: 'Ngoài khả năng xưởng', customer: 'Đang là khách',
};

type ScoreInput = {
  name: string | null; title: string | null; category: string | null; sub_category: string | null; country: string | null;
  active_listings: number | null; digital_listings: number | null; rating: number | null; est_last_month: number | null; est_trend_3m: number | null;
  owner_name: string | null; links: string | null; contact_url: string | null; platform: string;
  profile_read_at?: string | null; production_mode?: string | null; switch_n?: number;
};

/** Kết quả chấm: Fit (shop có hợp xưởng không) và Intent (shop có dấu hiệu muốn/cần đổi xưởng không) tách riêng. Thiếu dữ liệu thì null, không chấm 0. */
export type LeadScoring = {
  score: number; fit_score: number | null; intent_score: number | null; coverage: number;
  grade: Grade; parts: ScorePart[]; fit_products: string[];
  /** Lý do bị lọc cứng (hạng "Ngoài khả năng xưởng"). */
  excluded_reason?: string | null;
};
type RunRow = { shop_id: number; read_at: string; n: number; pain_n: number; low_n: number; avg_rating: number | null; counts: string | null; method?: string | null; window_days?: number | null; est_pain?: number | null };

// Dưới 10% thì lấy 1 số lẻ (0,7% không bị làm tròn thành 1% — ngưỡng chấm là 1,2%).
const pct = (x: number) => (Math.abs(x) < 0.1 ? `${(Math.round(x * 1000) / 10).toLocaleString('vi-VN')}%` : `${Math.round(x * 100)}%`);

export function productMatches(p: FfmProfile, s: Pick<ScoreInput, 'name' | 'title' | 'category' | 'sub_category'>): string[] {
  const text = `${s.category ?? ''} ${s.sub_category ?? ''} ${s.title ?? ''} ${s.name ?? ''}`.toLowerCase();
  return PRODUCTS.filter((x) => p.products.includes(x.key) && x.re.test(text)).map((x) => x.label);
}

/** Xếp loại theo 2 điểm: Nóng cần cả hợp xưởng lẫn dấu hiệu cần đổi xưởng; hợp xưởng mà chưa rõ nhu cầu là Ấm. */
export function baseGrade(fit: number | null, intent: number): 'hot' | 'warm' | 'later' {
  if (fit == null) return 'later';
  return fit >= 65 && intent >= 40 ? 'hot' : fit >= 60 || (fit >= 40 && intent >= 40) ? 'warm' : 'later';
}

/** Bối cảnh chấm thêm: quy mô đa nguồn, sức sống, tổng của seller (nếu shop thuộc seller nhiều shop). */
export type ScoreCtx = { vol?: Volume | null; vit?: Vitality | null; seller?: { name: string; shops: number; per_day: number | null } | null };

export function scoreLead(p: FfmProfile, s: ScoreInput, perDay: number | null, runs: RunRow[], ctx: ScoreCtx = {}): LeadScoring {
  const W = p.weights;
  const parts: ScorePart[] = [];
  const add = (key: keyof Weights, label: string, ratio: number, reason: string, missing = false) =>
    parts.push({ key, label, points: Math.round(W[key] * Math.max(0, Math.min(1, ratio))), max: W[key], reason, missing });
  const vol = ctx.vol ?? null;
  const seller = ctx.seller && ctx.seller.shops >= 2 && ctx.seller.per_day != null ? ctx.seller : null;
  // Seller nhiều shop: quy mô tính theo tổng cả seller (xưởng nhận đơn của cả seller, không riêng một shop).
  const scaleDay = seller ? Math.max(seller.per_day!, perDay ?? 0) : perDay;

  // 1. Quy mô
  if (scaleDay == null) add('scale', 'Quy mô', 0, 'Chưa biết số đơn', true);
  else {
    let r = scaleDay >= p.big_per_day ? 1 : scaleDay >= p.mid_per_day ? 0.7 : scaleDay >= p.min_per_day ? 0.4 : 0;
    const how = vol?.method ? `cách đo: ${VOL_LABEL[vol.method]}, độ tin ${CONF_LABEL[vol.confidence ?? 'low']}` : null;
    const why = [seller ? `cả seller ${seller.name} ${seller.shops} shop: ${scaleDay.toLocaleString('vi-VN')} đơn/ngày (shop này ${perDay == null ? '?' : perDay.toLocaleString('vi-VN')})`
      : `${scaleDay.toLocaleString('vi-VN')} đơn/ngày`, how, `bậc ${p.min_per_day}/${p.mid_per_day}/${p.big_per_day}`];
    // Chỉ biết trung bình cả đời: shop đang giảm bị thổi phồng, nên không cho quá bậc tối thiểu.
    if (!seller && vol?.method === 'lifetime' && r > 0.4) { r = 0.4; why.push('chỉ biết TB cả đời nên tính tối đa bậc tối thiểu'); }
    if (vol?.agree === false) why.push('các cách đo lệch nhau');
    add('scale', 'Quy mô', r, why.filter(Boolean).join(' · '));
  }
  // 2. Đà tăng (xu hướng 3 tháng của nguồn dữ liệu; không có thì so số hiện tại với trung bình cả đời)
  const t = s.est_trend_3m;
  const mo = vol?.momentum ?? null;
  if (t != null) add('growth', 'Đà tăng', t >= 0.3 ? 1 : t >= 0.1 ? 0.6 : t >= 0 ? 0.3 : 0, `3 tháng ${t >= 0 ? '+' : ''}${pct(t)}`);
  else if (mo != null) add('growth', 'Đà tăng', mo >= 1.2 ? 0.6 : mo >= 0.8 ? 0.3 : 0, `đang bán ${pct(mo)} mức trung bình cả đời (thay cho xu hướng 3 tháng)`);
  else add('growth', 'Đà tăng', 0, 'Chưa có xu hướng 3 tháng', true);
  // 3. Hợp với xưởng
  const matched = productMatches(p, s);
  const digital = s.active_listings ? (s.digital_listings ?? 0) / s.active_listings : 0;
  if (s.platform === 'contact') add('fit', 'Hợp với xưởng', 0, 'Chưa có link shop', true);
  else if (digital > 0.5 || s.production_mode === 'digital') add('fit', 'Hợp với xưởng', 0, 'Bán file số, không có hàng in');
  else {
    const prodR = !p.products.length ? 0.3 : matched.length ? 0.6 : 0;
    // Cách làm hàng (đoán từ trang shop) quan trọng hơn chữ "personalized" trong tên: shop tự khắc / tự thêu ít khi thuê xưởng.
    const podHint = /personali[sz]ed|custom|name|photo|print/i.test(`${s.title ?? ''} ${s.name ?? ''}`) || (s.active_listings ?? 0) >= 200;
    const podR = s.production_mode === 'outsourced' ? 0.2 : s.production_mode === 'self' ? -0.3 : podHint ? 0.2 : 0;
    const mkR = !p.markets.length || (s.country && p.markets.includes(s.country)) ? 0.2 : 0;
    const why = [
      !p.products.length ? 'chưa chọn sản phẩm trong hồ sơ' : matched.length ? `bán ${matched.slice(0, 2).join(', ')}` : 'sản phẩm không khớp hồ sơ',
      s.production_mode === 'outsourced' ? 'đoán đang thuê xưởng' : s.production_mode === 'self' ? 'đoán tự sản xuất (ít khả năng thuê xưởng)' : podHint ? 'có dấu hiệu POD' : null,
      p.markets.length ? (mkR ? `shop ở ${s.country}` : `shop ở ${s.country ?? '?'} (ngoài thị trường)`) : null,
    ].filter(Boolean).join(' · ');
    add('fit', 'Hợp với xưởng', prodR + podR + mkR, why);
  }
  // 4. Dấu hiệu lỗi FFM (từ review người mua, các lần Agent đọc)
  const mine = [...runs].sort((a, b) => a.read_at.localeCompare(b.read_at));
  const last = mine[mine.length - 1];
  const painOf = (x: RunRow) => (x.est_pain != null ? x.est_pain : x.pain_n);
  // Ghép 2 chiều: chỉ tính phần lời chê thuộc nỗi đau xưởng giải quyết được (theo tỉ lệ trong các loại chê của lần đọc).
  const solvable = (x: RunRow) => {
    if (!p.solves.length) return 1;
    const c = parseJson<Record<string, number>>(x.counts, {});
    const all_ = Object.values(c).reduce((a, b) => a + b, 0);
    return all_ ? Object.entries(c).filter(([k]) => canSolve(p, k)).reduce((a, [, v]) => a + v, 0) / all_ : 1;
  };
  if (!last || last.n < 10) add('pain', 'Dấu hiệu lỗi FFM', 0, last ? `Mới có ${last.n} review, cần từ 10` : 'Chưa đọc review', true);
  else {
    const sv = solvable(last);
    const share = (painOf(last) * sv) / last.n;
    // Ngưỡng theo tỉ lệ review chê khâu xưởng trên tổng review: shop lớn thường 4,8 sao nên 2–3% đã là đáng kể.
    let r = share >= 0.06 ? 0.6 : share >= 0.03 ? 0.4 : share >= 0.012 ? 0.2 : 0;
    const why = [last.method === 'window'
      ? `~${Math.round(painOf(last))}/${last.n} review ${last.window_days ?? 90} ngày qua chê khâu xưởng (${pct(share)})`
      : `${last.pain_n}/${last.n} review gần nhất chê khâu xưởng (${pct(share)})`];
    const prev = mine.slice(0, -1).filter((x) => x.n >= 10);
    if (prev.length) {
      const prevShare = prev.reduce((a, x) => a + painOf(x) * solvable(x), 0) / prev.reduce((a, x) => a + x.n, 0);
      if (painOf(last) * sv >= 2 && share >= Math.max(prevShare * 1.5, 0.012)) { r += 0.2; why.push(`tăng so với trước (${pct(prevShare)})`); }
    }
    if (last.avg_rating != null && s.rating != null && last.avg_rating <= s.rating - 0.15) { r += 0.2; why.push(`sao gần đây ${last.avg_rating} < trung bình ${s.rating}`); }
    const top = Object.entries(parseJson<Record<string, number>>(last.counts, {})).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([k, v]) => `${REVIEW_PAIN_LABEL[k] ?? k} ${v}`);
    if (top.length) why.push(top.join(', '));
    if (sv < 1) {
      const no = Object.keys(parseJson<Record<string, number>>(last.counts, {})).filter((k) => !canSolve(p, k)).map((k) => (REVIEW_PAIN_LABEL[k] ?? k).toLowerCase());
      why.push(`chỉ tính ${pct(sv)} lời chê xưởng giải quyết được${no.length ? ` (không tính: ${no.join(', ')})` : ''}`);
    }
    add('pain', 'Dấu hiệu lỗi FFM', r, why.join(' · '));
  }
  // 5. Liên hệ được
  const links = parseJson<string[]>(s.links, []);
  const cr = (s.owner_name ? 0.4 : 0) + (links.length || s.contact_url ? 0.6 : 0);
  const cWhy = [s.owner_name ? `chủ shop: ${s.owner_name}` : null, links.length ? `${links.length} link ngoài` : null, s.contact_url ? 'có hồ sơ liên hệ' : null].filter(Boolean).join(' · ');
  // Chưa đọc trang shop thì là "chưa đo", không phải "không liên hệ được".
  add('contact', 'Liên hệ được', cr, cWhy || (s.platform === 'contact' ? 'Chưa có' : s.profile_read_at ? 'Trang shop không có tên chủ, link ngoài' : 'Chưa đọc trang shop'),
    !cWhy && s.platform !== 'contact' && !s.profile_read_at);

  // Fit: quy mô, đà tăng, hợp với xưởng, liên hệ được — chỉ tính phần đã đo (thiếu thì bỏ khỏi cả tử và mẫu). Chưa biết quy mô thì chưa chấm Fit.
  const fitParts = parts.filter((x) => x.key !== 'pain');
  const measured = fitParts.filter((x) => !x.missing);
  const scaleKnown = !parts.find((x) => x.key === 'scale')?.missing;
  const mMax = measured.reduce((a, x) => a + x.max, 0);
  const fitScore = scaleKnown && mMax ? Math.round((measured.reduce((a, x) => a + x.points, 0) * 100) / mMax) : null;
  // Intent: lời chê khâu xưởng trong review + dấu hiệu đổi xưởng. Chưa đọc review và chưa thấy đổi xưởng thì chưa biết.
  const painPart = parts.find((x) => x.key === 'pain')!;
  const painR = painPart.missing ? null : painPart.max ? painPart.points / painPart.max : 0;
  const sw = (s.switch_n ?? 0) > 0 ? 0.4 : 0;
  const intentScore = painR == null && !sw ? null : Math.round(Math.min(1, (painR ?? 0) + sw) * 100);
  if (sw) painPart.reason = `${painPart.reason} · nghi đang đổi xưởng`;
  const total = Object.values(W).reduce((a, b) => a + b, 0) || 1;
  const coverage = Math.round((parts.filter((x) => !x.missing).reduce((a, x) => a + x.max, 0) * 100) / total) / 100;

  // Xếp loại: Nóng cần cả hợp xưởng lẫn dấu hiệu cần đổi xưởng; hợp xưởng mà chưa rõ nhu cầu là Ấm.
  const F = fitScore ?? 0, I = intentScore ?? 0;
  let grade: Grade = baseGrade(fitScore, I);
  const growthFull = t != null && t >= 0.3;
  // Lọc cứng (theo 3PL Hub: tiêu chí loại hẳn tách khỏi tiêu chí chỉ cộng điểm).
  const known = !!(s.category || s.sub_category || s.title);
  const ex = excludedBy(p, `${s.name ?? ''} ${s.title ?? ''} ${s.category ?? ''} ${s.sub_category ?? ''}`);
  const excludedReason = ex ? `Khớp từ khoá không nhận "${ex}"`
    : p.hard_products && p.products.length && s.platform !== 'contact' && known && !matched.length ? 'Không bán sản phẩm xưởng in được'
    : p.hard_markets && p.markets.length && s.country && !p.markets.includes(s.country) ? `Shop ở ${s.country}, ngoài thị trường ưu tiên`
    : null;
  if (p.customers.includes(shopKey(s.name))) grade = 'customer';
  else if (s.production_mode === 'digital' || digital > 0.5) grade = 'digital';
  else if (excludedReason) grade = 'excluded';
  else if (s.est_last_month === 0 || perDay === 0) grade = 'dead';
  else if (scaleDay != null && scaleDay < p.min_per_day && !growthFull) grade = 'below';
  return { score: F, fit_score: fitScore, intent_score: intentScore, coverage, grade, parts, fit_products: matched, excluded_reason: grade === 'excluded' ? excludedReason : null };
}

export function reviewRuns(): Map<number, RunRow[]> {
  const rows = all<RunRow>('SELECT shop_id, read_at, n, pain_n, low_n, avg_rating, counts, method, window_days, est_pain FROM lead_review_runs WHERE shop_id IN (SELECT id FROM lead_shops WHERE workspace_id = @w)', { w: ws() });
  const m = new Map<number, RunRow[]>();
  for (const r of rows) m.set(r.shop_id, [...(m.get(r.shop_id) ?? []), r]);
  return m;
}

export function shopReviews(shopId: number) {
  return {
    pain: all<{ rating: number | null; text: string; item: string | null; author: string | null; reviewed_at: string | null; pains: string }>(
      'SELECT rating, text, item, author, reviewed_at, pains FROM lead_reviews WHERE shop_id = @s AND pains IS NOT NULL ORDER BY reviewed_at DESC, id DESC LIMIT 30', { s: shopId })
      .map((r) => ({ ...r, pains: parseJson<string[]>(r.pains, []).map((k) => REVIEW_PAIN_LABEL[k] ?? k) })),
    runs: all('SELECT read_at, n, pain_n, low_n, avg_rating, method, window_days, est_pain FROM lead_review_runs WHERE shop_id = @s ORDER BY id DESC LIMIT 10', { s: shopId }),
  };
}

// ---------- việc cho Agent: đọc review shop ----------

/** Số shop mỗi việc, số review mỗi shop, đọc lại sau bao nhiêu ngày. */
// Review đã lấy qua nguồn dữ liệu, Agent chỉ đọc trang shop + vài sản phẩm → mỗi lượt được nhiều shop hơn (~24 trang/lượt).
// Đoán xưởng v2: 4 sản phẩm thuộc các loại khác nhau mỗi shop (đoán theo loại sản phẩm), nên bớt shop mỗi việc để thời gian tương đương.
/** max_reviews: review mới nhất Agent chép (có ngày) để ước số đơn theo tốc độ ra review và đọc lời chê. */
export const REVIEW_TASK = { shops_per_task: 6, max_listings: 4, max_reviews: 25, reread_days: 45 };

/**
 * Shop cần đọc trang: shop Etsy chưa loại / chưa là khách, đủ ngưỡng volume (hoặc chưa biết), sản phẩm không lệch hồ sơ,
 * lâu chưa đọc. Shop có mô tả nghi bị Agent tóm tắt được đọc lại MỘT lần (retry = true). Thứ tự: đọc lại, chưa đọc lần nào, điểm cao.
 */
export function shopsNeedingReviews(scored: Map<number, { per_day: number | null; fit: string; score: number; grade: Grade }>): Array<{ lead_id: number; shop: string; url: string; retry?: boolean }> {
  const p = getProfile();
  const rows = all<{ id: number; name: string; url: string | null; reviews_read_at: string | null; retry: number }>(
    `SELECT id, name, url, profile_read_at reviews_read_at, (capture_quality = 'suspect' AND capture_retry_at IS NULL) retry
       FROM lead_shops WHERE workspace_id = @w AND platform = 'etsy' AND name IS NOT NULL AND status NOT IN ('rejected', 'customer')
       AND (profile_read_at IS NULL OR profile_read_at < datetime('now', '-' || @d || ' days') OR (capture_quality = 'suspect' AND capture_retry_at IS NULL))`,
    { w: ws(), d: REVIEW_TASK.reread_days });
  return rows
    .filter((r) => {
      const s = scored.get(r.id);
      return !!s && ['hot', 'warm', 'later'].includes(s.grade) && s.fit !== 'low' && (s.per_day == null || s.per_day >= p.min_per_day);
    })
    .sort((a, b) => b.retry - a.retry || Number(!!a.reviews_read_at) - Number(!!b.reviews_read_at) || scored.get(b.id)!.score - scored.get(a.id)!.score)
    .slice(0, REVIEW_TASK.shops_per_task)
    .map((r) => ({ lead_id: r.id, shop: r.name, url: r.url ?? `https://www.etsy.com/shop/${r.name}`, ...(r.retry ? { retry: true } : {}) }));
}
