import { all as dbAll } from '../db.ts';
import { parseJson } from '../util.ts';
import { ws } from './workspace.ts';

/** node:sqlite báo lỗi nếu truyền tham số câu lệnh không dùng: chỉ giữ tham số có @tên trong câu lệnh. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function all<T = any>(sql: string, p: Record<string, unknown> = {}): T[] {
  return dbAll<T>(sql, Object.fromEntries(Object.entries(p).filter(([k]) => new RegExp(`@${k}\\b`).test(sql))));
}

/**
 * Truy vấn dữ liệu Radar CHỈ ĐỌC, theo tham số cố định (không nhận SQL tự do).
 * Dùng chung cho tool query_radar của connector Muse và cho chat AI trong Radar (function calling).
 */
export const QUERY_VIEWS = ['overview', 'posts', 'comments', 'products', 'promos', 'ads', 'stories', 'timeline'] as const;
export type QueryView = (typeof QUERY_VIEWS)[number];

export type QueryArgs = {
  view?: string;
  competitors?: string[] | string; // tên đối thủ (gần đúng), bỏ trống = tất cả
  platform?: string;
  days?: number;
  search?: string; // tìm trong caption / nội dung comment / quảng cáo
  topic?: string;
  product?: string;
  format?: string;
  kind?: string; // loại comment
  sentiment?: string;
  has_promo?: boolean;
  active?: boolean;
  sort?: 'engagement' | 'recent' | 'views';
  limit?: number;
};

/** Mô tả tham số, dùng làm JSON Schema cho cả MCP và function calling. */
export const QUERY_SCHEMA = {
  type: 'object',
  required: ['view'],
  properties: {
    view: {
      type: 'string', enum: [...QUERY_VIEWS],
      description: 'overview: tổng quan từng đối thủ (số bài, tương tác, format, chủ đề, sản phẩm, comment). posts: danh sách bài. comments: comment kèm loại và cảm xúc. products: sản phẩm được đẩy. promos: khuyến mãi. ads: quảng cáo Ad Library. stories: story. timeline: số bài và tương tác theo ngày.',
    },
    competitors: { type: 'array', items: { type: 'string' }, description: 'Tên đối thủ, bỏ trống = tất cả' },
    platform: { type: 'string', description: 'facebook | instagram | threads | tiktok' },
    days: { type: 'integer', description: 'Số ngày gần nhất, mặc định 30, tối đa 180' },
    search: { type: 'string', description: 'Tìm chữ trong caption, comment hoặc nội dung quảng cáo' },
    topic: { type: 'string', description: 'Lọc bài theo chủ đề (gần đúng)' },
    product: { type: 'string', description: 'Lọc theo tên sản phẩm (gần đúng)' },
    format: { type: 'string', description: 'Lọc bài theo format: review, tutorial, promo, ugc...' },
    kind: { type: 'string', description: 'Loại comment: praise, question, complaint, purchase_intent, other...' },
    sentiment: { type: 'string', description: 'positive | neutral | negative' },
    has_promo: { type: 'boolean', description: 'Chỉ bài có khuyến mãi' },
    active: { type: 'boolean', description: 'Với ads: chỉ quảng cáo đang chạy' },
    sort: { type: 'string', enum: ['engagement', 'recent', 'views'], description: 'Sắp xếp bài, mặc định engagement' },
    limit: { type: 'integer', description: 'Số dòng tối đa, mặc định 20, tối đa 50' },
  },
} as const;

const ENG = 'COALESCE(p.likes,0)+COALESCE(p.comments_count,0)+COALESCE(p.shares,0)';
const MAX_OUT = 15000;
const cut = (s: string | null | undefined, n: number) => (s && s.length > n ? s.slice(0, n) + '…' : s ?? null);

type Comp = { id: number; name: string; is_self: number };

function pickCompetitors(names: QueryArgs['competitors']): Comp[] {
  const list = all<Comp>('SELECT id, name, is_self FROM competitors WHERE archived = 0 AND is_demo = 0 AND workspace_id = @w ORDER BY is_self DESC, name', { w: ws() });
  const want = (Array.isArray(names) ? names : names ? [names] : []).map((n) => String(n).trim().toLowerCase()).filter(Boolean);
  if (!want.length) return list;
  const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  return list.filter((c) => want.some((w) => norm(c.name).includes(norm(w)) || norm(w).includes(norm(c.name))));
}

export function queryRadar(args: QueryArgs): string {
  const view = (QUERY_VIEWS as readonly string[]).includes(String(args.view)) ? (args.view as QueryView) : 'overview';
  const days = Math.min(180, Math.max(1, Math.round(Number(args.days) || 30)));
  const limit = Math.min(50, Math.max(1, Math.round(Number(args.limit) || 20)));
  const comps = pickCompetitors(args.competitors);
  if (!comps.length) {
    const names = all<{ name: string }>('SELECT name FROM competitors WHERE archived = 0 AND is_demo = 0 AND workspace_id = @w', { w: ws() }).map((r) => r.name);
    return JSON.stringify({ error: 'Không tìm thấy đối thủ này', doi_thu_dang_theo_doi: names });
  }
  const ids = comps.map((c) => c.id).join(',');
  const p: Record<string, unknown> = { days: `-${days} days`, limit };
  const where = [`p.competitor_id IN (${ids})`, "p.posted_at >= datetime('now', @days)"];
  if (args.platform) { where.push('p.platform = @platform'); p.platform = String(args.platform).toLowerCase(); }
  if (args.search) { where.push('p.caption LIKE @search'); p.search = `%${args.search}%`; }
  if (args.topic) { where.push('p.topic LIKE @topic'); p.topic = `%${args.topic}%`; }
  if (args.product) { where.push('p.products LIKE @product'); p.product = `%${args.product}%`; }
  if (args.format) { where.push('p.format = @format'); p.format = String(args.format); }
  if (args.has_promo) where.push("json_extract(p.promo, '$.has') = 1");
  const W = where.join(' AND ');
  const order = args.sort === 'recent' ? 'p.posted_at DESC' : args.sort === 'views' ? 'COALESCE(p.views,0) DESC' : `${ENG} DESC`;

  let out: unknown;
  switch (view) {
    case 'overview': {
      out = comps.map((c) => {
        const q = { ...p, c: c.id };
        const Wc = W.replace(`p.competitor_id IN (${ids})`, 'p.competitor_id = @c');
        const k = all<{ n: number; e: number; v: number; promo: number }>(`SELECT COUNT(*) n, COALESCE(SUM(${ENG}),0) e, COALESCE(SUM(p.views),0) v, SUM(json_extract(p.promo,'$.has') = 1) promo FROM posts p WHERE ${Wc}`, q)[0];
        const by = (col: string) => all<{ k: string; n: number }>(`SELECT ${col} k, COUNT(*) n FROM posts p WHERE ${Wc} AND ${col} IS NOT NULL GROUP BY ${col} ORDER BY n DESC LIMIT 6`, q).map((r) => `${r.k} (${r.n})`);
        const products = new Map<string, number>();
        for (const r of all<{ products: string }>(`SELECT p.products FROM posts p WHERE ${Wc} AND p.products IS NOT NULL`, q)) for (const x of parseJson<string[]>(r.products, [])) products.set(x, (products.get(x) ?? 0) + 1);
        const cm = all<{ kind: string; sentiment: string | null; n: number }>(`SELECT cm.kind, cm.sentiment, COUNT(*) n FROM comments cm JOIN posts p ON p.id = cm.post_id WHERE ${Wc} AND cm.kind IS NOT NULL GROUP BY cm.kind, cm.sentiment ORDER BY n DESC LIMIT 8`, q);
        return {
          doi_thu: c.name, ...(c.is_self ? { la_thuong_hieu_cua_nguoi_dung: true } : {}), so_bai: k.n, tong_tuong_tac: k.e, tong_view: k.v, bai_co_khuyen_mai: k.promo ?? 0,
          theo_kenh: by('p.platform'), format: by('p.format'), chu_de: by('p.topic'),
          san_pham: [...products].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([n, x]) => `${n} (${x})`),
          comment: cm.map((r) => `${r.kind}/${r.sentiment ?? '?'} (${r.n})`),
        };
      });
      break;
    }
    case 'posts': {
      out = all(`SELECT c.name doi_thu, p.platform kenh, p.type loai, substr(p.posted_at,1,16) ngay, p.likes, p.comments_count comments, p.shares, p.views,
                   p.format, p.topic chu_de, p.hook, p.products san_pham, p.promo khuyen_mai, p.paid_partnership, p.caption, p.url
                 FROM posts p JOIN competitors c ON c.id = p.competitor_id WHERE ${W} ORDER BY ${order} LIMIT @limit`, p)
        .map((r: Record<string, unknown>) => ({ ...r, caption: cut(r.caption as string, 400), san_pham: parseJson(r.san_pham as string, []), khuyen_mai: parseJson(r.khuyen_mai as string, null) }));
      break;
    }
    case 'comments': {
      const cw = [W.replace('p.caption LIKE @search', 'cm.text LIKE @search')];
      if (args.kind) { cw.push('cm.kind = @kind'); p.kind = String(args.kind); }
      if (args.sentiment) { cw.push('cm.sentiment = @sentiment'); p.sentiment = String(args.sentiment); }
      out = all(`SELECT c.name doi_thu, p.platform kenh, cm.text, cm.likes, cm.kind loai, cm.sentiment cam_xuc, cm.topic chu_de, p.topic chu_de_bai, p.url bai
                 FROM comments cm JOIN posts p ON p.id = cm.post_id JOIN competitors c ON c.id = p.competitor_id
                 WHERE ${cw.join(' AND ')} ORDER BY COALESCE(cm.likes,0) DESC, p.posted_at DESC LIMIT @limit`, p)
        .map((r: Record<string, unknown>) => ({ ...r, text: cut(r.text as string, 300) }));
      break;
    }
    case 'products': {
      const m = new Map<string, { doi_thu: string; san_pham: string; so_bai: number; tuong_tac: number; vi_du: string[] }>();
      for (const r of all<{ name: string; products: string; e: number; url: string }>(`SELECT c.name, p.products, ${ENG} e, p.url FROM posts p JOIN competitors c ON c.id = p.competitor_id WHERE ${W} AND p.products IS NOT NULL`, p)) {
        for (const x of parseJson<string[]>(r.products, [])) {
          const key = `${r.name}|${x.toLowerCase()}`;
          const cur = m.get(key) ?? { doi_thu: r.name, san_pham: x, so_bai: 0, tuong_tac: 0, vi_du: [] };
          cur.so_bai++; cur.tuong_tac += r.e;
          if (cur.vi_du.length < 2) cur.vi_du.push(r.url);
          m.set(key, cur);
        }
      }
      out = [...m.values()].sort((a, b) => b.so_bai - a.so_bai || b.tuong_tac - a.tuong_tac).slice(0, limit);
      break;
    }
    case 'promos': {
      out = all(`SELECT c.name doi_thu, p.platform kenh, substr(p.posted_at,1,10) ngay, p.promo khuyen_mai, p.products san_pham, ${ENG} tuong_tac, p.url
                 FROM posts p JOIN competitors c ON c.id = p.competitor_id WHERE ${W} AND json_extract(p.promo,'$.has') = 1 ORDER BY p.posted_at DESC LIMIT @limit`, p)
        .map((r: Record<string, unknown>) => ({ ...r, khuyen_mai: parseJson(r.khuyen_mai as string, null), san_pham: parseJson(r.san_pham as string, []) }));
      break;
    }
    case 'ads': {
      const aw = [`a.competitor_id IN (${ids})`, "COALESCE(a.last_seen_at, a.started_at) >= datetime('now', @days)"];
      if (args.active) aw.push('a.active = 1');
      if (args.search) aw.push('(a.body LIKE @search OR a.headline LIKE @search)');
      if (args.product) aw.push('a.product LIKE @product');
      out = all(`SELECT c.name doi_thu, a.active dang_chay, substr(a.started_at,1,10) bat_dau, substr(a.last_seen_at,1,10) thay_lan_cuoi, a.format, a.headline, a.body, a.cta, a.landing_url, a.angle, a.product san_pham, a.offer uu_dai, a.versions
                 FROM ads a JOIN competitors c ON c.id = a.competitor_id WHERE ${aw.join(' AND ')} ORDER BY a.started_at DESC LIMIT @limit`, p)
        .map((r: Record<string, unknown>) => ({ ...r, body: cut(r.body as string, 300) }));
      break;
    }
    case 'stories': {
      out = all(`SELECT c.name doi_thu, s.platform kenh, substr(s.observed_at,1,16) luc, s.text, s.link, s.promo_code
                 FROM stories s JOIN competitors c ON c.id = s.competitor_id WHERE s.competitor_id IN (${ids}) AND s.observed_at >= datetime('now', @days)
                 ORDER BY s.observed_at DESC LIMIT @limit`, p);
      break;
    }
    case 'timeline': {
      out = all(`SELECT c.name doi_thu, substr(p.posted_at,1,10) ngay, COUNT(*) so_bai, COALESCE(SUM(${ENG}),0) tuong_tac
                 FROM posts p JOIN competitors c ON c.id = p.competitor_id WHERE ${W} GROUP BY c.name, ngay ORDER BY ngay DESC, c.name LIMIT 200`, p);
      break;
    }
  }
  const self = comps.find((c) => c.is_self);
  const text = JSON.stringify({ view, days, doi_thu: comps.map((c) => c.name), ...(self ? { thuong_hieu_cua_nguoi_dung: self.name } : {}), ket_qua: out });
  return text.length > MAX_OUT ? text.slice(0, MAX_OUT) + '…(đã cắt bớt, thu hẹp bộ lọc hoặc giảm limit)' : text;
}
