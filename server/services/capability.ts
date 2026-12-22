import { all, run } from '../db.ts';
import { parseJson } from '../util.ts';
import { INCIDENT_LABEL, type IncidentType } from './incidents.ts';

/**
 * Năng lực của nhà fulfillment: sản phẩm (SKU) + vận hành (chính sách từng loại sự cố) + thương mại (giá, nơi gửi, hiệu lực).
 * docs/thiet-ke-nen-mong-ffm.md mục 20. Mỗi khách (client_key) và mỗi loại dữ liệu (data_kind) là một kho riêng, không trộn:
 *   real = khách thật cung cấp · test = catalog xưởng khác đóng vai khách để thử · demo = số liệu giả lập.
 */
export type DataKind = 'real' | 'test' | 'demo';
export type EvidenceStatus = 'verified' | 'unverified_quote' | 'client_stated' | 'simulated';
export type Ev = { source: string; url?: string | null; quote?: string | null; read_at?: string | null; status: EvidenceStatus; scope?: string | null };
/**
 * Giá trị một trường của SKU. options: các lựa chọn CÓ BẰNG CHỨNG làm được. range: khoảng liên tục. pairs: các cỡ W×H (mm).
 * lengths: danh sách cỡ một con số mà nguồn không nói đo cạnh nào.
 */
export type CapSpec = { options?: string[]; num?: number; range?: { min: number; max: number; step?: number | null; tolerance?: number | null }; pairs?: Array<[number, number]>; bounds?: { min: [number, number]; max: [number, number] }; lengths?: number[]; ev: Ev };
export type Commercial = { currency: string; price: number | null; tiers?: Array<{ min_qty: number; price: number }>; surcharges?: string | null; ships_from: string | null; markets: string[]; production_days: [number, number] | null; shipping_days?: [number, number] | null; valid_from?: string | null; valid_to?: string | null; ev: Ev };
export type Sku = { id: number; client_key: string; data_kind: DataKind; code: string; name: string; product_type: string; subtype: string | null; version: string; specs: Record<string, CapSpec>; commercial: Commercial | null; valid_from: string | null; valid_to: string | null };
/** covers: true = có xử lý, false = nói rõ là không, null = chưa có chính sách (phải có missing_reason). */
export type PolicyTerms = { covers: boolean | null; conditions?: string | null; exclusions?: string | null; route?: string | null; claim_window_days?: number | null; evidence_needed?: string | null; payer?: string | null; response_days?: number | null; resend_days?: number | null; missing_reason?: string | null };
export type Policy = { id: number; client_key: string; data_kind: DataKind; incident: IncidentType; scope: string; version: string; terms: PolicyTerms; source: string | null; quote: string | null; valid_from: string | null; valid_to: string | null };

export function saveSku(ws: number, s: Omit<Sku, 'id'>): void {
  if (s.data_kind === 'real' && Object.values(s.specs).some((x) => x.ev.status === 'simulated')) throw new Error('Số liệu giả lập không được lưu thành năng lực thật.');
  run(`INSERT INTO client_skus(workspace_id, client_key, data_kind, code, name, product_type, subtype, version, specs, commercial, valid_from, valid_to)
    VALUES (@w, @c, @k, @code, @n, @pt, @st, @v, @s, @m, @vf, @vt)
    ON CONFLICT(workspace_id, client_key, data_kind, code, version) DO NOTHING`,
    { w: ws, c: s.client_key, k: s.data_kind, code: s.code, n: s.name, pt: s.product_type, st: s.subtype, v: s.version, s: JSON.stringify(s.specs), m: s.commercial ? JSON.stringify(s.commercial) : null, vf: s.valid_from, vt: s.valid_to });
}

export function savePolicy(ws: number, p: Omit<Policy, 'id'>): void {
  if (p.terms.covers == null && !p.terms.missing_reason) throw new Error('Chính sách trống phải ghi lý do thiếu.');
  if (p.terms.covers != null && !p.source) throw new Error('Chính sách phải có nguồn.');
  run(`INSERT INTO client_policies(workspace_id, client_key, data_kind, incident, scope, version, terms, source, quote, valid_from, valid_to)
    VALUES (@w, @c, @k, @i, @sc, @v, @t, @so, @q, @vf, @vt) ON CONFLICT(workspace_id, client_key, data_kind, incident, scope, version) DO NOTHING`,
    { w: ws, c: p.client_key, k: p.data_kind, i: p.incident, sc: p.scope, v: p.version, t: JSON.stringify(p.terms), so: p.source, q: p.quote, vf: p.valid_from, vt: p.valid_to });
}

const active = (x: { valid_from: string | null; valid_to: string | null }, at: string) => (!x.valid_from || x.valid_from <= at) && (!x.valid_to || x.valid_to >= at);
/** SKU còn hiệu lực tại thời điểm xét, bản mới nhất của mỗi mã. */
export function skusOf(ws: number, clientKey: string, kind: DataKind, at: string): Sku[] {
  const rows = all<Record<string, string | number | null>>('SELECT * FROM client_skus WHERE workspace_id = @w AND client_key = @c AND data_kind = @k ORDER BY id', { w: ws, c: clientKey, k: kind })
    .map((r) => ({ ...r, specs: parseJson(r.specs as string, {}), commercial: parseJson(r.commercial as string | null, null) }) as unknown as Sku).filter((s) => active(s, at));
  return [...new Map(rows.map((s) => [s.code, s])).values()];
}
export function policiesOf(ws: number, clientKey: string, kind: DataKind, at: string): Policy[] {
  const rows = all<Record<string, string | number | null>>('SELECT * FROM client_policies WHERE workspace_id = @w AND client_key = @c AND data_kind = @k ORDER BY id', { w: ws, c: clientKey, k: kind })
    .map((r) => ({ ...r, terms: parseJson(r.terms as string, { covers: null }) }) as unknown as Policy).filter((p) => active(p, at));
  return [...new Map(rows.map((p) => [`${p.incident}|${p.scope}`, p])).values()];
}

/** Ba câu hỏi vận hành cần nhà fulfillment trả lời trước khi nói chuyện giảm rủi ro. */
export const POLICY_QUESTIONS: Partial<Record<IncidentType, string>> = {
  not_received: 'Tracking báo đã giao nhưng khách chưa nhận: ai chịu phí gửi lại, cần bằng chứng gì, bao lâu có hàng thay?',
  personalization: 'Sai nội dung cá nhân hoá: khi nào được làm lại miễn phí, ai chịu phí, làm lại mất mấy ngày?',
  late: 'Hàng làm lại có nguy cơ lỡ dịp: có làm gấp hoặc nâng tốc độ giao không, phụ phí bao nhiêu, ai trả?',
};
/** Chính sách áp cho một SKU: phạm vi đúng mã SKU thắng phạm vi chung. Chính sách của tuyến hoặc cơ sở khác không tự áp sang. */
export function policyFor(policies: Policy[], incident: IncidentType, skuCode: string | null): { policy: Policy | null; reason: string | null; question: string } {
  const question = POLICY_QUESTIONS[incident] ?? `${INCIDENT_LABEL[incident]}: nhà fulfillment xử lý thế nào, ai chịu phí, cần bằng chứng gì?`;
  const mine = policies.filter((p) => p.incident === incident);
  const hit = mine.find((p) => skuCode && p.scope === `sku:${skuCode}`) ?? mine.find((p) => p.scope === '*') ?? null;
  if (hit && hit.terms.covers != null) return { policy: hit, reason: null, question };
  if (hit) return { policy: null, reason: hit.terms.missing_reason ?? 'chưa có chính sách', question };
  return { policy: null, reason: mine.length ? `chính sách hiện có chỉ áp cho ${mine.map((p) => p.scope).join(', ')}` : 'nhà fulfillment chưa cung cấp chính sách', question };
}

// ---------- 4 xưởng đã thu thập đóng vai khách (data_kind = 'test') ----------

type ObsRow = { id: number; supplier: string; pid: number; pname: string; url: string | null; signal: string; raw_value: string; value_num: number | null; value_text: string | null; locator: string | null; source_url: string | null; evidence_text: string | null; observed_at: string };
export const factoryKey = (name: string) => `xuong:${name.toLowerCase()}`;
const MARKET: Record<string, string> = { us: 'US', usa: 'US', 'united states': 'US', eu: 'EU', vietnam: 'VN', china: 'CN' };

/** Dựng năng lực của từng xưởng từ catalog đã thu thập. Chỉ ornament; mỗi xưởng một client_key riêng, thiếu trường nào để thiếu trường đó. */
export function loadFactoriesAsClients(ws: number, suppliers: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  const rows = all<ObsRow>(`SELECT o.id, s.name supplier, p.id pid, p.name pname, p.catalog_url url, o.signal, o.raw_value, o.value_num, o.value_text, o.locator, o.source_url, o.evidence_text, o.observed_at
    FROM ffm_supplier_products p JOIN ffm_suppliers s ON s.id = p.supplier_id JOIN lead_obs_active o ON o.entity_type = 'supplier_product' AND o.entity_id = p.id
    WHERE p.workspace_id = @w AND p.status = 'active' AND o.value_status = 'observed' ORDER BY p.id, o.id`, { w: ws });
  for (const sup of suppliers) {
    const pids = [...new Set(rows.filter((r) => r.supplier === sup).map((r) => r.pid))];
    out[sup] = 0;
    for (const pid of pids) {
      const rs = rows.filter((r) => r.pid === pid), of = (f: string) => rs.filter((r) => r.signal === `spec.${f}`);
      const ev = (r: ObsRow): Ev => ({ source: `Trang catalog ${sup}`, url: r.source_url, quote: r.evidence_text, read_at: r.observed_at, status: 'unverified_quote', scope: r.locator });
      const specs: Record<string, CapSpec> = {};
      const cat = (f: string, map: (r: ObsRow) => string[]) => { const xs = of(f); const opts = [...new Set(xs.flatMap(map))].filter(Boolean); if (opts.length) specs[f] = { options: opts, ev: ev(xs[0]) }; };
      cat('material', (r) => [r.value_text ?? '']);
      cat('shape', (r) => (r.value_text ?? '').split('+'));
      cat('print_method', (r) => (r.value_text ?? '').split('+'));
      cat('print_sides', (r) => (r.value_text === 'one_or_two' ? ['one', 'two'] : [r.value_text ?? '']));
      // Phụ kiện: giữ nguyên chữ của nguồn, tách theo dấu phẩy / and / or.
      cat('hanger', (r) => r.raw_value.toLowerCase().split(/,|\band\b|\bor\b/).map((x) => x.replace(/\b(?:a|hanging hole|hole)\b/g, '').trim()));
      const th = of('thickness')[0]; if (th?.value_num != null) specs.thickness = { num: th.value_num, ev: ev(th) };
      const sz = of('size');
      if (sz.length) {
        const pairs = sz.map((r) => r.value_text?.match(/^([\d.]+)x([\d.]+)$/)).filter((m): m is RegExpMatchArray => !!m).map((m) => [+m[1], +m[2]] as [number, number]);
        const lengths = sz.flatMap((r) => (r.value_text?.includes('|') ? r.value_text.split('|').map(Number) : r.value_num != null ? [r.value_num] : []));
        const custom = specs.shape?.options?.includes('custom');
        if (pairs.length) specs.size = custom && pairs.length > 1
          ? { bounds: { min: pairs.reduce((a, b) => (a[0] * a[1] <= b[0] * b[1] ? a : b)), max: pairs.reduce((a, b) => (a[0] * a[1] >= b[0] * b[1] ? a : b)) }, ev: ev(sz[0]) } : { pairs, ev: ev(sz[0]) };
        else if (lengths.length) specs.size = { lengths, ev: ev(sz[0]) };
      }
      const price = of('base_price')[0], time = of('production_time')[0], ship = of('ships_from')[0];
      const days = time?.raw_value.match(/(\d+(?:\.\d+)?)(?:\s*-\s*(\d+(?:\.\d+)?))?/);
      const from = ship?.value_text ? MARKET[ship.value_text.trim()] ?? ship.raw_value : null;
      const commercial: Commercial | null = price || time || ship ? {
        // "mapping unclear": nguồn không cho biết giá thuộc cấu hình nào, không dùng để so giá.
        currency: 'USD', price: price && !/unclear/i.test(price.raw_value) ? price.value_num : null, surcharges: price ? `Nguồn ghi: ${price.raw_value}` : null, ships_from: from,
        markets: [], production_days: days ? [+days[1], +(days[2] ?? days[1])] : null, ev: ev(price ?? time ?? ship),
      } : null;
      saveSku(ws, { client_key: factoryKey(sup), data_kind: 'test', code: `P${pid}`, name: rs[0].pname, product_type: 'ornament', subtype: specs.material?.options?.[0] ?? null, version: `obs-${Math.max(...rs.map((r) => r.id))}`, specs, commercial, valid_from: null, valid_to: null });
      out[sup]++;
    }
  }
  return out;
}
