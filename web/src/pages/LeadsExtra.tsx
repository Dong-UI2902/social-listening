import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Copy, Sparkles } from 'lucide-react';
import { api, useApi } from '../api';
import { Drawer, Pill } from '../components';

const day = (s: string | null | undefined) => (s ? s.slice(0, 10).split('-').reverse().join('/') : '—');

// ---------- tiến độ tra cứu ----------

export type Queue = {
  counts: Record<string, number>;
  batches: Array<{ id: number; name: string; total: number; created_at: string; done: number | null; waiting: number | null; failed: number | null; last_error: string | null }>;
  waiting_reason: string | null;
  budget: { month: number; spent: number; by_kind: Array<{ kind: string; n: number }> };
};
const KIND_VI: Record<string, string> = { import: 'nhập list', lookup: 'thêm tay', refresh: 'đo lại', reviews: 'đọc review', search: 'tìm', autofind: 'tự tìm', similar: 'shop tương tự', other: 'khác' };

export function QueueStrip({ q, canEdit, onRan }: { q: Queue; canEdit: boolean; onRan: () => void }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [failed, setFailed] = useState<{ id: number; rows: Array<{ input: string; error: string }> } | null>(null);
  const waiting = (q.counts.queued ?? 0) + (q.counts.retry ?? 0);
  const pct = q.budget.month ? Math.min(100, Math.round((q.budget.spent / q.budget.month) * 100)) : 0;
  const active = q.batches.filter((b) => (b.waiting ?? 0) > 0 || (b.failed ?? 0) > 0).slice(0, 3);
  return (
    <div className="panel col gap8" style={{ padding: 12 }}>
      <div className="row gap12 wrap small" style={{ alignItems: 'center' }}>
        <span>Lượt tra tháng này: <b>{q.budget.spent}</b>/{q.budget.month} <span className="muted">({q.budget.by_kind.map((k) => `${KIND_VI[k.kind] ?? k.kind} ${k.n}`).join(', ') || 'chưa dùng'})</span></span>
        <span style={{ flex: 1, minWidth: 80, maxWidth: 220, height: 6, background: 'var(--line, #e7e5e0)', borderRadius: 3, overflow: 'hidden' }}>
          <span style={{ display: 'block', width: `${pct}%`, height: '100%', background: pct >= 90 ? 'var(--bad)' : 'var(--brand, #ff5a1f)' }} />
        </span>
        {waiting > 0 && <span>Đang chờ tra: <b>{waiting}</b> việc</span>}
        {waiting > 0 && canEdit && (
          <button type="button" className="btn sm" disabled={busy} onClick={async () => {
            setBusy(true);
            try { setMsg((await api<{ message: string }>('/leads/import/run', { body: {} })).message); onRan(); } catch (e) { setMsg((e as Error).message); }
            setBusy(false);
          }}>{busy ? 'Đang chạy…' : 'Chạy ngay'}</button>
        )}
        {msg && <span className="muted">{msg}</span>}
      </div>
      {q.waiting_reason && waiting > 0 && <div className="small muted">Đang tạm chờ: {q.waiting_reason}</div>}
      {active.map((b) => (
        <div key={b.id} className="small row gap8 wrap">
          <b>{b.name}</b>
          <span>{b.done ?? 0} xong · {b.waiting ?? 0} chờ · {b.failed ?? 0} lỗi / {b.total} dòng</span>
          {(b.failed ?? 0) > 0 && <button type="button" className="btn sm" onClick={async () => setFailed({ id: b.id, rows: await api(`/leads/import/${b.id}/failed`) })}>Xem dòng lỗi</button>}
        </div>
      ))}
      {failed && (
        <Drawer open onClose={() => setFailed(null)} title={<b>Dòng không nhập được</b>}>
          <div className="table-wrap"><table><thead><tr><th>Dòng</th><th>Lý do</th></tr></thead>
            <tbody>{failed.rows.map((r, i) => <tr key={i}><td className="small">{r.input}</td><td className="small">{r.error}</td></tr>)}</tbody></table></div>
        </Drawer>
      )}
    </div>
  );
}

// ---------- hôm nay nên làm ----------

type TodayItem = { id: number; name: string; score: number; grade: string; grade_label: string; assignee: string | null; why: string };
type Today = { follow: TodayItem[]; hot: TodayItem[]; switching: TodayItem[]; warm: TodayItem[] };

export function TodayBox({ onOpen }: { onOpen: (id: number) => void }) {
  const { data } = useApi<Today>('/leads/today');
  if (!data) return null;
  const groups: Array<[string, TodayItem[], string]> = [
    ['Tới hẹn liên hệ lại', data.follow, 'warn'], ['Lead nóng chưa liên hệ', data.hot, 'bad'], ['Nghi đang đổi xưởng', data.switching, 'bad'], ['Ấm, đã đoán được xưởng', data.warm, 'muted'],
  ];
  const total = groups.reduce((a, g) => a + g[1].length, 0);
  if (!total) return null;
  return (
    <div className="panel col gap8">
      <b>Hôm nay nên làm</b>
      <div className="row gap12 wrap" style={{ alignItems: 'flex-start' }}>
        {groups.filter((g) => g[1].length).map(([title, items, tone]) => (
          <div key={title} className="col gap4" style={{ minWidth: 220, flex: 1 }}>
            <span className="small muted">{title} ({items.length})</span>
            {items.slice(0, 5).map((x) => (
              <button key={x.id} type="button" className="btn sm" style={{ justifyContent: 'space-between', textAlign: 'left' }} onClick={() => onOpen(x.id)}>
                <span className="truncate"><b>{x.name}</b> <span className="muted">{x.why}</span></span>
                <Pill tone={tone}>{x.score}</Pill>
              </button>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------- nhập list ----------

type PreviewRow = { line: number; input: string; shop: string | null; status: 'new' | 'dup' | 'dup_file' | 'invalid'; fresh?: boolean; contact_name?: string; contact_email?: string; contact_phone?: string; contact_url?: string; note?: string; group?: string };
type Preview = { columns: Record<string, number | null>; rows: PreviewRow[]; estimate: number; budget: { month: number; spent: number; left: number } };
const ROW_STATUS: Record<PreviewRow['status'], [string, string]> = { new: ['Mới', 'good'], dup: ['Đã có', 'muted'], dup_file: ['Trùng trong file', 'muted'], invalid: ['Không nhận ra', 'bad'] };

export function ImportDrawer({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [text, setText] = useState('');
  const [file, setFile] = useState<{ name: string; b64: string } | null>(null);
  const [name, setName] = useState('');
  const [prev, setPrev] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: string; text: string } | null>(null);

  async function pick(f: File | undefined) {
    if (!f) return;
    if (f.size > 15 * 1024 * 1024) { setMsg({ tone: 'bad', text: 'File quá lớn (tối đa 15 MB).' }); return; }
    const buf = new Uint8Array(await f.arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    setFile({ name: f.name, b64: btoa(bin) });
    if (!name) setName(f.name.replace(/\.[^.]+$/, ''));
    setPrev(null);
  }
  async function preview() {
    setBusy(true); setMsg(null);
    try { setPrev(await api<Preview>('/leads/import/preview', { body: file ? { filename: file.name, data_base64: file.b64 } : { text } })); } catch (e) { setMsg({ tone: 'bad', text: (e as Error).message }); }
    setBusy(false);
  }
  async function commit() {
    if (!prev) return;
    setBusy(true); setMsg(null);
    try {
      const rows = prev.rows.filter((r) => r.status === 'new' || r.status === 'dup');
      const r = await api<{ queued: number; merged: number }>('/leads/import/commit', { body: { name, rows } });
      setMsg({ tone: '', text: `Đã xếp ${r.queued} shop vào hàng tra cứu${r.merged ? `, ghép thông tin cho ${r.merged} shop đã có` : ''}. Tool tra dần mỗi 2 phút theo giới hạn của nguồn; xem tiến độ ở đầu trang Lead.` });
      setPrev(null); setText(''); setFile(null);
      onDone();
    } catch (e) { setMsg({ tone: 'bad', text: (e as Error).message }); }
    setBusy(false);
  }

  const cnt = (st: PreviewRow['status']) => prev?.rows.filter((r) => r.status === st).length ?? 0;
  const over = prev ? prev.estimate > prev.budget.left : false;
  const colName: Record<string, string> = { input: 'Link/tên shop', contact_name: 'Người liên hệ', contact_email: 'Email', contact_phone: 'Điện thoại', contact_url: 'Hồ sơ MXH', note: 'Ghi chú', group: 'Nhóm' };
  return (
    <Drawer wide open onClose={onClose} title={<b>Nhập list shop</b>}>
      <div className="col gap12">
        <p className="small muted" style={{ margin: 0 }}>
          File Excel (.xlsx), CSV, hoặc dán danh sách (mỗi dòng một link shop Etsy, link sản phẩm hoặc tên shop). Có cột người liên hệ, email, ghi chú, nhóm thì tool tự nhận và giữ lại.
          Mỗi shop mới tốn 1 lượt tra; shop đã có và số liệu còn mới chỉ ghép thông tin, không tốn lượt.
        </p>
        <input type="file" accept=".xlsx,.csv,.tsv,.txt" onChange={(e) => pick(e.target.files?.[0])} aria-label="Chọn file" />
        {file ? <div className="small">Đã chọn <b>{file.name}</b> <button type="button" className="btn sm" onClick={() => { setFile(null); setPrev(null); }}>Bỏ file</button></div> : (
          <textarea className="textarea" style={{ minHeight: 110 }} value={text} onChange={(e) => { setText(e.target.value); setPrev(null); }} placeholder={'https://www.etsy.com/shop/TenShop\nTenShopKhac\nhttps://www.etsy.com/listing/123456789/...'} aria-label="Dán danh sách" />
        )}
        <label className="col gap4 small">Tên đợt nhập (để lọc lại sau)<input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="VD: List hội chợ tháng 12" /></label>
        <button type="button" className="btn" style={{ alignSelf: 'flex-start' }} disabled={busy || (!file && !text.trim())} onClick={preview}>{busy && !prev ? 'Đang đọc…' : 'Xem trước'}</button>
        {prev && (
          <>
            <div className="row gap8 wrap small">
              {(Object.keys(ROW_STATUS) as PreviewRow['status'][]).map((st) => cnt(st) ? <Pill key={st} tone={ROW_STATUS[st][1]}>{ROW_STATUS[st][0]}: {cnt(st)}</Pill> : null)}
              <span>Cần khoảng <b>{prev.estimate}</b> lượt · còn {prev.budget.left}/{prev.budget.month} lượt tháng này</span>
            </div>
            {Object.values(prev.columns).some((v) => v != null) && (
              <div className="small muted">Cột nhận ra: {Object.entries(prev.columns).filter(([, v]) => v != null).map(([k]) => colName[k] ?? k).join(', ')}</div>
            )}
            {over && <div className="notice small">List cần nhiều lượt hơn ngân sách còn lại: tool tra tới khi chạm ngân sách rồi chờ tháng sau (hoặc tăng ngân sách ở <Link to="/ho-so-xuong">Hồ sơ xưởng</Link>).</div>}
            <div className="table-wrap" style={{ maxHeight: 320, overflow: 'auto' }}>
              <table>
                <thead><tr><th>Dòng</th><th>Shop</th><th>Kết quả</th><th>Liên hệ</th><th>Nhóm / ghi chú</th></tr></thead>
                <tbody>
                  {prev.rows.slice(0, 300).map((r) => (
                    <tr key={r.line}>
                      <td className="small muted">{r.line}</td>
                      <td className="small">{r.shop ?? <span className="muted">{r.input.slice(0, 60)}</span>}</td>
                      <td><Pill tone={ROW_STATUS[r.status][1]}>{ROW_STATUS[r.status][0]}{r.status === 'dup' ? (r.fresh ? ', số liệu mới' : ', sẽ cập nhật') : ''}</Pill></td>
                      <td className="small">{[r.contact_name, r.contact_email, r.contact_phone].filter(Boolean).join(' · ')}</td>
                      <td className="small">{[r.group, r.note].filter(Boolean).join(' · ')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {prev.rows.length > 300 && <span className="small muted">Hiện 300/{prev.rows.length} dòng.</span>}
            <button type="button" className="btn primary" style={{ alignSelf: 'flex-start' }} disabled={busy || !(cnt('new') + cnt('dup'))} onClick={commit}>{busy ? 'Đang xếp…' : `Nhập ${cnt('new') + cnt('dup')} shop`}</button>
          </>
        )}
        {msg && <div className={'notice small ' + msg.tone}>{msg.text}</div>}
      </div>
    </Drawer>
  );
}

// ---------- xưởng đang dùng ----------

type Pick3 = Array<{ id: number; name: string; p: number; reasons: string[] }>;
type Guess = {
  at: string; evidence_n: number; place: string | null; candidates_in_region: string[];
  top: Pick3; unknown_p: number; confirmed: string | null;
  mode?: 'digital' | 'self' | 'outsourced' | null; mode_reason?: string | null;
  notes?: string[];
  by_product?: Array<{ product: string; label: string; listings: number; top: Pick3; unknown_p: number }>;
};
type Evidence = { id: number; kind: string; value: string; detail: string | null; source: string | null; seen_at: string; quality?: string | null };
type Capture = { quality: string | null; retry_at: string | null };
const EV_KIND: Record<string, string> = {
  partner: 'Đối tác sản xuất shop tự khai', ships_from: 'Nơi gửi hàng', processing: 'Thời gian xử lý', delivery: 'Thời gian đặt → nhận (tới Mỹ)', description: 'Mô tả sản phẩm',
  gpsr: 'Nhà sản xuất (GPSR, EU)', shop_location: 'Nơi shop đặt', review_origin: 'Review nhắc nơi gửi', switch: 'Nghi đổi xưởng',
};

export function SupplierTab({ shopId, guess, evidence, capture, confirmed, canEdit, onChange }: { shopId: number; guess: Guess | null; evidence: Evidence[]; capture: Capture | null; confirmed: string | null; canEdit: boolean; onChange: () => void }) {
  const [val, setVal] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const save = async (v: string) => { await api(`/leads/shops/${shopId}/care`, { method: 'PATCH', body: { supplier_confirmed: v } }); setVal(null); onChange(); };
  const suspect = evidence.filter((e) => e.kind === 'description' && e.quality === 'suspect').length;
  const descN = evidence.filter((e) => e.kind === 'description').length;
  return (
    <div className="col gap12">
      {confirmed && <div className="notice small">Sales đã xác nhận: shop đang dùng <b>{confirmed}</b>.</div>}
      {suspect > 0 && (
        <div className="notice small">
          {suspect}/{descN} mô tả có vẻ bị Agent tóm tắt nên chưa so được câu chép từ catalog xưởng.{' '}
          {capture?.quality === 'suspect' ? (capture.retry_at ? 'Đã giao Agent đọc lại một lần.' : 'Tool sẽ giao Agent đọc lại ở lượt tới.') : ''}{' '}
          {canEdit && <>Muốn chắc ngay: mở trang sản phẩm trên Etsy và <Link to="/gui-trang-etsy">gửi trang vào tool</Link>.</>}
        </div>
      )}
      {guess?.mode === 'digital' ? (
        <div className="notice small"><b>Shop bán file số</b> ({guess.mode_reason}): sản phẩm là file tải về, không có hàng in nên không cần xưởng. Tool đã tách shop này khỏi danh sách lead.</div>
      ) : !guess || !guess.evidence_n ? (
        <p className="small muted" style={{ margin: 0 }}>Chưa có dấu vết. Agent đọc trang shop (đối tác sản xuất shop tự khai, nơi gửi hàng, mô tả vài sản phẩm) ở các lượt quét tới; review 90 ngày cũng có thể nhắc nơi gửi hàng.</p>
      ) : (
        <>
          {guess.place && (
            <div className="small">
              Gửi hàng từ <b>{guess.place}</b>.
              {guess.candidates_in_region.length > 0 && <> Xưởng trong danh bạ ở khu vực này: {guess.candidates_in_region.join(', ')}.</>}
            </div>
          )}
          {guess.top.length ? (
            <div className="table-wrap">
              <table>
                <thead><tr><th>Có thể là</th><th>Khả năng</th><th>Bằng chứng</th></tr></thead>
                <tbody>
                  {guess.top.map((x) => (
                    <tr key={x.id}>
                      <td><b>{x.name}</b>{x.id === 0 && <div className="small muted">shop tự làm hàng, ít khả năng thuê xưởng</div>}</td>
                      <td className="num">{Math.round(x.p * 100)}%</td>
                      <td className="small"><ul style={{ margin: 0, paddingLeft: 16 }}>{x.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul></td>
                    </tr>
                  ))}
                  <tr><td className="muted">Chưa rõ (xưởng khác, chưa đủ dấu vết)</td><td className="num muted">{Math.round(guess.unknown_p * 100)}%</td><td /></tr>
                </tbody>
              </table>
            </div>
          ) : <p className="small muted" style={{ margin: 0 }}>Dấu vết chưa khớp xưởng nào trong <Link to="/danh-ba-xuong">danh bạ</Link>.</p>}
          {guess.notes?.filter((n) => !/tóm tắt/.test(n)).map((n, i) => <div key={i} className="small">• {n}</div>)}
          {guess.by_product && guess.by_product.length > 1 && (
            <>
              <b className="small">Theo loại sản phẩm</b>
              <div className="table-wrap">
                <table>
                  <thead><tr><th>Loại</th><th className="num">Sản phẩm đã đọc</th><th>Có thể là</th><th className="num">Chưa rõ</th></tr></thead>
                  <tbody>
                    {guess.by_product.map((b) => (
                      <tr key={b.product}>
                        <td className="small">{b.label}</td>
                        <td className="num">{b.listings}</td>
                        <td className="small">{b.top.length ? b.top.map((x) => `${x.name} ${Math.round(x.p * 100)}%`).join(' · ') : <span className="muted">chưa đủ dấu vết</span>}</td>
                        <td className="num muted">{Math.round(b.unknown_p * 100)}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <span className="small muted">Một shop có thể thuê xưởng in loại này nhưng tự làm loại khác: mỗi loại là một cơ hội riêng.</span>
            </>
          )}
          <p className="small muted" style={{ margin: 0 }}>Đây là suy đoán từ dấu vết công khai ({guess.evidence_n} dấu vết, cập nhật {day(guess.at)}), không phải dữ liệu chắc chắn. Khi bằng chứng ngang nhau, tool ưu tiên xưởng phổ biến trên Etsy. Dùng để chuẩn bị câu hỏi, không khẳng định với shop.</p>
        </>
      )}
      {canEdit && (
        <div className="row gap8 wrap" style={{ alignItems: 'center' }}>
          <label className="small muted" htmlFor="sup-confirm">Xưởng đã xác nhận (sales hỏi được)</label>
          <input id="sup-confirm" className="input" style={{ maxWidth: 220 }} value={val ?? confirmed ?? ''} onChange={(e) => setVal(e.target.value)} placeholder="Tên xưởng" list="sup-names" />
          <datalist id="sup-names">{[...new Set(['Tự sản xuất', ...(guess?.top.map((x) => x.name) ?? [])])].map((x) => <option key={x} value={x} />)}</datalist>
          {val != null && val !== (confirmed ?? '') && <button type="button" className="btn primary sm" onClick={() => save(val)}>Lưu</button>}
          <Link className="btn sm" to="/gui-trang-etsy" title="Đang xem trang Etsy của shop này? Gửi vào tool để có mô tả nguyên văn">Gửi trang Etsy</Link>
        </div>
      )}
      {evidence.length > 0 && (
        <>
          <b>Dấu vết đã thu</b>
          <div className="col gap4">
            {evidence.map((e) => (
              <div key={e.id} className="small" style={{ borderLeft: '3px solid var(--line, #e7e5e0)', paddingLeft: 8 }}>
                <span className="muted">
                  {EV_KIND[e.kind] ?? e.kind} · {/^Sales gửi/.test(e.source ?? '') ? <Pill tone="brand">{e.source}</Pill> : (e.source ?? '')} · {day(e.seen_at)}                  {e.quality === 'suspect' && <> <Pill tone="warn">nghi tóm tắt</Pill></>}
                  {e.quality === 'page' && <> <Pill tone="muted">cả trang</Pill></>}
                </span>
                <div><b>{e.value}</b>{e.kind !== 'description' && e.detail && <span className="muted"> — {e.detail}</span>}</div>
                {e.kind === 'description' && e.detail && (
                  open === e.id ? <pre className="small" style={{ whiteSpace: 'pre-wrap', maxHeight: 240, overflow: 'auto', margin: 0 }}>{e.detail}</pre>
                    : <button type="button" className="btn sm" onClick={() => setOpen(e.id)}>Xem mô tả</button>
                )}
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// ---------- chăm sóc ----------

type Activity = { id: number; at: string; user: string | null; kind: string; text: string | null };
type CareShop = { id: number; assignee?: string | null; next_action_at?: string | null; last_contact_at?: string | null; group_name?: string | null; contact_email?: string | null; contact_phone?: string | null; owner_name: string | null; links: string[] };

export function CareTab({ shop, activities, kinds, canEdit, onChange }: { shop: CareShop; activities: Activity[]; kinds: Record<string, string>; canEdit: boolean; onChange: () => void }) {
  const [kind, setKind] = useState('contacted');
  const [text, setText] = useState('');
  const [next, setNext] = useState('');
  const [assignee, setAssignee] = useState<string | null>(null);
  const [opener, setOpener] = useState<{ text: string; facts: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  async function add() {
    setBusy(true); setErr('');
    try {
      await api(`/leads/shops/${shop.id}/activities`, { body: { kind, text, next_action_at: next || undefined } });
      setText(''); setNext(''); onChange();
    } catch (e) { setErr((e as Error).message); }
    setBusy(false);
  }
  async function care(body: Record<string, unknown>) {
    setErr('');
    try { await api(`/leads/shops/${shop.id}/care`, { method: 'PATCH', body }); onChange(); } catch (e) { setErr((e as Error).message); }
  }
  async function draft() {
    setBusy(true); setErr('');
    try { setOpener(await api(`/leads/shops/${shop.id}/opener`, { body: {} })); } catch (e) { setErr((e as Error).message); }
    setBusy(false);
  }
  return (
    <div className="col gap12">
      <div className="row gap12 wrap small" style={{ alignItems: 'flex-end' }}>
        <label className="col gap4">Người phụ trách
          <span className="row gap4">
            <input className="input" style={{ width: 160 }} disabled={!canEdit} value={assignee ?? shop.assignee ?? ''} onChange={(e) => setAssignee(e.target.value)} />
            {assignee != null && assignee !== (shop.assignee ?? '') && <button type="button" className="btn sm" onClick={async () => { await care({ assignee }); setAssignee(null); }}>Lưu</button>}
          </span>
        </label>
        <label className="col gap4">Hẹn liên hệ lại
          <input className="input" type="date" disabled={!canEdit} value={shop.next_action_at ?? ''} onChange={(e) => care({ next_action_at: e.target.value || null })} />
        </label>
        <span className="muted">Liên hệ gần nhất: {day(shop.last_contact_at)}{shop.group_name ? ` · Nhóm: ${shop.group_name}` : ''}</span>
      </div>
      {(shop.contact_email || shop.contact_phone) && <div className="small">Thông tin từ list: {[shop.contact_email, shop.contact_phone].filter(Boolean).join(' · ')}</div>}

      <div className="panel col gap8" style={{ padding: 12 }}>
        <div className="row gap8" style={{ justifyContent: 'space-between' }}>
          <b>Câu mở lời gợi ý</b>
          {canEdit && <button type="button" className="btn sm" disabled={busy} onClick={draft}><Sparkles size={13} />{opener ? 'Viết lại' : 'AI gợi ý'}</button>}
        </div>
        {opener ? (
          <>
            <textarea className="textarea" style={{ minHeight: 110 }} value={opener.text} onChange={(e) => setOpener({ ...opener, text: e.target.value })} aria-label="Câu mở lời" />
            <div className="row gap8 wrap">
              <button type="button" className="btn sm" onClick={() => navigator.clipboard?.writeText(opener.text)}><Copy size={13} />Chép</button>
              <span className="small muted">Dựa trên: {opener.facts.join(' · ') || 'thông tin chung'}</span>
            </div>
          </>
        ) : <span className="small muted">AI viết vài câu tiếng Anh từ số liệu shop và điểm mạnh xưởng trong Hồ sơ xưởng. Sales tự sửa và tự gửi qua kênh liên hệ công khai của shop; tool không gửi, không dùng nút nhắn tin của Etsy.</span>}
      </div>

      {canEdit && (
        <div className="col gap8">
          <b>Ghi hoạt động</b>
          <div className="row gap8 wrap">
            <select className="select" style={{ width: 'auto' }} value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Loại hoạt động">
              {Object.entries(kinds).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
            <label className="small row gap4">Hẹn lại <input className="input" type="date" value={next} onChange={(e) => setNext(e.target.value)} /></label>
          </div>
          <textarea className="textarea" style={{ minHeight: 60 }} value={text} onChange={(e) => setText(e.target.value)} placeholder="Liên hệ qua đâu, họ nói gì, đang dùng xưởng nào…" aria-label="Nội dung hoạt động" />
          <button type="button" className="btn primary sm" style={{ alignSelf: 'flex-start' }} disabled={busy} onClick={add}>Ghi</button>
        </div>
      )}
      {err && <div className="notice small bad">{err}</div>}
      {activities.length > 0 && (
        <div className="col gap4">
          {activities.map((a) => (
            <div key={a.id} className="small" style={{ borderLeft: '3px solid var(--line, #e7e5e0)', paddingLeft: 8 }}>
              <span className="muted">{day(a.at)}{a.user ? ` · ${a.user}` : ''}</span> <Pill tone="muted">{kinds[a.kind] ?? a.kind}</Pill>
              {a.text && <div>{a.text}</div>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
