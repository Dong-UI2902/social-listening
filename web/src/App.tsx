import type { ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AuthGate, useAuth } from './auth';
import { homePath, modulesOf, Rail } from './components';
import { FiltersProvider, MetaProvider } from './store';
import Overview from './pages/Overview';
import Explorer from './pages/Explorer';
import Competitors from './pages/Competitors';
import Chat from './pages/Chat';
import Contexts from './pages/Contexts';
import Automation from './pages/Automation';
import MusePage from './pages/Muse';
import SettingsPage from './pages/Settings';
import ReportPage from './pages/Report';
import ReportPrint from './pages/ReportPrint';
import Guide from './pages/Guide';
import MyBrand from './pages/MyBrand';
import Customers from './pages/Customers';
import ShopeePage from './pages/Shopee';
import LeadsPage from './pages/Leads';
import PainsPage from './pages/Pains';
import FfmProfilePage from './pages/FfmProfile';
import SuppliersPage from './pages/Suppliers';
import AccuracyPage from './pages/Accuracy';
import CaptureEtsyPage from './pages/CaptureEtsy';

function EditorOnly({ children }: { children: ReactNode }) {
  return useAuth().canEdit ? <>{children}</> : <Navigate to="/" replace />;
}

function AdminOnly({ children }: { children: ReactNode }) {
  return useAuth().isAdmin ? <>{children}</> : <Navigate to="/" replace />;
}

/** Trang của phân hệ khách chưa bật: chuyển về trang đầu của phân hệ họ dùng (Vận hành xem được mọi phân hệ). */
function ModuleOnly({ m, children }: { m: 'social' | 'shopee' | 'ffm'; children: ReactNode }) {
  const { workspace, isAdmin } = useAuth();
  return isAdmin || modulesOf(workspace)[m] ? <>{children}</> : <Navigate to={homePath(workspace)} replace />;
}

/** Tổng quan thuộc phân hệ Mạng xã hội; khách không dùng phân hệ này thì vào trang đầu của phân hệ họ dùng. */
function Home() {
  const { workspace } = useAuth();
  const to = homePath(workspace);
  return to === '/' ? <Overview /> : <Navigate to={to} replace />;
}

function Shell() {
  // Bản in báo cáo hiện một mình, không có thanh điều hướng.
  if (useLocation().pathname === '/bao-cao/in') return <ReportPrint />;
  return (
    <div className="shell">
      <Rail />
      <main className="content">
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/explorer/:tab?" element={<ModuleOnly m="social"><Explorer /></ModuleOnly>} />
          <Route path="/thuong-hieu" element={<ModuleOnly m="social"><MyBrand /></ModuleOnly>} />
          <Route path="/doi-thu" element={<ModuleOnly m="social"><Competitors /></ModuleOnly>} />
          <Route path="/shopee/:tab?" element={<ModuleOnly m="shopee"><ShopeePage /></ModuleOnly>} />
          <Route path="/lead" element={<ModuleOnly m="ffm"><LeadsPage /></ModuleOnly>} />
          <Route path="/khach-dang-buc" element={<ModuleOnly m="ffm"><PainsPage /></ModuleOnly>} />
          <Route path="/xuong-doi-thu" element={<ModuleOnly m="ffm"><Competitors key="ffm" ffm /></ModuleOnly>} />
          <Route path="/ho-so-xuong" element={<ModuleOnly m="ffm"><FfmProfilePage /></ModuleOnly>} />
          <Route path="/danh-ba-xuong" element={<ModuleOnly m="ffm"><SuppliersPage /></ModuleOnly>} />
          <Route path="/do-chinh-xac" element={<ModuleOnly m="ffm"><AccuracyPage /></ModuleOnly>} />
          <Route path="/gui-trang-etsy" element={<ModuleOnly m="ffm"><CaptureEtsyPage /></ModuleOnly>} />
          <Route path="/chat/:id?" element={<Chat />} />
          <Route path="/bao-cao" element={<ReportPage />} />
          <Route path="/ngu-canh" element={<EditorOnly><Contexts /></EditorOnly>} />
          <Route path="/agent" element={<EditorOnly><MusePage /></EditorOnly>} />
          <Route path="/muse" element={<Navigate to="/agent" replace />} />
          <Route path="/khach-hang/:tab?" element={<AdminOnly><Customers /></AdminOnly>} />
          <Route path="/tu-dong" element={<AdminOnly><Automation /></AdminOnly>} />
          <Route path="/cai-dat" element={<AdminOnly><SettingsPage /></AdminOnly>} />
          <Route path="/huong-dan" element={<Guide />} />
        </Routes>
      </main>
    </div>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthGate>
        <MetaProvider>
          <FiltersProvider>
            <Shell />
          </FiltersProvider>
        </MetaProvider>
      </AuthGate>
    </BrowserRouter>
  );
}
