import { useEffect, useRef, useState, type ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import {
  BookOpen, Bookmark, Bot, Building2, Calendar, ClipboardList, Check, ChevronDown, Clock, Flame, Globe, Heart, Home, LayoutGrid, MessageCircle, MoreHorizontal, Play, Radar,
  Settings, Share2, ShoppingBag, Sparkles, Store, Target, Users, Workflow, X, Bell, FileText,
} from 'lucide-react';
import { useFilters, useMeta } from './store';
import { LoginForm, useAuth, type WorkspaceRef } from './auth';
import { api } from './api';
import { FORMAT_LABEL, embedFor, imgSrc, fmtNum, fmtShortDate, initials, parseDb, placeholderBg } from './lib';

// ---------- khung ----------
type NavItem = { to: string; icon: typeof Home; label: string; end?: boolean; edit?: boolean; admin?: boolean };
type Module = 'social' | 'shopee' | 'ffm';
/** Menu chia theo phân hệ. Mỗi khách chỉ thấy phân hệ đã bật ở trang Khách hàng; nhóm "Chung" và "Vận hành" luôn có. */
const NAV_GROUPS: Array<{ title: string; module?: Module; items: NavItem[] }> = [
  { title: 'Mạng XH', module: 'social', items: [
    { to: '/', icon: Home, label: 'Tổng quan', end: true },
    { to: '/explorer', icon: LayoutGrid, label: 'Explorer' },
    { to: '/thuong-hieu', icon: Store, label: 'Thương hiệu' },
    { to: '/doi-thu', icon: Users, label: 'Đối thủ' },
  ] },
  { title: 'Shopee', module: 'shopee', items: [{ to: '/shopee', icon: ShoppingBag, label: 'Shopee' }] },
  { title: 'Tìm khách', module: 'ffm', items: [
    { to: '/khach-dang-buc', icon: Flame, label: 'Khách đang bực' },
    { to: '/lead', icon: Target, label: 'Lead' },
    { to: '/xuong-doi-thu', icon: Users, label: 'Xưởng đối thủ' },
    { to: '/danh-ba-xuong', icon: Building2, label: 'Danh bạ xưởng' },
    { to: '/ho-so-xuong', icon: ClipboardList, label: 'Hồ sơ xưởng' },
    { to: '/do-chinh-xac', icon: Check, label: 'Độ chính xác' },
  ] },
  { title: 'Chung', items: [
    { to: '/chat', icon: Sparkles, label: 'Chat AI' },
    { to: '/bao-cao', icon: ClipboardList, label: 'Báo cáo' },
  ] },
  { title: 'Vận hành', items: [
    { to: '/agent', icon: Bot, label: 'Agent', edit: true },
    { to: '/ngu-canh', icon: FileText, label: 'Ngữ cảnh', edit: true },
    { to: '/khach-hang', icon: Building2, label: 'Khách hàng', admin: true },
    { to: '/tu-dong', icon: Workflow, label: 'Tự động', admin: true },
    { to: '/cai-dat', icon: Settings, label: 'Cài đặt', admin: true },
    { to: '/huong-dan', icon: BookOpen, label: 'Hướng dẫn' },
  ] },
];

/** Phân hệ đang bật của khách. Mạng xã hội và Shopee mặc định bật (dữ liệu cũ chưa có cờ). */
export function modulesOf(w: WorkspaceRef | null | undefined): Record<Module, boolean> {
  return { social: w?.social_enabled !== 0, shopee: w?.shopee_enabled !== 0, ffm: !!w?.leads_enabled };
}

/** Trang mở đầu theo phân hệ đang bật (Tổng quan thuộc Mạng xã hội). */
export function homePath(w: WorkspaceRef | null | undefined): string {
  const m = modulesOf(w);
  return m.social ? '/' : m.ffm ? '/khach-dang-buc' : m.shopee ? '/shopee' : '/chat';
}

export function Rail() {
  const { unread } = useMeta();
  const { user, isAdmin, canEdit, logout, workspace } = useAuth();
  const [menu, setMenu] = useState(false);
  const [wsOpen, setWsOpen] = useState(false);
  const mods = modulesOf(workspace);
  return (
    <nav className="rail" aria-label="Điều hướng chính">
      <div className="rail-logo" title="Social Listening"><Radar size={20} /></div>
      {workspace && (isAdmin ? (
        <button type="button" className="rail-ws" title={`Đang xem: ${workspace.name}. Bấm để chuyển khách`} onClick={() => setWsOpen(true)}>
          <span className="rail-ws-name">{workspace.name}</span><ChevronDown size={11} />
        </button>
      ) : (
        <div className="rail-ws static" title={workspace.name}><span className="rail-ws-name">{workspace.name}</span></div>
      ))}
      {/* Menu cuộn được khi màn hình thấp; nút tài khoản luôn ở đáy. */}
      <div className="rail-nav">
        {NAV_GROUPS.filter((g) => !g.module || mods[g.module]).map((g) => {
          const items = g.items.filter((n) => isAdmin || (!n.admin && (canEdit || !n.edit)));
          if (!items.length) return null;
          return (
            <div key={g.title} className="rail-group">
              <div className="rail-group-title">{g.title}</div>
              {items.map(({ to, icon: Icon, label, end }) => (
                <NavLink key={to} to={to} end={end} className={({ isActive }) => 'rail-item' + (isActive ? ' on' : '')}>
                  <span className="rail-ico"><Icon size={18} />{to === '/' && unread > 0 && <i className="rail-dot" />}</span>
                  <span>{label}</span>
                </NavLink>
              ))}
            </div>
          );
        })}
      </div>
      {user && (
        <button type="button" className="rail-user" title={user.local ? 'Đang dùng trực tiếp trên máy chủ' : user.email} onClick={() => setMenu(true)}>
          <Avatar name={user.local ? 'Máy chủ' : user.name} color={user.local ? '#3a3b37' : '#ff5a1f'} size={30} />
          <span className="truncate" style={{ maxWidth: 62 }}>{user.local ? 'Máy chủ' : user.name}</span>
        </button>
      )}
      <AccountDrawer open={menu} onClose={() => setMenu(false)} onLogout={logout} />
      {isAdmin && <WorkspaceDrawer open={wsOpen} onClose={() => setWsOpen(false)} />}
    </nav>
  );
}

/** Vận hành chọn khách đang xem. Mọi trang (đối thủ, bài, báo cáo, Agent...) đổi theo khách được chọn. */
function WorkspaceDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { workspace, switchWorkspace } = useAuth();
  const [list, setList] = useState<Array<{ id: number; name: string; archived: number; account_name: string | null; competitors: number }> | null>(null);
  useEffect(() => {
    if (open) api<typeof list>('/workspaces').then(setList).catch(() => setList([]));
  }, [open]);
  return (
    <Drawer open={open} onClose={onClose} title={<b>Chuyển khách hàng</b>}>
      <div className="col gap8">
        {list?.filter((w) => !w.archived).map((w) => (
          <button key={w.id} type="button" className={'btn' + (w.id === workspace?.id ? ' primary' : '')} style={{ justifyContent: 'space-between' }} onClick={() => switchWorkspace(w.id)}>
            <span className="truncate">{w.name}</span>
            <span className="small" style={{ opacity: 0.7 }}>{w.competitors} đối thủ{w.account_name ? ` · ${w.account_name}` : ' · chưa gán Agent'}</span>
          </button>
        ))}
        {list && !list.length && <p className="small muted">Chưa có khách hàng.</p>}
        <NavLink to="/khach-hang" className="small" onClick={onClose}>Quản lý khách hàng và tài khoản Agent →</NavLink>
      </div>
    </Drawer>
  );
}

function AccountDrawer({ open, onClose, onLogout }: { open: boolean; onClose: () => void; onLogout: () => Promise<void> }) {
  const { user } = useAuth();
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [msg, setMsg] = useState<{ tone: string; text: string } | null>(null);
  if (!user) return null;
  return (
    <Drawer open={open} onClose={onClose} title={<b>Tài khoản</b>}>
      {user.local ? (
        <div className="col gap12">
          <div className="notice small">Bạn đang mở Social Listening trực tiếp trên máy chủ nên không cần đăng nhập và có quyền Vận hành, vì vậy không có nút đăng xuất. Người khác truy cập qua địa chỉ công khai phải đăng nhập: người nội bộ tạo ở Cài đặt → Thành viên, khách tạo ở Khách hàng → cột Thành viên.</div>
          <b>Đăng nhập bằng tài khoản khác</b>
          <p className="small muted" style={{ margin: 0 }}>Để xem Social Listening đúng như một khách hoặc thành viên thấy. Đăng xuất là quay về quyền Vận hành trên máy chủ.</p>
          <LoginForm onDone={() => window.location.assign('/')} />
        </div>
      ) : (
        <>
          <dl className="kv">
            <dt>Tên</dt><dd>{user.name}</dd>
            <dt>Email</dt><dd>{user.email}</dd>
            <dt>Quyền</dt><dd>{user.role === 'admin' ? <Pill tone="brand">Vận hành</Pill> : user.role === 'editor' ? <Pill tone="info">Biên tập</Pill> : <Pill>Xem</Pill>}</dd>
          </dl>
          <form className="col gap12" onSubmit={async (e) => {
            e.preventDefault();
            try {
              await api('/auth/password', { body: { current: cur, next } });
              setCur(''); setNext('');
              setMsg({ tone: '', text: 'Đã đổi mật khẩu. Các thiết bị khác đã bị đăng xuất.' });
            } catch (ex) {
              setMsg({ tone: 'bad', text: (ex as Error).message });
            }
          }}>
            <b>Đổi mật khẩu</b>
            <label className="field"><span>Mật khẩu hiện tại</span><input id="pw-cur" className="input" type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} required /></label>
            <label className="field"><span>Mật khẩu mới</span><input id="pw-next" className="input" type="password" autoComplete="new-password" minLength={8} value={next} onChange={(e) => setNext(e.target.value)} required /><small>Ít nhất 8 ký tự.</small></label>
            {msg && <div className={`notice small ${msg.tone}`}>{msg.text}</div>}
            <button type="submit" className="btn" style={{ alignSelf: 'flex-start' }}>Đổi mật khẩu</button>
          </form>
          <button type="button" className="btn danger" style={{ alignSelf: 'flex-start' }} onClick={async () => { await onLogout(); }}>Đăng xuất</button>
        </>
      )}
    </Drawer>
  );
}

export function PageHead({ title, sub, right }: { title: string; sub?: ReactNode; right?: ReactNode }) {
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {sub && <p className="muted">{sub}</p>}
      </div>
      {right && <div className="row gap8 wrap">{right}</div>}
    </div>
  );
}

// ---------- bộ lọc ----------
export function useClickOutside(onOut: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const fn = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && onOut();
    document.addEventListener('mousedown', fn);
    return () => document.removeEventListener('mousedown', fn);
  }, [onOut]);
  return ref;
}

type Opt = { value: string; label: string; color?: string; disabled?: boolean; hint?: string };

export function MultiSelect({ icon, label, options, value, onChange, single }: { icon?: ReactNode; label: string; options: Opt[]; value: string[]; onChange: (v: string[]) => void; single?: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useClickOutside(() => setOpen(false));
  const active = value.length > 0;
  const shown = active ? (value.length === 1 ? options.find((o) => o.value === value[0])?.label ?? label : `${label} · ${value.length}`) : label;
  return (
    <div className="dd" ref={ref}>
      <button type="button" className={'fchip' + (active ? ' on' : '')} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        {icon}
        <span>{shown}</span>
        <ChevronDown size={14} />
      </button>
      {open && (
        <div className="dd-menu" role="listbox">
          {options.map((o) => {
            const on = value.includes(o.value);
            return (
              <button
                type="button" key={o.value} disabled={o.disabled} className={'dd-item' + (on ? ' on' : '')}
                onClick={() => {
                  if (single) {
                    onChange(on ? [] : [o.value]);
                    setOpen(false);
                  } else onChange(on ? value.filter((v) => v !== o.value) : [...value, o.value]);
                }}
              >
                <span className="dd-check">{on && <Check size={13} />}</span>
                {o.color && <i className="dot" style={{ background: o.color }} />}
                <span className="grow">{o.label}</span>
                {o.hint && <small className="muted">{o.hint}</small>}
              </button>
            );
          })}
          {!single && value.length > 0 && (
            <button type="button" className="dd-clear" onClick={() => onChange([])}>Bỏ chọn</button>
          )}
        </div>
      )}
    </div>
  );
}

/** Nhắc khai báo thương hiệu của mình khi chưa có (Tổng quan, Chat AI). */
export function BrandNudge({ compact = false }: { compact?: boolean }) {
  const { competitors } = useMeta();
  if (!competitors.length || competitors.some((c) => c.is_self)) return null;
  return (
    <div className="notice small row gap8" style={{ alignItems: 'center' }}>
      <Store size={14} />
      <span className="grow">{compact ? 'Chưa khai báo thương hiệu của bạn: AI chỉ phân tích đối thủ, không so sánh với bạn.' : 'Chưa khai báo thương hiệu của bạn: AI đang chỉ phân tích đối thủ, chưa so sánh được với sản phẩm và mục tiêu của bạn.'}</span>
      <NavLink className="btn sm" to="/thuong-hieu">Khai báo ngay</NavLink>
    </div>
  );
}

/** Nhãn "Của tôi" cho bài / quảng cáo của thương hiệu mình. */
export function MineTag({ competitorId }: { competitorId: number }) {
  const { compById } = useMeta();
  return compById(competitorId)?.is_self ? <Pill tone="brand">Của tôi</Pill> : null;
}

/** Ngày hôm nay theo giờ Việt Nam, dạng YYYY-MM-DD. */
const vnToday = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
const shortDay = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}${d.slice(0, 4) !== vnToday().slice(0, 4) ? `/${d.slice(2, 4)}` : ''}`;

/** Nút "Tuỳ chỉnh" trong thanh chọn thời gian: chọn từ ngày – đến ngày. */
function DateRangeButton() {
  const f = useFilters();
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState(f.from ?? '');
  const [to, setTo] = useState(f.to ?? '');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    setFrom(f.from ?? new Date(Date.now() + 7 * 3600_000 - (f.days - 1) * 86_400_000).toISOString().slice(0, 10));
    setTo(f.to ?? vnToday());
    const close = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const valid = !!from && !!to && from <= to;
  const active = !!(f.from && f.to);
  return (
    <div ref={box} style={{ position: 'relative', display: 'inline-flex' }}>
      <button type="button" className={active ? 'on' : ''} onClick={() => setOpen(!open)} aria-expanded={open}>
        <Calendar size={13} style={{ marginRight: 4, verticalAlign: '-2px' }} />
        {active ? `${shortDay(f.from!)} – ${shortDay(f.to!)}` : 'Tuỳ chỉnh'}
      </button>
      {open && (
        <div className="panel col gap8" style={{ position: 'absolute', top: 'calc(100% + 6px)', right: 0, zIndex: 30, width: 260, padding: 12, boxShadow: '0 8px 24px rgba(0,0,0,.12)' }}>
          <label className="field"><span>Từ ngày</span><input className="input" type="date" value={from} max={to || vnToday()} onChange={(e) => setFrom(e.target.value)} aria-label="Từ ngày" /></label>
          <label className="field"><span>Đến ngày</span><input className="input" type="date" value={to} min={from || undefined} max={vnToday()} onChange={(e) => setTo(e.target.value)} aria-label="Đến ngày" /></label>
          {!valid && from && to && <small style={{ color: 'var(--bad)' }}>“Từ ngày” phải trước “Đến ngày”.</small>}
          <div className="row gap8">
            <button type="button" className="btn primary sm" disabled={!valid} onClick={() => { f.set({ from, to }); setOpen(false); }}>Áp dụng</button>
            {active && <button type="button" className="btn sm" onClick={() => { f.set({ from: null, to: null }); setOpen(false); }}>Bỏ chọn</button>}
          </div>
          <small className="muted">So sánh “kỳ trước” dùng khoảng cùng độ dài ngay trước đó.</small>
        </div>
      )}
    </div>
  );
}

export function GlobalFilters({ children }: { children?: ReactNode }) {
  const f = useFilters();
  const { competitors, platforms } = useMeta();
  const compOpts = competitors.filter((c) => !c.archived).map((c) => ({ value: String(c.id), label: c.name, color: c.color }));
  const platOpts = Object.entries(platforms)
    .filter(([k]) => k !== 'ad_library' && k !== 'website' && k !== 'other')
    .map(([k, p]) => ({ value: k, label: p.label, color: p.color, disabled: !p.ready, hint: p.ready ? undefined : 'sắp có' }));
  return (
    <div className="filter-bar">
      <MultiSelect icon={<Users size={14} />} label="Tất cả đối thủ" options={compOpts} value={f.comps.map(String)} onChange={(v) => f.set({ comps: v.map(Number) })} />
      <MultiSelect icon={<Globe size={14} />} label="Mọi kênh" options={platOpts} value={f.plats} onChange={(v) => f.set({ plats: v })} />
      <div className="seg" role="group" aria-label="Khoảng thời gian">
        {[7, 30, 90, 365].map((d) => (
          <button type="button" key={d} className={!f.from && f.days === d ? 'on' : ''} onClick={() => f.set({ days: d, from: null, to: null })}>
            {d === 365 ? '1 năm' : `${d} ngày`}
          </button>
        ))}
        <DateRangeButton />
      </div>
      {children}
    </div>
  );
}

// ---------- hiển thị ----------
export function PlatformBadge({ platform }: { platform: string }) {
  const { platforms } = useMeta();
  const p = platforms[platform];
  return (
    <span className="pbadge" style={{ ['--pc' as string]: p?.color ?? '#888' }}>
      <i />
      {p?.label ?? platform}
    </span>
  );
}

export function Avatar({ name, color, size = 28 }: { name: string; color: string; size?: number }) {
  return (
    <span className="avatar" style={{ width: size, height: size, background: color, fontSize: size * 0.38 }}>
      {initials(name)}
    </span>
  );
}

export function Pill({ tone = 'muted', children }: { tone?: string; children: ReactNode }) {
  return <span className={`pill t-${tone}`}>{children}</span>;
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <Radar size={28} />
      <b>{title}</b>
      {children && <div className="muted">{children}</div>}
    </div>
  );
}

export function Drawer({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title?: ReactNode; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    if (!open) return;
    const fn = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', fn);
    return () => document.removeEventListener('keydown', fn);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <>
      <div className="scrim" onClick={onClose} />
      <aside className={'drawer' + (wide ? ' wide' : '')} role="dialog" aria-modal="true">
        <div className="drawer-head">
          <div className="grow">{title}</div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Đóng"><X size={18} /></button>
        </div>
        <div className="drawer-body">{children}</div>
      </aside>
    </>
  );
}

// ---------- thẻ quảng cáo (bố cục giống thư viện quảng cáo) ----------
export type Ad = {
  id: number; competitor_id: number; competitor_name: string; competitor_color: string; library_id: string; started_at: string | null; last_seen_at: string | null;
  active: number; days_running: number | null; platforms: string[]; format: string | null; body: string | null; headline: string | null;
  cta: string | null; landing_url: string | null; versions: number | null; screenshot: string | null; media_url: string | null;
  countries: string[]; angle: string | null; product: string | null; offer: string | null;
};

export function AdCard({ ad, onOpen }: { ad: Ad; onOpen: () => void }) {
  const domain = ad.landing_url ? ad.landing_url.replace(/^https?:\/\//, '').split('/')[0] : '';
  const img = ad.screenshot || ad.media_url;
  return (
    <article className="card">
      <div className="card-top">
        <span className="run-pill">
          <i className={ad.active ? 'live' : ''} />
          {ad.days_running ?? 0}d · {fmtShortDate(ad.started_at)} → {ad.active ? 'nay' : fmtShortDate(ad.last_seen_at)}
        </span>
        <div className="strip">
          {ad.angle ? <span className="truncate">◎ {ad.angle}</span> : <span className="muted">Chưa phân tích angle</span>}
          <span className="row gap4">{ad.platforms.map((p) => <PlatformDot key={p} p={p} />)}</span>
        </div>
      </div>
      <button type="button" className="preview" onClick={onOpen}>
        <div className="pv-head">
          <Avatar name={ad.competitor_name} color={ad.competitor_color} size={30} />
          <div>
            <b>{ad.competitor_name}</b>
            <small className="muted">Được tài trợ · {ad.format ?? 'quảng cáo'}{ad.versions && ad.versions > 1 ? ` · ${ad.versions} phiên bản` : ''}</small>
          </div>
        </div>
        <p className="pv-text clamp3">{ad.body}</p>
        <div className="pv-media" style={img ? { backgroundImage: `url(${img})` } : { background: placeholderBg(ad.competitor_color, ad.id) }}>
          {!img && <span className="pv-media-text">{ad.offer ?? ad.headline}</span>}
          {ad.format === 'video' && <span className="pv-play"><Play size={16} fill="currentColor" /></span>}
        </div>
        <div className="pv-foot">
          <div className="grow minw0">
            <small className="muted truncate upper">{domain}</small>
            <b className="truncate">{ad.headline}</b>
          </div>
          {ad.cta && <span className="cta">{ad.cta}</span>}
        </div>
      </button>
      <div className="card-bottom">
        <Avatar name={ad.competitor_name} color={ad.competitor_color} size={22} />
        <span className="grow truncate">{ad.product ?? ad.competitor_name}</span>
        <MineTag competitorId={ad.competitor_id} />
        <button type="button" className="icon-btn sm" aria-label="Lưu"><Bookmark size={15} /></button>
        <button type="button" className="icon-btn sm" aria-label="Thêm" onClick={onOpen}><MoreHorizontal size={15} /></button>
      </div>
    </article>
  );
}

function PlatformDot({ p }: { p: string }) {
  const { platforms } = useMeta();
  return <i className="pdot" title={platforms[p]?.label ?? p} style={{ background: platforms[p]?.color ?? '#999' }} />;
}

// ---------- thẻ bài đăng ----------
export type Post = {
  id: number; competitor_id: number; competitor_name: string; competitor_color: string; platform: string; url: string; posted_at: string | null;
  type: string | null; caption: string | null; hashtags: string[]; mentions: string[]; paid_partnership: number; media_url: string | null;
  screenshot: string | null; source: string | null; likes: number | null; comments_count: number | null; shares: number | null; views: number | null;
  engagement: number; topic: string | null; format: string | null; hook: string | null; products: string[];
  promo: { has?: boolean; type?: string; discount?: string; code?: string; campaign?: string } | null;
};

/**
 * Thumbnail bằng bản nhúng chính thức, thu nhỏ vừa khung thẻ. Dùng cho bài video không lấy được ảnh bìa
 * (trang Social Listening không đọc được ảnh bên trong iframe của Facebook để lưu thành ảnh).
 * Chỉ tải khi thẻ cuộn tới (loading="lazy"); không nhận chuột để bấm vào vẫn mở khung chi tiết.
 */
const THUMB_W = 300;
const THUMB_H = 533;
function EmbedThumb({ src }: { src: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = () => setScale(Math.max(el.clientWidth / THUMB_W, el.clientHeight / THUMB_H));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div ref={box} style={{ position: 'absolute', inset: 0, background: '#111', overflow: 'hidden', pointerEvents: 'none' }} aria-hidden>
      {scale > 0 && (
        <iframe
          src={src}
          title="Ảnh xem trước"
          width={THUMB_W}
          height={THUMB_H}
          loading="lazy"
          tabIndex={-1}
          scrolling="no"
          style={{ border: 'none', position: 'absolute', left: '50%', top: '50%', transform: `translate(-50%, -50%) scale(${scale})` }}
        />
      )}
    </div>
  );
}

export function PostCard({ post, onOpen }: { post: Post; onOpen: () => void }) {
  const img = imgSrc(post.screenshot, post.media_url);
  const isVideo = post.type === 'reel' || post.type === 'video';
  // Video không có ảnh bìa, hoặc bài cũ đã bỏ ảnh để nhẹ máy: dùng bản nhúng thu nhỏ làm thumbnail.
  const embed = !img && (isVideo || post.media_url === 'embed') ? embedFor(post) : null;
  const thumbSrc = embed && post.platform === 'facebook'
    ? embed.src.replace(/width=\d+/, `width=${THUMB_W}&height=${THUMB_H}`).replace('show_text=true', 'show_text=false')
    : embed?.src;
  const d = parseDb(post.posted_at);
  return (
    <article className="card">
      <div className="card-top">
        <span className="run-pill">
          <Calendar size={12} />
          {d ? d.toLocaleString('vi-VN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—'}
        </span>
        <div className="strip">
          <PlatformBadge platform={post.platform} />
          {post.format && <span className="fmt">{FORMAT_LABEL[post.format] ?? post.format}</span>}
        </div>
      </div>
      <button type="button" className="preview" onClick={onOpen}>
        <div className="pv-media tall" style={img ? { backgroundImage: `url(${img})` } : { background: placeholderBg(post.competitor_color, post.id) }}>
          {thumbSrc && <EmbedThumb src={thumbSrc} />}
          {!img && !thumbSrc && <span className="pv-media-text">{post.hook ?? post.caption?.slice(0, 80)}</span>}
          {isVideo && !thumbSrc && <span className="pv-play"><Play size={16} fill="currentColor" /></span>}
          {post.promo?.has && <span className="pv-tag">Khuyến mãi</span>}
        </div>
        <p className="pv-text clamp2">{post.caption}</p>
        <div className="stats">
          <span title="View"><Play size={13} />{fmtNum(post.views)}</span>
          <span title="Like"><Heart size={13} />{fmtNum(post.likes)}</span>
          <span title="Comment"><MessageCircle size={13} />{fmtNum(post.comments_count)}</span>
          <span title="Share"><Share2 size={13} />{fmtNum(post.shares)}</span>
        </div>
      </button>
      <div className="card-bottom">
        <Avatar name={post.competitor_name} color={post.competitor_color} size={22} />
        <span className="grow truncate">{post.competitor_name}</span>
        <MineTag competitorId={post.competitor_id} />
        {post.source === 'muse' && <span title="Số liệu do Agent đọc, nên kiểm lại" className="src-tag">Agent</span>}
        <button type="button" className="icon-btn sm" aria-label="Lưu"><Bookmark size={15} /></button>
      </div>
    </article>
  );
}

// ---------- biểu đồ ----------
/** Đường cong mềm qua các điểm. `floor` chặn điểm điều khiển không vượt đáy (giá trị 0), để đường không võng xuống dưới 0. */
function smooth(P: Array<[number, number]>, floor?: number): string {
  if (!P.length) return '';
  const cap = (y: number) => (floor == null ? y : Math.min(y, floor));
  let d = `M${P[0][0]},${P[0][1]}`;
  for (let i = 0; i < P.length - 1; i++) {
    const p0 = P[i - 1] ?? P[i], p1 = P[i], p2 = P[i + 1], p3 = P[i + 2] ?? p2;
    d += ` C${p1[0] + (p2[0] - p0[0]) / 6},${cap(p1[1] + (p2[1] - p0[1]) / 6)} ${p2[0] - (p3[0] - p1[0]) / 6},${cap(p2[1] - (p3[1] - p1[1]) / 6)} ${p2[0]},${p2[1]}`;
  }
  return d;
}

export function TrendChart({ dates, series }: { dates: string[]; series: Array<{ name: string; color: string; values: number[] }> }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 760, H = 250, L = 44, R = 12, T = 12, B = 26;
  const n = dates.length;
  const max = Math.max(1, ...series.flatMap((s) => s.values)) * 1.12;
  const X = (i: number) => L + (n <= 1 ? 0 : (i / (n - 1)) * (W - L - R));
  const Y = (v: number) => T + (1 - v / max) * (H - T - B);
  const step = Math.max(1, Math.ceil(n / 7));
  if (!n) return <Empty title="Chưa có dữ liệu trong khoảng này" />;
  return (
    <div className="chart-wrap">
      <svg
        viewBox={`0 0 ${W} ${H}`} className="chart" preserveAspectRatio="none" role="img" aria-label="Tương tác theo ngày"
        onMouseMove={(e) => {
          const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
          const x = ((e.clientX - r.left) / r.width) * W;
          setHover(Math.max(0, Math.min(n - 1, Math.round(((x - L) / (W - L - R)) * (n - 1)))));
        }}
        onMouseLeave={() => setHover(null)}
      >
        {[0, 1, 2, 3, 4].map((j) => {
          const v = (max * j) / 4;
          return (
            <g key={j}>
              <line x1={L} x2={W - R} y1={Y(v)} y2={Y(v)} className="grid-l" />
              <text x={L - 8} y={Y(v) + 3} textAnchor="end">{fmtNum(v)}</text>
            </g>
          );
        })}
        {dates.map((d, i) => (i % step === 0 || i === n - 1 ? <text key={d} x={X(i)} y={H - 6} textAnchor="middle">{d.slice(8, 10)}/{d.slice(5, 7)}</text> : null))}
        {series.map((s, k) => {
          const P = s.values.map((v, i) => [X(i), Y(v)] as [number, number]);
          return (
            <g key={s.name}>
              <defs>
                <linearGradient id={`g${k}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" stopColor={s.color} stopOpacity=".22" />
                  <stop offset="1" stopColor={s.color} stopOpacity="0" />
                </linearGradient>
              </defs>
              <path d={`${smooth(P, H - B)} L${X(n - 1)},${H - B} L${L},${H - B} Z`} fill={`url(#g${k})`} />
              <path d={smooth(P, H - B)} fill="none" stroke={s.color} strokeWidth="2.2" vectorEffect="non-scaling-stroke" />
            </g>
          );
        })}
        {hover != null && <line x1={X(hover)} x2={X(hover)} y1={T} y2={H - B} className="hover-l" />}
      </svg>
      {hover != null && (
        <div className="tip" style={{ left: `min(calc(${(X(hover) / W) * 100}% + 12px), calc(100% - 190px))` }}>
          <b>{dates[hover].split('-').reverse().join('/')}</b>
          {series.map((s) => (
            <div key={s.name}><span><i style={{ background: s.color }} />{s.name}</span><b>{fmtNum(s.values[hover])}</b></div>
          ))}
        </div>
      )}
      <div className="legend">{series.map((s) => <span key={s.name}><i style={{ background: s.color }} />{s.name}</span>)}</div>
    </div>
  );
}

export function Spark({ values, color }: { values: number[]; color: string }) {
  if (values.length < 2) return <div className="spark" />;
  const max = Math.max(1, ...values);
  const P = values.map((v, i) => [(i / (values.length - 1)) * 100, 30 - (v / max) * 26] as [number, number]);
  const id = `sp${color.replace(/[^a-z0-9]/gi, '')}${values.length}`;
  return (
    <svg className="spark" viewBox="0 0 100 32" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor={color} stopOpacity=".25" /><stop offset="1" stopColor={color} stopOpacity="0" /></linearGradient>
      </defs>
      <path d={`${smooth(P, 30)} L100,32 L0,32 Z`} fill={`url(#${id})`} />
      <path d={smooth(P, 30)} fill="none" stroke={color} strokeWidth="1.8" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export const Icons = { Bell, Clock, Heart, MessageCircle, Play, Share2 };
