import { all } from '../db.ts';

/**
 * Quy mô đa nguồn: ước số đơn/ngày bằng nhiều cách, kiểm chéo, chọn số chính kèm độ tin.
 * - observed: tổng đã bán tăng giữa 2 bản số liệu (nguồn dữ liệu hoặc Agent/Sales chép số "Sales" trên trang shop).
 * - last_month: số đơn tháng trước của nguồn dữ liệu.
 * - reviews: tốc độ ra review ÷ tỉ lệ review trên đơn.
 * - lifetime: trung bình cả đời shop (tổng đã bán ÷ số ngày mở shop). Shop đang giảm sẽ bị thổi phồng: chỉ dùng khi không còn gì khác.
 */

export type VolMethod = 'observed' | 'last_month' | 'reviews' | 'lifetime';
export type Confidence = 'high' | 'medium' | 'low';
export const VOL_LABEL: Record<VolMethod, string> = { observed: 'Đo thật', last_month: 'Tháng trước', reviews: 'Theo review', lifetime: 'TB cả đời' };
export const CONF_LABEL: Record<Confidence | 'none', string> = { high: 'cao', medium: 'vừa', low: 'thấp', none: 'chưa có' };

export type VolEstimate = { key: VolMethod; label: string; per_day: number; range: [number, number] | null; confidence: Confidence; detail: string; rank: number };
export type Volume = {
  per_day: number | null; method: VolMethod | null; confidence: Confidence | null; range: [number, number] | null;
  methods: VolEstimate[]; agree: boolean | null; note: string | null;
  /** Số chính (không tính TB cả đời) ÷ TB cả đời: >1 đang bán nhiều hơn trước. */
  momentum: number | null;
  lifetime_per_day: number | null;
  observed_days: number | null;
};

export type Vitality = { level: 'active' | 'slowing' | 'inactive' | 'unknown'; reasons: string[]; last_review_days: number | null };
export const VITALITY_LABEL: Record<Vitality['level'], string> = { active: 'Đang chạy', slowing: 'Chậm lại', inactive: 'Gần như dừng', unknown: 'Chưa rõ' };

export type MethodFactor = { last_month: number; reviews: number; lifetime: number };
export const DEFAULT_FACTOR: MethodFactor = { last_month: 1, reviews: 1, lifetime: 1 };

export type VolShop = {
  id: number; sales_lifetime: number | null; reviews: number | null; est_monthly: number | null; est_last_month: number | null;
  est_trend_3m: number | null; opened_at: string | null; active_listings: number | null; digital_listings: number | null; production_mode?: string | null;
};
export type Snap = { as_of: string; sales_lifetime: number | null };
export type ReviewStats = {
  /** Lần đọc cả cửa sổ gần nhất qua nguồn dữ liệu (tổng review trong N ngày). */
  window?: { n: number; days: number; read_at: string } | null;
  /** Ngày các review Agent chép (mẫu review mới nhất). */
  sample_dates?: string[];
  /** Ngày review mới nhất đã thấy (mọi nguồn). */
  newest?: string | null;
};
/** Tỉ lệ review trên đơn của các shop hàng in trong workspace (để ước shop chưa có tỉ lệ riêng). */
export type RatioStats = { median: number; p25: number; p75: number; n: number; source: 'workspace' | 'default' };

const DAY = 86_400_000;
const DEFAULT_RATIO = 0.18;
const round = (x: number) => (x >= 10 ? Math.round(x) : Math.round(x * 10) / 10);
const pct = (x: number) => `${Math.round(x * 100)}%`;
const quant = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b);
  const i = (s.length - 1) * q;
  const lo = Math.floor(i), hi = Math.ceil(i);
  return s[lo] + (s[hi] - s[lo]) * (i - lo);
};

const isPhysical = (s: VolShop) => s.production_mode !== 'digital' && !(s.active_listings && (s.digital_listings ?? 0) / s.active_listings > 0.5);
/** Tỉ lệ riêng của shop: cần đủ lớn để không nhiễu. */
const ownRatio = (s: VolShop) => (s.sales_lifetime && s.sales_lifetime >= 500 && s.reviews != null && s.reviews > 0 ? s.reviews / s.sales_lifetime : null);

export function ratioStats(shops: VolShop[]): RatioStats {
  const rs = shops.filter(isPhysical).map(ownRatio).filter((x): x is number => x != null && x > 0.01 && x < 0.8);
  if (rs.length < 3) return { median: DEFAULT_RATIO, p25: DEFAULT_RATIO * 0.7, p75: DEFAULT_RATIO * 1.4, n: rs.length, source: 'default' };
  return { median: quant(rs, 0.5), p25: quant(rs, 0.25), p75: quant(rs, 0.75), n: rs.length, source: 'workspace' };
}

const down = (c: Confidence): Confidence => (c === 'high' ? 'medium' : 'low');
const up = (c: Confidence): Confidence => (c === 'low' ? 'medium' : 'high');

export function estimateVolume(s: VolShop, snaps: Snap[], rv: ReviewStats, ratios: RatioStats, factor: MethodFactor = DEFAULT_FACTOR, now = Date.now()): Volume {
  const out: VolEstimate[] = [];
  let observedDays: number | null = null;

  // 1. Đo thật: bản mới nhất so với bản cũ nhất trong 90 ngày trước đó (cách ≥2 ngày).
  const ok = snaps.filter((x) => x.sales_lifetime != null && Number.isFinite(Date.parse(x.as_of))).sort((a, b) => a.as_of.localeCompare(b.as_of));
  if (ok.length >= 2) {
    const b = ok[ok.length - 1];
    const tb = Date.parse(b.as_of);
    const a = ok.find((x) => Date.parse(x.as_of) >= tb - 90 * DAY && Date.parse(x.as_of) <= tb - 2 * DAY);
    if (a && b.sales_lifetime! >= a.sales_lifetime!) {
      const d = (tb - Date.parse(a.as_of)) / DAY;
      observedDays = Math.round(d * 10) / 10;
      const v = (b.sales_lifetime! - a.sales_lifetime!) / d;
      out.push({ key: 'observed', label: VOL_LABEL.observed, per_day: round(v), range: null, confidence: 'high', rank: 0,
        detail: `Tổng đã bán tăng ${(b.sales_lifetime! - a.sales_lifetime!).toLocaleString('vi-VN')} trong ${observedDays} ngày` });
    }
  }
  // 2. Tháng trước (nguồn dữ liệu).
  if (s.est_last_month != null) {
    const v = (s.est_last_month / 30) * factor.last_month;
    out.push({ key: 'last_month', label: VOL_LABEL.last_month, per_day: round(v), range: null, confidence: 'medium', rank: 1,
      detail: `${s.est_last_month.toLocaleString('vi-VN')} đơn tháng trước (nguồn dữ liệu)${factor.last_month !== 1 ? ` × hệ số ${factor.last_month}` : ''}` });
  }
  // 3. Theo review.
  const own = ownRatio(s);
  const ratio = own ?? ratios.median;
  const ratioWhy = own ? `tỉ lệ review/đơn của chính shop ${pct(own)}` : ratios.source === 'workspace' ? `tỉ lệ review/đơn trung vị ${ratios.n} shop ${pct(ratios.median)}` : `tỉ lệ review/đơn mặc định ${pct(DEFAULT_RATIO)}`;
  // Khoảng: shop có tỉ lệ riêng thì ±25%, không thì theo tứ phân vị của workspace.
  const lo = own ? own * 1.25 : ratios.p75, hi = own ? own * 0.75 : ratios.p25;
  let perDayReviews: number | null = null, revWhy = '', revConf: Confidence = 'low';
  if (rv.window && rv.window.n > 0 && rv.window.days > 0) {
    perDayReviews = rv.window.n / rv.window.days;
    revWhy = `${rv.window.n.toLocaleString('vi-VN')} review trong ${rv.window.days} ngày`;
    revConf = 'medium';
  } else if (rv.sample_dates && rv.sample_dates.length >= 10) {
    const ts = rv.sample_dates.map((d) => Date.parse(d)).filter(Number.isFinite).sort((a, b) => a - b);
    const span = ts.length ? (ts[ts.length - 1] - ts[0]) / DAY : 0;
    if (ts.length >= 10 && span >= 3) {
      perDayReviews = (ts.length - 1) / span;
      revWhy = `${ts.length} review mới nhất trải ${Math.round(span)} ngày`;
    }
  }
  if (perDayReviews != null) {
    const f = factor.reviews;
    out.push({ key: 'reviews', label: VOL_LABEL.reviews, per_day: round((perDayReviews / ratio) * f), range: [round((perDayReviews / lo) * f), round((perDayReviews / hi) * f)],
      confidence: revConf, rank: revConf === 'medium' ? 2 : 3, detail: `${revWhy} ÷ ${ratioWhy}${f !== 1 ? ` × hệ số ${f}` : ''}` });
  }
  // 4. Trung bình cả đời.
  let lifetime: number | null = null;
  const opened = s.opened_at ? Date.parse(s.opened_at) : NaN;
  if (s.sales_lifetime != null && Number.isFinite(opened) && now - opened > 30 * DAY) {
    lifetime = s.sales_lifetime / ((now - opened) / DAY);
    out.push({ key: 'lifetime', label: VOL_LABEL.lifetime, per_day: round(lifetime * factor.lifetime), range: null, confidence: 'low', rank: 4,
      detail: `${s.sales_lifetime.toLocaleString('vi-VN')} đơn ÷ ${Math.round((now - opened) / DAY).toLocaleString('vi-VN')} ngày mở shop` });
  } else if (s.est_monthly != null) {
    lifetime = s.est_monthly / 30;
    out.push({ key: 'lifetime', label: VOL_LABEL.lifetime, per_day: round(lifetime * factor.lifetime), range: null, confidence: 'low', rank: 4,
      detail: `trung bình ${s.est_monthly.toLocaleString('vi-VN')} đơn/tháng cả đời shop (nguồn dữ liệu)` });
  }

  out.sort((a, b) => a.rank - b.rank);
  const main = out[0];
  if (!main) return { per_day: null, method: null, confidence: null, range: null, methods: [], agree: null, note: null, momentum: null, lifetime_per_day: null, observed_days: null };

  // Kiểm chéo giữa các cách đo không phải TB cả đời.
  const cross = out.filter((x) => x.key !== 'lifetime');
  let conf = main.confidence;
  let agree: boolean | null = null, note: string | null = null;
  if (cross.length >= 2 && main.key !== 'lifetime') {
    const others = cross.filter((x) => x !== main && x.per_day > 0);
    const ratiosTo = others.map((x) => Math.max(main.per_day, x.per_day) / Math.max(0.1, Math.min(main.per_day, x.per_day)));
    if (ratiosTo.some((r) => r > 2.5)) {
      agree = false; conf = down(conf);
      const worst = others[ratiosTo.indexOf(Math.max(...ratiosTo))];
      note = `${main.label} (${main.per_day}) lệch ${worst.label} (${worst.per_day}) hơn 2,5 lần: cần đo thêm`;
    } else if (ratiosTo.length && ratiosTo.every((r) => r <= 2)) {
      agree = true; conf = up(conf);
      note = `${cross.length} cách đo khớp nhau`;
    }
  }
  const momentum = lifetime && lifetime > 0 && main.key !== 'lifetime' ? main.per_day / lifetime : null;
  return {
    per_day: main.per_day, method: main.key, confidence: conf, range: main.range, methods: out, agree,
    note: main.key === 'lifetime' ? 'Chỉ biết trung bình cả đời shop: shop đang giảm sẽ bị thổi phồng' : note,
    momentum: momentum == null ? null : Math.round(momentum * 100) / 100, lifetime_per_day: lifetime == null ? null : round(lifetime), observed_days: main.key === 'observed' ? observedDays : null,
  };
}

/** Sức sống: còn bán đều không. Thiếu dấu vết thì "Chưa rõ", không suy là đã dừng. */
export function vitality(v: Volume, trend3m: number | null, newestReview: string | null | undefined, now = Date.now()): Vitality {
  const reasons: string[] = [];
  const lastDays = newestReview && Number.isFinite(Date.parse(newestReview)) ? Math.max(0, Math.floor((now - Date.parse(newestReview)) / DAY)) : null;
  let dead = false, slow = false, live = false;
  if (v.method === 'observed' && v.per_day === 0 && (v.observed_days ?? 0) >= 7) { dead = true; reasons.push(`không bán thêm đơn nào trong ${v.observed_days} ngày`); }
  if (lastDays != null) {
    if (lastDays > 90) { dead = true; reasons.push(`review mới nhất cách đây ${lastDays} ngày`); }
    else if (lastDays > 45) { slow = true; reasons.push(`review mới nhất cách đây ${lastDays} ngày`); }
    else if (lastDays <= 30) { live = true; reasons.push(`có review ${lastDays === 0 ? 'hôm nay' : `${lastDays} ngày trước`}`); }
  }
  if (v.momentum != null) {
    if (v.momentum < 0.5) { slow = true; reasons.push(`đang bán ${pct(v.momentum)} mức trung bình cả đời`); }
    else if (v.momentum >= 0.8) { live = true; reasons.push(`đang bán ${pct(v.momentum)} mức trung bình cả đời`); }
  }
  if (trend3m != null && trend3m <= -0.2) { slow = true; reasons.push(`3 tháng ${Math.round(trend3m * 100)}%`); }
  if (v.method === 'observed' && (v.per_day ?? 0) > 0) { live = true; if (!reasons.length) reasons.push('đo thật vẫn đang bán'); }
  const level: Vitality['level'] = dead ? 'inactive' : slow ? 'slowing' : live ? 'active' : 'unknown';
  return { level, reasons, last_review_days: lastDays };
}

/** Dấu vết review của các shop trong workspace (một lần truy vấn). */
export function reviewStatsFor(shopIds: number[]): Map<number, ReviewStats> {
  const m = new Map<number, ReviewStats>();
  if (!shopIds.length) return m;
  const ids = shopIds.join(',');
  for (const r of all<{ shop_id: number; n: number; days: number; read_at: string }>(
    `SELECT shop_id, n, window_days days, read_at FROM lead_review_runs WHERE method = 'window' AND window_days > 0 AND shop_id IN (${ids}) ORDER BY read_at`)) {
    m.set(r.shop_id, { ...(m.get(r.shop_id) ?? {}), window: { n: r.n, days: r.days, read_at: r.read_at } });
  }
  // Mẫu review Agent chép: lấy 60 review mới nhất mỗi shop.
  for (const r of all<{ shop_id: number; reviewed_at: string }>(
    `SELECT shop_id, reviewed_at FROM (SELECT shop_id, reviewed_at, ROW_NUMBER() OVER (PARTITION BY shop_id ORDER BY reviewed_at DESC) rn
       FROM lead_reviews WHERE src = 'agent' AND reviewed_at IS NOT NULL AND shop_id IN (${ids})) WHERE rn <= 60`)) {
    const cur = m.get(r.shop_id) ?? {};
    m.set(r.shop_id, { ...cur, sample_dates: [...(cur.sample_dates ?? []), r.reviewed_at] });
  }
  for (const r of all<{ shop_id: number; d: string }>(`SELECT shop_id, MAX(reviewed_at) d FROM lead_reviews WHERE reviewed_at IS NOT NULL AND shop_id IN (${ids}) GROUP BY shop_id`)) {
    m.set(r.shop_id, { ...(m.get(r.shop_id) ?? {}), newest: r.d });
  }
  return m;
}

/** Tách số trên đầu trang shop Etsy: "4.9 (147,251)", "842,668 sales", "12 years on Etsy" / "On Etsy since 2014". */
export function parseShopHeader(raw: string): { sales: number | null; reviews: number | null; years: number | null } {
  const t = String(raw ?? '').replace(/ /g, ' ');
  const n = (x: string | undefined) => {
    if (!x) return null;
    const m = x.trim().toLowerCase().match(/^([\d.,]+)\s*(k|m)?$/);
    if (!m) return null;
    const mult = m[2] === 'k' ? 1e3 : m[2] === 'm' ? 1e6 : 1;
    const v = mult > 1 ? Number(m[1].replace(/,/g, '.')) : Number(m[1].replace(/[.,]/g, ''));
    return Number.isFinite(v) ? Math.round(v * mult) : null;
  };
  const sales = n(t.match(/([\d][\d.,]*\s*[km]?)\s+sales\b/i)?.[1]);
  const reviews = n(t.match(/\(([\d][\d.,]*\s*[km]?)\)/i)?.[1]) ?? n(t.match(/([\d][\d.,]*\s*[km]?)\s+reviews?\b/i)?.[1]);
  const y1 = t.match(/(\d{1,2})\s+years?\s+on\s+etsy/i)?.[1];
  const y2 = t.match(/on etsy since\s+(\d{4})/i)?.[1];
  const years = y1 ? Number(y1) : y2 ? Math.max(0, new Date().getFullYear() - Number(y2)) : null;
  return { sales, reviews, years };
}
