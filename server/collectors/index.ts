import { all, run } from '../db.ts';
import { importBundle, type Bundle } from '../services/importer.ts';
import { runInWorkspace } from '../services/workspace.ts';
import { getSettings } from '../services/settings.ts';
import { nowDb } from '../util.ts';

type Channel = { id: number; competitor_id: number; workspace_id: number; competitor_name: string; platform: string; handle: string | null; url: string | null; collector: string };

/** Mỗi collector nhận một kênh và trả về Bundle cùng định dạng với file Agent. */
type Collector = (ch: Channel) => Promise<Bundle>;

function usernameOf(ch: Channel): string {
  if (ch.handle) return ch.handle.replace(/^@/, '').trim();
  const m = (ch.url ?? '').match(/(?:instagram\.com|threads\.(?:net|com))\/@?([A-Za-z0-9._]+)/);
  if (!m) throw new Error('Thiếu username: điền handle hoặc URL hồ sơ');
  return m[1];
}

/** Instagram Graph API, Business Discovery: đọc post công khai của tài khoản business/creator khác. */
const instagramGraph: Collector = async (ch) => {
  const s = getSettings();
  if (!s.ig_user_id || !s.ig_access_token) throw new Error('Chưa có IG User ID và Access Token trong Cài đặt');
  const username = usernameOf(ch);
  const fields = `business_discovery.username(${username}){username,followers_count,media_count,media.limit(25){caption,like_count,comments_count,media_type,media_product_type,permalink,timestamp,media_url,thumbnail_url}}`;
  const url = `https://graph.facebook.com/${s.graph_version}/${s.ig_user_id}?fields=${encodeURIComponent(fields)}&access_token=${encodeURIComponent(s.ig_access_token)}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  const data = (await res.json()) as {
    error?: { message: string };
    business_discovery?: { media?: { data?: Array<Record<string, string | number | undefined>> } };
  };
  if (!res.ok || data.error) throw new Error(`Graph API: ${data.error?.message ?? res.status}`);
  const media = data.business_discovery?.media?.data ?? [];
  return {
    competitor: ch.competitor_name,
    run_started_at: new Date().toISOString(),
    posts: media.map((m) => {
      const caption = String(m.caption ?? '');
      return {
        platform: 'instagram',
        url: String(m.permalink),
        posted_at: String(m.timestamp),
        type: m.media_product_type === 'REELS' ? 'reel' : String(m.media_type ?? '').toLowerCase() === 'carousel_album' ? 'carousel' : String(m.media_type ?? 'post').toLowerCase(),
        caption,
        hashtags: caption.match(/#[\p{L}\p{N}_]+/gu) ?? [],
        mentions: caption.match(/@[A-Za-z0-9._]+/g) ?? [],
        media_url: String(m.thumbnail_url ?? m.media_url ?? ''),
        metrics: { likes: { value: Number(m.like_count ?? 0) }, comments: { value: Number(m.comments_count ?? 0) } },
      };
    }),
  };
};

/** Threads API: khung sẵn, điền endpoint khi có quyền truy cập dữ liệu hồ sơ công khai. */
const threadsApi: Collector = async () => {
  const s = getSettings();
  if (!s.threads_access_token) throw new Error('Chưa có Threads Access Token trong Cài đặt');
  throw new Error('Collector Threads API chưa triển khai. Tạm thời để Agent quét kênh Threads.');
};

/** Tên tài khoản TikTok từ handle hoặc link hồ sơ (tiktok.com/@ten). */
function tiktokUser(ch: Channel): string {
  const m = (ch.url ?? '').match(/tiktok\.com\/@([A-Za-z0-9._]+)/);
  const u = m?.[1] ?? (ch.handle ?? '').replace(/^@/, '').trim();
  if (!u) throw new Error('Thiếu tài khoản TikTok: dán link dạng tiktok.com/@ten hoặc @ten');
  return u;
}

/**
 * Dự phòng TikTok qua Apify (actor clockworks/tiktok-scraper). Chỉ chạy với kênh chọn cách thu thập "Apify".
 * Trả phí theo số video, nên giới hạn số video mỗi lần (apify_tiktok_per_profile).
 */
const apifyTiktok: Collector = async (ch) => {
  const s = getSettings();
  if (!s.apify_token) throw new Error('Chưa có Apify token trong Cài đặt');
  const user = tiktokUser(ch);
  const per = Math.min(100, Math.max(1, Number(s.apify_tiktok_per_profile) || 20));
  const res = await fetch('https://api.apify.com/v2/acts/clockworks~tiktok-scraper/run-sync-get-dataset-items?timeout=240', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${s.apify_token}` },
    body: JSON.stringify({ profiles: [user], resultsPerPage: per, shouldDownloadVideos: false, shouldDownloadCovers: false, shouldDownloadSubtitles: false }),
    signal: AbortSignal.timeout(300_000),
  });
  if (!res.ok) throw new Error(`Apify: ${res.status} ${(await res.text()).slice(0, 200)}`);
  const items = (await res.json()) as Array<Record<string, any>>;
  const tagName = (h: unknown) => (typeof h === 'string' ? h : (h as { name?: string })?.name ?? '');
  return {
    competitor: ch.competitor_name,
    run_started_at: new Date().toISOString(),
    posts: items.filter((v) => v && v.webVideoUrl).map((v) => ({
      platform: 'tiktok',
      url: String(v.webVideoUrl),
      posted_at: v.createTimeISO ?? (v.createTime ? new Date(Number(v.createTime) * 1000).toISOString() : undefined),
      type: v.isSlideshow || /\/photo\//.test(String(v.webVideoUrl)) ? 'carousel' : 'video',
      caption: String(v.text ?? ''),
      hashtags: (Array.isArray(v.hashtags) ? v.hashtags : []).map(tagName).filter(Boolean).map((h: string) => (h.startsWith('#') ? h : `#${h}`)),
      mentions: Array.isArray(v.mentions) ? v.mentions.map(String) : undefined,
      paid_partnership: !!(v.isAd || v.isSponsored),
      media_url: v.videoMeta?.coverUrl ?? v.videoMeta?.originalCoverUrl ?? undefined,
      metrics: { views: v.playCount ?? null, likes: v.diggCount ?? null, comments: v.commentCount ?? null, shares: v.shareCount ?? null },
    })),
  };
};

export const COLLECTOR_IMPL: Record<string, Collector> = { instagram_graph: instagramGraph, threads_api: threadsApi, apify_tiktok: apifyTiktok };

/** Chạy mọi kênh bật sẵn có collector dạng API. Kênh 'muse' do Agent tự chạy và đổ file về inbox. */
export async function collectApi(): Promise<string> {
  const channels = all<Channel>(`
    SELECT ch.*, c.name competitor_name, c.workspace_id FROM channels ch JOIN competitors c ON c.id = ch.competitor_id
    WHERE ch.enabled = 1 AND c.archived = 0 AND ch.collector IN ('instagram_graph', 'threads_api', 'apify_tiktok')`);
  if (!channels.length) return 'Không có kênh nào dùng API. Kênh dùng Agent được nhập qua thư mục inbox.';
  const lines: string[] = [];
  for (const ch of channels) {
    try {
      const bundle = await COLLECTOR_IMPL[ch.collector](ch);
      const s = runInWorkspace(ch.workspace_id, () => importBundle(bundle, ch.collector, undefined, ch.competitor_id));
      run('UPDATE channels SET last_collected_at = @at, last_status = @st WHERE id = @id', { id: ch.id, at: nowDb(), st: `ok: ${s.posts} bài` });
      lines.push(`${ch.competitor_name}/${ch.platform}: ${s.posts} bài (${s.new_posts} mới)`);
    } catch (e) {
      run('UPDATE channels SET last_collected_at = @at, last_status = @st WHERE id = @id', { id: ch.id, at: nowDb(), st: `lỗi: ${(e as Error).message}` });
      lines.push(`${ch.competitor_name}/${ch.platform}: lỗi ${(e as Error).message}`);
    }
  }
  return lines.join('\n');
}
