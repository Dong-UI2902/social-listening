import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { run } from '../db.ts';

/**
 * Canh đường hầm ngrok: agent gọi vào Radar qua ngrok, ngrok tắt là agent mất đường vào (việc nằm chờ mãi).
 * Mỗi lần chạy: nếu có NGROK_DOMAIN mà không thấy tiến trình ngrok thì chạy lại scripts/start-radar.ps1
 * (script bỏ qua phần đang chạy, nên chỉ bật lại ngrok).
 */
function ngrokDomain(): string | null {
  const f = path.resolve('.env');
  if (!existsSync(f)) return null;
  const line = readFileSync(f, 'utf8').split(/\r?\n/).find((l) => l.startsWith('NGROK_DOMAIN='));
  return line ? line.split('=', 2)[1].trim() || null : null;
}

function ngrokRunning(): Promise<boolean> {
  return new Promise((resolve) => {
    execFile('tasklist', ['/FI', 'IMAGENAME eq ngrok.exe', '/NH'], { windowsHide: true }, (err, out) => resolve(!err && /ngrok\.exe/i.test(out)));
  });
}

export async function watchTunnel(): Promise<string> {
  if (process.platform !== 'win32') return 'Bỏ qua: chỉ canh ngrok trên Windows.';
  if (!ngrokDomain()) return 'Chưa cấu hình NGROK_DOMAIN, bỏ qua.';
  if (await ngrokRunning()) return 'ngrok đang chạy.';
  const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.resolve('scripts/start-radar.ps1')], {
    cwd: process.cwd(), detached: true, stdio: 'ignore', windowsHide: true,
  });
  child.unref();
  run(`INSERT OR IGNORE INTO alerts(kind, severity, title, body, dedupe_key) VALUES ('tunnel_down', 'warn', @t, @b, @k)`, {
    t: 'Đường hầm cho Agent bị tắt, Radar đã tự bật lại',
    b: 'Trong lúc tắt, Agent không gọi vào được Radar nên việc nằm chờ. Lượt Agent ghé tới sẽ làm tiếp.',
    k: `tunnel_down:${new Date().toISOString().slice(0, 13)}`,
  });
  return 'Không thấy ngrok, đã chạy lại script khởi động để bật ngrok.';
}
