export type Platform = { label: string; color: string; ready: boolean };
export type Channel = { id?: number; platform: string; handle: string | null; url: string | null; collector: string; enabled: number | boolean; last_collected_at?: string | null; last_status?: string | null; backfilled_at?: string | null };
export type ScanStatus = { state: string; label: string; detail: string | null; tone: 'good' | 'info' | 'warn' | 'bad' | 'muted'; pending_backfill: number[] };
export type BrandProfile = { industry?: string; products?: Array<{ name?: string; price?: string }>; audience?: string; sales_channels?: string; differentiators?: string; goals?: string };
export type Competitor = { id: number; name: string; color: string; notes: string | null; is_self: number; profile?: BrandProfile | null; is_demo: number; archived: number; channels: Channel[]; posts: number; last_post_at: string | null; scan?: ScanStatus | null };

export const FORMAT_LABEL: Record<string, string> = {
  review: 'Review', before_after: 'Before–after', tutorial: 'Tutorial', educational: 'Educational', storytelling: 'Storytelling',
  unboxing: 'Unboxing', promo: 'Khuyến mãi', ugc: 'UGC', behind_the_scenes: 'Hậu trường', other: 'Khác',
};
export const KIND_LABEL: Record<string, string> = {
  question: 'Câu hỏi', praise: 'Khen', complaint: 'Phàn nàn', purchase_reason: 'Lý do mua', objection: 'Lý do không mua', other: 'Khác',
};
export const KIND_TONE: Record<string, string> = { question: 'info', praise: 'good', complaint: 'bad', purchase_reason: 'good', objection: 'warn', other: 'muted' };

/** Thời gian trong DB là UTC 'YYYY-MM-DD HH:MM:SS'. */
/**
 * Bản nhúng chính thức (iframe công khai, không cần khoá) của bài Facebook / Instagram / Threads / TikTok.
 * Dùng để xem video và bài không có ảnh ngay trong Radar. Trả về null nếu không nhúng được.
 */
export function embedFor(p: { platform: string; url: string; type: string | null }): { src: string; height: number } | null {
  if (!/^https?:\/\//.test(p.url)) return null;
  const clean = p.url.split(/[?#]/)[0].replace(/\/+$/, '');
  if (p.platform === 'facebook') {
    const video = /\/(reel|videos|watch)\b/.test(p.url) || p.type === 'reel' || p.type === 'video';
    const href = encodeURIComponent(p.url);
    return video
      ? { src: `https://www.facebook.com/plugins/video.php?href=${href}&show_text=false&width=400`, height: 640 }
      : { src: `https://www.facebook.com/plugins/post.php?href=${href}&show_text=true&width=400`, height: 640 };
  }
  if (p.platform === 'instagram') {
    const m = clean.match(/instagram\.com\/(?:[^/]+\/)?(p|reel|tv)\/([^/]+)/);
    return m ? { src: `https://www.instagram.com/${m[1]}/${m[2]}/embed`, height: 680 } : null;
  }
  if (p.platform === 'threads') return /\/post\//.test(clean) ? { src: `${clean}/embed`, height: 600 } : null;
  if (p.platform === 'tiktok') {
    const id = clean.match(/tiktok\.com\/@[^/]+\/(?:video|photo)\/(\d+)/)?.[1];
    return id ? { src: `https://www.tiktok.com/embed/v2/${id}`, height: 740 } : null;
  }
  return null;
}

/** Ảnh dùng được (đã lưu trên máy hoặc link). "embed" nghĩa là bài cũ đã bỏ ảnh, xem bằng bản nhúng. */
export const imgSrc = (...vals: Array<string | null | undefined>): string | null =>
  vals.find((v) => !!v && (v.startsWith('/') || /^https?:\/\//.test(v))) ?? null;

export const parseDb = (s: string | null | undefined): Date | null => (s ? new Date(s.replace(' ', 'T') + 'Z') : null);

export function fmtDate(s: string | null | undefined, withTime = false): string {
  const d = parseDb(s);
  if (!d) return '—';
  return d.toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', year: withTime ? undefined : 'numeric', ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}) });
}

export function fmtShortDate(s: string | null | undefined): string {
  const d = parseDb(s);
  return d ? d.toLocaleDateString('vi-VN', { day: 'numeric', month: 'short' }) : '—';
}

export function timeAgo(s: string | null | undefined): string {
  const d = parseDb(s);
  if (!d) return '—';
  const m = Math.round((Date.now() - d.getTime()) / 60000);
  if (m < 1) return 'vừa xong';
  if (m < 60) return `${m} phút trước`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} giờ trước`;
  const dd = Math.round(h / 24);
  return dd < 30 ? `${dd} ngày trước` : fmtDate(s);
}

export function fmtNum(n: number | null | undefined): string {
  if (n == null) return '—';
  if (n >= 1e6) return (n / 1e6).toFixed(1).replace('.0', '') + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(1).replace('.0', '') + 'K';
  return String(Math.round(n));
}

export const pct = (cur: number, prev: number): number | null => (prev > 0 ? Math.round(((cur - prev) / prev) * 100) : null);

export function initials(name: string): string {
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0])
    .join('')
    .toUpperCase();
}

/** Ảnh nền giả cho bài chưa có ảnh: gradient theo màu đối thủ. */
export const placeholderBg = (color: string, seed: number) => `linear-gradient(${140 + (seed % 5) * 12}deg, ${color}, color-mix(in srgb, ${color} 45%, #111))`;
