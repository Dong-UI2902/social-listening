import { all, run } from '../db.ts';
import { COMMENT_KINDS, FORMATS } from '../registry.ts';
import { nowDb, parseJson } from '../util.ts';
import { defaultContext, renderContext } from './contexts.ts';
import { llmJson, llmReady } from './llm.ts';
import { inWs } from './workspace.ts';

/** Số bài / quảng cáo gửi trong một lượt gọi AI. Gộp để vừa hạn mức số lượt gọi mỗi ngày của gói miễn phí. */
const POST_BATCH = 8;
const AD_BATCH = 15;
const MAX_CAPTION = 1500;
const MAX_COMMENT = 300;
const MAX_COMMENTS = 20;

/** Mẫu kết quả phân tích, dùng chung cho AI (Gemini...) và chat phân tích của Muse. */
export const POST_ITEM_FORMAT = `{"id": id của bài,
  "topic": "chủ đề ngắn bằng tiếng Việt",
  "format": "một giá trị trong danh sách format của ngữ cảnh; nếu ngữ cảnh không có thì chọn trong: ${FORMATS.join(', ')}",
  "hook": "ý mở đầu dùng để giữ người xem, rút từ câu đầu caption",
  "products": ["tên sản phẩm được nhắc"],
  "promo": {"has": true/false, "type": "flash_sale|voucher|gift|combo|livestream|discount|other|null", "discount": "mức giảm hoặc null", "code": "mã hoặc null", "campaign": "tên chiến dịch hoặc null"},
  "comments": [{"id": id của comment, "kind": "${COMMENT_KINDS.join('|')}", "sentiment": "positive|neutral|negative", "topic": "chủ đề ngắn"}]}`;
export const AD_ITEM_FORMAT = `{"id": id, "angle": "thông điệp bán hàng chính, dưới 8 chữ", "product": "sản phẩm được quảng cáo hoặc null", "offer": "ưu đãi cụ thể hoặc null"}`;
export const ANALYSIS_RULES = `Mỗi bài đầu vào có đúng một phần tử kết quả, giữ đúng "id" của bài và của comment. Phân tích từng bài riêng, không trộn thông tin giữa các bài. Viết tiếng Việt có dấu. Không suy đoán ngoài dữ liệu được đưa.`;

const POST_RULES = `Đầu vào là danh sách bài, mỗi bài có "id". Trả về DUY NHẤT một JSON: {"items": [${POST_ITEM_FORMAT}]}\n${ANALYSIS_RULES}`;
const AD_RULES = `Đầu vào là danh sách quảng cáo, mỗi cái có "id". Trả về DUY NHẤT một JSON: {"items": [${AD_ITEM_FORMAT}]}`;

type PostRow = { id: number; platform: string; type: string | null; caption: string | null; hashtags: string | null; competitor_name: string };
export type PostResult = {
  id?: number; topic?: string; format?: string; hook?: string; products?: string[]; promo?: unknown;
  comments?: Array<{ id?: number; kind?: string; sentiment?: string; topic?: string }>;
};
export type AdResult = { id?: number; angle?: string; product?: string; offer?: string };
export type PostInput = { id: number; thuong_hieu: string; kenh: string; loai: string | null; caption: string | null; hashtags: unknown; comments: Array<{ id: number; text: string | null }> };

const cut = (s: string | null, n: number) => (s && s.length > n ? s.slice(0, n) + '…' : s);
const chunks = <T>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

/** Ngữ cảnh phân tích (trang Ngữ cảnh, phạm vi "enrichment") để ghép trước hướng dẫn. */
export function enrichmentContext(): string {
  const ctx = defaultContext('enrichment');
  return ctx ? renderContext(ctx.prompt) : '';
}

/** Dữ liệu đưa cho AI: bài kèm comment chưa phân loại. */
export function postInputs(ids: number[]): PostInput[] {
  if (!ids.length) return [];
  const rows = all<PostRow>(
    `SELECT p.id, p.platform, p.type, p.caption, p.hashtags, c.name competitor_name
     FROM posts p JOIN competitors c ON c.id = p.competitor_id WHERE p.id IN (${ids.map(Number).join(',')})`,
  );
  return rows.map((p) => ({
    id: p.id, thuong_hieu: p.competitor_name, kenh: p.platform, loai: p.type, caption: cut(p.caption, MAX_CAPTION),
    hashtags: parseJson(p.hashtags, []),
    comments: all<{ id: number; text: string }>('SELECT id, text FROM comments WHERE post_id = @id AND kind IS NULL LIMIT @n', { id: p.id, n: MAX_COMMENTS })
      .map((c) => ({ id: c.id, text: cut(c.text, MAX_COMMENT) })),
  }));
}

export function adInputs(ids: number[]) {
  if (!ids.length) return [];
  return all<{ id: number; headline: string | null; body: string | null; cta: string | null }>(`SELECT id, headline, body, cta FROM ads WHERE id IN (${ids.map(Number).join(',')})`)
    .map((a) => ({ ...a, body: cut(a.body, MAX_CAPTION) }));
}

/** Ghi kết quả của một bài. Chỉ nhận comment thuộc đúng bài đó. */
export function applyPost(r: PostResult, commentIds: Set<number>): void {
  const id = Number(r.id);
  run('UPDATE posts SET topic = @topic, format = @format, hook = @hook, products = @products, promo = @promo, enriched_at = @at WHERE id = @id', {
    id, topic: r.topic ?? null, format: r.format ?? null, hook: r.hook ?? null, products: Array.isArray(r.products) ? r.products : [], promo: r.promo ?? null, at: nowDb(),
  });
  for (const c of Array.isArray(r.comments) ? r.comments : []) {
    if (!commentIds.has(Number(c.id))) continue;
    run('UPDATE comments SET kind = @kind, sentiment = @sentiment, topic = @topic WHERE id = @id', { id: Number(c.id), kind: c.kind ?? 'other', sentiment: c.sentiment ?? null, topic: c.topic ?? null });
  }
}

export function applyAd(r: AdResult): void {
  run('UPDATE ads SET angle = @angle, product = @product, offer = @offer, enriched_at = @at WHERE id = @id', {
    id: Number(r.id), angle: r.angle ?? null, product: r.product ?? null, offer: r.offer ?? null, at: nowDb(),
  });
}

/** Phân tích bằng AI trong mục AI của Cài đặt (endpoint tương thích OpenAI). */
export async function enrichPending(limit = 20): Promise<string> {
  if (!llmReady()) return 'Bỏ qua: chưa cấu hình AI trong Cài đặt.';
  const ctx = enrichmentContext();
  const prefix = ctx ? ctx + '\n\n' : '';
  let done = 0;
  let failed = 0;
  let calls = 0;
  let firstError = '';
  let stopped = '';

  const fail = (e: unknown, n: number): boolean => {
    const err = e as Error & { daily?: boolean };
    if (err.daily) { stopped = err.message; return true; }
    failed += n;
    firstError ||= err.message;
    return false;
  };

  const postIds = all<{ id: number }>(`SELECT id FROM posts WHERE enriched_at IS NULL AND ${inWs('competitor_id')} ORDER BY posted_at DESC LIMIT @limit`, { limit }).map((r) => r.id);
  for (const ids of chunks(postIds, POST_BATCH)) {
    const input = postInputs(ids);
    let items: PostResult[];
    try {
      calls++;
      const r = await llmJson<{ items?: PostResult[] }>([{ role: 'system', content: prefix + POST_RULES }, { role: 'user', content: JSON.stringify(input) }], 12000);
      items = Array.isArray(r.items) ? r.items : [];
    } catch (e) {
      if (fail(e, input.length)) break;
      continue;
    }
    const byId = new Map(items.map((it) => [Number(it.id), it]));
    for (const p of input) {
      const r = byId.get(p.id);
      if (!r) { failed++; continue; } // AI bỏ sót bài: để lượt sau phân tích lại
      applyPost(r, new Set(p.comments.map((c) => c.id)));
      done++;
    }
  }

  if (!stopped) {
    const adIds = all<{ id: number }>(`SELECT id FROM ads WHERE enriched_at IS NULL AND ${inWs('competitor_id')} ORDER BY last_seen_at DESC LIMIT @limit`, { limit }).map((r) => r.id);
    for (const ids of chunks(adIds, AD_BATCH)) {
      const input = adInputs(ids);
      let items: AdResult[];
      try {
        calls++;
        const r = await llmJson<{ items?: AdResult[] }>([{ role: 'system', content: prefix + AD_RULES }, { role: 'user', content: JSON.stringify(input) }], 4000);
        items = Array.isArray(r.items) ? r.items : [];
      } catch (e) {
        if (fail(e, input.length)) break;
        continue;
      }
      const byId = new Map(items.map((it) => [Number(it.id), it]));
      for (const a of input) {
        const r = byId.get(a.id);
        if (!r) { failed++; continue; }
        applyAd(r);
        done++;
      }
    }
  }

  const left = all<{ n: number }>(`SELECT (SELECT COUNT(*) FROM posts WHERE enriched_at IS NULL AND ${inWs('competitor_id')}) + (SELECT COUNT(*) FROM ads WHERE enriched_at IS NULL AND ${inWs('competitor_id')}) n`)[0].n;
  const parts = [`Đã phân tích ${done} mục qua ${calls} lượt gọi AI${failed ? `, lỗi ${failed}` : ''}. Còn ${left} mục chờ.`];
  if (firstError) parts.push(`Lỗi: ${firstError}`);
  if (stopped) parts.push(`Dừng lượt này: ${stopped}`);
  // Không có gì làm được và có lỗi: báo lỗi để trang Tác vụ hiện đỏ.
  if (!done && (stopped || firstError) && left) throw new Error(parts.join(' '));
  return parts.join(' ');
}
