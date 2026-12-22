import cron from 'node-cron';
import { all, get, run } from '../db.ts';
import { collectApi } from '../collectors/index.ts';
import { nowDb } from '../util.ts';
import { computeAlerts } from './alerts.ts';
import { runAllAnalysis } from './analysis.ts';
import { mediaMaintenance } from './media.ts';
import { watchTunnel } from './tunnel.ts';
import { scanInbox } from './importer.ts';
import { planTasks } from './museTasks.ts';
import { autoKickTick } from './museKick.ts';
import { generateReport } from './report.ts';
import { collectAffiliate } from './shopee.ts';
import { activeWorkspaces, runInWorkspace } from './workspace.ts';
import { autoFind, forFfmWorkspaces, planLeadJobs, processJobs } from './ffmJobs.ts';
import { computeLeadAlerts } from './ffmCare.ts';
import { ensureSupplierSeeds, syncPodDirectory } from './ffmSupplier.ts';
import { aiReviewIntents } from './intent.ts';

/** Chạy lần lượt cho từng workspace đang hoạt động, ghép kết quả theo tên khách. */
async function perWorkspace(fn: () => Promise<string> | string): Promise<string> {
  const list = activeWorkspaces();
  const out: string[] = [];
  for (const w of list) {
    try {
      const r = await runInWorkspace(w.id, fn);
      out.push(list.length > 1 ? `[${w.name}] ${r}` : String(r));
    } catch (e) {
      out.push(`[${w.name}] lỗi: ${(e as Error).message}`);
    }
  }
  return out.join('\n');
}

type JobDef = { label: string; description: string; cron: string; fn: () => Promise<string> | string };

export const JOBS: Record<string, JobDef> = {
  plan_muse: {
    label: 'Lên việc cho Agent',
    description: 'Tạo việc cho Agent khi tới hạn theo khoảng chờ của từng workflow (chỉnh ở trang Agent). Có việc chờ mà Agent đang rảnh thì gọi Agent vào làm luôn, không đợi lịch tự ghé.',
    cron: '*/10 * * * *',
    fn: () => [planTasks(), autoKickTick()].filter(Boolean).join('\n'),
  },
  import_inbox: {
    label: 'Nhập file (dự phòng)',
    description: 'Quét thư mục inbox, nhập file JSON nếu dùng cách lưu file thay cho connector.',
    cron: '*/5 * * * *',
    fn: () => {
      const r = scanInbox();
      if (!r.files) return 'Không có file mới.';
      return `${r.ok}/${r.files} file nhập thành công.\n${r.messages.join('\n')}\n${computeAlerts()}`;
    },
  },
  collect_api: {
    label: 'Thu thập qua API',
    description: 'Gọi Instagram Graph API, Threads API cho các kênh chọn cách thu thập bằng API.',
    cron: '0 6 * * *',
    fn: async () => `${await collectApi()}\n${computeAlerts()}`,
  },
  shopee_affiliate: {
    label: 'Shopee Affiliate API',
    description: 'Mỗi sáng lấy sản phẩm bán chạy của shop đối thủ và hàng hot theo từ khoá qua Shopee Affiliate API (cần App ID / Secret trong Cài đặt). Chưa có khoá thì bỏ qua.',
    cron: '30 6 * * *',
    fn: collectAffiliate,
  },
  enrich: {
    label: 'AI phân tích',
    description: 'Gắn chủ đề, format, hook, sản phẩm, khuyến mãi cho bài mới; angle cho quảng cáo; loại comment. Dùng chat phân tích của Agent nếu đã có link chat, không thì dùng AI trong Cài đặt.',
    cron: '*/30 * * * *',
    // Có chat phân tích Agent thì giao cho Agent; không thì dùng AI trong Cài đặt.
    fn: async () => `${await runAllAnalysis()}\n${computeAlerts()}`,
  },
  weekly_report: {
    label: 'Báo cáo tuần',
    description: 'Tạo báo cáo 7 ngày (PDF + Excel), lưu ở trang Báo cáo để tải về.',
    cron: '0 8 * * 1',
    fn: () => perWorkspace(() => generateReport(7, 'tuan')),
  },
  tunnel_watch: {
    label: 'Canh đường hầm',
    description: 'Mỗi 5 phút: nếu ngrok (đường cho Agent gọi vào Radar) bị tắt thì tự bật lại và báo cảnh báo.',
    cron: '*/5 * * * *',
    fn: watchTunnel,
  },
  media_cleanup: {
    label: 'Dọn ảnh',
    description: 'Mỗi đêm: xoá ảnh của bài cũ hơn 90 ngày (bài cũ chuyển sang xem bằng bản nhúng), thu nhỏ ảnh còn lớn về 480px WebP.',
    cron: '30 3 * * *',
    fn: mediaMaintenance,
  },
  alerts: {
    label: 'Tính cảnh báo',
    description: 'Bài viral, đợt quảng cáo, khuyến mãi, sản phẩm mới, creator mới.',
    cron: '10 * * * *',
    fn: computeAlerts,
  },
  lead_queue: {
    label: 'Tra cứu lead',
    description: 'Mỗi 2 phút: chạy hàng đợi tra dữ liệu shop Etsy (nhập list, đo lại volume, đọc review) theo nhịp giới hạn của nguồn, dừng khi chạm ngân sách lượt tháng của từng khách.',
    cron: '*/2 * * * *',
    fn: () => forFfmWorkspaces(() => processJobs(6)),
  },
  lead_plan: {
    label: 'Lên lịch đo lại lead',
    description: 'Mỗi sáng: xếp việc đo lại volume (shop Nóng/Ấm dày hơn) và đọc review 90 ngày cho shop đủ ngưỡng, trong ngân sách còn lại; tính cảnh báo lead.',
    cron: '15 5 * * *',
    fn: () => forFfmWorkspaces(() => `${planLeadJobs()} ${computeLeadAlerts()}`),
  },
  lead_alerts: {
    label: 'Cảnh báo lead',
    description: 'Mỗi giờ: lead vừa lên Nóng, review chê khâu xưởng tăng, đơn tăng mạnh, nghi đổi xưởng, tới hẹn liên hệ lại.',
    cron: '20 * * * *',
    fn: () => forFfmWorkspaces(computeLeadAlerts),
  },
  supplier_ref: {
    label: 'Số liệu tham khảo xưởng',
    description: 'Chủ nhật: cập nhật điểm đánh giá, số sản phẩm, giá tham khảo của các xưởng trong danh bạ chung từ PrintOnDemandDirectory (giấy phép CC BY 4.0, có ghi nguồn).',
    cron: '0 4 * * 0',
    fn: syncPodDirectory,
  },
  intent_ai: {
    label: 'AI chấm comment/bài tìm xưởng',
    description: 'Mỗi giờ: AI đọc lại các comment và bài trong group ở vùng lưng chừng (luật chưa chắc), trả mức P1–P4 kèm câu trích nguyên văn; tối đa 120 mục/ngày mỗi khách.',
    cron: '40 * * * *',
    fn: () => forFfmWorkspaces(() => aiReviewIntents()),
  },
  lead_autofind: {
    label: 'Tự tìm shop mới',
    description: 'Thứ Hai: tìm shop mới theo sản phẩm trong Hồ sơ xưởng và shop tương tự các shop điểm cao, trong giới hạn lượt/tuần (tắt khi để 0).',
    cron: '0 4 * * 1',
    fn: () => forFfmWorkspaces(autoFind),
  },
};

const tasks = new Map<string, cron.ScheduledTask>();
const running = new Set<string>();

export function ensureJobs(): void {
  ensureSupplierSeeds();
  // Báo cáo tuần mặc định tắt: người dùng tự tạo khi cần ở trang Báo cáo.
  for (const [name, def] of Object.entries(JOBS)) run('INSERT OR IGNORE INTO jobs(name, cron, enabled) VALUES (@name, @cron, @en)', { name, cron: def.cron, en: name !== 'weekly_report' });
}

export async function runJob(name: string): Promise<{ status: string; message: string }> {
  const def = JOBS[name];
  if (!def) throw new Error(`Không có tác vụ ${name}`);
  if (running.has(name)) return { status: 'skipped', message: 'Tác vụ đang chạy, bỏ qua lượt này.' };
  running.add(name);
  const started = nowDb();
  const runId = Number(run('INSERT INTO runs(job, started_at, status) VALUES (@job, @at, @st)', { job: name, at: started, st: 'running' }).lastInsertRowid);
  let status = 'ok';
  let message = '';
  try {
    message = String(await def.fn());
  } catch (e) {
    status = 'error';
    message = (e as Error).message;
  } finally {
    running.delete(name);
  }
  run('UPDATE runs SET finished_at = @at, status = @st, message = @msg WHERE id = @id', { id: runId, at: nowDb(), st: status, msg: message });
  run('UPDATE jobs SET last_run_at = @at, last_status = @st, last_message = @msg WHERE name = @name', { name, at: started, st: status, msg: message });
  run("DELETE FROM runs WHERE started_at < datetime('now', '-30 days')");
  return { status, message };
}

export function schedule(name: string): void {
  tasks.get(name)?.stop();
  tasks.delete(name);
  const row = get<{ cron: string; enabled: number }>('SELECT cron, enabled FROM jobs WHERE name = @name', { name });
  if (!row || !row.enabled || !cron.validate(row.cron)) return;
  tasks.set(name, cron.schedule(row.cron, () => void runJob(name), { timezone: 'Asia/Ho_Chi_Minh' }));
}

export function startScheduler(): void {
  ensureJobs();
  for (const r of all<{ name: string }>('SELECT name FROM jobs')) if (JOBS[r.name]) schedule(r.name);
}

export function listJobs() {
  return all<{ name: string; cron: string; enabled: number; last_run_at: string | null; last_status: string | null; last_message: string | null }>('SELECT * FROM jobs')
    .filter((j) => JOBS[j.name])
    .map((j) => ({ ...j, label: JOBS[j.name].label, description: JOBS[j.name].description, default_cron: JOBS[j.name].cron, running: running.has(j.name) }));
}

export const validCron = (expr: string): boolean => cron.validate(expr);
