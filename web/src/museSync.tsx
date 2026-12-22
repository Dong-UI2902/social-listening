import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, Copy, TriangleAlert } from 'lucide-react';
import { api, useApi } from './api';
import { useAuth } from './auth';

type Sync = { needs: Array<'skill' | 'url' | 'key'>; poll_hours: number };
type Status = { sync?: Sync; connector_base: string | null; login_needed?: Record<string, string> };

const PLAT: Record<string, string> = { facebook: 'Facebook', instagram: 'Instagram', threads: 'Threads', tiktok: 'TikTok', ad_library: 'Ad Library' };

/** Nhắc khi Agent báo trang đòi đăng nhập: tài khoản xem chưa đăng nhập hoặc phiên đã hết hạn. */
function LoginNotice({ need, onDone }: { need: Record<string, string>; onDone: () => void }) {
  const plats = Object.keys(need);
  if (!plats.length) return null;
  return (
    <div className="notice warn hint">
      <TriangleAlert size={18} style={{ flexShrink: 0, marginTop: 1 }} />
      <div className="grow col gap4">
        <b>Agent cần đăng nhập tài khoản xem: {plats.map((p) => PLAT[p] ?? p).join(', ')}</b>
        <span className="small">
          Agent gặp trang đòi đăng nhập nên chỉ đọc được một phần (hoặc không đọc được). Mở Agent, nhắn: “Mở trình duyệt, vào trang cần đăng nhập và cho mình takeover để đăng nhập lại tài khoản xem.”
          Bạn tự gõ mật khẩu và mã xác minh trong trình duyệt, không gửi qua chat. Xong bấm nút bên dưới.
        </span>
        <div className="row gap8 wrap">
          <button type="button" className="btn sm primary" onClick={async () => { await api('/muse/login-ok', { method: 'POST' }); onDone(); }}><Check size={13} />Đã đăng nhập lại</button>
          <Link className="small" to="/huong-dan#dang-nhap">Vì sao Agent cần đăng nhập?</Link>
        </div>
      </div>
    </div>
  );
}

/**
 * Nhắc khi có thứ phải cập nhật lại trong Agent: skill đổi (đổi chu kỳ ghé, quy tắc mới), địa chỉ connector đổi, hoặc đổi API key.
 * Chỉ hiện cho quản trị. `full` = hiện nút sao chép skill ngay tại chỗ (trang Agent); không thì chỉ dẫn link sang trang Agent.
 */
export function MuseSyncBanner({ full = false, onDone }: { full?: boolean; onDone?: () => void }) {
  const { isAdmin } = useAuth();
  const status = useApi<Status>(isAdmin ? '/muse/status' : null);
  const [msg, setMsg] = useState<string | null>(null);
  const needs = status.data?.sync?.needs ?? [];
  const login = status.data?.login_needed ?? {};
  if (!isAdmin) return null;
  const loginBox = <LoginNotice need={login} onDone={() => { status.reload(); onDone?.(); }} />;
  if (!needs.length) return loginBox;
  const poll = status.data?.sync?.poll_hours ?? 3;

  async function copySkill() {
    try {
      const s = await api<{ text: string }>('/muse/skill');
      await navigator.clipboard.writeText(s.text);
      setMsg('Đã sao chép skill. Dán đè vào Agent rồi bấm "Đã cập nhật trong Agent".');
    } catch {
      setMsg('Không sao chép được. Copy tay ở ô skill bên dưới (bước 4).');
    }
  }

  return (
    <>
    {loginBox}
    <div className="notice warn hint">
      <TriangleAlert size={18} style={{ flexShrink: 0, marginTop: 1 }} />
      <div className="grow col gap4">
        <b>Cần cập nhật lại trong Agent</b>
        <ul style={{ margin: 0, paddingLeft: 18 }}>
          {needs.includes('skill') && <li>Skill đã thay đổi (đổi chu kỳ ghé hoặc có quy tắc mới). Sao chép skill mới, dán đè vào Agent, và sửa lịch chạy của Agent thành <b>mỗi {poll} giờ</b>.</li>}
          {needs.includes('url') && <li>Địa chỉ connector đã đổi. Sửa URL connector Radar trong Agent thành <span className="mono">{status.data?.connector_base}</span>, rồi nhập lại API key.</li>}
          {needs.includes('key') && <li>API key đã đổi. Nhập lại key trong Secure Vault của Agent (không dán vào chat).</li>}
        </ul>
        {msg && <span className="small">{msg}</span>}
        <div className="row gap8 wrap">
          {needs.includes('skill') && (full
            ? <button type="button" className="btn sm" onClick={copySkill}><Copy size={13} />Sao chép skill</button>
            : <Link className="btn sm" to="/agent">Mở trang Agent</Link>)}
          <button type="button" className="btn sm primary" onClick={async () => { await api('/muse/synced', { method: 'POST' }); status.reload(); onDone?.(); }}><Check size={13} />Đã cập nhật trong Agent</button>
          <Link className="small" to="/huong-dan#khi-sua">Khi nào phải cập nhật Agent?</Link>
        </div>
      </div>
    </div>
    </>
  );
}
