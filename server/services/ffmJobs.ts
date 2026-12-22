import { all, get, run, tx } from '../db.ts';
import { nowDb, parseJson } from '../util.ts';
import { getProfile, reviewPains, shopKey } from './ffm.ts';
import { alura, AluraError, etsyTarget, leadsReady, lookupShop, monthSpent, saveShop, scoredShops, searchShops } from './leads.ts';
import { addEvidence, guessSupplier } from './ffmSupplier.ts';
import { activeWorkspaces, runInWorkspace, ws } from './workspace.ts';
import { dual, recordRead, reviewPainsToObs, reviewRunToObs } from './obs.ts';

/**
 * Hàng đợi tra cứu dữ liệu Etsy cho phân hệ Tìm khách:
 * - lookup: nhập list (mỗi dòng một shop), kèm thông tin xưởng đã có (người liên hệ, ghi chú, nhóm).
 * - refresh: đo lại volume để có số đơn/ngày "đo thật".
 * - reviews: đọc review 90 ngày qua nguồn dữ liệu (lọc theo sao, chính xác hơn đọc mẫu).
 * Chạy nền theo nhịp giới hạn của nguồn, dừng khi chạm ngân sách tháng của workspace.
 */

export type ImportRow = { input: string; contact_name?: string; contact_email?: string; contact_phone?: string; contact_url?: string; note?: string; group?: string };
const JOB_COST: Record<string, number> = { lookup: 1, refresh: 1, reviews: 4 };
const REVIEW_WINDOW_DAYS = 90;

// ---------- nhập list ----------

/** Đọc bảng (dòng × cột) từ file CSV/Excel hoặc chữ dán: nhận diện cột, chuẩn hoá, đánh dấu trùng. */
export function previewImport(table: string[][]): {
  columns: Record<string, number | null>; rows: Array<ImportRow & { line: number; status: 'new' | 'dup' | 'dup_file' | 'invalid'; shop: string | null; shop_id?: number; fresh?: boolean }>;
  estimate: number; budget: { month: number; spent: number; left: number };
} {
  const clean = table.map((r) => r.map((c) => String(c ?? '').trim())).filter((r) => r.some(Boolean));
  const head = (clean[0] ?? []).map((h) => h.toLowerCase());
  const find = (re: RegExp) => { const i = head.findIndex((h) => re.test(h)); return i >= 0 ? i : null; };
  const hasHeader = head.some((h) => /link|url|shop|store|cửa hàng|tên|name|contact|email|ghi chú|note/.test(h)) && !head.some((h) => /etsy\.com/.test(h));
  const columns: Record<string, number | null> = hasHeader ? {
    input: find(/link|url|shop|store|cửa hàng|etsy/),
    contact_name: find(/người liên hệ|contact|owner|chủ|họ tên|full name|^name$|^tên$/),
    contact_email: find(/e-?mail/),
    contact_phone: find(/phone|sđt|số điện thoại|điện thoại|whatsapp|zalo/),
    contact_url: find(/facebook|fb|instagram|profile|hồ sơ|social/),
    note: find(/ghi chú|note|comment|nhận xét/),
    group: find(/nhóm|group|tag|phân loại|segment/),
  } : { input: null, contact_name: null, contact_email: null, contact_phone: null, contact_url: null, note: null, group: null };
  const body = hasHeader ? clean.slice(1) : clean;
  // Cột shop: ưu tiên cột có nhiều link etsy.com nhất (file hay có cả cột tên lẫn cột link), rồi tới cột có tiêu đề link/url.
  if (hasHeader) {
    const width = Math.max(0, ...clean.map((r) => r.length));
    let best = -1, bestN = 0;
    for (let c = 0; c < width; c++) {
      const n = body.slice(0, 200).filter((r) => /etsy\.com/i.test(r[c] ?? '')).length;
      if (n > bestN) { best = c; bestN = n; }
    }
    if (best >= 0) columns.input = best;
    else { const byLink = find(/link|url/); if (byLink != null) columns.input = byLink; }
  }
  const existing = new Map(all<{ id: number; name: string; last_checked: string | null }>("SELECT id, name, last_checked FROM lead_shops WHERE workspace_id = @w AND platform = 'etsy' AND name IS NOT NULL", { w: ws() })
    .map((r) => [shopKey(r.name), r]));
  const seen = new Set<string>();
  const rows = body.slice(0, 5000).map((r, i) => {
    // Không có cột link rõ ràng: lấy ô đầu tiên trông như link/tên shop Etsy.
    const pick = (k: string) => (columns[k] != null ? r[columns[k]!] ?? '' : '');
    const input = columns.input != null ? pick('input') : r.find((c) => etsyTarget(c)) ?? r[0] ?? '';
    const t = etsyTarget(input);
    const key = t?.name ? shopKey(t.name) : t?.url ?? '';
    const ex = t?.name ? existing.get(key) : undefined;
    const status: 'new' | 'dup' | 'dup_file' | 'invalid' = !t ? 'invalid' : seen.has(key) ? 'dup_file' : ex ? 'dup' : 'new';
    if (t) seen.add(key);
    const email = pick('contact_email') || r.find((c) => /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(c)) || '';
    return {
      line: i + (hasHeader ? 2 : 1), input, shop: t?.name ?? (t ? t.url : null), status, shop_id: ex?.id,
      fresh: !!ex?.last_checked && Date.now() - Date.parse(ex.last_checked.replace(' ', 'T') + 'Z') < 7 * 86_400_000,
      contact_name: pick('contact_name') || undefined, contact_email: email || undefined, contact_phone: pick('contact_phone') || undefined,
      contact_url: /^https?:\/\//.test(pick('contact_url')) ? pick('contact_url') : undefined, note: pick('note') || undefined, group: pick('group') || undefined,
    };
  });
  const p = getProfile();
  const spent = monthSpent();
  const estimate = rows.filter((r) => r.status === 'new' || (r.status === 'dup' && !r.fresh)).length;
  return { columns, rows, estimate, budget: { month: p.budget_month, spent, left: Math.max(0, p.budget_month - spent) } };
}

/** Xác nhận nhập: tạo một đợt nhập, đưa các dòng cần tra vào hàng đợi; dòng trùng còn mới thì chỉ ghép thông tin. */
export function commitImport(name: string, rows: ImportRow[]): { batch_id: number; queued: number; merged: number } {
  const prev = previewImport([['link', 'contact', 'email', 'phone', 'profile', 'note', 'group'],
    ...rows.map((r) => [r.input, r.contact_name ?? '', r.contact_email ?? '', r.contact_phone ?? '', r.contact_url ?? '', r.note ?? '', r.group ?? ''])]);
  let queued = 0, merged = 0;
  const batch = Number(run('INSERT INTO lead_batches(workspace_id, name, total) VALUES (@w, @n, @t)', { w: ws(), n: name.slice(0, 120) || `Nhập ${nowDb().slice(0, 10)}`, t: prev.rows.length }).lastInsertRowid);
  tx(() => {
    for (const r of prev.rows) {
      if (r.status === 'invalid' || r.status === 'dup_file') continue;
      const meta = { contact_name: r.contact_name, contact_email: r.contact_email, contact_phone: r.contact_phone, contact_url: r.contact_url, note: r.note, group: r.group, batch: name };
      if (r.status === 'dup' && r.fresh && r.shop_id) { applyMeta(r.shop_id, meta); merged++; continue; }
      run("INSERT INTO lead_jobs(workspace_id, batch_id, kind, input, shop_id, meta) VALUES (@w, @b, 'lookup', @i, @s, @m)", { w: ws(), b: batch, i: r.input, s: r.shop_id ?? null, m: meta });
      queued++;
    }
  });
  return { batch_id: batch, queued, merged };
}

/** Ghép thông tin xưởng đã có vào lead (không ghi đè thông tin đang có). */
function applyMeta(shopId: number, m: Record<string, string | undefined>): void {
  run(`UPDATE lead_shops SET contact_name = COALESCE(contact_name, @cn), contact_email = COALESCE(contact_email, @ce), contact_phone = COALESCE(contact_phone, @cp),
         contact_url = COALESCE(contact_url, @cu), group_name = COALESCE(@g, group_name),
         note = CASE WHEN @n IS NULL OR instr(COALESCE(note, ''), @n) > 0 THEN note WHEN note IS NULL OR note = '' THEN @n ELSE note || char(10) || @n END
       WHERE id = @id`, { id: shopId, cn: m.contact_name ?? null, ce: m.contact_email ?? null, cp: m.contact_phone ?? null, cu: m.contact_url ?? null, g: m.group ?? null, n: m.note ?? null });
}

// ---------- đọc review qua nguồn dữ liệu ----------

type AluraReview = { id?: string; rating?: number | null; text?: string | null; created_at?: string | null; product?: { title?: string } | null };
type ReviewPage = { data?: AluraReview[]; summary?: { status?: string; count?: number | null; average?: number | null; distribution?: Record<string, number> | null; retry_after_seconds?: number | null } };

const ORIGIN_RE = /\b(?:(?:ship(?:ped|s)?|came|com(?:es|ing)|sent|arrived|mailed) (?:all the way )?from ([a-z][a-z .]{2,30}?)(?=[.,!;)]|\s(?:and|but|so|which|it|in|to|after|took)\b|$)|made in (china|vietnam|usa|the us|mexico|india|turkey|uk))/gi;

/** Review 90 ngày của shop: 1 lượt lấy tổng + phân bố sao, rồi mỗi mức 1–3 sao 1 lượt lấy chữ. Ước tính số review chê khâu xưởng cho cả cửa sổ. */
export async function fetchReviews(shopId: number): Promise<{ total: number; low: number; est_pain: number; cost: number }> {
  const s = get<{ ext_id: string; name: string }>("SELECT ext_id, name FROM lead_shops WHERE id = @id AND workspace_id = @w AND platform = 'etsy'", { id: shopId, w: ws() });
  if (!s) throw new AluraError('Không có shop Etsy này.', 'not_found', null, false, true);
  const from = new Date(Date.now() - REVIEW_WINDOW_DAYS * 86_400_000).toISOString().slice(0, 10);
  const path = `/research/shops/${encodeURIComponent(s.ext_id)}/reviews`;
  const first = await alura<ReviewPage>(path, { from, limit: 25, language: 'en' }, 'reviews');
  let cost = first.cost;
  const sum = first.body.summary;
  if (first.pending || sum?.status === 'pending' || sum?.count == null) throw new AluraError('Nguồn đang gom review của shop, sẽ thử lại.', 'pending', sum?.retry_after_seconds ?? first.retryAfter ?? 600);
  const dist = sum.distribution ?? {};
  const pages: Record<number, AluraReview[]> = {};
  const lowInFirst = (first.body.data ?? []).filter((r) => (r.rating ?? 5) <= 3);
  for (const star of [1, 2, 3]) {
    const n = Number(dist[String(star)] ?? 0);
    if (!n) continue;
    const have = lowInFirst.filter((r) => r.rating === star);
    // Trang đầu đã chứa đủ review mức sao này thì không gọi thêm.
    if (have.length >= Math.min(n, 25)) { pages[star] = have; continue; }
    const r = await alura<ReviewPage>(path, { from, rating: star, limit: 25, language: 'en' }, 'reviews');
    cost += r.cost;
    pages[star] = r.body.data ?? [];
  }
  let estPain = 0, painSample = 0, lowN = 0;
  const counts: Record<string, number> = {};
  const origins = new Map<string, string>();
  const readId = dual('data review read', () => recordRead({ entity_type: 'shop', entity_id: shopId, source_type: 'data_source_review', status: 'ok' }));
  tx(() => {
    for (const r of first.body.data ?? []) scanOrigin(r.text, origins);
    for (const [starS, list] of Object.entries(pages)) {
      const star = Number(starS);
      const n = Number(dist[starS] ?? 0);
      lowN += n;
      let pn = 0;
      for (const r of list) {
        scanOrigin(r.text, origins);
        const pains = reviewPains(r.text, r.rating ?? star);
        if (pains.length) { pn++; for (const p of pains) counts[p] = (counts[p] ?? 0) + 1; }
        const key = String(r.id ?? `${r.created_at}|${String(r.text ?? '').slice(0, 60)}`);
        run(`INSERT INTO lead_reviews(shop_id, ext_key, rating, text, item, author, reviewed_at, pains, src) VALUES (@s, @k, @r, @t, @i, NULL, @d, @p, 'data')
             ON CONFLICT(shop_id, ext_key) DO UPDATE SET pains = excluded.pains`,
          { s: shopId, k: key, r: r.rating ?? star, t: String(r.text ?? '').slice(0, 2000), i: r.product?.title?.slice(0, 200) ?? null, d: r.created_at?.slice(0, 10) ?? null, p: pains.length ? pains : null });
        if (pains.length) dual('data review pains', () => {
          const rid = get<{ id: number }>('SELECT id FROM lead_reviews WHERE shop_id = @s AND ext_key = @k', { s: shopId, k: key })?.id;
          reviewPainsToObs(shopId, { id: rid, rating: r.rating ?? star, text: r.text ?? null, reviewed_at: r.created_at?.slice(0, 10) ?? null, pains, src: 'data' }, { readId });
        });
      }
      painSample += pn;
      // Mẫu nhỏ hơn tổng thì ngoại suy theo tỉ lệ trong mẫu.
      if (list.length) estPain += (pn / list.length) * n;
    }
    const rr = run(`INSERT INTO lead_review_runs(shop_id, n, pain_n, low_n, avg_rating, counts, window_days, method, est_pain)
         VALUES (@s, @n, @pn, @low, @avg, @c, @wd, 'window', @ep)`,
      { s: shopId, n: Number(sum.count), pn: painSample, low: lowN, avg: sum.average ?? null, c: counts, wd: REVIEW_WINDOW_DAYS, ep: Math.round(estPain * 10) / 10 });
    void import('./derive.ts').then((m) => m.refreshDerivedLater([shopId])).catch(() => {});
    dual('data review window', () => reviewRunToObs(shopId, { id: Number(rr.lastInsertRowid), read_at: nowDb(), n: Number(sum.count), pain_n: painSample, low_n: lowN, window_days: REVIEW_WINDOW_DAYS, method: 'window', est_pain: Math.round(estPain * 10) / 10 },
      { from, to: nowDb().slice(0, 10) }, { readId }));
    run('UPDATE lead_shops SET reviews_read_at = @now WHERE id = @id', { now: nowDb(), id: shopId });
    for (const [place, quote] of origins) addEvidence(shopId, 'review_origin', place, quote, 'Review người mua');
  });
  guessSupplier(shopId);
  return { total: Number(sum.count), low: lowN, est_pain: estPain, cost };
}

function scanOrigin(text: string | null | undefined, out: Map<string, string>): void {
  const t = String(text ?? '');
  for (const m of t.matchAll(ORIGIN_RE)) {
    const place = (m[1] ?? m[2] ?? '').trim().toLowerCase().replace(/^the /, '');
    if (!place || /^(?:the )?(?:seller|shop|etsy|company|store|you|them|her|him|my|a |an )/.test(place)) continue;
    if (!out.has(place)) out.set(place, t.slice(Math.max(0, (m.index ?? 0) - 60), (m.index ?? 0) + m[0].length + 40).trim());
  }
}

// ---------- chạy hàng đợi ----------

type JobRow = { id: number; kind: string; input: string | null; shop_id: number | null; meta: string | null; attempts: number; batch_id: number | null };

/** Xử lý tối đa `max` việc của workspace hiện tại. Trả câu tóm tắt. */
export async function processJobs(max = 6): Promise<string> {
  if (!leadsReady()) return 'Chưa có khoá dữ liệu Etsy.';
  const p = getProfile();
  const jobs = all<JobRow>(`SELECT id, kind, input, shop_id, meta, attempts, batch_id FROM lead_jobs WHERE workspace_id = @w AND status IN ('queued', 'retry')
    AND (retry_at IS NULL OR retry_at <= datetime('now')) ORDER BY CASE kind WHEN 'lookup' THEN 0 WHEN 'refresh' THEN 1 ELSE 2 END, id LIMIT @n`, { w: ws(), n: max });
  if (!jobs.length) return 'Không có việc tra cứu.';
  let ok = 0, failed = 0, later = 0;
  for (const j of jobs) {
    if (monthSpent() + (JOB_COST[j.kind] ?? 1) > p.budget_month) {
      run("UPDATE lead_jobs SET status = 'retry', retry_at = datetime('now', '+6 hours'), error = 'Chạm ngân sách lượt tra tháng này (chỉnh ở Hồ sơ xưởng).' WHERE workspace_id = @w AND status IN ('queued', 'retry') AND (retry_at IS NULL OR retry_at <= datetime('now'))", { w: ws() });
      return `Dừng: chạm ngân sách ${p.budget_month} lượt/tháng. ${ok} việc xong.`;
    }
    try {
      if (j.kind === 'lookup') {
        const m = parseJson<Record<string, string | undefined>>(j.meta, {});
        const id = await lookupShop(j.input ?? '', m.batch ? `Nhập: ${m.batch}` : 'Nhập list', 'import');
        applyMeta(id, m);
        run("UPDATE lead_jobs SET status = 'done', shop_id = @s, finished_at = @now, error = NULL WHERE id = @id", { id: j.id, s: id, now: nowDb() });
      } else if (j.kind === 'refresh') {
        const s = get<{ url: string | null; name: string | null }>('SELECT url, name FROM lead_shops WHERE id = @id AND workspace_id = @w', { id: j.shop_id, w: ws() });
        if (s) await lookupShop(s.url ?? s.name ?? '', 'Cập nhật', 'refresh');
        run("UPDATE lead_jobs SET status = 'done', finished_at = @now, error = NULL WHERE id = @id", { id: j.id, now: nowDb() });
      } else if (j.kind === 'reviews') {
        await fetchReviews(j.shop_id!);
        run("UPDATE lead_jobs SET status = 'done', finished_at = @now, error = NULL WHERE id = @id", { id: j.id, now: nowDb() });
      }
      ok++;
    } catch (e) {
      const err = e as AluraError;
      // Nền móng: lần đọc lỗi được ghi lại, không tạo quan sát. Không tìm thấy shop ≠ lỗi tạm thời.
      if (j.shop_id) dual('job read fail', () => recordRead({ entity_type: 'shop', entity_id: j.shop_id!, source_type: j.kind === 'reviews' ? 'data_source_review' : 'data_source',
        status: err.notFound ? 'gone' : 'failed_transient', error: err.message }));
      if (err.fatal) {
        run("UPDATE lead_jobs SET status = 'retry', retry_at = datetime('now', '+12 hours'), error = @e WHERE workspace_id = @w AND status IN ('queued', 'retry')", { w: ws(), e: err.message });
        return `Dừng: ${err.message}`;
      }
      if (err.retryAfter && j.attempts < 8) {
        run("UPDATE lead_jobs SET status = 'retry', attempts = attempts + 1, retry_at = datetime('now', '+' || @s || ' seconds'), error = @e WHERE id = @id", { id: j.id, s: Math.round(err.retryAfter), e: err.message });
        later++;
        // Giới hạn chung của nguồn (tốc độ, số shop mới trong ngày): các việc sau cũng sẽ bị, dừng lượt này.
        if (err.code && err.code !== 'pending') break;
        continue;
      }
      run("UPDATE lead_jobs SET status = 'failed', attempts = attempts + 1, finished_at = @now, error = @e WHERE id = @id", { id: j.id, now: nowDb(), e: err.message });
      failed++;
    }
  }
  return `Tra cứu: ${ok} xong, ${later} thử lại sau, ${failed} lỗi.`;
}

/** Tiến độ hàng đợi + các đợt nhập gần đây (cho trang Lead). */
export function queueStatus() {
  const counts = Object.fromEntries(all<{ status: string; n: number }>("SELECT status, COUNT(*) n FROM lead_jobs WHERE workspace_id = @w AND created_at >= datetime('now', '-30 days') GROUP BY status", { w: ws() }).map((r) => [r.status, r.n]));
  const batches = all(`SELECT b.id, b.name, b.total, b.created_at,
      SUM(j.status = 'done') done, SUM(j.status IN ('queued', 'retry')) waiting, SUM(j.status = 'failed') failed, MAX(j.error) last_error
    FROM lead_batches b LEFT JOIN lead_jobs j ON j.batch_id = b.id WHERE b.workspace_id = @w GROUP BY b.id ORDER BY b.id DESC LIMIT 5`, { w: ws() });
  const p = getProfile();
  const waitingErr = get<{ error: string | null }>("SELECT error FROM lead_jobs WHERE workspace_id = @w AND status = 'retry' ORDER BY id DESC LIMIT 1", { w: ws() })?.error ?? null;
  const byKind = all<{ kind: string; n: number }>("SELECT kind, SUM(credits) n FROM lead_credits WHERE workspace_id = @w AND at >= strftime('%Y-%m-01', 'now') GROUP BY kind", { w: ws() });
  return { counts, batches, waiting_reason: waitingErr, budget: { month: p.budget_month, spent: monthSpent(), by_kind: byKind } };
}

export function batchFailures(batchId: number) {
  return all("SELECT input, error FROM lead_jobs WHERE workspace_id = @w AND batch_id = @b AND status = 'failed' ORDER BY id", { w: ws(), b: batchId });
}

// ---------- lên lịch tự động ----------

/** Mỗi ngày: xếp việc đo lại volume và đọc review cho shop đáng theo dõi, trong ngân sách còn lại. */
export function planLeadJobs(): string {
  const p = getProfile();
  let left = p.budget_month - monthSpent() - (get<{ n: number }>(`SELECT COALESCE(SUM(CASE kind WHEN 'reviews' THEN 4 ELSE 1 END), 0) n FROM lead_jobs WHERE workspace_id = @w AND status IN ('queued', 'retry')`, { w: ws() })!.n);
  if (left <= 0) return 'Hết ngân sách tháng, không xếp việc mới.';
  const shops = scoredShops("platform = 'etsy'").filter((s) => ['hot', 'warm', 'later'].includes(s.grade) && !['rejected', 'customer'].includes(s.status));
  const queued = new Set(all<{ shop_id: number; kind: string }>("SELECT shop_id, kind FROM lead_jobs WHERE workspace_id = @w AND status IN ('queued', 'retry') AND shop_id IS NOT NULL", { w: ws() }).map((r) => `${r.kind}:${r.shop_id}`));
  const days = (iso: string | null) => (iso ? (Date.now() - Date.parse(iso.replace(' ', 'T') + 'Z')) / 86_400_000 : Infinity);
  let refresh = 0, reviews = 0;
  const rank = (g: string) => (g === 'hot' ? 0 : g === 'warm' ? 1 : 2);
  shops.sort((a, b) => rank(a.grade) - rank(b.grade) || b.score - a.score);
  // Đo lại: Nóng/Ấm dày gấp đôi.
  if (p.refresh_days > 0) {
    for (const s of shops) {
      const every = s.grade === 'later' ? p.refresh_days * 2 : Math.max(2, Math.round(p.refresh_days / 2));
      if (left < 1 || queued.has(`refresh:${s.id}`) || days(s.last_checked) < every) continue;
      run("INSERT INTO lead_jobs(workspace_id, kind, shop_id) VALUES (@w, 'refresh', @s)", { w: ws(), s: s.id });
      left -= 1; refresh++;
    }
  }
  // Review: shop đủ ngưỡng, sản phẩm không lệch hồ sơ, 30 ngày đọc một lần.
  for (const s of shops) {
    if (left < 4 || s.fit === 'low' || queued.has(`reviews:${s.id}`) || days(s.reviews_read_at) < 30) continue;
    if (s.per_day != null && s.per_day < p.min_per_day) continue;
    run("INSERT INTO lead_jobs(workspace_id, kind, shop_id) VALUES (@w, 'reviews', @s)", { w: ws(), s: s.id });
    left -= 4; reviews++;
  }
  return `Xếp ${refresh} việc đo lại volume, ${reviews} việc đọc review.`;
}

/** Từ khoá tìm shop cho từng loại sản phẩm trong hồ sơ. */
const FIND_KEYWORDS: Record<string, string[]> = {
  apparel: ['custom shirt', 'personalized sweatshirt'], drinkware: ['personalized tumbler', 'custom mug'], wallart: ['custom canvas', 'personalized wall art'],
  ornament: ['personalized ornament'], textile: ['custom blanket', 'personalized pillow'], acrylic: ['acrylic plaque', 'personalized night light'],
  sign: ['custom wood sign', 'personalized metal sign'], jewelry: ['personalized necklace'], phonecase: ['custom phone case'], mat: ['custom doormat'],
  bag: ['custom tote bag'], paper: ['custom stickers'], pet: ['custom pet portrait'], puzzle: ['custom photo puzzle'],
};

/** Mỗi tuần: tìm shop mới theo sản phẩm trong hồ sơ (10 lượt/trang) và shop tương tự shop điểm cao (10 lượt/trang), trong giới hạn lượt/tuần. */
export async function autoFind(): Promise<string> {
  const p = getProfile();
  if (!p.auto_find_weekly || !leadsReady()) return 'Tự tìm shop đang tắt.';
  const weekSpent = get<{ n: number }>("SELECT COALESCE(SUM(credits), 0) n FROM lead_credits WHERE workspace_id = @w AND kind IN ('autofind', 'similar') AND at >= datetime('now', '-7 days')", { w: ws() })!.n;
  let left = Math.min(p.auto_find_weekly - weekSpent, p.budget_month - monthSpent());
  if (left < 10) return 'Tuần này đã dùng hết lượt tự tìm.';
  let added = 0;
  const out: string[] = [];
  // 1. Shop tương tự shop tốt nhất (khách hiện tại hoặc shop Nóng/Ấm điểm cao) — sát hồ sơ khách tốt hơn tìm từ khoá.
  const seeds = scoredShops("platform = 'etsy'").filter((s) => s.grade === 'customer' || s.grade === 'hot' || s.grade === 'warm').sort((a, b) => b.score - a.score).slice(0, 2);
  for (const s of seeds) {
    if (left < 10) break;
    try {
      const r = await alura<{ data?: Array<Record<string, unknown>> }>(`/research/shops/${encodeURIComponent(s.ext_id)}/similar`, { limit: 25 }, 'similar');
      left -= r.cost || 10;
      for (const x of r.body.data ?? []) {
        const existed = get("SELECT 1 FROM lead_shops WHERE workspace_id = @w AND platform = 'etsy' AND ext_id = @e", { w: ws(), e: String(x.id ?? '') });
        saveShop(x as Parameters<typeof saveShop>[0], `Tương tự ${s.name}`);
        if (!existed) added++;
      }
      out.push(`tương tự ${s.name}`);
    } catch (e) { out.push(`lỗi ${(e as Error).message}`); break; }
  }
  // 2. Từ khoá theo sản phẩm (luân phiên theo tuần), lọc ngưỡng volume và thị trường đầu tiên.
  const kws = p.products.flatMap((k) => FIND_KEYWORDS[k] ?? []);
  const week = Math.floor(Date.now() / (7 * 86_400_000));
  for (let i = 0; i < kws.length && left >= 10; i++) {
    const q = kws[(week + i) % kws.length];
    try {
      const r = await searchShops({ q, min_per_day: p.min_per_day, country: p.markets.length === 1 ? p.markets[0] : undefined, source: `Tự tìm: ${q}`, kind: 'autofind' });
      left -= r.cost || 10;
      added += r.added;
      out.push(`"${q}" +${r.added}`);
    } catch (e) { out.push(`lỗi ${(e as Error).message}`); break; }
  }
  return `Tự tìm: thêm ${added} shop mới (${out.join(', ')}).`;
}

/** Chạy cho mọi workspace bật Tìm khách FFM. */
export async function forFfmWorkspaces(fn: () => Promise<string> | string): Promise<string> {
  const out: string[] = [];
  for (const w of activeWorkspaces()) {
    if (!get<{ n: number }>('SELECT leads_enabled n FROM workspaces WHERE id = @w', { w: w.id })?.n) continue;
    try { out.push(`[${w.name}] ${await runInWorkspace(w.id, fn)}`); } catch (e) { out.push(`[${w.name}] lỗi: ${(e as Error).message}`); }
  }
  return out.join('\n') || 'Không có khách bật Tìm khách FFM.';
}

