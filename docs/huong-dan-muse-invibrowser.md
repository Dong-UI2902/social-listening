# Dùng Muse (Agent) với InviBrowser cho một tool tự viết

Tài liệu chuyển giao, rút từ dự án Social Listening (trước là Radar Đối Thủ). Project khác đọc file này là áp dụng được ngay: có kiến trúc, quy trình cài đặt, code mẫu chạy được và các bài học thực tế.

---

## 1. Ý tưởng

**Muse** là một agent AI chạy trên cloud (muse.ai). Muse có trình duyệt cloud riêng, đọc được web, chạy theo lịch và gọi được tool bên ngoài qua **connector MCP**.

**InviBrowser** là trình duyệt quản lý nhiều hồ sơ (profile), chạy trên máy mình. Nó có **Local API** để mở hoặc đóng hồ sơ và trả về địa chỉ CDP để điều khiển bằng Playwright.

Ghép hai thứ:

```
            (1) theo lịch, hoặc tool "gọi" qua InviBrowser
   Muse (cloud) ───────────── get_tasks ──────────────▶  Tool của mình
   trình duyệt cloud                                      /mcp/<khoá>
   đã đăng nhập tài khoản xem   ◀──── danh sách việc ────  (Express, qua ngrok)
        │                                                     ▲
        │ (2) tự mở web, đọc dữ liệu                          │
        └────────── submit_results / report_problem ──────────┘
                                                              │
   InviBrowser (máy mình) ── hồ sơ đã đăng nhập muse.ai ──────┘
   tool mở hồ sơ ẩn → vào chat Muse → gõ "chạy ngay" → đóng hồ sơ
```

- **Tool là nơi giữ hàng đợi việc.** Tool quyết định việc gì, khi nào, bao nhiêu việc mỗi lượt. Muse chỉ hỏi việc, làm và nộp.
- **Muse không cần biết logic nghiệp vụ.** Mỗi việc tự mang theo hướng dẫn: các bước (`steps`), cách vào từng nền tảng (`access`) và mẫu dữ liệu cần nộp.
- **InviBrowser dùng để "đánh thức" Muse** khi có việc gấp, không phải đợi lịch. Tool mở hồ sơ InviBrowser (đã đăng nhập muse.ai), gõ một tin nhắn vào chat Muse, rồi đóng hồ sơ. Muse chạy trên cloud, nên đóng cửa sổ không làm dừng việc.

---

## 2. Thành phần cần có

| Thành phần | Vai trò | Ghi chú |
|---|---|---|
| Tool (Node + Express) | Hàng đợi việc, connector MCP, lưu kết quả | Chạy local cổng 8787 |
| Đường hầm công khai | Muse ở cloud gọi vào máy mình | ngrok có domain cố định (bản free có 1 domain), hoặc Cloudflare Tunnel |
| Tài khoản Muse | Agent làm việc | Mỗi tài khoản có lịch, chat riêng |
| Trình duyệt cloud của Muse | Nơi Muse mở web | Người dùng **tự đăng nhập** các tài khoản phụ chỉ để xem (Facebook, Instagram, Shopee...) |
| InviBrowser + Local API key | Mở hồ sơ để gọi Muse ngay | Khoá để trong `.env` (`INVI_API_KEY`), không bao giờ in ra |
| Hồ sơ InviBrowser đã đăng nhập muse.ai | Cửa vào chat Muse | Mỗi tài khoản Muse một hồ sơ |
| `playwright-core` | Điều khiển hồ sơ qua CDP | Không cần tải trình duyệt của Playwright |

`.env` tối thiểu:

```
INVI_API_KEY=...            # Local API key của InviBrowser
NGROK_DOMAIN=ten-ban.ngrok-free.dev
API_PORT=8787
```

---

## 3. Connector MCP: phía tool

Muse nói chuyện với tool qua **MCP Streamable HTTP**, trả JSON thuần (không cần SSE).

### 3.1 Địa chỉ và xác thực

- Địa chỉ: `https://<domain>/mcp/<khoá>`. Khoá nằm ngay trong đường dẫn vì giao diện "Add custom connector" của Muse dễ dán nhất.
- Cũng nhận header `Authorization: Bearer <khoá>` hoặc `X-API-Key`, vì mỗi client gửi một kiểu.
- Mỗi tài khoản Muse một khoá. **Khoá quyết định tài khoản**, tài khoản quyết định thấy việc và dữ liệu nào.
- Sai khoá thì trả `401` kèm `WWW-Authenticate`. Không phải `POST` thì trả `405`. Notification (không có `id`) thì trả `202`.

### 3.2 Bộ tool nên có

| Tool | Dùng khi | Trả về |
|---|---|---|
| `get_tasks` | Đầu mỗi lượt chạy, **chỉ gọi 1 lần** | Văn bản: số việc + JSON danh sách việc. Không có việc thì "Không có việc nào. Dừng tại đây." |
| `submit_results` | Ngay sau mỗi việc | Câu xác nhận: đã nhận bao nhiêu bản ghi |
| `report_problem` | Không làm được (đòi đăng nhập, CAPTCHA, lỗi) | Có `rate_limited` + `platform` để tool tạm dừng nền tảng |
| `query_xxx` (tuỳ chọn) | Người dùng hỏi Muse về dữ liệu đã thu | Chỉ đọc, giới hạn theo tài khoản |
| `get_analysis_tasks` / `submit_analysis` (tuỳ chọn) | Dùng Muse làm "AI phân tích" trong một chat riêng | Dữ liệu cần gắn nhãn + mẫu JSON |

`initialize` trả `instructions` là bộ **quy tắc chung** (mục 5). Muse đọc phần này mỗi lần kết nối.

### 3.3 Code mẫu tối giản (Express, chạy được)

```js
// server/mcp.mjs
import express from 'express';

const SUPPORTED = ['2025-06-18', '2025-03-26', '2024-11-05'];
const RULES = `Bạn đang làm việc cho <Tên tool>. Chỉ đọc: không like, comment, follow, nhắn tin, mua...
Mỗi lượt chỉ gọi get_tasks một lần. Xong mỗi việc gọi submit_results ngay. ...`;

const TOOLS = [
  { name: 'get_tasks', description: 'Nhận việc cần làm. Gọi đầu tiên mỗi lần chạy. Không có việc thì dừng.',
    inputSchema: { type: 'object', properties: {} } },
  { name: 'submit_results', description: 'Nộp kết quả một việc. Gọi ngay sau khi xong mỗi việc.',
    inputSchema: { type: 'object', required: ['task_id', 'data'],
      properties: { task_id: { type: 'integer' }, data: { type: 'object' } } } },
  { name: 'report_problem', description: 'Báo không làm được một việc. Bị chặn tạm thời thì rate_limited = true và platform.',
    inputSchema: { type: 'object', required: ['task_id', 'reason'],
      properties: { task_id: { type: 'integer' }, reason: { type: 'string' }, retry: { type: 'boolean' },
                    rate_limited: { type: 'boolean' }, platform: { type: 'string' } } } },
];

// Thay bằng tra database: khoá → tài khoản Muse
const accountByKey = (k) => (k && k === process.env.MCP_KEY ? { id: 1, name: 'Muse 1' } : null);

function callTool(name, args, acc) {
  if (name === 'get_tasks') {
    const tasks = claimTasks(acc);            // tự viết: chọn việc pending, đánh dấu claimed
    if (!tasks.length) return 'Không có việc nào. Dừng tại đây, lần chạy sau quay lại.';
    return `Có ${tasks.length} việc. Làm lần lượt, xong mỗi việc gọi submit_results.\n` + JSON.stringify(tasks, null, 2);
  }
  if (name === 'submit_results') return submitResults(acc, Number(args.task_id), args.data ?? {});
  if (name === 'report_problem') return reportProblem(acc, args);
  throw Object.assign(new Error(`Không có tool ${name}`), { code: -32602 });
}

function handle(msg, acc) {
  if (msg.id === undefined) return null;                       // notification
  const ok = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
  const fail = (code, message) => ({ jsonrpc: '2.0', id: msg.id, error: { code, message } });
  switch (msg.method) {
    case 'initialize': {
      const v = String(msg.params?.protocolVersion ?? '');
      return ok({ protocolVersion: SUPPORTED.includes(v) ? v : SUPPORTED[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'my-tool', version: '0.1.0' }, instructions: RULES });
    }
    case 'ping': return ok({});
    case 'tools/list': return ok({ tools: TOOLS });
    case 'tools/call':
      try {
        const text = callTool(msg.params?.name, msg.params?.arguments ?? {}, acc);
        return ok({ content: [{ type: 'text', text }], isError: false });
      } catch (e) {
        if (e.code === -32602) return fail(-32602, e.message);
        return ok({ content: [{ type: 'text', text: `Lỗi: ${e.message}` }], isError: true });
      }
    default: return fail(-32601, `Không hỗ trợ ${msg.method}`);
  }
}

function endpoint(req, res) {
  const key = req.params.key ?? req.headers['x-api-key'] ?? (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
  const acc = accountByKey(String(key));
  if (!acc) return res.status(401).set('WWW-Authenticate', 'Bearer').json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Sai khoá connector' } });
  if (req.method !== 'POST') return res.set('Allow', 'POST').status(405).end();
  const out = Array.isArray(req.body) ? req.body.map((m) => handle(m, acc)).filter(Boolean) : handle(req.body, acc);
  if (out === null || (Array.isArray(out) && !out.length)) return res.status(202).end();
  res.json(out);
}

export const mcp = express.Router();
mcp.use(express.json({ limit: '20mb' }));   // bản nộp có thể lớn
mcp.all('/mcp/:key', endpoint);
mcp.all('/mcp', endpoint);
```

**Ghi log mọi lần Muse gọi vào** (bảng `muse_calls`: thời điểm, method, tool, ok, ghi chú, tài khoản). Đây là cách duy nhất biết Muse có ghé hay không, và dùng để tự gọi (mục 6).

---

## 4. Hàng đợi việc

### 4.1 Bảng `muse_tasks`

```sql
CREATE TABLE muse_tasks (
  id INTEGER PRIMARY KEY,
  workspace_id INTEGER,           -- nếu tool có nhiều khách
  type TEXT NOT NULL,             -- daily_scan | backfill | refresh_metrics | ad_library | custom ...
  competitor_id INTEGER,          -- hoặc đối tượng việc đó nhắm tới
  payload TEXT,                   -- JSON: channels, since, urls, keywords...
  status TEXT DEFAULT 'pending',  -- pending | claimed | done | failed | cancelled
  attempts INTEGER DEFAULT 0,
  claimed_at TEXT, claimed_by INTEGER, done_at TEXT, result_note TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
```

### 4.2 Một việc gửi cho Muse trông thế này

```json
{
  "task_id": 175,
  "type": "daily_scan",
  "label": "Quét bài đăng",
  "competitor": "Torriden",
  "steps": "Mở từng kênh trong \"channels\". Lấy mọi bài đăng từ \"since\" tới nay: url, posted_at, caption đầy đủ, metrics... Nộp vào trường \"posts\".",
  "access": { "facebook": "Dùng trình duyệt cloud, hồ sơ Default (đã đăng nhập tài khoản xem). Link bài: bấm vào dòng thời gian đăng..." },
  "post_format": { "platform": "facebook | instagram", "url": "link trực tiếp (bắt buộc)", "metrics": { "likes": 120, "views": null } },
  "channels": [{ "platform": "facebook", "url": "https://facebook.com/..." }],
  "since": "2026-12-08T00:00:00+07:00"
}
```

Nguyên tắc: **mỗi việc tự đủ thông tin**. Muse không cần nhớ gì giữa các lượt, và skill dán vào Muse giữ rất ngắn (mục 7).

### 4.3 Giữ cho Muse không bị quá tải, không bị chặn

Đây là những thứ đã học được khi chạy thật, nên làm ngay từ đầu:

- **Workflow theo lịch.** Mỗi loại việc có chu kỳ (ví dụ quét bài 24h, đọc lại số liệu 48h) và độ ưu tiên. Một tác vụ "lên việc" chạy mỗi 10 phút tạo việc khi tới hạn. Không tạo trùng khi việc cùng loại còn pending hoặc claimed.
- **Điểm nặng + ngân sách mỗi lượt.** Ví dụ quét lùi 3 điểm, quét ngày 2, đọc số 1. Mỗi lượt tối đa 12 điểm, 10 việc, 1 việc quét lùi. Một "lượt" là khoảng nửa chu kỳ hỏi việc: việc nhận trong 90 phút gần nhất tính chung. Muse xin bao nhiêu cũng mặc kệ, tool tự chia.
- **Trả lại việc bị bỏ dở.** Việc `claimed` quá 3 giờ chưa nộp thì về lại `pending`. Thử quá N lần thì `failed`.
- **Tạm dừng nền tảng khi bị chặn.** `report_problem` có `rate_limited: true` thì tạm dừng nền tảng đó 6 giờ. Bị chặn lại ngay khi vừa hết dừng thì gấp đôi (tối đa 24 giờ). Nộp thành công thì xoá chuỗi. Việc của nền tảng đang dừng không được giao.
- **Cần đăng nhập.** Kết quả có `failed_channels` với reason bắt đầu bằng "cần đăng nhập" thì ghi cờ `login_needed[platform]`. Hiện cảnh báo cho người dùng tự đăng nhập lại, và tạm không tự gọi Muse.
- **Kiểm tra chất lượng bản nộp.** Ví dụ Muse đôi khi bỏ dấu tiếng Việt: phát hiện bằng cách đếm đoạn dài không có ký tự có dấu nhưng nhiều từ tiếng Việt không dấu. Khi đó từ chối, trả lời "chép nguyên văn, giữ dấu", rồi giữ việc để Muse nộp lại.
- **Khớp trùng.** Dùng `url` (hoặc ID nền tảng) làm khoá duy nhất theo từng đối tượng. Muse nộp lại cùng bài thì cập nhật số liệu, không tạo bản mới.
- **Ảnh có hạn.** Link ảnh CDN (fbcdn, cdninstagram, tiktokcdn...) hết hạn sau vài giờ hoặc vài ngày: tải về ngay khi nhận.

---

## 5. Quy tắc chung gửi Muse (trong `initialize.instructions`)

Bản đang dùng, sửa tên tool cho hợp:

```
Bạn đang làm việc cho <Tên tool>.
Quy tắc chung:
- Chỉ đọc. Không like, comment, follow, nhắn tin, bấm mua, không đăng nhập thêm tài khoản nào.
- Chỉ ghi số hiển thị trên trang. Trang ghi "1,2K" thì ghi raw "1,2K", value 1200. Không thấy số thì để null. Không ước lượng.
- Ghi observed_at là lúc đọc số (ISO 8601, múi giờ +07:00).
- Chép NGUYÊN VĂN caption, comment, nội dung quảng cáo: giữ đủ dấu tiếng Việt, emoji, xuống dòng. Không bỏ dấu, không dịch, không tóm tắt.
- Trang đòi đăng nhập, CAPTCHA hoặc lỗi: gọi report_problem, chuyển sang việc khác. Không giải CAPTCHA.
- Bị chặn tạm thời (429, "Try again later", "thao tác quá nhanh"): dừng ngay, không thử lại, gọi report_problem với rate_limited = true và platform. Bỏ qua các việc khác cùng nền tảng trong lượt này.
- Đi chậm như người dùng thật: không mở quá nhiều trang liên tiếp, cuộn từ từ.
- Mỗi việc xong gọi submit_results ngay, không gom nhiều việc.
- Mỗi lượt chỉ gọi get_tasks một lần.
- Cách vào từng nền tảng ghi ở trường "access" của mỗi việc. Được dùng tài khoản xem người dùng đã đăng nhập sẵn, chỉ để đọc. Không tự nhập mật khẩu.
- Một kênh không đọc được thì vẫn nộp phần đọc được của kênh khác, ghi kênh đó vào failed_channels (platform, reason). Đòi đăng nhập thì reason bắt đầu bằng "cần đăng nhập".
```

### Kinh nghiệm viết `access` cho từng nền tảng

- **Chỉ rõ cách lấy link và ảnh**, vì Muse hay đọc trang ở dạng chữ nên mất link:
  - đọc `href` và `img src` bằng JavaScript hoặc công cụ đọc trang;
  - ảnh bìa video lấy từ `poster` hoặc `meta[property='og:image']`.
- **Facebook:** bấm dòng thời gian đăng để có permalink. CLI không đọc được fanpage người khác, nên phải dùng trình duyệt.
- **Instagram:** dùng Instagram CLI (liên kết qua Accounts Center) cho bài và số liệu, trình duyệt chỉ để lấy ảnh từ lưới.
- **TikTok:** ngày đăng giải từ ID video, không cần mở từng video: `new Date(Number(BigInt(id) >> 32n) * 1000)`. Đọc số theo `data-e2e`: `video-views`, `like-count`, `comment-count`, `share-count`.
- **Shopee:**
  - Phải đăng nhập một tài khoản phụ. Mỗi tài khoản chỉ được vài chục lượt xem mỗi ngày.
  - Đọc ngay trên thẻ sản phẩm, không mở từng sản phẩm. Lấy `shop_id` và `item_id` từ link dạng `-i.SHOP.ITEM`. Nhãn "Tài trợ" nghĩa là sản phẩm đang chạy quảng cáo.
- **Meta Ad Library:** không cần đăng nhập. Mở link đã lọc theo `view_all_page_id` thay vì tìm từ khoá.

---

## 6. Gọi Muse làm ngay bằng InviBrowser

Muse tự ghé theo lịch (mỗi 1–12 giờ). Khi có việc gấp, tool mở hồ sơ InviBrowser và nhắn vào chat Muse.

### 6.1 InviBrowser Local API

- Địa chỉ đọc từ `%APPDATA%\invibrowser\api.json` (`baseUrl`), mặc định `http://127.0.0.1:9812/api/v1`. Chỉ chấp nhận `127.0.0.1`.
- Header `Authorization: Bearer <INVI_API_KEY>`.
- Các endpoint đang dùng:

| Method | Đường dẫn | Dùng để |
|---|---|---|
| GET | `/me` | Kiểm tra khoá, quyền, gói |
| GET | `/profiles?limit=200&q=...` | Liệt kê hồ sơ (id, label, status, groupName, tags) |
| GET | `/profiles/{id}` | Xem hồ sơ đang `running` không |
| POST | `/profiles/{id}/launch` body `{ "headless": true }` | Mở hồ sơ, trả `data.cdpEndpoint` |
| POST | `/profiles/{id}/stop` | Đóng hồ sơ |

Phản hồi có dạng `{ success, data }` hoặc `{ success: false, error: { code, message } }`.

`scripts/invi.mjs`:

```js
// Gọi InviBrowser Local API. Khoá đọc từ .env, không bao giờ in ra.
import { readFileSync } from 'node:fs';
import path from 'node:path';

function loadKey() {
  if (process.env.INVI_API_KEY) return process.env.INVI_API_KEY;
  const m = readFileSync(path.resolve('.env'), 'utf8').match(/^INVI_API_KEY=(.+)$/m);
  if (!m) throw new Error('Không thấy INVI_API_KEY trong .env');
  return m[1].trim();
}
function baseUrl() {
  try {
    const j = JSON.parse(readFileSync(path.join(process.env.APPDATA ?? '', 'invibrowser', 'api.json'), 'utf8'));
    if (/^http:\/\/127\.0\.0\.1:\d+\/api\/v1$/.test(j.baseUrl)) return j.baseUrl;
  } catch {}
  return 'http://127.0.0.1:9812/api/v1';
}
export const BASE = baseUrl();
const KEY = loadKey();

export async function invi(method, p, body) {
  const res = await fetch(BASE + p, {
    method,
    headers: { Authorization: `Bearer ${KEY}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return null;
  const json = await res.json();
  if (!json.success) throw new Error(`${json.error.code}: ${json.error.message}`);
  return json;
}

// node scripts/invi.mjs me | profiles [từ khoá]
if (path.basename(process.argv[1] ?? '') === 'invi.mjs') {
  const [cmd, arg] = process.argv.slice(2);
  if (cmd === 'me') {
    const { data } = await invi('GET', '/me');
    console.log(JSON.stringify({ name: data.auth.name, scopes: data.auth.scopes, plan: data.plan }, null, 2));
  } else if (cmd === 'profiles') {
    const { data } = await invi('GET', `/profiles?limit=200${arg ? `&q=${encodeURIComponent(arg)}` : ''}`);
    for (const p of data) console.log([p.id, p.label, p.status, p.groupName ?? ''].join('\t'));
  }
}
```

### 6.2 Script nhắn chat Muse: `scripts/muse-chat.mjs`

```js
// node scripts/muse-chat.mjs open|read|send "<tin nhắn>"|click "<chữ trên nút>"
// Biến môi trường:
//   MUSE_PROFILE_ID   id hồ sơ InviBrowser đã đăng nhập muse.ai (bắt buộc)
//   MUSE_CHAT_URL     nhắn đúng chat này; "https://muse.ai/" = mở chat mới
//   MUSE_AUTO_CLOSE=1 hồ sơ đang đóng thì mở ẩn và đóng lại khi xong (đang mở sẵn thì không đóng)
//   MUSE_WAIT_CLAIM=1 với send: đợi tới khi Muse gọi get_tasks vào tool rồi mới đóng
//   TOOL_URL          mặc định http://127.0.0.1:8787
import { chromium } from 'playwright-core';
import { existsSync, readFileSync } from 'node:fs';
import { invi } from './invi.mjs';

const PROFILE_ID = process.env.MUSE_PROFILE_ID;
if (!PROFILE_ID) throw new Error('Thiếu MUSE_PROFILE_ID');
const AUTO_CLOSE = process.env.MUSE_AUTO_CLOSE === '1';
const WAIT_CLAIM = process.env.MUSE_WAIT_CLAIM === '1';
const TOOL = process.env.TOOL_URL ?? 'http://127.0.0.1:8787';
const CHAT_URL = (process.env.MUSE_CHAT_URL ?? '').trim();
const [cmd, rawArg] = process.argv.slice(2);
// "@file.txt": đọc tin nhắn từ file, tránh shell làm hỏng ngoặc kép và xuống dòng
const arg = rawArg?.startsWith('@') && existsSync(rawArg.slice(1)) ? readFileSync(rawArg.slice(1), 'utf8') : rawArg;
const log = (...a) => console.log(new Date().toISOString(), ...a);

const before = await invi('GET', `/profiles/${PROFILE_ID}`).catch(() => null);
const weOpened = before?.data?.status !== 'running';
const { data } = await invi('POST', `/profiles/${PROFILE_ID}/launch`, { headless: AUTO_CLOSE && weOpened });
const browser = await chromium.connectOverCDP(data.cdpEndpoint);
const context = browser.contexts()[0];

const norm = (u) => u.split(/[?#]/)[0].replace(/\/+$/, '');
let page = CHAT_URL ? context.pages().find((p) => norm(p.url()) === norm(CHAT_URL)) : context.pages().find((p) => p.url().includes('muse.ai'));
if (!page) {
  page = context.pages().find((p) => p.url().includes('muse.ai') || p.url() === 'about:blank') ?? (await context.newPage());
  await page.goto(CHAT_URL || 'https://muse.ai/', { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.waitForTimeout(5000);
}
await page.bringToFront();

// Đợi Muse nhận việc: tool phải có API trả thời điểm get_tasks gần nhất (hoặc việc có claimed_at mới).
async function waitForClaim(since, ms = 5 * 60_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const r = await (await fetch(`${TOOL}/api/muse/last-claim`)).json();   // { last_claim_at: ISO }
      if (r.last_claim_at && Date.parse(r.last_claim_at) >= since) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 10_000));
  }
  return false;
}

let code = 0;
try {
  if (cmd === 'open') {
    console.log('url:', page.url());
    await page.screenshot({ path: 'muse.png' });
  } else if (cmd === 'read') {
    console.log((await page.evaluate(() => document.body.innerText)).slice(-4000));
  } else if (cmd === 'send') {
    const sentAt = Date.now() - 5000;
    // Hộp thoại đang mở sẽ che ô nhập: đóng trước khi gõ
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
      if (!ok) code = 2;
      await page.waitForTimeout(20_000);   // Muse chạy trên cloud, đóng cửa sổ không dừng việc
    } else {
      let last = '';
      for (let i = 0; i < 40; i++) {      // đợi chữ trên trang ngừng thay đổi
        await page.waitForTimeout(3000);
        const now = String(await page.evaluate(() => document.body.innerText.length));
        if (now === last && i > 2) break;
        last = now;
      }
      console.log((await page.evaluate(() => document.body.innerText)).slice(-3000));
    }
  } else if (cmd === 'click') {
    await page.getByText(arg, { exact: false }).first().click();
  }
} finally {
  await browser.close();                                  // chỉ ngắt CDP
  if (AUTO_CLOSE && weOpened) await invi('POST', `/profiles/${PROFILE_ID}/stop`).catch(() => {});
}
process.exit(code);
```

### 6.3 Tin nhắn "gọi ngay"

```
Chạy task <Tên tool> ngay bây giờ, giống hệt một lần chạy theo lịch: gọi get_tasks của connector <Tên tool> một lần, làm lần lượt từng việc theo trường steps và access, nộp ngay sau mỗi việc. Lịch chạy giữ nguyên.
```

Từ server, chạy script dưới dạng tiến trình tách rời, ghi log ra file:

```js
import { spawn } from 'node:child_process';
import { openSync } from 'node:fs';
const out = openSync('data/logs/muse-kick.log', 'a');
spawn(process.execPath, ['scripts/muse-chat.mjs', 'send', KICK_MSG], {
  detached: true, stdio: ['ignore', out, out], windowsHide: true,
  env: { ...process.env, MUSE_PROFILE_ID: acc.invi_profile_id, MUSE_AUTO_CLOSE: '1', MUSE_WAIT_CLAIM: '1', MUSE_CHAT_URL: 'https://muse.ai/' },
}).unref();
```

Luôn mở **chat mới** (`https://muse.ai/`) cho việc quét. Không nhắn vào chat đang dùng cho việc khác.

### 6.4 Tự gọi: khi nào nên, khi nào không

Sau mỗi lần lên việc, chỉ tự gọi khi **không** rơi vào trường hợp nào dưới đây:

- tài khoản tắt tự gọi, hoặc chưa có hồ sơ InviBrowser;
- đang có cờ "cần đăng nhập";
- không có việc nhận được (hết ngân sách lượt, nền tảng đang dừng);
- còn việc đang `claimed` của tài khoản này (Muse đang làm dở);
- việc chờ mới tạo dưới 10 phút (đợi gom việc);
- Muse vừa ghé dưới 20 phút, hoặc lịch tự ghé sắp tới trong 30 phút;
- vừa bấm gọi tay dưới 10 phút, hoặc hồ sơ đang bận gọi chat phân tích;
- lần tự gọi trước cách dưới 60 phút;
- lần tự gọi trước Muse không vào nhận việc, và chưa đủ 180 phút.

"Lịch tự ghé sắp tới" tính bằng cách lấy lần `get_tasks` gần nhất **không** nằm trong 15 phút sau một lần gọi, rồi cộng chu kỳ `poll_hours`.

### 6.5 Chat phân tích (tuỳ chọn)

Dùng Muse thay API AI để gắn nhãn dữ liệu. Tạo **một chat riêng** trong Muse, lưu link chat cho tài khoản, rồi nhắn vào đúng link đó:

```
Đây là chat phân tích của <Tên tool>. Chỉ dùng 2 tool get_analysis_tasks và submit_analysis. KHÔNG gọi get_tasks, KHÔNG mở trình duyệt. Gọi get_analysis_tasks, gắn nhãn theo hướng dẫn, nộp bằng submit_analysis (JSON đúng mẫu). Nộp xong thì gọi lại, lặp tới khi hết việc.
```

Việc phân tích bị giữ quá 90 phút thì trả lại hàng đợi.

---

## 7. Skill dán vào Muse (bản ngắn)

Dán **một lần**. Danh sách đối thủ và việc cụ thể do `get_tasks` giao, nên không phải sửa skill khi thêm đối tượng mới.

```markdown
# Skill: <Tên tool>

## Lịch chạy
Chạy mỗi 3 giờ, cả ngày.

## Mỗi lần chạy
1. Gọi tool `get_tasks` của connector **<Tên tool>**.
2. Nếu trả về "Không có việc nào" thì dừng.
3. Làm lần lượt từng việc theo trường `steps` của việc đó. Đọc kỹ `channels`, `since`, `urls` hoặc `request`.
4. Xong mỗi việc gọi `submit_results` với `task_id` và dữ liệu thu được. Không gom nhiều việc vào một lần nộp.
5. Không làm được (đòi đăng nhập, CAPTCHA, trang lỗi) thì gọi `report_problem` rồi chuyển việc khác. Bị chặn tạm thời thì `rate_limited: true` và `platform`, bỏ qua các việc khác của nền tảng đó.
6. Mỗi lần chạy chỉ gọi `get_tasks` một lần.

## Quy tắc
- Chỉ đọc: không like, comment, follow, nhắn tin, bấm mua, không đăng nhập thêm tài khoản nào.
- Chỉ ghi số hiển thị trên trang. Không thấy số thì để null, không ước lượng.
- Không cần hỏi lại người dùng khi làm việc của <Tên tool>.
```

---

## 8. Cài đặt từng bước cho project mới

1. **Tool:** dựng Express, mount router `mcp` (mục 3.3), bảng `muse_tasks` và `muse_calls`, tác vụ lên việc mỗi 10 phút.
2. **Khoá connector:** sinh chuỗi ngẫu nhiên dài (`crypto.randomBytes(24).toString('base64url')`), lưu cho tài khoản Muse.
3. **Đường hầm:** `ngrok http --domain=<NGROK_DOMAIN> 8787`. Tự chạy khi bật máy: Windows Task Scheduler chạy một script PowerShell 30 giây sau khi đăng nhập. Script đó bật tool rồi bật ngrok nếu chưa chạy. Thêm một tác vụ định kỳ kiểm tra ngrok còn sống không.
4. **Thử connector** trước khi đưa cho Muse:
   ```powershell
   curl.exe -s -X POST "https://<domain>/mcp/<khoá>" -H "Content-Type: application/json" -d '{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/list\"}'
   ```
5. **Trong Muse:** Settings → Connectors → Add custom connector, dán `https://<domain>/mcp/<khoá>`. Dán skill ngắn (mục 7), đặt lịch.
6. **Trình duyệt cloud của Muse:** người dùng tự đăng nhập các tài khoản phụ chỉ để xem. Không dùng tài khoản chính.
7. **InviBrowser:** bật Local API, lấy key vào `.env`. Tạo hoặc chọn một hồ sơ, tự đăng nhập muse.ai trong hồ sơ đó. Lấy id hồ sơ:
   ```powershell
   node scripts/invi.mjs profiles muse
   ```
8. **Thử gọi:**
   ```powershell
   $env:MUSE_PROFILE_ID='<id hồ sơ>'; node scripts/muse-chat.mjs open
   ```
   Thấy ảnh `muse.png` là trang chat Muse thì gửi thử `send "Gọi get_tasks của connector <Tên tool>"`, rồi xem log `muse_calls`.

---

## 9. Nhiều khách, nhiều tài khoản Muse

Khi bán cho nhiều khách:

- Bảng `muse_accounts`: `name`, `mcp_key`, `invi_profile_id`, `poll_hours`, `backfills_per_run`, `analysis_chat_url`, `pauses`, `pause_streak`, `login_needed`, `kick_at`, `auto_kick_at`, `auto_kick`, `archived`.
- Mỗi workspace (khách) gán đúng một tài khoản Muse. Một tài khoản có thể phục vụ nhiều workspace.
- `get_tasks` chỉ giao việc của các workspace thuộc tài khoản gọi. `submit_results` và `report_problem` kiểm tra việc có thuộc tài khoản không (chặn nộp nhầm hoặc nộp hộ).
- Ngân sách lượt, tạm dừng nền tảng, cờ đăng nhập, mốc gọi đều tính **theo tài khoản**: mỗi tài khoản là một trình duyệt cloud riêng, bị chặn riêng.
- Tài khoản phục vụ nhiều khách thì mỗi việc mang theo "ngữ cảnh" của khách đó. Tool đọc dữ liệu (`query_xxx`) bắt buộc truyền `workspace_id`.

---

## 10. Vận hành và an toàn

**Không bao giờ:**
- in hoặc ghi log `INVI_API_KEY`, khoá connector, mật khẩu;
- để Muse tự nhập mật khẩu hay giải CAPTCHA. Người dùng tự đăng nhập;
- cho Muse làm thao tác ghi (like, follow, comment, nhắn tin, thêm giỏ, lưu voucher);
- khởi động lại tool khi Muse đang làm dở hoặc vừa được gọi.

**Trước khi khởi động lại tool**, kiểm tra cả ba điều:
- không còn `muse_tasks` hoặc việc phân tích ở trạng thái `claimed`;
- lần cuối Muse gọi vào đã lâu;
- không vừa gọi Muse (`kick_at`).

Nên khởi động lại qua tác vụ Task Scheduler, để server không phụ thuộc phiên terminal đang mở.

**Giao diện cho khách:** trang nào khách nhìn thấy thì ẩn tên "Muse", "InviBrowser" và nhà cung cấp AI. Gọi chung là "Agent".

**Theo dõi:**
- script xem `muse_calls` gần nhất;
- cảnh báo khi Agent quá 2 chu kỳ chưa ghé;
- `data/logs/muse-kick.log` cho các lần gọi qua InviBrowser.

**Lỗi hay gặp:**

| Hiện tượng | Nguyên nhân / cách xử lý |
|---|---|
| Muse báo không kết nối được connector | ngrok chết hoặc tool tắt. Gọi thử `tools/list` bằng curl |
| `401` trong `muse_calls` | Muse gửi sai khoá, hoặc đổi khoá mà chưa sửa trong Muse |
| Nhắn rồi nhưng Muse không gọi `get_tasks` | Chat cũ đang chờ trả lời: luôn mở chat mới; hồ sơ InviBrowser bị đăng xuất muse.ai |
| Ô nhập không bấm được | Có hộp thoại đang mở: bấm Escape trước (script đã làm) |
| Dữ liệu mất dấu tiếng Việt | Từ chối bản nộp và nhắc chép nguyên văn (mục 4.3) |
| Muse báo "Try again later", trang không tải | Nền tảng chặn: đã tự tạm dừng, đợi. Giảm số việc mỗi lượt |
| Bài trùng | Chuẩn hoá url (bỏ query, `m.` / `www.`) trước khi so khớp |
