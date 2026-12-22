import express from 'express';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { MEDIA_DIR } from './db.ts';
import { admin } from './routes/admin.ts';
import { auth } from './routes/auth.ts';
import { content } from './routes/content.ts';
import { errorHandler } from './routes/h.ts';
import { mcp } from './routes/mcp.ts';
import { muse } from './routes/muse.ts';
import { report } from './routes/report.ts';
import { shopee } from './routes/shopee.ts';
import { leads } from './routes/leads.ts';
import { system } from './routes/system.ts';
import { authMiddleware } from './services/auth.ts';
import { bootstrap } from './services/bootstrap.ts';
import { mediaGuard } from './services/mediaAccess.ts';
import { startScheduler } from './services/scheduler.ts';

bootstrap();

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 'loopback'); // ngrok chạy trên máy này, tin X-Forwarded-* từ 127.0.0.1

app.use((_req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'DENY');
  res.set('Referrer-Policy', 'same-origin');
  next();
});
app.use(express.json({ limit: '50mb' }));
app.use(mcp);

/**
 * Trên máy chủ (127.0.0.1/localhost) vào thẳng với toàn quyền.
 * Qua tunnel (ngrok…) phải đăng nhập; tài khoản "Xem" chỉ đọc và chat.
 */
app.use(authMiddleware);
app.use('/api', auth, content, system, muse, report, shopee, leads, admin);
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Không có API này' });
});
app.use('/media', mediaGuard, express.static(MEDIA_DIR));

const dist = path.resolve('web/dist');
if (existsSync(dist)) {
  app.use(express.static(dist));
  app.get('*', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
}
app.use(errorHandler);

const PORT = Number(process.env.API_PORT ?? 8787);
app.listen(PORT, '127.0.0.1', () => {
  console.log(`Radar Đối Thủ API: http://127.0.0.1:${PORT}`);
  // RADAR_NO_SCHEDULER=1: chạy thử trên bản sao dữ liệu mà không chạy tác vụ nền (không gọi Agent, không đụng tunnel).
  if (process.env.RADAR_NO_SCHEDULER !== '1') startScheduler();
});
