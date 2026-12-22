import { randomBytes } from 'node:crypto';
import { all, get, run } from '../db.ts';
import { DEFAULT_CONTEXTS } from './contexts.ts';
import { ensureWorkflows } from './museTasks.ts';
import { ensureJobs } from './scheduler.ts';
import { getSetting, saveSettings } from './settings.ts';
import { backfillFoundation, dual } from './obs.ts';

export const newMcpKey = () => randomBytes(24).toString('base64url');

/** Ngữ cảnh mặc định cho một workspace mới (hoặc workspace chưa có ngữ cảnh). */
export function seedContexts(workspaceId: number): void {
  if (get('SELECT id FROM context_profiles WHERE workspace_id = @w LIMIT 1', { w: workspaceId })) return;
  for (const c of DEFAULT_CONTEXTS) {
    run('INSERT INTO context_profiles(name, description, scope, prompt, is_default, workspace_id) VALUES (@name, @description, @scope, @prompt, @is_default, @w)', { ...c, w: workspaceId });
  }
}

export function bootstrap(): void {
  ensureJobs();
  ensureWorkflows();
  if (!getSetting('mcp_key')) saveSettings({ mcp_key: newMcpKey() });
  // start-radar.ps1 truyền địa chỉ ngrok cố định vào đây, nên trang Muse luôn hiện đúng URL connector.
  if (process.env.PUBLIC_BASE_URL && /^https:\/\//.test(process.env.PUBLIC_BASE_URL)) {
    saveSettings({ public_base_url: process.env.PUBLIC_BASE_URL.replace(/\/+$/, '') });
  }
  for (const w of all<{ id: number }>('SELECT id FROM workspaces')) seedContexts(w.id);
  // Nền móng FFM: chép dữ liệu cũ sang bảng quan sát (chạy lại nhiều lần vẫn ra cùng kết quả; lỗi không chặn khởi động).
  dual('backfill', () => { const st = backfillFoundation(); if (st.obs_added) console.log('[nền móng] chép dữ liệu cũ:', JSON.stringify(st)); });
  if (!process.env.RADAR_NO_SCHEDULER) void import('./derive.ts').then((m) => m.refreshDerived()).then((r) => console.log('[dữ kiện suy ra]', JSON.stringify(r))).catch((e) => console.error('[dữ kiện suy ra]', e.message));
}
