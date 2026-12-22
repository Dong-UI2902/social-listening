import { Router } from 'express';
import { all, get, run } from '../db.ts';
import { affiliateReady, testAffiliate, vnDay } from '../services/shopee.ts';
import { planTasks } from '../services/museTasks.ts';
import { ws } from '../services/workspace.ts';
import { h } from './h.ts';

export const shopee = Router();

const bad = (msg: string, status = 400) => Object.assign(new Error(msg), { status });
const days = (v: unknown, d = 7) => Math.max(1, Math.min(90, Math.floor(Number(v) || d)));
const dayAgo = (n: number) => vnDay(new Date(Date.now() - n * 86_400_000));

type ProductRow = {
  id: number; item_id: string; shop_id: string | null; competitor_id: number | null; competitor: string | null; color: string | null;
  shop_name: string | null; name: string | null; url: string | null; image: string | null; price: number | null; price_max: number | null;
  price_before: number | null; discount_pct: number | null; sold: number | null; sold_raw: string | null; rating: number | null;
  is_mall: number | null; source: string | null; first_seen: string; last_seen: string | null;
  sold_then: number | null; sold_first: number | null; price_prev: number | null;
};

/** Tổng quan trang Shopee: số shop, sản phẩm, từ khoá, nguồn dữ liệu, lần quét gần nhất. */
shopee.get('/shopee/summary', h((_req, res) => {
  const w = ws();
  const shops = all<{ competitor_id: number; name: string; color: string; url: string | null; ext_id: string | null; collector: string; enabled: number; products: number }>(`
    SELECT ch.competitor_id, c.name, c.color, ch.url, ch.ext_id, ch.collector, ch.enabled,
      (SELECT COUNT(*) FROM shopee_products p WHERE p.workspace_id = @w AND p.competitor_id = c.id) products
    FROM channels ch JOIN competitors c ON c.id = ch.competitor_id
    WHERE ch.platform = 'shopee' AND c.workspace_id = @w AND c.archived = 0 ORDER BY c.is_self DESC, c.name`, { w });
  const last = (type: string) => get<{ at: string | null }>("SELECT MAX(finished_at) at FROM muse_tasks WHERE type = @t AND workspace_id = @w AND status = 'done'", { t: type, w })?.at ?? null;
  res.json({
    shops,
    products: get<{ n: number }>('SELECT COUNT(*) n FROM shopee_products WHERE workspace_id = @w', { w })!.n,
    keywords: get<{ n: number }>('SELECT COUNT(*) n FROM shopee_keywords WHERE workspace_id = @w AND enabled = 1', { w })!.n,
    affiliate_ready: affiliateReady(),
    last_shop_scan: last('shopee_shop'),
    last_keyword_scan: last('shopee_keywords'),
  });
}));

/** Sản phẩm: của shop đối thủ (scope=competitors) hoặc mọi sản phẩm đã thấy (scope=market). Kèm số bán thêm và giá cũ trong N ngày. */
shopee.get('/shopee/products', h((req, res) => {
  const n = days(req.query.days);
  const where = ['p.workspace_id = @w'];
  const params: Record<string, unknown> = { w: ws(), since: dayAgo(n), today: vnDay() };
  if (req.query.scope !== 'market') where.push('p.competitor_id IS NOT NULL');
  if (req.query.competitor_id) { where.push('p.competitor_id = @c'); params.c = Number(req.query.competitor_id); }
  if (req.query.q) { where.push('p.name LIKE @q'); params.q = `%${String(req.query.q)}%`; }
  const rows = all<ProductRow>(`
    SELECT p.*, c.name competitor, c.color,
      (SELECT s.sold FROM shopee_snapshots s WHERE s.product_id = p.id AND s.day <= @since AND s.sold IS NOT NULL ORDER BY s.day DESC LIMIT 1) sold_then,
      (SELECT s.sold FROM shopee_snapshots s WHERE s.product_id = p.id AND s.day > @since AND s.day < @today AND s.sold IS NOT NULL ORDER BY s.day ASC LIMIT 1) sold_first,
      (SELECT s.price FROM shopee_snapshots s WHERE s.product_id = p.id AND s.day < @today AND s.price IS NOT NULL ORDER BY s.day DESC LIMIT 1) price_prev
    FROM shopee_products p LEFT JOIN competitors c ON c.id = p.competitor_id
    WHERE ${where.join(' AND ')} ORDER BY p.sold DESC NULLS LAST LIMIT 500`, params);
  const out = rows.map((r) => {
    const base = r.sold_then ?? r.sold_first;
    const sold_delta = r.sold != null && base != null && r.sold >= base ? r.sold - base : null;
    const price_change = r.price != null && r.price_prev != null && r.price_prev !== r.price ? r.price - r.price_prev : null;
    const { sold_then: _a, sold_first: _b, ...rest } = r;
    return { ...rest, sold_delta, price_change, is_new: r.first_seen >= `${params.since} 00:00:00` };
  });
  const sort = String(req.query.sort ?? 'sold_delta');
  const key = (x: (typeof out)[number]) => (sort === 'sold' ? x.sold : sort === 'discount' ? x.discount_pct : sort === 'price' ? -(x.price ?? 0) : x.sold_delta ?? -1) ?? -1;
  out.sort((a, b) => Number(key(b)) - Number(key(a)));
  res.json({ days: n, items: out });
}));

shopee.get('/shopee/products/:id', h((req, res) => {
  const p = get('SELECT p.*, c.name competitor FROM shopee_products p LEFT JOIN competitors c ON c.id = p.competitor_id WHERE p.id = @id AND p.workspace_id = @w', { id: Number(req.params.id), w: ws() });
  if (!p) throw bad('Không tìm thấy sản phẩm', 404);
  res.json({
    product: p,
    history: all('SELECT day, price, price_before, discount_pct, sold, rating FROM shopee_snapshots WHERE product_id = @id ORDER BY day', { id: Number(req.params.id) }),
    keywords: all('SELECT keyword, sort, MAX(day) last_day, MIN(position) best_position, MAX(sponsored) sponsored FROM shopee_search_hits WHERE product_id = @id GROUP BY keyword, sort ORDER BY last_day DESC', { id: Number(req.params.id) }),
  });
}));

/** Sản phẩm "Tài trợ" (đang chạy quảng cáo) thấy được khi tìm từ khoá trong N ngày. */
shopee.get('/shopee/ads', h((req, res) => {
  const n = days(req.query.days);
  const rows = all(`
    SELECT h.keyword, p.id product_id, p.name, p.url, p.image, p.price, p.sold, p.sold_raw, p.shop_id, p.shop_name, p.competitor_id, c.name competitor, c.color,
      COUNT(DISTINCT h.day) days_seen, MIN(h.position) best_position, MAX(h.day) last_day, MIN(h.day) first_day
    FROM shopee_search_hits h JOIN shopee_products p ON p.id = h.product_id LEFT JOIN competitors c ON c.id = p.competitor_id
    WHERE h.workspace_id = @w AND h.sponsored = 1 AND h.day > @since
    GROUP BY h.keyword, p.id ORDER BY (p.competitor_id IS NULL), h.keyword, days_seen DESC, best_position`, { w: ws(), since: dayAgo(n) });
  res.json({ days: n, items: rows });
}));

/** Kết quả tìm từ khoá gần nhất: sort = relevance | sales | aff_sales. */
shopee.get('/shopee/search', h((req, res) => {
  const sort = ['relevance', 'sales', 'aff_sales'].includes(String(req.query.sort)) ? String(req.query.sort) : 'sales';
  const w = ws();
  const kws = all<{ keyword: string; day: string }>('SELECT keyword, MAX(day) day FROM shopee_search_hits WHERE workspace_id = @w AND sort = @s GROUP BY keyword ORDER BY keyword', { w, s: sort });
  const groups = kws.map((k) => ({
    keyword: k.keyword,
    day: k.day,
    items: all(`SELECT h.position, h.sponsored, p.id product_id, p.name, p.url, p.image, p.price, p.price_before, p.discount_pct, p.sold, p.sold_raw, p.rating,
        p.shop_id, p.shop_name, p.competitor_id, c.name competitor, c.color
      FROM shopee_search_hits h JOIN shopee_products p ON p.id = h.product_id LEFT JOIN competitors c ON c.id = p.competitor_id
      WHERE h.workspace_id = @w AND h.keyword = @k AND h.sort = @s AND h.day = @d ORDER BY h.position LIMIT 60`, { w, k: k.keyword, s: sort, d: k.day }),
  }));
  res.json({ sort, groups });
}));

shopee.get('/shopee/promos', h((req, res) => {
  const n = days(req.query.days, 30);
  res.json(all(`SELECT pr.*, c.name competitor, c.color FROM shopee_promos pr LEFT JOIN competitors c ON c.id = pr.competitor_id
    WHERE pr.workspace_id = @w AND COALESCE(pr.last_seen, pr.first_seen) >= datetime('now', @ago) ORDER BY COALESCE(pr.last_seen, pr.first_seen) DESC LIMIT 300`, { w: ws(), ago: `-${n} days` }));
}));

// ---------- từ khoá ----------
shopee.get('/shopee/keywords', h((_req, res) => {
  res.json(all('SELECT id, keyword, enabled, last_searched_at, created_at FROM shopee_keywords WHERE workspace_id = @w ORDER BY keyword', { w: ws() }));
}));

shopee.post('/shopee/keywords', h((req, res) => {
  const list = String(req.body?.keyword ?? '').split(/[\n,;]/).map((s) => s.trim().replace(/\s+/g, ' ')).filter((s) => s.length >= 2 && s.length <= 80);
  if (!list.length) throw bad('Nhập ít nhất một từ khoá (2–80 ký tự).');
  const have = get<{ n: number }>('SELECT COUNT(*) n FROM shopee_keywords WHERE workspace_id = @w', { w: ws() })!.n;
  if (have + list.length > 40) throw bad('Tối đa 40 từ khoá mỗi khách, để Agent không bị Shopee chặn.');
  for (const k of list) run('INSERT OR IGNORE INTO shopee_keywords(workspace_id, keyword) VALUES (@w, @k)', { w: ws(), k });
  planTasks();
  res.json({ ok: true, added: list.length });
}));

shopee.patch('/shopee/keywords/:id', h((req, res) => {
  const r = run('UPDATE shopee_keywords SET enabled = @e WHERE id = @id AND workspace_id = @w', { e: !!req.body?.enabled, id: Number(req.params.id), w: ws() });
  if (!r.changes) throw bad('Không tìm thấy từ khoá', 404);
  res.json({ ok: true });
}));

shopee.delete('/shopee/keywords/:id', h((req, res) => {
  const r = run('DELETE FROM shopee_keywords WHERE id = @id AND workspace_id = @w', { id: Number(req.params.id), w: ws() });
  if (!r.changes) throw bad('Không tìm thấy từ khoá', 404);
  res.json({ ok: true });
}));

shopee.post('/shopee/affiliate/test', h(async (_req, res) => res.json({ message: await testAffiliate() })));
