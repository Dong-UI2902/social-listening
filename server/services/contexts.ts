import { all, get, run } from '../db.ts';
import { getSettings } from './settings.ts';
import { ws } from './workspace.ts';

export type ContextProfile = {
  id: number;
  name: string;
  description: string | null;
  scope: string;
  prompt: string;
  is_default: number;
  updated_at: string;
};

export const DEFAULT_CONTEXTS: Array<Omit<ContextProfile, 'id' | 'updated_at'>> = [
  {
    name: 'Ngữ cảnh chung',
    description: 'Mặc định cho mọi cuộc chat phân tích: vai trò và cách trả lời. Thông tin thương hiệu của mình được Radar tự chèn từ trang Đối thủ.',
    scope: 'chat',
    is_default: 1,
    prompt: `Bạn là chuyên viên phân tích đối thủ cho thương hiệu {{brand}}.
Hôm nay: {{today}}. Khoảng dữ liệu đang xem: {{period}}. Đối thủ: {{competitors}}.

Bối cảnh ngành: [điền ngành hàng, ví dụ: mỹ phẩm chăm sóc da]. Thông tin thương hiệu của mình (sản phẩm, khách hàng, mục tiêu) Radar tự chèn từ đối thủ được đánh dấu "Đây là thương hiệu của mình" ở trang Đối thủ.

Cách trả lời:
- Viết tiếng Việt, ngắn gọn, đi thẳng vào điều làm được ngay.
- Mỗi nhận định phải dẫn bài viết, quảng cáo hoặc số liệu cụ thể trong dữ liệu.
- Không bịa số. Dữ liệu không có thì nói là không có.
- Kết thúc bằng 3 gợi ý hành động cho team content và team ads.`,
  },
  {
    name: 'Phân loại nội dung',
    description: 'AI dùng ngữ cảnh này để gắn chủ đề, format, hook, sản phẩm, khuyến mãi và loại comment.',
    scope: 'enrichment',
    is_default: 1,
    prompt: `Ngành hàng: [điền ngành].

Danh sách format (chọn đúng 1):
review, before_after, tutorial, educational, storytelling, unboxing, promo, ugc, behind_the_scenes, other

Danh sách chủ đề ưu tiên (có thể thêm chủ đề mới nếu không khớp):
[ví dụ: trị mụn, trị thâm, chống nắng, routine, thành phần, câu chuyện thương hiệu, khuyến mãi]

Ghi tên sản phẩm theo đúng cách thương hiệu gọi, bỏ dung tích và mã màu.`,
  },
  {
    name: 'Nhiệm vụ Agent mặc định',
    description: 'Chèn vào skill Agent. Ghi những gì Agent cần đặc biệt chú ý khi quét.',
    scope: 'muse_task',
    is_default: 1,
    prompt: `Đặc biệt chú ý:
- Bài có chữ "giảm", "sale", "voucher", "freeship", "tặng", "combo", "livestream".
- Bài gắn tag hoặc nhắc tên creator, nhãn "Paid partnership".
- Story có mã giảm giá hoặc sticker link.
- Quảng cáo mới chạy trong 3 ngày gần đây.`,
  },
];

export function defaultContext(scope: string): ContextProfile | undefined {
  return (
    get<ContextProfile>('SELECT * FROM context_profiles WHERE scope = @scope AND is_default = 1 AND workspace_id = @w ORDER BY id LIMIT 1', { scope, w: ws() }) ??
    get<ContextProfile>('SELECT * FROM context_profiles WHERE scope = @scope AND workspace_id = @w ORDER BY id LIMIT 1', { scope, w: ws() })
  );
}

export function listContexts(): ContextProfile[] {
  return all<ContextProfile>('SELECT * FROM context_profiles WHERE workspace_id = @w ORDER BY scope, is_default DESC, name', { w: ws() });
}

export function setDefault(id: number): void {
  const c = get<ContextProfile>('SELECT * FROM context_profiles WHERE id = @id AND workspace_id = @w', { id, w: ws() });
  if (!c) throw new Error('Không tìm thấy ngữ cảnh');
  run('UPDATE context_profiles SET is_default = 0 WHERE scope = @scope AND workspace_id = @w', { scope: c.scope, w: ws() });
  run('UPDATE context_profiles SET is_default = 1 WHERE id = @id', { id });
}

/** Thay biến {{brand}}, {{today}}, {{period}}, {{competitors}} trong ngữ cảnh. */
export function renderContext(text: string, vars: { competitors?: string[]; days?: number } = {}): string {
  const s = getSettings();
  const today = new Date().toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
  const names =
    vars.competitors && vars.competitors.length
      ? vars.competitors.join(', ')
      : all<{ name: string }>('SELECT name FROM competitors WHERE archived = 0 AND is_self = 0 AND workspace_id = @w ORDER BY name', { w: ws() })
          .map((r) => r.name)
          .join(', ') || '(chưa có)';
  // {{brand}}: thương hiệu được đánh dấu "của mình" ở trang Đối thủ; chưa có thì dùng tên cũ trong Cài đặt (nếu có).
  const self = get<{ name: string }>('SELECT name FROM competitors WHERE is_self = 1 AND archived = 0 AND workspace_id = @w ORDER BY id LIMIT 1', { w: ws() });
  return text
    .replaceAll('{{brand}}', self?.name || s.brand_name || 'của người dùng (chưa khai báo)')
    .replaceAll('{{today}}', today)
    .replaceAll('{{period}}', vars.days ? `${vars.days} ngày gần nhất` : 'toàn bộ dữ liệu')
    .replaceAll('{{competitors}}', names);
}
