import { all, get, run } from '../db.ts';
import { nowDb, parseJson } from '../util.ts';
import { PRODUCTS } from './ffm.ts';
import { SELF_SHARE, SUPPLIER_SEEDS, SUPPLIER_SHARE, type SupplierFact } from './ffmSupplierSeeds.ts';
import { ws } from './workspace.ts';
import { dual, evidenceToObs, type EvidenceCtx } from './obs.ts';

/**
 * Đoán shop đang dùng xưởng nào: dấu vết công khai (đối tác sản xuất tự khai, mô tả chép từ catalog, tên phôi,
 * nơi gửi hàng, thời gian xử lý, review nhắc nơi gửi) so với danh bạ xưởng. Kết quả là suy đoán kèm bằng chứng, không phải dữ liệu chắc chắn.
 */

/** Số liệu tham khảo từ nguồn ngoài cho phép dùng lại (PrintOnDemandDirectory, CC BY 4.0: bắt buộc ghi nguồn). */
export type RefStats = { source: string; license: string; url: string; trust: number | null; products: number | null; min_price: number | null; median_price: number | null; currency: string | null; as_of: string };
export type Supplier = {
  id: number; workspace_id: number | null; seed_key: string | null; name: string; aliases: string[]; kind: string | null; country: string | null;
  regions: string[]; products: string[]; proc_min: number | null; proc_max: number | null; ship_min: number | null; ship_max: number | null;
  fingerprints: string[]; blanks: string[]; notes: string | null; source_url: string | null; archived: number;
  facts: SupplierFact[]; checked_at: string | null; ref_stats: RefStats | null;
};
type SupplierRow = Omit<Supplier, 'aliases' | 'regions' | 'products' | 'fingerprints' | 'blanks' | 'facts' | 'ref_stats'> & {
  aliases: string | null; regions: string | null; products: string | null; fingerprints: string | null; blanks: string | null; facts: string | null; ref_stats: string | null;
};

const arr = (v: string | null) => parseJson<string[]>(v, []).filter((x) => typeof x === 'string' && x.trim());
const toSupplier = (r: SupplierRow): Supplier => ({
  ...r, aliases: arr(r.aliases), regions: arr(r.regions), products: arr(r.products), fingerprints: arr(r.fingerprints), blanks: arr(r.blanks),
  facts: parseJson<SupplierFact[]>(r.facts, []), ref_stats: parseJson<RefStats | null>(r.ref_stats, null),
});

const seedValues = (s: (typeof SUPPLIER_SEEDS)[number]) => ({
  k: s.key, name: s.name, aliases: s.aliases ?? [], kind: s.kind ?? null, country: s.country ?? null, regions: s.regions ?? [], products: s.products ?? [],
  pmin: s.proc?.[0] ?? null, pmax: s.proc?.[1] ?? null, smin: s.ship?.[0] ?? null, smax: s.ship?.[1] ?? null,
  fp: s.fingerprints ?? [], blanks: s.blanks ?? [], notes: s.notes ?? null, src: s.source ?? null, facts: s.facts ?? [], checked: s.checked ?? null,
});

/** Nạp/cập nhật danh bạ chung (workspace_id NULL) từ dữ liệu có sẵn. Khách sửa thì đã thành bản riêng của khách nên không bị ghi đè. */
export function ensureSupplierSeeds(): void {
  for (const s of SUPPLIER_SEEDS) {
    const v = seedValues(s);
    run(`UPDATE ffm_suppliers SET name = @name, aliases = @aliases, kind = @kind, country = @country, regions = @regions, products = @products, proc_min = @pmin, proc_max = @pmax,
         ship_min = @smin, ship_max = @smax, fingerprints = @fp, blanks = @blanks, notes = @notes, source_url = @src, facts = @facts, checked_at = @checked
         WHERE workspace_id IS NULL AND seed_key = @k`, v);
    run(`INSERT INTO ffm_suppliers(workspace_id, seed_key, name, aliases, kind, country, regions, products, proc_min, proc_max, ship_min, ship_max, fingerprints, blanks, notes, source_url, facts, checked_at)
         SELECT NULL, @k, @name, @aliases, @kind, @country, @regions, @products, @pmin, @pmax, @smin, @smax, @fp, @blanks, @notes, @src, @facts, @checked
         WHERE NOT EXISTS (SELECT 1 FROM ffm_suppliers WHERE workspace_id IS NULL AND seed_key = @k)`, v);
  }
  backfillCaptureQuality();
}

/** Mô tả chép trước bản v2 chưa có cờ chất lượng: chấm lại một lần, shop nghi bị tóm tắt sẽ được Agent đọc lại. */
function backfillCaptureQuality(): void {
  // Dòng "Order today to get by …" trước đây ghi nhầm loại "processing": đổi sang "delivery" (đặt → nhận).
  for (const r of all<{ id: number; value: string; seen_at: string }>("SELECT id, value, seen_at FROM lead_evidence WHERE kind = 'processing'")) {
    if (!parseDays(r.value) && parseDelivery(r.value, r.seen_at)) {
      const dup = get("SELECT 1 FROM lead_evidence a JOIN lead_evidence b ON b.shop_id = a.shop_id AND b.kind = 'delivery' AND lower(b.value) = lower(a.value) WHERE a.id = @id", { id: r.id });
      if (dup) run('DELETE FROM lead_evidence WHERE id = @id', { id: r.id }); else run("UPDATE lead_evidence SET kind = 'delivery' WHERE id = @id", { id: r.id });
    }
  }
  const rows = all<{ id: number; shop_id: number; detail: string | null }>("SELECT id, shop_id, detail FROM lead_evidence WHERE kind = 'description' AND quality IS NULL");
  if (!rows.length) return;
  const byShop = new Map<number, CaptureQuality[]>();
  for (const r of rows) {
    const q = descQuality(r.detail);
    run('UPDATE lead_evidence SET quality = @q WHERE id = @id', { q, id: r.id });
    byShop.set(r.shop_id, [...(byShop.get(r.shop_id) ?? []), q]);
  }
  for (const [id, qs] of byShop) {
    const suspect = qs.filter((x) => x === 'suspect').length * 2 >= qs.length;
    run('UPDATE lead_shops SET capture_quality = @q WHERE id = @id AND capture_quality IS NULL', { q: suspect ? 'suspect' : 'ok', id });
  }
}

/** Danh bạ dùng cho workspace hiện tại: danh bạ chung + xưởng khách tự thêm. Bản khách sửa từ danh bạ chung (cùng seed_key) thay bản chung
 *  (nguồn, ngày kiểm, số liệu tham khảo vẫn lấy từ bản chung). */
export function suppliers(includeArchived = false): Supplier[] {
  const rows = all<SupplierRow>('SELECT * FROM ffm_suppliers WHERE workspace_id IS NULL OR workspace_id = @w ORDER BY name', { w: ws() }).map(toSupplier);
  const shared = new Map(rows.filter((r) => r.workspace_id == null && r.seed_key).map((r) => [r.seed_key!, r]));
  const own = new Set(rows.filter((r) => r.workspace_id != null).map((r) => r.seed_key).filter(Boolean));
  return rows
    .filter((r) => !(r.workspace_id == null && r.seed_key && own.has(r.seed_key)))
    .map((r) => {
      const base = r.workspace_id != null && r.seed_key ? shared.get(r.seed_key) : undefined;
      return base ? { ...r, facts: r.facts.length ? r.facts : base.facts, checked_at: r.checked_at ?? base.checked_at, ref_stats: base.ref_stats } : r;
    })
    .filter((r) => includeArchived || !r.archived);
}

// ---------- số liệu tham khảo (PrintOnDemandDirectory, CC BY 4.0) ----------

export const POD_DIRECTORY_API = 'https://printondemanddirectory.com/api/suppliers.json';
const norm = (s: unknown) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** Khớp danh sách nguồn ngoài với danh bạ chung theo slug/tên/tên khác; ghi ref_stats. Trả số xưởng đã cập nhật. */
export function applyPodDirectory(body: unknown, asOf = nowDb().slice(0, 10)): { matched: number; total: number; unmatched: string[] } {
  const b = (body && typeof body === 'object' ? body : {}) as { license?: string; suppliers?: Array<Record<string, unknown>> };
  const list = Array.isArray(b.suppliers) ? b.suppliers : [];
  const rows = all<{ id: number; seed_key: string | null; name: string; aliases: string | null }>('SELECT id, seed_key, name, aliases FROM ffm_suppliers WHERE workspace_id IS NULL');
  const byKey = new Map<string, number>();
  for (const r of rows) for (const k of [r.seed_key, r.name, ...arr(r.aliases)]) if (k) byKey.set(norm(k), r.id);
  let matched = 0;
  const unmatched: string[] = [];
  for (const s of list) {
    const id = byKey.get(norm(s.slug)) ?? byKey.get(norm(s.name));
    if (!id) { unmatched.push(String(s.name ?? s.slug ?? '?')); continue; }
    const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    const stats: RefStats = {
      source: 'PrintOnDemandDirectory', license: String(b.license ?? 'CC BY 4.0').replace(/\s+[^\x20-\x7e].*$/, '').slice(0, 40) || 'CC BY 4.0',
      url: /^https:\/\/printondemanddirectory\.com\//.test(String(s.url ?? '')) ? String(s.url) : 'https://printondemanddirectory.com/',
      trust: n(s.trustScore) || null, products: n(s.verifiedProducts), min_price: n(s.minPrice), median_price: n(s.medianPrice),
      currency: typeof s.currency === 'string' ? s.currency.slice(0, 3) : null, as_of: asOf,
    };
    run('UPDATE ffm_suppliers SET ref_stats = @r WHERE id = @id', { r: stats, id });
    matched++;
  }
  return { matched, total: list.length, unmatched };
}

/** Tải số liệu tham khảo (tác vụ hằng tuần hoặc Vận hành bấm). */
export async function syncPodDirectory(): Promise<string> {
  const res = await fetch(POD_DIRECTORY_API, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`Nguồn số liệu tham khảo trả lỗi ${res.status}`);
  const r = applyPodDirectory(await res.json());
  return `Cập nhật số liệu tham khảo cho ${r.matched}/${r.total} xưởng${r.unmatched.length ? `; chưa có trong danh bạ: ${r.unmatched.join(', ')}` : ''}.`;
}

const lc = (s: unknown) => String(s ?? '').toLowerCase();

/** Ghi một dấu vết (bỏ trùng cùng loại + giá trị). */
export function addEvidence(shopId: number, kind: string, value: string, detail: string | null, source: string, quality: string | null = null, ctx: EvidenceCtx = {}): void {
  const v = String(value ?? '').trim().slice(0, 300);
  if (!v) return;
  const d = detail?.slice(0, 4000) ?? null;
  // Nền móng: mỗi lần thấy dấu vết là một quan sát (bảng cũ chỉ giữ lần thấy gần nhất).
  dual('addEvidence', () => evidenceToObs(shopId, kind, v, d, source, ctx));
  const ex = get<{ id: number; quality: string | null; detail: string | null }>('SELECT id, quality, detail FROM lead_evidence WHERE shop_id = @s AND kind = @k AND lower(value) = lower(@v)', { s: shopId, k: kind, v });
  if (ex) {
    // Bản chép nguyên văn thay bản nghi tóm tắt; bản nghi tóm tắt không đè bản đã tốt.
    const better = !ex.detail || quality !== 'suspect' || ex.quality === 'suspect';
    run('UPDATE lead_evidence SET seen_at = @now, detail = CASE WHEN @b THEN COALESCE(@d, detail) ELSE detail END, quality = CASE WHEN @b AND @q IS NOT NULL THEN @q ELSE quality END, source = CASE WHEN @b THEN @src ELSE source END WHERE id = @id',
      { id: ex.id, now: nowDb(), d, b: better, q: quality, src: source });
  } else run('INSERT INTO lead_evidence(shop_id, kind, value, detail, source, quality) VALUES (@s, @k, @v, @d, @src, @q)', { s: shopId, k: kind, v, d, src: source, q: quality });
}

// ---------- chép thô: kiểm nguyên văn, ngày giao, tách chữ trang Etsy ----------

export type CaptureQuality = 'ok' | 'suspect' | 'page';
/**
 * Mô tả có phải chép nguyên văn không. Mô tả hàng POD trên Etsy luôn có phần thông số nhiều dòng;
 * một đoạn văn ngắn liền mạch gần như chắc là Agent đã tóm tắt.
 */
export function descQuality(text: string | null | undefined): CaptureQuality {
  const t = String(text ?? '').trim();
  if (!t) return 'suspect';
  const lines = t.split(/\n/).map((x) => x.trim()).filter(Boolean).length;
  if (lines >= 2 || t.length >= 600) return 'ok';
  return t.length < 450 ? 'suspect' : 'ok';
}

const MONTHS: Record<string, number> = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
/** "Order today to get by Dec 16–28" / "Arrives by Dec 30–Jan 5" (đọc ngày seenAt) → [min, max] số ngày đặt → nhận. */
export function parseDelivery(text: string | null | undefined, seenAt?: string | null): [number, number] | null {
  const t = lc(text);
  const m = t.match(/(?:get (?:it )?by|arrives? by|delivered by|get it between|estimated arrival:?|delivery:?)\s+([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:\s*(?:-|–|—|to|and)\s*(?:([a-z]{3})[a-z]*\.?\s+)?(\d{1,2}))?/);
  if (!m || MONTHS[m[1]] == null || (m[3] && MONTHS[m[3]] == null)) return null;
  const base = Date.parse(`${String(seenAt ?? nowDb()).slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(base)) return null;
  const y = new Date(base).getUTCFullYear();
  const at = (mon: number, day: number) => { let d = Date.UTC(y, mon, day); if (d < base - 20 * 86400e3) d = Date.UTC(y + 1, mon, day); return d; };
  const a = at(MONTHS[m[1]], Number(m[2]));
  let b = m[4] ? at(MONTHS[m[3] ?? m[1]], Number(m[4])) : a;
  if (b < a) b = Date.UTC(new Date(b).getUTCFullYear() + 1, new Date(b).getUTCMonth(), new Date(b).getUTCDate());
  const lo = Math.round((a - base) / 86400e3), hi = Math.round((b - base) / 86400e3);
  return lo >= 0 && hi <= 120 ? [lo, hi] : null;
}

export type ParsedPage = {
  url: string | null; shop: string | null; title: string | null; ships_from: string | null; delivery: string | null; delivery_us: boolean; processing: string | null;
  partners: Array<{ name: string; location: string | null }>; gpsr: string | null; shop_location: string | null; description: string | null; quality: CaptureQuality;
};
const STOP = /^(delivery and return policies|shipping and return policies|shipping and returns|meet your seller|reviews for this (item|shop)|report this item|you may also like|more from this shop|explore related searches|item details|highlights)\b/i;
/**
 * Tách dấu vết từ chữ thô của một trang Etsy (Sales bấm "Gửi vào tool" hoặc dán trang). Theo các nhãn tiếng Anh của Etsy;
 * nhãn không có thì để null, không đoán.
 */
export function parseEtsyText(input: { url?: unknown; text?: unknown; desc?: unknown; shop?: unknown; title?: unknown }): ParsedPage {
  const text = String(input.text ?? '').replace(/\r/g, '').slice(0, 200_000);
  const url = /^https:\/\/([a-z0-9-]+\.)?etsy\.com\//i.test(String(input.url ?? '')) ? String(input.url).slice(0, 500) : null;
  const lines = text.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  // Nhãn có giá trị cùng dòng, hoặc nhãn đứng riêng và giá trị ở dòng sau.
  const pick = (re: RegExp, needsValue: RegExp = /\S/): string | null => {
    for (let i = 0; i < lines.length; i++) {
      if (!re.test(lines[i])) continue;
      const rest = lines[i].replace(re, '').replace(/^[:\s]+/, '');
      if (rest && needsValue.test(rest)) return lines[i].slice(0, 200);
      if (lines[i + 1] && needsValue.test(lines[i + 1])) return `${lines[i]} ${lines[i + 1]}`.slice(0, 200);
    }
    return null;
  };
  const ships = pick(/\b(?:ships|dispatched) from\b:?/i);
  const delivery = pick(/\b(?:order today to get by|get it by|arrives by|estimated arrival)\b:?/i, /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d/i);
  const processing = pick(/\bready to ship in\b/i);
  // Nơi nhận đang chọn: chỉ dùng ngày giao để chấm khi là Mỹ (cách chấm tính theo đường giao tới Mỹ).
  const deliveryUs = /deliver(?:y)? to[^\n]{0,60}(?:united states|\b10001\b|new york|\bus\b|\busa\b)/i.test(text) || /\b10001\b/.test(text);
  const partners: ParsedPage['partners'] = [];
  for (const m of text.matchAll(/makes this item with help from\s+([^\n]+)/gi)) {
    const [name, ...loc] = m[1].replace(/\.\s*$/, '').split(/,\s*|\s+in\s+/);
    if (name?.trim()) partners.push({ name: name.trim().slice(0, 120), location: loc.join(', ').trim().slice(0, 120) || null });
  }
  const pi = lines.findIndex((l) => /^production partners?$/i.test(l));
  if (pi >= 0 && lines[pi + 1] && !STOP.test(lines[pi + 1])) {
    const loc = lines[pi + 2] && /,|\b(?:united states|usa|uk|china|vietnam|canada|germany|norway|latvia)\b/i.test(lines[pi + 2]) ? lines[pi + 2] : null;
    if (!partners.some((p) => lc(p.name) === lc(lines[pi + 1]))) partners.push({ name: lines[pi + 1].slice(0, 120), location: loc?.slice(0, 120) ?? null });
  }
  const gi = lines.findIndex((l) => /^(?:manufacturer|eu responsible person|responsible person|hersteller)\b/i.test(l));
  const gpsr = gi >= 0 ? lines.slice(gi, gi + 4).filter((l) => !STOP.test(l)).join(' · ').slice(0, 300) : null;
  const locLine = lines.slice(0, 80).find((l) => /^(?:located in|based in)\s+/i.test(l));
  // Mô tả: khối bookmarklet lấy được; không thì từ dòng "Description" tới dòng dừng; không thấy thì cả trang (chất lượng 'page').
  let description = String(input.desc ?? '').replace(/\r/g, '').trim().slice(0, 4000) || null;
  let quality: CaptureQuality = description ? descQuality(description) : 'page';
  if (!description) {
    const di = lines.findIndex((l) => /^description$/i.test(l));
    if (di >= 0) {
      const out: string[] = [];
      for (const l of lines.slice(di + 1)) { if (STOP.test(l) || /^(?:learn more about this item|read more|less)$/i.test(l)) { if (out.length) break; continue; } out.push(l); }
      if (out.length) { description = out.join('\n').slice(0, 4000); quality = descQuality(description); }
    }
    if (!description && text.trim()) { description = lines.join('\n').slice(0, 4000); quality = 'page'; }
  }
  const shopFromUrl = String(input.url ?? '').match(/etsy\.com\/(?:[a-z-]{2,5}\/)?shop\/([A-Za-z0-9]+)/i)?.[1] ?? null;
  const shopHint = typeof input.shop === 'string' && /^[A-Za-z0-9]{2,60}$/.test(input.shop.trim()) ? input.shop.trim() : null;
  const title = String(input.title ?? '').replace(/\s*[-|]\s*Etsy.*$/i, '').trim().slice(0, 300) || null;
  return {
    url, shop: shopHint ?? shopFromUrl, title, ships_from: ships, delivery, delivery_us: deliveryUs, processing, partners: partners.slice(0, 5), gpsr,
    shop_location: locLine ? locLine.replace(/^(?:located in|based in)\s+/i, '').slice(0, 120) : null, description, quality,
  };
}

// ---------- vị trí ----------

const US_STATES: Record<string, string> = {
  alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA', colorado: 'CO', connecticut: 'CT', delaware: 'DE', florida: 'FL', georgia: 'GA',
  hawaii: 'HI', idaho: 'ID', illinois: 'IL', indiana: 'IN', iowa: 'IA', kansas: 'KS', kentucky: 'KY', louisiana: 'LA', maine: 'ME', maryland: 'MD',
  massachusetts: 'MA', michigan: 'MI', minnesota: 'MN', mississippi: 'MS', missouri: 'MO', montana: 'MT', nebraska: 'NE', nevada: 'NV', 'new hampshire': 'NH',
  'new jersey': 'NJ', 'new mexico': 'NM', 'new york': 'NY', 'north carolina': 'NC', 'north dakota': 'ND', ohio: 'OH', oklahoma: 'OK', oregon: 'OR',
  pennsylvania: 'PA', 'rhode island': 'RI', 'south carolina': 'SC', 'south dakota': 'SD', tennessee: 'TN', texas: 'TX', utah: 'UT', vermont: 'VT',
  virginia: 'VA', washington: 'WA', 'west virginia': 'WV', wisconsin: 'WI', wyoming: 'WY',
};
const COUNTRIES: Record<string, string> = {
  'united states': 'US', usa: 'US', 'the us': 'US', us: 'US', america: 'US', china: 'CN', vietnam: 'VN', 'viet nam': 'VN', 'united kingdom': 'GB', uk: 'GB', england: 'GB',
  canada: 'CA', australia: 'AU', germany: 'DE', latvia: 'LV', lithuania: 'LT', poland: 'PL', spain: 'ES', mexico: 'MX', india: 'IN', turkey: 'TR', 'hong kong': 'HK',
  netherlands: 'NL', france: 'FR', italy: 'IT', ukraine: 'UA', philippines: 'PH', thailand: 'TH', 'new zealand': 'NZ', ireland: 'IE', sweden: 'SE', portugal: 'PT',
  norway: 'NO', denmark: 'DK', belgium: 'BE', estonia: 'EE', 'czech republic': 'CZ', czechia: 'CZ', austria: 'AT', switzerland: 'CH', japan: 'JP', 'south korea': 'KR',
  pakistan: 'PK', bangladesh: 'BD', indonesia: 'ID', malaysia: 'MY', taiwan: 'TW', singapore: 'SG', brazil: 'BR', finland: 'FI', greece: 'GR', romania: 'RO', bulgaria: 'BG',
};

/** "Ships from Fort Worth, TX" / "Texas" / "United States" / "China" → {country, state?, city?}. */
export function parsePlace(text: string | null | undefined): { country: string | null; state: string | null; city: string | null } {
  const t = lc(text).replace(/^\s*(?:ships|dispatched|sent) from:?\s*/, '').replace(/[.]+$/, '').trim();
  if (!t) return { country: null, state: null, city: null };
  const parts = t.split(',').map((x) => x.trim()).filter(Boolean);
  let state: string | null = null, country: string | null = null, city: string | null = null;
  for (const p of parts) {
    if (!state && /^[a-z]{2}$/.test(p) && Object.values(US_STATES).includes(p.toUpperCase())) state = p.toUpperCase();
    else if (!state && US_STATES[p]) state = US_STATES[p];
    else if (!country && COUNTRIES[p]) country = COUNTRIES[p];
  }
  if (!state) for (const [name, code] of Object.entries(US_STATES)) if (new RegExp(`\\b${name}\\b`).test(t)) { state = code; break; }
  if (!country) for (const [name, code] of Object.entries(COUNTRIES)) if (name.length > 2 && new RegExp(`\\b${name}\\b`).test(t)) { country = code; break; }
  if (state) country = 'US';
  if (parts.length >= 2 && state && !US_STATES[parts[0]] && !COUNTRIES[parts[0]]) city = parts[0].replace(/\b\w/g, (c) => c.toUpperCase());
  // Ngoài Mỹ: "Oslo, Norway", "Hanoi, Vietnam" → thành phố là phần đầu.
  else if (parts.length >= 2 && !state && country && !COUNTRIES[parts[0]] && !/\d/.test(parts[0])) city = parts[0].replace(/\b\w/g, (c) => c.toUpperCase());
  return { country, state, city };
}

/** "1-3 business days" / "Ready to ship in 5 days" / "1–2 weeks" → [min, max] ngày. */
export function parseDays(text: string | null | undefined): [number, number] | null {
  const t = lc(text);
  const m = t.match(/(\d+)\s*(?:-|–|to)\s*(\d+)\s*(business days?|days?|weeks?)/) ?? t.match(/(\d+)\s*()(business days?|days?|weeks?)/);
  if (!m) return null;
  const k = /week/.test(m[3]) ? 7 : 1;
  const a = Number(m[1]) * k, b = Number(m[2] || m[1]) * k;
  return [Math.min(a, b), Math.max(a, b)];
}

/** Vùng của xưởng dạng "US-TX", "US-TX:Dallas", "CN", "VN". */
const regionOf = (r: string) => { const [cs, city] = r.split(':'); const [country, state] = cs.split('-'); return { country: country?.toUpperCase() ?? null, state: state?.toUpperCase() ?? null, city: city ?? null }; };

// ---------- suy luận ----------

export type ProductionMode = 'digital' | 'self' | 'outsourced';
type Pick = Array<{ id: number; name: string; p: number; reasons: string[] }>;
export type Guess = {
  at: string; evidence_n: number; place: string | null; candidates_in_region: string[];
  top: Pick; unknown_p: number; confirmed: string | null;
  /** Cách shop làm hàng: bán file số thì không cần xưởng; tự sản xuất / thuê xưởng theo khả năng cao nhất. */
  mode?: ProductionMode | null; mode_reason?: string | null;
  /** Ghi chú về chất lượng dấu vết (mô tả nghi bị tóm tắt, shop ẩn tên đối tác, gửi từ nước khác). */
  notes?: string[];
  /** Đoán riêng từng loại sản phẩm (shop có ≥ 2 loại): một shop có thể thuê xưởng in áo nhưng tự khắc tumbler. */
  by_product?: Array<{ product: string; label: string; listings: number; top: Pick; unknown_p: number }>;
};

type Ev = { kind: string; value: string; detail: string | null; source: string | null; seen_at: string; quality: string | null };

/** Lựa chọn "shop tự làm hàng" trong bảng đoán (không phải xưởng trong danh bạ). */
export const SELF_ID = 0;
export const SELF_NAME = 'Tự sản xuất';

/** Sản phẩm số: file tải về, không có hàng in → không phải khách của xưởng FFM. */
const DIGITAL_RE = /instant download|digital (?:download|file|product|item)|\b(?:svg|png|pdf|jpe?g|dxf|eps)\b[^.\n]{0,40}\b(?:files?|bundle|download|design)|cut files?|sublimation designs?|printable|clip ?art|commercial use licen[cs]e|no physical (?:item|product)|nothing will be (?:shipped|mailed)/;
/** Cách làm hàng thủ công / máy riêng của shop (xưởng POD hiếm khi làm). */
const CRAFT: Array<{ re: RegExp; w: number; label: string }> = [
  { re: /laser[- ]?engrav|\bengrav(?:ed|ing|e)\b|laser[- ]?cut/, w: 2, label: 'khắc / cắt laser' },
  { re: /hand ?made|handcrafted|hand[- ](?:painted|stamped|poured|sewn|lettered|carved|crafted|forged)|made by (?:me|hand|us)\b|in (?:my|our) (?:studio|workshop|shop)\b|small batch/, w: 2, label: 'làm thủ công' },
  { re: /embroider/, w: 1, label: 'thêu' },
  { re: /\b(?:solid|real) wood|acacia|walnut|maple|\bcnc\b|wood ?burn|pyrography|\bresin\b|sterling silver|\b1[048]k\b|gold[- ]filled|leather/, w: 1, label: 'chất liệu thủ công (gỗ, bạc, resin, da)' },
];

/** Shop bán file số? Theo thời gian giao ("Instant Download") hoặc phần lớn sản phẩm đã đọc là file. */
function digitalOf(ev: Ev[], shop: { active_listings: number | null; digital_listings: number | null }): string | null {
  if (shop.active_listings && (shop.digital_listings ?? 0) / shop.active_listings > 0.5) return `${shop.digital_listings}/${shop.active_listings} sản phẩm là file số`;
  const descs = ev.filter((e) => e.kind === 'description');
  const dig = descs.filter((e) => DIGITAL_RE.test(lc(`${e.value}\n${e.detail ?? ''}`)));
  const instant = ev.filter((e) => e.kind === 'processing' && /instant download|digital download/i.test(e.value));
  const physical = ev.filter((e) => e.kind === 'ships_from').length + ev.filter((e) => e.kind === 'processing' && !/instant download|digital download/i.test(e.value)).length;
  if ((instant.length || dig.length) && !physical && (!descs.length || dig.length * 2 >= descs.length)) {
    return instant.length ? `Sản phẩm giao dạng "${instant[0].value}"` : `${dig.length}/${descs.length} sản phẩm đã đọc là file số: "${dig[0].value.slice(0, 60)}"`;
  }
  return null;
}

/** Loại sản phẩm theo tiêu đề (áo, cốc…), null nếu không nhận ra. */
export const productOf = (title: string | null | undefined): string | null => { const t = lc(title); return t ? PRODUCTS.find((p) => p.re.test(t))?.key ?? null : null; };
/** Tiêu đề sản phẩm mà dấu vết thuộc về (null = dấu vết cấp shop: đối tác, review, nơi shop đặt). */
const evTitle = (e: Ev): string | null => (e.kind === 'description' ? e.value : ['ships_from', 'processing', 'delivery', 'gpsr'].includes(e.kind) ? e.detail : null);

const ASIA = new Set(['CN', 'VN', 'IN', 'PK', 'BD', 'TH', 'PH', 'HK', 'TW', 'KR', 'JP', 'ID', 'MY']);
/** Nhãn chung khi shop ẩn tên đối tác ("A print shop", "Apparel printer"…). */
const GENERIC_PARTNER = /^(?:an?\s+)?(?:print(?:ing)?\s*(?:shop|provider|company|partner|house|on demand)|apparel printer|printer|production partner|manufacturer|supplier|fulfil?l?ment(?:\s+(?:partner|center|company))?|factory|pod partner)\b/;
/** Tổng số ngày đặt → nhận (tới Mỹ) của xưởng: xử lý + giao. Chưa có số giao thì ước theo nơi đặt xưởng. */
function supplierDays(d: Supplier, countries: Set<string>): [number, number] {
  const p: [number, number] = [d.proc_min ?? 1, d.proc_max ?? 5];
  const s: [number, number] = d.ship_min != null && d.ship_max != null ? [d.ship_min, d.ship_max]
    : countries.has('US') ? [2, 6] : countries.size && [...countries].every((c) => ASIA.has(c)) ? [7, 14] : [5, 12];
  return [p[0] + s[0], p[1] + s[1]];
}

type ShopRow = { id: number; name: string | null; title: string | null; category: string | null; sub_category: string | null; country: string | null; owner_name: string | null };
type Scored = { id: number; name: string; key: string | null; s: number; reasons: string[]; strong: boolean };

/** Chấm mọi xưởng trong danh bạ + "Tự sản xuất" trên một tập dấu vết, đổi điểm ra % (phần còn lại là "chưa rõ"). */
function scoreEvidence(shop: ShopRow, dir: Supplier[], ev: Ev[], products: string[]): {
  top: Pick; unknown_p: number; informative: number; notes: string[]; place: { country: string | null; state: string | null; city: string | null; raw: string } | null; candidatesInRegion: string[];
} {
  const partners = ev.filter((e) => e.kind === 'partner');
  const ships = ev.filter((e) => e.kind === 'ships_from').map((e) => ({ ...parsePlace(e.value), raw: e.value }));
  const procEv = ev.filter((e) => e.kind === 'processing');
  const procs = procEv.map((e) => parseDays(e.value)).filter((x): x is [number, number] => !!x);
  // Ngày giao dự kiến ("Order today to get by Dec 16–28", nơi nhận US 10001) → số ngày đặt → nhận.
  const deliveries = [...ev.filter((e) => e.kind === 'delivery'), ...procEv.filter((e) => !parseDays(e.value))]
    .map((e) => parseDelivery(e.value, e.seen_at)).filter((x): x is [number, number] => !!x);
  const descs = ev.filter((e) => e.kind === 'description');
  const gpsrs = ev.filter((e) => e.kind === 'gpsr');
  const origins = ev.filter((e) => e.kind === 'review_origin').map((e) => ({ ...parsePlace(e.value), raw: e.value }));
  const informative = partners.length + ships.length + procs.length + deliveries.length + descs.length + origins.length + gpsrs.length;
  const notes: string[] = [];

  // Vùng gửi hàng chung nhất (để báo "các xưởng ở bang này").
  const place = ships.find((s) => s.state) ?? ships.find((s) => s.country) ?? null;
  const candidatesInRegion = place ? dir.filter((d) => d.regions.some((r) => { const g = regionOf(r); return place.state ? g.state === place.state : g.country === place.country; })).map((d) => d.name) : [];

  const scored: Scored[] = dir.map((d) => {
    let s = 0;
    const why: string[] = [];
    const names = [d.name, ...d.aliases].map(lc).filter((x) => x.length >= 3);
    const regs = d.regions.map(regionOf);
    const countries = new Set([d.country, ...regs.map((r) => r.country)].filter(Boolean) as string[]);
    let gpsrHit = false;
    // 1. Đối tác sản xuất shop tự khai (tên, cách viết, nơi)
    for (const p of partners) {
      const text = lc(`${p.value} ${p.detail ?? ''}`);
      if (names.some((n) => text.includes(n))) {
        s += 6;
        why.push(`Shop khai đối tác sản xuất: "${p.value}"${/[a-z]/.test(p.value) && p.value === p.value.toLowerCase() ? ' (tên viết thường kiểu app cá nhân hoá Customily)' : ''}`);
      } else if (p.value && !/print(ing)? (provider|company|shop|partner)|production partner|partner|manufacturer|supplier|company|factory|studio|printer|fulfil/.test(lc(p.value))) s -= 1.5;
      const locPart = (p.detail ?? '').split(' · ')[0];
      const pl = parsePlace(locPart && locPart.length <= 60 ? locPart : p.value);
      if (pl.city && regs.some((r) => r.city && lc(r.city) === lc(pl.city) && (pl.state ? r.state === pl.state : r.country === pl.country))) {
        s += 3; why.push(`Đối tác ở ${pl.city}: đúng thành phố có cơ sở của ${d.name}`);
      } else if (pl.state && regs.some((r) => r.state === pl.state)) { s += 1.5; why.push(`Đối tác ở ${pl.state}`); }
      else if (pl.country && pl.country !== 'US' && countries.has(pl.country)) { s += 0.8; why.push(`Đối tác ở ${(p.detail ?? p.value).split(' · ')[0]}`); }
      else if (pl.country && countries.size && !countries.has(pl.country)) s -= 1.5;
    }
    // 1b. Nhà sản xuất ghi theo quy định an toàn sản phẩm EU (GPSR), thấy khi chọn nơi nhận ở EU.
    for (const g of gpsrs) {
      if (names.some((n) => lc(g.value).includes(n))) { s += 5; gpsrHit = true; why.push(`Nhà sản xuất ghi trên sản phẩm (GPSR, EU): "${g.value.slice(0, 90)}"`); break; }
    }
    // 2. Mô tả chép từ catalog xưởng
    let fpHits = 0, blankHits = 0;
    for (const e of descs) {
      const text = lc(`${e.value}\n${e.detail ?? ''}`);
      const fp = d.fingerprints.map((f) => matchPhrase(text, f)).find(Boolean);
      if (fp) { fpHits++; if (fpHits <= 2) why.push(`Mô tả sản phẩm khớp mẫu của ${d.name}: "${fp.slice(0, 70)}"`); }
      const bl = d.blanks.find((b) => matchPhrase(text, b));
      if (bl) { blankHits++; if (blankHits <= 1) why.push(`Dùng phôi ${bl}`); }
    }
    s += Math.min(6, fpHits * 3) + Math.min(1.5, blankHits * 0.7);
    // 3. Nơi gửi hàng
    for (const sh of ships.slice(0, 3)) {
      // Khớp tới thành phố (đã biết xưởng đặt ở đó) mạnh hơn nhiều so với chỉ cùng bang.
      if (sh.city && regs.some((r) => r.state === sh.state && (sh.state || r.country === sh.country) && lc(r.city) === lc(sh.city))) {
        s += 3.5; why.push(`Gửi từ ${sh.city}, ${sh.state ?? sh.country}: đúng thành phố có xưởng`); break;
      }
      if (sh.state && regs.some((r) => r.state === sh.state)) { s += 2; why.push(`Gửi từ ${sh.raw} (xưởng có cơ sở ở ${sh.state})`); break; }
      // Mô tả đã khớp mẫu riêng của xưởng thì lệch nước chỉ trừ nhẹ: mạng xưởng (Printify, Gelato…) có đối tác in ở nhiều nước ngoài danh bạ.
      if (sh.country && countries.size && !countries.has(sh.country)) { s -= fpHits ? 0.5 : 2.5; break; }
      if (sh.country && countries.has(sh.country) && !sh.state) { s += sh.country === 'US' ? 0.3 : 0.8; if (sh.country !== 'US') why.push(`Gửi từ ${sh.raw.replace(/^ships from:?\s*/i, '')}`); break; }
    }
    // 4. Thời gian xử lý
    if (procs.length && d.proc_min != null && d.proc_max != null) {
      const [a, b] = procs[0];
      if (b >= d.proc_min - 1 && a <= d.proc_max + 2) { s += 0.5; why.push(`Thời gian xử lý ${a}–${b} ngày khớp (${d.proc_min}–${d.proc_max})`); } else s -= 0.5;
    }
    // 4b. Đặt → nhận (tới Mỹ): xưởng châu Á không giao kịp ≤ 8 ngày; xưởng ở Mỹ hiếm khi cần ≥ 14 ngày.
    if (deliveries.length) {
      const [a, b] = deliveries[0];
      const [x, y] = supplierDays(d, countries);
      const asiaOnly = countries.size > 0 && [...countries].every((c) => ASIA.has(c));
      const usNoAsia = countries.has('US') && ![...countries].some((c) => ASIA.has(c));
      if (asiaOnly && b <= 8) s -= 1.5;
      else if (usNoAsia && a >= 14) s -= 1.5;
      else if (b >= x - 2 && a <= y + 2) { s += 0.8; why.push(`Đặt → nhận ${a}–${b} ngày, khớp thời gian của xưởng (~${x}–${y} ngày)`); }
    }
    // 5. Review nhắc nơi gửi
    for (const o of origins.slice(0, 3)) {
      if (o.state && regs.some((r) => r.state === o.state)) { s += 1; why.push(`Review: "${o.raw}"`); break; }
      if (o.country && countries.size) { if (countries.has(o.country)) { s += 0.6; why.push(`Review nhắc hàng từ ${o.raw}`); } else s -= 1; break; }
    }
    // 6. Sản phẩm của shop có trong catalog xưởng
    if (products.length && d.products.length) {
      if (d.products.some((k) => products.includes(k))) s += 0.4; else s -= 1;
    }
    return { id: d.id, name: d.name, key: d.seed_key, s, reasons: why, strong: gpsrHit || fpHits > 0 || partners.some((p) => names.some((n) => lc(`${p.value} ${p.detail ?? ''}`).includes(n))) };
  });

  // Lựa chọn "Tự sản xuất": cách làm hàng thủ công / máy riêng, đối tác riêng không phải xưởng POD, gửi từ nơi không có xưởng nào trong danh bạ.
  const self: Scored = { id: SELF_ID, name: SELF_NAME, key: null, s: 0, reasons: [], strong: false };
  const descText = descs.map((e) => lc(`${e.value}\n${e.detail ?? ''}`));
  let craft = 0;
  for (const c of CRAFT) {
    const n = descText.filter((t) => c.re.test(t)).length;
    if (n) { craft += c.w; self.reasons.push(`Sản phẩm ${c.label} (${n}/${descText.length} sản phẩm đã đọc)`); }
  }
  self.s += Math.min(3.5, craft);
  // Đối tác thủ công (thợ bạc, thợ mộc…) ủng hộ "tự sản xuất"; đối tác có chữ in ấn / công ty / nhà máy là thuê xưởng ngoài danh bạ, không tính.
  const ownPartner = partners.filter((p) => !/print|\bpod\b|fulfil|factory|manufactur|production|supplier|company|\b(?:ltd|inc|llc|co)\b/.test(lc(p.value))
    && !dir.some((d) => [d.name, ...d.aliases].map(lc).filter((x) => x.length >= 3).some((n) => lc(`${p.value} ${p.detail ?? ''}`).includes(n))));
  if (ownPartner.length) { self.s += 1.5; self.reasons.push(`Đối tác sản xuất riêng, không phải xưởng POD trong danh bạ: "${ownPartner[0].value}${ownPartner[0].detail ? ` (${ownPartner[0].detail.slice(0, 60)})` : ''}"`); }
  if (place && (place.state || place.city) && !candidatesInRegion.length) { self.s += 1.2; self.reasons.push(`Gửi từ ${place.raw.replace(/^ships from:?\s*/i, '')}: không có xưởng nào trong danh bạ ở đây`); }
  // Nơi shop đặt (Alura hoặc dòng vị trí trên trang shop) khác nước gửi hàng → thuê xưởng/kho ở nước khác.
  const locEv = ev.find((e) => e.kind === 'shop_location');
  const shopCountry = (shop.country ?? '').trim().toUpperCase().slice(0, 2) || (locEv ? parsePlace(locEv.value).country : null);
  if (place?.country && shopCountry && place.country === shopCountry) self.s += 0.5;
  if (place?.country && shopCountry && place.country !== shopCountry) {
    self.s -= 2;
    notes.push(`Shop ở ${shopCountry} nhưng gửi hàng từ ${place.country}: nhiều khả năng thuê xưởng hoặc kho ở nước khác.`);
  }
  // Shop ẩn tên đối tác (nhãn chung như "A print shop"): là xưởng in thuê ngoài, không phải tự làm.
  const generic = partners.find((p) => GENERIC_PARTNER.test(lc(p.value)) && !dir.some((d) => [d.name, ...d.aliases].map(lc).filter((x) => x.length >= 3).some((n) => lc(p.value).includes(n))));
  if (generic) { self.s -= 1; notes.push(`Shop ẩn tên đối tác sản xuất (ghi "${generic.value}"): nhiều khả năng thuê xưởng in.`); }
  // GPSR ghi chính shop là nhà sản xuất.
  const shopNames = [shop.name, shop.owner_name].map(lc).filter((x) => x.length >= 3);
  const selfGpsr = gpsrs.find((g) => shopNames.some((n) => lc(g.value).includes(n)));
  if (selfGpsr) { self.s += 1.5; self.reasons.push(`Nhà sản xuất ghi trên sản phẩm (GPSR) là chính shop: "${selfGpsr.value.slice(0, 80)}"`); }
  // Có dấu vết POD rõ (mô tả chép catalog, khai tên xưởng, GPSR) thì gần như chắc là thuê xưởng.
  if (scored.some((x) => x.strong)) self.s -= 3;
  const suspect = descs.filter((e) => e.quality === 'suspect').length;
  if (suspect) notes.push(`${suspect}/${descs.length} mô tả có vẻ bị tóm tắt khi chép nên chưa so được câu chép từ catalog xưởng; độ tin thấp hơn.`);

  // Thị phần (ước lượng) chỉ phá thế hoà giữa các lựa chọn ĐÃ có bằng chứng, không tự tạo ứng viên.
  for (const x of scored) if (x.reasons.length) x.s += SUPPLIER_SHARE[x.key ?? ''] ?? 0;
  if (self.reasons.length) self.s += SELF_SHARE;

  // Chỉ xưởng có bằng chứng ủng hộ mới đứng riêng; các xưởng còn lại trong danh bạ và xưởng ngoài danh bạ gộp vào "chưa rõ",
  // để % không bị rải đều cho những xưởng không có dấu vết nào.
  const UNKNOWN = informative ? 2 : 6;
  const cands = [...scored, self].filter((x) => x.reasons.length && x.s > -1);
  const z = cands.reduce((a, x) => a + Math.exp(x.s), Math.exp(UNKNOWN));
  const top = cands.map((x) => ({ id: x.id, name: x.name, p: Math.exp(x.s) / z, reasons: x.reasons }))
    .filter((x) => x.p >= 0.03).sort((a, b) => b.p - a.p).slice(0, 3)
    // Suy đoán từ dấu vết công khai: không bao giờ báo chắc chắn tuyệt đối. "Tự sản xuất" chỉ dựa vào chữ trong mô tả nên trần thấp hơn.
    .map((x) => ({ ...x, p: Math.min(x.id === SELF_ID ? 0.85 : 0.95, Math.round(x.p * 100) / 100) }));
  // Phần còn lại (xưởng ít khả năng, xưởng ngoài danh bạ) là "chưa rõ": tổng luôn 100%.
  const unknownP = Math.max(0.05, Math.round((1 - top.reduce((a, x) => a + x.p, 0)) * 100) / 100);
  return { top, unknown_p: unknownP, informative, notes, place, candidatesInRegion };
}

export function guessSupplier(shopId: number): Guess | null {
  const shop = get<ShopRow & { active_listings: number | null; digital_listings: number | null; supplier_guess: string | null; supplier_confirmed: string | null }>(
    'SELECT id, name, title, category, sub_category, country, owner_name, active_listings, digital_listings, supplier_guess, supplier_confirmed FROM lead_shops WHERE id = @id AND workspace_id = @w', { id: shopId, w: ws() });
  if (!shop) return null;
  const ev = all<Ev>('SELECT kind, value, detail, source, seen_at, quality FROM lead_evidence WHERE shop_id = @s ORDER BY seen_at DESC', { s: shopId });
  // Bán file số: không có hàng để in, không đoán xưởng.
  const digital = digitalOf(ev, shop);
  if (digital) {
    const g: Guess = { at: nowDb(), evidence_n: ev.length, place: null, candidates_in_region: [], top: [], unknown_p: 0, confirmed: shop.supplier_confirmed, mode: 'digital', mode_reason: digital };
    run('UPDATE lead_shops SET supplier_guess = @g, supplier_guess_at = @at, production_mode = @m WHERE id = @id', { g, at: g.at, m: 'digital', id: shopId });
    return g;
  }
  const dir = suppliers();
  const shopText = lc(`${shop.category ?? ''} ${shop.sub_category ?? ''} ${shop.title ?? ''} ${shop.name ?? ''}`);
  const listingKeys = [...new Set(ev.map(evTitle).map(productOf).filter((x): x is string => !!x))];
  const shopKeys = [...new Set([...PRODUCTS.filter((p) => p.re.test(shopText)).map((p) => p.key), ...listingKeys])];
  const r = scoreEvidence(shop, dir, ev, shopKeys);
  const { top, place } = r;
  // Đoán riêng từng loại sản phẩm: dấu vết của sản phẩm loại đó + dấu vết cấp shop.
  const byProduct = listingKeys.length >= 2 ? listingKeys.map((k) => {
    const sub = ev.filter((e) => { const t = evTitle(e); return t == null || productOf(t) === k; });
    const x = scoreEvidence(shop, dir, sub, [k]);
    return { product: k, label: PRODUCTS.find((p) => p.key === k)?.label ?? k, listings: new Set(sub.filter((e) => evTitle(e) != null).map(evTitle)).size, top: x.top, unknown_p: x.unknown_p };
  }) : undefined;
  const lead = top[0];
  const mode: ProductionMode | null = lead && lead.p >= 0.4 ? (lead.id === SELF_ID ? 'self' : 'outsourced') : null;
  const guess: Guess = {
    at: nowDb(), evidence_n: r.informative, place: place ? [place.city, place.state, place.country].filter(Boolean).join(', ') : null,
    candidates_in_region: r.candidatesInRegion, top, unknown_p: r.unknown_p, confirmed: shop.supplier_confirmed,
    mode, mode_reason: mode ? `${lead.name} ${Math.round(lead.p * 100)}%` : null,
    ...(r.notes.length ? { notes: r.notes } : {}), ...(byProduct ? { by_product: byProduct } : {}),
  };
  // Đổi xưởng: lần trước chắc ≥50% là xưởng A, lần này chắc ≥50% là xưởng B → ghi dấu để cảnh báo.
  const prev = parseJson<Guess | null>(shop.supplier_guess, null);
  if (prev?.top?.[0] && top[0] && prev.top[0].p >= 0.5 && top[0].p >= 0.5 && prev.top[0].name !== top[0].name) {
    addEvidence(shopId, 'switch', `${prev.top[0].name} → ${top[0].name}`, null, 'Tool');
  }
  run('UPDATE lead_shops SET supplier_guess = @g, supplier_guess_at = @at, production_mode = @m WHERE id = @id', { g: guess, at: guess.at, m: mode, id: shopId });
  return guess;
}

/** Cụm từ: "/regex/" hoặc chuỗi thường (so không phân biệt hoa thường, bỏ khoảng trắng thừa). Trả đoạn chữ khớp (để làm bằng chứng) hoặc null. */
function matchPhrase(text: string, phrase: string): string | null {
  const m = phrase.match(/^\/(.+)\/([a-z]*)$/);
  if (m) {
    try {
      const hit = new RegExp(m[1], m[2].includes('i') ? m[2] : m[2] + 'i').exec(text);
      if (!hit) return null;
      // Lấy cả dòng chứa chỗ khớp cho dễ đọc.
      const start = text.lastIndexOf('\n', hit.index + (hit[0].startsWith('\n') ? 1 : 0)) + 1;
      const end = text.indexOf('\n', hit.index + hit[0].length);
      return text.slice(start, end < 0 ? undefined : end).trim() || hit[0].trim();
    } catch { return null; }
  }
  return text.replace(/\s+/g, ' ').includes(lc(phrase).replace(/\s+/g, ' ')) ? phrase : null;
}

/** Độ chính xác của bộ đoán trên các shop sales đã xác nhận xưởng. */
export function guessAccuracy(): { confirmed: number; top1: number; top3: number } {
  const rows = all<{ supplier_guess: string | null; supplier_confirmed: string }>("SELECT supplier_guess, supplier_confirmed FROM lead_shops WHERE workspace_id = @w AND supplier_confirmed IS NOT NULL AND supplier_confirmed <> ''", { w: ws() });
  let top1 = 0, top3 = 0;
  for (const r of rows) {
    const g = parseJson<Guess | null>(r.supplier_guess, null);
    const names = (g?.top ?? []).map((x) => lc(x.name));
    if (names[0] === lc(r.supplier_confirmed)) top1++;
    if (names.includes(lc(r.supplier_confirmed))) top3++;
  }
  return { confirmed: rows.length, top1, top3 };
}

// ---------- sửa danh bạ ----------

export function saveSupplier(id: number | null, b: Record<string, unknown>): number {
  const list = (v: unknown) => (Array.isArray(v) ? v : String(v ?? '').split(/\n|;/)).map((x) => String(x).trim()).filter(Boolean).slice(0, 50);
  const num = (v: unknown) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Math.max(0, Math.round(Number(v))));
  const v = {
    name: String(b.name ?? '').trim().slice(0, 120), aliases: list(b.aliases), kind: String(b.kind ?? '').slice(0, 40) || null,
    country: String(b.country ?? '').trim().toUpperCase().slice(0, 2) || null, regions: list(b.regions).map((r) => r.toUpperCase().replace(/\s+/g, '').replace(/:(.*)$/, (_m, c: string) => `:${c.charAt(0)}${c.slice(1).toLowerCase()}`)),
    products: list(b.products), pmin: num(b.proc_min), pmax: num(b.proc_max), smin: num(b.ship_min), smax: num(b.ship_max), fp: list(b.fingerprints), blanks: list(b.blanks),
    notes: String(b.notes ?? '').slice(0, 1000) || null, src: /^https?:\/\//.test(String(b.source_url ?? '')) ? String(b.source_url) : null,
    checked: nowDb().slice(0, 10),
  };
  if (!v.name) throw Object.assign(new Error('Cần tên xưởng.'), { status: 400 });
  if (id) {
    const cur = get<{ workspace_id: number | null; seed_key: string | null }>('SELECT workspace_id, seed_key FROM ffm_suppliers WHERE id = @id AND (workspace_id IS NULL OR workspace_id = @w)', { id, w: ws() });
    if (!cur) throw Object.assign(new Error('Không có xưởng này.'), { status: 404 });
    // Sửa xưởng trong danh bạ chung: tạo bản riêng của khách (cùng seed_key), danh bạ chung giữ nguyên cho khách khác.
    if (cur.workspace_id == null) {
      return Number(run(`INSERT INTO ffm_suppliers(workspace_id, seed_key, name, aliases, kind, country, regions, products, proc_min, proc_max, ship_min, ship_max, fingerprints, blanks, notes, source_url, checked_at)
        VALUES (@w, @k, @name, @aliases, @kind, @country, @regions, @products, @pmin, @pmax, @smin, @smax, @fp, @blanks, @notes, @src, @checked)
        ON CONFLICT(workspace_id, seed_key) DO UPDATE SET name = excluded.name, aliases = excluded.aliases, kind = excluded.kind, country = excluded.country, regions = excluded.regions,
          products = excluded.products, proc_min = excluded.proc_min, proc_max = excluded.proc_max, ship_min = excluded.ship_min, ship_max = excluded.ship_max,
          fingerprints = excluded.fingerprints, blanks = excluded.blanks, notes = excluded.notes, source_url = excluded.source_url, checked_at = excluded.checked_at`,
        { ...v, w: ws(), k: cur.seed_key }).lastInsertRowid) || get<{ id: number }>('SELECT id FROM ffm_suppliers WHERE workspace_id = @w AND seed_key = @k', { w: ws(), k: cur.seed_key })!.id;
    }
    run(`UPDATE ffm_suppliers SET name = @name, aliases = @aliases, kind = @kind, country = @country, regions = @regions, products = @products, proc_min = @pmin, proc_max = @pmax,
         ship_min = @smin, ship_max = @smax, fingerprints = @fp, blanks = @blanks, notes = @notes, source_url = @src, checked_at = @checked WHERE id = @id`, { ...v, id });
    return id;
  }
  return Number(run(`INSERT INTO ffm_suppliers(workspace_id, name, aliases, kind, country, regions, products, proc_min, proc_max, ship_min, ship_max, fingerprints, blanks, notes, source_url, checked_at)
    VALUES (@w, @name, @aliases, @kind, @country, @regions, @products, @pmin, @pmax, @smin, @smax, @fp, @blanks, @notes, @src, @checked)`, { ...v, w: ws() }).lastInsertRowid);
}

/** Ẩn xưởng khỏi danh bạ của khách (xưởng chung: tạo bản riêng đã ẩn). */
export function archiveSupplier(id: number, archived: boolean): void {
  const cur = get<{ workspace_id: number | null; seed_key: string | null }>('SELECT workspace_id, seed_key FROM ffm_suppliers WHERE id = @id AND (workspace_id IS NULL OR workspace_id = @w)', { id, w: ws() });
  if (!cur) throw Object.assign(new Error('Không có xưởng này.'), { status: 404 });
  if (cur.workspace_id == null) {
    run(`INSERT INTO ffm_suppliers(workspace_id, seed_key, name, aliases, kind, country, regions, products, proc_min, proc_max, ship_min, ship_max, fingerprints, blanks, notes, source_url, archived)
         SELECT @w, seed_key, name, aliases, kind, country, regions, products, proc_min, proc_max, ship_min, ship_max, fingerprints, blanks, notes, source_url, @a FROM ffm_suppliers WHERE id = @id
         ON CONFLICT(workspace_id, seed_key) DO UPDATE SET archived = @a`, { w: ws(), id, a: archived ? 1 : 0 });
  } else run('UPDATE ffm_suppliers SET archived = @a WHERE id = @id', { id, a: archived ? 1 : 0 });
}
