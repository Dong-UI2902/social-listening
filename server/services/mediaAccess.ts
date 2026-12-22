import type { NextFunction, Request, Response } from 'express';
import { get } from '../db.ts';
import { isOperator, userOf } from './auth.ts';
import { wsOrNull } from './workspace.ts';

/**
 * Ảnh trong data/media dùng chung một thư mục cho mọi khách. Khách chỉ được mở ảnh gắn với bài, quảng cáo hoặc story
 * của chính workspace mình; Vận hành mở được mọi ảnh. Ảnh không thuộc workspace thì trả 404 như không tồn tại.
 */
const OWNED = [
  'SELECT 1 FROM posts p JOIN competitors c ON c.id = p.competitor_id WHERE c.workspace_id = @w AND (p.media_url = @u OR p.screenshot = @u) LIMIT 1',
  'SELECT 1 FROM ads a JOIN competitors c ON c.id = a.competitor_id WHERE c.workspace_id = @w AND (a.media_url = @u OR a.screenshot = @u) LIMIT 1',
  'SELECT 1 FROM stories s JOIN competitors c ON c.id = s.competitor_id WHERE c.workspace_id = @w AND s.screenshot = @u LIMIT 1',
];

export function mediaGuard(req: Request, res: Response, next: NextFunction): void {
  const user = userOf(req);
  if (isOperator(user)) return next();
  const w = wsOrNull();
  const u = `/media/${decodeURIComponent(req.path.replace(/^\/+/, ''))}`;
  if (w && !u.includes('..') && OWNED.some((sql) => get(sql, { w, u }))) return next();
  res.status(404).end();
}
