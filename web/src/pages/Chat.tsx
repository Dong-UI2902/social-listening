import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Plus, Save, Send, Trash2 } from 'lucide-react';
import { api, useApi } from '../api';
import { BrandNudge, Empty, MultiSelect, Pill } from '../components';
import { timeAgo } from '../lib';
import { useMeta } from '../store';
import { useAuth } from '../auth';
import type { Ctx } from './Contexts';

type Session = { id: number; title: string; context_id: number | null; context_text: string; competitor_ids: number[]; days: number; engine?: string; updated_at: string };
type Message = { id: number; role: 'user' | 'assistant'; content: string; created_at: string };

const SUGGEST = [
  'Tuần này đối thủ nào đang làm tốt nhất và vì sao?',
  'Liệt kê các angle quảng cáo đang được lặp lại nhiều nhất.',
  'Khách hàng hay hỏi gì và phàn nàn gì nhất?',
  'Gợi ý 5 ý tưởng content mình nên làm ngay, dựa trên bài viral của đối thủ.',
];

export default function Chat() {
  const { id } = useParams();
  const nav = useNavigate();
  const { competitors } = useMeta();
  const { canEdit } = useAuth();
  const sessions = useApi<Session[]>('/chat/sessions');
  const contexts = useApi<{ items: Ctx[] }>('/contexts');
  const [session, setSession] = useState<(Session & { messages: Message[] }) | null>(null);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [ctxDirty, setCtxDirty] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const chatContexts = contexts.data?.items.filter((c) => c.scope === 'chat') ?? [];

  useEffect(() => {
    if (!id) {
      setSession(null);
      return;
    }
    api(`/chat/sessions/${id}`).then(setSession).catch(() => nav('/chat'));
    setCtxDirty(false);
  }, [id, nav]);
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [session?.messages.length, sending]);

  async function newChat() {
    const s = await api<Session>('/chat/sessions', { body: {} });
    sessions.reload();
    nav(`/chat/${s.id}`);
  }

  async function patch(body: Record<string, unknown>) {
    if (!session) return;
    const s = await api<Session>(`/chat/sessions/${session.id}`, { method: 'PATCH', body });
    setSession({ ...session, ...s });
    sessions.reload();
  }

  async function send(content: string) {
    if (!session || !content.trim() || sending) return;
    if (ctxDirty) {
      await patch({ context_text: session.context_text });
      setCtxDirty(false);
    }
    setSending(true);
    setText('');
    const tmp: Message = { id: -1, role: 'user', content, created_at: '' };
    setSession({ ...session, messages: [...session.messages, tmp] });
    try {
      const r = await api<{ user: Message; assistant: Message }>(`/chat/sessions/${session.id}/messages`, { body: { content } });
      setSession((s) =>
        s ? { ...s, title: s.title === 'Cuộc trò chuyện mới' ? content.slice(0, 60) : s.title, messages: [...s.messages.filter((m) => m.id !== -1), r.user, r.assistant] } : s,
      );
      sessions.reload();
    } finally {
      setSending(false);
    }
  }

  async function saveContext(mode: 'update' | 'new') {
    if (!session) return;
    await patch({ context_text: session.context_text });
    setCtxDirty(false);
    const name = mode === 'new' ? `Ngữ cảnh: ${session.title.slice(0, 40)}` : undefined;
    const c = await api<Ctx>(`/chat/sessions/${session.id}/save-context`, { body: { mode, name } });
    setSession((s) => (s ? { ...s, context_id: c.id } : s));
    contexts.reload();
    setNote(mode === 'update' ? `Đã cập nhật “${c.name}”. Các cuộc chat mới dùng ngữ cảnh này sẽ nhận bản mới.` : `Đã lưu thành “${c.name}” trong trang Ngữ cảnh.`);
    setTimeout(() => setNote(null), 4000);
  }

  const baseCtx = chatContexts.find((c) => c.id === session?.context_id);

  return (
    <div className="chat">
      <aside className="panel col gap8 sess-panel">
        <button type="button" className="btn brand" onClick={newChat}><Plus size={15} />Cuộc chat mới</button>
        <div className="sess-list">
          {sessions.data?.map((s) => (
            <button type="button" key={s.id} className={'sess' + (String(s.id) === id ? ' on' : '')} onClick={() => nav(`/chat/${s.id}`)}>
              <b>{s.title}</b>
              <span className="small muted">{timeAgo(s.updated_at)}</span>
            </button>
          ))}
          {!sessions.data?.length && <p className="small muted">Chưa có cuộc chat nào.</p>}
        </div>
      </aside>

      <section className="panel col">
        {session ? (
          <>
            <div className="row gap8" style={{ borderBottom: '1px solid var(--line)', paddingBottom: 10, marginBottom: 10 }}>
              <b className="grow truncate">{session.title}</b>
              <button type="button" className="icon-btn sm" aria-label="Xoá cuộc chat" onClick={async () => { await api(`/chat/sessions/${session.id}`, { method: 'DELETE' }); sessions.reload(); nav('/chat'); }}><Trash2 size={14} /></button>
            </div>
            <BrandNudge compact />
            <div className="msgs">
              {!session.messages.length && (
                <div className="col gap12" style={{ margin: 'auto 0' }}>
                  <Empty title="Hỏi gì về đối thủ cũng được">AI trả lời dựa trên ngữ cảnh bên phải và dữ liệu đã thu thập.</Empty>
                  <div className="suggest">{SUGGEST.map((s) => <button type="button" key={s} className="btn sm" onClick={() => send(s)}>{s}</button>)}</div>
                </div>
              )}
              {session.messages.map((m, i) => <div key={m.id + '-' + i} className={`msg ${m.role}`}>{m.content}</div>)}
              {sending && <div className="msg assistant muted">Đang phân tích…</div>}
              <div ref={endRef} />
            </div>
            <form className="composer" onSubmit={(e) => { e.preventDefault(); send(text); }}>
              <textarea id="chat-input" className="textarea" placeholder="Nhập câu hỏi. Enter để gửi, Shift+Enter xuống dòng." value={text} onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(text); } }} />
              <button type="submit" className="btn primary" disabled={sending || !text.trim()}><Send size={15} />Gửi</button>
            </form>
          </>
        ) : (
          <Empty title="Chọn hoặc tạo một cuộc chat">
            <p>Mỗi cuộc chat mới tự lấy ngữ cảnh mặc định. Bạn sửa riêng cho từng cuộc được.</p>
            <button type="button" className="btn primary" onClick={newChat}><Plus size={15} />Cuộc chat mới</button>
          </Empty>
        )}
      </section>

      <aside className="panel col gap12 ctx-panel" style={{ overflowY: 'auto' }}>
        <div><span className="eyebrow">Ngữ cảnh của cuộc chat này</span></div>
        {session ? (
          <>
            <label className="field">
              <span>Áp dụng ngữ cảnh có sẵn</span>
              <select className="select" value={session.context_id ?? ''} onChange={async (e) => { if (e.target.value) { await patch({ apply_context_id: Number(e.target.value) }); setCtxDirty(false); } }}>
                <option value="">(Ngữ cảnh riêng)</option>
                {chatContexts.map((c) => <option key={c.id} value={c.id}>{c.name}{c.is_default ? ' · mặc định' : ''}</option>)}
              </select>
            </label>
            <label className="field grow">
              <span className="row gap8">Nội dung {ctxDirty ? <Pill tone="warn">Chưa lưu</Pill> : baseCtx && session.context_text !== baseCtx.prompt ? <Pill tone="info">Đã sửa riêng</Pill> : null}</span>
              <textarea id="chat-ctx" className="textarea" style={{ minHeight: 260, fontSize: 13 }} value={session.context_text}
                onChange={(e) => { setSession({ ...session, context_text: e.target.value }); setCtxDirty(true); }} />
              <small>Thay đổi chỉ áp cho cuộc chat này, trừ khi bạn lưu về thư viện.</small>
            </label>
            <div className="col gap8">
              {ctxDirty && <button type="button" className="btn primary" onClick={async () => { await patch({ context_text: session.context_text }); setCtxDirty(false); }}>Lưu cho cuộc chat này</button>}
              {canEdit ? (
                <>
                  <button type="button" className="btn" disabled={!session.context_id} onClick={() => saveContext('update')}><Save size={14} />Ghi đè vào “{baseCtx?.name ?? 'ngữ cảnh gốc'}”</button>
                  <button type="button" className="btn" onClick={() => saveContext('new')}><Plus size={14} />Lưu thành ngữ cảnh mới</button>
                </>
              ) : <p className="small muted" style={{ margin: 0 }}>Chỉ Vận hành và Biên tập lưu được vào thư viện ngữ cảnh dùng chung.</p>}
              {note && <div className="notice small">{note}</div>}
            </div>
            <MultiSelect label="Tất cả đối thủ" options={competitors.filter((c) => !c.archived).map((c) => ({ value: String(c.id), label: c.name, color: c.color }))}
              value={session.competitor_ids.map(String)} onChange={(v) => patch({ competitor_ids: v.map(Number) })} />
            <div className="seg" role="group" aria-label="Khoảng dữ liệu">
              {[7, 30, 90].map((d) => <button type="button" key={d} className={session.days === d ? 'on' : ''} onClick={() => patch({ days: d })}>{d} ngày</button>)}
            </div>
          </>
        ) : <p className="small muted">Mở một cuộc chat để xem và sửa ngữ cảnh.</p>}
      </aside>
    </div>
  );
}
