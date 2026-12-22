import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, useApi } from '../api';
import { Drawer, Empty, PageHead, Pill } from '../components';
import { useAuth } from '../auth';

type Fact = { f: string; v: string; k: 'stated' | 'observed'; src: string; url?: string; d: string };
type RefStats = { source: string; license: string; url: string; trust: number | null; products: number | null; min_price: number | null; median_price: number | null; currency: string | null; as_of: string };
type Supplier = {
  id: number; name: string; aliases: string[]; kind: string | null; country: string | null; regions: string[]; products: string[];
  proc_min: number | null; proc_max: number | null; ship_min: number | null; ship_max: number | null; fingerprints: string[]; blanks: string[]; notes: string | null; source_url: string | null;
  archived: number; shared: boolean; leads: number; facts: Fact[]; checked_at: string | null; ref_stats: RefStats | null;
};
const dmy = (s: string | null | undefined) => (s ? s.slice(0, 10).split('-').reverse().join('/') : '');
const money = (n: number | null, c: string | null) => (n == null ? '' : `${c === 'USD' || !c ? '$' : c + ' '}${n.toFixed(2)}`);
type Resp = { suppliers: Supplier[]; accuracy: { confirmed: number; top1: number; top3: number }; products: Array<{ key: string; label: string }> };

const KIND: Record<string, string> = { platform: 'Nền tảng', network: 'Mạng xưởng', factory: 'Xưởng' };
const EMPTY: Partial<Supplier> = { name: '', aliases: [], kind: 'factory', country: 'US', regions: [], products: [], fingerprints: [], blanks: [], notes: '' };

/** Danh bạ xưởng: dùng để đoán shop đang in ở xưởng nào. Danh bạ chung có sẵn; khách sửa/ẩn/thêm xưởng của riêng mình. */
export default function SuppliersPage() {
  const { canEdit, isAdmin } = useAuth();
  const [archived, setArchived] = useState(false);
  const { data, reload } = useApi<Resp>(`/ffm/suppliers${archived ? '?archived=1' : ''}`);
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState<Partial<Supplier> | null>(null);
  const [facts, setFacts] = useState<Supplier | null>(null);
  const [msg, setMsg] = useState<{ tone: string; text: string } | null>(null);
  const refAsOf = (data?.suppliers ?? []).map((s) => s.ref_stats?.as_of).filter(Boolean).sort().pop();

  async function syncRef() {
    setMsg(null);
    try {
      const r = await api<{ message: string }>('/ffm/suppliers/sync-ref', { method: 'POST' });
      setMsg({ tone: '', text: r.message });
      reload();
    } catch (e) { setMsg({ tone: 'bad', text: (e as Error).message }); }
  }

  const list = (data?.suppliers ?? []).filter((s) => !q || `${s.name} ${s.aliases.join(' ')} ${s.regions.join(' ')}`.toLowerCase().includes(q.toLowerCase()));
  const label = (k: string) => data?.products.find((p) => p.key === k)?.label ?? k;

  async function reguess() {
    setMsg(null);
    try {
      const r = await api<{ n: number }>('/ffm/suppliers/reguess', { method: 'POST' });
      setMsg({ tone: '', text: `Đã đoán lại cho ${r.n} shop có dấu vết.` });
      reload();
    } catch (e) { setMsg({ tone: 'bad', text: (e as Error).message }); }
  }
  async function toggleArchive(s: Supplier) {
    await api(`/ffm/suppliers/${s.id}/archive`, { method: 'POST', body: { archived: !s.archived } });
    reload();
  }

  const acc = data?.accuracy;
  return (
    <div className="page">
      <PageHead
        title="Danh bạ xưởng"
        sub={<>Các xưởng in theo yêu cầu, nơi đặt xưởng và dấu hiệu nhận ra. Tool so dấu vết của từng shop ở trang <Link to="/lead">Lead</Link> (đối tác sản xuất shop tự khai, nơi gửi hàng, câu mô tả chép từ catalog, review nhắc nơi gửi) với danh bạ này để đoán shop đang dùng xưởng nào. Đây là suy đoán kèm bằng chứng, không phải dữ liệu chắc chắn.</>}
        right={canEdit && (
          <div className="row gap8">
            {isAdmin && <button type="button" className="btn sm" onClick={syncRef} title="Cập nhật điểm đánh giá, số sản phẩm, giá tham khảo cho danh bạ chung">Cập nhật số liệu tham khảo</button>}
            <button type="button" className="btn sm" onClick={reguess}>Đoán lại tất cả</button>
            <button type="button" className="btn primary sm" onClick={() => setEdit({ ...EMPTY })}>Thêm xưởng</button>
          </div>
        )}
      />
      {msg && <div className={'notice small ' + msg.tone}>{msg.text}</div>}
      {acc && (
        <div className="notice small">
          {acc.confirmed
            ? <>Độ chính xác trên {acc.confirmed} shop sales đã xác nhận xưởng: đoán đúng ngay lựa chọn đầu <b>{Math.round((acc.top1 / acc.confirmed) * 100)}%</b>, nằm trong 3 lựa chọn đầu <b>{Math.round((acc.top3 / acc.confirmed) * 100)}%</b>.</>
            : <>Chưa có shop nào được xác nhận xưởng. Khi sales hỏi được shop đang in ở đâu, ghi vào ô “Xưởng đã xác nhận” trong chi tiết lead để tool đo độ chính xác và đoán tốt hơn.</>}
        </div>
      )}
      <div className="row gap8" style={{ marginBottom: 12 }}>
        <input className="input" style={{ maxWidth: 280 }} placeholder="Tìm tên, bang (vd US-TX)…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Tìm xưởng" />
        <label className="small row gap4"><input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} /> Hiện xưởng đã ẩn</label>
      </div>
      {!data ? null : !list.length ? <Empty title="Không có xưởng nào khớp" /> : (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Xưởng</th><th>Loại</th><th>Nơi đặt xưởng</th><th>Sản phẩm</th><th>Xử lý · Giao</th><th>Dấu hiệu nhận ra</th><th>Tham khảo</th><th>Kiểm</th><th>Lead đang dùng</th><th /></tr></thead>
            <tbody>
              {list.map((s) => (
                <tr key={s.id} style={s.archived ? { opacity: 0.5 } : undefined}>
                  <td>
                    <b>{s.name}</b>{s.aliases.length > 0 && <div className="small muted">{s.aliases.join(', ')}</div>}
                    <div className="small muted">{s.shared ? 'Danh bạ chung' : 'Riêng của bạn'}</div>
                  </td>
                  <td className="small">{KIND[s.kind ?? ''] ?? s.kind ?? ''}</td>
                  <td className="small">{s.regions.join(', ') || s.country}</td>
                  <td className="small">{s.products.map(label).join(', ')}</td>
                  <td className="small" style={{ whiteSpace: 'nowrap' }}>
                    {s.proc_min != null && <div>Xử lý {s.proc_min}–{s.proc_max} ngày</div>}
                    {s.ship_min != null && <div className="muted">Giao {s.ship_min}–{s.ship_max} ngày</div>}
                  </td>
                  <td className="small" style={{ maxWidth: 320 }}>
                    {s.fingerprints.length > 0 && <div>{s.fingerprints.length} câu mô tả mẫu</div>}
                    {s.blanks.length > 0 && <div className="muted">Phôi: {s.blanks.join(', ')}</div>}
                    {s.notes && <div className="muted" title={s.notes}>{s.notes.length > 140 ? s.notes.slice(0, 140) + '…' : s.notes}</div>}
                    {s.source_url && <a href={s.source_url} target="_blank" rel="noreferrer">Nguồn</a>}
                  </td>
                  <td className="small" style={{ whiteSpace: 'nowrap' }}>
                    {s.ref_stats ? (
                      <a href={s.ref_stats.url} target="_blank" rel="noreferrer" title={`${s.ref_stats.source} (${s.ref_stats.license}), ngày ${dmy(s.ref_stats.as_of)}`}>
                        {s.ref_stats.trust ? <div>★ {s.ref_stats.trust.toFixed(1)}</div> : null}
                        {s.ref_stats.min_price != null && <div className="muted">giá từ {money(s.ref_stats.min_price, s.ref_stats.currency)}</div>}
                        {!!s.ref_stats.products && <div className="muted">{s.ref_stats.products} sản phẩm</div>}
                      </a>
                    ) : <span className="muted">—</span>}
                  </td>
                  <td className="small" style={{ whiteSpace: 'nowrap' }}>
                    {s.facts.length ? <button type="button" className="btn sm" onClick={() => setFacts(s)} title="Xem nguồn từng thông tin">{dmy(s.checked_at) || 'Nguồn'} · {s.facts.length}</button>
                      : <span className="muted">{dmy(s.checked_at) || '—'}</span>}
                  </td>
                  <td>{s.leads > 0 ? <Link to={`/lead?supplier=${encodeURIComponent(s.name)}`}>{s.leads} shop</Link> : <span className="muted small">0</span>}</td>
                  <td>
                    {canEdit && (
                      <div className="row gap4">
                        <button type="button" className="btn sm" onClick={() => setEdit(s)}>Sửa</button>
                        <button type="button" className="btn sm" onClick={() => toggleArchive(s)}>{s.archived ? 'Hiện lại' : 'Ẩn'}</button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="small muted">
        Mỗi thông tin ghi nguồn và ngày kiểm: <b>xưởng tự công bố</b> (trang của xưởng, trang so sánh) hay <b>quan sát thật</b> (sản phẩm Etsy, review, trang trạng thái). Thông tin giữa các nguồn có thể mâu thuẫn; tool giữ cả hai để sales tự đánh giá.
        {refAsOf && <> Số liệu tham khảo (★, giá, số sản phẩm): <a href="https://printondemanddirectory.com" target="_blank" rel="noreferrer">PrintOnDemandDirectory</a>, giấy phép CC BY 4.0, cập nhật {dmy(refAsOf)}.</>}
      </p>
      {edit && <SupplierForm s={edit} products={data?.products ?? []} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
      {facts && (
        <Drawer open onClose={() => setFacts(null)} title={<b>Nguồn thông tin: {facts.name}</b>}>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Thông tin</th><th>Giá trị</th><th>Loại</th><th>Nguồn</th><th>Ngày</th></tr></thead>
              <tbody>
                {facts.facts.map((f, i) => (
                  <tr key={i}>
                    <td className="small">{f.f}</td>
                    <td className="small">{f.v}</td>
                    <td><Pill tone={f.k === 'observed' ? 'good' : 'muted'}>{f.k === 'observed' ? 'Quan sát thật' : 'Tự công bố'}</Pill></td>
                    <td className="small">{f.url ? <a href={f.url} target="_blank" rel="noreferrer">{f.src}</a> : f.src}</td>
                    <td className="small muted">{dmy(f.d)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Drawer>
      )}
    </div>
  );
}

function SupplierForm({ s, products, onClose, onSaved }: { s: Partial<Supplier>; products: Array<{ key: string; label: string }>; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({
    name: s.name ?? '', aliases: (s.aliases ?? []).join('\n'), kind: s.kind ?? 'factory', country: s.country ?? '', regions: (s.regions ?? []).join('\n'),
    products: s.products ?? [], proc_min: s.proc_min ?? '', proc_max: s.proc_max ?? '', ship_min: s.ship_min ?? '', ship_max: s.ship_max ?? '',
    fingerprints: (s.fingerprints ?? []).join('\n'), blanks: (s.blanks ?? []).join('\n'),
    notes: s.notes ?? '', source_url: s.source_url ?? '',
  });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<typeof f>) => setF({ ...f, ...patch });
  async function save() {
    setBusy(true); setErr('');
    try {
      await api(s.id ? `/ffm/suppliers/${s.id}` : '/ffm/suppliers', { method: s.id ? 'PUT' : 'POST', body: f });
      onSaved();
    } catch (e) { setErr((e as Error).message); }
    setBusy(false);
  }
  return (
    <Drawer open onClose={onClose} title={<b>{s.id ? `Sửa ${s.name}` : 'Thêm xưởng'}</b>}>
      <div className="col gap12">
        {s.shared && <div className="notice small">Xưởng trong danh bạ chung: bản sửa chỉ áp dụng cho khách đang xem, danh bạ chung giữ nguyên.</div>}
        <label className="col gap4 small">Tên xưởng<input className="input" value={f.name} onChange={(e) => set({ name: e.target.value })} /></label>
        <label className="col gap4 small">Tên khác (mỗi dòng một tên, seller hay khai thế nào thì ghi thế)<textarea className="textarea" value={f.aliases} onChange={(e) => set({ aliases: e.target.value })} /></label>
        <div className="row gap8">
          <label className="col gap4 small" style={{ flex: 1 }}>Loại
            <select className="input" value={f.kind} onChange={(e) => set({ kind: e.target.value })}>
              {Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          <label className="col gap4 small" style={{ width: 90 }}>Nước chính<input className="input" value={f.country} onChange={(e) => set({ country: e.target.value })} placeholder="US" /></label>
        </div>
        <label className="col gap4 small">Nơi đặt xưởng (mỗi dòng một nơi: US-TX, US-TX:Dallas, VN, CN…)<textarea className="textarea" value={f.regions} onChange={(e) => set({ regions: e.target.value })} placeholder={'US-TX:Dallas\nVN'} /></label>
        <div className="col gap4 small">Sản phẩm
          <div className="row gap4 wrap">
            {products.map((p) => (
              <label key={p.key} className={'pill t-' + (f.products.includes(p.key) ? 'brand' : 'muted')} style={{ cursor: 'pointer' }}>
                <input type="checkbox" checked={f.products.includes(p.key)} onChange={() => set({ products: f.products.includes(p.key) ? f.products.filter((x) => x !== p.key) : [...f.products, p.key] })} style={{ marginRight: 4 }} />{p.label}
              </label>
            ))}
          </div>
        </div>
        <div className="row gap8">
          <label className="col gap4 small" style={{ flex: 1 }}>Xử lý ít nhất (ngày)<input className="input" type="number" min={0} value={f.proc_min} onChange={(e) => set({ proc_min: e.target.value })} /></label>
          <label className="col gap4 small" style={{ flex: 1 }}>Xử lý nhiều nhất (ngày)<input className="input" type="number" min={0} value={f.proc_max} onChange={(e) => set({ proc_max: e.target.value })} /></label>
        </div>
        <div className="row gap8">
          <label className="col gap4 small" style={{ flex: 1 }}>Giao tới khách ít nhất (ngày)<input className="input" type="number" min={0} value={f.ship_min} onChange={(e) => set({ ship_min: e.target.value })} /></label>
          <label className="col gap4 small" style={{ flex: 1 }}>Giao tới khách nhiều nhất (ngày)<input className="input" type="number" min={0} value={f.ship_max} onChange={(e) => set({ ship_max: e.target.value })} /></label>
        </div>
        <label className="col gap4 small">Câu mô tả mẫu (mỗi dòng một câu/cụm từ chép nguyên từ catalog của xưởng; seller hay để nguyên trong mô tả sản phẩm)<textarea className="textarea" style={{ minHeight: 90 }} value={f.fingerprints} onChange={(e) => set({ fingerprints: e.target.value })} /></label>
        <label className="col gap4 small">Phôi hay dùng (mỗi dòng một mã, vd Bella+Canvas 3001)<textarea className="textarea" value={f.blanks} onChange={(e) => set({ blanks: e.target.value })} /></label>
        <label className="col gap4 small">Ghi chú<textarea className="textarea" value={f.notes} onChange={(e) => set({ notes: e.target.value })} /></label>
        <label className="col gap4 small">Link nguồn<input className="input" value={f.source_url} onChange={(e) => set({ source_url: e.target.value })} placeholder="https://" /></label>
        {err && <div className="notice small bad">{err}</div>}
        <button type="button" className="btn primary" disabled={busy || !f.name.trim()} onClick={save}>{busy ? 'Đang lưu…' : 'Lưu'}</button>
      </div>
    </Drawer>
  );
}
