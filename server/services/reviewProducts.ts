import { all, get } from '../db.ts';
import { storedReviews, sourceKey, suspectReviews, type ReviewRow } from './incidents.ts';
import { DIGITAL_TITLE } from './obs.ts';

/**
 * Khám phá sản phẩm từ tên sản phẩm trong review (docs/thiet-ke-nen-mong-ffm.md mục 20).
 * Tên trong review chứng minh sản phẩm TỪNG được bán, không chứng minh còn bán; số review không phải số đơn.
 */
export const REVIEW_PRODUCT_VERSION = 'review-product-1';

/** Dòng hàng chi tiết: [mã, nhóm hàng (PRODUCTS hoặc 'other'), tên hiển thị, mẫu]. Danh từ chính đứng cuối cụm nên lấy lần khớp kết thúc xa nhất trong đoạn đầu. */
const SUBTYPES: Array<[string, string, string, RegExp]> = [
  ['tumbler', 'drinkware', 'Tumbler', /\btumblers?\b/g], ['mug', 'drinkware', 'Mug', /\bmugs?\b/g], ['bottle', 'drinkware', 'Bình nước', /\bwater bottles?\b/g], ['cup', 'drinkware', 'Cốc, ly', /\b(?:sippy |wine |kids )?cups?\b|\bwine glass(?:es)?\b/g],
  ['ornament', 'ornament', 'Ornament', /\bornaments?\b/g], ['blanket', 'textile', 'Chăn', /\bblankets?\b|\bthrows?\b/g], ['pillow', 'textile', 'Gối', /\bpillows?\b|\bcushions?\b/g], ['towel', 'textile', 'Khăn', /\btowels?\b/g],
  ['stocking_holder', 'other', 'Giá treo tất Noel', /\bstocking holders?\b/g], ['stocking', 'other', 'Tất Noel', /\bstockings?\b/g],
  ['doormat', 'mat', 'Thảm cửa', /\bdoor ?mats?\b|\bwelcome mats?\b|\brugs?\b/g], ['keychain', 'acrylic', 'Móc khoá acrylic', /\bacrylic key(?:chain|ring)s?\b/g],
  ['plaque', 'acrylic', 'Plaque acrylic', /\b(?:acrylic|song|photo|music) plaques?\b/g], ['sign', 'sign', 'Biển tên', /\bsigns?\b|\bname plates?\b|\baddress plaques?\b|\bhouse numbers\b|\bgarden stakes?\b/g],
  ['pajamas', 'apparel', 'Đồ ngủ', /\bpajamas?\b|\bpyjamas?\b|\bpjs?\b/g], ['robe', 'apparel', 'Áo choàng', /\brobes?\b|\bdressing gowns?\b/g], ['sweater', 'apparel', 'Áo len', /\bsweaters?\b|\bjumpers?\b/g], ['shirt', 'apparel', 'Áo thun, hoodie', /\bt-?shirts?\b|\bhoodies?\b|\bsweatshirts?\b/g],
  ['jewelry_box', 'other', 'Hộp trang sức', /\bjewel(?:le)?ry (?:box|boxes|storage|organizers?)\b|\bjewellery box\b/g], ['necklace', 'jewelry', 'Dây chuyền', /\bnecklaces?\b/g], ['ring', 'jewelry', 'Nhẫn', /\brings?\b/g], ['earring', 'jewelry', 'Bông tai', /\bearrings?\b/g],
  ['bag', 'bag', 'Túi, ba lô', /\btote(?: bags?)?\b|\bbackpacks?\b|\bpencil (?:bag|case|pouch)(?:es|s)?\b|\bbags?\b/g], ['luggage_tag', 'other', 'Thẻ hành lý', /\bluggage tags?\b/g], ['pocket_knife', 'other', 'Dao bỏ túi', /\b(?:pocket |hunting )?kni(?:fe|ves)\b/g],
  ['board', 'other', 'Thớt, khay gỗ', /\b(?:cutting|charcuterie|serving|cheese) boards?\b/g], ['collar', 'pet', 'Vòng cổ thú cưng', /\bcollars?\b/g], ['decal', 'paper', 'Decal, sticker', /\bdecals?\b|\bstickers?\b/g], ['bookmark', 'paper', 'Bookmark', /\bbookmarks?\b/g],
  ['cookie_jar', 'other', 'Hũ bánh', /\bcookie jars?\b/g], ['vase', 'other', 'Bình hoa', /\bvases?\b/g], ['ammo_box', 'other', 'Hộp đạn', /\bammo box\b/g], ['tea_set', 'other', 'Bộ trà đồ chơi', /\btea set\b/g], ['grill_tools', 'other', 'Dụng cụ nướng', /\bgrill tools?\b/g],
  ['coaster', 'other', 'Lót ly', /\bcoasters?\b/g], ['snow_globe', 'other', 'Quả cầu tuyết', /\bsnow globes?\b/g], ['album', 'other', 'Album ảnh', /\bphoto albums?\b/g], ['cross', 'other', 'Thánh giá', /\b(?:wood )?cross\b/g], ['scratcher', 'other', 'Đồ gãi lưng', /\bback scratchers?\b/g],
  ['spoon', 'other', 'Thìa', /\bspoons?\b/g], ['cosmetic_case', 'other', 'Hộp son', /\blipstick case\b/g], ['cufflinks', 'jewelry', 'Khuy măng sét', /\bcufflinks?\b/g], ['garden_stone', 'other', 'Đá trang trí', /\bgarden stones?\b/g],
];
const THEMES: Array<[string, RegExp]> = [
  ['Thú cưng', /\bpets?\b|\bdogs?\b|\bcats?\b|doodle/], ['Tưởng niệm', /memorial|remembrance|in loving memory/], ['Giáng sinh', /christmas|xmas|holiday|\bnoel\b/], ['Cưới, phù dâu', /wedding|brid(?:e|al|esmaid)/],
  ['Ông bà, cha mẹ', /grand(?:ma|pa|parents?)|\bnana\b|\bpapa\b|\bmom\b|\bdad\b|father|mother/], ['Hoa tháng sinh', /birth ?flower/], ['Trẻ em', /\bkids?\b|toddler|\bbaby\b|nursery/], ['Halloween', /halloween/],
];
const lc = (s: unknown) => String(s ?? '').normalize('NFKC').toLowerCase().replace(/&#0?39;|[’`]/g, "'").replace(/\s+/g, ' ').trim();

export type TitleFacts = { kind: 'physical' | 'digital' | 'unknown'; subtype: string | null; label: string | null; group: string | null; capacity_oz: number | null; material: string | null; methods: string[]; personalized: boolean; themes: string[] };
/** Đọc một tên sản phẩm. Không đủ căn cứ thì kind = 'unknown', không đoán. */
export function readTitle(title: string | null | undefined): TitleFacts {
  const t = lc(title);
  const base = {
    capacity_oz: (() => { const m = [...t.matchAll(/(\d+(?:\.\d+)?)\s*oz\b/g)]; return m.length === 1 ? +m[0][1] : null; })(),
    material: t.match(/stainless steel|\bacrylic\b|\bceramic\b|\bleather\b|\bvelvet\b|\bwood(?:en)?\b|\bmetal\b|\bcoir\b|\bvinyl\b/)?.[0].replace('wooden', 'wood') ?? null,
    methods: [['Khắc', /engrav/], ['Thêu', /embroider/], ['Sublimation', /sublimat/], ['Thêu nổi', /3d puff/]].filter(([, re]) => (re as RegExp).test(t)).map(([k]) => k as string),
    personalized: /personali[sz]ed|\bcustom(?:i[sz]ed)?\b|monogram|with name/.test(t),
    themes: THEMES.filter(([, re]) => re.test(t)).map(([k]) => k),
  };
  // File số xét trước: chữ "tumbler" trong "Tumbler Wrap PNG" là mục đích dùng của file.
  if (DIGITAL_TITLE.test(t) || /\bsublimation\b.*\b(?:wrap|bundle)\b/.test(t)) return { kind: 'digital', subtype: null, label: null, group: 'digital', ...base };
  // Seller nhồi từ khoá sau dấu phẩy / gạch: đi từng đoạn, đoạn đầu tiên có danh từ sản phẩm là đoạn quyết định.
  for (const part of t.split(/,|–|—|\||\s-\s?/)) {
    // "Knife for Husband", "Sign with Wedding Date": sau for/with/of/by là người nhận hoặc phụ kiện, chỉ xét khi phần trước không có danh từ sản phẩm.
    const head = part.split(/\b(?:for|with|of|by)\b/)[0];
    const seg = SUBTYPES.some((s) => head.search(s[3]) >= 0) ? head : part;
    let best: { end: number; len: number; s: (typeof SUBTYPES)[number] } | null = null;
    for (const s of SUBTYPES) for (const m of seg.matchAll(s[3])) { const end = m.index! + m[0].length; if (!best || end > best.end || (end === best.end && m[0].length > best.len)) best = { end, len: m[0].length, s }; }
    if (best) return { kind: 'physical', subtype: best.s[0], label: best.s[2], group: best.s[1], ...base };
  }
  return { kind: 'unknown', subtype: null, label: null, group: null, ...base };
}

export type SampleKind = 'latest' | 'low_rating_only';
export type ProductGroupRow = { subtype: string; label: string; group: string; reviews: number; independent: number; titles: number; listing_read: number; matched_listing: number; first: string | null; last: string | null; capacity: number[]; themes: string[]; examples: Array<{ review_id: number; title: string }>; status: 'listing_read' | 'seen_in_reviews_only' };
export type SellerProfile = {
  shop_id: number; shop: string; total: number; suspect: number; digital: number; unclassified: number; usable: number; sample: Partial<Record<SampleKind, { n: number; from: string | null; to: string | null }>>;
  mix_allowed: boolean; mix_note: string; groups: ProductGroupRow[];
};

/** Mẫu chỉ toàn review ≤ 3 sao là mẫu tìm lỗi: không dùng để đo cơ cấu sản phẩm. */
const sampleOf = (r: ReviewRow): SampleKind => (r.src === 'data' ? 'low_rating_only' : 'latest');

/** Hồ sơ nhóm hàng của một seller, dựng từ review đã có + listing đã đọc. */
export function sellerProfile(shopId: number): SellerProfile {
  const rows = storedReviews(shopId), sus = suspectReviews(rows);
  const listings = all<{ id: number; title: string | null }>('SELECT id, title FROM lead_listings WHERE shop_id = @s', { s: shopId }).map((l) => ({ ...l, f: readTitle(l.title) }));
  const ok = rows.filter((r) => !sus.has(r.id)).map((r) => ({ r, f: readTitle(r.item) }));
  const sample: SellerProfile['sample'] = {};
  for (const { r } of ok) { const k = sampleOf(r), d = r.reviewed_at?.slice(0, 10) ?? null, s = (sample[k] ??= { n: 0, from: d, to: d }); s.n++; if (d && (!s.from || d < s.from)) s.from = d; if (d && (!s.to || d > s.to)) s.to = d; }
  const phys = ok.filter((x) => x.f.kind === 'physical');
  const groups: ProductGroupRow[] = [...new Set(phys.map((x) => x.f.subtype!))].map((st) => {
    const xs = phys.filter((x) => x.f.subtype === st), titles = [...new Set(xs.map((x) => lc(x.r.item)))], ds = xs.map((x) => x.r.reviewed_at?.slice(0, 10)).filter((d): d is string => !!d).sort();
    const read = listings.filter((l) => l.f.kind === 'physical' && l.f.subtype === st);
    return { subtype: st, label: xs[0].f.label!, group: xs[0].f.group!, reviews: xs.length, independent: new Set(xs.map((x) => sourceKey(x.r))).size, titles: titles.length, listing_read: read.length,
      // Chỉ nối review với listing khi trùng tên và chỉ có đúng một listing mang tên đó.
      matched_listing: xs.filter((x) => listings.filter((l) => lc(l.title) === lc(x.r.item)).length === 1).length,
      first: ds[0] ?? null, last: ds.at(-1) ?? null, capacity: [...new Set(xs.map((x) => x.f.capacity_oz).filter((c): c is number => c != null))], themes: [...new Set(xs.flatMap((x) => x.f.themes))],
      examples: xs.slice(0, 2).map((x) => ({ review_id: x.r.id, title: String(x.r.item).slice(0, 120) })), status: (read.length ? 'listing_read' : 'seen_in_reviews_only') as ProductGroupRow['status'] };
  }).sort((a, b) => b.independent - a.independent || a.subtype.localeCompare(b.subtype));
  const low = sample.low_rating_only?.n ?? 0, latest = sample.latest?.n ?? 0;
  const days = sample.latest?.from && sample.latest.to ? Math.round((Date.parse(sample.latest.to) - Date.parse(sample.latest.from)) / 864e5) + 1 : 0;
  const mix = latest >= 30 && days >= 14;
  return { shop_id: shopId, shop: get<{ n: string }>('SELECT name n FROM lead_shops WHERE id = @s', { s: shopId })?.n ?? '?', total: rows.length, suspect: sus.size, digital: ok.filter((x) => x.f.kind === 'digital').length,
    unclassified: ok.filter((x) => x.f.kind === 'unknown').length, usable: phys.length, sample, mix_allowed: mix,
    mix_note: mix ? `${latest} review liên tục trong ${days} ngày` : low && !latest ? 'Mẫu chỉ gồm review 1–3 sao: dùng để tìm lỗi, không đo cơ cấu sản phẩm' : latest ? `Mẫu mới nhất chỉ có ${latest} review trong ${days} ngày: chưa đủ để đo cơ cấu hay xu hướng` : 'Không còn review nào dùng được', groups };
}

export type ReadTarget = { shop_id: number; shop: string; subtype: string; label: string; group: string; independent: number; titles: number; last: string | null; reason: string; example: string };
/** Listing nên đọc tiếp: nhóm nhà fulfillment có làm, có review độc lập, chưa đọc listing nào. Nhiều nguồn độc lập và mới hơn đứng trước. */
export function readQueue(shopIds: number[], clientGroups: string[], limit = 10): ReadTarget[] {
  return shopIds.map(sellerProfile).flatMap((p) => p.groups.filter((g) => g.status === 'seen_in_reviews_only' && clientGroups.includes(g.group)).map((g) => ({
    shop_id: p.shop_id, shop: p.shop, subtype: g.subtype, label: g.label, group: g.group, independent: g.independent, titles: g.titles, last: g.last,
    reason: `${g.independent} nguồn review độc lập, gần nhất ${g.last ?? '?'}, chưa đọc listing nào.${p.sample.latest ? '' : ' Mẫu chỉ gồm review 1–3 sao.'} Từng xuất hiện trong review, chưa xác nhận còn bán.`, example: g.examples[0].title,
  }))).sort((a, b) => b.independent - a.independent || String(b.last).localeCompare(String(a.last))).slice(0, limit);
}
