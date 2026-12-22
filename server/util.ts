import { createHash } from 'node:crypto';

/** Thời gian lưu trong DB: UTC dạng 'YYYY-MM-DD HH:MM:SS' để so sánh được với datetime('now'). */
/** Giờ hiện tại. Kiểm thử đặt RADAR_NOW (thời gian tham chiếu cố định) để kết quả tái lập được; bản chạy thật không đặt. */
export const refNow = (): Date => (process.env.RADAR_NOW ? new Date(process.env.RADAR_NOW) : new Date());
export const nowDb = (): string => refNow().toISOString().slice(0, 19).replace('T', ' ');

export function toDbTime(v: unknown): string | null {
  if (v == null || v === '') return null;
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 19).replace('T', ' ');
}

export function parseJson<T>(s: unknown, fallback: T): T {
  if (typeof s !== 'string' || !s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}

export function idList(q: unknown): number[] {
  if (q == null || q === '') return [];
  return String(q)
    .split(',')
    .map((x) => Number.parseInt(x, 10))
    .filter((n) => Number.isInteger(n) && n > 0);
}

export function strList(q: unknown): string[] {
  if (q == null || q === '') return [];
  return String(q)
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^[a-z0-9_]+$/.test(s));
}

export function num(v: unknown, d: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

export const sqlList = (xs: string[]): string => xs.map((s) => `'${s.replace(/'/g, "''")}'`).join(',');

export const shortHash = (s: string): string => createHash('sha1').update(s).digest('hex').slice(0, 12);

export const slug = (s: string): string =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');

/** "1,2K" -> 1200, "45K" -> 45000, "1,2tr" -> 1200000, "1.234" -> 1234 */
export function parseCount(raw: unknown): number | null {
  if (raw == null) return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? Math.round(raw) : null;
  const s = String(raw).toLowerCase().replace(/\s+/g, '');
  const m = s.match(/([\d.,]+)(k|n|nghìn|ngàn|m|tr|triệu|b|tỷ)?/);
  if (!m) return null;
  const suffix = m[2];
  let base: number;
  if (suffix) base = Number.parseFloat(m[1].replace(',', '.'));
  else base = Number.parseInt(m[1].replace(/[.,]/g, ''), 10);
  if (!Number.isFinite(base)) return null;
  const mult =
    suffix == null ? 1 : /^(k|n|nghìn|ngàn)$/.test(suffix) ? 1e3 : /^(m|tr|triệu)$/.test(suffix) ? 1e6 : 1e9;
  return Math.round(base * mult);
}

export function metricValue(m: unknown): number | null {
  if (m == null) return null;
  if (typeof m === 'number' || typeof m === 'string') return parseCount(m);
  if (typeof m === 'object') {
    const o = m as { value?: unknown; raw?: unknown };
    if (typeof o.value === 'number') return Math.round(o.value);
    return parseCount(o.raw);
  }
  return null;
}
