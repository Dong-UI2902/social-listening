import { all, get, run } from '../db.ts';
import { nowDb } from '../util.ts';
import { getProfile, GRADE_LABEL } from './ffm.ts';
import { guessAccuracy } from './ffmSupplier.ts';
import { filteredCounts, intentItems, LEVEL_LABEL, RULES, scoreIntent, sourceWeights, type Level } from './intent.ts';
import { PAIN_LABEL } from './pains.ts';
import { scoredShops } from './leads.ts';
import { ws } from './workspace.ts';

/**
 * Phản hồi của Sales (Đạt / Không đạt + lý do) và trang Độ chính xác.
 * Không hoàn tiền theo lead: tool minh bạch tỉ lệ đạt theo nguồn, luật, mức để khách tự thấy chất lượng, và học từ lý do không đạt.
 */

export const ITEM_REASONS: Record<string, string> = {
  vendor: 'Bài quảng cáo của xưởng', notseller: 'Không phải seller', noneed: 'Không cần xưởng', wrongpain: 'Hiểu nhầm nỗi đau',
  dupe: 'Trùng', cantsolve: 'Xưởng không giải quyết được', other: 'Khác',
};
export const SHOP_REASONS: Record<string, string> = {
  small: 'Quá nhỏ', product: 'Sai sản phẩm', self: 'Tự sản xuất', happy: 'Hài lòng xưởng hiện tại', nocontact: 'Không liên hệ được',
  digital: 'Bán file số', closed: 'Shop ngừng bán', other: 'Khác',
};
const GOOD_STATUS = ['qualified', 'contacted', 'customer'];

type RefType = 'comment' | 'post' | 'shop';

function upsert(refType: RefType, refId: number, verdict: 'good' | 'bad', o: { reason?: string | null; note?: string | null; user?: string | null; source?: string | null; level?: string | null; rules?: string[]; text?: string | null }) {
  run(`INSERT INTO lead_feedback(workspace_id, ref_type, ref_id, verdict, reason, note, user, source, level, rules, text, at)
       VALUES (@w, @t, @id, @v, @reason, @note, @user, @source, @level, @rules, @text, @at)
       ON CONFLICT(workspace_id, ref_type, ref_id) DO UPDATE SET verdict = excluded.verdict,
         reason = CASE WHEN excluded.verdict = 'good' THEN NULL ELSE COALESCE(excluded.reason, reason) END, note = COALESCE(excluded.note, note),
         user = excluded.user, source = excluded.source, level = excluded.level, rules = excluded.rules, text = excluded.text, at = excluded.at`, {
    w: ws(), t: refType, id: refId, v: verdict, reason: o.reason ?? null, note: o.note ? String(o.note).slice(0, 1000) : null, user: o.user ?? null,
    source: o.source ?? null, level: o.level ?? null, rules: o.rules ?? [], text: o.text ? String(o.text).slice(0, 1500) : null, at: nowDb(),
  });
}

/** Sales chấm một comment / bài trong group. verdict null = bỏ chấm. */
export function itemFeedback(refType: 'comment' | 'post', refId: number, b: { verdict?: unknown; reason?: unknown; note?: unknown }, user: string | null): void {
  const it = intentItems(365, { includeHidden: true }).find((x) => x.ref_type === refType && x.id === refId);
  if (!it) throw Object.assign(new Error('Không có mục này trong workspace.'), { status: 404 });
  if (b.verdict == null || b.verdict === '') {
    run('DELETE FROM lead_feedback WHERE workspace_id = @w AND ref_type = @t AND ref_id = @id', { w: ws(), t: refType, id: refId });
    return;
  }
  const verdict = b.verdict === 'good' ? 'good' : b.verdict === 'bad' ? 'bad' : null;
  if (!verdict) throw Object.assign(new Error('Chọn Đạt hoặc Không đạt.'), { status: 400 });
  const reason = verdict === 'bad' && typeof b.reason === 'string' && ITEM_REASONS[b.reason] ? b.reason : null;
  upsert(refType, refId, verdict, { reason, note: typeof b.note === 'string' ? b.note.trim() || null : null, user, source: it.competitor, level: it.level, rules: it.hits.map((h) => h.id), text: it.text });
}

/** Đổi trạng thái shop: Đủ chuẩn / Đã liên hệ / Thành khách = Đạt; Không đạt = Không đạt (kèm lý do). Trạng thái khác thì giữ phản hồi cũ. */
export function shopFeedback(shopId: number, status: string, reason: unknown, note: unknown, user: string | null): void {
  const s = get<{ source: string | null; name: string | null }>('SELECT source, name FROM lead_shops WHERE id = @id AND workspace_id = @w', { id: shopId, w: ws() });
  if (!s) return;
  const verdict = status === 'rejected' ? 'bad' : GOOD_STATUS.includes(status) ? 'good' : null;
  if (!verdict) return;
  const grade = scoredShops('id = @id', { id: shopId })[0]?.grade ?? null;
  upsert('shop', shopId, verdict, {
    reason: verdict === 'bad' && typeof reason === 'string' && SHOP_REASONS[reason] ? reason : null,
    note: typeof note === 'string' ? note.trim() || null : null, user, source: s.source ?? 'Không rõ', level: grade, text: s.name,
  });
}

// ---------- Độ chính xác ----------

type Row = { ref_type: RefType; ref_id: number; verdict: string; reason: string | null; source: string | null; level: string | null; text: string | null; at: string };
const rate = (good: number, n: number) => (n ? Math.round((good / n) * 100) : null);

export function accuracyReport() {
  const p = getProfile();
  const rows = all<Row>('SELECT ref_type, ref_id, verdict, reason, source, level, text, at FROM lead_feedback WHERE workspace_id = @w ORDER BY at DESC', { w: ws() });
  const items = rows.filter((r) => r.ref_type !== 'shop');
  const shops = rows.filter((r) => r.ref_type === 'shop');
  const tally = <K extends string>(list: Row[], key: (r: Row) => K[] | K | null) => {
    const m = new Map<K, { n: number; good: number }>();
    for (const r of list) {
      const ks = key(r);
      for (const k of Array.isArray(ks) ? ks : ks == null ? [] : [ks]) { const g = m.get(k) ?? { n: 0, good: 0 }; g.n++; if (r.verdict === 'good') g.good++; m.set(k, g); }
    }
    return [...m.entries()].map(([k, v]) => ({ key: k, n: v.n, good: v.good, rate: rate(v.good, v.n) })).sort((a, b) => b.n - a.n);
  };

  // Chấm lại chữ đã lưu bằng luật hiện tại (đổi luật thì thấy ngay luật nào đúng / sai nhiều).
  const live = new Map(intentItems(365, { includeHidden: true }).map((it) => [`${it.ref_type}:${it.id}`, it]));
  const rescored = items.map((r) => {
    const it = live.get(`${r.ref_type}:${r.ref_id}`);
    const rule = scoreIntent(r.text ?? '', it?.kind ?? null, it?.sentiment ?? null, p);
    return { r, rule, final: (it?.level ?? rule.level) as Level, ai: it?.ai?.level ?? null };
  });
  const ruleLabel = (id: string) => RULES.find((x) => x.id === id)?.reason ?? (id.startsWith('pain_') ? PAIN_LABEL[id.slice(5)] ?? 'phàn nàn' : id === 'question' ? 'là câu hỏi' : id);
  const byRule = (() => {
    const m = new Map<string, { n: number; good: number; w: number }>();
    for (const x of rescored) for (const h of x.rule.hits) { const g = m.get(h.id) ?? { n: 0, good: 0, w: h.w }; g.n++; if (x.r.verdict === 'good') g.good++; m.set(h.id, g); }
    return [...m.entries()].map(([id, v]) => ({ id, label: ruleLabel(id), weight: v.w, n: v.n, good: v.good, rate: rate(v.good, v.n) })).sort((a, b) => b.n - a.n);
  })();
  const matrix = { tp: 0, fp: 0, fn: 0, tn: 0 };
  for (const x of rescored) {
    const pred = ['P1', 'P2', 'P3'].includes(x.final);
    const good = x.r.verdict === 'good';
    if (pred && good) matrix.tp++; else if (pred) matrix.fp++; else if (good) matrix.fn++; else matrix.tn++;
  }
  const weights = sourceWeights();
  const shopNow = new Map(scoredShops().map((s) => [s.id, s.grade]));
  return {
    totals: {
      items: { n: items.length, good: items.filter((r) => r.verdict === 'good').length },
      shops: { n: shops.length, good: shops.filter((r) => r.verdict === 'good').length },
    },
    by_source: tally(rows, (r) => r.source ?? 'Không rõ').map((x) => ({ ...x, weight: weights.get(x.key)?.w ?? 1 })),
    by_level: tally(rescored.map((x) => ({ ...x.r, level: x.final })), (r) => r.level).map((x) => ({ ...x, label: LEVEL_LABEL[x.key as Level] ?? x.key })),
    by_ai_level: tally(rescored.filter((x) => x.ai).map((x) => ({ ...x.r, level: x.ai })), (r) => r.level).map((x) => ({ ...x, label: LEVEL_LABEL[x.key as Level] ?? x.key })),
    by_grade: tally(shops.map((r) => ({ ...r, level: shopNow.get(r.ref_id) ?? r.level })), (r) => r.level).map((x) => ({ ...x, label: GRADE_LABEL[x.key as keyof typeof GRADE_LABEL] ?? x.key })),
    by_rule: byRule,
    matrix: { ...matrix, precision: rate(matrix.tp, matrix.tp + matrix.fp), recall: rate(matrix.tp, matrix.tp + matrix.fn) },
    reasons: {
      items: tally(items.filter((r) => r.verdict === 'bad'), (r) => r.reason ?? 'other').map((x) => ({ ...x, label: ITEM_REASONS[x.key] ?? x.key })),
      shops: tally(shops.filter((r) => r.verdict === 'bad'), (r) => r.reason ?? 'other').map((x) => ({ ...x, label: SHOP_REASONS[x.key] ?? x.key })),
    },
    filtered: filteredCounts(30),
    guess: guessAccuracy(),
    recent: rows.slice(0, 30).map((r) => ({ ...r, reason_label: r.reason ? (r.ref_type === 'shop' ? SHOP_REASONS[r.reason] : ITEM_REASONS[r.reason]) ?? r.reason : null })),
  };
}
