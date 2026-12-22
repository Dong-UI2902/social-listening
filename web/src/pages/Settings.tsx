import { useEffect, useState } from 'react';
import { api, useApi } from '../api';
import { PageHead } from '../components';
import { useMeta } from '../store';
import { Members } from './Members';

const FIELDS: Array<{ group: string; note?: string; items: Array<{ key: string; label: string; hint?: string; secret?: boolean; area?: boolean }> }> = [
  {
    group: 'Nhập dữ liệu từ Agent',
    items: [{ key: 'inbox_dir', label: 'Thư mục inbox', hint: 'Thư mục Google Drive đồng bộ về máy, nơi Agent lưu file JSON. Ví dụ: G:\\My Drive\\Radar\\inbox' }],
  },
  {
    group: 'AI phân tích và chat',
    note: 'Mọi API tương thích OpenAI đều dùng được.',
    items: [
      { key: 'llm_base_url', label: 'Địa chỉ API', hint: 'Phần trước /chat/completions. Ví dụ: https://api.openai.com/v1' },
      { key: 'llm_model', label: 'Tên model' },
      { key: 'llm_api_key', label: 'API key', secret: true, hint: 'Lưu trong file data/app.db trên máy này.' },
    ],
  },
  {
    group: 'Instagram Graph API',
    note: 'Đọc bài công khai của tài khoản Instagram business/creator khác qua Business Discovery. Cần tài khoản Instagram business của bạn gắn với một Meta app.',
    items: [
      { key: 'ig_user_id', label: 'Instagram User ID của bạn' },
      { key: 'ig_access_token', label: 'Access token', secret: true },
      { key: 'graph_version', label: 'Phiên bản Graph API', hint: 'Ví dụ v21.0. Đổi khi Meta ra phiên bản mới.' },
    ],
  },
  {
    group: 'Threads API',
    items: [{ key: 'threads_access_token', label: 'Access token', secret: true }],
  },
  {
    group: 'Shopee Affiliate API',
    note: 'Nguồn chính thức, miễn phí để lấy sản phẩm bán chạy của shop đối thủ (giá, giảm giá, đã bán, đánh giá) và hàng hot theo từ khoá. Đăng ký ở affiliate.shopee.vn, được duyệt thì vào mục Open API lấy App ID và Secret. Chưa có thì Agent tự đọc sản phẩm trên trang shop.',
    items: [
      { key: 'shopee_aff_app_id', label: 'App ID' },
      { key: 'shopee_aff_secret', label: 'Secret', secret: true },
    ],
  },
  {
    group: 'Dữ liệu Etsy cho Lead (Alura API)',
    note: 'Số liệu shop Etsy (tổng đã bán, ước tính đơn tháng, ngành, sản phẩm) cho trang Lead. Lấy khoá ở platform.alura.io → Settings → API. Gói Free 100 lượt/tháng; tìm 25 shop tốn 10 lượt, tra một shop 1 lượt. Để trống thì dùng ALURA_API_KEY trong file .env. Khách không thấy tên nguồn này.',
    items: [{ key: 'alura_api_key', label: 'API key', secret: true }],
  },
  {
    group: 'Apify (dự phòng TikTok)',
    note: 'TikTok mặc định do Agent quét. Chỉ cần điền khi muốn dùng Apify thay cho Agent ở kênh nào đó (chọn cách thu thập "Apify" cho kênh TikTok). Apify tính phí theo số video lấy về.',
    items: [
      { key: 'apify_token', label: 'Apify API token', secret: true, hint: 'Lấy ở console.apify.com → Settings → API & Integrations.' },
      { key: 'apify_tiktok_per_profile', label: 'Số video mỗi kênh mỗi lần quét', hint: 'Mặc định 20. Càng nhiều càng tốn phí.' },
    ],
  },
];

export default function SettingsPage() {
  const { data, reload } = useApi<Record<string, string>>('/settings');
  const { reloadCompetitors, reloadAlerts } = useMeta();
  const [form, setForm] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<{ tone: string; text: string } | null>(null);
  const [aiTest, setAiTest] = useState<{ tone: string; text: string } | null>(null);
  useEffect(() => { if (data) setForm(data); }, [data]);

  const flash = (tone: string, text: string) => { setMsg({ tone, text }); setTimeout(() => setMsg(null), 5000); };

  async function save() {
    await api('/settings', { method: 'PUT', body: form });
    reload();
    flash('', 'Đã lưu cài đặt.');
  }

  return (
    <div className="page" style={{ maxWidth: 880 }}>
      <PageHead title="Cài đặt" right={<button type="button" className="btn primary" onClick={save}>Lưu cài đặt</button>} />
      {msg && <div className={`notice ${msg.tone}`}>{msg.text}</div>}
      <Members />
      {FIELDS.map((g) => (
        <section className="panel col gap12" key={g.group}>
          <div><h3 style={{ fontSize: 15 }}>{g.group}</h3>{g.note && <p className="small muted" style={{ margin: '2px 0 0' }}>{g.note}</p>}</div>
          {g.items.map((f) => (
            <label className="field" key={f.key}>
              <span>{f.label}</span>
              {f.area ? (
                <textarea id={`s-${f.key}`} className="textarea" style={{ minHeight: 80 }} value={form[f.key] ?? ''} onChange={(e) => setForm({ ...form, [f.key]: e.target.value })} />
              ) : (
                <input id={`s-${f.key}`} className="input" type={f.secret ? 'password' : 'text'} autoComplete="off" value={form[f.key] ?? ''} onChange={(e) => setForm({ ...form, [f.key]: e.target.value })} />
              )}
              {f.hint && <small>{f.hint}</small>}
            </label>
          ))}
          {g.group.startsWith('AI') && (
            <>
              <button type="button" className="btn" style={{ alignSelf: 'flex-start' }} disabled={aiTest?.tone === 'busy'} onClick={async () => {
                setAiTest({ tone: 'busy', text: 'Đang lưu và thử kết nối… (nếu AI quá tải, tool tự thử lại, có thể mất tới 15 giây)' });
                try {
                  await api('/settings', { method: 'PUT', body: form });
                  reload();
                  const r = await api<{ reply: string; ms: number }>('/settings/test-llm', { method: 'POST' });
                  setAiTest({ tone: '', text: `Kết nối được (${(r.ms / 1000).toFixed(1)} giây). AI trả lời: ${r.reply}` });
                } catch (e) {
                  setAiTest({ tone: 'bad', text: (e as Error).message });
                }
              }}>{aiTest?.tone === 'busy' ? 'Đang thử…' : 'Lưu và thử kết nối'}</button>
              {aiTest && <div className={`notice small ${aiTest.tone === 'busy' ? '' : aiTest.tone}`}>{aiTest.text}</div>}
            </>
          )}
        </section>
      ))}
      <section className="panel col gap12">
        <div><h3 style={{ fontSize: 15 }}>Dữ liệu mẫu</h3><p className="small muted" style={{ margin: '2px 0 0' }}>4 đối thủ giả định để xem giao diện. Xoá đi không ảnh hưởng dữ liệu thật.</p></div>
        <div className="row gap8">
          <button type="button" className="btn" onClick={async () => { const r = await api<{ message: string }>('/demo', { method: 'POST' }); flash('', r.message); reloadCompetitors(); reloadAlerts(); }}>Tạo dữ liệu mẫu</button>
          <button type="button" className="btn danger" onClick={async () => { const r = await api<{ message: string }>('/demo', { method: 'DELETE' }); flash('', r.message); reloadCompetitors(); reloadAlerts(); }}>Xoá dữ liệu mẫu</button>
        </div>
      </section>
    </div>
  );
}
