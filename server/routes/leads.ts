import { Router } from 'express';
import { all, get, run } from '../db.ts';
import { creditInfo, leadsReady, lookupShop, refreshShop, scoredShops, searchShops, tiersOf } from '../services/leads.ts';
import { addListingEvidence, DEFAULT_PROFILE, GRADE_LABEL, getProfile, METHODS, PRODUCTS, REVIEW_PAINS, REVIEW_TASK, saveHeaderSnapshot, saveProfile, savePage, shopReviews, SOLVES, type Grade } from '../services/ffm.ts';
import { parseShopHeader } from '../services/volume.ts';
import { RULE_FIELDS, RULE_KIND_LABEL, RULE_OPS } from '../services/leadRules.ts';
import { deleteSeller, groupShops, listSellers, renameSeller, setShopSeller, suggestSellers } from '../services/sellers.ts';
import { applyCalibration, calibration, testRules } from '../services/calibration.ts';
import { batchFailures, commitImport, fetchReviews, previewImport, processJobs, queueStatus, type ImportRow } from '../services/ffmJobs.ts';
import { addEvidence, archiveSupplier, guessAccuracy, guessSupplier, parseEtsyText, saveSupplier, suppliers, syncPodDirectory, type Guess } from '../services/ffmSupplier.ts';
import { isOperator, userOf } from '../services/auth.ts';
import { ACTIVITY_KINDS, activities, addActivity, draftOpener, setCare, todayList } from '../services/ffmCare.ts';
import { parseJson } from '../util.ts';
import { PAINS, type PainKey } from '../services/pains.ts';
import { aiReviewIntents, filteredCounts, FIT_LABEL, intentItems, leadFromItem, LEVEL_LABEL, STAGE_LABEL } from '../services/intent.ts';
import { accuracyReport, ITEM_REASONS, itemFeedback, SHOP_REASONS, shopFeedback } from '../services/feedback.ts';
import { ws } from '../services/workspace.ts';
import { dual, recordRead } from '../services/obs.ts';
import { h } from './h.ts';

/** Kiểm tra lead (shop Etsy của seller tiềm năng). Ghi (tìm, thêm, cập nhật, đổi trạng thái) cần quyền Biên tập. */
export const leads = Router();

const bad = (msg: string, status = 400) => Object.assign(new Error(msg), { status });
const STATUSES = ['new', 'watching', 'qualified', 'rejected', 'contacted', 'customer'];
const STATUS_VI: Record<string, string> = { new: 'Mới', watching: 'Đang theo dõi', qualified: 'Đủ chuẩn', rejected: 'Không đạt', contacted: 'Đã liên hệ', customer: 'Thành khách' };
/** Sắp theo điểm: shop bị loại (dưới ngưỡng, không có đơn, đang là khách) xuống cuối. */
const gradeRank = (g: Grade) => (['hot', 'warm', 'later'].includes(g) ? 1 : 0);

// ---------- Hồ sơ xưởng ----------
leads.get('/ffm/profile', h((_req, res) => {
  res.json({
    profile: getProfile(), defaults: DEFAULT_PROFILE,
    products: PRODUCTS.map((p) => ({ key: p.key, label: p.label })),
    review_pains: REVIEW_PAINS.map((p) => ({ key: p.key, label: p.label })),
    methods: METHODS, solves: SOLVES,
    review_task: REVIEW_TASK,
    rule_fields: RULE_FIELDS, rule_ops: RULE_OPS, rule_kinds: RULE_KIND_LABEL,
  });
}));
leads.put('/ffm/profile', h((req, res) => res.json({ profile: saveProfile(req.body ?? {}) })));

leads.get('/leads/summary', h((_req, res) => {
  const shops = scoredShops();
  const count = (f: (s: (typeof shops)[number]) => boolean) => shops.filter(f).length;
  res.json({
    ready: leadsReady(),
    credits: creditInfo(),
    tiers: tiersOf(),
    profile_configured: getProfile().configured,
    total: shops.length,
    by_tier: { A: count((s) => s.tier === 'A'), B: count((s) => s.tier === 'B'), C: count((s) => s.tier === 'C'), unknown: count((s) => s.tier === 'unknown') },
    by_grade: Object.fromEntries((Object.keys(GRADE_LABEL) as Grade[]).map((g) => [g, count((s) => s.grade === g)])),
    reviews_read: count((s) => !!s.reviews_read_at),
    profile_read: count((s) => !!s.profile_read_at),
    supplier_known: count((s) => !!s.supplier?.name),
    queue: queueStatus(),
    by_status: Object.fromEntries(STATUSES.map((st) => [st, count((s) => s.status === st)])),
    searches: all('SELECT query, results, credits, created_at FROM lead_searches WHERE workspace_id = @w ORDER BY id DESC LIMIT 10', { w: ws() }),
  });
}));

leads.get('/leads/shops', h((req, res) => {
  const where: string[] = [];
  const p: Record<string, unknown> = {};
  if (req.query.status && STATUSES.includes(String(req.query.status))) { where.push('status = @st'); p.st = String(req.query.status); }
  if (req.query.q) { where.push('(name LIKE @q OR title LIKE @q OR note LIKE @q)'); p.q = `%${String(req.query.q)}%`; }
  let rows = scoredShops(where.join(' AND ') || '1=1', p);
  if (req.query.tier) rows = rows.filter((r) => r.tier === req.query.tier);
  if (req.query.fit) rows = rows.filter((r) => r.fit === req.query.fit);
  if (req.query.grade) rows = rows.filter((r) => r.grade === req.query.grade);
  if (req.query.group) rows = rows.filter((r) => r.group_name === req.query.group);
  if (req.query.assignee) rows = rows.filter((r) => r.assignee === req.query.assignee);
  if (req.query.supplier) rows = rows.filter((r) => r.supplier?.name === req.query.supplier);
  const fitRank = { high: 2, partial: 1, low: 0 } as const;
  const sort = String(req.query.sort ?? 'score');
  const gr = (g: Grade) => ({ hot: 3, warm: 2, later: 1 } as Record<string, number>)[g] ?? 0;
  rows.sort((a, b) => sort === 'score' ? gr(b.grade) - gr(a.grade) || b.score - a.score || (b.intent_score ?? -1) - (a.intent_score ?? -1) || (b.per_day ?? -1) - (a.per_day ?? -1)
    : sort === 'intent' ? (b.intent_score ?? -1) - (a.intent_score ?? -1) || b.score - a.score
    : sort === 'fit'
    ? fitRank[b.fit] - fitRank[a.fit] || (b.per_day ?? -1) - (a.per_day ?? -1)
    : sort === 'sales' ? Number(b.sales_lifetime ?? -1) - Number(a.sales_lifetime ?? -1)
    : sort === 'newest' ? String(b.first_seen).localeCompare(String(a.first_seen))
    : (b.per_day ?? -1) - (a.per_day ?? -1));
  res.json(rows);
}));

leads.get('/leads/shops/:id', h((req, res) => {
  const id = Number(req.params.id);
  const shop = scoredShops('id = @id', { id })[0];
  if (!shop) throw bad('Không có shop này', 404);
  const raw = get<{ supplier_guess: string | null; capture_quality: string | null; capture_retry_at: string | null }>('SELECT supplier_guess, capture_quality, capture_retry_at FROM lead_shops WHERE id = @id', { id });
  res.json({
    shop, reviews: shopReviews(id), activities: activities(id), activity_kinds: ACTIVITY_KINDS,
    supplier_guess: parseJson<Guess | null>(raw?.supplier_guess, null),
    capture: { quality: raw?.capture_quality ?? null, retry_at: raw?.capture_retry_at ?? null },
    evidence: all('SELECT id, kind, value, detail, source, seen_at, quality FROM lead_evidence WHERE shop_id = @id ORDER BY seen_at DESC LIMIT 80', { id }),
    history: all('SELECT as_of, sales_lifetime, reviews, est_monthly, active_listings FROM lead_snapshots WHERE shop_id = @id ORDER BY as_of DESC', { id }),
  });
}));

leads.patch('/leads/shops/:id', h((req, res) => {
  const id = Number(req.params.id);
  const cur = get<{ status: string; note: string | null }>('SELECT status, note FROM lead_shops WHERE id = @id AND workspace_id = @w', { id, w: ws() });
  if (!cur) throw bad('Không có shop này', 404);
  const status = req.body?.status !== undefined ? String(req.body.status) : cur.status;
  if (!STATUSES.includes(status)) throw bad('Trạng thái không hợp lệ');
  const note = req.body?.note !== undefined ? String(req.body.note).slice(0, 2000) : cur.note;
  run('UPDATE lead_shops SET status = @s, note = @n WHERE id = @id', { s: status, n: note, id });
  // Phản hồi cho trang Độ chính xác: Không đạt kèm lý do; Đủ chuẩn / Đã liên hệ / Thành khách là Đạt.
  if (req.body?.status !== undefined && (status !== cur.status || req.body?.reason !== undefined)) shopFeedback(id, status, req.body?.reason, req.body?.reason_note, userOf(req)?.name ?? null);
  res.json({ ok: true });
}));

leads.delete('/leads/shops/:id', h((req, res) => {
  const r = run('DELETE FROM lead_shops WHERE id = @id AND workspace_id = @w', { id: Number(req.params.id), w: ws() });
  if (!r.changes) throw bad('Không có shop này', 404);
  res.json({ ok: true });
}));

leads.post('/leads/search', h(async (req, res) => res.json(await searchShops(req.body ?? {}))));

leads.post('/leads/shops', h(async (req, res) => {
  const lines = String(req.body?.url ?? '').split(/[\s,;]+/).filter(Boolean).slice(0, 20);
  if (!lines.length) throw bad('Dán link shop Etsy.');
  const out: Array<{ url: string; id?: number; error?: string }> = [];
  for (const u of lines) {
    try { out.push({ url: u, id: await lookupShop(u) }); } catch (e) { out.push({ url: u, error: (e as Error).message }); }
  }
  res.json(out);
}));

leads.post('/leads/shops/:id/refresh', h(async (req, res) => {
  await refreshShop(Number(req.params.id));
  res.json({ ok: true });
}));

// ---------- Khách đang bực đối thủ ----------

leads.get('/pains', h((req, res) => {
  const days = Math.max(1, Math.min(365, Number(req.query.days) || 30));
  const everything = intentItems(days);
  // Số đếm theo mức tính trên mọi mục (trừ bài trùng); danh sách theo mức đang chọn (mặc định: P1–P3).
  const all_ = everything.filter((r) => r.dupes !== -1);
  const level = String(req.query.level ?? '');
  let rows = all_.filter((r) => (level === 'X' ? r.level === 'X' : level ? r.level === level : r.level !== 'X' && r.level !== 'P4'));
  if (req.query.pain) rows = rows.filter((r) => (req.query.pain === 'other' ? !r.pains.length : r.pains.includes(String(req.query.pain) as PainKey)));
  if (req.query.competitor) rows = rows.filter((r) => r.competitor_id === Number(req.query.competitor));
  if (req.query.contact === '1') rows = rows.filter((r) => r.author_url);
  if (req.query.unrated === '1') rows = rows.filter((r) => !r.feedback);
  rows.sort(req.query.sort === 'newest' ? (a, b) => String(b.seen_at).localeCompare(String(a.seen_at)) : (a, b) => b.score_now - a.score_now || String(b.seen_at).localeCompare(String(a.seen_at)));
  const live = all_.filter((r) => r.level !== 'X');
  const count = <K extends string | number>(key: (r: (typeof all_)[number]) => K[]) => {
    const m = new Map<K, number>();
    for (const r of live) for (const k of key(r)) m.set(k, (m.get(k) ?? 0) + 1);
    return m;
  };
  const byPain = count((r) => (r.pains.length ? r.pains : r.level === 'P3' ? ['other' as const] : []));
  const byComp = new Map<number, { id: number; name: string; n: number; recent: number; is_group: boolean; weight: number }>();
  const weekAgo = Date.now() - 7 * 86_400_000;
  for (const r of live) {
    const g = byComp.get(r.competitor_id) ?? { id: r.competitor_id, name: r.competitor, n: 0, recent: 0, is_group: r.is_group, weight: r.weight };
    g.n++;
    if (r.seen_at && Date.parse(r.seen_at.replace(' ', 'T') + 'Z') >= weekAgo) g.recent++;
    byComp.set(r.competitor_id, g);
  }
  const byLevel = Object.fromEntries((['P1', 'P2', 'P3', 'P4', 'X'] as const).map((l) => [l, all_.filter((r) => r.level === l).length]));
  res.json({
    enabled: !!get<{ n: number }>('SELECT pain_enabled n FROM workspaces WHERE id = @w', { w: ws() })?.n,
    days,
    total: live.length,
    with_contact: live.filter((r) => r.author_url).length,
    by_level: byLevel,
    levels: LEVEL_LABEL, stages: STAGE_LABEL, fits: FIT_LABEL,
    pains: [...PAINS.filter((p) => p.key !== 'switch').map((p) => ({ key: p.key, label: p.label, n: byPain.get(p.key) ?? 0 })), { key: 'other', label: 'Phàn nàn khác', n: byPain.get('other') ?? 0 }],
    competitors: [...byComp.values()].sort((a, b) => b.n - a.n),
    filtered: filteredCounts(days),
    reasons: ITEM_REASONS,
    comments: rows.slice(0, 300),
  });
}));

/** Tạo lead (liên hệ tay) từ comment hoặc bài trong group. */
leads.post('/pains/:type/:id/lead', h((req, res) => {
  const type = req.params.type === 'post' ? 'post' : 'comment';
  res.json({ id: leadFromItem(type, Number(req.params.id)) });
}));
leads.post('/pains/:id/lead', h((req, res) => res.json({ id: leadFromItem('comment', Number(req.params.id)) })));
/** Sales chấm Đạt / Không đạt (kèm lý do, ghi chú). verdict rỗng = bỏ chấm. */
leads.post('/pains/:type/:id/feedback', h((req, res) => {
  const type = req.params.type === 'post' ? 'post' : 'comment';
  itemFeedback(type, Number(req.params.id), req.body ?? {}, userOf(req)?.name ?? null);
  res.json({ ok: true });
}));
/** AI đọc lại ngay các mục lưng chừng (không đợi tác vụ mỗi giờ). */
leads.post('/pains/ai', h(async (_req, res) => res.json({ message: await aiReviewIntents(40) })));

leads.get('/ffm/accuracy', h((_req, res) => res.json({ ...accuracyReport(), shop_reasons: SHOP_REASONS, item_reasons: ITEM_REASONS })));

/** Gắn link shop Etsy cho lead tạo từ comment: tra số liệu (1 lượt), chuyển kênh liên hệ + nỗi đau sang bản ghi shop. */
leads.post('/leads/shops/:id/link', h(async (req, res) => {
  const id = Number(req.params.id);
  const c = get<{ contact_name: string | null; contact_url: string | null; pain: string | null; pain_text: string | null; comment_id: number | null; status: string; note: string | null; source: string | null }>(
    "SELECT contact_name, contact_url, pain, pain_text, comment_id, status, note, source FROM lead_shops WHERE id = @id AND workspace_id = @w AND platform = 'contact'", { id, w: ws() });
  if (!c) throw bad('Không có lead này', 404);
  const shopId = await lookupShop(String(req.body?.url ?? ''), c.source ?? 'Thêm tay');
  run(`UPDATE lead_shops SET contact_name = COALESCE(contact_name, @cn), contact_url = COALESCE(contact_url, @cu), pain = COALESCE(pain, @p), pain_text = COALESCE(pain_text, @pt),
         comment_id = COALESCE(comment_id, @cid), note = COALESCE(note, @note), status = CASE WHEN status = 'new' THEN @st ELSE status END, source = @src WHERE id = @sid`,
    { cn: c.contact_name, cu: c.contact_url, p: c.pain, pt: c.pain_text, cid: c.comment_id, note: c.note, st: c.status, src: c.source, sid: shopId });
  run('DELETE FROM lead_shops WHERE id = @id', { id });
  res.json({ id: shopId });
}));

// ---------- Nhập list (CSV / Excel / dán) ----------

/** File gửi lên dạng base64 (Excel) hoặc chữ (CSV/dán) → bảng dòng × cột. */
async function readTable(b: { text?: unknown; data_base64?: unknown; filename?: unknown }): Promise<string[][]> {
  const name = String(b.filename ?? '').toLowerCase();
  if (b.data_base64 && /\.xlsx$/.test(name)) {
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(String(b.data_base64), 'base64') as unknown as ArrayBuffer);
    const sh = wb.worksheets[0];
    if (!sh) return [];
    const out: string[][] = [];
    sh.eachRow({ includeEmpty: false }, (row) => {
      const cells: string[] = [];
      row.eachCell({ includeEmpty: true }, (cell, col) => {
        const v = cell.value as unknown;
        const t = v && typeof v === 'object' ? ((v as { hyperlink?: string; text?: unknown; result?: unknown }).hyperlink ?? String((v as { text?: unknown; result?: unknown }).text ?? (v as { result?: unknown }).result ?? '')) : String(v ?? '');
        cells[col - 1] = t;
      });
      out.push(Array.from(cells, (x) => x ?? ''));
    });
    return out.slice(0, 5001);
  }
  if (b.data_base64 && /\.xls$/.test(name)) throw bad('File .xls cũ chưa đọc được: mở bằng Excel rồi lưu lại dạng .xlsx hoặc .csv.');
  const text = b.data_base64 ? Buffer.from(String(b.data_base64), 'base64').toString('utf8') : String(b.text ?? '');
  return parseCsv(text.replace(/^﻿/, '')).slice(0, 5001);
}

/** CSV/TSV đơn giản (có ngoặc kép), tự nhận dấu phân cách; chữ dán mỗi dòng một link cũng chạy. */
function parseCsv(text: string): string[][] {
  const first = text.split(/\r?\n/, 1)[0] ?? '';
  const sep = (first.match(/\t/g)?.length ?? 0) > 0 ? '\t' : (first.match(/;/g)?.length ?? 0) > (first.match(/,/g)?.length ?? 0) ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch; continue; }
    if (ch === '"' && !cell) q = true;
    else if (ch === sep) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

leads.post('/leads/import/preview', h(async (req, res) => res.json(previewImport(await readTable(req.body ?? {})))));
leads.post('/leads/import/commit', h((req, res) => {
  const rows = Array.isArray(req.body?.rows) ? (req.body.rows as ImportRow[]).slice(0, 5000) : [];
  if (!rows.length) throw bad('Không có dòng nào để nhập.');
  res.json(commitImport(String(req.body?.name ?? ''), rows));
}));
leads.get('/leads/queue', h((_req, res) => res.json(queueStatus())));
leads.get('/leads/import/:id/failed', h((req, res) => res.json(batchFailures(Number(req.params.id)))));
/** Chạy hàng đợi ngay (không chờ lịch 2 phút). */
leads.post('/leads/import/run', h(async (_req, res) => res.json({ message: await processJobs(6) })));
/** Đọc review 90 ngày của một shop qua nguồn dữ liệu (khoảng 2–4 lượt). */
leads.post('/leads/shops/:id/reviews', h(async (req, res) => {
  const id = Number(req.params.id);
  if (!get('SELECT 1 FROM lead_shops WHERE id = @id AND workspace_id = @w', { id, w: ws() })) throw bad('Không có shop này', 404);
  res.json(await fetchReviews(id));
}));

// ---------- Chăm sóc lead ----------
leads.get('/leads/today', h((_req, res) => res.json(todayList())));
leads.post('/leads/shops/:id/activities', h((req, res) => {
  const b = req.body ?? {};
  addActivity(Number(req.params.id), String(b.kind ?? 'note'), String(b.text ?? ''), (req as unknown as { user?: { name?: string } }).user?.name ?? null, b.next_action_at === undefined ? undefined : b.next_action_at || null);
  res.json({ ok: true, activities: activities(Number(req.params.id)) });
}));
leads.patch('/leads/shops/:id/care', h((req, res) => { setCare(Number(req.params.id), req.body ?? {}); res.json({ ok: true }); }));
leads.post('/leads/shops/:id/opener', h(async (req, res) => res.json(await draftOpener(Number(req.params.id)))));

// ---------- Danh bạ xưởng + đoán xưởng ----------
leads.get('/ffm/suppliers', h((req, res) => {
  const list = suppliers(req.query.archived === '1');
  const using = new Map<string, number>();
  for (const s of scoredShops("platform = 'etsy'")) if (s.supplier?.name && (s.supplier.confirmed || s.supplier.p >= 0.4)) using.set(s.supplier.name, (using.get(s.supplier.name) ?? 0) + 1);
  res.json({ suppliers: list.map((s) => ({ ...s, shared: s.workspace_id == null, leads: using.get(s.name) ?? 0 })), accuracy: guessAccuracy(), products: PRODUCTS.map((p) => ({ key: p.key, label: p.label })) });
}));
leads.post('/ffm/suppliers', h((req, res) => res.json({ id: saveSupplier(null, req.body ?? {}) })));
leads.put('/ffm/suppliers/:id', h((req, res) => res.json({ id: saveSupplier(Number(req.params.id), req.body ?? {}) })));
leads.post('/ffm/suppliers/:id/archive', h((req, res) => { archiveSupplier(Number(req.params.id), req.body?.archived !== false); res.json({ ok: true }); }));
/** Cập nhật số liệu tham khảo (PrintOnDemandDirectory, CC BY 4.0) cho danh bạ chung: chỉ Vận hành. */
leads.post('/ffm/suppliers/sync-ref', h(async (req, res) => {
  if (!isOperator(userOf(req))) throw bad('Chỉ Vận hành được cập nhật danh bạ chung.', 403);
  res.json({ message: await syncPodDirectory() });
}));
/** Tính lại đoán xưởng cho mọi shop có dấu vết (sau khi sửa danh bạ). */
leads.post('/ffm/suppliers/reguess', h((_req, res) => {
  const ids = all<{ id: number }>('SELECT DISTINCT s.id FROM lead_shops s JOIN lead_evidence e ON e.shop_id = s.id WHERE s.workspace_id = @w', { w: ws() });
  for (const r of ids) guessSupplier(r.id);
  res.json({ n: ids.length });
}));

// ---------- Sales gửi trang Etsy (bookmarklet / dán): chép thô, server tách dấu vết ----------
/** Phần đầu trang shop (tên, sao, số sales, số năm) để tách số; không lấy cả trang vì các sản phẩm bên dưới cũng có chữ "sales". */
const headTextOf = (text: unknown) => String(text ?? '').replace(/\r/g, '').split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 60).join('\n');
type CaptureBody = { url?: unknown; text?: unknown; desc?: unknown; shop?: unknown; title?: unknown; shop_id?: unknown };
function captureMatch(body: CaptureBody) {
  const p = parseEtsyText(body);
  const byId = Number(body.shop_id);
  const shop = (Number.isFinite(byId) && byId > 0
    ? get<{ id: number; name: string }>('SELECT id, name FROM lead_shops WHERE id = @id AND workspace_id = @w', { id: byId, w: ws() })
    : undefined)
    ?? (p.shop ? get<{ id: number; name: string }>("SELECT id, name FROM lead_shops WHERE workspace_id = @w AND platform = 'etsy' AND lower(name) = lower(@n)", { w: ws(), n: p.shop }) : undefined);
  return { parsed: p, shop: shop ?? null };
}
leads.post('/leads/capture/parse', h((req, res) => {
  const { parsed, shop } = captureMatch(req.body ?? {});
  if (!String(req.body?.text ?? '').trim()) throw bad('Chưa có nội dung trang.');
  const isShopPage = !!parsed.url && /\/shop\//i.test(parsed.url) && !/\/listing\//i.test(parsed.url);
  res.json({ parsed: { ...parsed, description: parsed.description?.slice(0, 1500) ?? null, description_len: parsed.description?.length ?? 0, header: isShopPage ? parseShopHeader(headTextOf(req.body?.text)) : null }, shop });
}));
leads.post('/leads/capture', h((req, res) => {
  const { parsed: p, shop } = captureMatch(req.body ?? {});
  if (!String(req.body?.text ?? '').trim()) throw bad('Chưa có nội dung trang.');
  if (!shop) throw bad('Chưa chọn shop trong Lead để gắn trang này.');
  const user = userOf(req)?.name ?? null;
  const src = `Sales gửi${user ? ` (${user})` : ''}`;
  const isShopPage = !!p.url && /\/shop\//i.test(p.url) && !/\/listing\//i.test(p.url);
  // Lưu trang gốc trước để mọi quan sát trỏ được về trang này.
  const pageId = savePage(shop.id, p.url, isShopPage ? 'shop' : 'listing', 'sales', user, String(req.body?.text ?? ''), p.quality);
  const shopRead = isShopPage ? dual('capture read', () => recordRead({ entity_type: 'shop', entity_id: shop.id, source_type: 'sales_capture', url: p.url, status: 'ok', page_id: pageId })) : null;
  const ec = { readId: shopRead, pageId };
  for (const x of p.partners) addEvidence(shop.id, 'partner', x.name, x.location, src, null, ec);
  if (p.shop_location) addEvidence(shop.id, 'shop_location', p.shop_location, null, src, null, ec);
  if (!isShopPage) {
    // Ngày giao chỉ chấm khi nơi nhận là Mỹ (Sales ở VN xem thì Etsy tính ngày giao về VN).
    addListingEvidence(shop.id, {
      url: p.url, title: p.title, description: p.description, quality: p.quality, ships_from: p.ships_from,
      delivery: p.delivery_us ? p.delivery : null, processing: p.processing, gpsr: p.gpsr,
    }, src, { pageId });
  } else if (p.ships_from) addEvidence(shop.id, 'ships_from', p.ships_from, null, src, null, ec);
  // Trang shop: chép số "N sales" ở đầu trang thành một bản số liệu (đo đơn/ngày không tốn lượt tra).
  const header = isShopPage ? saveHeaderSnapshot(shop.id, headTextOf(req.body?.text), 'sales', { readId: shopRead, pageId }) : null;
  // Bản nguyên văn của Sales thay bản Agent tóm tắt: shop không cần Agent đọc lại.
  if (p.quality === 'ok') run("UPDATE lead_shops SET capture_quality = 'ok' WHERE id = @id AND capture_quality = 'suspect'", { id: shop.id });
  res.json({ shop, guess: guessSupplier(shop.id), header });
}));

// ---------- Gộp seller ----------
leads.get('/leads/sellers', h((_req, res) => res.json(listSellers())));
leads.get('/leads/sellers/suggest', h((_req, res) => res.json(suggestSellers())));
leads.post('/leads/sellers', h((req, res) => res.json({ id: groupShops(req.body ?? {}) })));
leads.patch('/leads/sellers/:id', h((req, res) => { renameSeller(Number(req.params.id), req.body?.name, req.body?.note); res.json({ ok: true }); }));
leads.delete('/leads/sellers/:id', h((req, res) => { deleteSeller(Number(req.params.id)); res.json({ ok: true }); }));
leads.post('/leads/shops/:id/seller', h((req, res) => { setShopSeller(Number(req.params.id), Number(req.body?.seller_id) || null); res.json({ ok: true }); }));

// ---------- Chỉnh theo số thật + luật riêng ----------
leads.get('/ffm/calibration', h((_req, res) => res.json(calibration())));
leads.post('/ffm/calibration/apply', h((req, res) => res.json({ profile: applyCalibration(req.body ?? {}) })));
leads.post('/ffm/rules/test', h((req, res) => res.json(testRules(req.body?.rules))));

/** Xuất danh sách lead ra CSV (mở bằng Excel). */
leads.get('/leads/export.csv', h((_req, res) => {
  const rows = scoredShops().sort((a, b) => gradeRank(b.grade) - gradeRank(a.grade) || b.score - a.score || (b.intent_score ?? -1) - (a.intent_score ?? -1));
  const part = (r: (typeof rows)[number], k: string) => r.score_parts.find((x) => x.key === k)?.points ?? 0;
  const cols: Array<[string, (r: (typeof rows)[number]) => unknown]> = [
    ['Shop', (r) => r.name], ['Link', (r) => r.url], ['Fit (hợp xưởng)', (r) => r.fit_score ?? 'Chưa đủ dữ liệu'], ['Intent (cần đổi xưởng)', (r) => r.intent_score ?? 'Chưa đo'], ['Xếp loại', (r) => GRADE_LABEL[r.grade]],
    ['Cách làm hàng (đoán)', (r) => ({ digital: 'Bán file số', self: 'Tự sản xuất', outsourced: 'Thuê xưởng' } as Record<string, string>)[r.production_mode ?? ''] ?? 'Chưa rõ'],
    ['Quy mô', (r) => part(r, 'scale')], ['Đà tăng', (r) => part(r, 'growth')], ['Hợp với xưởng', (r) => part(r, 'fit')], ['Lỗi FFM', (r) => part(r, 'pain')], ['Liên hệ được', (r) => part(r, 'contact')],
    ['Dấu hiệu lỗi FFM', (r) => r.score_parts.find((x) => x.key === 'pain')?.reason], ['Xưởng đang dùng (đoán)', (r) => (r.supplier?.name ? `${r.supplier.name}${r.supplier.confirmed ? ' (đã xác nhận)' : ` ${Math.round(r.supplier.p * 100)}%`}` : '')], ['Gửi hàng từ', (r) => r.supplier?.place], ['Phụ trách', (r) => r.assignee], ['Hẹn liên hệ', (r) => r.next_action_at], ['Nhóm list', (r) => r.group_name], ['Email', (r) => r.contact_email], ['Điện thoại', (r) => r.contact_phone],
    ['Chủ shop', (r) => r.owner_name], ['Link ngoài', (r) => r.links.join(' ')], ['Nước', (r) => r.country], ['Ngành', (r) => r.category], ['Nhóm', (r) => r.sub_category],
    ['Mở từ', (r) => String(r.opened_at ?? '').slice(0, 10)], ['Sản phẩm', (r) => r.active_listings], ['Tổng đã bán', (r) => r.sales_lifetime],
    ['Đơn/ngày', (r) => r.per_day], ['Loại số đơn', (r) => (r.per_day_kind === 'observed' ? 'Đo thật' : r.per_day_kind === 'estimated' ? 'Ước tính' : 'Chưa biết')],
    ['Hạng', (r) => (r.tier === 'unknown' ? '?' : r.tier)], ['Phù hợp', (r) => ({ high: 'Cao', partial: 'Một phần', low: 'Thấp' })[r.fit]],
    ['Trạng thái', (r) => STATUS_VI[r.status] ?? r.status], ['Người liên hệ', (r) => r.contact_name], ['Link liên hệ', (r) => r.contact_url],
    ['Nỗi đau', (r) => r.pain], ['Họ đã viết', (r) => r.pain_text], ['Ghi chú', (r) => r.note], ['Số liệu ngày', (r) => String(r.data_as_of ?? '').slice(0, 10)],
  ];
  const esc = (v: unknown) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const csv = '﻿' + [cols.map((c) => c[0]).join(','), ...rows.map((r) => cols.map((c) => esc(c[1](r))).join(','))].join('\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="lead.csv"');
  res.send(csv);
}));
