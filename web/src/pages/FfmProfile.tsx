import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, useApi } from '../api';
import { PageHead } from '../components';
import { useAuth } from '../auth';
import { CalibrationPanel, parseRealVolumes, realVolumesText, RulesPanel, type Rule, type RuleMeta } from './FfmRules';

type Weights = { scale: number; growth: number; fit: number; pain: number; contact: number };
type Profile = {
  products: string[]; markets: string[]; min_per_day: number; mid_per_day: number; big_per_day: number; weights: Weights; customers: string[]; budget_month: number; refresh_days: number; usp: string; auto_find_weekly: number;
  methods: string[]; ship_from: string[]; proc_days: number; ship_days: number; solves: string[]; exclude: string[]; hard_products: boolean; hard_markets: boolean;
  real_volumes: Array<{ key: string; name: string; per_day: number }>; method_factor: { last_month: number; reviews: number; lifetime: number }; rules: Rule[];
  configured?: boolean;
};
type Opt = { key: string; label: string };
type Resp = RuleMeta & { profile: Profile; defaults: Profile; products: Opt[]; review_pains: Opt[]; methods: Opt[]; solves: Opt[]; review_task: { shops_per_task: number; max_listings?: number; reread_days: number } };

const GROUPS: Array<{ key: keyof Weights; label: string; hint: string }> = [
  { key: 'scale', label: 'Quy mô', hint: 'Số đơn mỗi ngày so với 3 bậc bên dưới' },
  { key: 'growth', label: 'Đà tăng', hint: 'Số đơn 3 tháng gần nhất so với trước' },
  { key: 'fit', label: 'Hợp với xưởng', hint: 'Bán đúng sản phẩm xưởng in được, có dấu hiệu POD, ở đúng thị trường' },
  { key: 'pain', label: 'Dấu hiệu lỗi FFM', hint: 'Review người mua chê giao chậm, in kém, sai hàng, hàng vỡ, thất lạc' },
  { key: 'contact', label: 'Liên hệ được', hint: 'Có tên chủ shop, website hoặc mạng xã hội công khai' },
];

/** Hồ sơ xưởng: mỗi khách FFM tự khai một lần, tool chấm điểm lead theo hồ sơ này. */
export default function FfmProfilePage() {
  const { canEdit } = useAuth();
  const { data, reload } = useApi<Resp>('/ffm/profile');
  const [p, setP] = useState<Profile | null>(null);
  const [markets, setMarkets] = useState('');
  const [customers, setCustomers] = useState('');
  const [shipFrom, setShipFrom] = useState('');
  const [exclude, setExclude] = useState('');
  const [realText, setRealText] = useState('');
  const [calKey, setCalKey] = useState(0);
  const [msg, setMsg] = useState<{ tone: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!data) return;
    setP(data.profile);
    setMarkets(data.profile.markets.join(', '));
    setCustomers(data.profile.customers.join('\n'));
    setShipFrom(data.profile.ship_from.join(', '));
    setExclude(data.profile.exclude.join('\n'));
    setRealText(realVolumesText(data.profile.real_volumes ?? []));
  }, [data]);

  if (!data || !p) return <div className="page"><PageHead title="Hồ sơ xưởng" /></div>;
  const sum = Object.values(p.weights).reduce((a, b) => a + (Number(b) || 0), 0);
  const set = (patch: Partial<Profile>) => setP({ ...p, ...patch });
  const toggle = (k: string) => set({ products: p.products.includes(k) ? p.products.filter((x) => x !== k) : [...p.products, k] });
  const toggleIn = (field: 'methods' | 'solves', k: string) => set({ [field]: p[field].includes(k) ? p[field].filter((x) => x !== k) : [...p[field], k] } as Partial<Profile>);
  const slowShip = p.solves.includes('ship') && (p.ship_days >= 7 || (shipFrom && !/\bUS\b/i.test(shipFrom) && /\b(CN|HK|VN|IN)\b/i.test(shipFrom)));

  async function save() {
    if (!p) return;
    setBusy(true); setMsg(null);
    try {
      await api('/ffm/profile', { method: 'PUT', body: {
        ...p, markets: markets.split(/[\s,;]+/).filter(Boolean), customers: customers.split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean),
        ship_from: shipFrom.split(/[\s,;]+/).filter(Boolean), exclude: exclude.split(/\n/).map((x) => x.trim()).filter(Boolean),
        real_volumes: parseRealVolumes(realText),
      } });
      setMsg({ tone: '', text: 'Đã lưu. Điểm ở trang Lead đã tính lại theo hồ sơ mới.' });
      reload();
      setCalKey((k) => k + 1);
    } catch (e) { setMsg({ tone: 'bad', text: (e as Error).message }); }
    setBusy(false);
  }

  return (
    <div className="page">
      <PageHead
        title="Hồ sơ xưởng"
        sub={<>Khai một lần: xưởng in được gì, giao thị trường nào, bao nhiêu đơn thì đáng làm. Tool chấm mỗi shop ở trang <Link to="/lead">Lead</Link> theo thang 100 dựa trên hồ sơ này.</>}
        right={canEdit && <button type="button" className="btn primary sm" disabled={busy} onClick={save}>{busy ? 'Đang lưu…' : 'Lưu hồ sơ'}</button>}
      />
      {!p.configured && <div className="notice small">Chưa có hồ sơ: đang dùng giá trị mặc định. Chọn sản phẩm xưởng in được rồi bấm <b>Lưu hồ sơ</b>.</div>}
      {msg && <div className={'notice small ' + msg.tone}>{msg.text}</div>}

      <div className="panel col gap12">
        <b>Sản phẩm xưởng in được</b>
        <div className="row gap8 wrap">
          {data.products.map((x) => (
            <label key={x.key} className={'pill t-' + (p.products.includes(x.key) ? 'brand' : 'muted')} style={{ cursor: canEdit ? 'pointer' : 'default' }}>
              <input type="checkbox" checked={p.products.includes(x.key)} disabled={!canEdit} onChange={() => toggle(x.key)} style={{ marginRight: 6 }} />{x.label}
            </label>
          ))}
        </div>
        <label className="col gap4 small">Thị trường ưu tiên (mã nước của shop, cách nhau dấu phẩy; để trống = mọi nước)
          <input className="input" value={markets} disabled={!canEdit} onChange={(e) => setMarkets(e.target.value)} placeholder="US, GB, CA, AU" />
        </label>
      </div>

      <div className="panel col gap12">
        <div className="col gap4">
          <b>Năng lực xưởng</b>
          <span className="small muted">Dùng để ghép 2 chiều: không chỉ shop có hợp xưởng không, mà xưởng có giải quyết được đúng vấn đề shop đang gặp không. AI cũng đọc phần này khi chấm comment và bài tìm xưởng.</span>
        </div>
        <div className="col gap4 small">Phương pháp in
          <div className="row gap8 wrap">
            {data.methods.map((x) => (
              <label key={x.key} className={'pill t-' + (p.methods.includes(x.key) ? 'brand' : 'muted')} style={{ cursor: canEdit ? 'pointer' : 'default' }}>
                <input type="checkbox" checked={p.methods.includes(x.key)} disabled={!canEdit} onChange={() => toggleIn('methods', x.key)} style={{ marginRight: 6 }} />{x.label}
              </label>
            ))}
          </div>
        </div>
        <div className="row gap12 wrap">
          <label className="col gap4 small" style={{ width: 220 }}>Gửi hàng từ (mã nước)
            <input className="input" value={shipFrom} disabled={!canEdit} onChange={(e) => setShipFrom(e.target.value)} placeholder="US, CN" />
          </label>
          <label className="col gap4 small" style={{ width: 200 }}>Xử lý thường mất (ngày, 0 = chưa khai)
            <input className="input" type="number" min={0} value={p.proc_days} disabled={!canEdit} onChange={(e) => set({ proc_days: Number(e.target.value) })} />
          </label>
          <label className="col gap4 small" style={{ width: 200 }}>Giao tới khách mất (ngày)
            <input className="input" type="number" min={0} value={p.ship_days} disabled={!canEdit} onChange={(e) => set({ ship_days: Number(e.target.value) })} />
          </label>
        </div>
        <div className="col gap4 small">Xưởng giải quyết tốt (để trống = coi như được hết)
          <div className="row gap8 wrap">
            {data.solves.map((x) => (
              <label key={x.key} className={'pill t-' + (p.solves.includes(x.key) ? 'good' : 'muted')} style={{ cursor: canEdit ? 'pointer' : 'default' }}>
                <input type="checkbox" checked={p.solves.includes(x.key)} disabled={!canEdit} onChange={() => toggleIn('solves', x.key)} style={{ marginRight: 6 }} />{x.label}
              </label>
            ))}
          </div>
          <span className="muted">Lead chỉ được cộng Intent cho lời chê thuộc các mục đã chọn. Ví dụ xưởng giao từ Trung Quốc 7–12 ngày thì đừng chọn “Giao nhanh”: shop đang bị chê giao chậm chuyển sang sẽ còn chậm hơn.</span>
          {slowShip && <div className="notice small" style={{ marginTop: 4 }}>Đang chọn “Giao nhanh” trong khi xưởng gửi từ châu Á hoặc giao từ 7 ngày. Kiểm tra lại: nếu đơn cho shop Mỹ không làm ở xưởng Mỹ thì bỏ chọn mục này.</div>}
        </div>
        <label className="col gap4 small">Không nhận (mỗi dòng một từ khoá; shop hoặc comment khớp thì xếp “Ngoài khả năng xưởng”)
          <textarea className="textarea" style={{ minHeight: 70 }} value={exclude} disabled={!canEdit} onChange={(e) => setExclude(e.target.value)} placeholder={'furniture\nwedding dress\nin offset số lượng lớn'} />
        </label>
        <div className="col gap4 small">
          <label className="row gap8"><input type="checkbox" checked={p.hard_products} disabled={!canEdit} onChange={(e) => set({ hard_products: e.target.checked })} />Loại hẳn shop không bán sản phẩm nào xưởng in được (mặc định chỉ trừ điểm)</label>
          <label className="row gap8"><input type="checkbox" checked={p.hard_markets} disabled={!canEdit} onChange={(e) => set({ hard_markets: e.target.checked })} />Loại hẳn shop ngoài thị trường ưu tiên (mặc định chỉ trừ điểm)</label>
          <span className="muted">Shop bị loại không tốn lượt đo lại và đọc review. Bật lọc cứng khi chắc chắn, vì lead bị loại sẽ không hiện ở danh sách gọi.</span>
        </div>
      </div>

      <div className="panel col gap12">
        <b>Ngưỡng volume (đơn/ngày)</b>
        <div className="row gap12 wrap">
          {([['min_per_day', 'Tối thiểu (dưới mức này: loại)'], ['mid_per_day', 'Khách vừa'], ['big_per_day', 'Khách lớn']] as const).map(([k, label]) => (
            <label key={k} className="col gap4 small" style={{ width: 200 }}>{label}
              <input className="input" type="number" min={0} value={p[k]} disabled={!canEdit} onChange={(e) => set({ [k]: Number(e.target.value) } as Partial<Profile>)} />
            </label>
          ))}
        </div>
        <p className="small muted" style={{ margin: 0 }}>Quy mô được điểm tối đa từ mức “Khách lớn”, 70% từ “Khách vừa”, 40% từ “Tối thiểu”. Shop dưới mức tối thiểu vẫn được giữ nếu đang tăng rất nhanh (trên 30% sau 3 tháng). Tool chỉ đọc review và trang shop của shop từ mức tối thiểu trở lên.</p>
      </div>

      <div className="panel col gap12">
        <div className="row gap8" style={{ justifyContent: 'space-between' }}>
          <b>Trọng số thang 100</b>
          <span className={'small ' + (sum === 100 ? 'muted' : '')} style={sum === 100 ? undefined : { color: 'var(--warn, #b45309)' }}>Tổng {sum}{sum !== 100 && ' (tool tự quy về 100)'}</span>
        </div>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Nhóm</th><th>Chấm theo</th><th style={{ width: 110 }}>Điểm tối đa</th></tr></thead>
            <tbody>
              {GROUPS.map((g) => (
                <tr key={g.key}>
                  <td><b>{g.label}</b></td>
                  <td className="small muted">{g.hint}</td>
                  <td><input className="input" type="number" min={0} max={100} value={p.weights[g.key]} disabled={!canEdit} onChange={(e) => set({ weights: { ...p.weights, [g.key]: Number(e.target.value) } })} aria-label={`Điểm tối đa ${g.label}`} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="small muted" style={{ margin: 0 }}>
          Tool chấm 2 điểm riêng: <b>Fit</b> (Quy mô, Đà tăng, Hợp với xưởng, Liên hệ được; quy về 100, phần chưa đo không tính) và <b>Intent</b> (Dấu hiệu lỗi FFM và nghi đổi xưởng).
          {' '}Xếp loại: <b>Nóng</b> khi Fit từ 65 và Intent từ 40 (gọi trước), <b>Ấm</b> khi Fit từ 60 (hoặc Fit từ 40 mà Intent từ 40), còn lại Để sau. Shop bán file số, ngoài khả năng xưởng (lọc cứng), không có đơn, dưới ngưỡng tối thiểu hoặc đang là khách thì tách riêng.
          {' '}Dấu hiệu lỗi FFM: tool đọc toàn bộ review 1–3 sao trong 90 ngày của mỗi shop (30 ngày đọc lại một lần), đếm review chê {data.review_pains.map((x) => x.label.toLowerCase()).join(', ')} trên tổng review cùng kỳ.
        </p>
        {canEdit && <button type="button" className="btn sm" style={{ alignSelf: 'flex-start' }} onClick={() => set({ weights: data.defaults.weights })}>Về trọng số mặc định</button>}
      </div>

      <RulesPanel rules={p.rules ?? []} meta={data} canEdit={canEdit} onChange={(rules) => set({ rules })} />
      <CalibrationPanel key={calKey} text={realText} onText={setRealText} canEdit={canEdit} onApplied={reload} />

      <div className="panel col gap12">
        <b>Tra cứu tự động</b>
        <div className="row gap12 wrap">
          <label className="col gap4 small" style={{ width: 220 }}>Ngân sách lượt tra mỗi tháng
            <input className="input" type="number" min={0} value={p.budget_month} disabled={!canEdit} onChange={(e) => set({ budget_month: Number(e.target.value) })} />
          </label>
          <label className="col gap4 small" style={{ width: 220 }}>Đo lại volume mỗi (ngày, 0 = tắt)
            <input className="input" type="number" min={0} max={90} value={p.refresh_days} disabled={!canEdit} onChange={(e) => set({ refresh_days: Number(e.target.value) })} />
          </label>
          <label className="col gap4 small" style={{ width: 220 }}>Tự tìm shop mới: lượt/tuần (0 = tắt)
            <input className="input" type="number" min={0} value={p.auto_find_weekly} disabled={!canEdit} onChange={(e) => set({ auto_find_weekly: Number(e.target.value) })} />
          </label>
        </div>
        <p className="small muted" style={{ margin: 0 }}>
          Mỗi lần tra 1 shop tốn 1 lượt, đọc review 1 shop khoảng 2–4 lượt, mỗi lần tìm 25 shop mới tốn 10 lượt. Chạm ngân sách tháng thì mọi việc tự động dừng tới tháng sau.
          Shop Nóng/Ấm được đo lại dày gấp đôi, shop Để sau thưa gấp đôi. Đo nhiều lần mới có “đơn/ngày đo thật” thay cho số ước tính.
        </p>
      </div>

      <div className="panel col gap8">
        <b>Điểm mạnh của xưởng</b>
        <span className="small muted">Vài câu về giá, tốc độ, chất lượng in, kho ở đâu, sản phẩm thế mạnh. AI dùng phần này để gợi ý câu mở lời cho từng shop (sales tự gửi, tool không gửi).</span>
        <textarea className="textarea" style={{ minHeight: 90 }} value={p.usp} disabled={!canEdit} onChange={(e) => set({ usp: e.target.value })} placeholder="VD: in UV trên acrylic, mica; xưởng ở Texas, xử lý 1–2 ngày; giá sỉ từ 300 đơn/ngày…" aria-label="Điểm mạnh của xưởng" />
      </div>

      <div className="panel col gap8">
        <b>Khách hiện tại của xưởng</b>
        <span className="small muted">Mỗi dòng một tên shop hoặc link shop Etsy. Shop trùng sẽ ghi “Đang là khách”, không đưa vào danh sách gọi và Agent không đọc review.</span>
        <textarea className="textarea" style={{ minHeight: 110 }} value={customers} disabled={!canEdit} onChange={(e) => setCustomers(e.target.value)} placeholder={'TenShop\nhttps://www.etsy.com/shop/TenShopKhac'} aria-label="Khách hiện tại" />
      </div>
    </div>
  );
}
