import { all, get, run } from '../db.ts';
import { nowDb, parseJson } from '../util.ts';
import { defaultContext, renderContext } from './contexts.ts';
import { QUERY_SCHEMA, queryRadar, type QueryArgs } from './dataQuery.ts';
import { ws } from './workspace.ts';
import { llmChat, llmChatTools, llmReady, type Msg, type ToolDef, type ToolMsg } from './llm.ts';

export type Session = { id: number; title: string; context_id: number | null; context_text: string; competitor_ids: string; days: number; engine: string; created_at: string; updated_at: string };

export function createSession(input: { title?: string; context_id?: number; competitor_ids?: number[]; days?: number }, userId = 0): Session {
  const ctx = input.context_id ? get<{ id: number; prompt: string }>('SELECT id, prompt FROM context_profiles WHERE id = @id AND workspace_id = @w', { id: input.context_id, w: ws() }) : defaultContext('chat');
  const r = run('INSERT INTO chat_sessions(title, context_id, context_text, competitor_ids, days, user_id, workspace_id) VALUES (@title, @cid, @text, @comps, @days, @uid, @ws)', {
    ws: ws(),
    title: input.title || 'Cuộc trò chuyện mới', cid: ctx?.id ?? null, text: ctx?.prompt ?? '', comps: input.competitor_ids ?? [], days: input.days ?? 30, uid: userId,
  });
  return get<Session>('SELECT * FROM chat_sessions WHERE id = @id', { id: Number(r.lastInsertRowid) })!;
}

const eng = 'COALESCE(likes,0)+COALESCE(comments_count,0)+COALESCE(shares,0)';

/** Tóm tắt dữ liệu thật để đưa vào ngữ cảnh chat. Giới hạn độ dài để vừa cửa sổ model. */
/** range: khoảng ngày tuỳ chỉnh (biểu thức SQL start/end); không có thì lấy N ngày gần nhất. */
export function dataDigest(competitorIds: number[], days: number, range?: { start: string; end: string }): string {
  // Thương hiệu của mình có mục riêng (ownBrandBlock), không tính là đối thủ.
  const comps = all<{ id: number; name: string }>(
    `SELECT id, name FROM competitors WHERE archived = 0 AND is_self = 0 AND workspace_id = ${ws()} ${competitorIds.length ? `AND id IN (${competitorIds.map(Number).join(',')})` : ''} ORDER BY name`,
  );
  const text = comps.map((c) => competitorBlock(c, days, range)).join('\n\n') || '(Chưa có dữ liệu trong khoảng thời gian này)';
  return text.length > 12000 ? text.slice(0, 12000) + '\n…(đã cắt bớt)' : text;
}

/** Thương hiệu của người dùng (đối thủ được bật "Đây là thương hiệu của mình"). */
export function ownBrand(): { id: number; name: string; notes: string | null; profile: string | null } | undefined {
  return get<{ id: number; name: string; notes: string | null; profile: string | null }>('SELECT id, name, notes, profile FROM competitors WHERE is_self = 1 AND archived = 0 AND workspace_id = @w ORDER BY id LIMIT 1', { w: ws() });
}

/** Hồ sơ thương hiệu (form + ô viết tự do) thành vài dòng cho AI đọc; chỉ những ô đã điền. */
function brandProfileText(me: { notes: string | null; profile: string | null }): string {
  const p = parseJson<{ industry?: string; products?: Array<{ name?: string; price?: string }>; audience?: string; sales_channels?: string; differentiators?: string; goals?: string }>(me.profile, {});
  const products = (p.products ?? []).filter((x) => x?.name?.trim()).map((x) => `${x.name!.trim()}${x.price?.trim() ? ` (${x.price.trim()})` : ''}`);
  const lines = [
    p.industry?.trim() && `- Ngành hàng: ${p.industry.trim()}`,
    products.length && `- Sản phẩm chủ lực: ${products.join('; ')}`,
    p.audience?.trim() && `- Khách hàng mục tiêu: ${p.audience.trim()}`,
    p.sales_channels?.trim() && `- Kênh bán: ${p.sales_channels.trim()}`,
    p.differentiators?.trim() && `- Điểm khác biệt so với đối thủ: ${p.differentiators.trim()}`,
    p.goals?.trim() && `- Mục tiêu hiện tại: ${p.goals.trim()}`,
    me.notes?.trim() && `- Ghi chú thêm: ${me.notes.trim()}`,
  ].filter(Boolean);
  return lines.length ? lines.join('\n') : '(người dùng chưa điền hồ sơ, mới có tên thương hiệu)';
}

const NO_OWN_BRAND = `# Thương hiệu của người dùng
Chưa có thông tin thương hiệu và sản phẩm của người dùng. Không đoán, không giả định họ bán sản phẩm gì, thuộc phân khúc nào hay đang đẩy mảng nào. Tập trung theo dõi và phân tích đối thủ.
Nếu câu hỏi cần so với thương hiệu của người dùng: dùng thông tin họ nói trong cuộc chat này, hoặc hỏi lại họ. Gợi ý hành động thì viết theo hướng chung cho người làm content/ads, không gán vào sản phẩm cụ thể của họ.`;

/**
 * Mục "thương hiệu của mình" tự chèn vào mọi lời nhắc AI: tên, ghi chú, và số liệu đã quét nếu có gắn kênh.
 * Chưa đánh dấu thương hiệu nào thì chèn lời dặn không được đoán.
 */
export function ownBrandBlock(days: number, range?: { start: string; end: string }): string {
  const me = ownBrand();
  if (!me) return NO_OWN_BRAND;
  const block = competitorBlock(me, days, range);
  const hasData = !/^## .+\nBài: 0,/.test(block);
  return [
    `# Thương hiệu của người dùng: ${me.name}`,
    `Hồ sơ người dùng khai báo:\n${brandProfileText(me)}`,
    hasData ? `Số liệu kênh của ${me.name} trong cùng khoảng thời gian:\n${block.replace(/^## .+\n/, '')}` : `Chưa có số liệu kênh của ${me.name} (chưa gắn kênh hoặc chưa quét): chỉ dựa vào hồ sơ.`,
    `Khi trả lời: so sánh đối thủ với ${me.name}, gợi ý cụ thể theo sản phẩm và mục tiêu trong hồ sơ. Điều hồ sơ không nêu thì không đoán; cần thì hỏi lại người dùng.`,
  ].join('\n');
}

function competitorBlock(c: { id: number; name: string }, days: number, range?: { start: string; end: string }): string {
  {
    const p = { c: c.id };
    const since = range?.start ?? `datetime('now', '-${days} days')`;
    const until = (col: string) => (range ? ` AND ${col} < ${range.end}` : '');
    const k = get<{ n: number; e: number }>(`SELECT COUNT(*) n, COALESCE(SUM(${eng}),0) e FROM posts WHERE competitor_id=@c AND posted_at >= ${since}${until('posted_at')}`, p)!;
    const top = all<{ platform: string; format: string | null; topic: string | null; hook: string | null; caption: string | null; views: number | null; e: number; url: string }>(
      `SELECT platform, format, topic, hook, caption, views, ${eng} e, url FROM posts WHERE competitor_id=@c AND posted_at >= ${since}${until('posted_at')} ORDER BY e DESC LIMIT 5`, p);
    const formats = all<{ format: string; n: number }>(`SELECT format, COUNT(*) n FROM posts WHERE competitor_id=@c AND posted_at >= ${since}${until('posted_at')} AND format IS NOT NULL GROUP BY format ORDER BY n DESC LIMIT 5`, p);
    const ads = all<{ angle: string | null; headline: string | null; started_at: string | null; active: number }>(
      `SELECT angle, headline, started_at, active FROM ads WHERE competitor_id=@c AND last_seen_at >= ${since}${until('COALESCE(started_at, last_seen_at)')} ORDER BY started_at DESC LIMIT 8`, p);
    const kinds = all<{ kind: string; n: number; ex: string }>(
      `SELECT cm.kind, COUNT(*) n, MAX(cm.text) ex FROM comments cm JOIN posts po ON po.id = cm.post_id
       WHERE po.competitor_id=@c AND po.posted_at >= ${since}${until('po.posted_at')} AND cm.kind IS NOT NULL GROUP BY cm.kind ORDER BY n DESC`, p);
    const promos = all<{ promo: string }>(`SELECT promo FROM posts WHERE competitor_id=@c AND posted_at >= ${since}${until('posted_at')} AND json_extract(promo,'$.has')=1 LIMIT 5`, p);
    return (
      [
        `## ${c.name}`,
        `Bài: ${k.n}, tổng tương tác: ${k.e}`,
        formats.length ? `Format: ${formats.map((f) => `${f.format} (${f.n})`).join(', ')}` : '',
        top.length ? 'Bài nổi bật:\n' + top.map((t) => `- [${t.platform}/${t.format ?? '?'}] tương tác ${t.e}${t.views ? `, view ${t.views}` : ''}. Hook: ${t.hook ?? (t.caption ?? '').slice(0, 90)} (${t.url})`).join('\n') : '',
        ads.length ? 'Quảng cáo:\n' + ads.map((a) => `- ${a.active ? 'đang chạy' : 'đã dừng'} từ ${a.started_at?.slice(0, 10) ?? '?'}: ${a.angle ?? ''} | ${a.headline ?? ''}`).join('\n') : '',
        kinds.length ? 'Comment: ' + kinds.map((x) => `${x.kind} ${x.n} (vd: "${x.ex.slice(0, 70)}")`).join('; ') : '',
        promos.length ? 'Khuyến mãi: ' + promos.map((x) => JSON.stringify(parseJson(x.promo, {}))).join('; ') : '',
      ].filter(Boolean).join('\n')
    );
  }
}

const TOOL_HINT = (names: string[] | undefined, days: number) => `

# Cách trả lời
Bản tóm tắt trên chỉ là phần nổi bật. Khi câu hỏi cần chi tiết hơn (lọc theo sản phẩm, chủ đề, kênh, comment chê/khen, khuyến mãi, quảng cáo, so sánh theo ngày...), gọi tool query_radar để lấy số liệu thật, có thể gọi vài lần với bộ lọc khác nhau.
Mặc định ${days} ngày${names?.length ? `, đối thủ: ${names.join(', ')}` : ''} nếu người dùng không nói khác.${ownBrand() ? ` Muốn xem số liệu chi tiết của chính thương hiệu người dùng thì gọi query_radar với competitors = ["${ownBrand()!.name}"].` : ''}
Câu hỏi trả lời được từ bản tóm tắt thì trả lời luôn, không gọi tool. Trả lời bằng tiếng Việt, có số liệu, ghi link bài làm dẫn chứng khi phù hợp. Không bịa số liệu không có trong dữ liệu.
Định dạng: khung chat chỉ hiện chữ thường, nên viết văn bản thuần. Không dùng markdown: không tiêu đề "#", không "**in đậm**", không bảng "|", không link dạng [chữ](url). Xuống dòng bằng ký tự xuống dòng, gạch đầu dòng bằng "- ", link dán thẳng địa chỉ. Ngắn gọn, đi thẳng vào ý.`;

const MAX_TOOL_ROUNDS = 4;

/** Hỏi AI, cho AI tự gọi query_radar để lấy thêm dữ liệu. Mỗi vòng là một lượt gọi AI. */
async function answerWithTools(system: string, history: Array<{ role: Msg['role']; content: string }>): Promise<string> {
  const tools: ToolDef[] = [{
    type: 'function',
    function: { name: 'query_radar', description: 'Đọc dữ liệu đối thủ Radar (chỉ đọc): tổng quan, bài, comment, sản phẩm, khuyến mãi, quảng cáo, story, theo ngày.', parameters: QUERY_SCHEMA },
  }];
  const messages: ToolMsg[] = [{ role: 'system', content: system }, ...history];
  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    // Chat cần nhanh: mỗi vòng chờ tối đa 60 giây, quá tải thì thử lại 1 lần; không được thì chuyển cho Agent.
    const r = await llmChatTools(messages, tools, 2500, 60_000, 1);
    if (!r.tool_calls.length) return r.content || '(AI không trả lời)';
    // Giữ nguyên tool_calls AI trả về (kể cả trường phụ như chữ ký suy luận của AI) khi gửi lại.
    messages.push({ role: 'assistant', content: r.content || null, tool_calls: r.tool_calls, ...(r.reasoning_content ? { reasoning_content: r.reasoning_content } : {}) });
    for (const tc of r.tool_calls) {
      let out: string;
      try {
        out = tc.function.name === 'query_radar' ? queryRadar(JSON.parse(tc.function.arguments || '{}') as QueryArgs) : JSON.stringify({ error: `Không có tool ${tc.function.name}` });
      } catch (e) {
        out = JSON.stringify({ error: (e as Error).message });
      }
      messages.push({ role: 'tool', tool_call_id: tc.id, content: out });
    }
  }
  // Hết số vòng tra dữ liệu: buộc AI trả lời bằng những gì đã tra được, không gọi tool nữa.
  messages.push({ role: 'user', content: 'Đã đủ dữ liệu. Không tra thêm nữa, trả lời câu hỏi ngay bằng dữ liệu đã có ở trên.' });
  const last = await llmChatTools(messages, tools, 2500, 60_000, 1, 'none');
  return last.content || 'Câu hỏi cần lấy quá nhiều dữ liệu một lúc. Bạn thử hỏi hẹp hơn (một đối thủ, một kênh hoặc một khoảng thời gian).';
}

export async function sendMessage(sessionId: number, content: string): Promise<{ user: unknown; assistant: unknown }> {
  const s = get<Session>('SELECT * FROM chat_sessions WHERE id = @id', { id: sessionId });
  if (!s) throw new Error('Không tìm thấy cuộc trò chuyện');
  const compIds = parseJson<number[]>(s.competitor_ids, []);
  const names = compIds.length ? all<{ name: string }>(`SELECT name FROM competitors WHERE workspace_id = ${ws()} AND id IN (${compIds.map(Number).join(',')})`).map((r) => r.name) : undefined;
  const u = run('INSERT INTO chat_messages(session_id, role, content) VALUES (@s, @r, @c)', { s: sessionId, r: 'user', c: content });
  const userMsg = get('SELECT * FROM chat_messages WHERE id = @id', { id: Number(u.lastInsertRowid) });

  // Chat chỉ dùng AI trong Cài đặt (không còn chuyển câu hỏi cho agent).
  const digest = dataDigest(compIds, s.days);
  const system = `${renderContext(s.context_text, { competitors: names, days: s.days })}\n\n${ownBrandBlock(s.days)}\n\n# Dữ liệu đối thủ (${s.days} ngày gần nhất)\n${digest}`;
  const history = all<{ role: Msg['role']; content: string }>("SELECT role, content FROM chat_messages WHERE session_id = @s AND pending = 0 AND content <> '' ORDER BY id DESC LIMIT 20", { s: sessionId }).reverse();

  let reply: string;
  if (!llmReady()) {
    reply = `Chưa kết nối AI nên mình chưa phân tích được. Vào **Cài đặt → AI** để điền địa chỉ API tương thích OpenAI và tên model.\n\nDữ liệu sẽ được gửi kèm câu hỏi của bạn:\n\n${digest}`;
  } else {
    try {
      reply = await answerWithTools(system + TOOL_HINT(names, s.days), history);
    } catch (e) {
      const err = e as Error & { status?: number };
      // Nhà cung cấp không hỗ trợ tool: trả lời bằng bản tóm tắt như cũ.
      if (err.status === 400 && /tool|function/i.test(err.message)) {
        try { reply = await llmChat([{ role: 'system', content: system }, ...history], 2000); } catch (e2) { reply = `Lỗi khi gọi AI: ${(e2 as Error).message}`; }
      } else if (err.name === 'TimeoutError' || /timeout|timed out|aborted/i.test(err.message)) {
        reply = 'AI phản hồi quá chậm, bạn gửi lại câu hỏi sau ít phút nhé.';
      } else reply = `Lỗi khi gọi AI: ${err.message}`;
    }
  }
  const a = run('INSERT INTO chat_messages(session_id, role, content) VALUES (@s, @r, @c)', { s: sessionId, r: 'assistant', c: reply });
  const title = s.title === 'Cuộc trò chuyện mới' ? content.slice(0, 60) : s.title;
  run('UPDATE chat_sessions SET updated_at = @at, title = @title WHERE id = @id', { id: sessionId, at: nowDb(), title });
  return {
    user: userMsg,
    assistant: get('SELECT * FROM chat_messages WHERE id = @id', { id: Number(a.lastInsertRowid) }),
  };
}
