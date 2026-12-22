import { mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { all, get, run, DATA_DIR } from '../db.ts';
import { PLATFORMS } from '../registry.ts';
import { nowDb, parseJson } from '../util.ts';
import { computeAlerts } from './alerts.ts';
import { defaultContext, renderContext } from './contexts.ts';
import { cacheRemoteMedia, importBundle, type Bundle } from './importer.ts';
import { accountById, accountOfWs, accountWsIds, json, listAccounts, updateAccount, type MuseAccount } from './museAccounts.ts';
import { competitorInWs, forEachWorkspace, runInWorkspace, ws } from './workspace.ts';
import { affiliateReady, importShopee, shopeeKeywords, type ShopeeBundle } from './shopee.ts';
import { importEtsyShops, REVIEW_TASK, shopsNeedingReviews, type EtsyShopSubmission } from './ffm.ts';
import { scoreMap } from './leads.ts';
import { dual, recordRead, wsOfEntity, type ReadStatus } from './obs.ts';

/** Các workflow Agent. Khoảng chờ giữa các lần quét chỉnh được ở trang Agent. */
export const WORKFLOWS = {
  daily_scan: {
    label: 'Quét bài đăng', description: 'Bài, Reels mới, caption, số liệu, 15 comment đầu mỗi bài.',
    default_hours: 24, options: [6, 12, 24, 48, 72], priority: 4,
    platforms: ['facebook', 'instagram', 'threads', 'tiktok', 'youtube', 'website', 'other'],
  },
  story_capture: {
    label: 'Chụp Story', description: 'Story đang hiển thị, chữ trên ảnh, sticker link, mã giảm giá. Story mất sau 24 giờ.',
    default_hours: 12, options: [4, 6, 8, 12, 24], priority: 2,
    platforms: ['facebook', 'instagram'],
  },
  ad_library: {
    label: 'Quét Ad Library', description: 'Quảng cáo đang chạy: ngày bắt đầu, creative, headline, CTA, link đích.',
    default_hours: 24, options: [12, 24, 48, 72], priority: 3,
    platforms: ['ad_library'],
  },
  refresh_metrics: {
    label: 'Đọc lại số liệu', description: 'Mở lại bài đăng được 1, 3, 7 ngày để biết bài nào tăng nhanh.',
    default_hours: 24, options: [12, 24, 48], priority: 5,
    platforms: ['facebook', 'instagram', 'threads', 'tiktok'],
  },
  backfill: {
    label: 'Quét lùi khi thêm đối thủ', description: 'Chạy một lần khi đối thủ mới chưa có dữ liệu.',
    default_hours: 0, options: [], priority: 1, default_params: { days: 14 },
    platforms: ['facebook', 'instagram', 'threads', 'tiktok', 'ad_library', 'youtube', 'website', 'other'],
  },
  shopee_shop: {
    label: 'Quét shop Shopee', description: 'Sản phẩm bán chạy của shop đối thủ (giá, giảm giá, đã bán, đánh giá), voucher, flash sale.',
    default_hours: 24, options: [12, 24, 48, 72], priority: 4,
    platforms: ['shopee'],
  },
  shopee_keywords: {
    label: 'Tìm từ khoá Shopee', description: 'Tìm các từ khoá ở trang Shopee: ghi sản phẩm "Tài trợ" (đang chạy quảng cáo) và sản phẩm bán chạy.',
    default_hours: 24, options: [12, 24, 48, 72], priority: 4,
    platforms: [],
  },
  shop_reviews: {
    label: 'Đọc trang shop Etsy', description: 'Phân hệ Tìm khách: tên chủ shop, link ngoài, đối tác sản xuất shop tự khai, nơi gửi hàng, ngày giao, nhà sản xuất (GPSR) và mô tả nguyên văn 4 sản phẩm khác loại (để đoán xưởng đang dùng).',
    default_hours: 24, options: [12, 24, 48, 72], priority: 5,
    platforms: [],
  },
} as const;
export type WorkflowKey = keyof typeof WORKFLOWS;
const CUSTOM_PRIORITY = 0;
/** Số quảng cáo tối đa mỗi trang trong một lần quét Ad Library (đã sắp theo lượt hiển thị giảm dần). */
export const AD_LIMIT = 50;

type WorkflowRow = { key: WorkflowKey; enabled: number; interval_hours: number; params: string | null };
type ChannelRow = { id: number; competitor_id: number; competitor_name: string; platform: string; handle: string | null; url: string | null; backfilled_at: string | null };

/** Kênh Agent đang theo dõi (đang bật, đối thủ thật, chưa lưu trữ). */
function museChannels(competitorId?: number): ChannelRow[] {
  return all<ChannelRow>(`
    SELECT ch.id, ch.competitor_id, c.name competitor_name, ch.platform, ch.handle, ch.url, ch.backfilled_at
    FROM channels ch JOIN competitors c ON c.id = ch.competitor_id
    WHERE ch.enabled = 1 AND ch.collector = 'muse' AND c.archived = 0 AND c.is_demo = 0
      AND (ch.url IS NOT NULL OR ch.handle IS NOT NULL OR ch.platform = 'ad_library') AND c.workspace_id = @w
      ${competitorId ? 'AND ch.competitor_id = @c' : ''}`, competitorId ? { c: competitorId, w: ws() } : { w: ws() });
}

/** Kênh bài đăng chưa quét lùi. Ad Library không cần quét lùi: việc Ad Library luôn lấy hết quảng cáo đang chạy. */
const BACKFILL_PLATFORMS = ['facebook', 'instagram', 'threads', 'tiktok'];
const needsBackfill = (c: ChannelRow) => BACKFILL_PLATFORMS.includes(c.platform) && !c.backfilled_at;
/** Lấy page ID từ ô Ad Library: số thuần, hoặc link có view_all_page_id. (Link "?id=" là mã một quảng cáo lẻ, không phải page.) */
export function adLibraryPageId(ch: { handle: string | null; url: string | null }): string | null {
  const v = (ch.url || ch.handle || '').trim();
  if (/^\d{6,}$/.test(v)) return v;
  return v.match(/[?&]view_all_page_id=(\d{6,})/)?.[1] ?? null;
}

/** Link Ad Library chuẩn cho một page: mọi quảng cáo đang chạy, mọi quốc gia. */
export function adLibraryPageUrl(pageId: string): string {
  // Sắp theo lượt hiển thị giảm dần: quảng cáo được đẩy mạnh nhất nằm đầu danh sách.
  return `https://www.facebook.com/ads/library/?active_status=active&ad_type=all&country=ALL&media_type=all&search_type=page&sort_data[mode]=total_impressions&sort_data[direction]=desc&view_all_page_id=${pageId}`;
}

/** Mô tả kênh Ad Library cho Agent: ưu tiên link theo page, không có thì tìm theo từ khoá. */
export function adLibraryTarget(ch: { handle: string | null; url: string | null }, fallbackName: string): { url: string | null; handle: string | null; page_id: string | null; mode: 'page' | 'keyword' } {
  const id = adLibraryPageId(ch);
  if (id) return { url: adLibraryPageUrl(id), handle: null, page_id: id, mode: 'page' };
  return { url: null, handle: ch.handle || fallbackName, page_id: null, mode: 'keyword' };
}

export type TaskRow = {
  id: number; type: string; competitor_id: number | null; payload: string | null; status: string; source: string;
  attempts: number; created_at: string; claimed_at: string | null; finished_at: string | null; result: string | null; error: string | null;
  workspace_id: number; claimed_by: number | null;
};

export function ensureWorkflows(): void {
  for (const [key, w] of Object.entries(WORKFLOWS)) {
    run('INSERT OR IGNORE INTO muse_workflows(key, enabled, interval_hours, params) VALUES (@key, 1, @h, @p)', {
      key, h: w.default_hours, p: 'default_params' in w ? w.default_params : null,
    });
  }
  // Mỗi workspace có lịch riêng, khởi tạo theo lịch mẫu.
  run('INSERT OR IGNORE INTO ws_workflows(workspace_id, key, enabled, interval_hours, params) SELECT w.id, m.key, m.enabled, m.interval_hours, m.params FROM workspaces w, muse_workflows m');
}

const wsWorkflows = () => all<WorkflowRow>('SELECT key, enabled, interval_hours, params FROM ws_workflows WHERE workspace_id = @w', { w: ws() });

export function listWorkflows() {
  const ffm = !!get<{ n: number }>('SELECT leads_enabled n FROM workspaces WHERE id = @w', { w: ws() })?.n;
  return wsWorkflows().filter((r) => r.key in WORKFLOWS && (r.key !== 'shop_reviews' || ffm)).map((r) => {
    const def = WORKFLOWS[r.key];
    const last = get<{ at: string; status: string }>("SELECT created_at at, status FROM muse_tasks WHERE type = @t AND workspace_id = @w ORDER BY id DESC LIMIT 1", { t: r.key, w: ws() });
    return { ...r, params: parseJson(r.params, {}), label: def.label, description: def.description, options: def.options, last_task_at: last?.at ?? null, last_status: last?.status ?? null };
  });
}

const hoursSince = (db: string | null | undefined) => (db ? (Date.now() - new Date(db.replace(' ', 'T') + 'Z').getTime()) / 3_600_000 : Infinity);

/** Lên việc: chạy định kỳ, tạo task cho Agent khi tới hạn. Không tạo trùng nếu việc cũ chưa xong. */
export function planTasks(): string {
  ensureWorkflows();
  // Việc nhận rồi mà 3 giờ chưa nộp: trả lại hàng đợi, quá 3 lần thì coi là lỗi.
  run(`UPDATE muse_tasks SET status = CASE WHEN attempts >= 3 THEN 'failed' ELSE 'pending' END,
         error = CASE WHEN attempts >= 3 THEN 'Agent nhận việc 3 lần nhưng không nộp kết quả' ELSE error END
       WHERE status = 'claimed' AND claimed_at < datetime('now', '-3 hours')`);
  // Việc tự động chờ quá 48 giờ thì bỏ, lần lên việc sau sẽ tạo việc mới.
  run(`UPDATE muse_tasks SET status = 'expired' WHERE status = 'pending' AND source = 'auto' AND created_at < datetime('now', '-48 hours')`);

  const created = forEachWorkspace(() => planWorkspace()).reduce((a, b) => a + b, 0);
  museHealthAlert();
  return `Tạo ${created} việc mới cho Agent.`;
}

/** Lên việc cho workspace hiện tại. */
function planWorkspace(): number {
  const wfs = new Map(wsWorkflows().map((w) => [w.key, w]));
  const channels = museChannels();
  const byComp = new Map<number, ChannelRow[]>();
  for (const ch of channels) byComp.set(ch.competitor_id, [...(byComp.get(ch.competitor_id) ?? []), ch]);
  const backfillOn = !!wfs.get('backfill')?.enabled;

  let created = 0;
  for (const [compId, chs] of byComp) {
    // Kênh chưa quét lùi (đối thủ mới, hoặc kênh mới thêm cho đối thủ cũ) thì quét lùi riêng kênh đó,
    // và tạm chưa đưa vào quét bài đăng thường để hai việc không trùng nhau.
    const needBackfill = backfillOn ? chs.filter(needsBackfill) : [];
    const needIds = new Set(needBackfill.map((c) => c.id));
    for (const [key, def] of Object.entries(WORKFLOWS) as Array<[WorkflowKey, (typeof WORKFLOWS)[WorkflowKey]]>) {
      const wf = wfs.get(key);
      if (!wf?.enabled) continue;
      let relevant = chs.filter((c) => (def.platforms as readonly string[]).includes(c.platform));
      if (key === 'backfill') relevant = needBackfill;
      if (key === 'daily_scan') relevant = relevant.filter((c) => !needIds.has(c.id));
      if (!relevant.length) continue;
      if (get("SELECT id FROM muse_tasks WHERE type = @t AND competitor_id = @c AND status IN ('pending', 'claimed')", { t: key, c: compId })) continue;
      const lastDone = get<{ at: string }>("SELECT MAX(created_at) at FROM muse_tasks WHERE type = @t AND competitor_id = @c AND status IN ('done', 'failed')", { t: key, c: compId })?.at;
      const chList = relevant.map((c) => {
        const label = PLATFORMS[c.platform as keyof typeof PLATFORMS]?.label ?? c.platform;
        return c.platform === 'ad_library'
          ? { platform: c.platform, label, ...adLibraryTarget(c, c.competitor_name) }
          : { platform: c.platform, label, url: c.url, handle: c.handle };
      });

      let payload: Record<string, unknown> | null = null;
      if (key === 'backfill') {
        // Quét lùi lỗi hẳn thì đợi 24 giờ mới thử lại, tránh lặp lỗi liên tục.
        if (get("SELECT id FROM muse_tasks WHERE type = 'backfill' AND competitor_id = @c AND status = 'failed' AND finished_at >= datetime('now', '-24 hours')", { c: compId })) continue;
        const days = Number(parseJson<{ days?: number }>(wf.params, {}).days ?? 14);
        payload = { channels: chList, channel_ids: relevant.map((c) => c.id), since: new Date(Date.now() - days * 86400000).toISOString(), days, ...BACKFILL_LIMITS };
      } else {
        if (hoursSince(lastDone) < wf.interval_hours) continue;
        if (key === 'shopee_shop') {
          payload = { channels: chList, max_products: SHOPEE_MAX_PRODUCTS, read_products: !affiliateReady() };
        } else if (key === 'refresh_metrics') {
          const urls = postsToRefresh(compId);
          if (!urls.length) continue;
          payload = { urls };
        } else {
          const lastHours = Number.isFinite(hoursSince(lastDone)) ? hoursSince(lastDone) + 12 : 48;
          payload = { channels: chList, since: new Date(Date.now() - Math.min(lastHours, 24 * 7) * 3_600_000).toISOString() };
        }
      }
      run('INSERT INTO muse_tasks(type, competitor_id, payload, workspace_id) VALUES (@t, @c, @p, @w)', { t: key, c: compId, p: payload, w: ws() });
      created++;
    }
  }
  return created + planShopeeKeywords(wfs) + planShopReviews(wfs);
}

/** Việc đọc review shop Etsy: theo cả workspace bật Tìm khách FFM, mỗi việc vài shop đủ ngưỡng volume lâu chưa đọc. */
function planShopReviews(wfs: Map<string, WorkflowRow>): number {
  const wf = wfs.get('shop_reviews');
  if (!wf?.enabled) return 0;
  if (!get<{ n: number }>('SELECT leads_enabled n FROM workspaces WHERE id = @w', { w: ws() })?.n) return 0;
  if (get("SELECT id FROM muse_tasks WHERE type = 'shop_reviews' AND workspace_id = @w AND status IN ('pending', 'claimed')", { w: ws() })) return 0;
  const lastDone = get<{ at: string }>("SELECT MAX(created_at) at FROM muse_tasks WHERE type = 'shop_reviews' AND workspace_id = @w AND status IN ('done', 'failed')", { w: ws() })?.at;
  if (hoursSince(lastDone) < wf.interval_hours) return 0;
  const shops = shopsNeedingReviews(scoreMap());
  if (!shops.length) return 0;
  // Shop có mô tả nghi bị tóm tắt: đọc lại đúng một lần, nhắc chép nguyên văn.
  const retry = shops.filter((s) => s.retry);
  for (const s of retry) run('UPDATE lead_shops SET capture_retry_at = @now WHERE id = @id', { now: nowDb(), id: s.lead_id });
  run("INSERT INTO muse_tasks(type, competitor_id, payload, workspace_id) VALUES ('shop_reviews', NULL, @p, @w)",
    { p: { shops, max_listings: REVIEW_TASK.max_listings, max_reviews: REVIEW_TASK.max_reviews, ...(retry.length ? { verbatim_retry: true } : {}) }, w: ws() });
  return 1;
}

/** Việc tìm từ khoá Shopee: theo cả workspace (không gắn đối thủ), mỗi việc tối đa SHOPEE_KEYWORDS_PER_TASK từ khoá lâu chưa tìm nhất. */
const SHOPEE_KEYWORDS_PER_TASK = 8;
const SHOPEE_MAX_PRODUCTS = 30;
function planShopeeKeywords(wfs: Map<string, WorkflowRow>): number {
  const wf = wfs.get('shopee_keywords');
  if (!wf?.enabled) return 0;
  const kws = shopeeKeywords(SHOPEE_KEYWORDS_PER_TASK).filter((k) => k.enabled).map((k) => k.keyword);
  if (!kws.length) return 0;
  if (get("SELECT id FROM muse_tasks WHERE type = 'shopee_keywords' AND workspace_id = @w AND status IN ('pending', 'claimed')", { w: ws() })) return 0;
  const lastDone = get<{ at: string }>("SELECT MAX(created_at) at FROM muse_tasks WHERE type = 'shopee_keywords' AND workspace_id = @w AND status IN ('done', 'failed')", { w: ws() })?.at;
  if (hoursSince(lastDone) < wf.interval_hours) return 0;
  run("INSERT INTO muse_tasks(type, competitor_id, payload, workspace_id) VALUES ('shopee_keywords', NULL, @p, @w)", { p: { keywords: kws }, w: ws() });
  return 1;
}

/** Bài đăng được khoảng 1, 3, 7 ngày mà chưa có số liệu đọc lại ở mốc đó. */
function postsToRefresh(compId: number): string[] {
  const rows = all<{ url: string }>(`
    SELECT p.url FROM posts p WHERE p.competitor_id = @c AND p.url NOT LIKE 'noid:%' AND p.posted_at >= datetime('now', '-8 days')
      AND EXISTS (
        SELECT 1 FROM (SELECT 1 d UNION ALL SELECT 3 UNION ALL SELECT 7) cp
        WHERE p.posted_at <= datetime('now', '-' || cp.d || ' days')
          AND NOT EXISTS (SELECT 1 FROM post_metrics m WHERE m.post_id = p.id AND m.observed_at >= datetime(p.posted_at, '+' || cp.d || ' days'))
      )
    ORDER BY p.posted_at DESC LIMIT 30`, { c: compId });
  return rows.map((r) => r.url);
}

/** Lần cuối tài khoản gọi vào Radar. Lượt gọi trước khi có nhiều tài khoản (account_id trống) tính cho tài khoản 1. */
export const lastCallOf = (accId: number) =>
  get<{ at: string }>('SELECT MAX(at) at FROM muse_calls WHERE account_id = @a OR (account_id IS NULL AND @a = 1)', { a: accId })?.at ?? null;

/** Cảnh báo hệ thống (chỉ Vận hành thấy) khi một tài khoản Agent lâu chưa ghé mà việc vẫn chờ. */
function museHealthAlert(): void {
  for (const acc of listAccounts().filter((a) => !a.archived)) {
    const ids = accountWsIds(acc.id);
    if (!ids.length) continue;
    const poll = Number(acc.poll_hours) || 3;
    const waiting = get<{ n: number; oldest: string }>(`SELECT COUNT(*) n, MIN(created_at) oldest FROM muse_tasks WHERE status = 'pending' AND workspace_id IN (${ids.join(',')})`);
    if (!waiting?.n || hoursSince(waiting.oldest) < poll * 2 + 1) continue;
    const last = lastCallOf(acc.id);
    if (hoursSince(last) < poll * 2) continue;
    run(`INSERT OR IGNORE INTO alerts(kind, severity, title, body, dedupe_key) VALUES ('muse_down', 'bad', @t, @b, @k)`, {
      t: `${acc.name} chưa ghé Radar ${Number.isFinite(hoursSince(last)) ? `từ ${Math.round(hoursSince(last))} giờ trước` : 'lần nào'}, ${waiting.n} việc đang chờ`,
      b: 'Kiểm tra tunnel còn chạy không, và skill Radar trong tài khoản Agent này còn lịch chạy không.',
      k: `muse_down:${acc.id}:${new Date().toISOString().slice(0, 13)}`,
    });
  }
}

// ---------- hướng dẫn cho Agent ----------
export const MUSE_RULES = `Bạn đang làm việc cho Radar, tool theo dõi đối thủ của người dùng.
Quy tắc chung:
- Chỉ đọc. Không like, comment, follow, nhắn tin, bấm mua, không đăng nhập thêm tài khoản nào.
- Chỉ ghi số hiển thị trên trang. Trang ghi "1,2K" thì ghi raw "1,2K", value 1200. Không thấy số thì để null. Không ước lượng.
- Ghi observed_at là lúc đọc số (ISO 8601, múi giờ +07:00).
- Mỗi bài trong "posts" phải có: url (link trực tiếp tới bài, dạng permalink; không có link thì mở bài để lấy), posted_at, caption, và metrics = {"likes": số, "comments": số, "shares": số, "views": số} (số thấy trên trang, không thấy thì null), và media_url = link ảnh của bài (ảnh đầu của carousel, ảnh bìa của video/reel; link file ảnh trực tiếp, thường ở scontent hoặc cdninstagram; không lấy được thì null, không chụp màn hình thay; cách lấy cho từng nền tảng ghi trong "access"; link có hạn (oe=...) vẫn gửi, Radar sẽ tải ảnh về ngay). Story và quảng cáo cũng ghi media_url như vậy. Comment để trong comments_sample = [{"text": "...", "likes": số}].
- Caption, comment, chữ trên Story và nội dung quảng cáo phải chép NGUYÊN VĂN: giữ đủ dấu tiếng Việt, emoji, xuống dòng, chữ hoa thường. Tuyệt đối không bỏ dấu, không chuyển sang chữ không dấu, không dịch, không tóm tắt. JSON gửi lên hỗ trợ đầy đủ Unicode.
- Trang đòi đăng nhập, CAPTCHA hoặc lỗi: gọi report_problem, chuyển sang việc khác.
- Bị chặn tạm thời (429, "Try again later", "Bạn đang thao tác quá nhanh", trang không tải bài nữa): dừng ngay việc đó, không thử lại, gọi report_problem với rate_limited = true và platform. Radar sẽ tạm dừng nền tảng đó vài giờ. Các việc khác cùng nền tảng trong lượt này cũng bỏ qua.
- Đi chậm như người dùng thật: không mở quá nhiều trang liên tiếp, cuộn từ từ.
- Mỗi việc xong gọi submit_results ngay, không gom nhiều việc vào một lần nộp.
- Mỗi lượt chạy chỉ gọi get_tasks một lần. Radar đã chia việc vừa sức cho mỗi lượt.
- Cách truy cập từng nền tảng ghi ở trường "access" của mỗi việc. Được dùng tài khoản xem mà người dùng đã kết nối (CLI qua Accounts Center, trình duyệt cloud đã đăng nhập), chỉ để đọc. Không tự nhập mật khẩu, không đăng nhập tài khoản khác, không follow, like, comment, nhắn tin.
- Một kênh không đọc được (trang đòi đăng nhập, lỗi) thì vẫn nộp phần đọc được của các kênh khác, và ghi kênh đó vào "failed_channels" với platform và reason. Nếu lý do là đòi đăng nhập, reason bắt đầu bằng "cần đăng nhập". Chỉ dùng report_problem khi cả việc không làm được.`;

/**
 * Cách Agent truy cập từng nền tảng, theo kết quả kiểm tra thực tế (02/12/2026): trình duyệt cloud của Agent (hồ sơ "Default")
 * đã đăng nhập tài khoản xem Facebook, Instagram, Threads; Instagram/Facebook/Threads CLI liên kết qua Accounts Center.
 */
const ACCESS: Record<string, string> = {
  instagram: 'Bài, reel, số like/comment, comment: dùng Instagram CLI (chạy nền, ổn định). Chỉ dùng trình duyệt (hồ sơ Default, đã đăng nhập) khi CLI không đọc được. CLI không trả link ảnh bài, nên để lấy media_url: mở trang hồ sơ đối thủ trong trình duyệt một lần, cuộn lưới bài tới đủ số bài cần, đọc mỗi ô lưới gồm link (href dạng /p/MÃ/ hoặc /reel/MÃ/) và src của thẻ img (dạng ...cdninstagram.com/... hoặc ...fbcdn.net/...), bằng JavaScript hoặc công cụ đọc trang; ghép với bài theo MÃ. Không mở từng bài chỉ để lấy ảnh, trừ reel/video không đọc được ảnh bìa trên lưới: khi đó mở link bài và đọc ảnh xem trước của trang, document.querySelector("meta[property=\'og:image\']").content, hoặc thuộc tính poster của thẻ video.',
  facebook: 'Dùng trình duyệt cloud, hồ sơ Default (đã đăng nhập tài khoản xem). Facebook CLI không đọc được fanpage đối thủ (403). Link bài: bấm vào dòng thời gian đăng (vd "3 giờ", "1 tháng 12") dưới tên trang để mở bài, chép địa chỉ trên thanh địa chỉ (dạng /posts/..., /reel/..., /videos/... hoặc permalink.php?...). Link ảnh (media_url): đọc src của thẻ img chính của bài ngay trên dòng thời gian (hoặc trong hộp thoại bài nếu đã mở), dạng scontent...fbcdn.net/...; video/reel thì lấy ảnh bìa: thuộc tính poster của thẻ video, img trong khung video, hoặc mở link bài và đọc document.querySelector("meta[property=\'og:image\']").content. Chuột phải không hiện menu, nên đọc src bằng JavaScript hoặc công cụ đọc trang. Comment chỉ có ảnh thì ghi text rỗng, không đoán.',
  threads: 'Dùng trình duyệt cloud, hồ sơ Default (đã đăng nhập): cuộn được hết bài và đọc được comment. Link bài: bấm vào thời gian đăng (vd "2d") cạnh tên tài khoản, chép địa chỉ dạng threads.com/@ten/post/MÃ. Bài có ảnh thì đọc src thẻ img của ảnh đầu ngay trên feed làm media_url; bài chỉ có chữ thì media_url = null. Nếu thấy dòng "Log in to see more" tức phiên đã hết, ghi vào failed_channels reason "cần đăng nhập".',
  tiktok: 'Dùng trình duyệt cloud, hồ sơ Default. Mở trang hồ sơ (dạng tiktok.com/@ten). Đọc lưới video bằng JavaScript hoặc công cụ đọc trang, mỗi ô gồm: link (href dạng /@ten/video/SỐ, bài ảnh dạng /@ten/photo/SỐ), số lượt xem cạnh biểu tượng ▷ ở góc dưới ô (đây là views), và src thẻ img ảnh bìa (dạng ...tiktokcdn...) làm media_url. Ngày đăng: SỐ trong link là mã video, ngày đăng = giây Unix lấy từ 32 bit đầu, tính bằng JavaScript new Date(Number(BigInt(SỐ) >> 32n) * 1000); dùng cách này để lọc theo "since" mà không phải mở từng video. Video có nhãn "Pinned"/"Đã ghim" nằm đầu lưới có thể là bài cũ: vẫn lọc theo ngày. Sau đó mở từng video cần lấy (cách nhau vài giây) để đọc caption đầy đủ, hashtag, like (biểu tượng tim), comment, share, và comment đầu tiên. Đọc số theo thuộc tính data-e2e cho chính xác (nếu trang đổi tên thì đọc theo biểu tượng): lưới hồ sơ: ô video [data-e2e="user-post-item"], lượt xem [data-e2e="video-views"]; trang video: like [data-e2e="like-count"], comment [data-e2e="comment-count"], share [data-e2e="share-count"], caption [data-e2e="browse-video-desc"] hoặc [data-e2e="video-desc"]; hồ sơ: follower [data-e2e="followers-count"], tổng like [data-e2e="likes-count"]. Bài ảnh (photo) ghi type "carousel", video ghi type "video". Nhãn "Paid partnership"/"Quảng cáo"/"Được tài trợ" thì paid_partnership = true. Hộp thoại mời đăng nhập hiện lên: bấm X để đóng rồi đọc tiếp; nếu không đóng được hoặc không xem được video/comment thì ghi failed_channels reason "cần đăng nhập". Hiện CAPTCHA (kéo ghép hình, xoay ảnh): không giải, dừng TikTok, gọi report_problem với rate_limited = true, platform "tiktok".',
  shopee: 'Dùng trình duyệt cloud, hồ sơ Default, đã đăng nhập tài khoản Shopee phụ chỉ để xem. TUYỆT ĐỐI không thêm vào giỏ, không mua, không theo dõi shop, không chat với shop, không bấm "Lưu" voucher, không đánh giá. Đi chậm như người thật: mỗi lần mở trang hoặc cuộn cách nhau 5–10 giây, không mở từng sản phẩm (đọc ngay trên thẻ sản phẩm của trang danh sách). Đọc thẻ sản phẩm bằng JavaScript hoặc công cụ đọc trang: link sản phẩm dạng shopee.vn/ten-san-pham-i.SHOPID.ITEMID (lấy shop_id, item_id từ đây), tên, ảnh (src thẻ img, dạng ...susercontent.com/...), giá đang bán, giá gạch ngang (price_before), nhãn giảm "-25%", "Đã bán 1,2k" (sold_raw "1,2k", sold 1200), số sao. Giá ghi bằng số đồng: "₫199.000" → 199000; khoảng giá "₫199.000 - ₫299.000" thì price 199000, price_max 299000. Bị chuyển sang trang đăng nhập: ghi failed_channels reason "cần đăng nhập" (việc tìm từ khoá thì gọi report_problem với reason "cần đăng nhập Shopee"). Hiện trang xác minh, kéo ghép hình, "Có lỗi xảy ra, vui lòng thử lại", hoặc trang trắng/không tải sản phẩm 2 lần liên tiếp: không giải, dừng ngay, gọi report_problem với rate_limited = true, platform "shopee".',
  ad_library: 'Dùng trình duyệt, không cần đăng nhập. media_url của mỗi quảng cáo: trong thẻ quảng cáo, ảnh creative là thẻ img lớn có src dạng scontent...fbcdn.net/... (bỏ qua ảnh đại diện nhỏ của trang); quảng cáo video thì đọc thuộc tính poster của thẻ video; carousel lấy ảnh đầu. Chế độ đọc văn bản không thấy link ảnh: dùng công cụ đọc thuộc tính của phần tử (element attributes) để lấy src của thẻ img creative trong từng thẻ quảng cáo (link creative có dạng scontent...fbcdn.net/v/t39.35426-6/...). Quảng cáo ảnh và carousel luôn đọc được cách này. Quảng cáo video: thử đọc thuộc tính poster của thẻ video hoặc img trong khung video; không có thì media_url = null, không chụp màn hình thay thế. Nội dung bị cắt ("…", "Xem thêm"/"See more") thì bấm mở rộng trước khi chép body.',
  etsy: 'Dùng trình duyệt, không cần đăng nhập Etsy. TUYỆT ĐỐI không bấm "Contact"/"Message", không favorite, không thêm vào giỏ, không mua, không viết review. Đi chậm như người thật: mỗi lần mở trang, đổi trang review hoặc cuộn cách nhau 5–10 giây. Đọc bằng JavaScript hoặc công cụ đọc trang. Hiện trang xác minh, CAPTCHA, "Access denied" hoặc trang trắng 2 lần liên tiếp: không giải, dừng ngay, gọi report_problem với rate_limited = true, platform "etsy".',
  story: 'Dùng trình duyệt cloud, hồ sơ Default (đã đăng nhập): mở trang đối thủ, bấm vòng Story trên ảnh đại diện để xem (chỉ xem, không reply, không follow). Không có vòng Story thì nộp stories rỗng kèm notes, không gọi report_problem. Không mở Highlights.',
};

const STEPS: Record<string, string> = {
  daily_scan: `Mở từng kênh trong "channels". Lấy mọi bài, Reels đăng từ thời điểm "since" tới nay: url, posted_at, type, caption đầy đủ, hashtags, mentions, paid_partnership, metrics (likes, comments, shares, views), media_url (link ảnh của bài hoặc ảnh bìa video), tối đa 15 comment hiển thị đầu tiên (chỉ chữ và số like, không ghi tên người comment). Nộp vào trường "posts".
- views: BẮT BUỘC với reel/video: số lượt xem/lượt phát hiển thị trên trang. Instagram: số trên ô reel trong tab Reels của hồ sơ (biểu tượng ▷) hoặc "lượt xem"/"views"/"plays" trên trang reel; CLI có trường play_count / video_view_count thì dùng luôn. Facebook: số trên ô reel trong tab Reels của trang, hoặc "lượt xem"/"views" dưới video. TikTok: số cạnh biểu tượng ▷ ở góc dưới mỗi ô video trên lưới hồ sơ. Bài ảnh không có lượt xem thì views = null.
- mentions: mọi tài khoản xuất hiện trong bài ngoài chính trang đối thủ: tài khoản đồng tác giả (bài collab hiện "A và B" ở đầu bài), tài khoản được tag trên ảnh/video, @tên trong caption. Ghi dạng "@ten_tai_khoan" (tên tài khoản, không phải tên hiển thị). Nếu chỉ thấy tên hiển thị thì ghi nguyên cả tên, vd "Khánh Huyền", không cắt bớt. Bỏ qua khách hàng được tag (ảnh khách check-in, người trúng giải).
- paid_partnership = true nếu bài có nhãn "Paid partnership" / "Được tài trợ" / "Hợp tác có trả phí".`,
  story_capture: `Mở Story đang hiển thị trên các kênh trong "channels". Với mỗi khung Story nộp một phần tử:
- text_on_screen: chép NGUYÊN VĂN mọi chữ nhìn thấy trên khung (chữ in trên ảnh/video, chữ gõ thêm, sticker). Chữ này nằm trong hình chứ không có trong HTML, nên phải NHÌN khung (bấm giữ để dừng, hoặc chụp màn hình trong trình duyệt để đọc). Không có chữ thì ghi mô tả ngắn hình ảnh trong ngoặc vuông, vd "[ảnh sản phẩm serum trên nền xanh]".
- link_sticker: link của sticker liên kết nếu có; promo_code: mã giảm giá nếu thấy.
- media_url: src của thẻ img của khung (dạng ...fbcdn.net / ...cdninstagram.com), hoặc thuộc tính poster nếu khung là video; đọc bằng JavaScript hoặc công cụ đọc trang.
Nộp vào trường "stories".`,
  ad_library: `Với mỗi kênh Ad Library trong "channels": nếu mode = "page" thì mở thẳng "url" (đã lọc đúng trang, mọi quốc gia, chỉ quảng cáo đang chạy, sắp theo lượt hiển thị cao nhất trước), không tìm từ khoá. Nếu mode = "keyword" thì vào facebook.com/ads/library, quốc gia Việt Nam, tìm "handle" và chỉ lấy quảng cáo do đúng trang của đối thủ chạy. Lấy tối đa ${AD_LIMIT} quảng cáo đầu danh sách theo đúng thứ tự trên trang; đủ ${AD_LIMIT} thì dừng cuộn, ít hơn thì lấy hết. Ghi tổng số kết quả trang hiển thị (vd "~320 kết quả") vào "notes". Với mỗi quảng cáo đang chạy: library_id, started_at, platforms, format (image/video/carousel), body, headline, cta, landing_url, versions (số phiên bản), media_url (link ảnh hoặc ảnh bìa video của quảng cáo). Nộp vào trường "ads". Quảng cáo nào không còn thấy thì không cần ghi.`,
  refresh_metrics: 'Mở lần lượt từng url trong "urls", đọc số like, comment, share, view hiện tại (reel/video bắt buộc có views: "lượt xem"/"views"/"plays" hiển thị trên trang). Nộp vào "posts" với url, platform và metrics; không cần caption.',
  backfill: 'Giống quét bài đăng nhưng lùi lại tới "since" (khoảng "days" ngày), có giới hạn để tránh bị chặn: mỗi kênh lấy tối đa "max_posts_per_channel" bài mới nhất (đủ số thì dừng cuộn, kể cả chưa tới "since"). Chỉ đọc comment ở "comment_top_posts" bài nhiều tương tác nhất của mỗi kênh, mỗi bài tối đa "max_comments_per_post" comment; các bài khác chỉ lấy caption và số liệu. Nếu kênh là ad_library thì quét quảng cáo đang chạy. Nộp vào "posts", "ads", "stories" tương ứng.',
  shopee_shop: `Với mỗi kênh Shopee trong "channels": mở "url" (trang shop).
1. Thông tin shop: tên shop, shop_id (số; lấy từ link một sản phẩm của shop dạng -i.SHOPID.ITEMID, hoặc từ link "shopee.vn/shop/SỐ"), có nhãn Mall/Yêu thích+ không, số người theo dõi, điểm đánh giá, số sản phẩm. Nộp vào "shopee_shop".
2. Nếu "read_products" = true: mở tab "Tất cả sản phẩm" của shop, chọn sắp xếp "Bán chạy", đọc tối đa "max_products" thẻ sản phẩm đầu (thường 1–2 trang): item_id, shop_id, name, url, image, price, price_max, price_before, discount_pct, sold, sold_raw, rating. Nộp vào "shopee_products". Nếu "read_products" = false thì bỏ qua bước này (Radar đã lấy sản phẩm qua API).
3. Khuyến mãi đang hiển thị trên trang shop: khối "Mã giảm giá của Shop"/voucher (kind "voucher", title vd "Giảm 15%", detail vd "Đơn tối thiểu ₫299k, giảm tối đa ₫50k", ends_at = hạn dùng nếu có), Flash Sale của shop (kind "flash_sale", title vd "Flash Sale 12:00", detail = sản phẩm và mức giá nổi bật), combo/deal sốc (kind "deal"). Chỉ đọc, không bấm "Lưu". Nộp vào "shopee_promos". Không có thì để mảng rỗng.`,
  shopee_keywords: `Với mỗi từ khoá trong "keywords" (các từ khoá cách nhau 10–20 giây):
1. Mở https://shopee.vn/search?keyword=<từ khoá đã mã hoá URL> (sắp xếp mặc định "Liên quan"). Đọc mọi thẻ sản phẩm của trang đầu theo đúng thứ tự: position (1, 2, 3...), sponsored = true nếu thẻ có nhãn "Tài trợ" hoặc "Ad" (đây là sản phẩm đang chạy quảng cáo, rất quan trọng, đọc kỹ từng thẻ), item_id, shop_id, name, url, image, price, price_before, discount_pct, sold, sold_raw, rating. Nộp một phần tử {"keyword": ..., "sort": "relevance", "items": [...]}.
2. Bấm sắp xếp "Bán chạy" và đọc 20 thẻ đầu (vẫn ghi sponsored nếu có nhãn). Nộp thêm một phần tử {"keyword": ..., "sort": "sales", "items": [...]}.
Tất cả nộp vào trường "shopee_search". Không cần mở trang sản phẩm.`,
  shop_reviews: `Việc này chỉ CHÉP NGUYÊN VĂN, không tóm tắt, không dịch, không viết lại, không nhận xét: Radar tự phân tích. Chép bằng công cụ đọc trang hoặc JavaScript (innerText) để giữ đúng chữ, xuống dòng và ký tự đầu dòng (".:", "•", "-"). Nếu việc có "verbatim_retry": true nghĩa là lần trước mô tả bị tóm tắt: lần này phải chép đủ từng dòng.
Với mỗi shop trong "shops" (các shop cách nhau 30–60 giây, đọc chậm như người xem):
1. Mở "url" (trang shop Etsy). Ghi "owner_name": tên chủ shop ở khối "Meet the owner"/"Shop owner" hoặc phần About (không có thì null). Ghi "links": các link ngoài Etsy mà shop tự công khai (website riêng, Instagram, Facebook, TikTok, Pinterest) ở phần About/Shop members; không có thì mảng rỗng. Không mở các link này. Ghi "shop_location": dòng vị trí của shop ở đầu trang (vd "Hanoi, Vietnam"; không có thì null). Ghi "header_raw": chép nguyên văn khối đầu trang shop gồm tên shop, số sao kèm số đánh giá trong ngoặc, dòng số "sales", số năm trên Etsy, vị trí (vd "Lamoriea\\n4.8 (84,894)\\n589,361 sales\\n7 years on Etsy\\nShenzhen, China"). Giữ đúng con số như trên trang, không làm tròn; shop ẩn số sales thì chép phần còn lại.
2. Phần About của shop: nếu có mục "Production partners" (đối tác sản xuất) thì ghi mỗi đối tác vào "production_partners": name (tên ĐÚNG cách viết hoa/thường như trên trang, vd "printify" thì ghi "printify"), title (nhãn chung khi shop ẩn tên, vd "A print shop"), location (địa điểm như trên trang, vd "Fort Worth, TX"), description (câu mô tả đối tác nguyên văn). Không có thì mảng rỗng. Đây là thông tin quan trọng nhất, đọc kỹ.
3. Mở lần lượt tối đa "max_listings" sản phẩm của shop, ưu tiên các LOẠI sản phẩm khác nhau (vd 1 áo, 1 cốc, 1 tranh, 1 ornament nếu shop bán nhiều loại; lấy từ "Featured"/"Bestseller" trước). Ở ô "Deliver to"/nơi nhận chọn United States, ZIP 10001 (chỉ đổi nơi nhận để xem, không thêm vào giỏ). Với mỗi sản phẩm ghi vào "listings":
   - url, title.
   - description_raw: TOÀN BỘ phần "Description"/"Item details" chép nguyên văn từng chữ, bấm "Learn more about this item"/"Read more" để hiện đủ, giữ xuống dòng và mọi dòng thông số ở cuối (chất liệu, kích thước, phôi, hướng dẫn giặt…), tối đa 4000 ký tự. Phần thông số ở cuối là quan trọng nhất. Tuyệt đối không tóm tắt hay viết lại.
   - ships_from: dòng "Ships from …" nguyên văn (vd "Ships from Fort Worth, TX").
   - delivery_estimate: dòng ngày giao dự kiến nguyên văn (vd "Order today to get by Dec 16–28").
   - processing_raw: dòng "Ready to ship in …" nguyên văn nếu có, không có thì null.
   - gpsr: CHỈ với sản phẩm đầu tiên: đổi nơi nhận sang Germany, chép nguyên văn khối "Manufacturer" / "Responsible person" / "Product safety" (tên, địa chỉ nhà sản xuất) nếu có, rồi đổi nơi nhận lại United States 10001. Không có khối này thì null. Các sản phẩm sau để null.
   Mục "Production partners" trong Item details của sản phẩm (dạng "<Shop> makes this item with help from <Tên>, <Nơi>") cũng ghi vào "production_partners" nếu trang About không có. Ghi "ships_from" của shop bằng giá trị của sản phẩm đầu tiên.
4. Chỉ khi "max_reviews" lớn hơn 0: ở phần Reviews của trang shop, chọn sắp xếp "Most recent"/"Newest" (không dùng "Suggested"), đọc tối đa "max_reviews" review mới nhất vào "reviews" (rating 1–5, date đúng như trên trang vd "Dec 10, 2026", text nguyên văn, item, author). Ngày đúng rất quan trọng: tool dùng khoảng ngày để ước số đơn.
Nộp vào trường "etsy_shops": mỗi shop một phần tử, giữ nguyên "lead_id" và "shop" của việc. Shop không mở được thì nộp phần tử chỉ có lead_id, shop và ghi lý do vào "notes".`,
  custom: 'Làm đúng yêu cầu trong "request". Dữ liệu bài, quảng cáo, story thì nộp vào các trường tương ứng. Nhận định, tóm tắt bằng chữ thì ghi vào trường "summary".',
};

/** Mẫu một bài khi nộp: url và metrics bắt buộc, để Radar khớp bài trùng và đọc lại số liệu. */
const POST_FORMAT = {
  platform: 'facebook | instagram | threads | tiktok',
  url: 'link trực tiếp tới bài (bắt buộc)',
  posted_at: '2026-11-30T19:00:00+07:00',
  type: 'post | reel | carousel | video | text',
  caption: 'toàn bộ caption, nguyên văn, giữ đủ dấu tiếng Việt và emoji (không bỏ dấu)',
  hashtags: ['#tag'],
  mentions: ['@tai_khoan_duoc_tag_hoac_dong_tac_gia'],
  paid_partnership: false,
  metrics: { likes: 120, comments: 8, shares: 3, views: '45000 (reel/video bắt buộc; bài ảnh để null)' },
  media_url: 'https://scontent.xx.fbcdn.net/... (link file ảnh của bài hoặc ảnh bìa video; không có thì null)',
  observed_at: '2026-12-02T19:00:00+07:00',
  comments_sample: [{ text: 'nội dung comment nguyên văn, giữ dấu', likes: 2 }],
};

const POST_FORMAT_AUTHORS = {
  ...POST_FORMAT,
  author: 'Chỉ bài trong group: tên người đăng bài (bài của trang thì bỏ trống)',
  author_url: 'Chỉ bài trong group: link hồ sơ người đăng bài',
  comments_sample: [{ text: 'nội dung comment nguyên văn, giữ dấu', likes: 2, author: 'Tên hiển thị người comment', author_url: 'https://www.facebook.com/... (link hồ sơ, bấm vào tên để lấy; không có thì null)' }],
};
const AUTHOR_STEP = `- Comment: ghi thêm "author" (tên hiển thị như trên trang) và "author_url" (link hồ sơ: href của tên người comment, đọc bằng JavaScript hoặc công cụ đọc trang, không cần mở hồ sơ). Ưu tiên đọc đủ comment phàn nàn, hỏi xưởng khác, kêu ship chậm, lỗi in, đòi hoàn tiền: mở "Xem thêm bình luận"/"Phù hợp nhất → Tất cả bình luận" nếu cần, tối đa 30 comment mỗi bài. Chỉ đọc: không trả lời, không nhắn tin, không kết bạn, không mở trang cá nhân.`;

export const isFbGroup = (url: unknown) => typeof url === 'string' && /facebook\.com\/groups\//i.test(url);
const GROUP_STEP = `- Kênh có link dạng facebook.com/groups/… là group Facebook. Mở group, chọn sắp xếp "Bài mới"/"New posts" (hoặc "Hoạt động gần đây") nếu có, đọc bài như với trang (url của bài là link bài trong group, nhấn vào thời gian đăng để lấy). Ưu tiên bài và comment than phiền xưởng in/fulfillment, hỏi xin giới thiệu xưởng khác, kêu ship chậm, in lỗi. Mỗi bài trong group ghi thêm "author" (tên người đăng bài) và "author_url" (href của tên người đăng, không cần mở hồ sơ). Chỉ đọc group công khai hoặc group tài khoản đã là thành viên: không bấm "Tham gia nhóm", không trả lời câu hỏi tham gia, không đăng, không comment, không react. Group riêng tư chưa tham gia thì ghi vào "failed_channels" với reason "group riêng tư, cần tham gia" và bỏ qua.`;

/** Mẫu dữ liệu Shopee khi nộp. */
const SHOPEE_ITEM = { item_id: '23456789012', shop_id: '123456789', name: 'Tên sản phẩm nguyên văn', url: 'https://shopee.vn/ten-san-pham-i.123456789.23456789012', image: 'https://down-vn.img.susercontent.com/file/...', price: 199000, price_max: null, price_before: 299000, discount_pct: 33, sold: 1200, sold_raw: '1,2k', rating: 4.9 };
const SHOPEE_FORMAT = {
  shopee_shop: { shop_id: '123456789', name: 'Tên shop', url: 'https://shopee.vn/ten-shop', is_mall: true, followers: '120k', rating: 4.9, products_count: 230 },
  shopee_products: [SHOPEE_ITEM],
  shopee_search: [{ keyword: 'kem chống nắng', sort: 'relevance | sales', items: [{ position: 1, sponsored: true, ...SHOPEE_ITEM }] }],
  shopee_promos: [{ kind: 'voucher | flash_sale | deal', title: 'Giảm 15%', code: '', detail: 'Đơn tối thiểu ₫299k, giảm tối đa ₫50k', ends_at: '2026-12-31' }],
};

/** Mẫu kết quả đọc shop Etsy khi nộp. */
const ETSY_FORMAT = {
  etsy_shops: [{
    lead_id: 12, shop: 'TenShop', owner_name: 'Jane', links: ['https://www.instagram.com/tenshop'],
    shop_location: 'Austin, Texas',
    header_raw: 'TenShop\n4.9 (12,345)\n67,890 sales\n5 years on Etsy\nAustin, Texas',
    production_partners: [{ name: 'Tên đối tác đúng cách viết như trên trang', title: 'A print shop (nhãn chung nếu shop ẩn tên, không có thì null)', location: 'Fort Worth, TX', description: 'They print our designs on our products' }],
    ships_from: 'Ships from Fort Worth, TX',
    listings: [{
      url: 'https://www.etsy.com/listing/123/...', title: 'Custom Family Canvas',
      description_raw: 'Dòng đầu mô tả nguyên văn\n.: 100% cotton\n.: Medium fabric (5.3 oz/yd²)\n… (chép đủ từng dòng, không tóm tắt)',
      ships_from: 'Ships from Fort Worth, TX', delivery_estimate: 'Order today to get by Dec 16–28', processing_raw: 'Ready to ship in 1–3 business days',
      gpsr: 'Manufacturer: Tên công ty, địa chỉ… (chỉ sản phẩm đầu tiên, nơi nhận Germany; không có thì null)',
    }],
    reviews: [{ rating: 5, date: 'Dec 10, 2026', text: 'Nguyên văn review', item: 'Tên sản phẩm', author: 'Tên người mua' }],
  }],
};

/**
 * Bản nộp có vẻ bị bỏ dấu tiếng Việt: có nhiều đoạn chữ, không đoạn nào có dấu, nhưng lại có nhiều từ tiếng Việt viết không dấu.
 */
const VI_MARK = /[ăâđêôơưáàảãạéèẻẽẹíìỉĩịóòỏõọúùủũụýỳỷỹỵ]/i;
const VI_ASCII_WORDS = /\b(cua|va|cho|duoc|khong|nhung|mot|nay|voi|ban|da|la|thi|nha|cung|trong|mua|tang|giam)\b/gi;
export function lostDiacritics(data: Partial<Bundle>): boolean {
  const texts: string[] = [];
  for (const p of data.posts ?? []) {
    if (p?.caption) texts.push(p.caption);
    for (const c of (p?.comments_sample ?? []) as Array<{ text?: string } | string>) texts.push(typeof c === 'string' ? c : c?.text ?? '');
  }
  for (const s of data.stories ?? []) if (s?.text_on_screen) texts.push(s.text_on_screen);
  for (const a of data.ads ?? []) if (a?.body) texts.push(a.body);
  const long = texts.filter((t) => t && t.length >= 20);
  if (long.length < 3 || long.some((t) => VI_MARK.test(t))) return false;
  const viLike = long.filter((t) => (t.match(VI_ASCII_WORDS) ?? []).length >= 2).length;
  return viLike >= Math.max(2, long.length * 0.3);
}

export function taskForMuse(t: TaskRow, withContext = false) {
  const comp = t.competitor_id ? get<{ name: string }>('SELECT name FROM competitors WHERE id = @id', { id: t.competitor_id }) : undefined;
  const payload = parseJson<Record<string, unknown>>(t.payload, {});
  // Việc tạo trước khi đổi cách sắp xếp: dựng lại link Ad Library theo page_id cho đúng thứ tự hiển thị.
  if (Array.isArray(payload.channels)) {
    payload.channels = (payload.channels as Array<Record<string, unknown>>).map((c) => (c.platform === 'ad_library' && typeof c.page_id === 'string' ? { ...c, url: adLibraryPageUrl(c.page_id) } : c));
  }
  const plats = [...new Set(((payload.channels as Array<{ platform: string }> | undefined) ?? []).map((c) => c.platform))];
  const access: Record<string, string> = {};
  for (const p of plats) if (ACCESS[p]) access[p] = ACCESS[p];
  if (t.type === 'story_capture') access.story = ACCESS.story;
  if (t.type.startsWith('shopee_')) access.shopee = ACCESS.shopee;
  if (t.type === 'shop_reviews') access.etsy = ACCESS.etsy;
  // Workspace bật "Khách đang bực": ghi thêm tên + link hồ sơ công khai của người comment (để sales tự liên hệ tay).
  const withAuthors = ['daily_scan', 'backfill'].includes(t.type)
    && !!get<{ n: number }>('SELECT pain_enabled n FROM workspaces WHERE id = @id', { id: t.workspace_id })?.n;
  let steps = STEPS[t.type] ?? STEPS.custom;
  if (withAuthors) steps = steps.replace('(chỉ chữ và số like, không ghi tên người comment)', '(chữ, số like, tên hiển thị và link hồ sơ của người comment)') + `\n${AUTHOR_STEP}`;
  // Kênh là group Facebook (nguồn tìm seller đang bực): đọc như trang, kèm quy tắc riêng của group.
  const hasGroup = ((payload.channels as Array<{ url?: string }> | undefined) ?? []).some((c) => isFbGroup(c.url));
  if (hasGroup) steps += `\n${GROUP_STEP}`;
  return {
    task_id: t.id,
    type: t.type,
    label: t.type === 'custom' ? 'Việc theo yêu cầu' : WORKFLOWS[t.type as WorkflowKey]?.label,
    competitor: comp?.name ?? null,
    steps,
    access,
    ...(['daily_scan', 'backfill', 'refresh_metrics'].includes(t.type) ? { post_format: withAuthors ? POST_FORMAT_AUTHORS : POST_FORMAT } : {}),
    ...(t.type.startsWith('shopee_') ? { shopee_format: SHOPEE_FORMAT } : {}),
    ...(t.type === 'shop_reviews' ? { etsy_format: ETSY_FORMAT } : {}),
    ...payload,
    ...(withContext ? { context: museContext(t.workspace_id) } : {}),
  };
}

/** Ngữ cảnh "Nhiệm vụ Agent" của một workspace. */
function museContext(wsId: number): string | null {
  return runInWorkspace(wsId, () => {
    const c = defaultContext('muse_task');
    return c ? renderContext(c.prompt) : null;
  });
}

const ORDER = `CASE type WHEN 'custom' THEN ${CUSTOM_PRIORITY} ${Object.entries(WORKFLOWS).map(([k, w]) => `WHEN '${k}' THEN ${w.priority}`).join(' ')} ELSE 9 END`;

// ---------- giảm tải: chia việc theo lượt, tạm dừng nền tảng bị chặn ----------

/** Giới hạn trong một việc quét lùi. */
export const BACKFILL_LIMITS = { max_posts_per_channel: 20, comment_top_posts: 10, max_comments_per_post: 10 };

/** "Điểm nặng" của từng loại việc. Mỗi lượt Agent chạy chỉ nhận tối đa RUN_BUDGET điểm và tối đa 1 việc quét lùi. */
const TASK_WEIGHT: Record<string, number> = { backfill: 3, daily_scan: 2, shopee_shop: 1, shopee_keywords: 2, shop_reviews: 2, story_capture: 1, ad_library: 1, refresh_metrics: 1, custom: 1 };
/** Quét thường ngày chỉ lấy bài mới nên nhẹ: để rộng, khi bị chặn (429) thì cơ chế tạm dừng nền tảng lo phần còn lại. */
export const RUN_BUDGET = 12;
/** Số việc tối đa Agent nhận mỗi lần gọi get_tasks. */
export const TASKS_PER_RUN = 10;

/** Số quét lùi mỗi lượt (1–3) và tổng điểm tương ứng: mỗi quét lùi thêm 3 điểm, vẫn chừa 3 điểm cho việc nhẹ. */
export function runLimits(acc: MuseAccount | undefined = accountOfWs()): { backfills: number; budget: number } {
  const backfills = Math.min(3, Math.max(1, Number(acc?.backfills_per_run) || 1));
  return { backfills, budget: Math.max(RUN_BUDGET, backfills * TASK_WEIGHT.backfill + 3) };
}
const PAUSE_HOURS = 6;

/** Một lượt chạy = khoảng nửa chu kỳ hỏi việc (mặc định 3 giờ → 90 phút). Việc nhận trong khoảng này tính chung một lượt. */
function runWindowMinutes(acc: MuseAccount): number {
  return Math.max(30, (Number(acc.poll_hours) || 3) * 30);
}

/** Nền tảng mà một việc sẽ đụng tới. Ad Library nằm trên facebook.com nên tính là Facebook. */
function taskPlatforms(t: TaskRow): string[] {
  const p = parseJson<{ channels?: Array<{ platform: string }>; urls?: string[] }>(t.payload, {});
  const out = new Set<string>();
  for (const c of p.channels ?? []) out.add(c.platform === 'ad_library' ? 'facebook' : c.platform);
  if (Array.isArray((p as { keywords?: unknown }).keywords)) out.add('shopee');
  if (Array.isArray((p as { shops?: unknown }).shops)) out.add('etsy');
  for (const u of p.urls ?? []) {
    const host = u.match(/^https?:\/\/(?:www\.|m\.)?([^/]+)/)?.[1] ?? '';
    if (host.includes('instagram')) out.add('instagram');
    else if (host.includes('threads')) out.add('threads');
    else if (host.includes('tiktok')) out.add('tiktok');
    else if (host.includes('shopee')) out.add('shopee');
    else if (host.includes('facebook') || host.includes('fb.')) out.add('facebook');
  }
  return [...out];
}

/** Nền tảng đang tạm dừng → thời điểm hết dừng. Tự bỏ các mục đã hết hạn. */
export function activePauses(acc: MuseAccount | undefined = accountOfWs()): Record<string, string> {
  const all = json<Record<string, string>>(acc?.pauses, {});
  const now = Date.now();
  return Object.fromEntries(Object.entries(all).filter(([, until]) => Date.parse(until) > now));
}

function pausePlatform(acc: MuseAccount, platform: string): string {
  acc = accountById(acc.id) ?? acc;
  const pauses = activePauses(acc);
  // Bị chặn lại khi vừa hết dừng → dừng lâu gấp đôi (tối đa 24 giờ).
  const prev = json<Record<string, number>>(acc.pause_streak, {});
  const streak = Math.min((prev[platform] ?? 0) + 1, 3);
  const until = new Date(Date.now() + Math.min(PAUSE_HOURS * 2 ** (streak - 1), 24) * 3_600_000).toISOString();
  pauses[platform] = until;
  updateAccount(acc.id, { pauses, pause_streak: { ...prev, [platform]: streak } });
  return until;
}

/** Việc của nền tảng nộp thành công thì xoá chuỗi bị chặn liên tiếp của nền tảng đó. */
function clearStreak(acc: MuseAccount, t: TaskRow): void {
  const prev = json<Record<string, number>>(accountById(acc.id)?.pause_streak, {});
  const plats = taskPlatforms(t).filter((p) => prev[p]);
  if (!plats.length) return;
  for (const p of plats) delete prev[p];
  updateAccount(acc.id, { pause_streak: prev });
}

/** Agent nhận việc: chia theo "điểm nặng" để mỗi lượt vừa sức, bỏ qua nền tảng đang tạm dừng. */
export function claimTasks(account: MuseAccount, limit: number): { tasks: ReturnType<typeof taskForMuse>[]; context: string | null; remaining: number; budget_used: boolean; paused: Record<string, string> } {
  planTasks();
  const acc = accountById(account.id) ?? account;
  const ids = accountWsIds(acc.id);
  const inIds = ids.length ? ids.join(',') : '0';
  const { picked, paused } = pickTasks(acc, limit);
  for (const r of picked) run("UPDATE muse_tasks SET status = 'claimed', claimed_at = @at, attempts = attempts + 1, claimed_by = @a WHERE id = @id", { id: r.id, at: nowDb(), a: acc.id });
  // Tài khoản phục vụ một workspace: ngữ cảnh chung cho cả lượt. Nhiều workspace: mỗi việc mang ngữ cảnh của khách đó.
  const multi = ids.length > 1;
  const remaining = get<{ n: number }>(`SELECT COUNT(*) n FROM muse_tasks WHERE status = 'pending' AND workspace_id IN (${inIds})`)!.n;
  return { tasks: picked.map((r) => taskForMuse(r, multi)), context: !multi && ids.length ? museContext(ids[0]) : null, remaining, budget_used: !picked.length && remaining > 0, paused };
}

/**
 * Những việc tài khoản sẽ nhận nếu gọi get_tasks lúc này: bỏ nền tảng đang tạm dừng, giữ trong ngân sách của lượt.
 * Lượt tính từ nửa chu kỳ trước, hoặc từ lúc bấm "Gọi Agent làm ngay" nếu muộn hơn (lần Radar tự gọi không mở lượt mới).
 */
export function pickTasks(acc: MuseAccount, limit = TASKS_PER_RUN): { picked: TaskRow[]; paused: Record<string, string> } {
  const ids = accountWsIds(acc.id);
  const inIds = ids.length ? ids.join(',') : '0';
  const windowStart = Date.now() - runWindowMinutes(acc) * 60_000;
  const kickAt = Date.parse(acc.kick_at || '') || 0;
  const since = new Date(Math.max(windowStart, kickAt)).toISOString().replace('T', ' ').slice(0, 19);
  const recent = all<{ type: string }>("SELECT type FROM muse_tasks WHERE claimed_at >= @since AND status <> 'cancelled' AND (claimed_by = @a OR (claimed_by IS NULL AND @a = 1))", { since, a: acc.id });
  let used = recent.reduce((s, r) => s + (TASK_WEIGHT[r.type] ?? 1), 0);
  let backfills = recent.filter((r) => r.type === 'backfill').length;
  const paused = activePauses(acc);
  const lim = runLimits(acc);
  const max = Math.max(1, Math.min(limit, 10));

  const picked: TaskRow[] = [];
  for (const r of all<TaskRow>(`SELECT * FROM muse_tasks WHERE status = 'pending' AND workspace_id IN (${inIds}) ORDER BY ${ORDER}, id`)) {
    if (picked.length >= max) break;
    if (taskPlatforms(r).some((p) => paused[p])) continue;
    const w = TASK_WEIGHT[r.type] ?? 1;
    if (r.type === 'backfill' && backfills >= lim.backfills) continue;
    if (used + w > lim.budget) continue;
    picked.push(r);
    used += w;
    if (r.type === 'backfill') backfills++;
  }
  return { picked, paused };
}

/** Việc của tài khoản: phải thuộc một workspace gán cho tài khoản đó. */
function ownTask(acc: MuseAccount, taskId: number): TaskRow {
  const t = get<TaskRow>('SELECT * FROM muse_tasks WHERE id = @id', { id: taskId });
  if (!t || !accountWsIds(acc.id).includes(t.workspace_id)) throw new Error(`Không có việc #${taskId}`);
  return t;
}

export function submitResults(acc: MuseAccount, taskId: number, data: Partial<Bundle> & { summary?: string; failed_channels?: Array<{ platform: string; reason?: string }> }): string {
  const t = ownTask(acc, taskId);
  if (t.status === 'done') return `Việc #${taskId} đã nộp trước đó, bỏ qua.`;
  if (t.status === 'cancelled') return `Việc #${taskId} đã bị huỷ, bỏ qua.`;
  const comp = t.competitor_id ? get<{ name: string }>('SELECT name FROM competitors WHERE id = @id', { id: t.competitor_id }) : undefined;
  // Lưu nguyên bản Agent nộp để soi lỗi định dạng (giữ 14 ngày).
  try {
    const dir = path.join(DATA_DIR, 'logs', 'muse-submissions');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, `task-${taskId}_${Date.now()}.json`), JSON.stringify(data, null, 1));
    for (const f of readdirSync(dir)) if (Date.now() - statSync(path.join(dir, f)).mtimeMs > 14 * 86_400_000) unlinkSync(path.join(dir, f));
  } catch { /* không chặn việc nộp nếu ghi log lỗi */ }
  let stats: Record<string, unknown> = {};
  const hasData = ['posts', 'ads', 'stories', 'livestreams'].some((k) => Array.isArray((data as Record<string, unknown>)[k]) && ((data as Record<string, unknown[]>)[k]).length);
  if (hasData) {
    const name = comp?.name ?? (typeof data.competitor === 'string' ? data.competitor : '');
    if (!name) throw new Error('Việc này không gắn đối thủ. Ghi tên đối thủ vào trường "competitor".');
    // Nhập quảng cáo sẽ đánh dấu quảng cáo không còn thấy là đã dừng, nên chỉ nhận ads từ lượt quét Ad Library đầy đủ.
    const bundle: Bundle = { ...data, competitor: name, run_started_at: data.run_started_at ?? new Date().toISOString() };
    if (!['ad_library', 'backfill'].includes(t.type)) delete bundle.ads;
    // Chỉ lấy AD_LIMIT quảng cáo đầu: đủ số thì danh sách chưa hết, đừng coi các quảng cáo ngoài top là đã dừng.
    if ((bundle.ads?.length ?? 0) >= AD_LIMIT) bundle.ads_partial = true;
    stats = runInWorkspace(t.workspace_id, () => importBundle(bundle, 'muse', undefined, t.competitor_id ?? undefined));
    void cacheRemoteMedia().catch(() => {}); // tải ảnh về máy trước khi link CDN hết hạn
  }
  // Shopee: sản phẩm, kết quả tìm từ khoá, voucher. Việc tìm từ khoá không gắn đối thủ.
  const sb = data as ShopeeBundle;
  const hasShopee = !!(sb.shopee_shop || sb.shopee_products?.length || sb.shopee_search?.length || sb.shopee_promos?.length);
  if (hasShopee) {
    const st = runInWorkspace(t.workspace_id, () => importShopee(sb, 'muse', t.competitor_id));
    stats = { ...stats, shopee: st };
  }
  // Tìm khách FFM: trang shop Etsy (chủ shop, link ngoài, review mới nhất).
  const etsy = (data as { etsy_shops?: EtsyShopSubmission[] }).etsy_shops;
  const hasEtsy = Array.isArray(etsy) && etsy.length > 0;
  if (hasEtsy) stats = { ...stats, etsy: runInWorkspace(t.workspace_id, () => importEtsyShops(etsy, t.id)) };
  const result = { ...stats, summary: data.summary ?? null, notes: data.notes ?? null };
  run("UPDATE muse_tasks SET status = 'done', finished_at = @at, result = @r, error = NULL WHERE id = @id", { id: taskId, at: nowDb(), r: result });
  clearStreak(acc, t);
  const failed = Array.isArray(data.failed_channels) ? data.failed_channels.filter((f) => f && typeof f.platform === 'string') : [];
  if (failed.length) run('UPDATE muse_tasks SET error = @e WHERE id = @id', { id: taskId, e: failed.map((f) => `${f.platform}: ${f.reason ?? ''}`).join(' · ') });
  noteLogin(acc, failed);
  if (t.type === 'backfill') markBackfilled(t, failed.map((f) => f.platform.toLowerCase()));
  computeAlerts();
  const s = stats as { new_posts?: number; posts?: number; new_ads?: number; stories?: number };
  const warn = hasData && lostDiacritics(data)
    ? ' LƯU Ý: caption/comment trong lần nộp này bị mất dấu tiếng Việt. Từ việc sau, chép nguyên văn có đủ dấu như trên trang, không chuyển sang chữ không dấu.'
    : '';
  if (warn) run("UPDATE muse_tasks SET error = COALESCE(error || ' · ', '') || 'chữ bị mất dấu' WHERE id = @id", { id: taskId });
  if (hasEtsy && !hasData && !hasShopee) {
    const st = (stats as { etsy: { shops: number; reviews: number; pain_reviews: number; suspect: string[] } }).etsy;
    const sw = st.suspect.length
      ? ` LƯU Ý: mô tả sản phẩm của ${st.suspect.slice(0, 5).join(', ')} có vẻ bị tóm tắt (một đoạn ngắn, không có các dòng thông số). Từ việc sau, chép NGUYÊN VĂN toàn bộ mô tả bằng công cụ đọc trang, giữ từng dòng; Radar sẽ giao đọc lại các shop này.`
      : '';
    if (sw) run("UPDATE muse_tasks SET error = COALESCE(error || ' · ', '') || 'mô tả bị tóm tắt' WHERE id = @id", { id: taskId });
    return `Đã nhận việc #${taskId}: ${st.shops} shop, ${st.reviews} review mới (${st.pain_reviews} review chê khâu xưởng).${sw}`;
  }
  if (hasShopee && !hasData) {
    const st = (stats as { shopee: { products: number; new_products: number; search_items: number; sponsored: number; promos: number } }).shopee;
    return `Đã nhận việc #${taskId}: ${st.products} sản phẩm Shopee (${st.new_products} mới), ${st.search_items} kết quả tìm kiếm (${st.sponsored} "Tài trợ"), ${st.promos} khuyến mãi.`;
  }
  return hasData
    ? `Đã nhận việc #${taskId}:${s.posts ?? 0} bài (${s.new_posts ?? 0} mới), ${s.new_ads ?? 0} quảng cáo mới, ${s.stories ?? 0} story.${warn}`
    : `Đã nhận việc #${taskId}${data.summary ? ' kèm nhận định' : ''}.`;
}

export function reportProblem(acc: MuseAccount, taskId: number, reason: string, retry: boolean, rateLimited = false, platform?: string): string {
  const t = ownTask(acc, taskId);
  // Nền móng: Agent không đọc được trang shop → ghi lần đọc lỗi cho từng shop trong việc (không tạo quan sát nào).
  // Bị chặn tạm thời / cần đăng nhập / lỗi Agent đều là lỗi tạm thời: không được hiểu thành "không có dữ liệu".
  if (t.type === 'shop_reviews') {
    const shops = parseJson<{ shops?: Array<{ lead_id?: number; url?: string }> }>(t.payload, {}).shops ?? [];
    const status: ReadStatus = /\b(?:403|forbidden|blocked|chặn vĩnh viễn)\b/i.test(reason) && !rateLimited ? 'blocked' : /\b(?:404|not found|không tồn tại|đã đóng)\b/i.test(reason) ? 'gone' : 'failed_transient';
    for (const sh of shops) if (sh.lead_id && wsOfEntity('shop', Number(sh.lead_id)) === t.workspace_id) dual('report read', () => recordRead({ workspace_id: t.workspace_id, entity_type: 'shop', entity_id: Number(sh.lead_id), source_type: 'etsy_shop_page', url: sh.url ?? null, status, error: reason, task_id: t.id }));
  }
  if (rateLimited) {
    // Bị chặn tạm thời: không phải lỗi của việc. Trả việc về hàng chờ (không tính lượt thử), tạm dừng nền tảng.
    const plats = platform ? [platform === 'ad_library' ? 'facebook' : platform.toLowerCase()] : taskPlatforms(t);
    const untils = plats.map((p) => `${p} tới ${new Date(pausePlatform(acc, p)).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' })}`);
    run("UPDATE muse_tasks SET status = 'pending', claimed_at = NULL, attempts = MAX(0, attempts - 1), error = @e WHERE id = @id", { id: taskId, e: `Bị chặn tạm thời: ${reason}` });
    // Các việc khác cùng nền tảng mà Agent đã nhận trong lượt này cũng trả về hàng chờ.
    for (const o of all<TaskRow>("SELECT * FROM muse_tasks WHERE status = 'claimed' AND id <> @id AND claimed_by = @a", { id: taskId, a: acc.id })) {
      if (taskPlatforms(o).some((p) => plats.includes(p))) run("UPDATE muse_tasks SET status = 'pending', claimed_at = NULL, attempts = MAX(0, attempts - 1) WHERE id = @id", { id: o.id });
    }
    return `Đã ghi nhận. Tạm dừng ${untils.join(', ')}. Bỏ qua mọi việc khác của ${plats.join(', ')} trong lượt này, làm tiếp việc của nền tảng khác nếu có, chưa xong thì không cần nộp.`;
  }
  if (/đăng nhập|log ?in/i.test(reason)) noteLogin(acc, taskPlatforms(t).map((p) => ({ platform: p, reason: `cần đăng nhập: ${reason}` })));
  const again = retry && t.attempts < 3;
  run('UPDATE muse_tasks SET status = @st, error = @e, finished_at = @at WHERE id = @id', { id: taskId, st: again ? 'pending' : 'failed', e: reason, at: again ? null : nowDb() });
  return again ? `Đã ghi nhận. Việc #${taskId} sẽ được giao lại lần sau.` : `Đã ghi nhận lỗi ở việc #${taskId}.`;
}

/** Quét lùi xong: đánh dấu các kênh trong việc đó, trừ kênh Agent báo không đọc được. Việc cũ không có channel_ids thì khớp theo nền tảng. */
function markBackfilled(t: TaskRow, failedPlatforms: string[] = []): void {
  const p = parseJson<{ channel_ids?: number[]; channels?: Array<{ platform: string }> }>(t.payload, {});
  if (p.channel_ids?.length) {
    for (const id of p.channel_ids) {
      const ch = get<{ platform: string }>('SELECT platform FROM channels WHERE id = @id', { id });
      if (ch && !failedPlatforms.includes(ch.platform)) run('UPDATE channels SET backfilled_at = @at WHERE id = @id', { id, at: nowDb() });
    }
  } else {
    for (const c of p.channels ?? []) {
      if (failedPlatforms.includes(c.platform)) continue;
      run('UPDATE channels SET backfilled_at = @at WHERE competitor_id = @c AND platform = @p AND backfilled_at IS NULL', { c: t.competitor_id, p: c.platform, at: nowDb() });
    }
  }
}

/** Nền tảng Agent báo "cần đăng nhập" → nhắc người dùng đăng nhập lại tài khoản xem. Lưu {platform: thời điểm}. */
function noteLogin(acc: MuseAccount, failed: Array<{ platform: string; reason?: string }>): void {
  const need = failed.filter((f) => /^\s*cần đăng nhập/i.test(f.reason ?? '') || /đăng nhập|log ?in/i.test(f.reason ?? ''));
  if (!need.length) return;
  const cur = json<Record<string, string>>(accountById(acc.id)?.login_needed, {});
  for (const f of need) cur[f.platform.toLowerCase()] = new Date().toISOString();
  updateAccount(acc.id, { login_needed: cur });
}

export function loginNeeded(acc: MuseAccount | undefined = accountOfWs()): Record<string, string> {
  return json<Record<string, string>>(acc?.login_needed, {});
}
export function clearLoginNeeded(acc: MuseAccount | undefined = accountOfWs()): void {
  if (acc) updateAccount(acc.id, { login_needed: {} });
}

/**
 * Sau khi sửa kênh của một đối thủ: huỷ các việc tự động đang chờ (còn mang danh sách kênh cũ) rồi xếp lại ngay.
 * Việc Agent đang làm thì để nguyên. Trả về câu báo cho người dùng.
 */
export function replanCompetitor(competitorId: number): string {
  run("UPDATE muse_tasks SET status = 'cancelled', error = 'Xếp lại sau khi sửa kênh' WHERE competitor_id = @c AND status = 'pending' AND source <> 'user'", { c: competitorId });
  planTasks();
  const chs = museChannels(competitorId);
  if (!chs.length) {
    const any = get<{ n: number }>('SELECT COUNT(*) n FROM channels WHERE competitor_id = @c', { c: competitorId })!.n;
    return any ? 'Đã lưu. Chưa có kênh nào để Agent quét (kênh đang tắt, để trống, hoặc không chọn cách thu thập "Agent").' : 'Đã lưu.';
  }
  const fresh = chs.filter(needsBackfill);
  const days = Number(parseJson<{ days?: number }>(get<{ params: string }>("SELECT params FROM ws_workflows WHERE key = 'backfill' AND workspace_id = @w", { w: ws() })?.params, {}).days ?? 14);
  const poll = Number(accountOfWs()?.poll_hours) || 3;
  const label = (p: string) => PLATFORMS[p as keyof typeof PLATFORMS]?.label ?? p;
  return fresh.length
    ? `Đã lưu. ${fresh.map((c) => label(c.platform)).join(', ')} sẽ được quét lùi ${days} ngày. Agent nhận việc ở lượt ghé tới (tối đa ${poll} giờ nữa, hoặc bấm "Gọi Agent làm ngay" ở trang Agent); mỗi lượt chỉ quét lùi ${runLimits().backfills} đối thủ nên có thể phải chờ vài lượt.`
    : `Đã lưu. Các việc đang chờ của đối thủ này đã được xếp lại theo kênh mới.`;
}

export type ScanStatus = { state: string; label: string; detail: string | null; tone: 'good' | 'info' | 'warn' | 'bad' | 'muted'; pending_backfill: number[] };

/** Trạng thái quét của từng đối thủ, để hiện ở trang Đối thủ. */
export function scanStatuses(): Map<number, ScanStatus> {
  const out = new Map<number, ScanStatus>();
  const comps = all<{ id: number; archived: number; is_demo: number }>('SELECT id, archived, is_demo FROM competitors WHERE workspace_id = @w', { w: ws() });
  const chans = museChannels();
  const tasks = all<TaskRow>("SELECT * FROM muse_tasks WHERE workspace_id = @w AND competitor_id IS NOT NULL AND (status IN ('pending', 'claimed') OR finished_at >= datetime('now', '-3 days')) ORDER BY id DESC", { w: ws() });
  const lastDone = new Map(all<{ c: number; at: string }>("SELECT competitor_id c, MAX(finished_at) at FROM muse_tasks WHERE status = 'done' AND workspace_id = @w GROUP BY competitor_id", { w: ws() }).map((r) => [r.c, r.at]));
  const paused = activePauses();
  const bfw = get<{ enabled: number; params: string }>("SELECT enabled, params FROM ws_workflows WHERE key = 'backfill' AND workspace_id = @w", { w: ws() });
  const backfillOn = !!bfw?.enabled;
  const days = Number(parseJson<{ days?: number }>(bfw?.params, {}).days ?? 14);
  const label = (p: string) => PLATFORMS[p as keyof typeof PLATFORMS]?.label ?? p;
  const fmt = (iso: string) => new Date(iso).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' });

  for (const c of comps) {
    if (c.is_demo) continue;
    const mine = tasks.filter((t) => t.competitor_id === c.id);
    const chs = chans.filter((x) => x.competitor_id === c.id);
    const fresh = backfillOn ? chs.filter(needsBackfill) : [];
    const pendingBackfill = fresh.map((x) => x.id);
    const set = (state: string, lbl: string, detail: string | null, tone: ScanStatus['tone']) => out.set(c.id, { state, label: lbl, detail, tone, pending_backfill: pendingBackfill });
    if (c.archived) { set('archived', 'Tạm dừng theo dõi', null, 'muted'); continue; }
    if (!chs.length) { set('no_channels', 'Chưa có kênh để quét', 'Bật ít nhất một kênh, có link, cách thu thập "Agent".', 'warn'); continue; }

    const bf = mine.find((t) => t.type === 'backfill' && (t.status === 'claimed' || t.status === 'pending'));
    const bfChannels = bf ? parseJson<{ channels?: Array<{ platform: string }> }>(bf.payload, {}).channels?.map((x) => label(x.platform)).join(', ') ?? '' : '';
    const blocked = mine.filter((t) => t.status === 'pending' && taskPlatforms(t).some((p) => paused[p]));
    const failed = mine.find((t) => t.status === 'failed' && t.finished_at && Date.now() - Date.parse(t.finished_at.replace(' ', 'T') + 'Z') < 86_400_000);
    const working = mine.filter((t) => t.status === 'claimed');
    const waiting = mine.filter((t) => t.status === 'pending');
    const typeLabel = (t: TaskRow) => WORKFLOWS[t.type as WorkflowKey]?.label ?? 'Việc theo yêu cầu';

    if (bf?.status === 'claimed') set('backfill_running', `Đang quét lùi ${days} ngày`, `Agent đang quét ${bfChannels}. Xong sẽ chuyển sang theo dõi hằng ngày.`, 'info');
    else if (bf) set('backfill_waiting', `Chờ quét lùi ${days} ngày`, `${bfChannels} · Agent nhận ở lượt ghé tới. Mỗi lượt quét lùi tối đa ${runLimits().backfills} đối thủ.`, 'info');
    else if (fresh.length) set('backfill_waiting', `Chờ quét lùi ${days} ngày`, `${fresh.map((x) => label(x.platform)).join(', ')} · tool đang xếp việc.`, 'info');
    else if (blocked.length) {
      const plats = [...new Set(blocked.flatMap(taskPlatforms).filter((p) => paused[p]))];
      set('blocked', 'Tạm dừng vì bị chặn', plats.map((p) => `${label(p)} tới ${fmt(paused[p])}`).join(' · '), 'warn');
    } else if (failed) set('error', 'Có việc lỗi', `${typeLabel(failed)}: ${failed.error ?? 'không rõ lý do'}`, 'bad');
    else if (working.length) set('working', 'Agent đang quét', working.map(typeLabel).join(', '), 'info');
    else if (lastDone.get(c.id)) set('ok', 'Đang theo dõi', `Quét lần cuối ${fmt(lastDone.get(c.id)!.replace(' ', 'T') + 'Z')}${waiting.length ? ` · ${waiting.length} việc chờ` : ''}`, 'good');
    else set('waiting', 'Chờ lượt quét đầu', waiting.length ? `${waiting.length} việc chờ Agent nhận` : 'Tool sẽ xếp việc trong vài phút.', 'muted');
  }
  return out;
}

export function createCustomTask(competitorId: number | null, request: string): number {
  if (competitorId && !competitorInWs(competitorId)) throw Object.assign(new Error('Không tìm thấy đối thủ.'), { status: 404 });
  const chs = competitorId
    ? all<{ platform: string; url: string | null; handle: string | null }>('SELECT platform, url, handle FROM channels WHERE competitor_id = @c AND enabled = 1', { c: competitorId })
    : [];
  return Number(run("INSERT INTO muse_tasks(type, competitor_id, payload, source, workspace_id) VALUES ('custom', @c, @p, 'user', @w)", { c: competitorId, p: { request, channels: chs }, w: ws() }).lastInsertRowid);
}

export function logMuseCall(method: string, tool: string | null, ok: boolean, note?: string, accountId?: number): void {
  run('INSERT INTO muse_calls(method, tool, ok, note, account_id) VALUES (@m, @t, @ok, @n, @a)', { m: method, t: tool, ok, n: note ?? null, a: accountId ?? null });
  run("DELETE FROM muse_calls WHERE at < datetime('now', '-30 days')");
}
