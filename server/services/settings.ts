import path from 'node:path';
import { all, run, DATA_DIR } from '../db.ts';

export const DEFAULT_SETTINGS: Record<string, string> = {
  brand_name: '',
  brand_notes: '',
  inbox_dir: path.join(DATA_DIR, 'inbox'),
  llm_base_url: '',
  llm_api_key: '',
  llm_model: '',
  graph_version: 'v21.0',
  ig_user_id: '',
  ig_access_token: '',
  threads_access_token: '',
  /** Apify: dự phòng quét TikTok (actor clockworks/tiktok-scraper, trả phí theo kết quả). */
  apify_token: '',
  apify_tiktok_per_profile: '20',
  /** Shopee Affiliate Open API (affiliate.shopee.vn → Open API): App ID và Secret. */
  shopee_aff_app_id: '',
  shopee_aff_secret: '',
  /** Dữ liệu shop Etsy cho phân hệ Lead (Alura API, platform.alura.io → Settings → API). Trống thì đọc ALURA_API_KEY trong .env. */
  alura_api_key: '',
  public_base_url: '',
  mcp_key: '',
  muse_poll_hours: '3',
  /** {"facebook": "2026-12-02T18:00:00.000Z", ...}: nền tảng tạm dừng tới lúc nào (khi Agent báo bị chặn). */
  muse_pauses: '{}',
  /** Bản skill/địa chỉ/khoá mà người dùng xác nhận đã cập nhật trong Agent, để nhắc khi có thay đổi. */
  muse_synced: '',
  /** {"facebook": "thời điểm"}: nền tảng Agent báo cần đăng nhập tài khoản xem. Người dùng bấm "Đã đăng nhập lại" để xoá. */
  muse_login_needed: '{}',
  /** Lúc bấm "Gọi Agent làm ngay": tính là bắt đầu một lượt mới. */
  muse_kick_at: '',
  /** Số việc quét lùi tối đa mỗi lượt Agent (1–3). Đợt đầu để cao cho nhanh, chạy ổn thì hạ về 1. */
  muse_backfills_per_run: '1',
  /** Ai làm phân tích bài: 'muse' (chat phân tích riêng của Agent, AI làm dự phòng khi chưa có link chat) hoặc 'llm' (AI trong mục AI). */
  analysis_engine: 'muse',
  /** Link chat Agent dành riêng cho phân tích. (Gọi quét luôn mở chat mới ở trang chủ muse.ai.) */
  muse_analysis_chat_url: '',
  /** Lúc Radar gọi chat phân tích gần nhất. */
  muse_analysis_kick_at: '',
};

export const SECRET_KEYS = new Set(['llm_api_key', 'ig_access_token', 'threads_access_token', 'apify_token', 'shopee_aff_secret', 'alura_api_key', 'mcp_key']);

export function getSettings(): Record<string, string> {
  const out = { ...DEFAULT_SETTINGS };
  for (const r of all<{ key: string; value: string }>('SELECT key, value FROM settings')) out[r.key] = r.value ?? '';
  return out;
}

export const getSetting = (k: string): string => getSettings()[k] ?? '';

/** Ẩn khoá bí mật khi trả về giao diện. */
export function publicSettings(): Record<string, string> {
  const s = getSettings();
  for (const k of SECRET_KEYS) s[k] = s[k] ? '••••' + s[k].slice(-4) : '';
  return s;
}

export function saveSettings(patch: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in DEFAULT_SETTINGS)) continue;
    const val = v == null ? '' : String(v);
    if (SECRET_KEYS.has(k) && val.startsWith('••••')) continue; // giữ nguyên khoá cũ
    run('INSERT INTO settings(key, value) VALUES (@k, @v) ON CONFLICT(key) DO UPDATE SET value = excluded.value', { k, v: val });
  }
}
