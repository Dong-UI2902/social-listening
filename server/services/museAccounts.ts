import { timingSafeEqual } from 'node:crypto';
import { all, get, run } from '../db.ts';
import { parseJson } from '../util.ts';
import { getSetting } from './settings.ts';
import { ws } from './workspace.ts';

/**
 * Tài khoản Agent (Muse): mỗi tài khoản có khoá connector, hồ sơ InviBrowser, chat phân tích và trạng thái riêng
 * (tạm dừng nền tảng, cần đăng nhập, mốc gọi). Một tài khoản phục vụ một hoặc nhiều workspace.
 */
export type MuseAccount = {
  id: number; name: string; mcp_key: string; invi_profile_id: string | null;
  poll_hours: number; backfills_per_run: number; analysis_chat_url: string | null;
  pauses: string; pause_streak: string; login_needed: string; synced: string | null;
  kick_at: string | null; analysis_kick_at: string | null; archived: number; created_at: string;
  auto_kick: number; auto_kick_at: string | null;
};

/** Lần gần nhất Radar mở hồ sơ Agent để nhắn chat quét (bấm tay hoặc tự gọi). */
export const scanKickAt = (a: MuseAccount): string | null =>
  [a.kick_at, a.auto_kick_at].filter(Boolean).sort((x, y) => Date.parse(y!) - Date.parse(x!))[0] ?? null;

export const accountById = (id: number | null | undefined) => (id ? get<MuseAccount>('SELECT * FROM muse_accounts WHERE id = @id', { id }) : undefined);
export const listAccounts = () => all<MuseAccount>('SELECT * FROM muse_accounts ORDER BY archived, id');

/** Tài khoản theo khoá connector (so khớp thời gian hằng). */
export function accountByKey(given: string): MuseAccount | undefined {
  if (!given) return undefined;
  const a = Buffer.from(given);
  for (const acc of all<MuseAccount>('SELECT * FROM muse_accounts WHERE archived = 0')) {
    const b = Buffer.from(acc.mcp_key);
    if (a.length === b.length && timingSafeEqual(a, b)) return acc;
  }
  return undefined;
}

/** Workspace đang hoạt động được gán cho tài khoản. */
export const accountWorkspaces = (accId: number) =>
  all<{ id: number; name: string }>('SELECT id, name FROM workspaces WHERE muse_account_id = @a AND archived = 0 ORDER BY id', { a: accId });
export const accountWsIds = (accId: number) => accountWorkspaces(accId).map((w) => w.id);

/** Tài khoản Agent của workspace hiện tại (hoặc của workspace chỉ định). */
export function accountOfWs(wsId: number = ws()): MuseAccount | undefined {
  return accountById(get<{ muse_account_id: number | null }>('SELECT muse_account_id FROM workspaces WHERE id = @id', { id: wsId })?.muse_account_id);
}

const COLS = ['name', 'invi_profile_id', 'poll_hours', 'backfills_per_run', 'analysis_chat_url', 'pauses', 'pause_streak', 'login_needed', 'synced', 'kick_at', 'analysis_kick_at', 'archived', 'mcp_key', 'auto_kick', 'auto_kick_at'] as const;
export function updateAccount(id: number, patch: Partial<Record<(typeof COLS)[number], unknown>>): void {
  const keys = Object.keys(patch).filter((k) => (COLS as readonly string[]).includes(k));
  if (!keys.length) return;
  const vals: Record<string, unknown> = { id };
  for (const k of keys) {
    const v = (patch as Record<string, unknown>)[k];
    vals[k] = v !== null && typeof v === 'object' ? JSON.stringify(v) : v;
  }
  run(`UPDATE muse_accounts SET ${keys.map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id`, vals);
}

export const json = <T>(v: string | null | undefined, fallback: T): T => parseJson<T>(v ?? null, fallback);

/** Địa chỉ connector của tài khoản (cần địa chỉ công khai trong Cài đặt). */
export function connectorUrlOf(acc: MuseAccount): string | null {
  const base = getSetting('public_base_url');
  return base ? `${base.replace(/\/+$/, '')}/mcp/${acc.mcp_key}` : null;
}
