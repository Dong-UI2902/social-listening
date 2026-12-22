import { run } from '../db.ts';
import { getSettings } from './settings.ts';

/** Ghi lượng token mỗi lần gọi AI (để báo chi phí thật). purpose đặt bằng withLlmPurpose. */
let purpose = 'other';
export async function withLlmPurpose<T>(p: string, fn: () => Promise<T>): Promise<T> {
  const prev = purpose; purpose = p;
  try { return await fn(); } finally { purpose = prev; }
}
function logUsage(model: string, u: { prompt_tokens?: number; completion_tokens?: number } | undefined): void {
  try { run('INSERT INTO llm_usage(purpose, model, prompt_tokens, completion_tokens) VALUES (@p, @m, @i, @o)', { p: purpose, m: model, i: u?.prompt_tokens ?? null, o: u?.completion_tokens ?? null }); } catch { /* không chặn */ }
}

export type Msg = { role: 'system' | 'user' | 'assistant'; content: string };

/** Mọi endpoint tương thích OpenAI đều dùng được (Meta Model API, OpenAI, OpenRouter, Ollama...). */
export function llmReady(): boolean {
  const s = getSettings();
  return !!(s.llm_base_url && s.llm_model);
}

/** Diễn giải lỗi thường gặp thành câu dễ hiểu. */
function explain(status: number, body: string): string {
  if (status === 401 || status === 403) return 'API key không đúng hoặc không có quyền dùng model này.';
  if (status === 404) return 'Không tìm thấy model hoặc địa chỉ API. Kiểm tra lại tên model (mã model, không phải tên hiển thị).';
  if (status === 429) return 'Vượt hạn mức (gói miễn phí giới hạn số lượt mỗi phút/ngày). Đợi một lúc hoặc chọn model có hạn mức cao hơn.';
  if (status === 503 || status === 500) return 'Dịch vụ AI đang quá tải. Đã tự thử lại nhưng vẫn lỗi; thử lại sau ít phút hoặc chọn model khác.';
  return `AI trả lỗi HTTP ${status}: ${body.slice(0, 200)}`;
}

export async function llmChat(messages: Msg[], maxTokens = 1500): Promise<string> {
  const s = getSettings();
  if (!s.llm_base_url || !s.llm_model) throw new Error('Chưa cấu hình AI. Vào Cài đặt để điền địa chỉ API và tên model.');
  // Quá tải (503) hoặc vượt hạn mức tạm thời (429): thử lại tối đa 2 lần, chờ 3 rồi 8 giây.
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(s.llm_base_url.replace(/\/+$/, '') + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(s.llm_api_key ? { Authorization: `Bearer ${s.llm_api_key}` } : {}) },
      body: JSON.stringify({ model: s.llm_model, messages, temperature: 0.2, max_tokens: maxTokens }),
      signal: AbortSignal.timeout(120_000),
    });
    if (res.ok) {
      const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }>; usage?: { prompt_tokens?: number; completion_tokens?: number } };
      logUsage(s.llm_model, data.usage);
      return data.choices?.[0]?.message?.content ?? '';
    }
    const body = await res.text();
    // Hết hạn mức theo ngày: thử lại vô ích, báo ngay để nơi gọi dừng cả lượt.
    if (res.status === 429 && /per ?day|PerDay/i.test(body)) {
      const wait = body.match(/retry in ((?:\d+h)?(?:\d+m)?\d+)(?:\.\d+)?s/i)?.[1]?.concat('s');
      throw Object.assign(new Error(`Hết hạn mức AI trong ngày (gói miễn phí)${wait ? `, mở lại sau khoảng ${wait}` : ''}.`), { status: 429, daily: true });
    }
    if ((res.status === 503 || res.status === 429 || res.status === 500) && attempt < 2) {
      await new Promise((r) => setTimeout(r, attempt === 0 ? 3000 : 8000));
      continue;
    }
    throw Object.assign(new Error(explain(res.status, body)), { status: res.status });
  }
}

/** Tin nhắn có gọi tool (function calling kiểu OpenAI). */
export type ToolCall = { id: string; type: 'function'; function: { name: string; arguments: string } };
export type ToolMsg =
  | Msg
  | { role: 'assistant'; content: string | null; tool_calls: ToolCall[]; reasoning_content?: string }
  | { role: 'tool'; tool_call_id: string; content: string };
export type ToolDef = { type: 'function'; function: { name: string; description: string; parameters: unknown } };

/** Một lượt gọi AI có kèm danh sách tool. Trả về nội dung và các lệnh gọi tool (nếu có). */
export async function llmChatTools(messages: ToolMsg[], tools: ToolDef[], maxTokens = 2000, timeoutMs = 120_000, retries = 2, toolChoice: 'auto' | 'none' = 'auto'): Promise<{ content: string; tool_calls: ToolCall[]; reasoning_content?: string }> {
  const s = getSettings();
  if (!s.llm_base_url || !s.llm_model) throw new Error('Chưa cấu hình AI. Vào Cài đặt để điền địa chỉ API và tên model.');
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(s.llm_base_url.replace(/\/+$/, '') + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(s.llm_api_key ? { Authorization: `Bearer ${s.llm_api_key}` } : {}) },
      body: JSON.stringify({ model: s.llm_model, messages, tools, tool_choice: toolChoice, temperature: 0.2, max_tokens: maxTokens }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.ok) {
      const data = (await res.json()) as { choices?: Array<{ message?: { content?: string | null; tool_calls?: ToolCall[]; reasoning_content?: string } }>; usage?: { prompt_tokens?: number; completion_tokens?: number } };
      logUsage(s.llm_model, data.usage);
      const m = data.choices?.[0]?.message;
      // DeepSeek (chế độ suy nghĩ) cần gửi lại reasoning_content trong các vòng gọi tool tiếp theo.
      return { content: m?.content ?? '', tool_calls: Array.isArray(m?.tool_calls) ? m!.tool_calls! : [], ...(m?.reasoning_content ? { reasoning_content: m.reasoning_content } : {}) };
    }
    const body = await res.text();
    if (res.status === 429 && /per ?day|PerDay/i.test(body)) {
      const wait = body.match(/retry in ((?:\d+h)?(?:\d+m)?\d+)(?:\.\d+)?s/i)?.[1]?.concat('s');
      throw Object.assign(new Error(`Hết hạn mức AI trong ngày (gói miễn phí)${wait ? `, mở lại sau khoảng ${wait}` : ''}.`), { status: 429, daily: true });
    }
    if ((res.status === 503 || res.status === 429 || res.status === 500) && attempt < retries) {
      await new Promise((r) => setTimeout(r, attempt === 0 ? 3000 : 8000));
      continue;
    }
    throw Object.assign(new Error(explain(res.status, body)), { status: res.status });
  }
}

export async function llmJson<T>(messages: Msg[], maxTokens = 1500): Promise<T> {
  const text = await llmChat(messages, maxTokens);
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error(`AI không trả về JSON (có thể bị cắt vì quá dài): ${text.slice(0, 120)}`);
  return JSON.parse(m[0]) as T;
}
