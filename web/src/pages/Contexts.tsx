import { useEffect, useState } from 'react';
import { Copy, Plus, Star, Trash2 } from 'lucide-react';
import { api, useApi } from '../api';
import { Empty, PageHead, Pill } from '../components';
import { timeAgo } from '../lib';

export type Ctx = { id: number; name: string; description: string | null; scope: string; prompt: string; is_default: number; updated_at: string };
type Resp = { scopes: Record<string, { label: string; note: string }>; items: Ctx[] };

const VARS = [
  ['{{brand}}', 'Tên thương hiệu của bạn (Cài đặt)'],
  ['{{competitors}}', 'Tên các đối thủ đang chọn'],
  ['{{period}}', 'Khoảng thời gian đang xem'],
  ['{{today}}', 'Ngày hôm nay'],
];

export default function Contexts() {
  const { data, reload } = useApi<Resp>('/contexts');
  const [sel, setSel] = useState<number | null>(null);
  const [draft, setDraft] = useState<Ctx | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!data) return;
    const cur = data.items.find((c) => c.id === sel) ?? data.items[0];
    if (cur) {
      setSel(cur.id);
      setDraft({ ...cur });
    }
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (c: Ctx) => {
    setSel(c.id);
    setDraft({ ...c });
    setPreview(null);
    setMsg(null);
  };
  const flash = (m: string) => {
    setMsg(m);
    setTimeout(() => setMsg(null), 2500);
  };

  async function save() {
    if (!draft) return;
    await api(`/contexts/${draft.id}`, { method: 'PATCH', body: draft });
    flash('Đã lưu');
    reload();
  }
  async function create(scope: string) {
    const c = await api<Ctx>('/contexts', { body: { name: 'Ngữ cảnh mới', scope, prompt: '' } });
    setSel(c.id);
    reload();
  }

  const dirty = draft && data?.items.find((c) => c.id === draft.id && (c.prompt !== draft.prompt || c.name !== draft.name || (c.description ?? '') !== (draft.description ?? '')));

  return (
    <div className="page">
      <PageHead
        title="Ngữ cảnh theo dõi"
        sub="Viết một lần, dùng lại mãi. Mỗi cuộc chat mới tự lấy ngữ cảnh mặc định, sửa riêng được, và lưu ngược về đây được."
      />
      <div className="ctx-layout">
        <aside className="panel col gap12">
          {data && Object.entries(data.scopes).map(([scope, s]) => (
            <div key={scope} className="col gap4">
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <span className="eyebrow">{s.label}</span>
                <button type="button" className="icon-btn sm" aria-label={`Thêm ngữ cảnh ${s.label}`} onClick={() => create(scope)}><Plus size={14} /></button>
              </div>
              {data.items.filter((c) => c.scope === scope).map((c) => (
                <button type="button" key={c.id} className={'ctx-item' + (c.id === sel ? ' on' : '')} onClick={() => pick(c)}>
                  <span className="row gap8"><b className="grow">{c.name}</b>{c.is_default ? <Pill tone="brand"><Star size={11} />Mặc định</Pill> : null}</span>
                  <span className="small muted">Sửa {timeAgo(c.updated_at)}</span>
                </button>
              ))}
            </div>
          ))}
        </aside>

        {draft ? (
          <section className="panel col gap12">
            <div className="notice small">{data?.scopes[draft.scope]?.note}</div>
            <div className="grid g-2">
              <label className="field"><span>Tên</span><input id="ctx-name" className="input" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></label>
              <label className="field"><span>Mô tả ngắn</span><input id="ctx-desc" className="input" value={draft.description ?? ''} onChange={(e) => setDraft({ ...draft, description: e.target.value })} /></label>
            </div>
            <label className="field">
              <span>Nội dung ngữ cảnh</span>
              <textarea id="ctx-prompt" className="textarea" style={{ minHeight: 360 }} value={draft.prompt} onChange={(e) => setDraft({ ...draft, prompt: e.target.value })} />
            </label>
            <div className="row gap8 wrap small">
              <span className="muted">Biến dùng được:</span>
              {VARS.map(([v, d]) => (
                <button type="button" key={v} className="btn sm" title={d} onClick={() => setDraft({ ...draft, prompt: draft.prompt + v })}><span className="mono">{v}</span></button>
              ))}
            </div>
            <div className="row gap8 wrap">
              <button type="button" className="btn primary" onClick={save} disabled={!dirty}>Lưu</button>
              {!draft.is_default && (
                <button type="button" className="btn" onClick={async () => { await api(`/contexts/${draft.id}/default`, { method: 'POST' }); flash('Đã đặt làm mặc định'); reload(); }}><Star size={14} />Đặt làm mặc định</button>
              )}
              <button type="button" className="btn" onClick={async () => { const c = await api<Ctx>(`/contexts/${draft.id}/duplicate`, { method: 'POST' }); setSel(c.id); reload(); }}><Copy size={14} />Nhân bản</button>
              <button type="button" className="btn" onClick={async () => setPreview((await api<{ text: string }>('/contexts/preview', { body: { prompt: draft.prompt } })).text)}>Xem bản đã thay biến</button>
              {!draft.is_default && (
                <button type="button" className="btn danger" style={{ marginLeft: 'auto' }} onClick={async () => { await api(`/contexts/${draft.id}`, { method: 'DELETE' }); setSel(null); reload(); }}><Trash2 size={14} />Xoá</button>
              )}
              {msg && <span className="small" style={{ color: 'var(--good)' }}>{msg}</span>}
            </div>
            {preview && <div className="code-box">{preview}</div>}
          </section>
        ) : (
          <div className="panel"><Empty title="Chọn một ngữ cảnh bên trái" /></div>
        )}
      </div>
    </div>
  );
}
