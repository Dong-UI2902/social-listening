import { existsSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { all, get, run, MEDIA_DIR } from '../db.ts';

/**
 * Ảnh lưu trên máy: thu nhỏ để nhẹ, và xoá ảnh của bài cũ để dung lượng không tăng mãi.
 * Bài cũ không còn ảnh thì giao diện dùng bản nhúng chính thức (media_url = EMBED).
 */
export const EMBED = 'embed';
export const THUMB_WIDTH = 480;
export const KEEP_DAYS = 90;

type Sharp = (input: Buffer) => {
  rotate: () => ReturnType<Sharp>;
  resize: (o: { width: number; withoutEnlargement: boolean }) => ReturnType<Sharp>;
  webp: (o: { quality: number }) => ReturnType<Sharp>;
  toBuffer: () => Promise<Buffer>;
};
let sharpFn: Sharp | null | undefined;

/** Thư viện thu nhỏ ảnh (sharp) là tuỳ chọn: chưa cài thì giữ ảnh gốc. */
async function loadSharp(): Promise<Sharp | null> {
  if (sharpFn !== undefined) return sharpFn;
  try {
    const name = 'sharp'; // tên để trong biến để không bắt buộc cài khi kiểm tra kiểu
    const mod = (await import(name)) as { default: Sharp };
    sharpFn = mod.default;
  } catch {
    sharpFn = null;
  }
  return sharpFn;
}

export async function canShrink(): Promise<boolean> {
  return !!(await loadSharp());
}

/** Thu nhỏ còn rộng tối đa 480px, định dạng WebP. Trả null nếu chưa có thư viện hoặc ảnh không đọc được. */
export async function shrinkImage(buf: Buffer): Promise<Buffer | null> {
  const sharp = await loadSharp();
  if (!sharp) return null;
  try {
    return await sharp(buf).rotate().resize({ width: THUMB_WIDTH, withoutEnlargement: true }).webp({ quality: 70 }).toBuffer();
  } catch {
    return null;
  }
}

const COLS: Array<[string, string]> = [['posts', 'media_url'], ['posts', 'screenshot'], ['ads', 'media_url'], ['ads', 'screenshot'], ['stories', 'screenshot']];
const fileOf = (u: string) => path.join(MEDIA_DIR, path.basename(u));
const referenced = (u: string) => COLS.some(([t, c]) => !!get(`SELECT 1 FROM ${t} WHERE ${c} = @u LIMIT 1`, { u }));
function removeIfUnused(u: string): boolean {
  if (referenced(u)) return false;
  const f = fileOf(u);
  if (!existsSync(f)) return false;
  unlinkSync(f);
  return true;
}

/** Xoá ảnh của bài đăng, quảng cáo, story cũ hơn KEEP_DAYS ngày. Bài đăng chuyển sang dùng bản nhúng. */
export function pruneOldMedia(days = KEEP_DAYS): { rows: number; files: number } {
  const since = `-${days} days`;
  const targets: Array<{ table: string; col: string; when: string; replace: string | null }> = [
    { table: 'posts', col: 'media_url', when: 'COALESCE(posted_at, created_at)', replace: EMBED },
    { table: 'posts', col: 'screenshot', when: 'COALESCE(posted_at, created_at)', replace: null },
    { table: 'ads', col: 'media_url', when: 'COALESCE(last_seen_at, created_at)', replace: null },
    { table: 'ads', col: 'screenshot', when: 'COALESCE(last_seen_at, created_at)', replace: null },
    { table: 'stories', col: 'screenshot', when: 'observed_at', replace: null },
  ];
  const files = new Set<string>();
  let rows = 0;
  for (const t of targets) {
    const list = all<{ id: number; u: string }>(`SELECT id, ${t.col} u FROM ${t.table} WHERE ${t.col} LIKE '/media/%' AND ${t.when} < datetime('now', @since)`, { since });
    for (const r of list) {
      run(`UPDATE ${t.table} SET ${t.col} = @v WHERE id = @id`, { v: t.replace, id: r.id });
      files.add(r.u);
      rows++;
    }
  }
  let removed = 0;
  for (const u of files) if (removeIfUnused(u)) removed++;
  return { rows, files: removed };
}

/** Thu nhỏ các ảnh đã lưu trước đây (chưa phải WebP nhỏ). Mỗi lượt tối đa `limit` ảnh. */
export async function shrinkExisting(limit = 300): Promise<{ done: number; savedKb: number; skipped: string | null }> {
  if (!(await canShrink())) return { done: 0, savedKb: 0, skipped: 'Chưa cài thư viện sharp nên giữ ảnh gốc.' };
  const urls = new Set<string>();
  for (const [t, c] of COLS) for (const r of all<{ u: string }>(`SELECT DISTINCT ${c} u FROM ${t} WHERE ${c} LIKE '/media/%'`)) urls.add(r.u);
  let done = 0;
  let saved = 0;
  for (const u of urls) {
    if (done >= limit) break;
    const f = fileOf(u);
    if (!existsSync(f)) continue;
    const size = statSync(f).size;
    if (u.endsWith('.webp') && size < 80_000) continue; // đã nhỏ
    const out = await shrinkImage(readFileSync(f));
    if (!out || out.length >= size) continue;
    const name = path.basename(u).replace(/\.[a-z0-9]+$/i, '') + '-s.webp';
    writeFileSync(path.join(MEDIA_DIR, name), out);
    const nu = `/media/${name}`;
    for (const [t, c] of COLS) run(`UPDATE ${t} SET ${c} = @nu WHERE ${c} = @u`, { nu, u });
    removeIfUnused(u);
    saved += size - out.length;
    done++;
  }
  return { done, savedKb: Math.round(saved / 1024), skipped: null };
}

export async function mediaMaintenance(): Promise<string> {
  const p = pruneOldMedia();
  const s = await shrinkExisting();
  return [
    `Xoá ảnh cũ hơn ${KEEP_DAYS} ngày: ${p.rows} mục, ${p.files} file.`,
    s.skipped ?? `Thu nhỏ ${s.done} ảnh, bớt ${s.savedKb} KB.`,
  ].join(' ');
}
