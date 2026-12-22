import { all, get, run } from '../db.ts';
import { nowDb, parseJson } from '../util.ts';
import { getProfile, GRADE_LABEL, REVIEW_PAINS } from './ffm.ts';
import { scoredShops } from './leads.ts';
import { llmChat, llmReady } from './llm.ts';
import { intentAlerts } from './intent.ts';
import { shopFeedback } from './feedback.ts';
import { ws } from './workspace.ts';
import { confirmedSupplierToLink, dual } from './obs.ts';

/**
 * Chăm sóc lead: nhật ký liên hệ, người phụ trách, hẹn liên hệ lại, câu mở lời gợi ý, cảnh báo và khung "Hôm nay nên làm".
 * Tool không tự gửi tin: sales tự liên hệ từng shop.
 */

export const ACTIVITY_KINDS: Record<string, string> = {
  note: 'Ghi chú', contacted: 'Đã liên hệ', replied: 'Shop trả lời', meeting: 'Hẹn trao đổi', sample: 'Gửi mẫu', quote: 'Báo giá', won: 'Thành khách', lost: 'Không theo',
};
/** Hoạt động → trạng thái lead tương ứng. */
const STATUS_AFTER: Record<string, string> = { contacted: 'contacted', replied: 'contacted', meeting: 'contacted', sample: 'contacted', quote: 'contacted', won: 'customer', lost: 'rejected' };

const shopInWs = (id: number) => get<{ id: number; name: string | null }>('SELECT id, name FROM lead_shops WHERE id = @id AND workspace_id = @w', { id, w: ws() });

export function addActivity(shopId: number, kind: string, text: string, user: string | null, nextActionAt: string | null | undefined): void {
  if (!shopInWs(shopId)) throw Object.assign(new Error('Không có shop này'), { status: 404 });
  if (!ACTIVITY_KINDS[kind]) throw Object.assign(new Error('Loại hoạt động không đúng'), { status: 400 });
  run('INSERT INTO lead_activities(shop_id, user, kind, text) VALUES (@s, @u, @k, @t)', { s: shopId, u: user, k: kind, t: String(text ?? '').trim().slice(0, 2000) || null });
  const st = STATUS_AFTER[kind];
  run(`UPDATE lead_shops SET status = COALESCE(@st, status), last_contact_at = CASE WHEN @contact THEN @now ELSE last_contact_at END,
       next_action_at = CASE WHEN @hasNext THEN @next WHEN @closed THEN NULL ELSE next_action_at END WHERE id = @id`, {
    id: shopId, st: st ?? null, contact: kind !== 'note', now: nowDb(), hasNext: nextActionAt !== undefined, next: nextActionAt ? String(nextActionAt).slice(0, 10) : null, closed: kind === 'won' || kind === 'lost',
  });
  if (kind === 'won' || kind === 'lost') shopFeedback(shopId, STATUS_AFTER[kind], null, text, user);
}

export function setCare(shopId: number, b: { assignee?: unknown; next_action_at?: unknown; supplier_confirmed?: unknown; group_name?: unknown }): void {
  if (!shopInWs(shopId)) throw Object.assign(new Error('Không có shop này'), { status: 404 });
  const sets: string[] = [];
  const params: Record<string, unknown> = { id: shopId };
  for (const k of ['assignee', 'supplier_confirmed', 'group_name'] as const) if (k in b) { sets.push(`${k} = @${k}`); params[k] = String(b[k] ?? '').trim().slice(0, 120) || null; }
  if ('next_action_at' in b) { sets.push('next_action_at = @next'); params.next = /^\d{4}-\d{2}-\d{2}/.test(String(b.next_action_at ?? '')) ? String(b.next_action_at).slice(0, 10) : null; }
  if (sets.length) run(`UPDATE lead_shops SET ${sets.join(', ')} WHERE id = @id`, params);
  if ('supplier_confirmed' in b && params.supplier_confirmed) run("INSERT INTO lead_activities(shop_id, kind, text) VALUES (@s, 'note', @t)", { s: shopId, t: `Xác nhận xưởng đang dùng: ${params.supplier_confirmed}` });
  // Nền móng: người nhập xưởng đang dùng = quan hệ 'confirmed' (xoá ô = rút quan hệ, giữ lịch sử).
  if ('supplier_confirmed' in b) dual('supplier link', () => confirmedSupplierToLink(shopId, (params.supplier_confirmed as string | null) ?? null, 'sales'));
}

export const activities = (shopId: number) =>
  all('SELECT id, at, user, kind, text FROM lead_activities WHERE shop_id = @s ORDER BY at DESC, id DESC LIMIT 100', { s: shopId });

/** Câu mở lời gợi ý cho sales (AI soạn từ dữ liệu của shop và điểm mạnh xưởng). Không gửi đi đâu. */
export async function draftOpener(shopId: number): Promise<{ text: string; facts: string[] }> {
  const s = scoredShops('id = @id', { id: shopId })[0];
  if (!s) throw Object.assign(new Error('Không có shop này'), { status: 404 });
  const p = getProfile();
  const pains = all<{ text: string; rating: number; pains: string }>('SELECT text, rating, pains FROM lead_reviews WHERE shop_id = @s AND pains IS NOT NULL ORDER BY reviewed_at DESC LIMIT 4', { s: shopId });
  const painLabels = [...new Set(pains.flatMap((r) => parseJson<string[]>(r.pains, [])))].map((k) => REVIEW_PAINS.find((x) => x.key === k)?.label ?? k);
  const facts = [
    s.per_day != null ? `Bán khoảng ${Math.round(s.per_day)} đơn/ngày` : null,
    s.fit_products?.length ? `Sản phẩm: ${s.fit_products.join(', ')}` : null,
    painLabels.length ? `Review gần đây chê: ${painLabels.join(', ')}` : null,
    s.supplier?.place ? `Gửi hàng từ: ${s.supplier.place}` : null,
    s.owner_name ? `Chủ shop: ${s.owner_name}` : null,
  ].filter(Boolean) as string[];
  if (!p.usp.trim()) throw Object.assign(new Error('Điền "Điểm mạnh của xưởng" ở Hồ sơ xưởng trước để AI viết câu mở lời.'), { status: 400 });
  if (!llmReady()) throw Object.assign(new Error('Chưa cấu hình AI trong Cài đặt.'), { status: 400 });
  const text = await llmChat([
    { role: 'system', content: 'You write short, friendly first messages from a print-on-demand fulfillment company to an Etsy seller. English, 3–4 sentences, no hype, no fake claims, no discount promises unless given, never mention that you analysed their reviews or data tools; refer to concrete products. End with one low-pressure question. Output only the message.' },
    { role: 'user', content: `Seller shop: ${s.name}${s.owner_name ? ` (owner ${s.owner_name})` : ''}\nFacts:\n- ${facts.join('\n- ')}\n${pains.length ? `Example buyer complaints:\n- ${pains.map((r) => r.text.slice(0, 200)).join('\n- ')}\n` : ''}Our strengths: ${p.usp}` },
  ], 400);
  return { text: text.trim(), facts };
}

// ---------- cảnh báo + hôm nay nên làm ----------

function addLeadAlert(kind: string, severity: string, title: string, body: string | null, shopId: number, key: string): number {
  return Number(run(`INSERT OR IGNORE INTO alerts(kind, severity, title, body, ref_type, ref_id, dedupe_key, workspace_id)
    VALUES (@k, @sev, @t, @b, 'lead', @id, @key, @w)`, { k: kind, sev: severity, t: title, b: body, id: shopId, key: `${key}:w${ws()}`, w: ws() }).changes);
}

const OPEN = "status NOT IN ('rejected', 'customer')";

/** Mỗi giờ: shop vừa lên Nóng, review chê tăng vọt, volume tăng mạnh, nghi đổi xưởng, tới hẹn liên hệ lại. */
export function computeLeadAlerts(): string {
  const shops = scoredShops(OPEN);
  let n = 0;
  const today = nowDb().slice(0, 10);
  for (const s of shops) {
    if (s.grade === 'hot' && !s.last_contact_at) n += addLeadAlert('lead_hot', 'warn', `Lead nóng: ${s.name} (Fit ${s.fit_score} · Intent ${s.intent_score})`, s.score_parts.filter((x) => x.points > 0).map((x) => `${x.label}: ${x.reason}`).join(' · ').slice(0, 300), s.id, `leadhot:${s.id}`);
    if (s.next_action_at && s.next_action_at <= today) n += addLeadAlert('lead_follow', 'info', `Tới hẹn liên hệ lại ${s.name}`, s.assignee ? `Phụ trách: ${s.assignee}` : null, s.id, `leadfollow:${s.id}:${s.next_action_at}`);
    if ((s.est_trend_3m ?? 0) >= 0.5 && (s.per_day ?? 0) >= getProfile().min_per_day) n += addLeadAlert('lead_growth', 'info', `${s.name} tăng đơn mạnh (+${Math.round((s.est_trend_3m ?? 0) * 100)}% 3 tháng)`, null, s.id, `leadgrow:${s.id}:${today.slice(0, 7)}`);
  }
  // Review chê khâu xưởng tăng: lần đọc mới nhất có tỉ lệ ≥ 1,5 lần các lần trước và ít nhất 2 review.
  for (const r of all<{ id: number; shop_id: number; name: string; n: number; p: number; prev_n: number; prev_p: number }>(`
    WITH last AS (SELECT shop_id, MAX(id) id FROM lead_review_runs WHERE shop_id IN (SELECT id FROM lead_shops WHERE workspace_id = @w AND ${OPEN}) GROUP BY shop_id)
    SELECT r.id, r.shop_id, s.name, r.n, COALESCE(r.est_pain, r.pain_n) p,
      (SELECT SUM(n) FROM lead_review_runs x WHERE x.shop_id = r.shop_id AND x.id < r.id) prev_n,
      (SELECT SUM(COALESCE(est_pain, pain_n)) FROM lead_review_runs x WHERE x.shop_id = r.shop_id AND x.id < r.id) prev_p
    FROM last l JOIN lead_review_runs r ON r.id = l.id JOIN lead_shops s ON s.id = r.shop_id WHERE r.n >= 10`, { w: ws() })) {
    if (!r.prev_n || r.p < 2) continue;
    const now = r.p / r.n, before = (r.prev_p ?? 0) / r.prev_n;
    if (now >= Math.max(before * 1.5, 0.012)) n += addLeadAlert('lead_pain', 'bad', `${r.name}: review chê khâu xưởng tăng (${(now * 100).toFixed(1)}% so với ${(before * 100).toFixed(1)}%)`, null, r.shop_id, `leadpain:${r.id}`);
  }
  for (const e of all<{ id: number; shop_id: number; name: string; value: string }>(`SELECT e.id, e.shop_id, s.name, e.value FROM lead_evidence e JOIN lead_shops s ON s.id = e.shop_id
      WHERE s.workspace_id = @w AND e.kind = 'switch' AND e.seen_at >= datetime('now', '-7 days')`, { w: ws() })) {
    n += addLeadAlert('lead_switch', 'warn', `${e.name} có dấu hiệu đổi xưởng: ${e.value}`, 'Shop đang đổi xưởng thường dễ mở lời nhất.', e.shop_id, `leadswitch:${e.id}`);
  }
  // Seller đang tìm xưởng / tính đổi xưởng trong comment và group (P1/P2).
  n += intentAlerts();
  return `${n} cảnh báo lead mới.`;
}

/** Khung "Hôm nay nên làm" trên trang Lead. */
export function todayList() {
  const today = nowDb().slice(0, 10);
  const shops = scoredShops(OPEN);
  const pick = (s: (typeof shops)[number], why: string) => ({ id: s.id, name: s.name, score: s.score, grade: s.grade, grade_label: GRADE_LABEL[s.grade as keyof typeof GRADE_LABEL] ?? s.grade, assignee: s.assignee, why });
  const follow = shops.filter((s) => s.next_action_at && s.next_action_at <= today).sort((a, b) => String(a.next_action_at).localeCompare(String(b.next_action_at)))
    .map((s) => pick(s, s.next_action_at! < today ? `Quá hẹn từ ${s.next_action_at}` : 'Hẹn hôm nay'));
  const hot = shops.filter((s) => s.grade === 'hot' && !s.last_contact_at).sort((a, b) => b.score - a.score).map((s) => pick(s, `Fit ${s.fit_score} · Intent ${s.intent_score}, chưa liên hệ`));
  const switching = all<{ shop_id: number; value: string }>(`SELECT e.shop_id, e.value FROM lead_evidence e JOIN lead_shops s ON s.id = e.shop_id
    WHERE s.workspace_id = @w AND e.kind = 'switch' AND e.seen_at >= datetime('now', '-14 days')`, { w: ws() });
  const sw = switching.map((e) => { const s = shops.find((x) => x.id === e.shop_id); return s ? pick(s, `Nghi đổi xưởng: ${e.value}`) : null; }).filter(Boolean);
  const warm = shops.filter((s) => s.grade === 'warm' && !s.last_contact_at && s.production_mode === 'outsourced' && s.supplier?.p && s.supplier.p >= 0.5).slice(0, 5).map((s) => pick(s, `Đoán đang dùng ${s.supplier!.name}`));
  const seen = new Set<number>();
  const uniq = <T extends { id: number } | null>(xs: T[]) => xs.filter((x): x is NonNullable<T> => !!x && !seen.has(x.id) && !!seen.add(x.id));
  return { follow: uniq(follow).slice(0, 10), hot: uniq(hot).slice(0, 10), switching: uniq(sw).slice(0, 5), warm: uniq(warm).slice(0, 5) };
}
