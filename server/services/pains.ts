import { all, get, run } from '../db.ts';
import { nowDb } from '../util.ts';
import { ws } from './workspace.ts';

/**
 * "Khách đang bực đối thủ": comment dưới bài của đối thủ (vd xưởng fulfillment) cho thấy khách của họ đang gặp vấn đề.
 * Phân loại nỗi đau bằng từ khoá (tiếng Việt có/không dấu + tiếng Anh), kết hợp nhãn complaint/objection của AI.
 * Người comment là thông tin công khai; tool chỉ ghi lại để sales tự liên hệ tay, không tự nhắn tin.
 */

export type PainKey = 'ship' | 'tracking' | 'quality' | 'support' | 'price' | 'stock' | 'switch';

/** Khớp trên chữ đã bỏ dấu, nguyên từ (\b), để "hỏng" không khớp nhầm "không", "chậm" không khớp "chấm"... */
const W = (alts: string) => new RegExp(`\\b(?:${alts})\\b`);

export const PAINS: Array<{ key: PainKey; label: string; re: RegExp }> = [
  { key: 'switch', label: 'Đang tìm xưởng mới', re: W('(?:tim|xin|review|recommend|gioi thieu|ai biet) .{0,25}(?:xuong|ben|ffm|fulfill\\w*|supplier|nha cung cap)|(?:xuong|ben) (?:nao|khac) (?:tot|on|uy tin|ngon)|doi xuong|chuyen xuong|bo xuong|chuyen sang ben|xuong (?:backup|du phong)|looking for (?:a )?(?:new )?(?:supplier|fulfillment|printer|provider)|switch(?:ing)? (?:from|to|supplier|provider)|alternative to|any (?:good|reliable) (?:supplier|pod|fulfillment)') },
  { key: 'ship', label: 'Ship chậm, trễ hạn', re: W('cham qua|qua cham|giao cham|ship cham|xu ly cham|san xuat cham|cham tre|tre hen|tre han|bi tre|delay\\w*|late|lau qua|bao gio (?:moi )?(?:ship|giao)|chua ship|chua giao|chua (?:nhan|toi|den) hang|qua han|ton don|nghen don|backlog|slow|stuck|still (?:not|waiting)|production time|handling time|\\d+ (?:ngay|days?) (?:roi )?(?:chua|van chua|still)') },
  { key: 'tracking', label: 'Tracking, thất lạc', re: W('tracking|tracking number|khong (?:cap nhat|update) (?:tracking|trang thai)|mat hang|that lac|lost|missing|never (?:arrived|received)|not (?:received|delivered)|chua co (?:ma|tracking)|ma van don|usps|kien hang (?:dung|mat)') },
  { key: 'quality', label: 'Lỗi in, hàng hỏng', re: W('loi in|in (?:loi|sai|lech|mo|nhoe)|sai (?:mau|size|thiet ke|file|ten)|in lech|bong troc|phai mau|bay mau|bi vo|vo nat|bi be|bi nut|bi mop|bi hong|hang hong|hang loi|xau qua|misprint\\w*|wrong (?:color|size|item|print)|faded|peel\\w*|crack\\w*|broken|damaged|blurry|chat luong (?:kem|te|xau|do)|poor quality|reprint|in lai') },
  { key: 'support', label: 'Support chậm, không hoàn tiền', re: W('support (?:cham|kem|te)|khong (?:tra loi|rep|phan hoi)|ko rep|k rep|im lang|ticket|doi (?:mai|hoai)|hoan tien|refund\\w*|den bu|boi thuong|chargeback|no (?:reply|response|answer)|ignored|khieu nai|customer service') },
  { key: 'price', label: 'Tăng giá, phụ phí', re: W('tang gia|gia (?:cao qua|dat qua|lai tang)|phu phi|phi (?:ship|van chuyen) (?:tang|cao)|surcharge|price (?:increase|went up)|too expensive|base cost (?:increase|went up)') },
  { key: 'stock', label: 'Hết phôi, thiếu mẫu', re: W('het (?:phoi|hang|mau|size)|out of stock|oos|khong co (?:mau|san pham|phoi)|discontinued|ngung (?:san xuat|ban)') },
];
export const PAIN_LABEL: Record<string, string> = Object.fromEntries(PAINS.map((p) => [p.key, p.label]));

/** Bỏ dấu tiếng Việt, chữ thường. */
export const plain = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();

/** Nỗi đau trong một comment. "Bực" khi AI gắn complaint/objection hoặc khớp từ khoá nỗi đau (trừ comment khen). */
export function painsOf(text: string, kind: string | null, sentiment: string | null): PainKey[] {
  if (kind === 'praise' || sentiment === 'positive') return [];
  const t = plain(text);
  return PAINS.filter((p) => p.re.test(t)).map((p) => p.key);
}

/** Comment "đang bực" có tính cả comment AI gắn complaint mà không khớp từ khoá (nỗi đau "khác"). */
export function isUpset(text: string, kind: string | null, sentiment: string | null): boolean {
  return painsOf(text, kind, sentiment).length > 0 || kind === 'complaint';
}

export type UpsetComment = {
  id: number; text: string; likes: number | null; kind: string | null; sentiment: string | null; topic: string | null;
  author: string | null; author_url: string | null; seen_at: string | null;
  post_id: number; post_url: string | null; platform: string; competitor_id: number; competitor: string;
  pains: PainKey[]; lead_id: number | null; lead_status: string | null;
};

/** Comment đang bực trong workspace hiện tại, mới nhất trước. */
export function upsetComments(days = 30): UpsetComment[] {
  const rows = all<Omit<UpsetComment, 'pains'>>(
    `SELECT cm.id, cm.text, cm.likes, cm.kind, cm.sentiment, cm.topic, cm.author, cm.author_url,
            COALESCE(cm.first_seen, p.posted_at) seen_at, p.id post_id, p.url post_url, p.platform, c.id competitor_id, c.name competitor,
            l.id lead_id, l.status lead_status
     FROM comments cm JOIN posts p ON p.id = cm.post_id JOIN competitors c ON c.id = p.competitor_id
     LEFT JOIN lead_shops l ON l.comment_id = cm.id AND l.workspace_id = c.workspace_id
     WHERE c.workspace_id = @w AND c.archived = 0 AND c.is_self = 0 AND TRIM(cm.text) <> ''
       AND COALESCE(cm.first_seen, p.posted_at) >= datetime('now', @since)
     ORDER BY seen_at DESC, cm.id DESC`,
    { w: ws(), since: `-${Math.max(1, Math.min(365, days))} days` },
  );
  return rows
    .filter((r) => isUpset(r.text, r.kind, r.sentiment))
    .map((r) => ({ ...r, pains: painsOf(r.text, r.kind, r.sentiment) }));
}

/** Tạo lead (chưa có shop) từ một comment. Trả id lead; comment đã thành lead thì trả lead cũ. */
export function leadFromComment(commentId: number): number {
  const c = upsetComments(365).find((r) => r.id === commentId)
    ?? (() => { throw Object.assign(new Error('Không có comment này (hoặc comment không thuộc nhóm đang bực).'), { status: 404 }); })();
  if (c.lead_id) return c.lead_id;
  const ext = c.author_url || `comment:${c.id}`;
  const exists = get<{ id: number }>("SELECT id FROM lead_shops WHERE workspace_id = @w AND platform = 'contact' AND ext_id = @ext", { w: ws(), ext });
  if (exists) return exists.id;
  const pain = c.pains.length ? c.pains.map((k) => PAIN_LABEL[k]).join(', ') : 'Phàn nàn khác';
  const r = run(
    `INSERT INTO lead_shops(workspace_id, platform, ext_id, name, contact_name, contact_url, pain, pain_text, comment_id, source, note, last_checked)
     VALUES (@w, 'contact', @ext, @name, @name, @url, @pain, @text, @cid, @source, NULL, @now)`,
    { w: ws(), ext, name: c.author || 'Người comment (chưa rõ tên)', url: c.author_url, pain, text: c.text.slice(0, 1000), cid: c.id, source: `Bực ${c.competitor}`, now: nowDb() },
  );
  return Number(r.lastInsertRowid);
}
