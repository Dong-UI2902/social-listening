// Điều khiển trang chat Muse trong một profile InviBrowser qua CDP.
// node scripts/muse-chat.mjs open|shot|read|send "<tin nhắn>"|click "<chữ trên nút>"
//
// Biến môi trường:
//   MUSE_AUTO_CLOSE=1   Hồ sơ đang đóng thì mở ẩn (headless) và đóng lại khi xong. Hồ sơ người dùng đang mở sẵn thì dùng luôn, không đóng.
//   MUSE_WAIT_CLAIM=1   (với send) Đợi tới khi Muse gọi get_tasks vào Radar rồi mới đóng, để chắc Muse đã nhận việc.
import { chromium } from 'playwright-core';
import path from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { invi } from './invi.mjs';

const PROFILE_ID = process.env.MUSE_PROFILE_ID ?? 'b01950bd-e2ab-4ee0-98b7-a10da2b1c879'; // Muse FreeTraffic
const SHOT_DIR = process.env.SHOT_DIR ?? '.';
const AUTO_CLOSE = process.env.MUSE_AUTO_CLOSE === '1';
const WAIT_CLAIM = process.env.MUSE_WAIT_CLAIM === '1';
const RADAR = `http://127.0.0.1:${process.env.API_PORT ?? 8787}`;
const [cmd, rawArg] = process.argv.slice(2);
// "@đường/dẫn.txt": đọc tin nhắn từ file (tránh shell làm mất dấu ngoặc kép, xuống dòng).
const arg = rawArg?.startsWith('@') && existsSync(rawArg.slice(1)) ? readFileSync(rawArg.slice(1), 'utf8') : rawArg;
const log = (...a) => console.log(new Date().toISOString(), ...a);

// Hồ sơ đã mở sẵn (người dùng đang dùng) thì không đóng khi xong.
const before = await invi('GET', `/profiles/${PROFILE_ID}`).catch(() => null);
const wasRunning = before?.data?.status === 'running';
const weOpened = !wasRunning;
const { data } = await invi('POST', `/profiles/${PROFILE_ID}/launch`, { headless: AUTO_CLOSE && weOpened });
log(wasRunning ? 'hồ sơ đã mở sẵn, dùng luôn' : `đã mở hồ sơ${AUTO_CLOSE ? ' (ẩn)' : ''}`);
const browser = await chromium.connectOverCDP(data.cdpEndpoint);
const context = browser.contexts()[0];

// MUSE_CHAT_URL: nhắn đúng chat này (chat phân tích, hoặc https://muse.ai/ = mở chat mới cho việc quét),
// không nhắn nhầm vào chat đang mở. Trang đang ở chat khác thì chuyển trang đó sang link này.
const CHAT_URL = (process.env.MUSE_CHAT_URL ?? '').trim();
const sameChat = (u) => CHAT_URL && u.split(/[?#]/)[0].replace(/\/+$/, '') === CHAT_URL.split(/[?#]/)[0].replace(/\/+$/, '');
let page = CHAT_URL ? context.pages().find((p) => sameChat(p.url())) : context.pages().find((p) => p.url().includes('muse.ai'));
if (!page) {
  page = context.pages().find((p) => p.url().includes('muse.ai') || p.url() === 'about:blank' || p.url().startsWith('chrome://')) ?? (await context.newPage());
  await page.goto(CHAT_URL || 'https://muse.ai/', { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.waitForTimeout(5000);
}
log('chat:', page.url());
await page.bringToFront();

async function shot(name = 'muse') {
  const file = path.join(SHOT_DIR, `${name}.png`);
  await page.screenshot({ path: file });
  console.log('shot:', file);
}

async function tail(n = 3000) {
  const text = await page.evaluate(() => document.body.innerText);
  return text.slice(-n);
}

/** Đợi Muse gọi get_tasks vào Radar sau thời điểm `since` (tối đa `ms`). */
async function waitForClaim(since, ms = 5 * 60_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      // Có việc nào được nhận (claimed_at) sau lúc nhắn là Muse đã vào lấy việc.
      // MUSE_CLAIM_KIND=analysis: chờ Muse nhận việc phân tích thay vì việc quét.
      const kind = process.env.MUSE_CLAIM_KIND;
      // MUSE_ACCOUNT_ID: chỉ tính việc do đúng tài khoản Agent này nhận (mỗi tài khoản phục vụ một nhóm khách).
      const account = process.env.MUSE_ACCOUNT_ID;
      if (account) {
        const r = await (await fetch(`${RADAR}/api/muse-accounts/${account}/claims?kind=${kind === 'analysis' ? kind : 'tasks'}`, { headers: { 'X-Radar': '1' } })).json();
        if (r.last_claim_at && Date.parse(r.last_claim_at.replace(' ', 'T') + 'Z') >= since) return true;
        await new Promise((r) => setTimeout(r, 10_000));
        continue;
      }
      const tasks = kind === 'analysis'
        ? (await (await fetch(`${RADAR}/api/analysis`, { headers: { 'X-Radar': '1' } })).json()).jobs
        : await (await fetch(`${RADAR}/api/muse/tasks`, { headers: { 'X-Radar': '1' } })).json();
      if (tasks.some((t) => t.claimed_at && Date.parse(t.claimed_at.replace(' ', 'T') + 'Z') >= since)) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 10_000));
  }
  return false;
}

let exitCode = 0;
try {
  if (cmd === 'open' || cmd === 'shot') {
    console.log('url:', page.url());
    await shot();
  } else if (cmd === 'read') {
    console.log(await tail(Number(process.env.TAIL ?? 4000)));
  } else if (cmd === 'send') {
    const sentAt = Date.now() - 5000;
    // Hộp thoại đang mở (danh sách chat, menu...) sẽ che ô nhập: đóng trước khi gõ.
    for (let i = 0; i < 3 && (await page.locator('[role="dialog"][data-state="open"]').count()); i++) {
      await page.keyboard.press('Escape');
      await page.waitForTimeout(500);
    }
    const box = page.locator('textarea, [contenteditable="true"]').last();
    await box.click({ timeout: 15_000 }).catch(() => box.focus());
    await box.fill(arg);
    await page.keyboard.press('Enter');
    log('đã nhắn Muse');
    if (WAIT_CLAIM) {
      const ok = await waitForClaim(sentAt);
      log(ok ? 'Muse đã nhận việc' : 'quá 5 phút chưa thấy Muse nhận việc');
      if (!ok) exitCode = 2;
      // Muse chạy việc trên cloud của Muse; đóng cửa sổ chat không làm dừng việc. Đợi thêm chút cho chắc.
      await page.waitForTimeout(20_000);
    } else {
      // Chờ Muse trả lời: đợi chữ trên trang ngừng thay đổi.
      let last = '';
      for (let i = 0; i < 40; i++) {
        await page.waitForTimeout(3000);
        const now = await page.evaluate(() => document.body.innerText.length);
        if (String(now) === last && i > 2) break;
        last = String(now);
      }
      console.log(await tail(Number(process.env.TAIL ?? 3000)));
      await shot();
    }
  } else if (cmd === 'click') {
    await page.getByText(arg, { exact: false }).first().click();
    await page.waitForTimeout(3000);
    await shot();
  }
} finally {
  await browser.close(); // ngắt kết nối CDP
  if (AUTO_CLOSE && weOpened) {
    await invi('POST', `/profiles/${PROFILE_ID}/stop`).catch((e) => log('không đóng được hồ sơ:', e.message));
    log('đã đóng hồ sơ');
  }
}
process.exit(exitCode);
