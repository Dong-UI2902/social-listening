import { createHash } from 'node:crypto';
import { all, get, run, tx } from '../db.ts';
import { nowDb, parseJson, toDbTime } from '../util.ts';
import { PRODUCTS } from './ffm.ts';

/**
 * Lớp quan sát (docs/thiet-ke-nen-mong-ffm.md, mục 4): mỗi dữ kiện là một dòng chỉ thêm, có nguồn, thời điểm, lần đọc.
 * - Lần đọc thất bại ghi ở lead_reads và KHÔNG tạo quan sát (không có dữ liệu ≠ không có hoạt động).
 * - Quan sát trùng (cùng đối tượng, tín hiệu, giá trị, nguồn, ngày) bị bỏ qua nhờ dedupe_key theo workspace.
 * - workspace_id luôn lấy từ chính đối tượng (shop), không từ ngữ cảnh gọi, để không ghi nhầm khách.
 */

export const OBS_RULE_VERSION = 'obs-1';

/** Ghi song song: lỗi ở lớp mới chỉ ghi log, không làm hỏng luồng cũ đang chạy. */
export function dual<T>(what: string, fn: () => T): T | null {
  try {
    return fn();
  } catch (e) {
    console.error(`[nền móng] ghi song song lỗi (${what}):`, (e as Error).message);
    return null;
  }
}

/** Từ điển tín hiệu. Thêm tín hiệu mới chỉ cần thêm vào đây. */
export const SIGNALS = {
  // Volume
  sales_total: { group: 'volume', unit: 'sales', label: 'Tổng sales' },
  review_count: { group: 'volume', unit: 'reviews', label: 'Tổng review' },
  rating: { group: 'volume', unit: 'stars', label: 'Điểm sao' },
  active_listings: { group: 'volume', unit: 'listings', label: 'Số listing đang bán' },
  est_monthly: { group: 'volume', unit: 'sales/month', label: 'Ước tính đơn/tháng (TB)' },
  est_last_month: { group: 'volume', unit: 'sales/month', label: 'Ước tính đơn tháng trước' },
  review_window: { group: 'volume', unit: 'reviews', label: 'Review đọc được trong khung' },
  // Vận hành
  ships_from: { group: 'ops', unit: null, label: 'Nơi gửi hàng' },
  shop_location: { group: 'ops', unit: null, label: 'Vị trí shop' },
  delivery_window: { group: 'ops', unit: null, label: 'Đặt → nhận' },
  processing_days: { group: 'ops', unit: null, label: 'Thời gian xử lý' },
  production_partner: { group: 'ops', unit: null, label: 'Đối tác sản xuất tự khai' },
  gpsr_manufacturer: { group: 'ops', unit: null, label: 'Nhà sản xuất (GPSR)' },
  review_origin: { group: 'ops', unit: null, label: 'Review nhắc nơi gửi' },
  // Mô hình sản xuất
  'production.mode_legacy': { group: 'production', unit: null, label: 'Mô hình sản xuất (luật cũ)' },
  'production.facility': { group: 'production', unit: null, label: 'Cơ sở sản xuất tự công bố' },
  'production.external_suppliers': { group: 'production', unit: null, label: 'Nhận sản phẩm từ nhà cung cấp ngoài' },
  'production.blanks_sourced': { group: 'production', unit: null, label: 'Dùng phôi bán thành phẩm' },
  'production.self_signal': { group: 'production', unit: null, label: 'Dấu hiệu tự sản xuất' },
  // Liên hệ
  'contact.website': { group: 'contact', unit: null, label: 'Website' },
  'contact.social': { group: 'contact', unit: null, label: 'Mạng xã hội' },
  'contact.email_domain': { group: 'contact', unit: null, label: 'Email tên miền riêng' },
} as const;
export type Signal = keyof typeof SIGNALS | `pain.${string}` | `intent.${string}` | `spec.${string}`;

export type ValueStatus = 'observed' | 'estimated' | 'verified' | 'unknown' | 'not_applicable' | 'negated';
export type ReadStatus = 'ok' | 'partial' | 'failed_transient' | 'blocked' | 'gone' | 'not_allowed';
export type EntityType = 'shop' | 'listing' | 'variant' | 'seller' | 'supplier' | 'supplier_product' | 'post';

/** Workspace của một đối tượng (để mọi bản ghi mới mang đúng tenant). */
export function wsOfEntity(type: EntityType, id: number): number | null {
  const sql: Partial<Record<EntityType, string>> = {
    shop: 'SELECT workspace_id w FROM lead_shops WHERE id = @id',
    listing: 'SELECT workspace_id w FROM lead_listings WHERE id = @id',
    seller: 'SELECT workspace_id w FROM lead_sellers WHERE id = @id',
    supplier_product: 'SELECT workspace_id w FROM ffm_supplier_products WHERE id = @id',
  };
  const q = sql[type];
  return q ? get<{ w: number }>(q, { id })?.w ?? null : null;
}

const toTime = (v: unknown): string => toDbTime(v) ?? nowDb();
const hash = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 16);
const normText = (s: unknown) => String(s ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

export type ReadInput = {
  workspace_id?: number; entity_type: EntityType; entity_id: number; source_type: string; url?: string | null;
  at?: string | null; status: ReadStatus; error?: string | null; task_id?: number | null; page_id?: number | null; legacy_ref?: string | null;
};

/** Ghi một lần đọc (kể cả thất bại). Trả id. */
export function recordRead(r: ReadInput): number | null {
  const w = r.workspace_id ?? wsOfEntity(r.entity_type, r.entity_id);
  if (w == null) return null;
  if (r.legacy_ref) {
    const ex = get<{ id: number }>('SELECT id FROM lead_reads WHERE workspace_id = @w AND legacy_ref = @l', { w, l: r.legacy_ref });
    if (ex) return ex.id;
  }
  const res = run(`INSERT INTO lead_reads(workspace_id, entity_type, entity_id, source_type, url, at, status, error, task_id, page_id, legacy_ref)
    VALUES (@w, @et, @eid, @st, @u, @at, @s, @e, @t, @p, @l)`, {
    w, et: r.entity_type, eid: r.entity_id, st: r.source_type, u: r.url ?? null, at: toTime(r.at), s: r.status,
    e: r.error?.slice(0, 500) ?? null, t: r.task_id ?? null, p: r.page_id ?? null, l: r.legacy_ref ?? null,
  });
  return Number(res.lastInsertRowid);
}

export type ObsInput = {
  workspace_id?: number; entity_type: EntityType; entity_id: number; signal: Signal;
  raw_value?: string | null; value_num?: number | null; value_text?: string | null; unit?: string | null; qualifier?: string | null; market?: string | null;
  observed_at?: string | null; occurred_at?: string | null;
  source_type: string; source_url?: string | null; read_id?: number | null; page_id?: number | null;
  evidence_text?: string | null; locator?: string | null; source_group?: string | null;
  method: 'rule' | 'deepseek' | 'human' | 'source' | 'legacy'; rule_version?: string | null;
  value_status: ValueStatus; valid_until?: string | null; supersedes_id?: number | null; legacy_ref?: string | null;
  /** Ngữ cảnh tối thiểu: tiêu đề listing, mục, biến thể, dòng trước/sau, lúc đọc. */
  context?: { listing_title?: string | null; section?: string | null; variant?: string | null; before?: string | null; after?: string | null; read_at?: string | null } | null;
};

/**
 * Thêm một quan sát. Trả { id, created }. Cùng đối tượng + tín hiệu + giá trị + phạm vi + nguồn + ngày quan sát thì không thêm lần hai
 * (lần đọc bị nộp lại không nhân đôi dữ kiện). Dữ liệu chép từ bảng cũ dùng legacy_ref làm khoá để chạy lại nhiều lần vẫn ra cùng kết quả.
 */
export function addObs(o: ObsInput): { id: number; created: boolean } | null {
  const w = o.workspace_id ?? wsOfEntity(o.entity_type, o.entity_id);
  if (w == null) return null;
  const observed = toTime(o.observed_at);
  const raw = o.raw_value == null ? null : String(o.raw_value).slice(0, 1000);
  const key = o.legacy_ref
    ? `legacy|${o.legacy_ref}|${o.signal}`
    : [o.entity_type, o.entity_id, o.signal, normText(raw ?? o.value_num ?? o.value_text), o.qualifier ?? '', o.source_type, o.source_url ?? '', observed.slice(0, 10), o.occurred_at ?? ''].join('|');
  const dedupe = hash(key);
  const ex = get<{ id: number }>('SELECT id FROM lead_obs WHERE workspace_id = @w AND dedupe_key = @k', { w, k: dedupe });
  if (ex) return { id: ex.id, created: false };
  const unit = o.unit ?? ((SIGNALS as Record<string, { unit: string | null }>)[o.signal]?.unit ?? null);
  const res = run(`INSERT INTO lead_obs(workspace_id, entity_type, entity_id, signal, raw_value, value_num, value_text, unit, qualifier, market, observed_at, occurred_at,
      source_type, source_url, read_id, page_id, evidence_text, locator, source_group, method, rule_version, value_status, valid_until, supersedes_id, legacy_ref, dedupe_key, context)
    VALUES (@w, @et, @eid, @sig, @raw, @num, @txt, @unit, @q, @m, @obs, @occ, @st, @su, @rid, @pid, @ev, @loc, @sg, @meth, @rv, @vs, @vu, @sup, @lr, @k, @ctx)`, {
    w, et: o.entity_type, eid: o.entity_id, sig: o.signal, raw, num: o.value_num ?? null, txt: o.value_text?.slice(0, 2000) ?? null, unit,
    q: o.qualifier ?? null, m: o.market ?? null, obs: observed, occ: o.occurred_at ?? null,
    st: o.source_type, su: o.source_url ?? null, rid: o.read_id ?? null, pid: o.page_id ?? null,
    ev: o.evidence_text?.slice(0, 1000) ?? null, loc: o.locator ?? null, sg: o.source_group ?? null,
    meth: o.method, rv: o.rule_version ?? OBS_RULE_VERSION, vs: o.value_status, vu: o.valid_until ?? null, sup: o.supersedes_id ?? null, lr: o.legacy_ref ?? null, k: dedupe, ctx: o.context ?? null,
  });
  return { id: Number(res.lastInsertRowid), created: true };
}

/**
 * Sửa một quan sát mà vẫn giữ bản cũ: thêm bản mới trỏ supersedes_id về bản cũ. Đọc dữ liệu đang hiệu lực qua view lead_obs_active.
 * Chạy lại cùng phiên bản không thêm dòng. retract = rút lại nhận định (value_status 'negated').
 */
export function reviseObs(id: number, version: string, reason: string, ch: { raw_value?: string | null; value_num?: number | null; value_text?: string | null; qualifier?: string | null; evidence_text?: string | null; source_url?: string | null; retract?: boolean }): boolean {
  const o = get<Record<string, unknown>>('SELECT * FROM lead_obs WHERE id = @id', { id });
  if (!o) return false;
  const k = hash(`rev|${id}|${version}`);
  if (get('SELECT 1 x FROM lead_obs WHERE workspace_id = @w AND (dedupe_key = @k OR supersedes_id = @id)', { w: o.workspace_id, k, id })) return false;
  const { id: _id, created_at: _c, ...row } = o;
  void _id; void _c;
  const ctx = { ...(parseJson(o.context as string | null, {}) as object), revised: reason };
  const { retract, ...vals } = ch;
  const next: Record<string, unknown> = { ...row, ...vals, value_status: retract ? 'negated' : row.value_status, supersedes_id: id, rule_version: version, legacy_ref: null, dedupe_key: k, context: ctx };
  const cols = Object.keys(next);
  run(`INSERT INTO lead_obs(${cols.join(', ')}) VALUES (${cols.map((c) => `@${c}`).join(', ')})`, next);
  return true;
}

// ---------- listing ----------

/** Mã listing trên sàn từ URL (Etsy: /listing/123456). */
export function listingExtId(url: string | null | undefined): { platform: string; ext_id: string } | null {
  const u = String(url ?? '');
  const etsy = u.match(/etsy\.com\/(?:[a-z-]+\/)?listing\/(\d+)/i);
  if (etsy) return { platform: 'etsy', ext_id: etsy[1] };
  return null;
}

/** Dấu hiệu bán file số trong tiêu đề. */
export const DIGITAL_TITLE = /\b(?:svg|png|jpe?g|pdf|dxf|digital (?:download|file|design|product)s?|instant download|cut files?|sublimation designs?|comm?ercial (?:use )?licen[cs]e|commerial use licen[cs]e|clipart|printable)\b/;

/**
 * Nhóm hàng của một listing theo tiêu đề. Khác cách phân loại cả shop: "christmas" một mình không làm listing thành ornament
 * (tất Noel, cốc Noel), phải có chữ "ornament". Không khớp thì để trống (chưa phân loại), không đoán.
 */
export function listingProductType(title: string | null | undefined): string | null {
  const t = normText(title);
  if (!t) return null;
  // File số ("Mug Wrap PNG", "SVG Bundle", license) không phải hàng vật lý dù tiêu đề có chữ mug, tumbler.
  if (DIGITAL_TITLE.test(t)) return 'digital';
  if (/\bornaments?\b/.test(t)) return 'ornament';
  // "Doormat … Home Decor" là thảm, không phải biển: danh từ sản phẩm thắng từ khoá trang trí.
  if (/\bdoor ?mats?\b/.test(t)) return 'mat';
  for (const p of PRODUCTS) {
    if (p.key === 'ornament') continue;
    if (p.re.test(t)) return p.key;
  }
  return null;
}

/** Tạo hoặc cập nhật listing (lần thấy gần nhất). Trả id, hoặc null nếu URL không có mã listing. */
export function upsertListing(shopId: number, url: string | null | undefined, title: string | null | undefined, seenAt?: string | null): number | null {
  const ext = listingExtId(url);
  if (!ext) return null;
  const w = wsOfEntity('shop', shopId);
  if (w == null) return null;
  const at = toTime(seenAt);
  const cleanUrl = String(url).split('?')[0];
  run(`INSERT INTO lead_listings(workspace_id, shop_id, platform, ext_id, url, title, product_type, first_seen, last_seen)
       VALUES (@w, @s, @p, @e, @u, @t, @pt, @at, @at)
       ON CONFLICT(workspace_id, platform, ext_id) DO UPDATE SET
         title = COALESCE(excluded.title, title), url = COALESCE(url, excluded.url),
         product_type = COALESCE(product_type, excluded.product_type),
         first_seen = MIN(first_seen, excluded.first_seen),
         last_seen = MAX(COALESCE(last_seen, ''), excluded.last_seen), status = 'active'`,
    { w, s: shopId, p: ext.platform, e: ext.ext_id, u: cleanUrl, t: title?.trim().slice(0, 300) || null, pt: listingProductType(title), at });
  return get<{ id: number }>('SELECT id FROM lead_listings WHERE workspace_id = @w AND platform = @p AND ext_id = @e', { w, p: ext.platform, e: ext.ext_id })!.id;
}

/** Phân loại lại listing đã lưu khi luật tiêu đề đổi. Trả bảng trước/sau; tiêu đề không đủ căn cứ thì giữ nhãn cũ. */
export function retypeListings(): Array<{ id: number; title: string; before: string | null; after: string }> {
  const out: ReturnType<typeof retypeListings> = [];
  for (const l of all<{ id: number; title: string | null; product_type: string | null }>('SELECT id, title, product_type FROM lead_listings')) {
    const after = listingProductType(l.title);
    if (!after || after === l.product_type) continue;
    run('UPDATE lead_listings SET product_type = @p WHERE id = @id', { p: after, id: l.id });
    out.push({ id: l.id, title: String(l.title).slice(0, 120), before: l.product_type, after });
  }
  return out;
}

/** Listing của shop có tiêu đề này (dấu vết cũ chỉ ghi tiêu đề sản phẩm ở detail). */
export function listingByTitle(shopId: number, title: string | null | undefined): number | null {
  const t = normText(title);
  if (!t) return null;
  const rows = all<{ id: number; title: string | null }>('SELECT id, title FROM lead_listings WHERE shop_id = @s', { s: shopId });
  return rows.find((r) => normText(r.title) === t)?.id ?? null;
}

// ---------- ghi song song từ bảng cũ ----------

/** Loại dấu vết cũ (lead_evidence.kind) → tín hiệu mới. 'description' sinh listing; 'switch' là suy luận, không phải quan sát. */
export const EVIDENCE_SIGNAL: Record<string, Signal | null> = {
  ships_from: 'ships_from', shop_location: 'shop_location', delivery: 'delivery_window', processing: 'processing_days',
  partner: 'production_partner', gpsr: 'gpsr_manufacturer', review_origin: 'review_origin',
  description: null, switch: null,
};

export type EvidenceCtx = { listingId?: number | null; readId?: number | null; pageId?: number | null; url?: string | null; at?: string | null; legacyRef?: string | null };

/** Dấu vết (shop hoặc listing) → quan sát. Gọi từ addEvidence (ghi song song) và từ chép dữ liệu cũ. */
export function evidenceToObs(shopId: number, kind: string, value: string, detail: string | null, source: string, ctx: EvidenceCtx = {}): void {
  const signal = EVIDENCE_SIGNAL[kind];
  if (!signal) return;
  const listingId = ctx.listingId ?? (detail && kind !== 'partner' && kind !== 'review_origin' ? listingByTitle(shopId, detail) : null);
  const human = /^Sales gửi/.test(source);
  addObs({
    entity_type: listingId ? 'listing' : 'shop', entity_id: listingId ?? shopId, signal,
    raw_value: value, value_text: value, market: kind === 'delivery_window' ? 'US' : null,
    observed_at: ctx.at, source_type: human ? 'sales_capture' : sourceType(source), source_url: ctx.url ?? (/^https?:/.test(source) ? source : null),
    read_id: ctx.readId ?? null, page_id: ctx.pageId ?? null,
    evidence_text: kind === 'review_origin' ? detail : value, locator: kind,
    source_group: ctx.pageId ? `page:${ctx.pageId}` : ctx.readId ? `read:${ctx.readId}` : null,
    method: ctx.legacyRef ? 'legacy' : human ? 'human' : 'rule', value_status: 'observed', legacy_ref: ctx.legacyRef ?? null,
  });
}

function sourceType(source: string): string {
  if (/Trang sản phẩm/i.test(source)) return 'etsy_listing_page';
  if (/Trang shop/i.test(source)) return 'etsy_shop_page';
  if (/Review/i.test(source)) return 'review';
  if (/^https?:/.test(source)) return 'etsy_listing_page';
  return 'other';
}

/** Số liệu volume của một bản số liệu (snapshot) → quan sát. */
export function snapshotToObs(shopId: number, s: { as_of: string; sales_lifetime?: number | null; reviews?: number | null; est_monthly?: number | null; est_last_month?: number | null; active_listings?: number | null; rating?: number | null },
  src: string | null, ctx: { readId?: number | null; pageId?: number | null; evidence?: string | null; legacyRef?: string | null } = {}): void {
  const sourceType = src === 'agent' ? 'etsy_shop_header' : src === 'sales' ? 'sales_capture' : 'data_source';
  const method = ctx.legacyRef ? 'legacy' : src === 'sales' ? 'human' : src === 'agent' ? 'rule' : 'source';
  const base = { entity_type: 'shop' as const, entity_id: shopId, observed_at: s.as_of, source_type: sourceType, read_id: ctx.readId ?? null, page_id: ctx.pageId ?? null,
    evidence_text: ctx.evidence ?? null, source_group: ctx.pageId ? `page:${ctx.pageId}` : ctx.readId ? `read:${ctx.readId}` : ctx.legacyRef ? `legacy:${ctx.legacyRef}` : null, method } as const;
  const put = (signal: Signal, v: number | null | undefined, status: ValueStatus) => {
    if (v == null || !Number.isFinite(Number(v))) return;
    addObs({ ...base, signal, raw_value: String(v), value_num: Number(v), value_status: status, legacy_ref: ctx.legacyRef ? `${ctx.legacyRef}:${signal}` : null });
  };
  put('sales_total', s.sales_lifetime, 'observed');
  put('review_count', s.reviews, 'observed');
  put('active_listings', s.active_listings, 'observed');
  put('rating', s.rating, 'observed');
  // Số "ước tính" của nguồn dữ liệu không phải số quan sát trực tiếp.
  put('est_monthly', s.est_monthly, 'estimated');
  put('est_last_month', s.est_last_month, 'estimated');
}

/** Nhãn lời chê của một review → quan sát pain.<loại>, ngày xảy ra = ngày review (không có thì để trống). */
export function reviewPainsToObs(shopId: number, r: { id?: number; rating: number | null; text: string | null; reviewed_at: string | null; pains: string[]; src: string | null; first_seen?: string | null }, ctx: { readId?: number | null; legacy?: boolean } = {}): void {
  for (const p of r.pains) {
    addObs({
      entity_type: 'shop', entity_id: shopId, signal: `pain.${p}`, raw_value: p, value_text: p, value_num: r.rating,
      observed_at: r.first_seen ?? null, occurred_at: r.reviewed_at ?? null,
      source_type: r.src === 'data' ? 'data_source_review' : 'etsy_review', read_id: ctx.readId ?? null,
      evidence_text: r.text?.slice(0, 400) ?? null, locator: r.id ? `lead_reviews:${r.id}` : null,
      source_group: r.id ? `review:${r.id}` : null,
      method: ctx.legacy ? 'legacy' : 'rule', rule_version: 'review-pains-1', value_status: 'observed',
      legacy_ref: ctx.legacy && r.id ? `lead_reviews:${r.id}:${p}` : null,
    });
  }
}

/** Một lần đọc review (mẫu Agent hoặc cửa sổ nguồn dữ liệu) → quan sát review_window, kèm khung ngày thật của mẫu. */
export function reviewRunToObs(shopId: number, run_: { id?: number; read_at: string; n: number; pain_n: number; low_n: number; window_days: number | null; method: string | null; est_pain: number | null },
  span: { from: string | null; to: string | null }, ctx: { readId?: number | null; legacy?: boolean } = {}): void {
  addObs({
    entity_type: 'shop', entity_id: shopId, signal: 'review_window', raw_value: String(run_.n), value_num: run_.n,
    value_text: JSON.stringify({ method: run_.method ?? 'sample', window_days: run_.window_days, from: span.from, to: span.to, pain_n: run_.pain_n, low_n: run_.low_n, est_pain: run_.est_pain }),
    qualifier: run_.method === 'window' ? 'window' : 'sample', observed_at: run_.read_at,
    source_type: run_.method === 'window' ? 'data_source_review' : 'etsy_review', read_id: ctx.readId ?? null,
    locator: run_.id ? `lead_review_runs:${run_.id}` : null, method: ctx.legacy ? 'legacy' : 'rule', value_status: 'observed',
    legacy_ref: ctx.legacy && run_.id ? `lead_review_runs:${run_.id}` : null,
  });
}

// ---------- quan hệ ----------

export type LinkStatus = 'suggested' | 'inferred' | 'confirmed' | 'rejected' | 'superseded';

/** Ghi quan hệ mới; quan hệ cùng hai đầu + loại đang hiệu lực thì chuyển 'superseded' và trỏ sang quan hệ mới (giữ lịch sử). */
export function setLink(l: { workspace_id: number; a_type: EntityType; a_id: number; rel: string; b_type: EntityType; b_id: number; status: LinkStatus;
  scope?: unknown; evidence_obs?: number[]; by?: string | null; note?: string | null; legacy_ref?: string | null; rule_version?: string | null }): number {
  if (l.legacy_ref) {
    const ex = get<{ id: number }>('SELECT id FROM lead_links WHERE workspace_id = @w AND legacy_ref = @l', { w: l.workspace_id, l: l.legacy_ref });
    if (ex) return ex.id;
  }
  // Không mở transaction riêng: hàm được gọi cả trong transaction của nơi gọi (chép dữ liệu cũ).
  {
    const id = Number(run(`INSERT INTO lead_links(workspace_id, a_type, a_id, rel, b_type, b_id, scope, status, evidence_obs, observed_at, valid_from, by, rule_version, note, legacy_ref)
      VALUES (@w, @at, @aid, @rel, @bt, @bid, @scope, @st, @ev, @now, @now, @by, @rv, @note, @lr)`, {
      w: l.workspace_id, at: l.a_type, aid: l.a_id, rel: l.rel, bt: l.b_type, bid: l.b_id, scope: l.scope ?? null, st: l.status,
      ev: l.evidence_obs?.length ? l.evidence_obs : null, now: nowDb(), by: l.by ?? null, rv: l.rule_version ?? null, note: l.note ?? null, lr: l.legacy_ref ?? null,
    }).lastInsertRowid);
    run(`UPDATE lead_links SET status = 'superseded', superseded_by = @id, valid_to = @now
         WHERE workspace_id = @w AND a_type = @at AND a_id = @aid AND rel = @rel AND b_type = @bt AND id <> @id
           AND status IN ('suggested', 'inferred', 'confirmed') AND (@one = 1 OR b_id = @bid)`,
      { id, now: nowDb(), w: l.workspace_id, at: l.a_type, aid: l.a_id, rel: l.rel, bt: l.b_type, bid: l.b_id, one: l.rel === 'member_of' ? 1 : 0 });
    return id;
  }
}

/** Tên xưởng (người nhập) → id trong danh bạ của workspace (chung hoặc riêng), khớp tên hoặc tên khác. */
export function supplierIdByName(w: number, name: string): number | null {
  const n = normText(name);
  if (!n) return null;
  const rows = all<{ id: number; name: string; aliases: string | null; workspace_id: number | null }>('SELECT id, name, aliases, workspace_id FROM ffm_suppliers WHERE workspace_id IS NULL OR workspace_id = @w ORDER BY workspace_id IS NULL', { w });
  return rows.find((r) => normText(r.name) === n || parseJson<string[]>(r.aliases, []).some((a) => normText(a) === n))?.id ?? null;
}

/** Xưởng do người xác nhận (ô "Xưởng đang dùng"): quan hệ 'confirmed' nếu khớp danh bạ; "tự sản xuất" ghi thành quan sát của người. */
export function confirmedSupplierToLink(shopId: number, value: string | null, by: string | null, legacyRef: string | null = null): 'link' | 'self' | 'unmatched' | 'cleared' {
  const w = wsOfEntity('shop', shopId);
  if (w == null) return 'unmatched';
  if (!value?.trim()) { if (!legacyRef) endLinks(w, 'shop', shopId, 'uses', by); return 'cleared'; }
  if (/^tự sản xuất$|^self|in[- ]house/i.test(value.trim())) {
    addObs({ entity_type: 'shop', entity_id: shopId, signal: 'production.self_signal', raw_value: value, value_text: 'in_house', source_type: 'human_input',
      evidence_text: `Xưởng đang dùng: ${value}`, method: legacyRef ? 'legacy' : 'human', value_status: 'observed', legacy_ref: legacyRef });
    return 'self';
  }
  const sid = supplierIdByName(w, value);
  if (!sid) return 'unmatched';
  setLink({ workspace_id: w, a_type: 'shop', a_id: shopId, rel: 'uses', b_type: 'supplier', b_id: sid, status: 'confirmed', by: by ?? 'legacy', note: value, legacy_ref: legacyRef });
  return 'link';
}

/** Rút quan hệ đang hiệu lực (vd tách shop khỏi seller): chuyển 'superseded', không xoá. */
export function endLinks(w: number, aType: EntityType, aId: number, rel: string, by: string | null): number {
  return Number(run(`UPDATE lead_links SET status = 'superseded', valid_to = @now, note = COALESCE(note || ' · ', '') || @n
    WHERE workspace_id = @w AND a_type = @at AND a_id = @aid AND rel = @rel AND status IN ('suggested', 'inferred', 'confirmed')`,
  { now: nowDb(), n: `rút bởi ${by ?? 'tool'}`, w, at: aType, aid: aId, rel }).changes);
}

// ---------- chép dữ liệu cũ sang (chạy lại nhiều lần vẫn ra cùng kết quả) ----------

export type BackfillStats = Record<string, number>;

export function backfillFoundation(): BackfillStats {
  const st: BackfillStats = {};
  const inc = (k: string, n = 1) => { st[k] = (st[k] ?? 0) + n; };
  const before = (get<{ n: number }>('SELECT COUNT(*) n FROM lead_obs')?.n ?? 0);
  tx(() => {
    // 1. Trang đã chép = lần đọc thành công; trang sản phẩm sinh listing.
    for (const p of all<{ id: number; shop_id: number; url: string | null; kind: string; captured_by: string; quality: string | null; at: string }>('SELECT id, shop_id, url, kind, captured_by, quality, at FROM lead_pages ORDER BY id')) {
      const listingId = p.kind === 'listing' ? upsertListing(p.shop_id, p.url, null, p.at) : null;
      recordRead({ entity_type: listingId ? 'listing' : 'shop', entity_id: listingId ?? p.shop_id, source_type: p.captured_by === 'sales' ? 'sales_capture' : p.kind === 'listing' ? 'etsy_listing_page' : 'etsy_shop_page',
        url: p.url, at: p.at, status: 'ok', page_id: p.id, legacy_ref: `lead_pages:${p.id}` });
      inc('reads_from_pages');
    }
    // 2. Mô tả sản phẩm → listing (tiêu đề); các dấu vết khác → quan sát.
    const ev = all<{ id: number; shop_id: number; kind: string; value: string; detail: string | null; source: string; seen_at: string }>('SELECT id, shop_id, kind, value, detail, source, seen_at FROM lead_evidence ORDER BY id');
    for (const e of ev.filter((x) => x.kind === 'description')) {
      const lid = upsertListing(e.shop_id, e.source, e.value, e.seen_at);
      if (lid) inc('listings_from_descriptions');
    }
    for (const e of ev.filter((x) => x.kind !== 'description')) {
      if (!EVIDENCE_SIGNAL[e.kind]) { inc(`evidence_skipped_${e.kind}`); continue; }
      const page = /^https?:/.test(e.source) ? get<{ id: number }>('SELECT id FROM lead_pages WHERE shop_id = @s AND url = @u ORDER BY id DESC LIMIT 1', { s: e.shop_id, u: e.source }) : undefined;
      evidenceToObs(e.shop_id, e.kind, e.value, e.detail, e.source, { at: e.seen_at, pageId: page?.id ?? null, legacyRef: `lead_evidence:${e.id}` });
      inc('obs_from_evidence');
    }
    // 3. Bản số liệu (snapshot): as_of là lúc nguồn đo.
    for (const s of all<{ shop_id: number; as_of: string; sales_lifetime: number | null; reviews: number | null; est_monthly: number | null; active_listings: number | null; src: string | null }>('SELECT * FROM lead_snapshots ORDER BY shop_id, as_of')) {
      snapshotToObs(s.shop_id, s, s.src, { legacyRef: `lead_snapshots:${s.shop_id}:${s.as_of}` });
      inc('snapshots');
    }
    // 4. Lần đọc review → review_window (kèm khung ngày thật của các review đã lưu trong lần đó).
    for (const r of all<{ id: number; shop_id: number; read_at: string; n: number; pain_n: number; low_n: number; window_days: number | null; method: string | null; est_pain: number | null }>('SELECT * FROM lead_review_runs ORDER BY id')) {
      const src = r.method === 'window' ? 'data' : 'agent';
      const span = get<{ a: string | null; b: string | null }>(`SELECT MIN(reviewed_at) a, MAX(reviewed_at) b FROM lead_reviews WHERE shop_id = @s AND src = @src
        AND first_seen BETWEEN datetime(@at, '-1 hour') AND datetime(@at, '+1 hour')`, { s: r.shop_id, src, at: r.read_at }) ?? { a: null, b: null };
      reviewRunToObs(r.shop_id, r, { from: span.a, to: span.b }, { legacy: true });
      inc('review_runs');
    }
    // 5. Nhãn lời chê của review → pain.*
    for (const r of all<{ id: number; shop_id: number; rating: number | null; text: string | null; reviewed_at: string | null; pains: string | null; src: string | null; first_seen: string }>("SELECT id, shop_id, rating, text, reviewed_at, pains, src, first_seen FROM lead_reviews WHERE pains IS NOT NULL AND pains <> '[]'")) {
      reviewPainsToObs(r.shop_id, { ...r, pains: parseJson<string[]>(r.pains, []) }, { legacy: true });
      inc('pain_reviews');
    }
    // 6. Quan hệ cũ: seller đã gộp → 'suggested' (không có dấu vết ai gộp nên không tự thành 'confirmed').
    for (const s of all<{ id: number; workspace_id: number; seller_id: number }>('SELECT id, workspace_id, seller_id FROM lead_shops WHERE seller_id IS NOT NULL')) {
      setLink({ workspace_id: s.workspace_id, a_type: 'shop', a_id: s.id, rel: 'member_of', b_type: 'seller', b_id: s.seller_id, status: 'suggested', by: 'legacy', legacy_ref: `lead_shops.seller_id:${s.id}` });
      inc('seller_links');
    }
    // Xưởng do người xác nhận (cột chỉ người nhập) → 'confirmed'. Đoán xưởng tự động KHÔNG thành quan hệ.
    for (const s of all<{ id: number; supplier_confirmed: string }>("SELECT id, supplier_confirmed FROM lead_shops WHERE supplier_confirmed IS NOT NULL AND supplier_confirmed <> ''")) {
      inc(`supplier_confirmed_${confirmedSupplierToLink(s.id, s.supplier_confirmed, 'legacy', `lead_shops.supplier_confirmed:${s.id}`)}`);
    }
    // Mô hình sản xuất theo luật cũ → quan sát 'estimated' (không phải nhận định đã xác nhận).
    for (const s of all<{ id: number; production_mode: string; profile_read_at: string | null }>('SELECT id, production_mode, profile_read_at FROM lead_shops WHERE production_mode IS NOT NULL')) {
      addObs({ entity_type: 'shop', entity_id: s.id, signal: 'production.mode_legacy', raw_value: s.production_mode, value_text: s.production_mode, observed_at: s.profile_read_at,
        source_type: 'rule_legacy', method: 'legacy', value_status: 'estimated', legacy_ref: `lead_shops.production_mode:${s.id}` });
      inc('production_mode');
    }
  });
  st.obs_added = (get<{ n: number }>('SELECT COUNT(*) n FROM lead_obs')?.n ?? 0) - before;
  return st;
}
