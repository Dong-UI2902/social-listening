import { spawn } from 'node:child_process';
import { mkdirSync, openSync } from 'node:fs';
import path from 'node:path';
import { all, get, DATA_DIR } from '../db.ts';
import { museEnv } from './analysis.ts';
import { accountWsIds, json, listAccounts, updateAccount, type MuseAccount } from './museAccounts.ts';
import { pickTasks } from './museTasks.ts';

/**
 * Gọi chat quét của Agent làm ngay (qua hồ sơ InviBrowser của tài khoản), không đợi lịch tự ghé.
 * Dùng cho nút "Gọi Agent làm ngay" và cho lần Radar tự gọi khi có việc chờ mà Agent đang rảnh.
 */
export const KICK_MSG = 'Chạy task Radar ngay bây giờ, giống hệt một lần chạy theo lịch: gọi get_tasks của connector Radar một lần, làm lần lượt từng việc theo trường steps và access, nộp ngay sau mỗi việc. Lịch chạy giữ nguyên.';

export function spawnScanKick(a: MuseAccount): void {
  mkdirSync(path.join(DATA_DIR, 'logs'), { recursive: true });
  const log = openSync(path.join(DATA_DIR, 'logs', 'muse-kick.log'), 'a');
  const child = spawn(process.execPath, ['scripts/muse-chat.mjs', 'send', KICK_MSG], {
    cwd: process.cwd(), detached: true, stdio: ['ignore', log, log], windowsHide: true,
    // Mở hồ sơ ẩn, đợi Agent nhận việc rồi tự đóng; nếu người dùng đang mở sẵn hồ sơ thì không đóng.
    // Luôn mở chat mới ở trang chủ, không nhắn vào chat phân tích.
    env: { ...process.env, ...museEnv(a), SHOT_DIR: path.join(DATA_DIR, 'logs'), TAIL: '400', MUSE_AUTO_CLOSE: '1', MUSE_WAIT_CLAIM: '1', MUSE_CHAT_URL: 'https://muse.ai/' },
  });
  child.unref();
}

// ---------- tự gọi ----------

/** Việc đến hạn đợi tối thiểu chừng này rồi mới gọi, để gom các việc tạo gần nhau vào một lượt. */
const GATHER_MIN = 10;
/** Hai lần tự gọi cách nhau tối thiểu. */
const AUTO_GAP_MIN = 60;
/** Tự gọi mà Agent không vào nhận việc: đợi lâu hơn rồi mới thử lại. */
const AUTO_FAIL_GAP_MIN = 180;
/** Lịch tự ghé của Agent sắp tới trong khoảng này thì để lịch lo. */
const SCHEDULE_SOON_MIN = 30;

const ms = (at: string | null | undefined): number => {
  if (!at) return 0;
  return Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(at) ? at : `${at.replace(' ', 'T')}Z`) || 0;
};
const minutesSince = (at: string | null | undefined) => (ms(at) ? (Date.now() - ms(at)) / 60_000 : Infinity);

/** Các lần Agent gọi get_tasks gần đây (mới nhất trước). */
const getTaskCalls = (accId: number) =>
  all<{ at: string }>("SELECT at FROM muse_calls WHERE tool = 'get_tasks' AND (account_id = @a OR (account_id IS NULL AND @a = 1)) ORDER BY id DESC LIMIT 30", { a: accId }).map((r) => ms(r.at));

/**
 * Giờ Agent sẽ tự ghé lần tới theo lịch, ước từ lần ghé gần nhất không phải do Radar gọi
 * (lần ghé trong 15 phút sau một lần gọi thì coi là do gọi). Không ước được thì trả null.
 */
function nextScheduledPoll(a: MuseAccount, calls: number[]): number | null {
  const kicks = [a.kick_at, a.auto_kick_at].map(ms).filter(Boolean);
  const scheduled = calls.find((t) => !kicks.some((k) => t >= k && t - k < 15 * 60_000));
  if (!scheduled) return null;
  const step = (Number(a.poll_hours) || 3) * 3_600_000;
  let next = scheduled + step;
  while (next < Date.now()) next += step;
  return next;
}

/** Lý do chưa tự gọi tài khoản này (null = gọi được). */
export function autoKickBlock(a: MuseAccount): string | null {
  if (a.archived || !a.auto_kick) return 'tắt tự gọi';
  if (!a.invi_profile_id && a.id !== 1) return 'chưa có hồ sơ InviBrowser';
  if (!accountWsIds(a.id).length) return 'chưa phục vụ khách nào';
  if (Object.keys(json<Record<string, string>>(a.login_needed, {})).length) return 'Agent đang cần đăng nhập lại';
  const { picked } = pickTasks(a);
  if (!picked.length) return 'không có việc nhận được lúc này';
  // Agent đang làm dở lượt trước (việc đã nhận chưa nộp, chưa bị trả lại hàng đợi).
  if (get("SELECT id FROM muse_tasks WHERE status = 'claimed' AND claimed_by = @a", { a: a.id })) return 'Agent đang làm dở';
  const oldest = Math.min(...picked.map((t) => ms(t.created_at)));
  if ((Date.now() - oldest) / 60_000 < GATHER_MIN) return 'đợi gom việc';
  const calls = getTaskCalls(a.id);
  if (calls[0] && (Date.now() - calls[0]) / 60_000 < 20) return 'Agent vừa ghé';
  const next = nextScheduledPoll(a, calls);
  if (next && (next - Date.now()) / 60_000 < SCHEDULE_SOON_MIN) return 'lịch tự ghé sắp tới';
  if (minutesSince(a.kick_at) < 10) return 'vừa bấm gọi tay';
  if (minutesSince(a.analysis_kick_at) < 4) return 'hồ sơ đang gọi chat phân tích';
  if (a.auto_kick_at) {
    const since = minutesSince(a.auto_kick_at);
    if (since < AUTO_GAP_MIN) return 'vừa tự gọi';
    // Agent vào nhận việc trong 15 phút sau lần gọi thì lần gọi đó thành công (lần ghé theo lịch không tính).
    const k = ms(a.auto_kick_at);
    const answered = calls.some((t) => t >= k && t - k < 15 * 60_000);
    if (!answered && since < AUTO_FAIL_GAP_MIN) return 'lần tự gọi trước Agent không vào';
  }
  return null;
}

/** Chạy sau mỗi lần lên việc: tài khoản nào có việc nhận được mà Agent đang rảnh thì gọi luôn. */
export function autoKickTick(): string {
  const out: string[] = [];
  for (const a of listAccounts()) {
    if (autoKickBlock(a)) continue;
    const n = pickTasks(a).picked.length;
    updateAccount(a.id, { auto_kick_at: new Date().toISOString() });
    spawnScanKick(a);
    out.push(`Tự gọi ${a.name} vào làm ${n} việc đang chờ.`);
  }
  return out.join('\n');
}
