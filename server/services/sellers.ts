import { all, get, run, tx } from '../db.ts';
import { parseJson } from '../util.ts';
import { ws } from './workspace.ts';
import { dual, endLinks, setLink } from './obs.ts';

/**
 * Gộp shop theo seller: một seller thường chạy nhiều shop, xưởng nhận đơn của cả seller.
 * Tool chỉ GỢI Ý gộp khi có dấu vết chung; Sales bấm xác nhận.
 */

const SOCIAL = /(?:^|\.)(?:instagram|facebook|fb|tiktok|pinterest|youtube|twitter|x|threads|linktr|linkedin)\.(?:com|ee|me)$/;
const FREE_MAIL = new Set(['gmail.com', 'yahoo.com', 'hotmail.com', 'outlook.com', 'icloud.com', 'aol.com', 'live.com', 'msn.com', 'protonmail.com', 'proton.me', 'yandex.com', 'mail.com', 'gmx.com']);
const PLATFORM_HOST = /(?:^|\.)(?:etsy|amazon|shopify|myshopify|ebay|redbubble|teespring|spreadconnect|printify|printful|gelato|wix|wordpress|blogspot|google|bit|tinyurl|beacons|linktree)\.[a-z.]+$/;

function linkKeys(url: string): Array<{ key: string; why: string }> {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
    if (SOCIAL.test(host)) {
      const handle = u.pathname.split('/').filter(Boolean)[0]?.toLowerCase().replace(/^@/, '');
      if (!handle || ['p', 'reel', 'pages', 'groups', 'share', 'profile.php', 'watch'].includes(handle)) return [];
      return [{ key: `social:${host.split('.')[0]}:${handle}`, why: `cùng tài khoản ${host.split('.')[0]} @${handle}` }];
    }
    if (PLATFORM_HOST.test(host)) return [];
    return [{ key: `site:${host}`, why: `cùng website ${host}` }];
  } catch { return []; }
}
const plain = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

type ShopLite = { id: number; name: string | null; owner_name: string | null; links: string | null; contact_email: string | null; seller_id: number | null };

/** Nhóm shop có dấu vết chung mà chưa cùng một seller. */
export function suggestSellers(): Array<{ shop_ids: number[]; shops: string[]; reasons: string[]; seller_id: number | null }> {
  const shops = all<ShopLite>("SELECT id, name, owner_name, links, contact_email, seller_id FROM lead_shops WHERE workspace_id = @w AND platform = 'etsy'", { w: ws() });
  const byKey = new Map<string, { why: string; ids: Set<number> }>();
  const put = (key: string, why: string, id: number) => { const c = byKey.get(key) ?? { why, ids: new Set<number>() }; c.ids.add(id); byKey.set(key, c); };
  for (const s of shops) {
    for (const l of parseJson<string[]>(s.links, [])) for (const k of linkKeys(l)) put(k.key, k.why, s.id);
    const dom = s.contact_email?.split('@')[1]?.toLowerCase().trim();
    if (dom && !FREE_MAIL.has(dom)) put(`mail:${dom}`, `cùng tên miền email @${dom}`, s.id);
    const owner = s.owner_name ? plain(s.owner_name) : '';
    // Tên 1 từ (Jane, Anna) quá phổ biến: chỉ gợi ý khi tên có từ 2 từ.
    if (owner.split(' ').length >= 2 && owner.length >= 6) put(`owner:${owner}`, `cùng tên chủ shop "${s.owner_name}"`, s.id);
  }
  // Gộp các nhóm chồng nhau (union-find).
  const parent = new Map<number, number>();
  const find = (x: number): number => { const p = parent.get(x) ?? x; if (p === x) return x; const r = find(p); parent.set(x, r); return r; };
  const reasons = new Map<number, Set<string>>();
  for (const { why, ids } of byKey.values()) {
    if (ids.size < 2) continue;
    const arr = [...ids];
    for (const id of arr.slice(1)) parent.set(find(id), find(arr[0]));
    for (const id of arr) reasons.set(id, (reasons.get(id) ?? new Set()).add(why));
  }
  const groups = new Map<number, number[]>();
  for (const id of reasons.keys()) groups.set(find(id), [...(groups.get(find(id)) ?? []), id]);
  const byId = new Map(shops.map((s) => [s.id, s]));
  const out: Array<{ shop_ids: number[]; shops: string[]; reasons: string[]; seller_id: number | null }> = [];
  for (const ids of groups.values()) {
    const sellerIds = new Set(ids.map((id) => byId.get(id)!.seller_id));
    // Đã cùng một seller thì không gợi ý nữa.
    if (sellerIds.size === 1 && [...sellerIds][0] != null) continue;
    const existing = [...sellerIds].find((x) => x != null) ?? null;
    out.push({
      shop_ids: ids.sort((a, b) => a - b), shops: ids.map((id) => byId.get(id)!.name ?? `#${id}`),
      reasons: [...new Set(ids.flatMap((id) => [...(reasons.get(id) ?? [])]))].slice(0, 4), seller_id: existing,
    });
  }
  return out;
}

export function listSellers() {
  return all<{ id: number; name: string; note: string | null; shops: number }>(
    'SELECT s.id, s.name, s.note, (SELECT COUNT(*) FROM lead_shops x WHERE x.seller_id = s.id) shops FROM lead_sellers s WHERE s.workspace_id = @w ORDER BY s.name', { w: ws() });
}

const bad = (msg: string, status = 400) => Object.assign(new Error(msg), { status });

/** Tạo seller mới (hoặc thêm vào seller có sẵn) cho các shop. */
export function groupShops(input: { name?: unknown; shop_ids?: unknown; seller_id?: unknown }): number {
  const ids = (Array.isArray(input.shop_ids) ? input.shop_ids : []).map(Number).filter((x) => Number.isInteger(x) && x > 0);
  if (!ids.length) throw bad('Chọn ít nhất một shop.');
  const own = all<{ id: number }>(`SELECT id FROM lead_shops WHERE workspace_id = @w AND id IN (${ids.join(',')})`, { w: ws() }).map((x) => x.id);
  if (own.length !== new Set(ids).size) throw bad('Có shop không thuộc workspace này.', 404);
  return tx(() => {
    let sid = Number(input.seller_id) || 0;
    if (sid) {
      if (!get('SELECT id FROM lead_sellers WHERE id = @id AND workspace_id = @w', { id: sid, w: ws() })) throw bad('Không có seller này', 404);
    } else {
      const name = String(input.name ?? '').trim().slice(0, 120);
      if (!name) throw bad('Đặt tên seller.');
      sid = Number(run('INSERT INTO lead_sellers(workspace_id, name) VALUES (@w, @n)', { w: ws(), n: name }).lastInsertRowid);
    }
    run(`UPDATE lead_shops SET seller_id = @s WHERE workspace_id = @w AND id IN (${own.join(',')})`, { s: sid, w: ws() });
    // Nền móng: Sales gộp = người xác nhận quan hệ shop → seller (giữ lịch sử, quan hệ cũ chuyển 'superseded').
    for (const id of own) dual('seller link', () => setLink({ workspace_id: ws(), a_type: 'shop', a_id: id, rel: 'member_of', b_type: 'seller', b_id: sid, status: 'confirmed', by: 'sales' }));
    cleanup();
    return sid;
  });
}

export function setShopSeller(shopId: number, sellerId: number | null): void {
  if (!get('SELECT id FROM lead_shops WHERE id = @id AND workspace_id = @w', { id: shopId, w: ws() })) throw bad('Không có shop này', 404);
  if (sellerId && !get('SELECT id FROM lead_sellers WHERE id = @id AND workspace_id = @w', { id: sellerId, w: ws() })) throw bad('Không có seller này', 404);
  run('UPDATE lead_shops SET seller_id = @s WHERE id = @id', { s: sellerId || null, id: shopId });
  dual('seller link', () => sellerId
    ? setLink({ workspace_id: ws(), a_type: 'shop', a_id: shopId, rel: 'member_of', b_type: 'seller', b_id: sellerId, status: 'confirmed', by: 'sales' })
    : endLinks(ws(), 'shop', shopId, 'member_of', 'sales'));
  cleanup();
}

export function renameSeller(id: number, name: unknown, note?: unknown): void {
  const n = String(name ?? '').trim().slice(0, 120);
  if (!n) throw bad('Đặt tên seller.');
  const r = run('UPDATE lead_sellers SET name = @n, note = COALESCE(@note, note) WHERE id = @id AND workspace_id = @w',
    { n, note: note === undefined ? null : String(note).slice(0, 1000), id, w: ws() });
  if (!r.changes) throw bad('Không có seller này', 404);
}

export function deleteSeller(id: number): void {
  if (!get('SELECT id FROM lead_sellers WHERE id = @id AND workspace_id = @w', { id, w: ws() })) throw bad('Không có seller này', 404);
  tx(() => {
    for (const s of all<{ id: number }>('SELECT id FROM lead_shops WHERE seller_id = @id AND workspace_id = @w', { id, w: ws() })) dual('seller link', () => endLinks(ws(), 'shop', s.id, 'member_of', 'sales'));
    run('UPDATE lead_shops SET seller_id = NULL WHERE seller_id = @id AND workspace_id = @w', { id, w: ws() });
    run('DELETE FROM lead_sellers WHERE id = @id', { id });
  });
}

/** Seller không còn shop nào thì xoá. */
function cleanup(): void {
  run('DELETE FROM lead_sellers WHERE workspace_id = @w AND id NOT IN (SELECT seller_id FROM lead_shops WHERE seller_id IS NOT NULL)', { w: ws() });
}
