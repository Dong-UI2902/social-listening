import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { all, get, run, tx, MEDIA_DIR } from '../db.ts';
import { PALETTE } from '../registry.ts';
import { metricValue, nowDb, shortHash, toDbTime } from '../util.ts';
import { getSetting } from './settings.ts';
import { runInWorkspace, ws, wsOrNull } from './workspace.ts';
import { EMBED, shrinkImage } from './media.ts';

/** Định dạng file Agent trả về (xem muse-skill-quet-doi-thu.md). Các trường AI (topic, format...) là tuỳ chọn. */
export type Bundle = {
  competitor: string;
  run_started_at?: string;
  run_finished_at?: string;
  posts?: BundlePost[];
  stories?: BundleStory[];
  ads?: BundleAd[];
  /** true: danh sách quảng cáo chỉ là phần đầu (bị giới hạn số lượng), không phải toàn bộ quảng cáo đang chạy. */
  ads_partial?: boolean;
  livestreams?: Array<{ platform?: string; scheduled_or_started_at?: string; title?: string; url?: string }>;
  notes?: string;
};
export type BundlePost = {
  platform: string;
  url?: string;
  posted_at?: string;
  type?: string;
  caption?: string;
  hashtags?: string[];
  mentions?: string[];
  paid_partnership?: boolean;
  metrics?: Record<string, unknown>;
  observed_at?: string;
  uncertain?: boolean;
  comments_sample?: Array<{ text: string; likes?: number; kind?: string; sentiment?: string }>;
  screenshot?: string;
  media_url?: string;
  topic?: string;
  format?: string;
  hook?: string;
  products?: string[];
  promo?: unknown;
};
export type BundleStory = { platform: string; observed_at?: string; text_on_screen?: string; link_sticker?: string; promo_code?: string; screenshot?: string };
export type BundleAd = {
  library_id?: string;
  started_at?: string;
  platforms?: string[];
  format?: string;
  body?: string;
  headline?: string;
  cta?: string;
  landing_url?: string;
  versions?: number;
  screenshot?: string;
  media_url?: string;
  countries?: string[];
  angle?: string;
  product?: string;
  offer?: string;
};

export type ImportStats = {
  competitor: string;
  created_competitor: boolean;
  posts: number;
  new_posts: number;
  comments: number;
  stories: number;
  ads: number;
  new_ads: number;
  livestreams: number;
};

function findOrCreateCompetitor(name: string): { id: number; created: boolean } {
  const row = get<{ id: number }>('SELECT id FROM competitors WHERE lower(name) = lower(@name) AND workspace_id = @w', { name, w: ws() });
  if (row) return { id: row.id, created: false };
  const n = get<{ n: number }>('SELECT COUNT(*) n FROM competitors WHERE workspace_id = @w', { w: ws() })?.n ?? 0;
  const r = run('INSERT INTO competitors(name, color, workspace_id) VALUES (@name, @color, @w)', { name, color: PALETTE[n % PALETTE.length], w: ws() });
  return { id: Number(r.lastInsertRowid), created: true };
}

function copyMedia(baseDir: string | undefined, rel: string | undefined): string | null {
  if (!rel) return null;
  if (/^https?:\/\//.test(rel) || rel.startsWith('/media/')) return rel;
  if (!baseDir) return null;
  const src = path.resolve(baseDir, rel);
  if (!existsSync(src)) return null;
  const name = shortHash(src + statSync(src).size) + path.extname(src).toLowerCase();
  const dest = path.join(MEDIA_DIR, name);
  if (!existsSync(dest)) copyFileSync(src, dest);
  return `/media/${name}`;
}

const str = (v: unknown): string | null => (v == null || v === '' ? null : String(v));

/**
 * Tài khoản creator trong bài: gộp mentions Agent gửi với các @tên tách từ caption.
 * Bỏ tài khoản của chính thương hiệu (tên chứa tên đối thủ), bài trả lời khách (caption mở đầu bằng @)
 * và bài công bố trúng giải (quá nhiều @tên, thường là khách chứ không phải KOC).
 *
 * Agent đôi khi gửi tên hiển thị thay vì tên tài khoản ("@Khánh Huyền"). Tên hiển thị được giữ nguyên cả cụm
 * (không cắt lấy chữ đầu). Một chữ đơn lẻ không giống tên tài khoản (có dấu, hoặc ngắn và không có . _ số) thường là
 * tên bị cắt: thử tìm tên đầy đủ trong caption ("@feather" + caption "Feather B" → "Feather B"), không thấy thì bỏ.
 */
const alnum = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/[^a-z0-9]/g, '');
const HANDLE = /^@?([A-Za-z0-9._]{2,30})$/;
const looksLikeHandle = (s: string) => /[._0-9]/.test(s);
const NAME_RX = /\p{Lu}[\p{L}\p{M}]*(?:[ \t]+\p{Lu}[\p{L}\p{M}]*)+/gu;
function fullNameIn(text: string, word: string): string | null {
  const w = alnum(word);
  if (!w) return null;
  for (const m of text.matchAll(NAME_RX)) if (alnum(m[0].split(/\s+/)[0]) === w) return m[0].replace(/\s+/g, ' ');
  return null;
}
export function extractMentions(given: unknown, caption: string | null | undefined, brand: string): string[] {
  const text = (caption ?? '').trim();
  const b = alnum(brand);
  const out = new Map<string, string>(); // khoá so khớp → giá trị lưu
  const put = (v: string) => {
    const k = alnum(v);
    if (k.length < 3) return;
    if (b.length >= 3 && k.includes(b)) return; // tài khoản của chính thương hiệu
    const prev = out.get(k);
    if (!prev || (looksLikeHandle(v) && !looksLikeHandle(prev))) out.set(k, v);
  };
  const putHandle = (h: string) => put('@' + h.replace(/^@+/, '').replace(/[.]+$/, '').toLowerCase());

  for (const raw of Array.isArray(given) ? given : []) {
    if (typeof raw !== 'string') continue;
    const s = raw.trim().replace(/\s+/g, ' ');
    if (!s) continue;
    const hm = s.match(HANDLE);
    if (hm) {
      const h = hm[1].replace(/[.]+$/, '');
      if (!looksLikeHandle(h)) {
        const name = fullNameIn(text, h);
        if (name) { put(name); continue; }
        if (h.length <= 4) continue; // "@mua": chữ thường bị cắt từ tên hiển thị
      }
      putHandle(h);
      continue;
    }
    const name = s.replace(/^@+/, '').trim();
    if (name.includes(' ')) { put(name); continue; } // tên hiển thị đầy đủ
    const full = fullNameIn(text, name); // một chữ có dấu ("@khánh") là tên bị cắt
    if (full) put(full);
  }

  // Bài công bố kết quả minigame/giveaway: @tên là khách trúng giải, không phải creator.
  const winners = /trúng (giải|thưởng)|chúc mừng|kết quả|công bố|winner|người may mắn/i.test(text);
  if (text && !text.startsWith('@') && !winners) {
    const found = [...text.matchAll(/(?:^|[^\w.@])@([A-Za-z0-9._]{2,30})/g)].map((m) => m[1]);
    if (found.length <= 5) for (const h of found) putHandle(h);
  }
  return [...out.values()];
}

/**
 * Gộp các cách viết khác nhau của cùng một creator trong một đối thủ ("@matcha.holic_" và "@matchaholic",
 * "Khánh Huyền" và "@khanhhuyen"): ưu tiên dạng giống tên tài khoản, rồi dạng gặp nhiều nhất.
 */
export function canonicalizeMentions(competitorId?: number): number {
  const rows = all<{ id: number; competitor_id: number; mentions: string | null }>(
    `SELECT id, competitor_id, mentions FROM posts WHERE mentions IS NOT NULL AND mentions <> '[]'${competitorId ? ' AND competitor_id = @c' : ''}`,
    competitorId ? { c: competitorId } : {},
  ).map((r) => {
    let m: string[] = [];
    try { const v = JSON.parse(r.mentions ?? '[]'); if (Array.isArray(v)) m = v.filter((x): x is string => typeof x === 'string'); } catch { /* bỏ qua */ }
    return { ...r, m };
  });
  const counts = new Map<string, Map<string, number>>();
  for (const r of rows) for (const v of r.m) {
    const k = `${r.competitor_id}|${alnum(v)}`;
    const c = counts.get(k) ?? new Map<string, number>();
    c.set(v, (c.get(v) ?? 0) + 1);
    counts.set(k, c);
  }
  const pick = new Map<string, string>();
  for (const [k, c] of counts) {
    pick.set(k, [...c.entries()].sort((a, z) => Number(looksLikeHandle(z[0])) - Number(looksLikeHandle(a[0])) || z[1] - a[1])[0][0]);
  }
  let changed = 0;
  for (const r of rows) {
    const next = [...new Set(r.m.map((v) => pick.get(`${r.competitor_id}|${alnum(v)}`) ?? v))];
    if (JSON.stringify(next) !== JSON.stringify(r.m)) { run('UPDATE posts SET mentions = @m WHERE id = @id', { m: next, id: r.id }); changed++; }
  }
  return changed;
}

/**
 * Chuẩn hoá link bài để cùng một bài không bị lưu hai lần: bỏ dấu "/" cuối, bỏ tham số theo dõi (giữ id, story_fbid, v, fbid),
 * đổi m./mobile./web. thành www., bỏ phần #.
 */
export function normalizeUrl(u: string | null): string | null {
  if (!u || !/^https?:\/\//i.test(u)) return u;
  try {
    const x = new URL(u.trim());
    x.hostname = x.hostname.toLowerCase().replace(/^(m|mobile|web)\./, 'www.');
    const keep = new Set(['story_fbid', 'id', 'v', 'fbid']);
    for (const k of [...x.searchParams.keys()]) if (!keep.has(k)) x.searchParams.delete(k);
    x.hash = '';
    return x.toString().replace(/\/+(\?|$)/, '$1');
  } catch {
    return u;
  }
}

/** Gộp các bài trùng link (khác nhau dấu "/" cuối, tham số...): giữ bài cũ nhất, chuyển comment, số liệu, ảnh sang, xoá bản thừa. */
export function mergeDuplicatePosts(): number {
  // Chỉ gộp trong cùng một đối thủ (mỗi workspace có bản đối thủ riêng).
  const groups = new Map<string, Array<{ id: number; url: string }>>();
  for (const p of all<{ id: number; url: string; competitor_id: number }>('SELECT id, url, competitor_id FROM posts ORDER BY id')) {
    const k = `${p.competitor_id}|${normalizeUrl(p.url) ?? p.url}`;
    groups.set(k, [...(groups.get(k) ?? []), p]);
  }
  let merged = 0;
  for (const [key, list] of groups) {
    const url = key.slice(key.indexOf('|') + 1);
    if (list.length < 2 && list[0].url === url) continue;
    const [keep, ...dups] = list;
    tx(() => {
      for (const dup of dups) {
        run(`UPDATE posts SET
               caption = COALESCE(caption, (SELECT caption FROM posts WHERE id = @d)),
               likes = COALESCE((SELECT likes FROM posts WHERE id = @d), likes),
               comments_count = COALESCE((SELECT comments_count FROM posts WHERE id = @d), comments_count),
               shares = COALESCE((SELECT shares FROM posts WHERE id = @d), shares),
               views = COALESCE((SELECT views FROM posts WHERE id = @d), views),
               media_url = COALESCE(media_url, (SELECT media_url FROM posts WHERE id = @d)),
               mentions = CASE WHEN mentions = '[]' THEN (SELECT mentions FROM posts WHERE id = @d) ELSE mentions END,
               paid_partnership = MAX(paid_partnership, (SELECT paid_partnership FROM posts WHERE id = @d))
             WHERE id = @k`, { k: keep.id, d: dup.id });
        run('UPDATE OR IGNORE comments SET post_id = @k WHERE post_id = @d', { k: keep.id, d: dup.id });
        run('UPDATE OR IGNORE post_metrics SET post_id = @k WHERE post_id = @d', { k: keep.id, d: dup.id });
        run('DELETE FROM posts WHERE id = @d', { d: dup.id }); // comment/số liệu còn sót (trùng) xoá theo khoá ngoại
        merged++;
      }
      if (keep.url !== url) run('UPDATE posts SET url = @u WHERE id = @k', { u: url, k: keep.id });
    });
  }
  return merged;
}

/** Tách creator cho các bài đã có (chạy lại được nhiều lần). */
export function backfillMentions(): number {
  let changed = 0;
  for (const p of all<{ id: number; caption: string | null; mentions: string | null; brand: string }>(
    'SELECT p.id, p.caption, p.mentions, c.name brand FROM posts p JOIN competitors c ON c.id = p.competitor_id',
  )) {
    let cur: unknown = [];
    try { cur = JSON.parse(p.mentions ?? '[]'); } catch { /* giữ rỗng */ }
    // Tính lại từ caption (bỏ các @tên tách trước đây mà nay bị loại), giữ tên Agent gửi không xuất hiện nguyên văn trong caption.
    const cap = (p.caption ?? '').toLowerCase();
    const kept = (Array.isArray(cur) ? cur : []).filter((h) => typeof h === 'string' && !(h.startsWith('@') && cap.includes(h.toLowerCase())));
    const next = extractMentions(kept, p.caption, p.brand);
    if (JSON.stringify(next) !== JSON.stringify(cur)) { run('UPDATE posts SET mentions = @m WHERE id = @id', { m: next, id: p.id }); changed++; }
  }
  return changed + canonicalizeMentions();
}

/**
 * Link ảnh của bài/story/quảng cáo, chấp nhận nhiều cách đặt tên: media_url | image_url | thumbnail_url | display_url | image ...,
 * hoặc mảng media/images/attachments (lấy phần tử đầu, là chuỗi hoặc {url|image_url|thumbnail_url}).
 */
const MEDIA_KEYS = ['media_url', 'image_url', 'thumbnail_url', 'thumbnail', 'display_url', 'image', 'cover_url', 'preview_url', 'img'];
const MEDIA_LISTS = ['media', 'images', 'media_urls', 'image_urls', 'attachments', 'carousel'];
function pickMedia(o: Record<string, unknown>): string | null {
  const asUrl = (v: unknown): string | null => {
    if (typeof v === 'string') return /^https?:\/\//.test(v) ? v : null;
    if (v && typeof v === 'object') {
      const r = v as Record<string, unknown>;
      for (const k of ['url', 'src', ...MEDIA_KEYS]) if (typeof r[k] === 'string' && /^https?:\/\//.test(r[k] as string)) return r[k] as string;
    }
    return null;
  };
  for (const k of MEDIA_KEYS) { const u = asUrl(o[k]); if (u) return u; }
  for (const k of MEDIA_LISTS) if (Array.isArray(o[k])) for (const it of o[k] as unknown[]) { const u = asUrl(it); if (u) return u; }
  return null;
}

/**
 * Tải ảnh từ link ngoài (CDN của Meta) về data/media. Link CDN của Facebook/Instagram hết hạn sau vài ngày và
 * Instagram chặn nhúng ảnh từ trang khác, nên phải lưu bản trên máy. Chạy nền sau mỗi lần nhập.
 */
let caching = false;
const MEDIA_COLS: Array<[string, string]> = [['posts', 'media_url'], ['posts', 'screenshot'], ['ads', 'media_url'], ['ads', 'screenshot'], ['stories', 'screenshot']];
export async function cacheRemoteMedia(limit = 60): Promise<{ saved: number; dropped: number }> {
  const out = { saved: 0, dropped: 0 };
  if (caching) return out;
  caching = true;
  try {
    for (const [table, col] of MEDIA_COLS) {
      const rows = all<{ id: number; u: string }>(`SELECT id, ${col} u FROM ${table} WHERE ${col} LIKE 'http%' ORDER BY id DESC LIMIT ${limit}`);
      for (const r of rows) {
        let local: string | null = null;
        let drop = false;
        try {
          const res = await fetch(r.u, { signal: AbortSignal.timeout(20_000) });
          const type = res.headers.get('content-type') ?? '';
          if (res.status === 403 || res.status === 404 || res.status === 410) drop = true; // hết hạn / không tồn tại
          else if (res.ok && type.startsWith('image/')) {
            const buf = Buffer.from(await res.arrayBuffer());
            if (buf.length > 0 && buf.length < 10_000_000) {
              // Thu nhỏ về 480px WebP nếu có thư viện sharp; không có thì giữ ảnh gốc.
              const small = await shrinkImage(buf);
              const ext = small ? '.webp' : type.includes('png') ? '.png' : type.includes('webp') ? '.webp' : type.includes('gif') ? '.gif' : '.jpg';
              const name = shortHash(r.u.split('?')[0] + buf.length) + (small ? '-s' : '') + ext;
              const dest = path.join(MEDIA_DIR, name);
              if (!existsSync(dest)) writeFileSync(dest, small ?? buf);
              local = `/media/${name}`;
            } else drop = true;
          } else if (res.ok) drop = true; // video hoặc trang HTML: không dùng làm ảnh
        } catch { /* lỗi mạng: để lần sau thử lại */ }
        if (local) { run(`UPDATE ${table} SET ${col} = @v WHERE id = @id`, { v: local, id: r.id }); out.saved++; }
        // Link hết hạn: bài đăng chuyển sang dùng bản nhúng, quảng cáo/story thì bỏ ảnh.
        else if (drop) { run(`UPDATE ${table} SET ${col} = @v WHERE id = @id`, { v: table === 'posts' && col === 'media_url' ? EMBED : null, id: r.id }); out.dropped++; }
      }
    }
  } finally {
    caching = false;
  }
  return out;
}

/**
 * Đọc số like/comment/share/view từ một bài, chấp nhận nhiều cách đặt tên:
 * trong `metrics` hoặc ngay trên bài; likes | like_count | likes_count | reactions; comments | comment_count | replies; ...
 * Mỗi giá trị có thể là số, chuỗi "1,2K" hoặc {raw, value}.
 */
const METRIC_KEYS: Record<'likes' | 'comments' | 'shares' | 'views', string[]> = {
  likes: ['likes', 'like_count', 'likes_count', 'num_likes', 'reactions', 'reaction_count', 'reactions_count'],
  comments: ['comments', 'comment_count', 'comments_count', 'num_comments', 'replies', 'reply_count', 'replies_count'],
  shares: ['shares', 'share_count', 'shares_count', 'reposts', 'repost_count', 'reshares'],
  views: ['views', 'view_count', 'views_count', 'plays', 'play_count', 'video_views', 'impressions'],
};
function readMetrics(p: Record<string, unknown>) {
  const m = (p.metrics && typeof p.metrics === 'object' ? p.metrics : {}) as Record<string, unknown>;
  const pick = (keys: string[]) => {
    for (const src of [m, p]) for (const k of keys) {
      const v = metricValue(src[k]);
      if (v != null && !(src === p && k === 'comments' && Array.isArray(src[k]))) return v;
    }
    return null;
  };
  return { likes: pick(METRIC_KEYS.likes), comments: pick(METRIC_KEYS.comments), shares: pick(METRIC_KEYS.shares), views: pick(METRIC_KEYS.views) };
}

/** TikTok: mã video/ảnh trong link chứa thời điểm đăng (32 bit đầu = giây Unix). Dùng khi Agent không ghi posted_at. */
export function tiktokPostedAt(u: unknown): string | null {
  const id = String(u ?? '').match(/tiktok\.com\/@[^/]+\/(?:video|photo)\/(\d{15,22})/)?.[1];
  if (!id) return null;
  const sec = Number(BigInt(id) >> 32n);
  return sec > 1_400_000_000 && sec < Date.now() / 1000 + 86400 ? toDbTime(new Date(sec * 1000).toISOString()) : null;
}

/** competitorId: đối thủ của việc Agent (biết chắc), không cần khớp theo tên. Không có thì khớp tên trong workspace hiện tại. */
export function importBundle(b: Bundle, source: string, baseDir?: string, competitorId?: number): ImportStats {
  if (!b || typeof b.competitor !== 'string' || !b.competitor.trim()) throw new Error('File thiếu trường "competitor"');
  return tx(() => {
    const known = competitorId ? get<{ id: number }>('SELECT id FROM competitors WHERE id = @id AND workspace_id = @w', { id: competitorId, w: ws() }) : undefined;
    const comp = known ? { id: known.id, created: false } : findOrCreateCompetitor(b.competitor.trim());
    const runAt = toDbTime(b.run_started_at) ?? nowDb();
    const stats: ImportStats = {
      competitor: b.competitor.trim(), created_competitor: comp.created,
      posts: 0, new_posts: 0, comments: 0, stories: 0, ads: 0, new_ads: 0, livestreams: 0,
    };

    for (const p of b.posts ?? []) {
      if (!p || !p.platform) continue;
      const platform = String(p.platform).toLowerCase();
      const postedAt = toDbTime(p.posted_at) ?? tiktokPostedAt(p.url);
      const url = normalizeUrl(str(p.url)) ?? `noid:${comp.id}:${platform}:${postedAt}:${shortHash(p.caption ?? '')}`;
      const channel = get<{ id: number }>('SELECT id FROM channels WHERE competitor_id = @c AND platform = @p ORDER BY id LIMIT 1', { c: comp.id, p: platform });
      const metrics = readMetrics(p as unknown as Record<string, unknown>);
      const observedAt = toDbTime(p.observed_at) ?? runAt;
      const existed = get('SELECT id FROM posts WHERE url = @url AND competitor_id = @c', { url, c: comp.id });
      run(
        `INSERT INTO posts(competitor_id, channel_id, platform, url, posted_at, type, caption, hashtags, mentions, paid_partnership,
           media_url, screenshot, source, uncertain, likes, comments_count, shares, views, metrics_at)
         VALUES (@competitor_id, @channel_id, @platform, @url, @posted_at, @type, @caption, @hashtags, @mentions, @paid,
           @media_url, @screenshot, @source, @uncertain, @likes, @comments, @shares, @views, @metrics_at)
         ON CONFLICT(competitor_id, url) DO UPDATE SET
           caption = COALESCE(excluded.caption, caption),
           posted_at = COALESCE(posted_at, excluded.posted_at),
           likes = COALESCE(excluded.likes, likes),
           comments_count = COALESCE(excluded.comments_count, comments_count),
           shares = COALESCE(excluded.shares, shares),
           views = COALESCE(excluded.views, views),
           metrics_at = CASE WHEN COALESCE(excluded.likes, excluded.comments_count, excluded.shares, excluded.views) IS NULL THEN metrics_at ELSE excluded.metrics_at END,
           media_url = COALESCE(excluded.media_url, media_url),
           screenshot = COALESCE(excluded.screenshot, screenshot),
           paid_partnership = MAX(paid_partnership, excluded.paid_partnership),
           mentions = CASE WHEN excluded.mentions <> '[]' THEN excluded.mentions ELSE mentions END`,
        {
          competitor_id: comp.id, channel_id: channel?.id ?? null, platform, url, posted_at: postedAt,
          type: str(p.type), caption: str(p.caption), hashtags: p.hashtags ?? [], mentions: extractMentions(p.mentions, p.caption, b.competitor),
          paid: !!p.paid_partnership, media_url: pickMedia(p as unknown as Record<string, unknown>), screenshot: copyMedia(baseDir, p.screenshot),
          source, uncertain: !!p.uncertain, ...metrics, metrics_at: observedAt,
        },
      );
      const postId = get<{ id: number }>('SELECT id FROM posts WHERE url = @url AND competitor_id = @c', { url, c: comp.id })!.id;
      // Bài trong group: người đăng bài (seller hỏi xưởng). Chỉ tên + link hồ sơ công khai, link phải là http(s).
      {
        const pr = p as Record<string, unknown>;
        const pAuthor = str(pr.author ?? pr.author_name)?.slice(0, 200) ?? null;
        const pUrl = str(pr.author_url ?? pr.profile_url);
        const pAuthorUrl = pUrl && /^https?:\/\//i.test(pUrl) ? pUrl.slice(0, 500) : null;
        if (pAuthor || pAuthorUrl) run('UPDATE posts SET author = COALESCE(@a, author), author_url = COALESCE(@u, author_url) WHERE id = @id', { a: pAuthor, u: pAuthorUrl, id: postId });
        if (/facebook\.com\/groups\//i.test(url)) {
          const g = get<{ id: number }>("SELECT id FROM channels WHERE competitor_id = @c AND url LIKE '%facebook.com/groups/%' ORDER BY id LIMIT 1", { c: comp.id });
          if (g && g.id !== channel?.id) run('UPDATE posts SET channel_id = @ch WHERE id = @id', { ch: g.id, id: postId });
        }
      }
      stats.posts++;
      if (!existed) stats.new_posts++;

      if (Object.values(metrics).some((v) => v != null)) {
        run(
          `INSERT INTO post_metrics(post_id, observed_at, likes, comments, shares, views) VALUES (@post_id, @at, @likes, @comments, @shares, @views)
           ON CONFLICT(post_id, observed_at) DO UPDATE SET likes = excluded.likes, comments = excluded.comments, shares = excluded.shares, views = excluded.views`,
          { post_id: postId, at: observedAt, ...metrics },
        );
      }
      if (p.topic || p.format || p.hook || p.products || p.promo) {
        run(
          `UPDATE posts SET topic = @topic, format = @format, hook = @hook, products = @products, promo = @promo, enriched_at = @at WHERE id = @id`,
          { id: postId, topic: str(p.topic), format: str(p.format), hook: str(p.hook), products: p.products ?? [], promo: p.promo ?? null, at: nowDb() },
        );
      }
      // Comment: comments_sample, hoặc mảng comments; mỗi phần tử là chuỗi hoặc {text|content|body, likes|like_count}.
      const rawComments = (p.comments_sample ?? (Array.isArray((p as Record<string, unknown>).comments) ? (p as Record<string, unknown>).comments : [])) as unknown[];
      for (const raw of rawComments) {
        const c = (typeof raw === 'string' ? { text: raw } : raw) as Record<string, unknown> | null;
        const text = c ? str(c.text ?? c.content ?? c.body ?? c.message) : null;
        if (!c || !text) continue;
        // Tên + link hồ sơ người comment: chỉ có khi workspace bật "Khách đang bực" (Agent mới ghi). Link phải là http(s).
        const author = str(c.author ?? c.author_name ?? c.name)?.slice(0, 200) ?? null;
        const aUrl = str(c.author_url ?? c.profile_url);
        const authorUrl = aUrl && /^https?:\/\//i.test(aUrl) ? aUrl.slice(0, 500) : null;
        const cv = { post_id: postId, text: text.slice(0, 2000), likes: metricValue(c.likes ?? c.like_count), kind: str(c.kind), sentiment: str(c.sentiment), author, author_url: authorUrl, at: nowDb() };
        const r = run('INSERT OR IGNORE INTO comments(post_id, text, likes, kind, sentiment, author, author_url, first_seen) VALUES (@post_id, @text, @likes, @kind, @sentiment, @author, @author_url, @at)', cv);
        stats.comments += Number(r.changes);
        if (!r.changes && (author || authorUrl)) {
          run('UPDATE comments SET author = COALESCE(author, @author), author_url = COALESCE(author_url, @author_url) WHERE post_id = @post_id AND text = @text', cv);
        }
      }
    }

    for (const s of b.stories ?? []) {
      if (!s?.platform) continue;
      const r = run(
        `INSERT OR IGNORE INTO stories(competitor_id, platform, observed_at, text, link, promo_code, screenshot)
         VALUES (@c, @platform, @at, @text, @link, @code, @shot)`,
        { c: comp.id, platform: String(s.platform).toLowerCase(), at: toDbTime(s.observed_at) ?? runAt, text: str(s.text_on_screen), link: str(s.link_sticker), code: str(s.promo_code), shot: copyMedia(baseDir, s.screenshot) ?? pickMedia(s as unknown as Record<string, unknown>) },
      );
      stats.stories += Number(r.changes);
    }

    if ((b.ads ?? []).length) {
      for (const a of b.ads ?? []) {
        const libraryId = str(a.library_id) ?? `noid:${comp.id}:${shortHash((a.headline ?? '') + (a.body ?? ''))}`;
        const existed = get('SELECT id FROM ads WHERE library_id = @id AND competitor_id = @c', { id: libraryId, c: comp.id });
        run(
          `INSERT INTO ads(competitor_id, library_id, started_at, last_seen_at, active, platforms, format, body, headline, cta, landing_url, versions, screenshot, media_url, countries, angle, product, offer, enriched_at)
           VALUES (@c, @library_id, @started_at, @seen, 1, @platforms, @format, @body, @headline, @cta, @landing_url, @versions, @screenshot, @media_url, @countries, @angle, @product, @offer, @enriched_at)
           ON CONFLICT(competitor_id, library_id) DO UPDATE SET
             last_seen_at = excluded.last_seen_at, active = 1,
             started_at = COALESCE(started_at, excluded.started_at),
             versions = COALESCE(excluded.versions, versions),
             body = COALESCE(excluded.body, body), headline = COALESCE(excluded.headline, headline),
             cta = COALESCE(excluded.cta, cta), screenshot = COALESCE(excluded.screenshot, screenshot),
             media_url = COALESCE(excluded.media_url, media_url)`,
          {
            c: comp.id, library_id: libraryId, started_at: toDbTime(a.started_at), seen: runAt,
            platforms: a.platforms ?? [], format: str(a.format), body: str(a.body), headline: str(a.headline), cta: str(a.cta),
            landing_url: str(a.landing_url), versions: a.versions ?? null, screenshot: copyMedia(baseDir, a.screenshot),
            media_url: pickMedia(a as unknown as Record<string, unknown>), countries: a.countries ?? [], angle: str(a.angle), product: str(a.product), offer: str(a.offer),
            enriched_at: a.angle || a.product ? nowDb() : null,
          },
        );
        stats.ads++;
        if (!existed) stats.new_ads++;
      }
      // Quảng cáo không còn thấy trong lần quét này coi như đã dừng. Nếu chỉ lấy phần đầu danh sách thì quảng cáo ngoài top
      // có thể vẫn chạy: chỉ coi là dừng khi đã 7 ngày không thấy.
      if (b.ads_partial) run("UPDATE ads SET active = 0 WHERE competitor_id = @c AND last_seen_at < datetime(@at, '-7 days')", { c: comp.id, at: runAt });
      else run('UPDATE ads SET active = 0 WHERE competitor_id = @c AND last_seen_at < @at', { c: comp.id, at: runAt });
    }

    for (const l of b.livestreams ?? []) {
      const at = toDbTime(l.scheduled_or_started_at);
      const url = str(l.url) ?? `noid:${comp.id}:${at}:${shortHash(l.title ?? '')}`;
      const r = run('INSERT OR IGNORE INTO livestreams(competitor_id, platform, at, title, url) VALUES (@c, @platform, @at, @title, @url)', {
        c: comp.id, platform: str(l.platform), at, title: str(l.title), url,
      });
      stats.livestreams += Number(r.changes);
    }
    if (stats.posts) canonicalizeMentions(comp.id);
    return stats;
  });
}

function logImport(filename: string, source: string, status: string, stats: unknown, error: string | null, competitor: string | null) {
  run('INSERT INTO imports(filename, competitor, source, status, stats, error, workspace_id) VALUES (@f, @c, @s, @st, @stats, @e, @ws)', {
    ws: wsOrNull() ?? 1,
    f: filename, c: competitor, s: source, st: status, stats, e: error,
  });
}

/** Nhập một nội dung JSON (một bundle hoặc mảng bundle). */
export function importJson(content: unknown, filename: string, source: string, baseDir?: string): ImportStats[] {
  const bundles = (Array.isArray(content) ? content : [content]) as Bundle[];
  const out: ImportStats[] = [];
  for (const b of bundles) {
    try {
      const s = importBundle(b, source, baseDir);
      logImport(filename, source, 'ok', s, null, s.competitor);
      out.push(s);
    } catch (e) {
      logImport(filename, source, 'error', null, (e as Error).message, (b as Bundle)?.competitor ?? null);
      throw e;
    }
  }
  return out;
}

/** Quét thư mục inbox: nhập mọi file .json rồi chuyển sang _da-nhap hoặc _loi. */
export function scanInbox(): { files: number; ok: number; failed: number; messages: string[] } {
  const dir = getSetting('inbox_dir');
  const done = path.join(dir, '_da-nhap');
  const bad = path.join(dir, '_loi');
  for (const d of [dir, done, bad]) mkdirSync(d, { recursive: true });
  const res = { files: 0, ok: 0, failed: 0, messages: [] as string[] };
  for (const f of readdirSync(dir)) {
    if (!f.toLowerCase().endsWith('.json')) continue;
    const full = path.join(dir, f);
    if (Date.now() - statSync(full).mtimeMs < 10_000) continue; // file có thể đang đồng bộ dở
    res.files++;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    try {
      const json = JSON.parse(readFileSync(full, 'utf8').replace(/^﻿/, ''));
      // File thả vào inbox thuộc workspace nội bộ (1) khi không chạy trong một workspace cụ thể.
      const stats = runInWorkspace(wsOrNull() ?? 1, () => importJson(json, f, 'muse', dir));
      renameSync(full, path.join(done, `${stamp}_${f}`));
      res.ok++;
      res.messages.push(`${f}: ${stats.map((s) => `${s.competitor} +${s.new_posts} bài, +${s.new_ads} ads`).join('; ')}`);
    } catch (e) {
      renameSync(full, path.join(bad, `${stamp}_${f}`));
      res.failed++;
      res.messages.push(`${f}: lỗi ${(e as Error).message}`);
    }
  }
  return res;
}

export const recentImports = () => all('SELECT * FROM imports WHERE workspace_id = @w ORDER BY id DESC LIMIT 50', { w: ws() });
