// Công cụ nhỏ gọi InviBrowser Local API. Khoá đọc từ .env, không bao giờ in ra.
import { readFileSync } from 'node:fs';
import path from 'node:path';

function loadKey() {
  if (process.env.INVI_API_KEY) return process.env.INVI_API_KEY;
  const env = readFileSync(path.resolve('.env'), 'utf8');
  const m = env.match(/^INVI_API_KEY=(.+)$/m);
  if (!m) throw new Error('Không thấy INVI_API_KEY trong .env');
  return m[1].trim();
}

function baseUrl() {
  try {
    const f = path.join(process.env.APPDATA ?? '', 'invibrowser', 'api.json');
    const j = JSON.parse(readFileSync(f, 'utf8'));
    if (/^http:\/\/127\.0\.0\.1:\d+\/api\/v1$/.test(j.baseUrl)) return j.baseUrl;
  } catch {
    /* dùng cổng mặc định */
  }
  return 'http://127.0.0.1:9812/api/v1';
}

export const BASE = baseUrl();
const KEY = loadKey();

export async function invi(method, p, body) {
  const res = await fetch(BASE + p, {
    method,
    headers: { Authorization: `Bearer ${KEY}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return null;
  const json = await res.json();
  if (!json.success) throw new Error(`${json.error.code}: ${json.error.message}`);
  return json;
}

// Chạy trực tiếp: node scripts/invi.mjs me | profiles [q]
if (path.basename(process.argv[1] ?? '') === 'invi.mjs') {
  const [cmd, arg] = process.argv.slice(2);
  if (cmd === 'me') {
    const { data } = await invi('GET', '/me');
    console.log(JSON.stringify({ name: data.auth.name, scopes: data.auth.scopes, restrictions: data.auth.restrictions, plan: data.plan }, null, 2));
  } else if (cmd === 'profiles') {
    const { data } = await invi('GET', `/profiles?limit=200${arg ? `&q=${encodeURIComponent(arg)}` : ''}`);
    for (const p of data) console.log([p.id, p.label, p.status, p.groupName ?? '', (p.tags ?? []).join('|')].join('\t'));
  }
}
