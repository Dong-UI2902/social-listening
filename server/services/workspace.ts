import { AsyncLocalStorage } from 'node:async_hooks';
import { all, get } from '../db.ts';

/**
 * Workspace hiện tại của mỗi yêu cầu (mỗi khách một workspace). Đặt trong authMiddleware (người dùng) hoặc
 * khi xử lý việc của Agent (theo workspace của việc đó). Mọi truy vấn dữ liệu khách phải lọc theo ws().
 */
const store = new AsyncLocalStorage<{ ws: number }>();

export function runInWorkspace<T>(ws: number, fn: () => T): T {
  return store.run({ ws }, fn);
}

/** Workspace hiện tại. Gọi ngoài ngữ cảnh workspace là lỗi lập trình: báo lỗi thay vì đọc nhầm dữ liệu của mọi khách. */
export function ws(): number {
  const s = store.getStore();
  if (!s) throw new Error('Không xác định được workspace cho thao tác này.');
  return s.ws;
}

export const wsOrNull = (): number | null => store.getStore()?.ws ?? null;

export type Workspace = { id: number; name: string; muse_account_id: number | null; archived: number; created_at: string };

export const workspaceById = (id: number) => get<Workspace>('SELECT * FROM workspaces WHERE id = @id', { id });
export const activeWorkspaces = () => all<Workspace>('SELECT * FROM workspaces WHERE archived = 0 ORDER BY id');

/** Chạy fn lần lượt trong từng workspace đang hoạt động (cho tác vụ nền). */
export function forEachWorkspace<T>(fn: (w: Workspace) => T): T[] {
  return activeWorkspaces().map((w) => runInWorkspace(w.id, () => fn(w)));
}

/** Đối thủ có thuộc workspace hiện tại không (chặn truy cập chéo theo id). */
export const competitorInWs = (competitorId: number | null | undefined): boolean =>
  competitorId != null && !!get('SELECT 1 FROM competitors WHERE id = @id AND workspace_id = @w', { id: competitorId, w: ws() });

/** Điều kiện SQL: cột competitor_id thuộc workspace hiện tại. */
export const inWs = (col: string) => `${col} IN (SELECT id FROM competitors WHERE workspace_id = ${Number(ws())})`;
