import { spawn } from 'node:child_process';
import { mkdirSync, openSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { all, get, run, DATA_DIR } from '../db.ts';
import { COMMENT_KINDS } from '../registry.ts';
import { nowDb, parseJson } from '../util.ts';
import { computeAlerts } from './alerts.ts';
import { AD_ITEM_FORMAT, adInputs, ANALYSIS_RULES, applyAd, applyPost, enrichmentContext, POST_ITEM_FORMAT, postInputs, type AdResult, type PostResult } from './enrich.ts';
import { enrichPending } from './enrich.ts';
import { accountById, accountOfWs, accountWsIds, listAccounts, scanKickAt, updateAccount, type MuseAccount } from './museAccounts.ts';
import { getSettings } from './settings.ts';
import { activeWorkspaces, inWs, runInWorkspace, ws } from './workspace.ts';

/**
 * Phân tích bằng một chat Agent riêng: Radar chia bài chưa phân tích thành từng việc, nhắn chat phân tích vào lấy việc
 * qua get_analysis_tasks và nộp nhãn qua submit_analysis. Việc phân tích nằm ở bảng riêng, không lẫn với việc quét.
 */
const JOB_POSTS = 20;
const JOB_ADS = 30;
const JOB_COMMENTS = 100;
const SENTIMENTS = ['positive', 'neutral', 'negative'];

type JobRow = { id: number; post_ids: string; ad_ids: string; comment_ids: string; status: string; attempts: number; created_at: string; claimed_at: string | null; workspace_id: number; muse_account_id: number | null };
type CommentResult = { id?: number; kind?: string; sentiment?: string; topic?: string };

/** Comment chưa phân loại của bài đã phân tích (comment đến sau, hoặc ngoài 20 comment đầu), kèm ngữ cảnh bài. */
function commentInputs(ids: number[]) {
  if (!ids.length) return [];
  return all<{ id: number; text: string; post_id: number; brand: string; topic: string | null; caption: string | null }>(
    `SELECT cm.id, cm.text, cm.post_id, c.name brand, p.topic, substr(p.caption, 1, 200) caption
     FROM comments cm JOIN posts p ON p.id = cm.post_id JOIN competitors c ON c.id = p.competitor_id
     WHERE cm.id IN (${ids.map(Number).join(',')})`,
  ).map((r) => ({ id: r.id, text: r.text.length > 300 ? r.text.slice(0, 300) + '…' : r.text, bai: { id: r.post_id, thuong_hieu: r.brand, chu_de: r.topic, caption: r.caption } }));
}

/** Workspace hiện tại phân tích bằng chat Agent (tài khoản của nó có link chat phân tích) hay bằng AI trong Cài đặt. */
export function museAnalysisOn(acc: MuseAccount | undefined = accountOfWs()): boolean {
  return getSettings().analysis_engine === 'muse' && !!acc?.analysis_chat_url;
}

/** Chia bài/quảng cáo chưa phân tích của workspace hiện tại thành việc mới. Bài đang nằm trong việc chờ/đang làm thì không chia lại. */
export function planAnalysis(): number {
  const w = ws();
  // Nhận rồi mà 90 phút chưa nộp: trả về hàng chờ, quá 3 lần thì bỏ.
  run(`UPDATE analysis_jobs SET status = CASE WHEN attempts >= 3 THEN 'failed' ELSE 'pending' END,
         error = CASE WHEN attempts >= 3 THEN 'Agent nhận 3 lần nhưng không nộp' ELSE error END
       WHERE status = 'claimed' AND claimed_at < datetime('now', '-90 minutes')`);
  const busyPosts = new Set<number>();
  const busyAds = new Set<number>();
  const busyComments = new Set<number>();
  // Bài trong việc lỗi hẳn trong 24 giờ qua cũng tạm bỏ qua, tránh giao đi giao lại một bài lỗi.
  for (const j of all<JobRow>("SELECT post_ids, ad_ids, comment_ids FROM analysis_jobs WHERE status IN ('pending', 'claimed') OR (status = 'failed' AND created_at >= datetime('now', '-1 day'))")) {
    for (const id of parseJson<number[]>(j.post_ids, [])) busyPosts.add(id);
    for (const id of parseJson<number[]>(j.ad_ids, [])) busyAds.add(id);
    for (const id of parseJson<number[]>(j.comment_ids, [])) busyComments.add(id);
  }
  // Comment lẻ vừa giao trong 24 giờ mà Agent bỏ sót thì đợi hôm sau mới giao lại, tránh gọi Agent liên tục vì vài comment khó.
  for (const j of all<JobRow>("SELECT comment_ids FROM analysis_jobs WHERE status = 'done' AND finished_at >= datetime('now', '-1 day')")) {
    for (const id of parseJson<number[]>(j.comment_ids, [])) busyComments.add(id);
  }
  const posts = all<{ id: number }>(`SELECT id FROM posts WHERE enriched_at IS NULL AND ${inWs('competitor_id')} ORDER BY posted_at DESC`).map((r) => r.id).filter((id) => !busyPosts.has(id));
  const ads = all<{ id: number }>(`SELECT id FROM ads WHERE enriched_at IS NULL AND ${inWs('competitor_id')} ORDER BY last_seen_at DESC`).map((r) => r.id).filter((id) => !busyAds.has(id));
  let n = 0;
  for (let i = 0; i < posts.length; i += JOB_POSTS) {
    run('INSERT INTO analysis_jobs(post_ids, workspace_id) VALUES (@p, @w)', { p: posts.slice(i, i + JOB_POSTS), w });
    n++;
  }
  for (let i = 0; i < ads.length; i += JOB_ADS) {
    run('INSERT INTO analysis_jobs(ad_ids, workspace_id) VALUES (@a, @w)', { a: ads.slice(i, i + JOB_ADS), w });
    n++;
  }
  // Comment chưa phân loại của bài ĐÃ phân tích (bài chưa phân tích thì comment đi cùng việc của bài đó).
  const comments = all<{ id: number }>(
    `SELECT cm.id FROM comments cm JOIN posts p ON p.id = cm.post_id
     WHERE cm.kind IS NULL AND p.enriched_at IS NOT NULL AND TRIM(cm.text) <> '' AND ${inWs('p.competitor_id')} ORDER BY cm.id`,
  ).map((r) => r.id).filter((id) => !busyComments.has(id));
  for (let i = 0; i < comments.length; i += JOB_COMMENTS) {
    run('INSERT INTO analysis_jobs(comment_ids, workspace_id) VALUES (@c, @w)', { c: comments.slice(i, i + JOB_COMMENTS), w });
    n++;
  }
  return n;
}

const SUBMIT_HELP = `Nộp bằng submit_analysis với tham số đúng mẫu JSON:
{"task_id": <task_id>, "posts": [${POST_ITEM_FORMAT}], "ads": [${AD_ITEM_FORMAT}], "comments": [{"id": id của comment, "kind": "${COMMENT_KINDS.join('|')}", "sentiment": "positive|neutral|negative", "topic": "chủ đề ngắn"}]}
Chỉ điền mảng ứng với phần có trong dữ liệu, mảng khác để []. "comments" ở cấp ngoài dành cho phần "comments" của dữ liệu (comment lẻ của bài đã phân tích, chỉ phân loại comment, không phân tích lại bài).`;

/** Agent lấy việc phân tích: mỗi lần một việc để kết quả trả về không quá dài. */
const inList = (ids: number[]) => (ids.length ? ids.join(',') : '0');
const pendingOf = (ids: number[]) => get<{ n: number }>(`SELECT COUNT(*) n FROM analysis_jobs WHERE status = 'pending' AND workspace_id IN (${inList(ids)})`)!.n;

/** Chia việc cho mọi workspace của tài khoản nếu chưa có việc chờ. */
function planForAccount(ids: number[]): void {
  if (pendingOf(ids)) return;
  for (const id of ids) runInWorkspace(id, planAnalysis);
}

export function claimAnalysis(acc: MuseAccount): string {
  const ids = accountWsIds(acc.id);
  planForAccount(ids);
  const job = get<JobRow>(`SELECT * FROM analysis_jobs WHERE status = 'pending' AND workspace_id IN (${inList(ids)}) ORDER BY id LIMIT 1`);
  if (!job) return 'Không còn việc phân tích nào. Dừng tại đây.';
  run("UPDATE analysis_jobs SET status = 'claimed', claimed_at = @at, attempts = attempts + 1, muse_account_id = @a WHERE id = @id", { id: job.id, at: nowDb(), a: acc.id });
  const posts = postInputs(parseJson<number[]>(job.post_ids, []));
  const ads = adInputs(parseJson<number[]>(job.ad_ids, []));
  const comments = commentInputs(parseJson<number[]>(job.comment_ids, []));
  const left = pendingOf(ids);
  // Ngữ cảnh phân loại của đúng khách sở hữu dữ liệu trong việc này.
  const ctx = runInWorkspace(job.workspace_id, enrichmentContext);
  return [
    `Việc phân tích task_id = ${job.id}: ${posts.length} bài, ${ads.length} quảng cáo, ${comments.length} comment lẻ. ${left ? `Còn ${left} việc: nộp xong việc này thì gọi get_analysis_tasks lấy việc tiếp.` : 'Đây là việc cuối.'}`,
    ctx ? `\nNgữ cảnh:\n${ctx}` : '',
    `\nCách làm: đọc caption và comment, gắn nhãn cho từng bài (và từng comment của bài), từng quảng cáo, từng comment lẻ (dùng "bai" đi kèm làm ngữ cảnh). Chỉ dựa vào dữ liệu dưới đây, không mở trình duyệt, không gọi get_tasks.\n${ANALYSIS_RULES}`,
    `\n${SUBMIT_HELP}`,
    `\nDữ liệu:\n${JSON.stringify({ posts, ads, comments })}`,
  ].join('\n');
}

const norm = (v: unknown, allowed: readonly string[], fallback: string | null) => (typeof v === 'string' && allowed.includes(v) ? v : fallback);

/** Agent nộp kết quả phân tích. Bài thiếu trong kết quả sẽ được chia vào việc sau. */
export function submitAnalysis(acc: MuseAccount, jobId: number, data: { posts?: PostResult[]; ads?: AdResult[]; comments?: CommentResult[] }): string {
  const ids = accountWsIds(acc.id);
  const job = get<JobRow>('SELECT * FROM analysis_jobs WHERE id = @id', { id: jobId });
  if (!job || !ids.includes(job.workspace_id)) throw new Error(`Không có việc phân tích #${jobId}. Kiểm tra lại task_id trong get_analysis_tasks.`);
  if (job.status === 'done') return `Việc phân tích #${jobId} đã nộp trước đó, bỏ qua. Gọi get_analysis_tasks lấy việc tiếp.`;
  try {
    const dir = path.join(DATA_DIR, 'logs', 'muse-analysis');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, `job-${jobId}_${Date.now()}.json`), JSON.stringify(data, null, 1));
    for (const f of readdirSync(dir)) if (Date.now() - statSync(path.join(dir, f)).mtimeMs > 14 * 86_400_000) unlinkSync(path.join(dir, f));
  } catch { /* ghi log lỗi không chặn việc nộp */ }

  const postIds = parseJson<number[]>(job.post_ids, []);
  const adIds = parseJson<number[]>(job.ad_ids, []);
  const posts = new Map((Array.isArray(data.posts) ? data.posts : []).map((p) => [Number(p?.id), p]));
  const ads = new Map((Array.isArray(data.ads) ? data.ads : []).map((a) => [Number(a?.id), a]));
  const cmts = new Map((Array.isArray(data.comments) ? data.comments : []).map((c) => [Number(c?.id), c]));
  const commentIds = parseJson<number[]>(job.comment_ids, []);
  if (!posts.size && !ads.size && !cmts.size) throw new Error('Không thấy kết quả. Nộp lại với "posts", "ads" hoặc "comments" là mảng JSON đúng mẫu trong get_analysis_tasks.');

  let okPosts = 0;
  let okAds = 0;
  let okComments = 0;
  for (const id of commentIds) {
    const c = cmts.get(id);
    if (!c) continue; // comment bị bỏ sót: lần lên việc sau tự giao lại
    run('UPDATE comments SET kind = @kind, sentiment = @sentiment, topic = @topic WHERE id = @id', {
      id, kind: norm(c.kind, COMMENT_KINDS, 'other'), sentiment: norm(c.sentiment, SENTIMENTS, null), topic: c.topic ?? null,
    });
    okComments++;
  }
  const missedComments = commentIds.length - okComments;
  const missing: number[] = [];
  for (const id of postIds) {
    const r = posts.get(id);
    if (!r) { missing.push(id); continue; }
    const commentIds = new Set(all<{ id: number }>('SELECT id FROM comments WHERE post_id = @id', { id }).map((c) => c.id));
    applyPost({
      ...r, id,
      comments: (Array.isArray(r.comments) ? r.comments : []).map((c) => ({ ...c, kind: norm(c?.kind, COMMENT_KINDS, 'other')!, sentiment: norm(c?.sentiment, SENTIMENTS, null) ?? undefined })),
    }, commentIds);
    okPosts++;
  }
  for (const id of adIds) {
    const r = ads.get(id);
    if (!r) { missing.push(id); continue; }
    applyAd({ ...r, id });
    okAds++;
  }
  const result = { posts: okPosts, ads: okAds, comments: okComments, missing: missing.length + missedComments };
  run("UPDATE analysis_jobs SET status = 'done', finished_at = @at, result = @r, error = @e WHERE id = @id", {
    id: jobId, at: nowDb(), r: result, e: result.missing ? `thiếu ${result.missing} mục, sẽ giao lại` : null,
  });
  computeAlerts();
  const left = pendingOf(ids);
  return `Đã nhận việc phân tích #${jobId}: ${okPosts} bài, ${okAds} quảng cáo, ${okComments} comment.${result.missing ? ` Thiếu ${result.missing} mục${missing.length ? ` (id ${missing.slice(0, 10).join(', ')})` : ''}, Radar sẽ giao lại sau.` : ''} ${left ? `Còn ${left} việc: gọi get_analysis_tasks lấy việc tiếp.` : 'Hết việc, dừng tại đây.'}`;
}

/** Trạng thái phân tích của workspace hiện tại. */
export function analysisStatus() {
  const acc = accountOfWs();
  return {
    engine: getSettings().analysis_engine,
    chat_url: acc?.analysis_chat_url ?? null,
    counts: all<{ status: string; n: number }>('SELECT status, COUNT(*) n FROM analysis_jobs WHERE workspace_id = @w GROUP BY status', { w: ws() }),
    waiting_posts: get<{ n: number }>(`SELECT COUNT(*) n FROM posts WHERE enriched_at IS NULL AND ${inWs('competitor_id')}`)!.n,
    // Đổi sang dạng giờ của database (UTC, "YYYY-MM-DD HH:MM:SS") cho giao diện đọc giống các mốc khác.
    last_kick: acc?.analysis_kick_at ? new Date(acc.analysis_kick_at).toISOString().replace('T', ' ').slice(0, 19) : null,
    jobs: all('SELECT id, status, attempts, created_at, claimed_at, finished_at, result, error, json_array_length(post_ids) posts, json_array_length(ad_ids) ads, json_array_length(comment_ids) comments FROM analysis_jobs WHERE workspace_id = @w ORDER BY id DESC LIMIT 30', { w: ws() }),
  };
}

// ---------- gọi chat phân tích ----------

export const ANALYSIS_KICK_MSG = 'Đây là chat phân tích của Radar. Chỉ dùng 2 tool get_analysis_tasks và submit_analysis của connector Radar. KHÔNG gọi get_tasks, KHÔNG mở trình duyệt. Gọi get_analysis_tasks, gắn nhãn theo hướng dẫn trong kết quả, nộp bằng submit_analysis (tham số JSON đúng mẫu). Nộp xong thì gọi get_analysis_tasks lại, lặp tới khi hết việc.';

const minutesSince = (iso: string | undefined) => (iso ? (Date.now() - (Date.parse(iso) || 0)) / 60_000 : Infinity);

/**
 * Nhắn chat phân tích vào làm. Không gọi khi: chưa có link chat, không có việc, đang có việc làm dở,
 * vừa gọi trong 20 phút, hoặc hồ sơ InviBrowser đang được dùng để gọi chat quét (trong 4 phút).
 */
export function kickAnalysis(account: MuseAccount | undefined, force = false): string {
  const acc = accountById(account?.id);
  if (!acc) return 'Workspace này chưa gán tài khoản Agent.';
  if (!acc.analysis_chat_url) return `${acc.name} chưa có link chat phân tích.`;
  const ids = accountWsIds(acc.id);
  planForAccount(ids);
  const pending = pendingOf(ids);
  if (!pending) return 'Không có việc phân tích nào chờ.';
  if (!force && get(`SELECT id FROM analysis_jobs WHERE status = 'claimed' AND claimed_at >= datetime('now', '-30 minutes') AND workspace_id IN (${inList(ids)})`)) return 'Agent đang làm dở việc phân tích, chưa gọi thêm.';
  if (!force && minutesSince(acc.analysis_kick_at ?? undefined) < 20) return 'Vừa gọi chat phân tích, đợi lượt sau.';
  if (minutesSince(scanKickAt(acc) ?? undefined) < 4) return 'Hồ sơ Agent đang được dùng để gọi chat khác, đợi lượt sau.';
  updateAccount(acc.id, { analysis_kick_at: new Date().toISOString() });
  mkdirSync(path.join(DATA_DIR, 'logs'), { recursive: true });
  const log = openSync(path.join(DATA_DIR, 'logs', 'muse-kick.log'), 'a');
  const child = spawn(process.execPath, ['scripts/muse-chat.mjs', 'send', ANALYSIS_KICK_MSG], {
    cwd: process.cwd(), detached: true, stdio: ['ignore', log, log], windowsHide: true,
    env: { ...process.env, ...museEnv(acc), SHOT_DIR: path.join(DATA_DIR, 'logs'), TAIL: '400', MUSE_AUTO_CLOSE: '1', MUSE_WAIT_CLAIM: '1', MUSE_CLAIM_KIND: 'analysis', MUSE_CHAT_URL: acc.analysis_chat_url },
  });
  child.unref();
  return `Đã nhắn chat phân tích của ${acc.name} (${pending} việc chờ).`;
}

/** Biến môi trường cho scripts/muse-chat.mjs: mở đúng hồ sơ InviBrowser của tài khoản, chờ đúng tài khoản nhận việc. */
export function museEnv(acc: MuseAccount): Record<string, string> {
  return { MUSE_ACCOUNT_ID: String(acc.id), ...(acc.invi_profile_id ? { MUSE_PROFILE_ID: acc.invi_profile_id } : {}) };
}

/**
 * Tác vụ "AI phân tích" mỗi 30 phút, theo từng workspace: tài khoản Agent của workspace có chat phân tích thì chia việc
 * cho chat đó, không thì dùng AI trong Cài đặt. Sau đó gọi chat phân tích của từng tài khoản còn việc chờ.
 */
export async function runAllAnalysis(): Promise<string> {
  const list = activeWorkspaces();
  const out: string[] = [];
  for (const w of list) {
    try {
      const msg = await runInWorkspace(w.id, async () => {
        if (!museAnalysisOn()) return enrichPending(30);
        const n = planAnalysis();
        return n ? `Chia ${n} việc phân tích mới.` : '';
      });
      if (msg) out.push(list.length > 1 ? `[${w.name}] ${msg}` : msg);
    } catch (e) {
      out.push(`[${w.name}] lỗi: ${(e as Error).message}`);
    }
  }
  if (getSettings().analysis_engine === 'muse') {
    for (const acc of listAccounts().filter((a) => !a.archived && a.analysis_chat_url && accountWsIds(a.id).length)) out.push(`${acc.name}: ${kickAnalysis(acc)}`);
  }
  return out.join('\n') || 'Không có gì cần phân tích.';
}
