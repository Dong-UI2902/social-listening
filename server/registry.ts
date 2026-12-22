/** Danh mục kênh và cách thu thập. Thêm kênh mới chỉ cần thêm một dòng ở đây. */
export const PLATFORMS = {
  facebook: { label: 'Facebook', color: '#1877f2', ready: true },
  instagram: { label: 'Instagram', color: '#d6286f', ready: true },
  threads: { label: 'Threads', color: '#111111', ready: true },
  ad_library: { label: 'Meta Ad Library', color: '#0866ff', ready: true },
  tiktok: { label: 'TikTok', color: '#fe2c55', ready: true },
  youtube: { label: 'YouTube', color: '#ff0033', ready: false },
  shopee: { label: 'Shopee', color: '#ee4d2d', ready: true },
  website: { label: 'Website', color: '#64748b', ready: true },
  other: { label: 'Khác', color: '#94a3b8', ready: true },
} as const;

export const COLLECTORS = {
  muse: { label: 'Agent', auto: true, note: 'Agent nhận việc qua connector Radar và quét theo lịch ở trang Agent.' },
  instagram_graph: { label: 'Instagram Graph API', auto: true, note: 'Business Discovery. Cần token Instagram trong Cài đặt, thiếu token thì kênh không được quét.' },
  threads_api: { label: 'Threads API', auto: true, note: 'Khung có sẵn, cần token. Đang hoàn thiện.' },
  apify_tiktok: { label: 'Apify (dự phòng TikTok)', auto: true, note: 'Dịch vụ trả phí Apify, dùng khi Agent không quét được TikTok. Cần Apify token trong Cài đặt.' },
  manual: { label: 'Nhập tay / tải file', auto: false, note: 'Tải file JSON ở trang Tự động hoá.' },
} as const;

export const CONTEXT_SCOPES = {
  chat: { label: 'Chat phân tích', note: 'Áp vào mỗi cuộc trò chuyện mới. Sửa riêng cho từng cuộc được.' },
  enrichment: { label: 'AI phân loại dữ liệu', note: 'Dùng khi AI gắn chủ đề, format, hook, angle, khuyến mãi.' },
  muse_task: { label: 'Nhiệm vụ cho Agent', note: 'Gửi kèm mỗi lần giao việc cho Agent. Sửa xong có hiệu lực ở lượt Agent ghé tới, không cần dán lại vào Agent.' },
} as const;

export const FORMATS = [
  'review', 'before_after', 'tutorial', 'educational', 'storytelling', 'unboxing', 'promo', 'ugc', 'behind_the_scenes', 'other',
];

export const COMMENT_KINDS = ['question', 'praise', 'complaint', 'purchase_reason', 'objection', 'other'];

export const PALETTE = ['#22c55e', '#3b82f6', '#8b5cf6', '#f97316', '#ec4899', '#14b8a6', '#eab308', '#ef4444'];
