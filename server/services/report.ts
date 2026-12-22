import ExcelJS from 'exceljs';
import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { all, get, DATA_DIR } from '../db.ts';
import { ENG, filters, noDate, timeWindow } from '../routes/content.ts';
import { idList, parseJson } from '../util.ts';
import { dataDigest, ownBrandBlock } from './chat.ts';
import { defaultContext, renderContext } from './contexts.ts';
import { llmChat, llmReady } from './llm.ts';
import { ws } from './workspace.ts';

export const REPORT_DIR = path.join(DATA_DIR, 'reports');
mkdirSync(REPORT_DIR, { recursive: true });
/** Thư mục báo cáo của workspace hiện tại. Workspace 1 giữ thư mục gốc để không phải dời file cũ. */
export function reportDir(): string {
  const d = ws() === 1 ? REPORT_DIR : path.join(REPORT_DIR, `ws-${ws()}`);
  mkdirSync(d, { recursive: true });
  return d;
}

type Q = Record<string, unknown>;
const daysOf = (q: Q) => Math.max(1, Math.min(366, timeWindow(q, 7).days || 7));
/** Khoảng của báo cáo: từ ngày – đến ngày (tuỳ chỉnh) hoặc N ngày gần nhất. S/E là biểu thức SQL, label để hiển thị. */
export function reportWindow(q: Q) {
  const w = timeWindow(q, 7);
  const days = Math.max(1, w.days || 7);
  const S = w.start ?? `datetime('now', '-${days} days')`;
  const E = w.end ?? `datetime('now', '+1 day')`;
  const vn = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
  return {
    days, S, E, from: w.from, to: w.to,
    label: w.from && w.to ? `${vn(w.from)} – ${vn(w.to)}` : `${days} ngày`,
    within: (col: string) => `${col} >= ${S} AND ${col} < ${E}`,
    before: (col: string) => `${col} >= datetime(${S}, '-${days} days') AND ${col} < ${S}`,
  };
}

// ---------- bảng so sánh đối thủ ----------
export type CompetitorRow = {
  competitor_id: number; name: string; color: string; is_self: number;
  posts: number; eng: number; views: number; avg_eng: number; prev_eng: number; change: number | null;
  top_format: string | null; ads_active: number; ads_new: number; creators: number; promos: number;
};

export function competitorSummary(q: Q): CompetitorRow[] {
  const win = reportWindow(q);
  const W = filters(noDate(q), 'p', 'p.posted_at').join(' AND ');
  const cur = win.within('p.posted_at');
  const prev = win.before('p.posted_at');
  // Thương hiệu của mình (nếu có) nằm đầu bảng để so với đối thủ.
  const comps = all<{ id: number; name: string; color: string; is_self: number }>(
    `SELECT id, name, color, is_self FROM competitors WHERE archived = 0 AND workspace_id = ${ws()} ${idList(q.competitor).length ? `AND id IN (${idList(q.competitor).join(',')})` : ''} ORDER BY is_self DESC, name`,
  );
  return comps.map((c) => {
    const p = { c: c.id };
    const k = get<{ posts: number; eng: number; views: number }>(`SELECT COUNT(*) posts, COALESCE(SUM(${ENG}),0) eng, COALESCE(SUM(p.views),0) views FROM posts p WHERE ${W} AND ${cur} AND p.competitor_id = @c`, p)!;
    const pe = get<{ eng: number }>(`SELECT COALESCE(SUM(${ENG}),0) eng FROM posts p WHERE ${W} AND ${prev} AND p.competitor_id = @c`, p)!.eng;
    const tf = get<{ format: string }>(`SELECT p.format FROM posts p WHERE ${W} AND ${cur} AND p.competitor_id = @c AND p.format IS NOT NULL GROUP BY p.format ORDER BY AVG(${ENG}) DESC LIMIT 1`, p);
    const ads = get<{ active: number; fresh: number }>(
      `SELECT SUM(a.active) active, SUM(${win.within('a.started_at')}) fresh FROM ads a WHERE a.competitor_id = @c`, p)!;
    const cr = get<{ n: number }>(`SELECT COUNT(DISTINCT j.value) n FROM posts p, json_each(p.mentions) j WHERE ${W} AND ${cur} AND p.competitor_id = @c`, p)!.n;
    const pr = get<{ n: number }>(`SELECT COUNT(*) n FROM posts p WHERE ${W} AND ${cur} AND p.competitor_id = @c AND json_extract(p.promo, '$.has') = 1`, p)!.n;
    return {
      competitor_id: c.id, name: c.name, color: c.color, is_self: c.is_self,
      posts: k.posts, eng: k.eng, views: k.views, avg_eng: k.posts ? Math.round(k.eng / k.posts) : 0,
      prev_eng: pe, change: pe > 0 ? Math.round(((k.eng - pe) / pe) * 100) : null,
      top_format: tf?.format ?? null, ads_active: ads.active ?? 0, ads_new: ads.fresh ?? 0, creators: cr, promos: pr,
    };
  });
}

// ---------- nhận định do AI viết ----------
const REPORT_RULES = `Viết phần "Nhận định và đề xuất" cho báo cáo đối thủ, dựa đúng vào dữ liệu bên dưới.
Cấu trúc (gạch đầu dòng, tiếng Việt, tối đa 300 chữ):
1. Điểm đáng chú ý nhất: 3–5 ý, mỗi ý 1–2 câu, có số liệu cụ thể.
2. Đối thủ đang làm tốt nhất và lý do.
3. Đề xuất: 3 việc cho team content, 2 việc cho team ads.
Không bịa số. Thiếu dữ liệu ở đâu thì nói thẳng là thiếu.`;

const insightCache = new Map<string, { at: number; text: string }>();

export async function reportInsights(q: Q): Promise<{ text: string | null; reason?: string }> {
  if (!llmReady()) return { text: null, reason: 'Chưa nối AI. Quản trị viên điền ở Cài đặt → AI để báo cáo có phần nhận định.' };
  const win = reportWindow(q);
  const days = win.days;
  const ids = idList(q.competitor);
  const key = JSON.stringify({ w: ws(), days, from: win.from, to: win.to, ids, p: q.platform ?? '' });
  const hit = insightCache.get(key);
  if (hit && Date.now() - hit.at < 3 * 3600_000) return { text: hit.text };
  const table = competitorSummary(q)
    .map((r) => `- ${r.name}${r.is_self ? ' [thương hiệu của người dùng]' : ''}: ${r.posts} bài, tương tác ${r.eng}${r.change != null ? ` (${r.change >= 0 ? '+' : ''}${r.change}% so với kỳ trước)` : ''}, TB ${r.avg_eng}/bài, format mạnh nhất ${r.top_format ?? '?'}, ${r.ads_active} QC đang chạy, ${r.ads_new} QC mới, ${r.creators} creator, ${r.promos} bài khuyến mãi`)
    .join('\n');
  const ctx = defaultContext('chat');
  const names = ids.length ? all<{ name: string }>(`SELECT name FROM competitors WHERE workspace_id = ${ws()} AND id IN (${ids.join(',')})`).map((r) => r.name) : undefined;
  const text = await llmChat([
    { role: 'system', content: `${ctx ? renderContext(ctx.prompt, { competitors: names, days }) + '\n\n' : ''}${ownBrandBlock(days, win.from ? { start: win.S, end: win.E } : undefined)}\n\n${REPORT_RULES}` },
    { role: 'user', content: `Bảng so sánh ${win.label}:\n${table}\n\nChi tiết:\n${dataDigest(ids, days, win.from ? { start: win.S, end: win.E } : undefined)}` },
  ], 1200);
  insightCache.set(key, { at: Date.now(), text });
  return { text };
}

// ---------- Excel ----------
const FORMAT_VI: Record<string, string> = {
  review: 'Review', before_after: 'Before–after', tutorial: 'Tutorial', educational: 'Educational', storytelling: 'Storytelling',
  unboxing: 'Unboxing', promo: 'Khuyến mãi', ugc: 'UGC', behind_the_scenes: 'Hậu trường', other: 'Khác',
};
const KIND_VI: Record<string, string> = { question: 'Câu hỏi', praise: 'Khen', complaint: 'Phàn nàn', purchase_reason: 'Lý do mua', objection: 'Lý do không mua', other: 'Khác' };
// Excel không có múi giờ: ghi sẵn giờ Việt Nam (UTC+7) để ô hiện đúng giờ địa phương.
const vnDate = (s: string | null) => (s ? new Date(new Date(s.replace(' ', 'T') + 'Z').getTime() + 7 * 3600_000) : null);

function sheet(wb: ExcelJS.Workbook, name: string, cols: Array<{ header: string; key: string; width: number; fmt?: string }>, rows: Array<Record<string, unknown>>) {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = cols.map((c) => ({ header: c.header, key: c.key, width: c.width, style: c.fmt ? { numFmt: c.fmt } : {} }));
  ws.addRows(rows);
  const head = ws.getRow(1);
  head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF141513' } };
  head.alignment = { vertical: 'middle' };
  head.height = 22;
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
  ws.eachRow((row, i) => {
    if (i > 1) row.alignment = { vertical: 'top', wrapText: true };
  });
}

export async function exportXlsx(q: Q): Promise<Buffer> {
  const days = daysOf(q);
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Radar Đối Thủ';
  wb.created = new Date();
  const pw = filters({ ...q, days }, 'p', 'p.posted_at').join(' AND ');
  const aw = filters({ ...q, days, platform: undefined }, 'a', 'a.last_seen_at', null).join(' AND ');
  const sw = filters({ ...q, days }, 's', 's.observed_at').join(' AND ');

  sheet(wb, 'Tổng quan', [
    { header: 'Đối thủ', key: 'name', width: 22 }, { header: 'Bài đăng', key: 'posts', width: 10 },
    { header: 'Tương tác', key: 'eng', width: 12, fmt: '#,##0' }, { header: 'TB tương tác/bài', key: 'avg_eng', width: 16, fmt: '#,##0' },
    { header: 'View', key: 'views', width: 12, fmt: '#,##0' }, { header: 'So với kỳ trước (%)', key: 'change', width: 18 },
    { header: 'Format mạnh nhất', key: 'top_format', width: 18 }, { header: 'QC đang chạy', key: 'ads_active', width: 13 },
    { header: 'QC mới', key: 'ads_new', width: 10 }, { header: 'Creator', key: 'creators', width: 10 }, { header: 'Bài khuyến mãi', key: 'promos', width: 15 },
  ], competitorSummary(q).map((r) => ({ ...r, top_format: r.top_format ? FORMAT_VI[r.top_format] ?? r.top_format : '' })));

  sheet(wb, 'Bài đăng', [
    { header: 'Ngày đăng', key: 'posted_at', width: 17, fmt: 'dd/mm/yyyy hh:mm' }, { header: 'Đối thủ', key: 'competitor', width: 18 },
    { header: 'Kênh', key: 'platform', width: 11 }, { header: 'Loại', key: 'type', width: 10 }, { header: 'Format', key: 'format', width: 14 },
    { header: 'Chủ đề', key: 'topic', width: 18 }, { header: 'Hook', key: 'hook', width: 36 }, { header: 'Caption', key: 'caption', width: 60 },
    { header: 'Sản phẩm', key: 'products', width: 24 }, { header: 'Khuyến mãi', key: 'promo', width: 24 },
    { header: 'View', key: 'views', width: 11, fmt: '#,##0' }, { header: 'Like', key: 'likes', width: 10, fmt: '#,##0' },
    { header: 'Comment', key: 'comments_count', width: 10, fmt: '#,##0' }, { header: 'Share', key: 'shares', width: 10, fmt: '#,##0' },
    { header: 'Tương tác', key: 'engagement', width: 11, fmt: '#,##0' }, { header: 'Link', key: 'url', width: 40 }, { header: 'Nguồn', key: 'source', width: 10 },
  ], all(`SELECT p.*, c.name competitor, ${ENG} engagement FROM posts p JOIN competitors c ON c.id = p.competitor_id WHERE ${pw} ORDER BY p.posted_at DESC LIMIT 5000`).map((r) => {
    const promo = parseJson<{ has?: boolean; campaign?: string; discount?: string; code?: string }>(r.promo, {});
    return {
      ...r, posted_at: vnDate(r.posted_at), format: r.format ? FORMAT_VI[r.format] ?? r.format : '',
      products: parseJson<string[]>(r.products, []).join(', '),
      promo: promo.has ? [promo.campaign, promo.discount, promo.code && `mã ${promo.code}`].filter(Boolean).join(' · ') : '',
      url: String(r.url).startsWith('noid:') ? '' : r.url,
      source: r.source === 'muse' ? 'Agent' : r.source,
    };
  }));

  sheet(wb, 'Quảng cáo', [
    { header: 'Đối thủ', key: 'competitor', width: 18 }, { header: 'Bắt đầu', key: 'started_at', width: 12, fmt: 'dd/mm/yyyy' },
    { header: 'Thấy gần nhất', key: 'last_seen_at', width: 14, fmt: 'dd/mm/yyyy' }, { header: 'Số ngày chạy', key: 'days_running', width: 13 },
    { header: 'Đang chạy', key: 'active', width: 10 }, { header: 'Nền tảng', key: 'platforms', width: 18 }, { header: 'Định dạng', key: 'format', width: 11 },
    { header: 'Headline', key: 'headline', width: 34 }, { header: 'Nội dung', key: 'body', width: 50 }, { header: 'CTA', key: 'cta', width: 14 },
    { header: 'Angle', key: 'angle', width: 26 }, { header: 'Sản phẩm', key: 'product', width: 22 }, { header: 'Ưu đãi', key: 'offer', width: 18 },
    { header: 'Link đích', key: 'landing_url', width: 34 }, { header: 'ID thư viện', key: 'library_id', width: 18 },
  ], all(`SELECT a.*, c.name competitor, CAST(julianday(COALESCE(a.last_seen_at, datetime('now'))) - julianday(a.started_at) AS INTEGER) days_running
          FROM ads a JOIN competitors c ON c.id = a.competitor_id WHERE ${aw} ORDER BY days_running DESC LIMIT 5000`).map((r) => ({
    ...r, started_at: vnDate(r.started_at), last_seen_at: vnDate(r.last_seen_at), active: r.active ? 'Có' : 'Đã dừng', platforms: parseJson<string[]>(r.platforms, []).join(', '),
  })));

  sheet(wb, 'Sản phẩm', [
    { header: 'Sản phẩm', key: 'name', width: 28 }, { header: 'Đối thủ', key: 'competitor', width: 18 }, { header: 'Bài nhắc tới', key: 'posts', width: 12 },
    { header: 'Quảng cáo', key: 'ads', width: 11 }, { header: 'Tương tác', key: 'eng', width: 12, fmt: '#,##0' }, { header: 'Lần đầu thấy', key: 'first_seen', width: 14, fmt: 'dd/mm/yyyy' },
  ], all(`
    WITH pp AS (SELECT p.competitor_id, j.value name, COUNT(*) posts, SUM(${ENG}) eng FROM posts p, json_each(p.products) j WHERE ${pw} GROUP BY p.competitor_id, j.value),
         aa AS (SELECT a.competitor_id, a.product name, COUNT(*) ads FROM ads a WHERE ${aw} AND a.product IS NOT NULL GROUP BY a.competitor_id, a.product),
         fs AS (SELECT p.competitor_id, j.value name, MIN(p.posted_at) first_seen FROM posts p, json_each(p.products) j GROUP BY p.competitor_id, j.value)
    SELECT pp.name, c.name competitor, pp.posts, COALESCE(aa.ads, 0) ads, pp.eng, fs.first_seen
    FROM pp JOIN competitors c ON c.id = pp.competitor_id
      LEFT JOIN aa ON aa.competitor_id = pp.competitor_id AND aa.name = pp.name
      LEFT JOIN fs ON fs.competitor_id = pp.competitor_id AND fs.name = pp.name
    ORDER BY COALESCE(aa.ads,0) * 3 + pp.posts DESC`).map((r) => ({ ...r, first_seen: vnDate(r.first_seen) })));

  sheet(wb, 'KOC-KOL', [
    { header: 'Creator', key: 'handle', width: 22 }, { header: 'Hợp tác với', key: 'competitor', width: 18 }, { header: 'Số bài', key: 'posts', width: 9 },
    { header: 'Có nhãn tài trợ', key: 'paid', width: 15 }, { header: 'Kiểu nội dung', key: 'formats', width: 24 },
    { header: 'Tương tác', key: 'eng', width: 12, fmt: '#,##0' }, { header: 'Gần nhất', key: 'last_at', width: 13, fmt: 'dd/mm/yyyy' },
  ], all(`SELECT j.value handle, c.name competitor, COUNT(*) posts, SUM(p.paid_partnership) paid, GROUP_CONCAT(DISTINCT p.format) formats, SUM(${ENG}) eng, MAX(p.posted_at) last_at
          FROM posts p, json_each(p.mentions) j JOIN competitors c ON c.id = p.competitor_id WHERE ${pw} GROUP BY j.value, p.competitor_id ORDER BY eng DESC`).map((r) => ({
    ...r, last_at: vnDate(r.last_at), formats: String(r.formats ?? '').split(',').filter(Boolean).map((f) => FORMAT_VI[f] ?? f).join(', '),
  })));

  sheet(wb, 'Khách hàng', [
    { header: 'Đối thủ', key: 'competitor', width: 18 }, { header: 'Loại', key: 'kind', width: 16 }, { header: 'Cảm xúc', key: 'sentiment', width: 11 },
    { header: 'Comment', key: 'text', width: 60 }, { header: 'Like', key: 'likes', width: 8 }, { header: 'Bài', key: 'url', width: 40 },
  ], all(`SELECT c.name competitor, cm.kind, cm.sentiment, cm.text, cm.likes, p.url FROM comments cm JOIN posts p ON p.id = cm.post_id JOIN competitors c ON c.id = p.competitor_id
          WHERE ${pw} ORDER BY c.name, cm.kind LIMIT 10000`).map((r) => ({
    ...r, kind: r.kind ? KIND_VI[r.kind] ?? r.kind : 'Chưa phân loại', sentiment: ({ positive: 'Tích cực', neutral: 'Trung lập', negative: 'Tiêu cực' } as Record<string, string>)[r.sentiment] ?? '',
    url: String(r.url).startsWith('noid:') ? '' : r.url,
  })));

  const promoRows: Array<Record<string, unknown>> = [
    ...all(`SELECT c.name competitor, p.posted_at at, p.promo, p.caption FROM posts p JOIN competitors c ON c.id = p.competitor_id WHERE ${pw} AND json_extract(p.promo, '$.has') = 1`).map((r) => {
      const pr = parseJson<{ campaign?: string; type?: string; discount?: string; code?: string }>(r.promo, {});
      return { competitor: r.competitor, source: 'Bài đăng', at: vnDate(r.at), title: pr.campaign ?? pr.type ?? '', discount: pr.discount ?? '', code: pr.code ?? '', detail: String(r.caption ?? '').slice(0, 300) };
    }),
    ...all(`SELECT c.name competitor, a.started_at at, a.offer, a.headline FROM ads a JOIN competitors c ON c.id = a.competitor_id WHERE ${aw} AND a.offer IS NOT NULL`).map((r) => ({
      competitor: r.competitor, source: 'Quảng cáo', at: vnDate(r.at), title: r.headline, discount: r.offer, code: '', detail: '',
    })),
    ...all(`SELECT c.name competitor, s.observed_at at, s.text, s.promo_code FROM stories s JOIN competitors c ON c.id = s.competitor_id WHERE ${sw} AND s.promo_code IS NOT NULL`).map((r) => ({
      competitor: r.competitor, source: 'Story', at: vnDate(r.at), title: r.text, discount: '', code: r.promo_code, detail: '',
    })),
    ...all(`SELECT c.name competitor, l.at, l.title, l.url FROM livestreams l JOIN competitors c ON c.id = l.competitor_id
            WHERE l.competitor_id IN (SELECT id FROM competitors WHERE archived = 0 AND workspace_id = ${ws()}) ${idList(q.competitor).length ? `AND l.competitor_id IN (${idList(q.competitor).join(',')})` : ''}
              AND ${reportWindow(q).within('l.at')}`).map((r) => ({
      competitor: r.competitor, source: 'Livestream', at: vnDate(r.at), title: r.title, discount: '', code: '', detail: String(r.url).startsWith('noid:') ? '' : r.url,
    })),
  ];
  sheet(wb, 'Khuyến mãi', [
    { header: 'Đối thủ', key: 'competitor', width: 18 }, { header: 'Nguồn', key: 'source', width: 12 }, { header: 'Thời gian', key: 'at', width: 17, fmt: 'dd/mm/yyyy hh:mm' },
    { header: 'Campaign / nội dung', key: 'title', width: 36 }, { header: 'Mức giảm / ưu đãi', key: 'discount', width: 18 }, { header: 'Mã', key: 'code', width: 12 }, { header: 'Chi tiết', key: 'detail', width: 50 },
  ], promoRows.sort((a, b) => Number(b.at ?? 0) - Number(a.at ?? 0)));

  sheet(wb, 'Story', [
    { header: 'Đối thủ', key: 'competitor', width: 18 }, { header: 'Kênh', key: 'platform', width: 11 }, { header: 'Lúc', key: 'observed_at', width: 17, fmt: 'dd/mm/yyyy hh:mm' },
    { header: 'Chữ trên ảnh', key: 'text', width: 50 }, { header: 'Link', key: 'link', width: 30 }, { header: 'Mã giảm giá', key: 'promo_code', width: 14 },
  ], all(`SELECT c.name competitor, s.platform, s.observed_at, s.text, s.link, s.promo_code FROM stories s JOIN competitors c ON c.id = s.competitor_id WHERE ${sw} ORDER BY s.observed_at DESC`).map((r) => ({
    ...r, observed_at: vnDate(r.observed_at),
  })));

  return Buffer.from(await wb.xlsx.writeBuffer());
}

// ---------- PDF qua Edge/Chrome có sẵn trên máy ----------
const BROWSERS = [
  path.join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft\\Edge\\Application\\msedge.exe'),
  path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Microsoft\\Edge\\Application\\msedge.exe'),
  path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
];

export async function renderPdf(urlPath: string, outFile: string): Promise<void> {
  const exe = BROWSERS.find((p) => existsSync(p));
  if (!exe) throw new Error('Không tìm thấy Edge hoặc Chrome để in PDF.');
  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch({ executablePath: exe, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 1400 } });
    await page.goto(`http://127.0.0.1:${process.env.API_PORT ?? 8787}${urlPath}`, { waitUntil: 'networkidle', timeout: 60_000 });
    await page.waitForFunction(() => (window as unknown as { __reportReady?: boolean }).__reportReady === true, null, { timeout: 180_000 });
    await page.emulateMedia({ media: 'print' });
    await page.pdf({ path: outFile, format: 'A4', printBackground: true, margin: { top: '12mm', bottom: '14mm', left: '12mm', right: '12mm' } });
  } finally {
    await browser.close();
  }
}

// ---------- báo cáo định kỳ ----------
export async function generateReport(days = 7, label = 'tuan', range?: { from: string; to: string }): Promise<string> {
  // Có đối thủ thật thì bỏ đối thủ mẫu khỏi báo cáo tự động.
  const real = all<{ id: number }>('SELECT id FROM competitors WHERE archived = 0 AND is_demo = 0 AND workspace_id = @w', { w: ws() }).map((r) => r.id);
  const q: Q = { days, ...(range ?? {}), competitor: real.length ? real.join(',') : undefined };
  const stamp = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  const base = `bao-cao-${label}_${stamp}`;
  const { writeFileSync } = await import('node:fs');
  const dir = reportDir();
  writeFileSync(path.join(dir, `${base}.xlsx`), await exportXlsx(q));
  // ws: trang in mở từ máy chủ (quyền Vận hành) phải xem đúng workspace của báo cáo.
  const qs = new URLSearchParams({ ws: String(ws()), days: String(days), ...(range ?? {}), ...(q.competitor ? { competitor: String(q.competitor) } : {}), auto: '1' });
  let pdfNote = '';
  try {
    await renderPdf(`/bao-cao/in?${qs}`, path.join(dir, `${base}.pdf`));
  } catch (e) {
    pdfNote = ` PDF lỗi: ${(e as Error).message}`;
  }
  return `Đã tạo ${base}.xlsx${pdfNote ? '' : ` và ${base}.pdf`}.${pdfNote}`;
}

export function listReports() {
  const dir = reportDir();
  return readdirSync(dir)
    .filter((f) => /\.(pdf|xlsx)$/.test(f))
    .map((f) => {
      const st = statSync(path.join(dir, f));
      return { name: f, size: st.size, modified: st.mtime.toISOString(), type: f.endsWith('.pdf') ? 'pdf' : 'xlsx' };
    })
    .sort((a, b) => b.modified.localeCompare(a.modified));
}
