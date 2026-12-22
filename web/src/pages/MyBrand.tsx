import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus, Sparkles, Trash2 } from 'lucide-react';
import { api } from '../api';
import { PageHead, Pill, PlatformBadge } from '../components';
import { fmtDate, type BrandProfile, type Channel } from '../lib';
import { useMeta } from '../store';
import { useAuth } from '../auth';

/** Kênh của mình có thể theo dõi (Agent quét như với đối thủ). */
const OWN_PLATFORMS = ['facebook', 'instagram', 'threads', 'tiktok', 'ad_library'] as const;
const PLACEHOLDER: Record<string, string> = {
  facebook: 'https://facebook.com/trang-cua-ban',
  instagram: 'https://instagram.com/tai-khoan-cua-ban',
  threads: 'https://threads.com/@tai-khoan-cua-ban',
  tiktok: 'https://www.tiktok.com/@tai-khoan-cua-ban',
  ad_library: 'Link Ad Library của page (tuỳ chọn)',
};

type Draft = { name: string; color: string; notes: string; profile: BrandProfile; links: Record<string, string> };

/**
 * Trang "Thương hiệu của tôi": hồ sơ thương hiệu (form + ô viết tự do) và kênh của mình (tuỳ chọn).
 * Lưu thành một bản ghi đối thủ có is_self = 1; AI tự chèn hồ sơ này vào Chat AI và nhận định báo cáo.
 */
export default function MyBrand() {
  const { competitors, palette, reloadCompetitors } = useMeta();
  const { canEdit } = useAuth();
  const me = competitors.find((c) => c.is_self);
  const [d, setD] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'good' | 'bad'; text: string } | null>(null);

  useEffect(() => {
    const links: Record<string, string> = {};
    for (const ch of me?.channels ?? []) links[ch.platform] = ch.url || ch.handle || '';
    setD({
      name: me?.name ?? '',
      color: me?.color ?? palette[0] ?? '#111827',
      notes: me?.notes ?? '',
      profile: { products: [{ name: '', price: '' }], ...(me?.profile ?? {}) },
      links,
    });
  }, [me?.id, me?.name, competitors.length]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!d) return null;
  const p = d.profile;
  const setP = (patch: Partial<BrandProfile>) => setD({ ...d, profile: { ...p, ...patch } });
  const products = p.products?.length ? p.products : [{ name: '', price: '' }];
  const setProduct = (i: number, patch: { name?: string; price?: string }) => setP({ products: products.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  const ro = !canEdit;

  async function save() {
    if (!d || !d.name.trim()) return;
    setSaving(true);
    setMsg(null);
    try {
      // Giữ nguyên các kênh cũ (cách thu thập, bật/tắt), chỉ cập nhật link.
      const old = new Map((me?.channels ?? []).map((ch) => [ch.platform, ch]));
      const channels: Channel[] = OWN_PLATFORMS.filter((k) => d.links[k]?.trim()).map((k) => {
        const v = d.links[k].trim();
        const base = old.get(k) ?? { platform: k, collector: 'muse', enabled: true, handle: '', url: '' };
        return { ...base, platform: k, ...(/^https?:\/\//.test(v) ? { url: v, handle: '' } : { handle: v, url: '' }) } as Channel;
      });
      const body = {
        name: d.name.trim(), color: d.color, notes: d.notes, is_self: true, channels,
        profile: { ...p, products: products.filter((x) => x.name?.trim()) },
      };
      const r = me ? await api<{ notice?: string | null }>(`/competitors/${me.id}`, { method: 'PATCH', body }) : await api<{ notice?: string | null }>('/competitors', { body });
      reloadCompetitors();
      setMsg({ tone: 'good', text: `Đã lưu. AI sẽ dùng hồ sơ này từ câu chat tiếp theo.${r.notice && channels.length ? ` ${r.notice}` : ''}` });
    } catch (e) {
      setMsg({ tone: 'bad', text: (e as Error).message });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="page" style={{ maxWidth: 980 }}>
      <PageHead
        title="Thương hiệu của tôi"
        sub="Khai báo thương hiệu của bạn để AI so sánh đối thủ với bạn và gợi ý sát sản phẩm, mục tiêu của bạn. Không bắt buộc điền hết."
        right={me ? <Pill tone="good">Đã khai báo</Pill> : <Pill tone="warn">Chưa khai báo</Pill>}
      />
      {!me && (
        <div className="notice small row gap8"><Sparkles size={14} />Chưa khai báo: AI chỉ phân tích đối thủ và không đoán bạn bán gì. Điền tên và vài ô bên dưới rồi bấm Lưu là đủ.</div>
      )}

      <section className="panel col gap12">
        <div><span className="eyebrow">Hồ sơ</span><h3 style={{ fontSize: 15 }}>Thương hiệu của bạn là ai</h3></div>
        <div className="grid g-2">
          <label className="field"><span>Tên thương hiệu</span><input className="input" value={d.name} disabled={ro} onChange={(e) => setD({ ...d, name: e.target.value })} placeholder="Ví dụ: Hana Beauty" /></label>
          <label className="field"><span>Ngành hàng</span><input className="input" value={p.industry ?? ''} disabled={ro} onChange={(e) => setP({ industry: e.target.value })} placeholder="Ví dụ: mỹ phẩm thuần chay, chăm sóc môi" /></label>
        </div>

        <div className="field">
          <span>Sản phẩm chủ lực</span>
          <div className="col gap8">
            {products.map((x, i) => (
              <div key={i} className="row gap8">
                <input className="input grow" value={x.name ?? ''} disabled={ro} onChange={(e) => setProduct(i, { name: e.target.value })} placeholder="Tên sản phẩm" aria-label="Tên sản phẩm" />
                <input className="input" style={{ width: 140 }} value={x.price ?? ''} disabled={ro} onChange={(e) => setProduct(i, { price: e.target.value })} placeholder="Giá, vd 189k" aria-label="Giá" />
                {!ro && <button type="button" className="icon-btn sm" aria-label="Xoá sản phẩm" onClick={() => setP({ products: products.filter((_, j) => j !== i) })}><Trash2 size={14} /></button>}
              </div>
            ))}
            {!ro && <button type="button" className="btn sm" style={{ alignSelf: 'flex-start' }} onClick={() => setP({ products: [...products, { name: '', price: '' }] })}><Plus size={13} />Thêm sản phẩm</button>}
          </div>
        </div>

        <div className="grid g-2">
          <label className="field"><span>Khách hàng mục tiêu</span><textarea className="textarea" style={{ minHeight: 70 }} value={p.audience ?? ''} disabled={ro} onChange={(e) => setP({ audience: e.target.value })} placeholder="Ví dụ: nữ 20–30 tuổi, da nhạy cảm, thích sản phẩm lành tính" /></label>
          <label className="field"><span>Kênh bán</span><textarea className="textarea" style={{ minHeight: 70 }} value={p.sales_channels ?? ''} disabled={ro} onChange={(e) => setP({ sales_channels: e.target.value })} placeholder="Ví dụ: Shopee Mall, TikTok Shop, website" /></label>
          <label className="field"><span>Điểm khác biệt so với đối thủ</span><textarea className="textarea" style={{ minHeight: 70 }} value={p.differentiators ?? ''} disabled={ro} onChange={(e) => setP({ differentiators: e.target.value })} placeholder="Ví dụ: 100% thuần chay, giá mềm hơn hàng Hàn 30%" /></label>
          <label className="field"><span>Mục tiêu hiện tại</span><textarea className="textarea" style={{ minHeight: 70 }} value={p.goals ?? ''} disabled={ro} onChange={(e) => setP({ goals: e.target.value })} placeholder="Ví dụ: tháng 12 đẩy son dưỡng làm quà Giáng sinh" /></label>
        </div>
        <label className="field">
          <span>Viết thêm (tự do)</span>
          <textarea className="textarea" style={{ minHeight: 90 }} value={d.notes} disabled={ro} onChange={(e) => setD({ ...d, notes: e.target.value })} placeholder="Bất cứ điều gì AI nên biết: chiến dịch đang chạy, thông điệp thương hiệu, điều nên tránh…" />
        </label>
      </section>

      <section className="panel col gap12">
        <div>
          <span className="eyebrow">Tuỳ chọn</span><h3 style={{ fontSize: 15 }}>Theo dõi kênh của bạn</h3>
          <p className="small muted" style={{ margin: '4px 0 0' }}>Dán link kênh để Agent quét như với đối thủ. AI sẽ so bạn với đối thủ bằng số liệu thật (số bài, tương tác, format, khuyến mãi). Để trống thì AI chỉ dựa vào hồ sơ.</p>
        </div>
        {OWN_PLATFORMS.map((k) => (
          <div key={k} className="row gap8">
            <span style={{ width: 120 }}><PlatformBadge platform={k} /></span>
            <input className="input grow" value={d.links[k] ?? ''} disabled={ro} onChange={(e) => setD({ ...d, links: { ...d.links, [k]: e.target.value } })} placeholder={PLACEHOLDER[k]} aria-label={`Kênh ${k}`} />
          </div>
        ))}
        {me && me.channels.length > 0 && (
          <div className="small muted">
            {me.posts ? `Đã thu ${me.posts} bài, gần nhất ${fmtDate(me.last_post_at)}.` : 'Chưa thu bài nào.'}
            {me.scan && <> · <Pill tone={me.scan.tone}>{me.scan.label}</Pill></>}
            {' '}Xem bài của bạn ở <Link to="/explorer">Explorer</Link>.
          </div>
        )}
      </section>

      {msg && <div className={`notice small${msg.tone === 'bad' ? ' bad' : ''}`}>{msg.text}</div>}
      {canEdit ? (
        <div className="row gap8">
          <button type="button" className="btn primary" disabled={saving || !d.name.trim()} onClick={save}>{saving ? 'Đang lưu…' : 'Lưu'}</button>
          {!d.name.trim() && <span className="small muted">Cần ít nhất tên thương hiệu.</span>}
        </div>
      ) : <p className="small muted">Bạn đang ở quyền Xem. Vận hành hoặc Biên tập sửa được trang này.</p>}
    </div>
  );
}
