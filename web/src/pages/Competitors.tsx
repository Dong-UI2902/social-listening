import { useState } from 'react';
import { Archive, Pencil, Plus, Trash2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { api, useApi } from '../api';
import { Avatar, Drawer, Empty, PageHead, Pill, PlatformBadge } from '../components';
import { fmtDate, timeAgo, type Channel, type Competitor } from '../lib';
import { useMeta } from '../store';
import { useAuth } from '../auth';

type Draft = { id?: number; name: string; color: string; notes: string; is_self: boolean; archived: boolean; channels: Channel[] };

const emptyChannel = (platform = 'facebook'): Channel => ({ platform, handle: '', url: '', collector: 'muse', enabled: true });

/** Cảnh báo cho từng dòng kênh trong form: kênh nào sẽ không được quét và vì sao. */
function channelWarning(ch: Channel, hasIgToken: boolean, platformReady: boolean, hasApify = true): string | null {
  if (!ch.enabled) return null;
  if (!platformReady) return 'Nền tảng này chưa hỗ trợ, kênh sẽ không được quét.';
  if (ch.platform !== 'ad_library' && !(ch.url || ch.handle)) return 'Đang để trống: kênh này sẽ bị bỏ qua.';
  if (ch.collector === 'instagram_graph' && !hasIgToken) return 'Chưa nhập token Instagram Graph API nên kênh này sẽ không được quét. Chọn "Agent" để Agent quét.';
  if (ch.collector === 'apify_tiktok' && ch.platform !== 'tiktok') return 'Apify chỉ dùng cho kênh TikTok.';
  if (ch.collector === 'apify_tiktok' && !hasApify) return 'Chưa nhập Apify token trong Cài đặt nên kênh này sẽ không được quét. Chọn "Agent" để Agent quét.';
  if (ch.collector !== 'muse' && ch.collector !== 'instagram_graph' && ch.collector !== 'apify_tiktok') return 'Cách thu thập này chưa tự chạy. Chọn "Agent" để được quét tự động.';
  return null;
}

export default function Competitors({ ffm = false }: { ffm?: boolean }) {
  const { competitors: all, platforms, collectors, palette, reloadCompetitors } = useMeta();
  // Thương hiệu của mình quản lý ở trang riêng "Thương hiệu của tôi".
  const competitors = all.filter((c) => !c.is_self);
  const { isAdmin, canEdit } = useAuth();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const settings = useApi<Record<string, string>>(isAdmin ? '/settings' : null);
  const hasIgToken = !!settings.data?.ig_access_token;
  const hasApify = !settings.data || !!settings.data.apify_token;

  const openNew = () =>
    setDraft({ name: '', color: palette[competitors.length % Math.max(1, palette.length)] ?? '#22c55e', notes: '', is_self: false, archived: false, channels: ['facebook', 'instagram', 'threads', 'tiktok', 'ad_library'].map(emptyChannel) });
  const openEdit = (c: Competitor) =>
    setDraft({ id: c.id, name: c.name, color: c.color, notes: c.notes ?? '', is_self: !!c.is_self, archived: !!c.archived, channels: c.channels.map((ch) => ({ ...ch, enabled: !!ch.enabled })) });

  async function save() {
    if (!draft) return;
    setSaving(true);
    setErr(null);
    try {
      const body = { ...draft, channels: draft.channels.filter((c) => c.handle || c.url || c.platform === 'ad_library') };
      const r = draft.id ? await api<{ notice?: string | null }>(`/competitors/${draft.id}`, { method: 'PATCH', body }) : await api<{ notice?: string | null }>('/competitors', { body });
      reloadCompetitors();
      setDraft(null);
      if (r.notice) setNotice(r.notice);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  const setCh = (i: number, patch: Partial<Channel>) => draft && setDraft({ ...draft, channels: draft.channels.map((c, j) => (j === i ? { ...c, ...patch } : c)) });

  return (
    <div className="page">
      <PageHead
        title={ffm ? 'Xưởng đối thủ' : 'Đối thủ & kênh theo dõi'}
        sub={ffm
          ? 'Fanpage của các xưởng fulfillment khác và group của seller (dán link facebook.com/groups/… vào kênh Facebook). Agent đọc bài và comment để tìm seller đang bực (trang Khách đang bực). Group riêng tư chỉ đọc được khi tài khoản Agent đã là thành viên; Agent không tự tham gia group.'
          : 'Thêm đối thủ, gắn kênh và chọn cách thu thập cho từng kênh. Kênh mới được tự động đưa vào skill Agent và lịch quét.'}
        right={canEdit ? <button type="button" className="btn brand" onClick={openNew}><Plus size={15} />Thêm đối thủ</button> : <Pill>Chỉ xem</Pill>}
      />
      {notice && (
        <div className="notice row gap8" style={{ justifyContent: 'space-between' }}>
          <span>{notice} <Link to="/huong-dan#them-doi-thu">Xem quy trình</Link></span>
          <button type="button" className="icon-btn sm" aria-label="Đóng" onClick={() => setNotice(null)}>×</button>
        </div>
      )}
      {competitors.length ? (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Đối thủ</th><th>Kênh</th><th>Trạng thái quét</th><th>Bài đã thu</th><th>Bài gần nhất</th><th></th></tr></thead>
            <tbody>
              {competitors.map((c) => (
                <tr key={c.id} style={{ opacity: c.archived ? 0.5 : 1 }}>
                  <td>
                    <div className="row gap8">
                      <Avatar name={c.name} color={c.color} />
                      <div>
                        <b>{c.name}</b>
                        <div className="row gap4 wrap">
                          {c.is_demo ? <Pill tone="warn">Dữ liệu mẫu</Pill> : null}
                          {c.archived ? <Pill>Đã lưu trữ</Pill> : null}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td>
                    <div className="col gap4">
                      {c.channels.map((ch) => (
                        <div key={ch.id} className="row gap8 small" style={{ opacity: ch.enabled ? 1 : 0.45 }}>
                          <PlatformBadge platform={ch.platform} />
                          <span className="muted">{collectors[ch.collector]?.label ?? ch.collector}</span>
                          {ch.last_status && <span className={ch.last_status.startsWith('lỗi') ? 'small' : 'small muted'} style={{ color: ch.last_status.startsWith('lỗi') ? 'var(--bad)' : undefined }}>· {ch.last_status} ({timeAgo(ch.last_collected_at)})</span>}
                          {ch.id != null && c.scan?.pending_backfill.includes(ch.id) && <Pill tone="info">chờ quét lùi</Pill>}
                          {!c.is_demo && (() => { const w = channelWarning(ch, hasIgToken, !!platforms[ch.platform]?.ready, hasApify); return w ? <span className="small" style={{ color: 'var(--warn)' }} title={w}>· không được quét</span> : null; })()}
                        </div>
                      ))}
                      {!c.channels.length && <span className="muted small">Chưa gắn kênh</span>}
                    </div>
                  </td>
                  <td style={{ maxWidth: 260 }}>
                    {c.scan ? (
                      <div className="col gap4">
                        <span><Pill tone={c.scan.tone}>{c.scan.label}</Pill></span>
                        {c.scan.detail && <span className="small muted">{c.scan.detail}</span>}
                      </div>
                    ) : <span className="muted small">—</span>}
                  </td>
                  <td className="num">{c.posts}</td>
                  <td>{fmtDate(c.last_post_at)}</td>
                  <td style={{ textAlign: 'right' }}>{canEdit && <button type="button" className="icon-btn" aria-label="Sửa" onClick={() => openEdit(c)}><Pencil size={15} /></button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="panel"><Empty title="Chưa có đối thủ nào">Thương hiệu của bạn khai báo ở trang <Link to="/thuong-hieu">Thương hiệu của tôi</Link>.<br /><button type="button" className="btn primary" onClick={openNew}>Thêm đối thủ đầu tiên</button></Empty></div>
      )}

      <Drawer wide open={!!draft} onClose={() => setDraft(null)} title={<b>{draft?.id ? `Sửa ${draft.name}` : 'Thêm đối thủ'}</b>}>
        {draft && (
          <>
            <div className="grid g-2">
              <label className="field"><span>Tên đối thủ</span><input id="c-name" className="input" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="Ví dụ: Hana Beauty" /><small>Đặt đúng tên này trong file Agent để tool tự khớp.</small></label>
              <label className="field"><span>Màu trên biểu đồ</span>
                <div className="row gap8 wrap">
                  {palette.map((p) => (
                    <button type="button" key={p} aria-label={p} onClick={() => setDraft({ ...draft, color: p })} style={{ width: 26, height: 26, borderRadius: '50%', background: p, border: draft.color === p ? '3px solid var(--fg)' : '2px solid #fff', boxShadow: '0 0 0 1px var(--line-2)', cursor: 'pointer' }} />
                  ))}
                </div>
              </label>
            </div>
            <label className="field"><span>Ghi chú</span><textarea id="c-notes" className="textarea" style={{ minHeight: 70 }} value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} placeholder="Phân khúc giá, sản phẩm chủ lực, điểm cần để ý…" /></label>
            <div className="row gap16 wrap">
              {draft.id && <label className="row gap8"><button type="button" className={'switch' + (draft.archived ? ' on' : '')} onClick={() => setDraft({ ...draft, archived: !draft.archived })} aria-pressed={draft.archived} /><Archive size={14} />Tạm dừng theo dõi</label>}
            </div>

            <div className="col gap8">
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <div><b>Kênh theo dõi</b><div className="small muted">Mỗi dòng một kênh. Thêm bao nhiêu kênh cũng được.</div></div>
                <button type="button" className="btn sm" onClick={() => setDraft({ ...draft, channels: [...draft.channels, emptyChannel('other')] })}><Plus size={13} />Thêm kênh</button>
              </div>
              <div className="chan-row small muted" style={{ fontWeight: 600 }}><span>Kênh</span><span>URL hoặc @handle</span><span>Cách thu thập</span><span>Bật</span><span /></div>
              {draft.channels.map((ch, i) => (
                <div className="chan-row" key={i}>
                  <select className="select" value={ch.platform} onChange={(e) => setCh(i, { platform: e.target.value })} aria-label="Kênh">
                    {Object.entries(platforms).map(([k, p]) => <option key={k} value={k}>{p.label}{p.ready ? '' : ' (sắp có)'}</option>)}
                  </select>
                  <input className="input" value={ch.url || ch.handle || ''} aria-label="URL hoặc handle"
                    placeholder={ch.platform === 'ad_library' ? 'Dán link Ad Library của page (hoặc page ID)' : ch.platform === 'tiktok' ? 'https://www.tiktok.com/@ten-tai-khoan' : ch.platform === 'shopee' ? 'https://shopee.vn/ten-shop' : 'https://… hoặc @handle'}
                    title={ch.platform === 'ad_library' ? adHint(ch.url || ch.handle || '') : undefined}
                    onChange={(e) => {
                      const v = e.target.value;
                      setCh(i, /^https?:\/\//.test(v) ? { url: v, handle: '' } : { handle: v, url: '' });
                    }} />
                  <select className="select" value={ch.collector} onChange={(e) => setCh(i, { collector: e.target.value })} aria-label="Cách thu thập">
                    {Object.entries(collectors).map(([k, c]) => <option key={k} value={k}>{c.label}</option>)}
                  </select>
                  <button type="button" className={'switch' + (ch.enabled ? ' on' : '')} onClick={() => setCh(i, { enabled: !ch.enabled })} aria-label="Bật kênh" aria-pressed={!!ch.enabled} />
                  <button type="button" className="icon-btn sm" aria-label="Xoá kênh" onClick={() => setDraft({ ...draft, channels: draft.channels.filter((_, j) => j !== i) })}><Trash2 size={14} /></button>
                  {(() => { const w = channelWarning(ch, hasIgToken, !!platforms[ch.platform]?.ready, hasApify); return w ? <div className="small chan-warn">{w}</div> : null; })()}
                </div>
              ))}
              {draft.channels.filter((c) => c.platform === 'ad_library').map((c, i) => (
                <div key={'ad' + i} className={'notice small' + (adPageId(c.url || c.handle || '') ? '' : ' warn')}>{adHint(c.url || c.handle || '')}</div>
              ))}
              <div className="notice small">
                <b>Bấm Lưu xong tool sẽ:</b> xếp việc cho các kênh trong vài giây. Kênh mới được <b>quét lùi</b> trước (lấy bài cũ), sau đó mới vào lịch quét hằng ngày.
                Agent nhận việc ở lượt ghé tới (hoặc bấm “Gọi Agent làm ngay” ở trang Agent); số đối thủ quét lùi mỗi lượt chỉnh ở trang Agent. Theo dõi tiến độ ở cột <b>Trạng thái quét</b>.
                Không cần dán lại skill vào Agent. <Link to="/huong-dan#them-doi-thu">Xem quy trình</Link>
              </div>
            </div>
            {err && <div className="notice bad">{err}</div>}
            <div className="row gap8">
              <button type="button" className="btn primary" disabled={saving || !draft.name.trim()} onClick={save}>{saving ? 'Đang lưu…' : 'Lưu'}</button>
              <button type="button" className="btn" onClick={() => setDraft(null)}>Huỷ</button>
              {draft.id && (
                <button type="button" className="btn danger" style={{ marginLeft: 'auto' }}
                  onClick={async () => {
                    if (!draft.id) return;
                    if ((document.getElementById('c-name') as HTMLInputElement | null)?.dataset.confirm !== '1') {
                      const el = document.getElementById('c-name') as HTMLInputElement;
                      el.dataset.confirm = '1';
                      setErr(`Bấm "Xoá đối thủ" lần nữa để xoá ${draft.name} và toàn bộ dữ liệu đã thu. Không hoàn tác được. Muốn giữ dữ liệu thì dùng "Tạm dừng theo dõi".`);
                      return;
                    }
                    await api(`/competitors/${draft.id}`, { method: 'DELETE' });
                    reloadCompetitors();
                    setDraft(null);
                  }}>
                  <Trash2 size={14} />Xoá đối thủ
                </button>
              )}
            </div>
          </>
        )}
      </Drawer>
    </div>
  );
}

/** Page ID trong ô Ad Library: số thuần, hoặc link có view_all_page_id. Khớp với adLibraryPageId ở server. */
function adPageId(v: string): string | null {
  const s = v.trim();
  if (/^\d{6,}$/.test(s)) return s;
  return s.match(/[?&]view_all_page_id=(\d{6,})/)?.[1] ?? null;
}

function adHint(v: string): string {
  const id = adPageId(v);
  if (id) return `Ad Library: theo page ID ${id}. Agent mở thẳng trang quảng cáo của page này, không lẫn page khác.`;
  if (v.trim()) return `Ad Library: đang tìm theo từ khoá "${v.trim()}", dễ lẫn quảng cáo của trang khác. Nên dán link: vào fanpage → Minh bạch về trang → Xem trong Thư viện quảng cáo → copy link.`;
  return 'Ad Library: để trống thì tìm theo tên đối thủ. Nên dán link: vào fanpage → Minh bạch về trang → Xem trong Thư viện quảng cáo → copy link.';
}
