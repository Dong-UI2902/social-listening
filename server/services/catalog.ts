import { all, get, run } from '../db.ts';
import { addObs, reviseObs } from './obs.ts';

/**
 * Nạp catalog xưởng (bootstrap, docs/thiet-ke-nen-mong-ffm.md mục 7.2a).
 * - Tách sản phẩm / biến thể / phụ kiện: phụ kiện (dây, hộp) không bao giờ thành chất liệu chính.
 * - Ornament acrylic và ceramic là hai dòng khác nhau: chất liệu là trường cứng, so khớp không được nhập chung.
 * - Mỗi thông số: URL, câu trích, ngày thu thập, giá trị gốc, giá trị chuẩn hoá. Câu trích không chứa giá trị → loại.
 */
export const CATALOG_VERSION = 'catalog-1';

type InSpec = { field?: string; applies_to?: string; raw?: string; value?: unknown; unit?: string | null; qualifier?: string | null; approx?: boolean; negated?: boolean; quote?: string; url?: string; note?: string };
type InProduct = { product_type?: string; name?: string; url?: string; provider?: string | null; variants?: Array<{ name?: string; note?: string }>; accessories?: Array<{ name?: string; quote?: string; url?: string }>; specs?: InSpec[] };
export type CatalogFile = { collected_at?: string; method_note?: string; suppliers?: Array<{ supplier?: string; pages_checked?: Array<{ url?: string; status?: string; note?: string }>; products?: InProduct[]; not_found?: unknown[] }> };

/** Tên trường của người thu thập → trường chuẩn (mục 5.2). */
const FIELD_MAP: Record<string, string> = {
  width_height: 'size', diameter: 'size', diameter_or_size: 'size', width: 'size', height: 'size', size: 'size',
  material: 'material', material_finish: 'material', thickness: 'thickness', shape: 'shape', print_sides: 'print_sides', print_method: 'print_method',
  finish: 'finish', hanger: 'hanger', packaging: 'packaging', base_price: 'base_price', production_time: 'production_time', sku_or_code: 'ext_code',
  min_order: 'moq', minimum_order: 'moq', ships_from: 'ships_from', origin: 'ships_from', measurement_tolerance: 'tolerance', protective_film: 'protective_film', weight: 'weight',
};
const MATERIAL_WORDS: Array<[string, RegExp]> = [['acrylic', /acrylic|plexi/], ['ceramic', /ceramic|porcelain/], ['wood', /wood|mdf/], ['metal', /metal|alumin|steel/], ['glass', /glass/]];
const lc = (s: unknown) => String(s ?? '').normalize('NFKC').toLowerCase().replace(/[“”″]/g, '"').replace(/[‘’′]/g, "'").replace(/\s+/g, ' ').trim();

/** Chuẩn hoá giá trị: số mm / ngày / USD, hoặc nhãn. */
function normalize(field: string, s: InSpec): { num: number | null; text: string | null; unit: string | null } {
  const raw = lc(s.raw);
  if (field === 'material') return { num: null, text: MATERIAL_WORDS.find(([, re]) => re.test(raw))?.[0] ?? raw.slice(0, 40), unit: null };
  if (field === 'print_sides') {
    if (/\b(1|one|single)[- ]?(?:sided)?\b.*\b(2|two|double)\b/.test(raw) || /\b(?:single|one)[- ]sided or (?:double|two)/.test(raw)) return { num: null, text: 'one_or_two', unit: 'sides' };
    if (/front (?:side )?only|back (?:side )?(?:is |remains )?(?:blank|non-printed)/.test(raw)) return { num: 1, text: 'one', unit: 'sides' };
    return /\b(2|two|double|both)\b/.test(raw) ? { num: 2, text: 'two', unit: 'sides' } : /\b(1|one|single)\b/.test(raw) ? { num: 1, text: 'one', unit: 'sides' } : { num: null, text: raw, unit: null };
  }
  if (field === 'print_method') {
    const m = ['uv', 'sublimation', 'dtf', 'dtg', 'engrav', 'laser'].filter((k) => raw.includes(k));
    return { num: null, text: m.length ? m.join('+') : raw.slice(0, 40), unit: null };
  }
  if (field === 'thickness' || field === 'size') {
    // "4 × 3 in ~ 10.16 × 7.62 cm" là một cỡ ghi hai đơn vị: chỉ lấy vế đầu, số không kèm đơn vị dùng đơn vị của chính vế đó.
    const seg = raw.split(/~|≈|\(/).find((x) => /\d/.test(x) && /mm|cm|in|"/.test(x)) ?? raw;
    const nums = [...seg.matchAll(/(\d+(?:\.\d+)?)\s*(mm|cm|in(?:ch(?:es)?)?|")?/g)].filter((m) => m[1]);
    const unitOf = (u?: string) => (!u ? (/mm/.test(seg) ? 1 : /cm/.test(seg) ? 10 : /in|"/.test(seg) ? 25.4 : null) : u === 'mm' ? 1 : u === 'cm' ? 10 : 25.4);
    const vals = nums.map((m) => { const k = unitOf(m[2]); return k ? +(+m[1] * k).toFixed(2) : null; }).filter((x): x is number => x != null);
    if (!vals.length) return { num: null, text: raw, unit: null };
    if (field === 'thickness') return { num: vals[0], text: vals.length > 1 ? vals.join('/') : null, unit: 'mm' };
    // Kích thước: một cặp W×H, hoặc danh sách cỡ (biến thể).
    if (/x|×/.test(seg) && vals.length === 2) return { num: null, text: `${vals[0]}x${vals[1]}`, unit: 'mm' };
    return { num: vals.length === 1 ? vals[0] : null, text: vals.length > 1 ? vals.join('|') : null, unit: 'mm' };
  }
  if (field === 'production_time') {
    const m = raw.match(/(\d+(?:\.\d+)?)\s*(?:-|–|to)?\s*(\d+(?:\.\d+)?)?\s*(h(?:ours?)?|business days?|days?)/);
    if (!m) return { num: null, text: raw, unit: null };
    const k = /^h/.test(m[3]) ? 1 / 24 : 1;
    return { num: +(+m[1] * k).toFixed(2), text: m[2] ? `${+(+m[1] * k).toFixed(2)}-${+(+m[2] * k).toFixed(2)}` : null, unit: 'days' };
  }
  if (field === 'base_price') { const m = raw.match(/(\d+(?:\.\d+)?)/); return { num: m ? +m[1] : null, text: null, unit: 'USD' }; }
  if (field === 'shape') {
    const sh = ['round', 'circle', 'heart', 'star', 'snowflake', 'oval', 'square', 'rectangle', 'tree', 'bell', 'medallion', 'custom'].filter((k) => raw.includes(k) && !(k === 'custom' && /fixed|not custom/.test(raw))).map((k) => (k === 'circle' ? 'round' : k));
    return { num: null, text: sh.length ? [...new Set(sh)].sort().join('+') : null, unit: null };
  }
  if (field === 'finish') { const m = raw.match(/semi-?gloss|gloss|matte|satin/); return { num: null, text: m ? m[0].replace(/^gloss$/, 'glossy').replace(/semi-?gloss/, 'semi_gloss') : null, unit: null }; }
  if (field === 'hanger' || field === 'packaging') return { num: null, text: raw.slice(0, 60), unit: null };
  return { num: typeof s.value === 'number' ? s.value : null, text: raw.slice(0, 60), unit: s.unit ?? null };
}

export type CatalogStats = { repaired?: number; suppliers: number; products: number; specs: number; rejected: Array<{ supplier: string; product: string; field: string; reason: string }>; blocked_pages: Array<{ supplier: string; url: string; status: string }>; by_supplier: Record<string, { products: number; specs: number; fields: string[] }> };

/** Nạp một file catalog vào workspace (idempotent: chạy lại không thêm dòng). */
export function importCatalog(data: CatalogFile, wsId: number): CatalogStats {
  const st: CatalogStats = { suppliers: 0, products: 0, specs: 0, rejected: [], blocked_pages: [], by_supplier: {} };
  const seen = data.collected_at ?? null;
  for (const s of data.suppliers ?? []) {
    const sup = get<{ id: number }>('SELECT id FROM ffm_suppliers WHERE lower(name) = lower(@n) AND (workspace_id IS NULL OR workspace_id = @w)', { n: s.supplier ?? '', w: wsId });
    if (!sup) continue;
    st.suppliers++;
    const bucket = (st.by_supplier[s.supplier!] ??= { products: 0, specs: 0, fields: [] });
    for (const p of s.pages_checked ?? []) if (p.status && p.status !== 'ok') st.blocked_pages.push({ supplier: s.supplier!, url: p.url ?? '', status: p.status });
    for (const p of s.products ?? []) {
      if (!p.name) continue;
      // Dòng hàng theo chất liệu: lấy từ tên sản phẩm của xưởng (có nguyên văn), không đoán.
      const family = p.product_type === 'ceramic_ornament' ? 'ceramic' : p.product_type === 'acrylic_ornament' ? 'acrylic' : null;
      const combo = /combo|\+| with acrylic|money holder|layer/i.test(p.name);
      const code = (p.specs ?? []).find((x) => x.field === 'sku_or_code')?.raw ?? null;
      run(`INSERT INTO ffm_supplier_products(workspace_id, supplier_id, product_type, name, ext_code, catalog_url, catalog_seen_at)
        VALUES (@w, @s, 'ornament', @n, @c, @u, @d) ON CONFLICT(workspace_id, supplier_id, product_type, name) DO UPDATE SET ext_code = excluded.ext_code, catalog_url = excluded.catalog_url, catalog_seen_at = excluded.catalog_seen_at`,
        { w: wsId, s: sup.id, n: `${p.name}${p.provider ? ` · ${p.provider}` : ''}`.slice(0, 200), c: code, u: p.url ?? null, d: seen });
      const pid = get<{ id: number }>("SELECT id FROM ffm_supplier_products WHERE workspace_id = @w AND supplier_id = @s AND product_type = 'ornament' AND name = @n",
        { w: wsId, s: sup.id, n: `${p.name}${p.provider ? ` · ${p.provider}` : ''}`.slice(0, 200) })!.id;
      st.products++; bucket.products++;
      const add = (field: string, s2: InSpec, scope: string, method: 'source' | 'human' = 'source') => {
        const quote = String(s2.quote ?? '').trim();
        const raw = String(s2.raw ?? '').trim();
        if (!quote || !s2.url) { st.rejected.push({ supplier: s.supplier!, product: p.name!, field, reason: 'thiếu câu trích hoặc URL' }); return; }
        // Giá trị phải nằm trong câu trích (cho phép khác khoảng trắng / hoa thường).
        const rawCore = lc(raw).replace(/[^a-z0-9.]/g, '');
        let n = normalize(field, s2);
        let paraphrased = false;
        if (rawCore && !lc(quote).replace(/[^a-z0-9.]/g, '').includes(rawCore.slice(0, 24))) {
          // Người thu thập diễn giải giá trị: chỉ nhận khi chính câu trích, chuẩn hoá ra, cho cùng giá trị.
          const fromQuote = normalize(field, { ...s2, raw: quote });
          const key = (x: typeof n) => (x.num != null ? String(x.num) : x.text);
          if (key(n) == null || key(n) !== key(fromQuote) || (n.num == null && field !== 'print_sides' && field !== 'shape' && field !== 'finish' && field !== 'material' && field !== 'print_method')) {
            st.rejected.push({ supplier: s.supplier!, product: p.name!, field, reason: 'giá trị không nằm trong câu trích' }); return;
          }
          n = fromQuote; paraphrased = true;
        }
        const r = addObs({
          workspace_id: wsId, entity_type: 'supplier_product', entity_id: pid, signal: `spec.${field}`, raw_value: raw || quote.slice(0, 80), value_num: n.num, value_text: n.text, unit: n.unit,
          qualifier: s2.qualifier ?? null, observed_at: seen, source_type: 'supplier_catalog_web', source_url: s2.url, evidence_text: quote.slice(0, 400),
          locator: scope, source_group: `catalog:${new URL(s2.url).hostname}`, method, rule_version: CATALOG_VERSION, value_status: s2.negated ? 'negated' : 'observed',
          context: { section: scope, variant: scope.startsWith('variant:') ? scope.slice(8) : null, read_at: seen, ...(s2.approx ? { approx: true } : {}), ...(s2.note ? { note: String(s2.note).slice(0, 200) } : {}), ...(paraphrased ? { paraphrased: true } : {}) } as never,
        });
        if (r?.created) { st.specs++; bucket.specs++; if (!bucket.fields.includes(field)) bucket.fields.push(field); }
      };
      for (const x0 of p.specs ?? []) {
        const x: InSpec = typeof x0.negated === 'string' && /^https?:\/\//.test(String(x0.quote)) && !x0.url
          ? { ...x0, quote: x0.negated as unknown as string, url: x0.quote, negated: false, qualifier: null, note: [x0.note, 'cột lệch trong file thu thập: đã đặt lại câu trích/URL'].filter(Boolean).join('; ') } : x0;
        if (x !== x0) st.repaired = (st.repaired ?? 0) + 1;
        const field = FIELD_MAP[String(x.field)] ?? null;
        if (!field) { st.rejected.push({ supplier: s.supplier!, product: p.name!, field: String(x.field), reason: 'trường ngoài bảng chuẩn' }); continue; }
        if (field === 'ext_code') continue;
        const scope = !x.applies_to || x.applies_to === 'product' ? 'product' : x.applies_to;
        // Thông số của phụ kiện chỉ được là phụ kiện (dây treo, bao bì), không phải chất liệu/kích thước chính.
        if (scope.startsWith('accessory:') && !['hanger', 'packaging'].includes(field)) { st.rejected.push({ supplier: s.supplier!, product: p.name!, field, reason: 'thông số của phụ kiện, không phải phôi' }); continue; }
        // Chất liệu ghi kèm độ hoàn thiện ("glossy ceramic"): tách hai trường.
        if (x.field === 'material_finish') { add('material', x, scope); if (/gloss|matte|satin/i.test(String(x.raw))) add('finish', { ...x, raw: String(x.raw).match(/gloss\w*|matte|satin/i)![0] }, scope); continue; }
        add(field, x, scope);
      }
      for (const a of p.accessories ?? []) if (a.name && a.quote && a.url) add('hanger', { raw: a.name, quote: a.quote, url: a.url }, `accessory:${a.name}`);
      // Chất liệu từ tên sản phẩm khi trang không ghi riêng (tên là nguyên văn trên trang).
      if (family && !(p.specs ?? []).some((x) => /^material/.test(String(x.field))) && p.url)
        add('material', { raw: family, quote: p.name, url: p.url, note: 'lấy từ tên sản phẩm' }, 'product');
      if (combo) run("UPDATE ffm_supplier_products SET status = 'combo' WHERE id = @id", { id: pid });
    }
  }
  return st;
}

/** Chuẩn hoá lại thông số đã nạp khi luật chuẩn hoá đổi: chỉ ghi bản sửa cho dòng có giá trị khác, giữ bản cũ. */
export function renormalizeCatalog(version: string): Array<{ id: number; field: string; raw: string; before: string; after: string }> {
  const out: ReturnType<typeof renormalizeCatalog> = [];
  for (const o of all<{ id: number; signal: string; raw_value: string; value_num: number | null; value_text: string | null; unit: string | null; context: string | null }>(
    "SELECT id, signal, raw_value, value_num, value_text, unit, context FROM lead_obs_active WHERE entity_type = 'supplier_product' AND signal IN ('spec.size', 'spec.thickness', 'spec.shape')")) {
    const field = o.signal.slice(5), n = normalize(field, { raw: o.raw_value, unit: o.unit });
    const show = (a: number | null, b: string | null) => b ?? (a != null ? String(a) : '—');
    if (show(n.num, n.text) === show(o.value_num, o.value_text)) continue;
    if (reviseObs(o.id, version, 'sửa luật chuẩn hoá đơn vị / hình dạng', { value_num: n.num, value_text: n.text })) out.push({ id: o.id, field, raw: o.raw_value, before: show(o.value_num, o.value_text), after: show(n.num, n.text) });
  }
  return out;
}

export type MatrixCell = { values: string[]; products: number };
export type CatalogMatrix = {
  family: string; suppliers: string[]; fields: Array<{ field: string; by_supplier: Record<string, MatrixCell | null>; distinct: number; have: number; verdict: 'giống nhau' | 'khác nhau' | 'một xưởng' | 'chưa có' }>;
};

/** Ma trận so sánh theo dòng chất liệu (acrylic riêng, ceramic riêng). Chỉ sản phẩm đơn (bỏ combo). */
export function catalogMatrix(wsId: number, family: 'acrylic' | 'ceramic', suppliers: string[]): CatalogMatrix {
  const rows = all<{ supplier: string; pid: number; signal: string; value_text: string | null; value_num: number | null; unit: string | null; locator: string | null }>(`
    SELECT s.name supplier, p.id pid, o.signal, o.value_text, o.value_num, o.unit, o.locator
    FROM ffm_supplier_products p JOIN ffm_suppliers s ON s.id = p.supplier_id JOIN lead_obs_active o ON o.entity_type = 'supplier_product' AND o.entity_id = p.id
    WHERE p.workspace_id = @w AND p.status = 'active' AND o.value_status = 'observed'
      AND p.id IN (SELECT entity_id FROM lead_obs_active WHERE entity_type = 'supplier_product' AND signal = 'spec.material' AND value_text = @f)`, { w: wsId, f: family });
  const fields = ['material', 'shape', 'size', 'thickness', 'print_sides', 'print_method', 'finish', 'hanger', 'packaging', 'production_time', 'base_price', 'ships_from', 'weight'];
  const out: CatalogMatrix = { family, suppliers, fields: [] };
  for (const f of fields) {
    const by: Record<string, MatrixCell | null> = {};
    for (const s of suppliers) {
      const rs = rows.filter((r) => r.supplier === s && r.signal === `spec.${f}`);
      if (!rs.length) { by[s] = null; continue; }
      const vals = [...new Set(rs.map((r) => (r.value_text ?? (r.value_num != null ? `${r.value_num}${r.unit ? ' ' + r.unit : ''}` : null))).filter((v): v is string => !!v))];
      if (!vals.length) { by[s] = null; continue; }
      by[s] = { values: vals.slice(0, 6), products: new Set(rs.map((r) => r.pid)).size };
    }
    const have = Object.values(by).filter(Boolean).length;
    const distinct = new Set(Object.values(by).filter(Boolean).map((c) => c!.values.slice().sort().join('|'))).size;
    out.fields.push({ field: f, by_supplier: by, distinct, have, verdict: have === 0 ? 'chưa có' : have === 1 ? 'một xưởng' : distinct === 1 ? 'giống nhau' : 'khác nhau' });
  }
  return out;
}
