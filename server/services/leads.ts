import { readFileSync } from 'node:fs';
import path from 'node:path';
import { all, get, run, tx } from '../db.ts';
import { nowDb, parseJson } from '../util.ts';
import { baseGrade, getProfile, productMatches, reviewRuns, scoreLead, type FfmProfile } from './ffm.ts';
import { estimateVolume, ratioStats, reviewStatsFor, vitality, type VolShop, type Volume } from './volume.ts';
import { applyRules, type RuleFacts } from './leadRules.ts';
import { getSettings } from './settings.ts';
import { ws } from './workspace.ts';
import { dual, recordRead, snapshotToObs } from './obs.ts';

/**
 * Kiểm tra lead: shop Etsy của seller tiềm năng. Nguồn: Alura API (dữ liệu Etsy, trả theo credit).
 * Mỗi lần nguồn cập nhật một shop (as_of khác) là một bản số liệu, để tính số đơn/ngày đo thật giữa hai mốc.
 * Tên nguồn không hiện cho khách (giao diện chỉ ghi "dữ liệu Etsy").
 */

const BASE = 'https://api.alura.io/v1';

export function aluraKey(): string {
  const s = getSettings().alura_api_key?.trim();
  if (s) return s;
  try {
    const m = readFileSync(path.resolve('.env'), 'utf8').match(/^ALURA_API_KEY=(.+)$/m);
    return m?.[1].trim() ?? '';
  } catch { return ''; }
}
export const leadsReady = () => !!aluraKey();

/** Credit còn lại theo lần gọi gần nhất (Alura trả trong header). */
let credits: { remaining: number | null; at: string | null } = { remaining: null, at: null };
export const creditInfo = () => credits;

type AluraShop = {
  id?: string | number; name?: string; title?: string; url?: string; icon_url?: string; country?: string | null; opened_at?: string | null;
  category?: { name?: string; sub_category?: string } | null;
  catalog?: { active_listings?: number; digital_listings?: number; avg_price_usd?: number } | null;
  favorites?: number; reviews?: { count?: number; average?: number } | null;
  sales?: { lifetime?: number; est_monthly_avg?: number; est_last_month?: number; est_trend_3m?: number } | null;
  as_of?: string;
};

/**
 * Lỗi từ nguồn dữ liệu Etsy. `retryAfter` (giây) có khi nên thử lại sau (đang thu thập, giới hạn tốc độ / số shop mới trong ngày);
 * `fatal` khi hết lượt tháng (dừng mọi việc tự động); `notFound` khi shop không có / đã tắt theo dõi.
 */
export class AluraError extends Error {
  status = 502;
  code: string; retryAfter: number | null; fatal: boolean; notFound: boolean;
  constructor(msg: string, code = '', retryAfter: number | null = null, fatal = false, notFound = false) {
    super(msg);
    this.code = code; this.retryAfter = retryAfter; this.fatal = fatal; this.notFound = notFound;
  }
}

/** Ghi lượt tra vào sổ của workspace hiện tại. */
export function logCredits(kind: string, cost: number): void {
  if (cost > 0) run('INSERT INTO lead_credits(workspace_id, kind, credits) VALUES (@w, @k, @c)', { w: ws(), k: kind, c: cost });
}
/** Lượt đã dùng tháng này (tháng UTC, như nguồn tính) của workspace. */
export const monthSpent = (wsId = ws()) =>
  get<{ n: number }>("SELECT COALESCE(SUM(credits), 0) n FROM lead_credits WHERE workspace_id = @w AND at >= strftime('%Y-%m-01', 'now')", { w: wsId })!.n;

export async function alura<T>(p: string, params: Record<string, string | number | undefined> = {}, kind = 'other'): Promise<{ body: T; cost: number; pending: boolean; retryAfter: number | null }> {
  const key = aluraKey();
  if (!key) throw Object.assign(new Error('Chưa có khoá dữ liệu Etsy trong Cài đặt.'), { status: 400 });
  const u = new URL(BASE + p);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') u.searchParams.set(k, String(v));
  const res = await fetch(u, { headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' }, signal: AbortSignal.timeout(60_000) });
  const rem = res.headers.get('alura-credits-remaining');
  if (rem != null) credits = { remaining: Number(rem), at: nowDb() };
  const ra = Number(res.headers.get('retry-after'));
  const retryAfter = Number.isFinite(ra) && ra > 0 ? ra : null;
  const body = (await res.json().catch(() => ({}))) as T & { detail?: string; title?: string; code?: string; status?: string };
  const cost = Number(res.headers.get('alura-credits-cost') ?? 0) || 0;
  logCredits(kind, cost);
  if (!res.ok) {
    const code = String(body.code ?? '');
    if (res.status === 402 || code === 'credits_exhausted') throw new AluraError('Dữ liệu Etsy: đã hết lượt tra cứu tháng này.', code, null, true);
    if (res.status === 429) throw new AluraError(`Dữ liệu Etsy: tạm giới hạn (${code || 'rate_limited'}), sẽ thử lại sau.`, code, retryAfter ?? (/daily|fetch_limit/.test(code) ? 6 * 3600 : 120));
    if (res.status === 404) throw new AluraError(code === 'shop_opted_out' ? 'Shop đã tắt theo dõi dữ liệu.' : 'Không tìm thấy shop này.', code, null, false, true);
    if (res.status === 503) throw new AluraError('Dữ liệu Etsy tạm không lấy được, sẽ thử lại.', code, retryAfter ?? 600);
    throw new AluraError(`Dữ liệu Etsy: ${body.detail ?? body.title ?? `lỗi ${res.status}`}`, code);
  }
  return { body, cost, pending: res.status === 202 || body.status === 'pending', retryAfter };
}

/** Lưu (hoặc cập nhật) một shop vào workspace hiện tại, kèm một bản số liệu theo as_of. Trả id. */
export function saveShop(s: AluraShop, source: string): number | null {
  const ext = String(s.id ?? '').trim();
  if (!ext) return null;
  const v = {
    w: ws(), ext, name: s.name ?? null, title: s.title ?? null, url: s.url ?? (s.name ? `https://www.etsy.com/shop/${s.name}` : null), icon: s.icon_url ?? null,
    country: s.country || null, cat: s.category?.name ?? null, sub: s.category?.sub_category ?? null, opened: s.opened_at ?? null,
    listings: s.catalog?.active_listings ?? null, digital: s.catalog?.digital_listings ?? null, price: s.catalog?.avg_price_usd ?? null, fav: s.favorites ?? null,
    reviews: s.reviews?.count ?? null, rating: s.reviews?.average ?? null,
    sales: s.sales?.lifetime ?? null, monthly: s.sales?.est_monthly_avg ?? null, last: s.sales?.est_last_month ?? null, trend: s.sales?.est_trend_3m ?? null,
    asof: s.as_of ?? null, source, now: nowDb(),
  };
  run(`INSERT INTO lead_shops(workspace_id, platform, ext_id, name, title, url, icon_url, country, category, sub_category, opened_at, active_listings, digital_listings,
         avg_price_usd, favorites, reviews, rating, sales_lifetime, est_monthly, est_last_month, est_trend_3m, data_as_of, source, last_checked)
       VALUES (@w, 'etsy', @ext, @name, @title, @url, @icon, @country, @cat, @sub, @opened, @listings, @digital, @price, @fav, @reviews, @rating, @sales, @monthly, @last, @trend, @asof, @source, @now)
       ON CONFLICT(workspace_id, platform, ext_id) DO UPDATE SET
         name = COALESCE(excluded.name, name), title = COALESCE(excluded.title, title), url = COALESCE(excluded.url, url), icon_url = COALESCE(excluded.icon_url, icon_url),
         country = COALESCE(excluded.country, country), category = COALESCE(excluded.category, category), sub_category = COALESCE(excluded.sub_category, sub_category),
         opened_at = COALESCE(excluded.opened_at, opened_at), active_listings = COALESCE(excluded.active_listings, active_listings),
         digital_listings = COALESCE(excluded.digital_listings, digital_listings), avg_price_usd = COALESCE(excluded.avg_price_usd, avg_price_usd),
         favorites = COALESCE(excluded.favorites, favorites), rating = COALESCE(excluded.rating, rating),
         sales_lifetime = MAX(COALESCE(excluded.sales_lifetime, 0), COALESCE(sales_lifetime, 0)),
         reviews = MAX(COALESCE(excluded.reviews, 0), COALESCE(reviews, 0)),
         est_monthly = COALESCE(excluded.est_monthly, est_monthly), est_last_month = COALESCE(excluded.est_last_month, est_last_month),
         est_trend_3m = COALESCE(excluded.est_trend_3m, est_trend_3m),
         data_as_of = MAX(COALESCE(excluded.data_as_of, ''), COALESCE(data_as_of, '')), last_checked = excluded.last_checked`, v);
  const id = get<{ id: number }>("SELECT id FROM lead_shops WHERE workspace_id = @w AND platform = 'etsy' AND ext_id = @ext", { w: v.w, ext })!.id;
  // Nền móng: một lần nguồn dữ liệu trả số liệu = một lần đọc; số đo thời điểm as_of (lúc nguồn đo), số "ước tính" ghi rõ là ước tính.
  if (v.asof) dual('data source obs', () => {
    const readId = recordRead({ entity_type: 'shop', entity_id: id, source_type: 'data_source', url: v.url, status: 'ok' });
    snapshotToObs(id, { as_of: `${String(v.asof).slice(0, 13)}:00:00Z`, sales_lifetime: v.sales, reviews: v.reviews, est_monthly: v.monthly, est_last_month: v.last, active_listings: v.listings, rating: v.rating }, null, { readId });
  });
  // Nguồn có thể trả hai bản gần như cùng giờ nhưng số khác nhau (bản tìm kiếm và bản chi tiết): gộp theo giờ, giữ số lớn hơn
  // (tổng đã bán chỉ tăng). Thứ tự thời gian lấy theo as_of làm tròn giờ.
  if (v.asof && v.sales != null) {
    const hour = `${String(v.asof).slice(0, 13)}:00:00Z`;
    run(`INSERT INTO lead_snapshots(shop_id, as_of, sales_lifetime, reviews, est_monthly, active_listings) VALUES (@id, @asof, @sales, @reviews, @monthly, @listings)
         ON CONFLICT(shop_id, as_of) DO UPDATE SET sales_lifetime = MAX(sales_lifetime, excluded.sales_lifetime), reviews = MAX(COALESCE(reviews, 0), COALESCE(excluded.reviews, 0)),
           est_monthly = COALESCE(excluded.est_monthly, est_monthly), active_listings = COALESCE(excluded.active_listings, active_listings)`,
      { id, asof: hour, sales: v.sales, reviews: v.reviews, monthly: v.monthly, listings: v.listings });
  }
  return id;
}

export type SearchInput = { q?: string; min_per_day?: number; country?: string; sort?: string; category?: string; source?: string; kind?: string };

/** Tìm shop theo từ khoá + ngưỡng đơn/ngày (ước tính). Mỗi trang 25 shop, tốn 10 lượt; không có kết quả thì không tốn. */
export async function searchShops(inp: SearchInput): Promise<{ found: number; added: number; total: number | null; cost: number }> {
  const q = String(inp.q ?? '').trim().slice(0, 80);
  if (!q) throw Object.assign(new Error('Nhập từ khoá ngành hàng, vd "personalized gift".'), { status: 400 });
  const minDay = Math.max(0, Math.floor(Number(inp.min_per_day) || 0));
  const params = {
    q, limit: 25,
    est_monthly_sales_min: minDay ? minDay * 30 : undefined,
    country: inp.country ? String(inp.country).toUpperCase().slice(0, 2) : undefined,
    category: inp.category || undefined,
    sort: ['est_monthly_sales', 'sales', 'reviews', 'newest', 'relevance'].includes(String(inp.sort)) ? String(inp.sort) : 'est_monthly_sales',
    order: 'desc',
  };
  const { body, cost } = await alura<{ data?: AluraShop[]; total?: { value?: number } }>('/research/shops', params, inp.kind ?? 'search');
  const rows = body.data ?? [];
  let added = 0;
  tx(() => {
    for (const s of rows) {
      const existed = get("SELECT 1 FROM lead_shops WHERE workspace_id = @w AND platform = 'etsy' AND ext_id = @e", { w: ws(), e: String(s.id ?? '') });
      saveShop(s, inp.source ?? `Tìm: ${q}`);
      if (!existed) added++;
    }
  });
  run('INSERT INTO lead_searches(workspace_id, query, params, results, credits) VALUES (@w, @q, @p, @n, @c)', { w: ws(), q, p: JSON.stringify(params), n: rows.length, c: cost });
  return { found: rows.length, added, total: body.total?.value ?? null, cost };
}

/** Chuẩn hoá đầu vào thành link tra cứu: link shop, link sản phẩm, hoặc tên shop trần. null nếu không nhận ra. */
export function etsyTarget(input: string): { url: string; name: string | null } | null {
  const u = String(input ?? '').trim().replace(/^["']|["']$/g, '');
  const shop = u.match(/etsy\.com\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?shop\/([A-Za-z0-9]+)/i)?.[1];
  if (shop) return { url: `https://www.etsy.com/shop/${shop}`, name: shop };
  const listing = u.match(/etsy\.com\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?listing\/(\d+)/i)?.[1];
  if (listing) return { url: `https://www.etsy.com/listing/${listing}`, name: null };
  const sub = u.match(/^(?:https?:\/\/)?([A-Za-z0-9]+)\.etsy\.com/i)?.[1];
  if (sub && !/^www$/i.test(sub)) return { url: `https://www.etsy.com/shop/${sub}`, name: sub };
  if (/^[A-Za-z0-9]{3,40}$/.test(u)) return { url: `https://www.etsy.com/shop/${u}`, name: u };
  return null;
}

/** Nguồn đang thu thập shop này lần đầu: thử lại sau `retryAfter` giây. */
export class PendingError extends AluraError {
  constructor(retryAfter: number | null) { super('Nguồn đang thu thập shop này, sẽ thử lại.', 'pending', retryAfter ?? 120); }
}

/** Thêm hoặc cập nhật một shop theo link Etsy (1 lượt). */
export async function lookupShop(url: string, source = 'Thêm tay', kind = 'lookup'): Promise<number> {
  const t = etsyTarget(url);
  if (!t) throw Object.assign(new Error('Dán link shop Etsy dạng https://www.etsy.com/shop/TenShop'), { status: 400 });
  const { body, pending, retryAfter } = await alura<{ shop?: AluraShop; product?: { shop?: AluraShop } }>('/research/lookup', { url: t.url }, kind);
  if (pending && !body.shop?.id && !body.product?.shop) throw new PendingError(retryAfter);
  // Link sản phẩm: nguồn trả sản phẩm kèm shop rút gọn → tra tiếp shop đó (thêm 1 lượt) để có số liệu đầy đủ.
  if (!body.shop?.id && body.product?.shop?.name) return lookupShop(`https://www.etsy.com/shop/${body.product.shop.name}`, source, kind);
  if (!body.shop?.id) throw new AluraError('Không tìm thấy shop này.', 'not_found', null, false, true);
  const id = saveShop(body.shop, source)!;
  if (body.shop.as_of) run('UPDATE lead_shops SET last_checked = @now WHERE id = @id', { now: nowDb(), id });
  return id;
}

/** Cập nhật lại shop đã có (1 lượt). Số liệu quá cũ thì nguồn tự xếp hàng cập nhật, lần sau gọi sẽ mới hơn. */
export async function refreshShop(id: number): Promise<void> {
  const s = get<{ name: string | null; url: string | null }>('SELECT name, url FROM lead_shops WHERE id = @id AND workspace_id = @w', { id, w: ws() });
  if (!s) throw Object.assign(new Error('Không có shop này'), { status: 404 });
  await lookupShop(s.url ?? s.name ?? '', 'Cập nhật', 'refresh');
}

// ---------- chấm điểm ----------

/** Hạng theo ngưỡng volume trong hồ sơ xưởng: A từ bậc lớn, B từ bậc vừa, C còn lại. */
export const tiersOf = (p: FfmProfile = getProfile()) => ({ A: p.big_per_day, B: p.mid_per_day, min: p.min_per_day });

export type LeadScore = {
  per_day: number | null; per_day_kind: 'observed' | 'estimated' | 'unknown'; observed_days: number | null;
  tier: 'A' | 'B' | 'C' | 'unknown'; fit: 'high' | 'partial' | 'low';
};

type ShopRow = { id: number; name: string | null; title: string | null; category: string | null; sub_category: string | null; active_listings: number | null; digital_listings: number | null; est_monthly: number | null; est_last_month: number | null };

export function scoreShop(s: ShopRow & Partial<VolShop>, snaps: Array<{ as_of: string; sales_lifetime: number | null }>, p: FfmProfile = getProfile(), vol?: Volume): LeadScore {
  // Quy mô đa nguồn (đo thật > tháng trước > theo review > TB cả đời), xem services/volume.ts.
  const v = vol ?? estimateVolume({ id: s.id, sales_lifetime: s.sales_lifetime ?? null, reviews: s.reviews ?? null, est_monthly: s.est_monthly, est_last_month: s.est_last_month,
    est_trend_3m: s.est_trend_3m ?? null, opened_at: s.opened_at ?? null, active_listings: s.active_listings, digital_listings: s.digital_listings }, snaps, {}, ratioStats([]), p.method_factor);
  const per_day = v.per_day;
  const kind: LeadScore['per_day_kind'] = v.method === 'observed' ? 'observed' : per_day != null ? 'estimated' : 'unknown';
  const observed_days = v.observed_days;
  const T = tiersOf(p);
  const tier = per_day == null ? 'unknown' : per_day >= T.A ? 'A' : per_day >= T.B ? 'B' : 'C';
  const digitalShare = s.active_listings ? (s.digital_listings ?? 0) / s.active_listings : 0;
  // Theo sản phẩm xưởng khai trong hồ sơ. Chủ yếu bán file số: thấp. Hồ sơ chưa chọn sản phẩm: "một phần".
  const matched = productMatches(p, s);
  let fit: LeadScore['fit'] = 'partial';
  if (digitalShare > 0.5 || (p.products.length && !matched.length)) fit = 'low';
  else if (matched.length) fit = 'high';
  return { per_day, per_day_kind: kind, observed_days, tier, fit };
}

type LeadShopRow = ShopRow & {
  workspace_id: number; platform: string; ext_id: string; url: string | null; icon_url: string | null; country: string | null; opened_at: string | null;
  avg_price_usd: number | null; favorites: number | null; reviews: number | null; rating: number | null; sales_lifetime: number | null;
  est_trend_3m: number | null; data_as_of: string | null; status: string; note: string | null; source: string | null; first_seen: string; last_checked: string | null;
  contact_name: string | null; contact_url: string | null; pain: string | null; pain_text: string | null; comment_id: number | null;
  owner_name: string | null; links: string | null; reviews_read_at: string | null; profile_read_at: string | null;
  supplier_guess: string | null; supplier_guess_at: string | null; supplier_confirmed: string | null; assignee: string | null;
  next_action_at: string | null; last_contact_at: string | null; group_name: string | null; contact_email: string | null; contact_phone: string | null;
  production_mode: string | null; seller_id: number | null;
};

export type SellerInfo = { id: number; name: string; shops: number; per_day: number | null; known: number };

/**
 * Chấm mọi shop của workspace (tính quy mô đa nguồn cho cả workspace để có tỉ lệ review/đơn và tổng seller),
 * rồi lọc theo `where`. `opts.profile` để chạy thử luật/hệ số chưa lưu.
 */
export function scoredShops(where = '1=1', params: Record<string, unknown> = {}, opts: { profile?: FfmProfile } = {}) {
  const p = opts.profile ?? getProfile();
  const w = ws();
  const allRows = all<LeadShopRow>('SELECT * FROM lead_shops WHERE workspace_id = @w', { w });
  const wanted = where === '1=1' ? null : new Set(all<{ id: number }>(`SELECT id FROM lead_shops WHERE workspace_id = @w AND ${where}`, { ...params, w }).map((x) => x.id));
  const snaps = all<{ shop_id: number; as_of: string; sales_lifetime: number | null }>(
    'SELECT shop_id, as_of, sales_lifetime FROM lead_snapshots WHERE shop_id IN (SELECT id FROM lead_shops WHERE workspace_id = @w)', { w });
  const by = new Map<number, typeof snaps>();
  for (const x of snaps) by.set(x.shop_id, [...(by.get(x.shop_id) ?? []), x]);
  const runs = reviewRuns();
  const switches = new Map(all<{ shop_id: number; n: number }>(
    "SELECT shop_id, COUNT(*) n FROM lead_evidence WHERE kind = 'switch' AND seen_at >= datetime('now', '-90 days') AND shop_id IN (SELECT id FROM lead_shops WHERE workspace_id = @w) GROUP BY shop_id", { w }).map((x) => [x.shop_id, x.n]));
  // Sales đã xác nhận thì theo xác nhận: "Tự sản xuất" → tự làm, tên xưởng khác → thuê xưởng.
  const modeOf = (r: LeadShopRow) => r.supplier_confirmed ? (/^tự sản xuất$/i.test(r.supplier_confirmed.trim()) ? 'self' : 'outsourced') : r.production_mode;
  const rstats = reviewStatsFor(allRows.map((r) => r.id));
  const ratios = ratioStats(allRows.map((r) => ({ ...r, production_mode: modeOf(r) })));
  const vols = new Map(allRows.map((r) => [r.id, estimateVolume({ ...r, production_mode: modeOf(r) }, by.get(r.id) ?? [], rstats.get(r.id) ?? {}, ratios, p.method_factor)]));
  // Tổng của seller (chỉ cộng shop đã biết số đơn).
  const sellerNames = new Map(all<{ id: number; name: string }>('SELECT id, name FROM lead_sellers WHERE workspace_id = @w', { w }).map((x) => [x.id, x.name]));
  const sellers = new Map<number, SellerInfo>();
  for (const r of allRows) {
    if (!r.seller_id || !sellerNames.has(r.seller_id)) continue;
    const cur = sellers.get(r.seller_id) ?? { id: r.seller_id, name: sellerNames.get(r.seller_id)!, shops: 0, per_day: null, known: 0 };
    cur.shops++;
    const v = vols.get(r.id)?.per_day;
    if (v != null) { cur.per_day = Math.round(((cur.per_day ?? 0) + v) * 10) / 10; cur.known++; }
    sellers.set(r.seller_id, cur);
  }
  const rows = wanted ? allRows.filter((r) => wanted.has(r.id)) : allRows;
  return rows.map((r) => {
    const mode = modeOf(r);
    const vol = vols.get(r.id)!;
    const base = scoreShop(r, by.get(r.id) ?? [], p, vol);
    if (mode === 'digital') base.fit = 'low';
    const rs = rstats.get(r.id);
    const vit = vitality(vol, r.est_trend_3m, rs?.newest);
    const seller = r.seller_id ? sellers.get(r.seller_id) ?? null : null;
    const myRuns = runs.get(r.id) ?? [];
    const sc = scoreLead(p, { ...r, production_mode: mode, switch_n: switches.get(r.id) ?? 0 }, base.per_day, myRuns, { vol, vit, seller });
    const g = parseJson<{ top?: Array<{ name: string; p: number }>; place?: string | null; evidence_n?: number; mode?: string | null } | null>(r.supplier_guess, null);
    const supplier = r.supplier_confirmed ? { name: r.supplier_confirmed, p: 1, confirmed: true, place: g?.place ?? null }
      : g?.mode === 'digital' ? { name: 'Bán file số', p: 0, confirmed: false, place: null }
      : g?.top?.[0] && g.top[0].p >= 0.3 ? { name: g.top[0].name, p: g.top[0].p, confirmed: false, place: g.place ?? null } : g?.place ? { name: null, p: 0, confirmed: false, place: g.place } : null;
    // Luật riêng của xưởng (thiếu dữ liệu thì không khớp).
    const last = [...myRuns].sort((a, b) => a.read_at.localeCompare(b.read_at)).pop();
    const opened = r.opened_at ? Date.parse(r.opened_at) : NaN;
    const facts: RuleFacts = {
      per_day: vol.per_day, seller_per_day: seller?.per_day ?? null, shops_in_seller: seller?.shops ?? 1,
      volume_conf: vol.confidence ?? 'none', vitality: vit.level, momentum: vol.momentum == null ? null : Math.round(vol.momentum * 100),
      trend_3m: r.est_trend_3m == null ? null : Math.round(r.est_trend_3m * 100), active_listings: r.active_listings, reviews: r.reviews, rating: r.rating,
      shop_age_years: Number.isFinite(opened) ? Math.floor((Date.now() - opened) / (365.25 * 86_400_000)) : null, last_review_days: vit.last_review_days,
      pain_pct: last && last.n >= 10 ? Math.round((((last.est_pain ?? last.pain_n) / last.n) * 1000)) / 10 : null,
      fit_score: sc.fit_score, intent_score: sc.intent_score, production_mode: mode ?? 'unknown', country: r.country,
      supplier: supplier?.name ?? null, text: [r.name, r.title, r.category, r.sub_category].filter(Boolean).join(' ') || null,
    };
    const ru = applyRules(p.rules, facts);
    let fit = sc.fit_score, grade = sc.grade, excluded = sc.excluded_reason ?? null;
    if (ru.points && fit != null) {
      fit = Math.max(0, Math.min(100, fit + ru.points));
      if (grade === 'hot' || grade === 'warm' || grade === 'later') grade = baseGrade(fit, sc.intent_score ?? 0);
    }
    if (ru.veto && grade !== 'customer') { grade = 'excluded'; excluded = `Luật: ${ru.veto.label}`; }
    return {
      ...r, production_mode: mode, links: parseJson<string[]>(r.links, []), snapshots: (by.get(r.id) ?? []).length, ...base,
      score: fit ?? 0, fit_score: fit, intent_score: sc.intent_score, coverage: sc.coverage, grade, score_parts: sc.parts, fit_products: sc.fit_products,
      excluded_reason: grade === 'excluded' ? excluded : null,
      supplier_guess: undefined, supplier,
      volume: vol, vitality: vit, seller, rule_hits: ru.hits, tags: ru.flags,
    };
  });
}

/** Điểm gọn của các shop trong workspace (để chọn shop cần đọc review). */
export function scoreMap() {
  return new Map(scoredShops().map((s) => [s.id, { per_day: s.per_day, fit: s.fit, score: s.score, grade: s.grade }]));
}
