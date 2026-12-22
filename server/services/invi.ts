import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Đọc danh sách hồ sơ từ InviBrowser Local API (chạy trên máy này) để chọn hồ sơ cho tài khoản Agent.
 * Khoá INVI_API_KEY đọc từ .env mỗi lần gọi, không bao giờ trả ra ngoài.
 */
function inviKey(): string {
  if (process.env.INVI_API_KEY) return process.env.INVI_API_KEY;
  try {
    const m = readFileSync(path.resolve('.env'), 'utf8').match(/^INVI_API_KEY=(.+)$/m);
    if (m) return m[1].trim();
  } catch {
    /* không có .env */
  }
  throw new Error('Chưa có khoá InviBrowser (INVI_API_KEY trong .env).');
}

function inviBase(): string {
  try {
    const j = JSON.parse(readFileSync(path.join(process.env.APPDATA ?? '', 'invibrowser', 'api.json'), 'utf8')) as { baseUrl?: string };
    if (j.baseUrl && /^http:\/\/127\.0\.0\.1:\d+\/api\/v1$/.test(j.baseUrl)) return j.baseUrl;
  } catch {
    /* dùng cổng mặc định */
  }
  return 'http://127.0.0.1:9812/api/v1';
}

export type InviProfile = { id: string; label: string; status: string; group: string | null; tags: string[] };

export async function listInviProfiles(): Promise<InviProfile[]> {
  const key = inviKey();
  let res: Response;
  try {
    res = await fetch(`${inviBase()}/profiles?limit=200`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(8000) });
  } catch {
    throw new Error('Không kết nối được InviBrowser. Mở ứng dụng InviBrowser trên máy chạy Radar rồi thử lại.');
  }
  const j = (await res.json().catch(() => null)) as { success?: boolean; data?: Array<{ id: string; label?: string; status?: string; groupName?: string | null; tags?: string[] }>; error?: { message?: string } } | null;
  if (!j?.success || !Array.isArray(j.data)) throw new Error(`InviBrowser báo lỗi: ${j?.error?.message ?? res.status}`);
  return j.data.map((p) => ({ id: p.id, label: p.label || p.id, status: p.status ?? '', group: p.groupName ?? null, tags: p.tags ?? [] }));
}
