import { createHash } from 'node:crypto';
import { all, get, run, tx } from '../db.ts';
import { nowDb, parseCount, toDbTime } from '../util.ts';
import { getSettings } from './settings.ts';
import { forEachWorkspace, runInWorkspace, ws } from './workspace.ts';

/**
 * Shopee: sản phẩm của shop đối thủ (lưu số liệu theo ngày), kết quả tìm theo từ khoá (đánh dấu sản phẩm "Tài trợ"),
 * voucher / flash sale. Nguồn: Agent đọc trang (tài khoản Shopee phụ) hoặc Shopee Affiliate Open API (khi có khoá).
 */

export type ShopeeItem = {
  item_id?: string | number; shop_id?: string | number; shop_name?: string; name?: string; url?: string; image?: string;
  price?: unknown; price_max?: unknown; price_before?: unknown; discount_pct?: unknown;
  sold?: unknown; sold_raw?: string; rating?: unknown; is_mall?: boolean;
  position?: number; sponsored?: boolean;
};
export type ShopeeBundle = {
  shopee_shop?: { shop_id?: string | number; name?: string; url?: string; is_mall?: boolean; followers?: unknown; rating?: unknown; products_count?: unknown };
  shopee_products?: ShopeeItem[];
  shopee_search?: Array<{ keyword?: string; sort?: string; items?: ShopeeItem[] }>;
  shopee_promos?: Array<{ kind?: string; title?: string; code?: string; detail?: string; ends_at?: string }>;
};
export type ShopeeStats = { products: number; new_products: number; search_items: number; sponsored: number; promos: number };

/** Ngày theo giờ Việt Nam, để mỗi ngày một bản số liệu. */
export const vnDay = (d = new Date()) => new Date(d.getTime() + 7 * 3600_000).toISOString().slice(0, 10);

/** Link sản phẩm Shopee: ...-i.SHOPID.ITEMID hoặc /product/SHOPID/ITEMID. */
export function idsFromUrl(u: unknown): { shop_id: string; item_id: string } | null {
  const s = String(u ?? '');
  const m = s.match(/-i\.(\d+)\.(\d+)/) ?? s.match(/\/product\/(\d+)\/(\d+)/);
  return m ? { shop_id: m[1], item_id: m[2] } : null;
}

/** Shop ID từ link shop dạng shopee.vn/shop/123456 (link dạng shopee.vn/ten-shop thì phải đợi Agent đọc). */
export const shopIdFromUrl = (u: unknown): string | null => String(u ?? '').match(/shopee\.vn\/shop\/(\d+)/)?.[1] ?? null;

const money = (v: unknown): number | null => {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v) : null;
  const n = parseCount(String(v).split(/[-–~]/)[0]);
  return n != null && n > 0 ? n : null;
};
const pct = (v: unknown): number | null => {
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : Number.parseFloat(String(v).replace(',', '.').replace(/[^\d.]/g, ''));
  return Number.isFinite(n) && n > 0 && n < 100 ? n : null;
};
const rating = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : Number.parseFloat(String(v ?? '').replace(',', '.'));
  return Number.isFinite(n) && n > 0 && n <= 5 ? Math.round(n * 10) / 10 : null;
};

/** Đối thủ sở hữu shop này (kênh Shopee của đối thủ trong workspace hiện tại có cùng shop_id). */
function competitorOfShop(shopId: string | null): number | null {
  if (!shopId) return null;
  return get<{ id: number }>(`SELECT c.id FROM channels ch JOIN competitors c ON c.id = ch.competitor_id
    WHERE ch.platform = 'shopee' AND ch.ext_id = @s AND c.workspace_id = @w ORDER BY c.is_self DESC LIMIT 1`, { s: shopId, w: ws() })?.id ?? null;
}

function upsertProduct(it: ShopeeItem, source: string, competitorId: number | null, day: string): { id: number; created: boolean } | null {
  const ids = idsFromUrl(it.url);
  const itemId = String(it.item_id ?? ids?.item_id ?? '').trim();
  if (!/^\d+$/.test(itemId)) return null;
  const shopId = String(it.shop_id ?? ids?.shop_id ?? '').trim() || null;
  const comp = competitorId ?? competitorOfShop(shopId);
  const price = money(it.price);
  const before = money(it.price_before);
  const discount = pct(it.discount_pct) ?? (price && before && before > price ? Math.round((1 - price / before) * 100) : null);
  const sold = it.sold != null && it.sold !== '' ? parseCount(it.sold) : parseCount(it.sold_raw);
  const vals = {
    w: ws(), item: itemId, shop: shopId, comp, shop_name: it.shop_name ?? null, name: it.name ?? null,
    url: it.url ?? (shopId ? `https://shopee.vn/product/${shopId}/${itemId}` : null), image: it.image ?? null,
    price, price_max: money(it.price_max), before, discount, sold, sold_raw: it.sold_raw ?? null, rating: rating(it.rating),
    mall: it.is_mall == null ? null : !!it.is_mall, source, now: nowDb(),
  };
  const key = { w: vals.w, item: itemId };
  const existed = get<{ id: number }>('SELECT id FROM shopee_products WHERE workspace_id = @w AND item_id = @item', key);
  run(`INSERT INTO shopee_products(workspace_id, item_id, shop_id, competitor_id, shop_name, name, url, image, price, price_max, price_before, discount_pct, sold, sold_raw, rating, is_mall, source, last_seen)
       VALUES (@w, @item, @shop, @comp, @shop_name, @name, @url, @image, @price, @price_max, @before, @discount, @sold, @sold_raw, @rating, @mall, @source, @now)
       ON CONFLICT(workspace_id, item_id) DO UPDATE SET
         shop_id = COALESCE(excluded.shop_id, shop_id), competitor_id = COALESCE(excluded.competitor_id, competitor_id),
         shop_name = COALESCE(excluded.shop_name, shop_name), name = COALESCE(excluded.name, name), url = COALESCE(excluded.url, url),
         image = COALESCE(excluded.image, image), price = COALESCE(excluded.price, price), price_max = COALESCE(excluded.price_max, price_max),
         price_before = COALESCE(excluded.price_before, price_before), discount_pct = COALESCE(excluded.discount_pct, discount_pct),
         sold = COALESCE(excluded.sold, sold), sold_raw = COALESCE(excluded.sold_raw, sold_raw), rating = COALESCE(excluded.rating, rating),
         is_mall = COALESCE(excluded.is_mall, is_mall), source = excluded.source, last_seen = excluded.last_seen`, vals);
  const id = existed?.id ?? get<{ id: number }>('SELECT id FROM shopee_products WHERE workspace_id = @w AND item_id = @item', key)!.id;
  if (price != null || sold != null) {
    run(`INSERT INTO shopee_snapshots(product_id, day, price, price_before, discount_pct, sold, rating) VALUES (@id, @day, @price, @before, @discount, @sold, @rating)
         ON CONFLICT(product_id, day) DO UPDATE SET price = COALESCE(excluded.price, price), price_before = COALESCE(excluded.price_before, price_before),
           discount_pct = COALESCE(excluded.discount_pct, discount_pct), sold = MAX(COALESCE(excluded.sold, 0), COALESCE(sold, 0)), rating = COALESCE(excluded.rating, rating)`,
      { id, day, price, before, discount, sold, rating: vals.rating });
  }
  return { id, created: !existed };
}

/** Nhập dữ liệu Shopee vào workspace hiện tại. competitorId: đối thủ của việc quét shop (biết chắc). */
export function importShopee(b: ShopeeBundle, source: string, competitorId?: number | null): ShopeeStats {
  const stats: ShopeeStats = { products: 0, new_products: 0, search_items: 0, sponsored: 0, promos: 0 };
  const day = vnDay();
  return tx(() => {
    // Shop ID đọc được thì lưu vào kênh Shopee của đối thủ, để khớp sản phẩm ở kết quả tìm kiếm và để gọi Affiliate API.
    const shopId = b.shopee_shop?.shop_id != null ? String(b.shopee_shop.shop_id).trim() : null;
    if (competitorId && shopId && /^\d+$/.test(shopId)) {
      run("UPDATE channels SET ext_id = @s WHERE competitor_id = @c AND platform = 'shopee' AND (ext_id IS NULL OR ext_id = '')", { s: shopId, c: competitorId });
    }
    for (const it of b.shopee_products ?? []) {
      if (!it) continue;
      const r = upsertProduct(it, source, competitorId ?? null, day);
      if (!r) continue;
      stats.products++;
      if (r.created) stats.new_products++;
    }
    for (const s of b.shopee_search ?? []) {
      const keyword = String(s?.keyword ?? '').trim();
      if (!keyword) continue;
      const sort = s.sort === 'sales' || s.sort === 'aff_sales' ? s.sort : 'relevance';
      for (const [i, it] of (s.items ?? []).entries()) {
        if (!it) continue;
        const r = upsertProduct(it, source, null, day);
        if (!r) continue;
        stats.search_items++;
        if (it.sponsored) stats.sponsored++;
        run(`INSERT OR IGNORE INTO shopee_search_hits(workspace_id, keyword, sort, product_id, day, position, sponsored)
             VALUES (@w, @k, @sort, @p, @day, @pos, @sp)`, { w: ws(), k: keyword, sort, p: r.id, day, pos: it.position ?? i + 1, sp: !!it.sponsored });
      }
      run('UPDATE shopee_keywords SET last_searched_at = @at WHERE workspace_id = @w AND keyword = @k', { at: nowDb(), w: ws(), k: keyword });
    }
    if (competitorId) {
      for (const p of b.shopee_promos ?? []) {
        const title = String(p?.title ?? '').trim();
        if (!title) continue;
        run(`INSERT INTO shopee_promos(workspace_id, competitor_id, kind, title, code, detail, ends_at, last_seen)
             VALUES (@w, @c, @kind, @title, @code, @detail, @ends, @now)
             ON CONFLICT(workspace_id, competitor_id, kind, title, code) DO UPDATE SET detail = COALESCE(excluded.detail, detail), ends_at = COALESCE(excluded.ends_at, ends_at), last_seen = excluded.last_seen`,
          { w: ws(), c: competitorId, kind: ['voucher', 'flash_sale', 'deal'].includes(String(p.kind)) ? p.kind : 'voucher', title, code: String(p.code ?? '').trim(), detail: p.detail ?? null, ends: toDbTime(p.ends_at) ?? p.ends_at ?? null, now: nowDb() });
        stats.promos++;
      }
    }
    return stats;
  });
}

/** Từ khoá Shopee của workspace, từ khoá lâu chưa tìm nhất lên trước. */
export const shopeeKeywords = (limit = 50) =>
  all<{ id: number; keyword: string; enabled: number; last_searched_at: string | null }>(
    'SELECT id, keyword, enabled, last_searched_at FROM shopee_keywords WHERE workspace_id = @w ORDER BY enabled DESC, last_searched_at IS NOT NULL, last_searched_at, id LIMIT @n', { w: ws(), n: limit });

// ---------- Shopee Affiliate Open API (chính thức, miễn phí, cần tài khoản affiliate.shopee.vn được duyệt) ----------

const AFF_URL = 'https://open-api.affiliate.shopee.vn/graphql';
export const affiliateReady = () => { const s = getSettings(); return !!(s.shopee_aff_app_id && s.shopee_aff_secret); };

type AffNode = { itemId?: number | string; productName?: string; priceMin?: string | number; priceMax?: string | number; priceDiscountRate?: number; sales?: number; ratingStar?: string | number; imageUrl?: string; shopId?: number | string; shopName?: string; shopType?: number[] | number; productLink?: string };

/** Gọi Affiliate API. Chữ ký: SHA256(AppId + Timestamp + Payload + Secret), gửi trong header Authorization. */
async function affiliate<T>(query: string): Promise<T> {
  const s = getSettings();
  if (!s.shopee_aff_app_id || !s.shopee_aff_secret) throw new Error('Chưa có App ID / Secret của Shopee Affiliate trong Cài đặt');
  const payload = JSON.stringify({ query });
  const ts = Math.floor(Date.now() / 1000);
  const sig = createHash('sha256').update(`${s.shopee_aff_app_id}${ts}${payload}${s.shopee_aff_secret}`).digest('hex');
  const res = await fetch(AFF_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `SHA256 Credential=${s.shopee_aff_app_id}, Timestamp=${ts}, Signature=${sig}` },
    body: payload,
    signal: AbortSignal.timeout(60_000),
  });
  const data = (await res.json().catch(() => ({}))) as { data?: T; errors?: Array<{ message?: string }> };
  if (!res.ok || data.errors?.length) throw new Error(`Shopee Affiliate: ${data.errors?.[0]?.message ?? res.status}`);
  return data.data as T;
}

const NODE_FIELDS = 'itemId productName priceMin priceMax priceDiscountRate sales ratingStar imageUrl shopId shopName shopType productLink';
const toItem = (n: AffNode): ShopeeItem => ({
  item_id: n.itemId, shop_id: n.shopId, shop_name: n.shopName, name: n.productName, image: n.imageUrl,
  url: n.shopId && n.itemId ? `https://shopee.vn/product/${n.shopId}/${n.itemId}` : n.productLink,
  price: n.priceMin != null ? Number(n.priceMin) : null, price_max: n.priceMax != null ? Number(n.priceMax) : null,
  discount_pct: n.priceDiscountRate, sold: n.sales, rating: n.ratingStar,
  is_mall: Array.isArray(n.shopType) ? n.shopType.includes(1) : undefined,
});

/** sortType 2 = bán chạy nhất trước. */
async function productOffers(filter: string, limit: number): Promise<ShopeeItem[]> {
  const d = await affiliate<{ productOfferV2?: { nodes?: AffNode[] } }>(`{ productOfferV2(${filter}, sortType: 2, page: 1, limit: ${limit}) { nodes { ${NODE_FIELDS} } } }`);
  return (d.productOfferV2?.nodes ?? []).map(toItem);
}

/** Lấy sản phẩm bán chạy của shop đối thủ và hàng hot theo từ khoá, cho mọi workspace. Tác vụ nền hằng ngày. */
export async function collectAffiliate(): Promise<string> {
  if (!affiliateReady()) return 'Chưa có khoá Shopee Affiliate, bỏ qua.';
  const lines: string[] = [];
  const jobs = forEachWorkspace((w) => ({
    w: w.id,
    shops: all<{ competitor_id: number; name: string; ext_id: string | null; url: string | null }>(`SELECT ch.competitor_id, c.name, ch.ext_id, ch.url FROM channels ch JOIN competitors c ON c.id = ch.competitor_id
      WHERE ch.platform = 'shopee' AND ch.enabled = 1 AND c.archived = 0 AND c.is_demo = 0 AND c.workspace_id = @w`, { w: w.id }),
    keywords: shopeeKeywords(20).filter((k) => k.enabled).map((k) => k.keyword),
  }));
  for (const j of jobs) {
    for (const s of j.shops) {
      const shopId = s.ext_id || shopIdFromUrl(s.url);
      if (!shopId) { lines.push(`${s.name}: chưa biết shop ID (đợi Agent quét shop lần đầu)`); continue; }
      try {
        const items = await productOffers(`shopId: ${Number(shopId)}`, 50);
        const st = runInWorkspace(j.w, () => importShopee({ shopee_products: items }, 'shopee_aff', s.competitor_id));
        lines.push(`${s.name}: ${st.products} sản phẩm`);
      } catch (e) { lines.push(`${s.name}: lỗi ${(e as Error).message}`); }
    }
    for (const k of j.keywords) {
      try {
        const items = await productOffers(`keyword: ${JSON.stringify(k)}`, 20);
        runInWorkspace(j.w, () => importShopee({ shopee_search: [{ keyword: k, sort: 'aff_sales', items }] }, 'shopee_aff'));
        lines.push(`"${k}": ${items.length} sản phẩm bán chạy`);
      } catch (e) { lines.push(`"${k}": lỗi ${(e as Error).message}`); }
    }
  }
  return lines.join('\n') || 'Chưa có shop Shopee hay từ khoá nào.';
}

/** Kiểm tra khoá Affiliate: gọi thử một truy vấn nhỏ. */
export async function testAffiliate(): Promise<string> {
  const items = await productOffers('keyword: "serum"', 1);
  return items.length ? `Kết nối được. Ví dụ: ${items[0].name} · đã bán ${items[0].sold ?? '?'}` : 'Kết nối được nhưng không có kết quả.';
}
