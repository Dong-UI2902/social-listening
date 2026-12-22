// Thử Alura API (dữ liệu shop Etsy). Khoá đọc từ .env (ALURA_API_KEY), không bao giờ in ra.
// Dùng: node scripts/alura-test.mjs <link shop Etsy | shop id> [...]
// Mỗi shop tốn khoảng 1–2 credit (gói Free: 100 credit/tháng, 30 lượt/phút).
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

function loadKey() {
  if (process.env.ALURA_API_KEY) return process.env.ALURA_API_KEY.trim();
  const env = readFileSync(path.resolve('.env'), 'utf8');
  const m = env.match(/^ALURA_API_KEY=(.+)$/m);
  if (!m) throw new Error('Không thấy ALURA_API_KEY trong .env');
  return m[1].trim();
}

const BASE = 'https://api.alura.io/v1';
const KEY = loadKey();
const OUT = path.resolve('data', 'alura-test');
mkdirSync(OUT, { recursive: true });

async function call(p, params = {}) {
  const u = new URL(BASE + p);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const r = await fetch(u, { headers: { Authorization: `Bearer ${KEY}`, Accept: 'application/json' } });
  const text = await r.text();
  let body;
  try { body = JSON.parse(text); } catch { body = text.slice(0, 500); }
  const credit = [...r.headers].filter(([k]) => /credit|ratelimit|remaining/i.test(k));
  return { status: r.status, body, credit };
}

function pick(s) {
  if (!s || typeof s !== 'object') return s;
  return {
    id: s.id, name: s.name, country: s.country,
    sales_lifetime: s.sales?.lifetime,
    est_last_month: s.sales?.est_last_month,
    reviews: s.reviews?.count, rating: s.reviews?.average,
    active_listings: s.catalog?.active_listings,
    as_of: s.as_of,
  };
}

const args = process.argv.slice(2);
if (!args.length) {
  console.log('Cần ít nhất 1 link shop Etsy hoặc shop id.');
  process.exit(1);
}

for (const a of args) {
  console.log(`\n=== ${a}`);
  let id = /^\d+$/.test(a) ? a : null;
  if (!id) {
    // Tra theo link (tên tham số chưa xác minh vì docs không đọc được: thử "url").
    const lk = await call('/research/lookup', { url: a });
    writeFileSync(path.join(OUT, `lookup-${Date.now()}.json`), JSON.stringify(lk.body, null, 2));
    console.log('lookup:', lk.status, lk.credit.length ? lk.credit : '');
    if (lk.status !== 200) { console.log(lk.body); continue; }
    const rec = lk.body?.shop ?? lk.body?.data ?? lk.body;
    if (rec?.sales) { console.log({ ...pick(rec), opened_at: rec.opened_at, category: rec.category?.name, refresh: rec.refresh }); continue; }
    id = rec?.shop_id ?? rec?.shop?.id ?? rec?.id;
    if (!id) { console.log('Không thấy shop id trong kết quả, xem file đã lưu.'); continue; }
  }
  const sh = await call(`/research/shops/${id}`, { fields: 'name,country,catalog,reviews,sales' });
  writeFileSync(path.join(OUT, `shop-${id}-${Date.now()}.json`), JSON.stringify(sh.body, null, 2));
  console.log('shop:', sh.status, sh.credit.length ? sh.credit : '');
  console.log(sh.status === 200 ? pick(sh.body?.data ?? sh.body) : sh.body);
}
