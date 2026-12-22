import { get, run } from '../db.ts';
import { slug } from '../util.ts';
import { computeAlerts } from './alerts.ts';
import { importBundle, type Bundle, type BundlePost, type BundleAd } from './importer.ts';
import { ws } from './workspace.ts';

/** Dữ liệu mẫu để xem giao diện. Đối thủ mẫu có is_demo = 1, xoá được bằng một nút. */
const COMPS = [
  { name: 'Lumi Skin', color: '#22c55e', products: ['Kem chống nắng Aqua', 'Sữa rửa mặt Lumi Gel'], angle: ['Không bết, không bóng dầu', 'Chống nắng cả ngày'], scale: 1.2 },
  { name: 'Hana Beauty', color: '#3b82f6', products: ['Serum thâm 28D', 'Combo trị thâm 3 bước'], angle: ['Giảm 45% combo cuối năm', 'Hết thâm sau 28 ngày'], scale: 1.4 },
  { name: 'Cỏ Mây Organic', color: '#8b5cf6', products: ['Toner rau má', 'Mặt nạ bùn khoáng'], angle: ['Thiên nhiên, an toàn cho bà bầu', 'Nguyên liệu từ nhà vườn'], scale: 0.8 },
  { name: 'Derma One', color: '#f97316', products: ['Serum B5 Repair', 'Kem dưỡng Ceramide'], angle: ['Bác sĩ da liễu khuyên dùng', 'Phục hồi da sau treatment'], scale: 0.7 },
];

const FORMATS: Array<{ format: string; topic: string; cap: (p: string) => string; hook: string }> = [
  { format: 'before_after', topic: 'Trị thâm', cap: (p) => `Ngày 1 vs ngày 28 với ${p}. Vết thâm mờ thấy rõ, không filter.`, hook: 'Cận mặt trước–sau, chữ to “Ngày 1 vs ngày 28”' },
  { format: 'tutorial', topic: 'Routine', cap: (p) => `Da dầu đừng bỏ bước này! Layer 4 bước buổi sáng có ${p}.`, hook: '“Da dầu đừng bỏ bước này”' },
  { format: 'review', topic: 'Review sản phẩm', cap: (p) => `KOC review ${p} sau 1 tháng dùng thật. Lọ nào không bết?`, hook: 'Creator cầm 3 lọ hỏi “Lọ nào không bết?”' },
  { format: 'educational', topic: 'Kiến thức thành phần', cap: (p) => `Sai lầm số 1 khi dùng niacinamide. Cách kết hợp đúng với ${p}.`, hook: '“Sai lầm số 1 khi dùng niacinamide”' },
  { format: 'storytelling', topic: 'Câu chuyện thương hiệu', cap: (p) => `3 năm trước chúng tôi suýt đóng cửa. Đây là câu chuyện phía sau ${p}.`, hook: '“3 năm trước chúng tôi suýt đóng cửa”' },
  { format: 'promo', topic: 'Khuyến mãi', cap: (p) => `FLASH SALE 12H: ${p} giảm 30%, nhập mã TET30, tặng mini size cho 100 đơn đầu.`, hook: 'Giá gạch đỏ hiện trong 1 giây đầu' },
  { format: 'unboxing', topic: 'Unboxing', cap: (p) => `Mở hộp combo mới có ${p}. Hộp quà xinh quá trời.`, hook: 'Tay mở hộp, tiếng “wow” 0,5 giây đầu' },
];

const COMMENTS: Array<{ text: string; kind: string; sentiment: string }> = [
  { text: 'Da nhạy cảm dùng được không shop?', kind: 'question', sentiment: 'neutral' },
  { text: 'Bao lâu thì thấy hiệu quả vậy ạ?', kind: 'question', sentiment: 'neutral' },
  { text: 'Bà bầu dùng được không?', kind: 'question', sentiment: 'neutral' },
  { text: 'Mình dùng 2 tuần thấy đỡ thâm thật', kind: 'praise', sentiment: 'positive' },
  { text: 'Thấm nhanh, không bết, makeup lên mượt', kind: 'praise', sentiment: 'positive' },
  { text: 'Đặt hôm 11.11 mà 6 ngày chưa tới', kind: 'complaint', sentiment: 'negative' },
  { text: 'Giá hơi cao so với dung tích', kind: 'objection', sentiment: 'negative' },
  { text: 'Sợ mua phải hàng giả quá', kind: 'objection', sentiment: 'negative' },
  { text: 'Thấy before–after thuyết phục nên chốt luôn', kind: 'purchase_reason', sentiment: 'positive' },
  { text: 'Combo hời quá, mua tặng mẹ', kind: 'purchase_reason', sentiment: 'positive' },
];
const CREATORS = ['@linh.reviewda', '@bacsi.thao', '@my.unbox', '@xanh.song', '@ngoc.skincare', '@tuan.men', '@ha.makeup'];

function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const daysAgo = (d: number, hour: number) => {
  const t = new Date(Date.now() - d * 86400000);
  t.setUTCHours(hour - 7, Math.floor((d * 7) % 60), 0, 0);
  return t.toISOString();
};

export function seedDemo(): string {
  if (get('SELECT id FROM competitors WHERE is_demo = 1 AND workspace_id = @w', { w: ws() })) return 'Dữ liệu mẫu đã có sẵn.';
  const r = rng(42);
  const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)];
  for (const [ci, c] of COMPS.entries()) {
    const id = Number(run('INSERT INTO competitors(name, color, notes, is_demo, workspace_id) VALUES (@n, @c, @notes, 1, @w)', { n: c.name, c: c.color, notes: 'Dữ liệu mẫu', w: ws() }).lastInsertRowid);
    for (const [platform, collector] of [['facebook', 'muse'], ['instagram', 'instagram_graph'], ['threads', 'muse'], ['ad_library', 'muse'], ['tiktok', 'muse']]) {
      run('INSERT INTO channels(competitor_id, platform, handle, url, collector, enabled) VALUES (@id, @p, @h, @u, @col, @en)', {
        id, p: platform, h: '@' + slug(c.name).replace(/-/g, ''), u: platform === 'ad_library' ? null : `https://${platform}.com/${slug(c.name)}`, col: collector, en: platform === 'tiktok' ? 0 : 1,
      });
    }
    const posts: BundlePost[] = [];
    for (let i = 0; i < 22; i++) {
      const platform = pick(['facebook', 'instagram', 'instagram', 'threads']);
      const f = pick(FORMATS);
      const product = pick(c.products);
      const d = Math.floor(r() * 30);
      const hour = pick([8, 11, 12, 19, 20, 20, 21, 21, 22]);
      const viral = ci === 1 && i === 0;
      const views = Math.round((viral ? 1_200_000 : 40_000 + r() * 260_000) * c.scale);
      const isPromo = f.format === 'promo';
      const mentions = f.format === 'review' || f.format === 'unboxing' ? [pick(CREATORS)] : [];
      posts.push({
        platform, url: `https://demo.local/${slug(c.name)}/${platform}/${i}`, posted_at: daysAgo(viral ? 1 : d, hour),
        type: platform === 'threads' ? 'text' : pick(['reel', 'reel', 'post', 'carousel']), caption: f.cap(product),
        hashtags: [`#${slug(c.name).replace(/-/g, '')}`, '#skincare'], mentions, paid_partnership: mentions.length > 0,
        metrics: { views: { value: views }, likes: { value: Math.round(views * (0.02 + r() * 0.05)) }, comments: { value: Math.round(views * (0.002 + r() * 0.004)) }, shares: { value: Math.round(views * r() * 0.006) } },
        comments_sample: Array.from({ length: 4 + Math.floor(r() * 5) }, () => pick(COMMENTS)),
        topic: f.topic, format: f.format, hook: f.hook, products: [product],
        promo: isPromo ? { has: true, type: 'flash_sale', discount: '30%', code: 'TET30', campaign: 'Flash sale 12H' } : { has: false },
      });
    }
    const ads: BundleAd[] = [];
    const nAds = ci === 1 ? 12 : 5 + Math.floor(r() * 4);
    for (let i = 0; i < nAds; i++) {
      const burst = ci === 1 && i < 6;
      const angle = burst ? c.angle[0] : pick(c.angle);
      const product = pick(c.products);
      ads.push({
        library_id: `demo-${ci}-${i}`, started_at: daysAgo(burst ? Math.floor(r() * 2) : 3 + Math.floor(r() * 60), 9),
        platforms: r() > 0.3 ? ['facebook', 'instagram'] : ['facebook'], format: pick(['video', 'video', 'image', 'carousel']),
        body: `${angle}. ${product} chính hãng, giao nhanh 2h nội thành.`, headline: burst ? 'Giảm 45% combo, chỉ 3 ngày' : `${product}: ${angle.toLowerCase()}`,
        cta: pick(['Mua ngay', 'Tìm hiểu thêm', 'Nhắn tin', 'Đặt hàng']), landing_url: `https://${slug(c.name)}.vn/${slug(product)}`,
        versions: 1 + Math.floor(r() * 4), countries: ['VN'], angle, product, offer: burst ? 'Giảm 45%' : undefined,
      });
    }
    const bundle: Bundle = {
      competitor: c.name, run_started_at: new Date().toISOString(), posts, ads,
      stories: Array.from({ length: 3 }, (_, i) => ({ platform: 'instagram', observed_at: daysAgo(i, 10), text_on_screen: pick(['Freeship đơn từ 199K', 'Mã HANA45 giảm 45%', 'Livestream 20h tối nay', 'Hàng mới về']), promo_code: i === 1 ? 'SALE20' : undefined })),
      livestreams: [{ platform: 'facebook', scheduled_or_started_at: daysAgo(-2, 20), title: `Livestream tri ân cùng ${c.name}`, url: `https://demo.local/${slug(c.name)}/live` }],
    };
    importBundle(bundle, 'demo', undefined, id);
  }
  computeAlerts();
  return 'Đã tạo dữ liệu mẫu cho 4 đối thủ.';
}

export function removeDemo(): string {
  const r = run('DELETE FROM competitors WHERE is_demo = 1 AND workspace_id = @w', { w: ws() });
  return `Đã xoá ${r.changes} đối thủ mẫu và toàn bộ dữ liệu của họ.`;
}
