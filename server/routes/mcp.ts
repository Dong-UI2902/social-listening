import { Router, type Request, type Response } from 'express';
import { claimTasks, logMuseCall, MUSE_RULES, reportProblem, submitResults, TASKS_PER_RUN } from '../services/museTasks.ts';
import { accountByKey, accountWorkspaces, type MuseAccount } from '../services/museAccounts.ts';
import { runInWorkspace } from '../services/workspace.ts';
import { claimAnalysis, submitAnalysis } from '../services/analysis.ts';
import { QUERY_SCHEMA, queryRadar, type QueryArgs } from '../services/dataQuery.ts';

/**
 * Connector MCP (Streamable HTTP, trả JSON) để Muse gọi vào.
 * Địa chỉ: <public_base_url>/mcp/<khoá>  hoặc  /mcp  kèm header Authorization: Bearer <khoá>
 * Mỗi tài khoản Agent có khoá riêng; khoá quyết định tài khoản, và tài khoản chỉ thấy việc/dữ liệu của workspace gán cho nó.
 */
export const mcp = Router();

const SUPPORTED = ['2025-06-18', '2025-03-26', '2024-11-05'];

const TOOLS = [
  {
    name: 'get_tasks',
    description: 'Nhận việc quét cần làm từ Radar (không dùng trong chat phân tích). Gọi đầu tiên mỗi lần chạy. Trả về danh sách việc, mỗi việc có task_id, đối thủ, kênh, các bước cần làm. Không có việc thì dừng.',
    inputSchema: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 10, description: 'Không cần truyền: Radar tự chia số việc vừa sức cho mỗi lượt' } } },
  },
  {
    name: 'submit_results',
    description: 'Nộp kết quả của một việc. Gọi ngay sau khi xong mỗi việc.',
    inputSchema: {
      type: 'object',
      required: ['task_id', 'data'],
      properties: {
        task_id: { type: 'integer' },
        data: {
          type: 'object',
          description: 'Dữ liệu thu được. Chỉ điền trường có dữ liệu.',
          properties: {
            posts: {
              type: 'array',
              items: {
                type: 'object',
                required: ['platform'],
                properties: {
                  platform: { type: 'string', description: 'facebook | instagram | threads | tiktok | ...' },
                  url: { type: 'string' }, posted_at: { type: 'string' }, type: { type: 'string', description: 'post | reel | carousel | video | text' },
                  caption: { type: 'string' }, hashtags: { type: 'array', items: { type: 'string' } }, mentions: { type: 'array', items: { type: 'string' } },
                  paid_partnership: { type: 'boolean' },
                  metrics: { type: 'object', description: 'likes, comments, shares, views; mỗi cái {"raw": "1,2K", "value": 1200} hoặc null' },
                  observed_at: { type: 'string' }, uncertain: { type: 'boolean' },
                  author: { type: 'string', description: 'Bài trong group Facebook: tên người đăng bài' },
                  author_url: { type: 'string', description: 'Bài trong group Facebook: link hồ sơ người đăng bài (href của tên)' },
                  comments_sample: { type: 'array', items: { type: 'object', properties: { text: { type: 'string' }, likes: { type: 'integer' }, author: { type: 'string', description: 'Tên người comment (chỉ khi việc yêu cầu)' }, author_url: { type: 'string', description: 'Link hồ sơ người comment (chỉ khi việc yêu cầu)' } } } },
                  media_url: { type: 'string' },
                },
              },
            },
            stories: {
              type: 'array',
              items: { type: 'object', required: ['platform'], properties: { platform: { type: 'string' }, observed_at: { type: 'string' }, text_on_screen: { type: 'string' }, link_sticker: { type: 'string' }, promo_code: { type: 'string' }, media_url: { type: 'string' } } },
            },
            ads: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  library_id: { type: 'string' }, started_at: { type: 'string' }, platforms: { type: 'array', items: { type: 'string' } }, format: { type: 'string' },
                  body: { type: 'string' }, headline: { type: 'string' }, cta: { type: 'string' }, landing_url: { type: 'string' }, versions: { type: 'integer' }, media_url: { type: 'string' },
                },
              },
            },
            livestreams: { type: 'array', items: { type: 'object', properties: { platform: { type: 'string' }, scheduled_or_started_at: { type: 'string' }, title: { type: 'string' }, url: { type: 'string' } } } },
            shopee_shop: { type: 'object', description: 'Việc quét shop Shopee: thông tin shop (shop_id, name, url, is_mall, followers, rating, products_count)' },
            shopee_products: { type: 'array', description: 'Sản phẩm Shopee (mẫu trong shopee_format của việc)', items: { type: 'object' } },
            shopee_search: { type: 'array', description: 'Việc tìm từ khoá Shopee: [{keyword, sort, items: [{position, sponsored, ...sản phẩm}]}]', items: { type: 'object' } },
            shopee_promos: { type: 'array', description: 'Voucher / flash sale / deal của shop Shopee', items: { type: 'object' } },
            etsy_shops: {
              type: 'array',
              description: 'Việc đọc trang shop Etsy, chép nguyên văn: [{lead_id, shop, owner_name, links, shop_location, header_raw, production_partners, ships_from, listings: [{url, title, description_raw, ships_from, delivery_estimate, processing_raw, gpsr}], reviews}] (mẫu trong etsy_format của việc)',
              items: { type: 'object', properties: {
                lead_id: { type: 'integer' }, shop: { type: 'string' }, owner_name: { type: 'string' }, links: { type: 'array', items: { type: 'string' } },
                shop_location: { type: 'string' }, header_raw: { type: 'string', description: 'Khối đầu trang shop nguyên văn: số sao (số đánh giá), "N sales", số năm trên Etsy' },
                production_partners: { type: 'array', items: { type: 'object' } }, ships_from: { type: 'string' }, processing_time: { type: 'string' },
                listings: { type: 'array', items: { type: 'object' } }, reviews: { type: 'array', items: { type: 'object' } },
              } },
            },
            failed_channels: {
              type: 'array',
              description: 'Kênh không đọc được trong việc này (vẫn nộp phần đọc được của kênh khác). Đòi đăng nhập thì reason bắt đầu bằng "cần đăng nhập".',
              items: { type: 'object', required: ['platform'], properties: { platform: { type: 'string' }, reason: { type: 'string' } } },
            },
            summary: { type: 'string', description: 'Nhận định bằng chữ, dùng cho việc theo yêu cầu' },
            notes: { type: 'string', description: 'Chỗ không đọc được hoặc cần người kiểm lại' },
          },
        },
      },
    },
  },
  {
    name: 'query_radar',
    description: 'Đọc dữ liệu đối thủ Radar đã thu thập và phân tích (chỉ đọc), để trả lời câu hỏi của người dùng: tổng quan, bài đăng, comment, sản phẩm, khuyến mãi, quảng cáo, story, số bài theo ngày. Gọi nhiều lần với bộ lọc khác nhau nếu cần. Trả lời dựa trên số liệu thật, ghi link bài làm dẫn chứng.',
    inputSchema: {
      ...QUERY_SCHEMA,
      properties: { ...QUERY_SCHEMA.properties, workspace_id: { type: 'integer', description: 'Chỉ cần khi tài khoản phục vụ nhiều khách: id workspace (khách) cần đọc. Thiếu thì Radar trả danh sách id.' } },
    },
  },
  {
    name: 'get_analysis_tasks',
    description: 'CHỈ dùng trong chat phân tích của Radar. Nhận một việc phân tích: dữ liệu bài/comment/quảng cáo kèm hướng dẫn và mẫu JSON cần nộp. Không mở trình duyệt. Không có việc thì dừng.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'submit_analysis',
    description: 'CHỈ dùng trong chat phân tích của Radar. Nộp nhãn của một việc phân tích, đúng mẫu JSON ghi trong get_analysis_tasks.',
    inputSchema: {
      type: 'object',
      required: ['task_id'],
      properties: {
        task_id: { type: 'integer' },
        posts: {
          type: 'array',
          items: {
            type: 'object',
            required: ['id'],
            properties: {
              id: { type: 'integer' }, topic: { type: 'string' }, format: { type: 'string' }, hook: { type: 'string' },
              products: { type: 'array', items: { type: 'string' } },
              promo: { type: 'object', properties: { has: { type: 'boolean' }, type: { type: ['string', 'null'] }, discount: { type: ['string', 'null'] }, code: { type: ['string', 'null'] }, campaign: { type: ['string', 'null'] } } },
              comments: { type: 'array', items: { type: 'object', required: ['id'], properties: { id: { type: 'integer' }, kind: { type: 'string' }, sentiment: { type: 'string' }, topic: { type: 'string' } } } },
            },
          },
        },
        ads: {
          type: 'array',
          items: { type: 'object', required: ['id'], properties: { id: { type: 'integer' }, angle: { type: 'string' }, product: { type: ['string', 'null'] }, offer: { type: ['string', 'null'] } } },
        },
        comments: {
          type: 'array',
          description: 'Nhãn cho phần "comments" (comment lẻ) của dữ liệu',
          items: { type: 'object', required: ['id'], properties: { id: { type: 'integer' }, kind: { type: 'string' }, sentiment: { type: 'string' }, topic: { type: 'string' } } },
        },
      },
    },
  },
  {
    name: 'report_problem',
    description: 'Báo không làm được một việc (trang đòi đăng nhập, CAPTCHA, trang lỗi, không tìm thấy). Bị chặn tạm thời (429, "Try again later", thao tác quá nhanh) thì đặt rate_limited = true và platform: Radar sẽ tạm dừng nền tảng đó vài giờ.',
    inputSchema: {
      type: 'object',
      required: ['task_id', 'reason'],
      properties: {
        task_id: { type: 'integer' }, reason: { type: 'string' }, retry: { type: 'boolean', description: 'true nếu nên thử lại lần sau' },
        rate_limited: { type: 'boolean', description: 'true nếu bị nền tảng chặn tạm thời vì truy cập nhiều' },
        platform: { type: 'string', description: 'facebook | instagram | threads | tiktok | shopee | ad_library: nền tảng bị chặn' },
      },
    },
  },
];

type RpcReq = { jsonrpc: '2.0'; id?: string | number | null; method: string; params?: Record<string, unknown> };

/** query_radar chỉ đọc workspace gán cho tài khoản. Phục vụ nhiều khách thì phải chỉ rõ workspace_id. */
function queryFor(acc: MuseAccount, args: Record<string, unknown>): string {
  const list = accountWorkspaces(acc.id);
  if (!list.length) throw new Error('Tài khoản Agent này chưa được gán khách nào.');
  const id = list.length === 1 ? list[0].id : Number(args.workspace_id);
  if (!list.some((w) => w.id === id)) throw new Error(`Tài khoản này phục vụ nhiều khách, truyền thêm workspace_id: ${list.map((w) => `${w.id} = ${w.name}`).join(', ')}.`);
  const { workspace_id: _drop, ...rest } = args;
  return runInWorkspace(id, () => queryRadar(rest as QueryArgs));
}

function callTool(name: string, args: Record<string, unknown>, acc: MuseAccount): string {
  if (name === 'get_tasks') {
    const r = claimTasks(acc, TASKS_PER_RUN); // Radar tự chia việc theo điểm nặng, không theo số Muse xin
    if (!r.tasks.length) {
      const p = Object.keys(r.paused);
      if (r.remaining) return `Lượt này đã đủ việc${p.length ? ` (đang tạm dừng: ${p.join(', ')})` : ''}. Còn ${r.remaining} việc chờ, Radar sẽ giao ở lượt sau. Dừng tại đây.`;
      return 'Không có việc nào. Dừng tại đây, lần chạy sau quay lại.';
    }
    return [
      `Có ${r.tasks.length} việc cho lượt này${r.remaining ? ` (còn ${r.remaining} việc, Radar giao ở lượt sau, không cần gọi get_tasks thêm)` : ''}. Làm lần lượt, xong mỗi việc gọi submit_results.`,
      r.context ? `\nNgữ cảnh theo dõi:\n${r.context}` : '',
      '\nViệc:\n' + JSON.stringify(r.tasks, null, 2),
    ].join('\n');
  }
  if (name === 'submit_results') return submitResults(acc, Number(args.task_id), (args.data ?? {}) as Parameters<typeof submitResults>[2]);
  if (name === 'query_radar') return queryFor(acc, args);
  if (name === 'get_analysis_tasks') return claimAnalysis(acc);
  if (name === 'submit_analysis') return submitAnalysis(acc, Number(args.task_id), args as Parameters<typeof submitAnalysis>[2]);
  if (name === 'report_problem') return reportProblem(acc, Number(args.task_id), String(args.reason ?? ''), !!args.retry, !!args.rate_limited, typeof args.platform === 'string' ? args.platform : undefined);
  throw Object.assign(new Error(`Không có tool ${name}`), { code: -32602 });
}

function handle(msg: RpcReq, acc: MuseAccount): unknown | null {
  const reply = (result: unknown) => ({ jsonrpc: '2.0', id: msg.id ?? null, result });
  const fail = (code: number, message: string) => ({ jsonrpc: '2.0', id: msg.id ?? null, error: { code, message } });
  if (msg.id === undefined) return null; // notification, không cần trả lời
  switch (msg.method) {
    case 'initialize': {
      const asked = String(msg.params?.protocolVersion ?? '');
      logMuseCall('initialize', null, true, String((msg.params?.clientInfo as { name?: string } | undefined)?.name ?? ''), acc.id);
      return reply({
        protocolVersion: SUPPORTED.includes(asked) ? asked : SUPPORTED[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'radar-doi-thu', title: 'Radar Đối Thủ', version: '0.2.0' },
        instructions: MUSE_RULES,
      });
    }
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: TOOLS });
    case 'tools/call': {
      const name = String(msg.params?.name ?? '');
      try {
        const text = callTool(name, (msg.params?.arguments ?? {}) as Record<string, unknown>, acc);
        logMuseCall('tools/call', name, true, undefined, acc.id);
        return reply({ content: [{ type: 'text', text }], isError: false });
      } catch (e) {
        const err = e as Error & { code?: number };
        logMuseCall('tools/call', name, false, err.message, acc.id);
        if (err.code === -32602) return fail(-32602, err.message);
        return reply({ content: [{ type: 'text', text: `Lỗi: ${err.message}` }], isError: true });
      }
    }
    default:
      return fail(-32601, `Không hỗ trợ ${msg.method}`);
  }
}

function accountOf(req: Request): MuseAccount | undefined {
  // Nhận khoá ở đường dẫn, header Authorization: Bearer, hoặc X-API-Key (tuỳ Muse gửi kiểu nào).
  const given = String(req.params.key ?? (req.headers['x-api-key'] || (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '')));
  return accountByKey(given);
}

function endpoint(req: Request, res: Response): void {
  const auth = req.params.key ? 'path' : req.headers['x-api-key'] ? 'x-api-key' : req.headers.authorization ? 'bearer' : 'none';
  const ua = String(req.headers['user-agent'] ?? '').slice(0, 60);
  const acc = accountOf(req);
  if (!acc) {
    logMuseCall(`${req.method} 401`, null, false, `auth=${auth} ua=${ua}`);
    res.status(401).set('WWW-Authenticate', 'Bearer realm="Radar"').json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Sai khoá connector' } });
    return;
  }
  if (req.method !== 'POST') {
    logMuseCall(`${req.method} 405`, null, true, `auth=${auth} ua=${ua}`, acc.id);
    res.set('Allow', 'POST').status(405).end();
    return;
  }
  const body = req.body as RpcReq | RpcReq[];
  const methods = (Array.isArray(body) ? body : [body]).map((m) => m?.method).join(',');
  if (!/^(initialize|tools\/call)$/.test(methods)) logMuseCall(methods || 'POST ?', null, true, `auth=${auth} ua=${ua}`, acc.id);
  const out = Array.isArray(body) ? body.map((m) => handle(m, acc)).filter((x) => x !== null) : handle(body, acc);
  if (out === null || (Array.isArray(out) && !out.length)) {
    res.status(202).end();
    return;
  }
  res.json(out);
}

mcp.all('/mcp/:key', endpoint);
mcp.all('/mcp', endpoint);
