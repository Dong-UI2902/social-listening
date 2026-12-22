import { Router, type Request } from 'express';
import { all, get, run, tx } from '../db.ts';
import { COLLECTORS, PALETTE, PLATFORMS } from '../registry.ts';
import { idList, num, parseJson, sqlList, strList } from '../util.ts';
import { h } from './h.ts';
import { inWs, ws } from '../services/workspace.ts';
import { replanCompetitor, scanStatuses } from '../services/museTasks.ts';

export const content = Router();

export const ENG = 'COALESCE(p.likes,0)+COALESCE(p.comments_count,0)+COALESCE(p.shares,0)';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Khoảng thời gian của bộ lọc: from=YYYY-MM-DD & to=YYYY-MM-DD (ngày giờ Việt Nam, tính cả hai đầu), hoặc days=N (N ngày gần nhất).
 * start/end là biểu thức SQL theo giờ UTC như dữ liệu lưu; end = null nghĩa là tới hiện tại.
 */
export function timeWindow(q: Record<string, unknown>, fallbackDays = 0): { start: string | null; end: string | null; days: number; from: string | null; to: string | null } {
  let from = typeof q.from === 'string' && DAY.test(q.from) ? q.from : null;
  let to = typeof q.to === 'string' && DAY.test(q.to) ? q.to : null;
  if (from && to) {
    if (from > to) [from, to] = [to, from];
    const days = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
    return { start: `datetime('${from} 00:00:00', '-7 hours')`, end: `datetime('${to} 00:00:00', '+1 day', '-7 hours')`, days, from, to };
  }
  const days = Math.floor(num(q.days, fallbackDays));
  return { start: days > 0 ? `datetime('now', '-${days} days')` : null, end: null, days, from: null, to: null };
}

/** Bỏ điều kiện thời gian khỏi bộ lọc (cho truy vấn tự tính kỳ hiện tại / kỳ trước). */
export const noDate = (q: Record<string, unknown>) => ({ ...q, days: undefined, from: undefined, to: undefined });

/** Bộ lọc chung: competitor=1,2 & platform=facebook,instagram & days=30 (hoặc from/to) */
export function filters(q: Record<string, unknown>, t: string, dateCol: string, platformCol: string | null = `${t}.platform`): string[] {
  const w = [`${t}.competitor_id IN (SELECT id FROM competitors WHERE archived = 0 AND workspace_id = ${ws()})`];
  const comps = idList(q.competitor);
  if (comps.length) w.push(`${t}.competitor_id IN (${comps.join(',')})`);
  const plats = strList(q.platform);
  if (plats.length && platformCol) w.push(`${platformCol} IN (${sqlList(plats)})`);
  const win = timeWindow(q);
  if (win.start) w.push(`${dateCol} >= ${win.start}`);
  // Quảng cáo lọc theo "còn thấy" (last_seen_at): trong khoảng nghĩa là đã bắt đầu trước khi khoảng kết thúc.
  if (win.end) w.push(`${dateCol.endsWith('last_seen_at') ? `COALESCE(${t}.started_at, ${dateCol})` : dateCol} < ${win.end}`);
  return w;
}

const postOut = (r: Record<string, unknown>) => ({
  ...r,
  hashtags: parseJson(r.hashtags, []),
  mentions: parseJson(r.mentions, []),
  products: parseJson(r.products, []),
  promo: parseJson(r.promo, null),
});

// ---------- meta ----------
content.get('/meta', (_req, res) => res.json({ platforms: PLATFORMS, collectors: COLLECTORS, palette: PALETTE }));

// ---------- competitors ----------
function competitorsWithChannels() {
  const comps = all('SELECT * FROM competitors WHERE workspace_id = @w ORDER BY archived, is_self DESC, name', { w: ws() });
  const chans = all(`SELECT * FROM channels WHERE ${inWs('competitor_id')} ORDER BY id`);
  const counts = all<{ competitor_id: number; posts: number; last: string | null }>(`SELECT competitor_id, COUNT(*) posts, MAX(posted_at) last FROM posts WHERE ${inWs('competitor_id')} GROUP BY competitor_id`);
  const scan = scanStatuses();
  return comps.map((c) => ({
    ...c,
    profile: parseJson(c.profile, null),
    channels: chans.filter((ch) => ch.competitor_id === c.id),
    posts: counts.find((x) => x.competitor_id === c.id)?.posts ?? 0,
    last_post_at: counts.find((x) => x.competitor_id === c.id)?.last ?? null,
    scan: scan.get(c.id as number) ?? null,
  }));
}

type ChannelIn = { platform: string; handle?: string; url?: string; collector?: string; enabled?: boolean | number };
/** Hồ sơ thương hiệu của mình (chỉ dùng cho bản ghi is_self). */
export type BrandProfile = { industry?: string; products?: Array<{ name?: string; price?: string }>; audience?: string; sales_channels?: string; differentiators?: string; goals?: string };
type CompetitorIn = { name?: string; color?: string; notes?: string; is_self?: boolean; archived?: boolean; channels?: ChannelIn[]; profile?: BrandProfile | null };

/** Chỉ một thương hiệu được là "của tôi": bật cho bản ghi này thì tắt ở bản ghi khác. */
function keepSingleSelf(id: number, isSelf: boolean | undefined) {
  if (isSelf) run('UPDATE competitors SET is_self = 0 WHERE is_self = 1 AND id <> @id AND workspace_id = @w', { id, w: ws() });
}

/** Khoá so khớp kênh cũ/mới: cùng nền tảng và cùng địa chỉ (bỏ hoa thường, dấu / cuối, www). */
const chanKey = (platform: string, target: string | null | undefined) =>
  `${platform}|${(target ?? '').trim().toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/\/+$/, '')}`;

/** Lưu kênh theo kiểu cập nhật tại chỗ: kênh giữ nguyên địa chỉ thì giữ id (bài đã thu vẫn gắn kênh) và mốc quét lùi. */
function saveChannels(competitorId: number, channels: ChannelIn[] | undefined) {
  if (!channels) return;
  const old = all<{ id: number; platform: string; url: string | null; handle: string | null }>('SELECT id, platform, url, handle FROM channels WHERE competitor_id = @id', { id: competitorId });
  const byKey = new Map(old.map((o) => [chanKey(o.platform, o.url || o.handle), o.id]));
  const kept = new Set<number>();
  for (const ch of channels) {
    if (!ch.platform) continue;
    const p = { c: competitorId, p: ch.platform, h: ch.handle || null, u: ch.url || null, col: ch.collector || 'muse', en: ch.enabled === undefined ? true : !!Number(ch.enabled) };
    const oldId = byKey.get(chanKey(ch.platform, ch.url || ch.handle));
    if (oldId && !kept.has(oldId)) {
      run('UPDATE channels SET handle = @h, url = @u, collector = @col, enabled = @en WHERE id = @id', { h: p.h, u: p.u, col: p.col, en: p.en, id: oldId });
      kept.add(oldId);
    } else {
      run('INSERT INTO channels(competitor_id, platform, handle, url, collector, enabled) VALUES (@c, @p, @h, @u, @col, @en)', p);
    }
  }
  for (const o of old) if (!kept.has(o.id)) run('DELETE FROM channels WHERE id = @id', { id: o.id });
}

content.get('/competitors', (_req, res) => res.json(competitorsWithChannels()));

content.post('/competitors', h((req, res) => {
  const b = req.body as CompetitorIn;
  if (!b.name?.trim()) throw Object.assign(new Error('Cần tên đối thủ'), { status: 400 });
  const id = tx(() => {
    const n = get<{ n: number }>('SELECT COUNT(*) n FROM competitors WHERE workspace_id = @w', { w: ws() })!.n;
    const id = Number(run('INSERT INTO competitors(name, color, notes, is_self, profile, workspace_id) VALUES (@n, @c, @notes, @self, @profile, @ws)', {
      ws: ws(),
      n: b.name!.trim(), c: b.color || PALETTE[n % PALETTE.length], notes: b.notes || null, self: !!b.is_self, profile: b.profile ?? null,
    }).lastInsertRowid);
    keepSingleSelf(id, b.is_self);
    saveChannels(id, b.channels);
    return id;
  });
  const notice = replanCompetitor(id);
  res.json({ ...competitorsWithChannels().find((c) => c.id === id), notice });
}));

content.patch('/competitors/:id', h((req, res) => {
  const id = Number(req.params.id);
  const b = req.body as CompetitorIn;
  tx(() => {
    const cur = get('SELECT * FROM competitors WHERE id = @id AND workspace_id = @w', { id, w: ws() });
    if (!cur) throw Object.assign(new Error('Không tìm thấy đối thủ'), { status: 404 });
    run('UPDATE competitors SET name = @n, color = @c, notes = @notes, is_self = @self, archived = @arch, profile = @profile WHERE id = @id', {
      id, n: b.name ?? cur.name, c: b.color ?? cur.color, notes: b.notes ?? cur.notes, self: b.is_self ?? !!cur.is_self, arch: b.archived ?? !!cur.archived,
      profile: b.profile === undefined ? cur.profile : b.profile,
    });
    keepSingleSelf(id, b.is_self);
    saveChannels(id, b.channels);
  });
  const notice = b.channels ? replanCompetitor(id) : null;
  res.json({ ...competitorsWithChannels().find((c) => c.id === id), notice });
}));

content.delete('/competitors/:id', h((req, res) => {
  run('DELETE FROM competitors WHERE id = @id AND workspace_id = @w', { id: Number(req.params.id), w: ws() });
  res.json({ ok: true });
}));

// ---------- posts ----------
content.get('/posts', h((req, res) => {
  const q = req.query;
  const w = filters(q, 'p', 'p.posted_at');
  const formats = strList(q.format);
  if (formats.length) w.push(`p.format IN (${sqlList(formats)})`);
  if (q.q) w.push('(p.caption LIKE @q OR p.hook LIKE @q OR p.topic LIKE @q)');
  const order = q.sort === 'views' ? 'p.views DESC' : q.sort === 'engagement' ? 'engagement DESC' : 'p.posted_at DESC';
  const params = { q: q.q ? `%${q.q}%` : undefined, limit: Math.min(num(q.limit, 60), 200), offset: num(q.offset, 0) };
  const where = w.join(' AND ');
  const rows = all(
    `SELECT p.*, c.name competitor_name, c.color competitor_color, ${ENG} engagement
     FROM posts p JOIN competitors c ON c.id = p.competitor_id WHERE ${where} ORDER BY ${order} LIMIT @limit OFFSET @offset`,
    q.q ? params : { limit: params.limit, offset: params.offset },
  );
  const total = get<{ n: number }>(`SELECT COUNT(*) n FROM posts p WHERE ${where}`, q.q ? { q: params.q } : undefined)!.n;
  res.json({ total, items: rows.map(postOut) });
}));

content.get('/posts/:id', h((req, res) => {
  const id = Number(req.params.id);
  const p = get(`SELECT p.*, c.name competitor_name, c.color competitor_color, ${ENG} engagement FROM posts p JOIN competitors c ON c.id = p.competitor_id WHERE p.id = @id AND c.workspace_id = @w`, { id, w: ws() });
  if (!p) throw Object.assign(new Error('Không tìm thấy bài'), { status: 404 });
  res.json({
    ...postOut(p),
    comments: all('SELECT * FROM comments WHERE post_id = @id ORDER BY likes DESC NULLS LAST, id', { id }),
    history: all('SELECT observed_at, likes, comments, shares, views FROM post_metrics WHERE post_id = @id ORDER BY observed_at', { id }),
  });
}));

// ---------- ads ----------
content.get('/ads', h((req, res) => {
  const q = req.query;
  const plats = strList(q.platform);
  const w = filters({ ...q, platform: undefined }, 'a', 'a.last_seen_at', null);
  if (plats.length) w.push(`EXISTS (SELECT 1 FROM json_each(a.platforms) WHERE value IN (${sqlList(plats)}))`);
  if (q.active === '1') w.push('a.active = 1');
  if (q.q) w.push('(a.body LIKE @q OR a.headline LIKE @q OR a.angle LIKE @q OR a.product LIKE @q)');
  const order = q.sort === 'recent' ? 'a.started_at DESC' : 'days_running DESC';
  const where = w.join(' AND ');
  const rows = all(
    `SELECT a.*, c.name competitor_name, c.color competitor_color,
       CAST(julianday(COALESCE(a.last_seen_at, datetime('now'))) - julianday(a.started_at) AS INTEGER) days_running
     FROM ads a JOIN competitors c ON c.id = a.competitor_id WHERE ${where} ORDER BY ${order} LIMIT @limit OFFSET @offset`,
    { ...(q.q ? { q: `%${q.q}%` } : {}), limit: Math.min(num(q.limit, 60), 200), offset: num(q.offset, 0) },
  );
  const total = get<{ n: number }>(`SELECT COUNT(*) n FROM ads a WHERE ${where}`, q.q ? { q: `%${q.q}%` } : undefined)!.n;
  res.json({ total, items: rows.map((r) => ({ ...r, platforms: parseJson(r.platforms, []), countries: parseJson(r.countries, []) })) });
}));

// ---------- stories ----------
content.get('/stories', h((req, res) => {
  const w = filters(req.query, 's', 's.observed_at');
  res.json(all(`SELECT s.*, c.name competitor_name, c.color competitor_color FROM stories s JOIN competitors c ON c.id = s.competitor_id WHERE ${w.join(' AND ')} ORDER BY s.observed_at DESC LIMIT 200`));
}));

// ---------- comments ----------
content.get('/comments', h((req, res) => {
  const q = req.query;
  const w = filters(q, 'p', 'p.posted_at');
  const kinds = strList(q.kind);
  const base = `FROM comments cm JOIN posts p ON p.id = cm.post_id JOIN competitors c ON c.id = p.competitor_id WHERE ${w.join(' AND ')}`;
  res.json({
    summary: all(`SELECT cm.kind, COUNT(*) n FROM comments cm JOIN posts p ON p.id = cm.post_id WHERE ${w.join(' AND ')} GROUP BY cm.kind ORDER BY n DESC`),
    groups: all(`SELECT cm.kind, cm.text, COUNT(*) n, c.name competitor_name, c.color competitor_color ${base} ${kinds.length ? `AND cm.kind IN (${sqlList(kinds)})` : ''}
      GROUP BY cm.kind, cm.text, c.id ORDER BY n DESC LIMIT 100`),
  });
}));

// ---------- overview ----------
type PromoItem = { competitor_id: number; kind: 'live' | 'post' | 'ad'; title: string; detail: string | null; at: string | null };

/** Khuyến mãi đáng chú ý: livestream sắp tới trước, rồi khuyến mãi mới nhất trong bài và quảng cáo. */
function promoSummary(W: string, aw: string, cur: string, adCur: string, q: Request['query']): PromoItem[] {
  const lw = filters({ ...noDate(q), platform: undefined }, 'l', 'l.at', null).join(' AND ');
  const live = all<PromoItem>(`SELECT l.competitor_id, 'live' kind, l.title, NULL detail, l.at FROM livestreams l
    WHERE ${lw} AND l.at >= datetime('now', '-1 day') ORDER BY l.at LIMIT 3`);
  const posts = all<{ competitor_id: number; promo: string; posted_at: string }>(`SELECT p.competitor_id, p.promo, p.posted_at FROM posts p
    WHERE ${W} AND ${cur} AND json_extract(p.promo, '$.has') = 1 ORDER BY p.posted_at DESC LIMIT 6`).map((r) => {
    const pr = parseJson<{ campaign?: string; discount?: string; code?: string; type?: string }>(r.promo, {});
    return { competitor_id: r.competitor_id, kind: 'post' as const, title: pr.campaign ?? pr.type ?? 'Khuyến mãi', detail: [pr.discount, pr.code && `mã ${pr.code}`].filter(Boolean).join(' · ') || null, at: r.posted_at };
  });
  const ads = all<PromoItem>(`SELECT a.competitor_id, 'ad' kind, a.offer title, a.headline detail, a.started_at at FROM ads a
    WHERE ${aw} AND a.active = 1 AND a.offer IS NOT NULL AND ${adCur} ORDER BY a.started_at DESC LIMIT 3`);
  // Mỗi đối thủ một dòng khuyến mãi gần nhất để thẻ không bị một đối thủ chiếm hết.
  const seen = new Set<string>();
  const rest = [...posts, ...ads]
    .sort((a, b) => String(b.at).localeCompare(String(a.at)))
    .filter((x) => {
      const k = `${x.competitor_id}:${x.kind}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  // Tối đa 1 livestream để thẻ còn chỗ cho giảm giá, voucher; thiếu khuyến mãi thì mới bù thêm livestream.
  const picked = [...live.slice(0, 1), ...rest].slice(0, 3);
  return picked.length < 3 ? [...picked, ...live.slice(1, 1 + 3 - picked.length)] : picked;
}

content.get('/overview', h((req, res) => {
  const q = req.query;
  // Kỳ hiện tại: N ngày gần nhất hoặc khoảng ngày tuỳ chỉnh; kỳ trước: cùng độ dài, ngay trước đó.
  const win = timeWindow(q, 30);
  const days = Math.max(1, win.days || 30);
  const S = win.start ?? `datetime('now', '-${days} days')`;
  const E = win.end ?? `datetime('now', '+1 day')`;
  const within = (col: string) => `${col} >= ${S} AND ${col} < ${E}`;
  const before = (col: string) => `${col} >= datetime(${S}, '-${days} days') AND ${col} < ${S}`;
  const w = filters(noDate(q), 'p', 'p.posted_at');
  const cur = within('p.posted_at');
  const prev = before('p.posted_at');
  const W = w.join(' AND ');
  const kpi = (cond: string) => get<{ posts: number; eng: number; views: number }>(`SELECT COUNT(*) posts, COALESCE(SUM(${ENG}),0) eng, COALESCE(SUM(p.views),0) views FROM posts p WHERE ${W} AND ${cond}`)!;
  const aw = filters({ ...noDate(q), platform: undefined }, 'a', 'a.last_seen_at', null).join(' AND ');
  const adsNow = get<{ n: number }>(`SELECT COUNT(*) n FROM ads a WHERE ${aw} AND ${within('a.started_at')}`)!.n;
  const adsPrev = get<{ n: number }>(`SELECT COUNT(*) n FROM ads a WHERE ${aw} AND ${before('a.started_at')}`)!.n;
  const adsActive = get<{ n: number }>(`SELECT COUNT(*) n FROM ads a WHERE ${aw} AND a.active = 1`)!.n;
  const creators = (cond: string) => get<{ n: number }>(`SELECT COUNT(DISTINCT j.value) n FROM posts p, json_each(p.mentions) j WHERE ${W} AND ${cond}`)!.n;

  res.json({
    days,
    from: win.from,
    to: win.to,
    kpis: {
      current: { ...kpi(cur), ads_new: adsNow, ads_active: adsActive, creators: creators(cur) },
      previous: { ...kpi(prev), ads_new: adsPrev, creators: creators(prev) },
    },
    series: all(`SELECT date(p.posted_at, '+7 hours') d, p.competitor_id, SUM(${ENG}) e, COUNT(*) n FROM posts p WHERE ${W} AND ${cur} GROUP BY d, p.competitor_id ORDER BY d`),
    sov: all(`SELECT p.competitor_id, p.platform, SUM(${ENG}) e FROM posts p WHERE ${W} AND ${cur} GROUP BY p.competitor_id, p.platform`),
    heatmap: all(`SELECT CAST(strftime('%w', p.posted_at, '+7 hours') AS INTEGER) dow, CAST(strftime('%H', p.posted_at, '+7 hours') AS INTEGER) hour, COUNT(*) n FROM posts p WHERE ${W} AND ${cur} GROUP BY dow, hour`),
    topics: all(`SELECT p.topic, COUNT(*) n FROM posts p WHERE ${W} AND ${cur} AND p.topic IS NOT NULL GROUP BY p.topic ORDER BY n DESC LIMIT 8`),
    formats: all(`SELECT p.format, COUNT(*) n, CAST(AVG(${ENG}) AS INTEGER) avg_eng FROM posts p WHERE ${W} AND ${cur} AND p.format IS NOT NULL GROUP BY p.format ORDER BY avg_eng DESC`),
    products: all(`
      WITH pp AS (SELECT p.competitor_id, j.value name, COUNT(*) posts, SUM(${ENG}) eng, MIN(p.posted_at) first_post
                  FROM posts p, json_each(p.products) j WHERE ${W} AND ${cur} GROUP BY p.competitor_id, j.value),
           aa AS (SELECT a.competitor_id, a.product name, COUNT(*) ads FROM ads a WHERE ${aw} AND a.last_seen_at >= ${S} AND COALESCE(a.started_at, a.last_seen_at) < ${E} AND a.product IS NOT NULL GROUP BY a.competitor_id, a.product),
           fs AS (SELECT p.competitor_id, j.value name, MIN(p.posted_at) first_seen FROM posts p, json_each(p.products) j GROUP BY p.competitor_id, j.value)
      SELECT pp.competitor_id, pp.name, pp.posts, pp.eng, COALESCE(aa.ads, 0) ads, fs.first_seen,
             fs.first_seen >= datetime('now', '-14 days') AS is_new
      FROM pp LEFT JOIN aa ON aa.competitor_id = pp.competitor_id AND aa.name = pp.name
              LEFT JOIN fs ON fs.competitor_id = pp.competitor_id AND fs.name = pp.name
      ORDER BY COALESCE(aa.ads, 0) * 3 + pp.posts DESC LIMIT 3`),
    creators: {
      new_count: get<{ n: number }>(`
        SELECT COUNT(*) n FROM (SELECT j.value, p.competitor_id, MIN(p.posted_at) first_at FROM posts p, json_each(p.mentions) j WHERE ${W}
        GROUP BY j.value, p.competitor_id HAVING first_at >= ${S} AND first_at < ${E})`)!.n,
      top: all(`SELECT j.value handle, p.competitor_id, COUNT(*) posts, SUM(${ENG}) eng, MAX(p.paid_partnership) paid
        FROM posts p, json_each(p.mentions) j WHERE ${W} AND ${cur} GROUP BY j.value, p.competitor_id ORDER BY eng DESC LIMIT 3`),
    },
    voice: {
      kinds: all(`SELECT cm.kind, COUNT(*) n FROM comments cm JOIN posts p ON p.id = cm.post_id WHERE ${W} AND ${cur} AND cm.kind IS NOT NULL GROUP BY cm.kind ORDER BY n DESC`),
      top: all(`SELECT cm.kind, cm.text, COUNT(*) n FROM comments cm JOIN posts p ON p.id = cm.post_id
        WHERE ${W} AND ${cur} AND cm.kind IN ('question', 'complaint', 'objection') GROUP BY cm.kind, cm.text ORDER BY n DESC LIMIT 3`),
    },
    promos: promoSummary(W, aw, cur, within('a.started_at'), q),
    top_posts: all(`SELECT p.*, c.name competitor_name, c.color competitor_color, ${ENG} engagement FROM posts p JOIN competitors c ON c.id = p.competitor_id WHERE ${W} AND ${cur} ORDER BY engagement DESC LIMIT 8`).map(postOut),
    alerts: all(`SELECT al.*, c.name competitor_name, c.color competitor_color FROM alerts al LEFT JOIN competitors c ON c.id = al.competitor_id WHERE al.workspace_id = ${ws()} ORDER BY al.read, al.id DESC LIMIT 6`),
  });
}));

// ---------- products / creators / promos ----------
content.get('/products', h((req, res) => {
  const pw = filters(req.query, 'p', 'p.posted_at').join(' AND ');
  const aw = filters({ ...req.query, platform: undefined }, 'a', 'a.last_seen_at', null).join(' AND ');
  res.json(all(`
    WITH pp AS (SELECT p.competitor_id, j.value name, COUNT(*) posts, MIN(p.posted_at) first_seen FROM posts p, json_each(p.products) j WHERE ${pw} GROUP BY p.competitor_id, j.value),
         aa AS (SELECT a.competitor_id, a.product name, COUNT(*) ads FROM ads a WHERE ${aw} AND a.product IS NOT NULL GROUP BY a.competitor_id, a.product),
         qq AS (SELECT p.competitor_id, j.value name, COUNT(cm.id) questions FROM posts p, json_each(p.products) j JOIN comments cm ON cm.post_id = p.id AND cm.kind = 'question' WHERE ${pw} GROUP BY p.competitor_id, j.value)
    SELECT pp.competitor_id, pp.name, pp.posts, COALESCE(aa.ads, 0) ads, COALESCE(qq.questions, 0) questions, pp.first_seen,
           c.name competitor_name, c.color competitor_color
    FROM pp LEFT JOIN aa ON aa.competitor_id = pp.competitor_id AND aa.name = pp.name
            LEFT JOIN qq ON qq.competitor_id = pp.competitor_id AND qq.name = pp.name
            JOIN competitors c ON c.id = pp.competitor_id
    ORDER BY pp.posts + COALESCE(aa.ads,0) * 2 DESC LIMIT 100`));
}));

content.get('/creators', h((req, res) => {
  const w = filters(req.query, 'p', 'p.posted_at').join(' AND ');
  res.json(all(`
    SELECT j.value handle, p.competitor_id, c.name competitor_name, c.color competitor_color, COUNT(*) posts, SUM(p.paid_partnership) paid,
           GROUP_CONCAT(DISTINCT p.format) formats, MAX(p.posted_at) last_at, SUM(${ENG}) engagement
    FROM posts p, json_each(p.mentions) j JOIN competitors c ON c.id = p.competitor_id
    WHERE ${w} GROUP BY j.value, p.competitor_id ORDER BY engagement DESC LIMIT 200`));
}));

content.get('/promos', h((req, res) => {
  const pw = filters(req.query, 'p', 'p.posted_at').join(' AND ');
  const aw = filters({ ...req.query, platform: undefined }, 'a', 'a.last_seen_at', null).join(' AND ');
  const lw = filters({ ...noDate(req.query), platform: undefined }, 'l', 'l.at', null).join(' AND ');
  res.json({
    posts: all(`SELECT p.id, p.platform, p.posted_at, p.caption, p.promo, p.url, c.name competitor_name, c.color competitor_color FROM posts p JOIN competitors c ON c.id = p.competitor_id
      WHERE ${pw} AND json_extract(p.promo, '$.has') = 1 ORDER BY p.posted_at DESC LIMIT 100`).map(postOut),
    ads: all(`SELECT a.id, a.offer, a.headline, a.started_at, a.active, c.name competitor_name, c.color competitor_color FROM ads a JOIN competitors c ON c.id = a.competitor_id
      WHERE ${aw} AND a.offer IS NOT NULL ORDER BY a.started_at DESC LIMIT 100`),
    livestreams: all(`SELECT l.*, c.name competitor_name, c.color competitor_color FROM livestreams l JOIN competitors c ON c.id = l.competitor_id WHERE ${lw} ORDER BY l.at DESC LIMIT 50`),
    stories: all(`SELECT s.*, c.name competitor_name, c.color competitor_color FROM stories s JOIN competitors c ON c.id = s.competitor_id
      WHERE ${filters(req.query, 's', 's.observed_at').join(' AND ')} AND s.promo_code IS NOT NULL ORDER BY s.observed_at DESC LIMIT 50`),
  });
}));
