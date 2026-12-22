import { useEffect, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { modulesOf, PageHead, Pill } from '../components';
import { useAuth } from '../auth';

/**
 * Hướng dẫn theo quyền: Vận hành thấy cả phần máy chủ, Agent, kết nối; Biên tập thấy cách thêm đối thủ, ngữ cảnh,
 * lịch quét; Xem chỉ thấy cách đọc dữ liệu, chat và báo cáo.
 */
type Role = 'admin' | 'editor' | 'viewer';
const ALL: Role[] = ['admin', 'editor', 'viewer'];
const EDIT: Role[] = ['admin', 'editor'];
const OPS: Role[] = ['admin'];

const SECTIONS: Array<{ id: string; title: string; roles: Role[]; ffm?: boolean }> = [
  { id: 'tong-quan', title: 'Social Listening chạy thế nào', roles: ALL },
  { id: 'bat-may', title: 'Sau khi bật máy', roles: OPS },
  { id: 'hang-ngay', title: 'Hằng ngày', roles: ALL },
  { id: 'thuong-hieu', title: 'Thương hiệu của tôi', roles: ALL },
  { id: 'them-doi-thu', title: 'Thêm đối thủ mới', roles: EDIT },
  { id: 'trang-thai', title: 'Trạng thái quét', roles: ALL },
  { id: 'phan-tich', title: 'Phân tích nội dung', roles: ALL },
  { id: 'hoi-dap', title: 'Chat AI', roles: ALL },
  { id: 'anh-video', title: 'Ảnh, video, quảng cáo', roles: ALL },
  { id: 'bao-cao', title: 'Báo cáo', roles: ALL },
  { id: 'tim-khach', title: 'Tìm khách FFM', roles: ALL, ffm: true },
  { id: 'lich-quet', title: 'Lịch quét', roles: EDIT },
  { id: 'khi-sua', title: 'Khi sửa: có phải cập nhật Agent?', roles: OPS },
  { id: 'dang-nhap', title: 'Tài khoản xem của Agent', roles: OPS },
  { id: 'giam-tai', title: 'Giảm tải và bị chặn', roles: OPS },
  { id: 'team', title: 'Khách hàng và quyền', roles: OPS },
  { id: 'quyen', title: 'Quyền của bạn', roles: ['editor', 'viewer'] },
  { id: 'su-co', title: 'Xử lý sự cố', roles: ALL },
];

function Sec({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="panel">
      <h2>{title}</h2>
      {children}
    </section>
  );
}

function Flow({ steps }: { steps: string[] }) {
  return (
    <div className="guide-flow">
      {steps.map((s, i) => (
        <span key={s} className="row gap8">
          <span className="step">{s}</span>
          {i < steps.length - 1 && <ArrowRight size={14} className="arrow" />}
        </span>
      ))}
    </div>
  );
}

export default function Guide() {
  const { hash } = useLocation();
  const { user, workspace } = useAuth();
  const role: Role = user?.role === 'admin' ? 'admin' : user?.role === 'editor' ? 'editor' : 'viewer';
  const ops = role === 'admin';
  const edit = role !== 'viewer';
  const ffmOn = modulesOf(workspace).ffm || role === 'admin';
  const visible = (s: (typeof SECTIONS)[number]) => s.roles.includes(role) && (!s.ffm || ffmOn);
  const show = (id: string) => visible(SECTIONS.find((s) => s.id === id)!);
  const sections = SECTIONS.filter(visible);

  // Mở trang kèm #muc thì cuộn tới mục đó.
  useEffect(() => {
    if (!hash) return;
    const el = document.getElementById(hash.slice(1));
    if (el) el.scrollIntoView({ block: 'start' });
  }, [hash]);

  const sub = ops
    ? 'Quy trình vận hành Social Listening và Agent: máy chủ, khách hàng, thêm đối thủ, theo dõi hằng ngày, khi nào phải cập nhật Agent.'
    : edit
      ? 'Cách thêm đối thủ, chỉnh ngữ cảnh và lịch quét, đọc dữ liệu và xuất báo cáo.'
      : 'Cách đọc dữ liệu đối thủ, hỏi Chat AI và xuất báo cáo.';

  return (
    <div className="page">
      <PageHead title="Hướng dẫn" sub={sub} />
      <div className="guide">
        <nav className="guide-toc" aria-label="Mục lục">
          {sections.map((s) => <a key={s.id} href={`#${s.id}`}>{s.title}</a>)}
        </nav>
        <div className="guide-body">
          <Sec id="tong-quan" title="Social Listening chạy thế nào">
            {ops ? (
              <>
                <Flow steps={['Thêm đối thủ và kênh', 'Social Listening xếp việc', 'Social Listening gọi Agent (hoặc Agent tự ghé mỗi 3 giờ)', 'Agent quét Facebook, Instagram, Threads, TikTok, Ad Library', 'Agent nộp kết quả', 'Chat phân tích gắn nhãn', 'Tổng quan, cảnh báo, báo cáo']} />
                <ul>
                  <li><b>Social Listening</b> giữ danh sách đối thủ của từng khách, tự quyết định khi nào cần quét gì, nhận dữ liệu và làm dashboard.</li>
                  <li><b>Agent</b> là trợ lý AI chạy trong một tài khoản Agent (mở qua hồ sơ InviBrowser), dùng 2 chat: <b>chat quét</b> đi quét trang đối thủ, và <b>chat phân tích</b> gắn nhãn chủ đề, sản phẩm, khuyến mãi, loại comment. Cả hai gọi vào Social Listening qua connector của tài khoản đó.</li>
                  <li>Có việc chờ mà Agent đang rảnh thì Social Listening <b>tự gọi Agent</b> vào làm (kiểm tra 10 phút/lần, gom việc đến hạn gần nhau). Lịch tự ghé 3 giờ/lần của Agent là dự phòng.</li>
                  <li>Một tài khoản Agent phục vụ được nhiều khách; mỗi khách chỉ thấy dữ liệu của mình.</li>
                </ul>
              </>
            ) : (
              <>
                <Flow steps={edit ? ['Bạn thêm đối thủ và kênh', 'Agent quét Facebook, Instagram, Threads, TikTok, Ad Library', 'AI gắn nhãn nội dung', 'Tổng quan, cảnh báo, báo cáo'] : ['Agent quét đối thủ', 'AI gắn nhãn nội dung', 'Tổng quan, cảnh báo, báo cáo']} />
                <ul>
                  <li><b>Agent</b> (trợ lý AI do bên vận hành quản lý) quét bài đăng, Story, quảng cáo và comment của đối thủ theo lịch.</li>
                  <li><b>AI</b> gắn nhãn cho từng bài: chủ đề, định dạng, hook, sản phẩm, khuyến mãi; comment được phân loại khen, hỏi, phàn nàn, muốn mua…</li>
                  <li>Bạn {edit ? 'chỉ cần nhập đối thủ và xem kết quả' : 'chỉ cần xem kết quả'}. Lịch quét, chia việc, tạm dừng khi bị chặn đều tự động.</li>
                </ul>
              </>
            )}
          </Sec>

          {show('bat-may') && (
            <Sec id="bat-may" title="Sau khi bật máy">
              <ol>
                <li>Đăng nhập Windows. Khoảng 30 giây sau, tác vụ <b>Radar Doi Thu</b> tự build, chạy Social Listening và mở ngrok. Không cần mở terminal.</li>
                <li>Mở Social Listening ở <span className="mono">http://127.0.0.1:8787</span> (trên máy này, không cần đăng nhập) hoặc địa chỉ ngrok (máy khác, cần đăng nhập).</li>
                <li>Nếu trang không mở được, chạy tay <span className="mono">npm run radar:start</span> trong thư mục tool. Xem log ở <span className="mono">data/logs</span>.</li>
              </ol>
              <p>Địa chỉ ngrok cố định, khởi động lại máy không làm đổi địa chỉ nên không phải sửa gì trong Agent. Máy tắt thì Agent và khách không vào được; bật lại, lần quét sau tự lùi tới 7 ngày để bù bài bị lỡ (Story trong lúc tắt máy thì mất).</p>
              <p>Trên máy chủ, muốn xem Social Listening đúng như một khách thấy: bấm nút tài khoản ở đáy thanh trái → <b>Đăng nhập bằng tài khoản khác</b>.</p>
            </Sec>
          )}

          <Sec id="hang-ngay" title="Hằng ngày">
            <h3>Xem 5 phút mỗi ngày</h3>
            <ol>
              <li><Link to="/">Tổng quan</Link>: cảnh báo, bài viral, quảng cáo mới, khuyến mãi.</li>
              <li><Link to="/explorer">Explorer</Link>: lọc bài, quảng cáo, Story, comment theo đối thủ, kênh, thời gian.</li>
              {edit && <li><Link to="/doi-thu">Đối thủ</Link>: cột <b>Trạng thái quét</b>, để ý ô vàng hoặc đỏ.</li>}
              {ops && <li><Link to="/khach-hang/agent">Khách hàng → Tài khoản Agent</Link>: lần ghé cuối, việc chờ, “Cần đăng nhập lại”, dòng nhắc cập nhật Agent.</li>}
            </ol>
            <h3>Social Listening cập nhật gì, khi nào</h3>
            <div className="table-wrap">
              <table>
                <thead><tr><th>Việc</th><th>Mặc định</th><th>Ghi chú</th></tr></thead>
                <tbody>
                  <tr><td>Quét bài đăng mới</td><td>Mỗi 24 giờ</td><td>Chỉ lấy bài từ lần quét trước (chồng 12 giờ để không sót)</td></tr>
                  <tr><td>Chụp Story</td><td>Mỗi 12 giờ</td><td>Story mất sau 24 giờ. Agent chép chữ trên khung Story, sticker link, mã giảm giá</td></tr>
                  <tr><td>Quét Ad Library</td><td>Mỗi 24 giờ</td><td>50 quảng cáo đang chạy có lượt hiển thị cao nhất mỗi trang. Quảng cáo 7 ngày không còn thấy được đánh dấu đã dừng</td></tr>
                  <tr><td>Đọc lại số liệu</td><td>Mỗi 24 giờ</td><td>Bài 1, 3 và 7 ngày tuổi (like, comment, share, lượt xem), để biết bài nào tăng nhanh</td></tr>
                  <tr><td>Phân tích nội dung</td><td>Mỗi 30 phút</td><td>Khi có bài, quảng cáo hoặc comment chưa có nhãn</td></tr>
                  <tr><td>Cảnh báo</td><td>Mỗi giờ</td><td>Bài viral, quảng cáo mới, khuyến mãi, sản phẩm mới, creator mới</td></tr>
                  {ops && <tr><td>Gọi Agent</td><td>Kiểm tra mỗi 10 phút</td><td>Có việc chờ mà Agent rảnh thì gọi luôn; lịch tự ghé 3 giờ/lần của Agent là dự phòng</td></tr>}
                  {ops && <tr><td>Dọn ảnh</td><td>Mỗi đêm 03:30</td><td>Xoá ảnh của bài cũ hơn 90 ngày; bài cũ chuyển sang xem bằng bản nhúng</td></tr>}
                </tbody>
              </table>
            </div>
            {edit && <p>Đổi tần suất từng việc ở trang <Link to="/agent">Agent</Link> → Workflow (xem mục <a href="#lich-quet">Lịch quét</a>).</p>}
          </Sec>

          <Sec id="thuong-hieu" title="Thương hiệu của tôi">
            <p>Trang <Link to="/thuong-hieu">Thương hiệu</Link> lưu hồ sơ thương hiệu của {ops ? 'khách đang xem' : 'bạn'} để AI so sánh đối thủ với {ops ? 'khách' : 'bạn'} và gợi ý sát sản phẩm, mục tiêu.</p>
            <ul>
              <li><b>Hồ sơ</b>: tên, ngành hàng, sản phẩm chủ lực kèm giá, khách hàng mục tiêu, kênh bán, điểm khác biệt, mục tiêu hiện tại, và một ô viết tự do. Ô nào trống AI không đoán.</li>
              <li><b>Theo dõi kênh của {ops ? 'khách' : 'bạn'}</b> (tuỳ chọn): dán link Facebook, Instagram, Threads, TikTok, Ad Library để Agent quét như với đối thủ. AI sẽ so bằng số liệu thật; bài có nhãn <Pill tone="brand">Của tôi</Pill> ở Explorer.</li>
              <li>Social Listening tự chèn hồ sơ vào Chat AI và nhận định báo cáo. Chưa khai báo thì AI chỉ phân tích đối thủ; Tổng quan và Chat AI có dòng nhắc khai báo.</li>
              {!edit && <li>Quyền Xem chỉ xem được hồ sơ; người có quyền Biên tập sửa.</li>}
            </ul>
          </Sec>

          {show('them-doi-thu') && (
            <Sec id="them-doi-thu" title="Thêm đối thủ mới">
              <h3>Việc của bạn</h3>
              <ol>
                <li>Vào <Link to="/doi-thu">Đối thủ</Link> → <b>Thêm đối thủ</b>, đặt tên.</li>
                <li>Mỗi kênh dán link: Facebook, Instagram, Threads, TikTok (dạng tiktok.com/@ten). Cách thu thập để <b>Agent</b>, bật công tắc. Kênh TikTok có thể chọn <b>Apify</b> làm dự phòng nếu đã nhập Apify token ở Cài đặt.</li>
                <li>Ad Library: dán <b>link Ad Library của page</b> (hoặc page ID) để chỉ lấy đúng quảng cáo của trang đó. Cách lấy: vào fanpage → <i>Minh bạch về trang</i> → <i>Xem trong Thư viện quảng cáo</i> → copy link trên thanh địa chỉ.</li>
                <li>Bấm <b>Lưu</b>. Thông báo sau khi lưu cho biết kênh nào sẽ được quét lùi.</li>
              </ol>
              <h3>Social Listening tự làm</h3>
              <Flow steps={['Lưu', 'Xếp việc ngay', 'Quét lùi 14 ngày', 'Đang theo dõi hằng ngày']} />
              <ul>
                <li>Kênh mới được <b>quét lùi</b> trước: lấy bài trong 14 ngày gần nhất (tối đa 20 bài mỗi kênh, comment ở 10 bài nổi nhất). Sau đó kênh vào lịch quét hằng ngày.</li>
                <li>Thêm kênh mới cho đối thủ cũ cũng vậy: riêng kênh mới được quét lùi, các kênh cũ vẫn quét bình thường.</li>
                <li>Mỗi lượt Agent quét lùi 1 đối thủ{ops ? ' (mặc định; chỉnh 1–3 cho từng tài khoản Agent ở Khách hàng → Tài khoản Agent)' : ''}. Thêm 5 đối thủ cùng lúc thì mất vài lượt mới quét lùi xong hết; thường xong trong ngày.</li>
              </ul>
              <h3>Kênh sẽ không được quét nếu</h3>
              <ul>
                <li>Công tắc tắt, hoặc để trống link.</li>
                {ops && <li>Cách thu thập là <i>Instagram Graph API</i> mà chưa nhập token trong Cài đặt. Nên để <b>Agent</b>.</li>}
                <li>Nền tảng chưa hỗ trợ (TikTok, YouTube, Shopee).</li>
              </ul>
              <p>Các kênh này hiện chữ <span style={{ color: 'var(--warn)' }}>không được quét</span> ở trang Đối thủ và có cảnh báo vàng trong form.</p>
            </Sec>
          )}

          <Sec id="trang-thai" title="Trạng thái quét">
            <p>Ở trang Đối thủ, mỗi đối thủ có một trạng thái:</p>
            <div className="table-wrap">
              <table>
                <thead><tr><th>Trạng thái</th><th>Nghĩa là</th>{edit && <th>Bạn cần làm</th>}</tr></thead>
                <tbody>
                  <tr><td><Pill tone="info">Chờ quét lùi 14 ngày</Pill></td><td>Đối thủ hoặc kênh mới, đang xếp hàng chờ Agent</td>{edit && <td>Không cần làm gì</td>}</tr>
                  <tr><td><Pill tone="info">Đang quét lùi 14 ngày</Pill></td><td>Agent đang lấy bài cũ</td>{edit && <td>Không cần làm gì</td>}</tr>
                  <tr><td><Pill tone="info">Agent đang quét</Pill></td><td>Agent đang làm việc thường (bài mới, Story, Ad Library)</td>{edit && <td>Không cần làm gì</td>}</tr>
                  <tr><td><Pill tone="good">Đang theo dõi</Pill></td><td>Chạy bình thường, kèm giờ quét gần nhất</td>{edit && <td>Không cần làm gì</td>}</tr>
                  <tr><td><Pill>Chờ lượt quét đầu</Pill></td><td>Đã có việc, Agent chưa nhận</td>{edit && <td>Đợi, thường trong vòng 1 giờ</td>}</tr>
                  <tr><td><Pill tone="warn">Tạm dừng vì bị chặn</Pill></td><td>Facebook/Instagram/Threads/TikTok chặn tạm thời (TikTok: hiện CAPTCHA), Social Listening tạm dừng nền tảng đó 6–24 giờ</td>{edit && <td>Không cần làm gì, hết giờ tự chạy lại. Lặp nhiều ngày thì giãn lịch quét</td>}</tr>
                  <tr><td><Pill tone="warn">Chưa có kênh để quét</Pill></td><td>Không có kênh nào bật, có link và để “Agent”</td>{edit && <td>Sửa kênh</td>}</tr>
                  <tr><td><Pill tone="bad">Có việc lỗi</Pill></td><td>Một việc lỗi trong 24 giờ qua, kèm lý do</td>{edit && <td>Xem lý do (link sai, trang đổi tên…), sửa link rồi bấm giao lại ở trang Agent</td>}</tr>
                  <tr><td><Pill>Tạm dừng theo dõi</Pill></td><td>Đối thủ đã lưu trữ</td>{edit && <td>Bỏ lưu trữ nếu muốn quét lại</td>}</tr>
                </tbody>
              </table>
            </div>
            {!edit && <p>Trạng thái vàng hoặc đỏ kéo dài thì báo người có quyền Biên tập hoặc bên vận hành.</p>}
          </Sec>

          <Sec id="phan-tich" title="Phân tích nội dung">
            <p>Mỗi bài được gắn: <b>chủ đề</b>, <b>format</b> (review, tutorial, promo, UGC…), <b>hook</b>, <b>sản phẩm</b>, <b>khuyến mãi</b>. Mỗi comment: <b>loại</b> (khen, hỏi, phàn nàn, muốn mua…) và <b>cảm xúc</b>. Mỗi quảng cáo: angle, sản phẩm, ưu đãi. Các nhãn này nuôi các ô ở Tổng quan (sản phẩm, KOC/KOL, khách hàng nói gì, khuyến mãi) và phần phân tích nội dung ở Explorer.</p>
            <ul>
              <li>Bài mới thường có nhãn trong vòng 1 giờ sau khi quét. Comment đến sau cũng được phân loại, không phân tích lại bài.</li>
              <li><b>KOC/KOL</b>: lấy từ tài khoản đồng tác giả, được tag, và @tên trong caption; bỏ tài khoản của chính thương hiệu và danh sách khách trúng giải.</li>
              {edit && <li><b>Danh sách chủ đề</b> nằm ở <Link to="/ngu-canh">Ngữ cảnh</Link> → “Phân loại nội dung”. Sửa danh sách thì chỉ bài phân tích sau đó theo danh sách mới.</li>}
            </ul>
            {ops && (
              <>
                <Flow steps={['Agent quét xong', 'Mỗi 30 phút Social Listening kiểm tra dữ liệu chưa có nhãn', 'Chia việc (20 bài / 30 quảng cáo / 100 comment)', 'Nhắn chat phân tích', 'Agent nộp nhãn dạng JSON', 'Dashboard cập nhật']} />
                <ul>
                  <li><b>Ai phân tích</b>: chọn ở trang Agent → ô Phân tích. Mặc định là <b>chat phân tích của Agent</b> (không tốn hạn mức AI). Tài khoản Agent chưa có link chat phân tích thì khách của nó dùng AI trong Cài đặt.</li>
                  <li><b>Tạo chat phân tích</b> (một lần cho mỗi tài khoản Agent): mở Agent trong hồ sơ InviBrowser, tạo chat mới, gửi tin nhắn mẫu ở trang Agent → ô Phân tích, rồi dán link chat vào tài khoản Agent đó. Việc quét luôn mở chat mới, không nhắn vào chat phân tích.</li>
                </ul>
              </>
            )}
          </Sec>

          <Sec id="hoi-dap" title="Chat AI">
            <ul>
              <li><Link to="/chat">Chat AI</Link> trả lời câu hỏi về đối thủ dựa trên dữ liệu Social Listening đã thu thập: bài nào nổi, đối thủ đang khuyến mãi gì, khách hàng phàn nàn gì, quảng cáo nhắm vào đâu…</li>
              <li>Chọn đối thủ và khoảng ngày ở đầu cuộc chat để giới hạn phạm vi. AI tự tra thêm khi cần (lọc theo sản phẩm, kênh, comment, khuyến mãi).</li>
              <li>AI chỉ trả lời từ dữ liệu đã có; không có dữ liệu thì nói không có.</li>
              {edit && <li>Bối cảnh chat (vai trò, cách trả lời) chỉnh ở <Link to="/ngu-canh">Ngữ cảnh</Link>, hoặc lưu lại từ một cuộc chat.</li>}
              {ops && <li>AI cấu hình ở <b>Cài đặt → AI</b> (địa chỉ API, tên model, API key), dùng chung cho mọi khách.</li>}
            </ul>
          </Sec>

          <Sec id="anh-video" title="Ảnh, video, quảng cáo">
            <ul>
              <li><b>Ảnh bài đăng</b>: Social Listening tự lưu ảnh của bài trong 90 ngày gần nhất{ops ? <> (ở <span className="mono">data/media</span>, vì link ảnh của Facebook/Instagram hết hạn sau vài ngày)</> : ''}. Bài cũ hơn xem bằng bản nhúng chính thức.</li>
              <li><b>Video</b>: bấm mở bài sẽ thấy <b>bản nhúng chính thức</b> của Facebook/Instagram/Threads/TikTok, xem được ngay trong Social Listening. Bài đối thủ đã xoá thì bản nhúng trống.</li>
              <li><b>Quảng cáo</b>: quảng cáo dạng ảnh có ảnh; quảng cáo video không có ảnh bìa. Mở quảng cáo có nút <b>Xem quảng cáo trên Ad Library</b>.</li>
              {ops && <li><b>API Ad Library</b> của Meta không dùng được cho đối thủ Việt Nam (chỉ trả quảng cáo chính trị/xã hội và quảng cáo phân phối tới EU/Anh), nên quảng cáo do Agent đọc từ trang web Ad Library.</li>}
            </ul>
          </Sec>

          {show('tim-khach') && (
            <Sec id="tim-khach" title="Tìm khách FFM">
              <p>Phân hệ dành cho xưởng in theo yêu cầu (fulfillment) tìm seller Etsy đáng chào: bán đủ nhiều, đúng sản phẩm xưởng in được, và đang có dấu hiệu gặp vấn đề với xưởng hiện tại.</p>
              <Flow steps={['Khai Hồ sơ xưởng', 'Nhập list hoặc tìm shop', 'Tool tra số liệu, đọc review, đọc trang shop', 'Chấm điểm 100 + đoán xưởng đang dùng', 'Hôm nay nên làm', 'Sales liên hệ tay, ghi lại']} />
              <h3>Bắt đầu</h3>
              <ol>
                <li><Link to="/ho-so-xuong">Hồ sơ xưởng</Link>: chọn sản phẩm in được, thị trường, 3 ngưỡng đơn/ngày, ngân sách lượt tra mỗi tháng, điểm mạnh của xưởng, danh sách khách hiện tại.</li>
                <li><Link to="/lead">Lead</Link> → <b>Nhập list</b>: file Excel/CSV hoặc dán link. Tool đọc cột link, người liên hệ, email, ghi chú, nhóm; xem trước dòng mới, dòng trùng, dòng lỗi và số lượt cần dùng rồi mới nhập. Hoặc <b>Tìm / thêm shop</b> theo từ khoá.</li>
                <li>Tool tra dần mỗi 2 phút theo giới hạn của nguồn dữ liệu; tiến độ và lượt đã dùng hiện ở đầu trang Lead.</li>
              </ol>
              <h3>Điểm và xếp loại</h3>
              <ul>
                <li>Thang 100: Quy mô, Đà tăng, Hợp với xưởng, Dấu hiệu lỗi FFM, Liên hệ được (trọng số chỉnh ở Hồ sơ xưởng). Từ 70 là <Pill tone="bad">Nóng</Pill>, 50–69 <Pill tone="warn">Ấm</Pill>.</li>
                <li><b>Đơn/ngày ước từ nhiều nguồn</b>, chọn cách tin nhất: <b>đo thật</b> (tổng đã bán tăng giữa 2 lần chép cách ≥2 ngày; Agent đọc trang shop và Sales gửi trang shop đều chép số “sales” miễn phí) → <b>tháng trước</b> → <b>theo review</b> (số review mỗi ngày ÷ tỉ lệ review trên đơn, tính từ chính các shop trong list) → <b>trung bình cả đời</b> (chỉ khi không còn gì khác; điểm Quy mô tối đa bậc tối thiểu vì shop đang giảm bị thổi phồng). Hai cách đo khớp nhau thì độ tin tăng, lệch nhau thì giảm và có cảnh báo.</li>
                <li><b>Sức sống</b>: Đang chạy / Chậm lại / Gần như dừng, theo ngày review mới nhất, số đơn gần đây so với trung bình cả đời, xu hướng 3 tháng. Không có xu hướng 3 tháng thì Đà tăng dùng tỉ lệ này thay thế.</li>
                <li><b>Gộp seller</b>: một seller chạy nhiều shop thì gộp lại (tool gợi ý khi các shop chung website, tài khoản mạng xã hội, tên miền email, tên chủ shop). Quy mô tính theo tổng cả seller.</li>
                <li><b>Luật riêng</b> ở Hồ sơ xưởng: “trường + điều kiện + giá trị” → cộng/trừ điểm, loại hẳn hoặc gắn nhãn; bấm Chạy thử để xem trước. Thiếu dữ liệu thì luật không khớp.</li>
                <li><b>Chỉnh theo số đơn thật</b> ở Hồ sơ xưởng: nhập số đơn/ngày thật của khách đang làm, tool so với từng cách ước và gợi ý hệ số chỉnh; có đủ phản hồi Đạt/Không đạt thì gợi ý thêm trọng số.</li>
                <li><b>Dấu hiệu lỗi FFM</b>: tool đọc review 1–3 sao trong 90 ngày, đếm review chê giao chậm, in kém, sai hàng, hàng vỡ, thất lạc trên tổng review cùng kỳ, và so với lần đọc trước.</li>
              </ul>
              <h3>Đoán xưởng đang dùng</h3>
              <ul>
                <li>Agent chép nguyên văn trang shop Etsy: đối tác sản xuất shop tự khai, nơi gửi hàng (thành phố, bang), ngày giao dự kiến, nhà sản xuất hiện cho khách EU (GPSR) và mô tả 4 sản phẩm khác loại. Tool tự phân tích: so với <Link to="/danh-ba-xuong">Danh bạ xưởng</Link> (câu mô tả chép từ catalog, phôi, nơi đặt xưởng, thời gian giao) và báo tối đa 3 xưởng có khả năng nhất kèm bằng chứng. Shop bán nhiều loại thì có thêm bảng đoán theo từng loại sản phẩm.</li>
                <li>Mô tả bị chép thành một đoạn tóm tắt thì mất câu chép từ catalog xưởng: tool đánh dấu “nghi tóm tắt” và giao đọc lại một lần.</li>
                <li><b>Gửi trang Etsy</b> (nút ở trang Lead): Sales đang xem trang sản phẩm hoặc trang shop trên Etsy thì bấm nút <b>Gửi vào Social Listening</b> trên thanh dấu trang (cài một lần ở trang <Link to="/gui-trang-etsy">Gửi trang Etsy</Link>), hoặc Ctrl+A, Ctrl+C rồi dán. Tool tách dấu vết và đoán lại ngay. Muốn tool dùng cả ngày giao, chọn nơi nhận United States 10001 trước khi gửi.</li>
                <li>Đây là suy đoán. Khi sales hỏi được xưởng thật, ghi vào ô <b>Xưởng đã xác nhận</b> để tool đo độ chính xác ở trang Danh bạ xưởng.</li>
                <li>Hai lần đoán liên tiếp ra hai xưởng khác nhau thì có cảnh báo “nghi đổi xưởng”: shop đang đổi xưởng thường dễ mở lời nhất.</li>
              </ul>
              <h3>Mỗi ngày</h3>
              <ul>
                <li>Khung <b>Hôm nay nên làm</b> ở trang Lead: tới hẹn liên hệ lại, lead Nóng chưa liên hệ, nghi đổi xưởng.</li>
                <li>Tab <b>Chăm sóc</b> trong chi tiết lead: người phụ trách, hẹn ngày, ghi lại từng lần liên hệ (trạng thái tự đổi theo), AI gợi ý câu mở lời.</li>
                <li><Link to="/khach-dang-buc">Khách đang bực</Link>: comment than phiền dưới fanpage xưởng khác và trong group seller (thêm ở <Link to="/xuong-doi-thu">Xưởng đối thủ</Link>).</li>
              </ul>
              <p className="small muted">Tool không tự nhắn tin hay gửi email. Sales liên hệ từng shop qua kênh công khai của họ; không dùng nút nhắn tin của Etsy để chào hàng.</p>
            </Sec>
          )}

          <Sec id="bao-cao" title="Báo cáo">
            <ul>
              <li>Trang <Link to="/bao-cao">Báo cáo</Link>: chọn khoảng thời gian, đối thủ, kênh rồi xuất <b>PDF</b> (bản in A4) hoặc <b>Excel</b>.</li>
              {edit
                ? <li>Bấm “Tạo báo cáo ngay” để lưu một bản vào danh sách cho cả nhóm tải lại. Social Listening không tự tạo báo cáo.</li>
                : <li>Tải lại các bản báo cáo đã tạo trong danh sách ở cùng trang.</li>}
              {ops && <li>Phần nhận định AI dùng AI ở Cài đặt → AI.</li>}
            </ul>
          </Sec>

          {show('lich-quet') && (
            <Sec id="lich-quet" title="Lịch quét">
              <ul>
                <li>Trang <Link to="/agent">Agent</Link> → Workflow: bật/tắt và đổi khoảng chờ của từng loại việc (quét bài, Story, Ad Library, đọc lại số liệu). Có hiệu lực trong 10 phút.</li>
                {!ops && <li>Quyền Biên tập đặt tối thiểu 12 giờ (Story 6 giờ) để tránh bị Facebook/Instagram chặn.</li>}
                <li>Cần dữ liệu gấp: thêm <b>việc theo yêu cầu</b> cho một đối thủ, hoặc bấm <b>Gọi Agent làm ngay</b> khi có việc chờ (cách nhau ít nhất 10 phút).</li>
                <li>Việc lỗi: xem lý do trong hàng đợi, sửa link ở trang Đối thủ nếu cần rồi bấm <b>Giao lại</b>.</li>
                <li>Hay bị “Tạm dừng vì bị chặn”: giãn quét bài đăng thành 48 giờ, Story thành 24 giờ.</li>
              </ul>
            </Sec>
          )}

          {show('khi-sua') && (
            <Sec id="khi-sua" title="Khi sửa: có phải cập nhật Agent?">
              <p>Phần lớn thay đổi Social Listening tự gửi cho Agent ở lượt sau. Chỉ 3 trường hợp cuối phải vào Agent sửa; khi đó trang Agent và Khách hàng → Tài khoản Agent hiện <b>dòng nhắc vàng</b> cho tới khi bấm “Đã cập nhật”.</p>
              <div className="table-wrap">
                <table>
                  <thead><tr><th>Bạn sửa</th><th>Có hiệu lực</th><th>Cập nhật Agent?</th></tr></thead>
                  <tbody>
                    <tr><td>Thêm/sửa/xoá đối thủ, kênh, khách, gán tài khoản Agent</td><td>Ngay (xếp lại việc khi lưu)</td><td>Không</td></tr>
                    <tr><td>Ngữ cảnh “Nhiệm vụ cho Agent”, “Phân loại nội dung”, “Ngữ cảnh chung”</td><td>Lượt Agent ghé / lượt phân tích / câu chat tiếp theo</td><td>Không</td></tr>
                    <tr><td>Ai phân tích, link chat phân tích, hồ sơ InviBrowser, tự gọi Agent</td><td>Lượt kiểm tra tiếp theo</td><td>Không</td></tr>
                    <tr><td>Bật/tắt, khoảng chờ workflow, số ngày quét lùi</td><td>Trong 10 phút</td><td>Không</td></tr>
                    <tr><td>Social Listening thêm/bớt tool của connector (cập nhật phần mềm)</td><td>Sau khi Social Listening khởi động lại</td><td>Chỉ khi Agent báo không thấy tool: làm mới connector Radar trong Agent</td></tr>
                    <tr><td><b>Lịch chạy</b> của tài khoản Agent</td><td>Chỉ khi Agent đổi lịch</td><td><b>Có</b>: dán lại skill và sửa lịch chạy của Agent</td></tr>
                    <tr><td><b>Địa chỉ công khai</b> (ngrok)</td><td>Ngay</td><td><b>Có</b>: sửa link connector trong mọi tài khoản Agent</td></tr>
                    <tr><td><b>Đổi khoá</b> của một tài khoản Agent</td><td>Ngay, khoá cũ hết dùng được</td><td><b>Có</b>: dán link connector mới vào tài khoản Agent đó</td></tr>
                  </tbody>
                </table>
              </div>
              <p>Không bao giờ dán khoá vào khung chat với Agent.</p>
            </Sec>
          )}

          {show('dang-nhap') && (
            <Sec id="dang-nhap" title="Tài khoản xem của Agent">
              <p>Meta chặn người chưa đăng nhập: Instagram chuyển thẳng về trang đăng nhập, Threads bị cắt sau vài bài, Story luôn cần đăng nhập. Vì vậy mỗi tài khoản Agent dùng một <b>tài khoản phụ chỉ để xem</b>:</p>
              <div className="table-wrap">
                <table>
                  <thead><tr><th>Nền tảng</th><th>Agent đọc bằng</th><th>Ghi chú</th></tr></thead>
                  <tbody>
                    <tr><td>Instagram (bài, Reels, comment)</td><td>Instagram CLI chính thức, tài khoản phụ liên kết qua Accounts Center</td><td>Chính thức, chạy nền, ổn định</td></tr>
                    <tr><td>Facebook, Threads</td><td>Trình duyệt cloud của Agent, đã đăng nhập tài khoản phụ</td><td>Facebook CLI không đọc được fanpage đối thủ</td></tr>
                    <tr><td>TikTok</td><td>Trình duyệt cloud của Agent. Xem hồ sơ và lượt xem không cần đăng nhập; nếu TikTok đòi đăng nhập mới xem được video/comment thì đăng nhập một tài khoản TikTok phụ chỉ để xem</td><td>Gặp CAPTCHA thì Agent dừng, Social Listening tạm dừng TikTok vài giờ</td></tr>
                    <tr><td>Shopee</td><td>Trình duyệt cloud của Agent, đăng nhập một tài khoản Shopee phụ chỉ để xem (Shopee ẩn giá, đã bán và không cho tìm kiếm khi chưa đăng nhập). Không dùng tài khoản Shopee chính</td><td>Mỗi tài khoản chỉ được vài chục lượt xem mỗi ngày: giữ 5–15 từ khoá, vài shop. Gặp trang xác minh thì Agent dừng, tạm dừng Shopee vài giờ. Có Shopee Affiliate API thì sản phẩm lấy qua API, Agent chỉ còn đọc voucher và tìm từ khoá</td></tr>
                    <tr><td>Story</td><td>Trình duyệt cloud đã đăng nhập: bấm vòng Story trên trang đối thủ</td><td>Không cần follow. Tên tài khoản phụ hiện trong danh sách người xem Story</td></tr>
                    <tr><td>Ad Library</td><td>Trình duyệt, không cần đăng nhập</td><td>Đọc chữ và ảnh quảng cáo dạng ảnh; không đọc được ảnh bìa quảng cáo video</td></tr>
                    <tr><td>Phân tích</td><td>Không mở trình duyệt, chỉ đọc dữ liệu Social Listening qua connector</td><td>Không dùng tài khoản xem</td></tr>
                  </tbody>
                </table>
              </div>
              <ul>
                <li>Phiên đăng nhập trong trình duyệt của Agent có thể hết hạn. Khi đó Agent báo “cần đăng nhập”, tài khoản Agent đó hiện nhãn đỏ “Cần đăng nhập lại” và Social Listening ngừng tự gọi nó.</li>
                <li>Kết nối qua Accounts Center (CLI) và đăng nhập trong trình duyệt của Agent là <b>hai việc riêng</b>. Cần cả hai.</li>
                <li>Đăng nhập lại trình duyệt: nhắn Agent “Mở trình duyệt và cho mình takeover để đăng nhập lại tài khoản xem”, tự gõ mật khẩu và mã xác minh trong trình duyệt, rồi bấm “Đã đăng nhập lại”. Không gửi mật khẩu qua chat.</li>
                <li>Tài khoản phụ: có ảnh và lịch sử dùng, tên trung tính, không gắn với fanpage hay tài khoản quảng cáo của công ty.</li>
              </ul>
            </Sec>
          )}

          {show('giam-tai') && (
            <Sec id="giam-tai" title="Giảm tải và bị chặn">
              <ul>
                <li><b>Mỗi lượt</b> một tài khoản Agent nhận tối đa <b>10 việc</b>, tính theo điểm: quét lùi 3, quét bài đăng 2, Story/Ad Library/đọc lại số liệu/việc theo yêu cầu 1. Tối đa 12 điểm và 1 quét lùi mỗi lượt (chọn 2–3 quét lùi thì điểm tăng theo). Lượt tính theo nửa chu kỳ lịch chạy (3 giờ → 90 phút); Social Listening tự gọi không mở lượt mới nên không vượt giới hạn này.</li>
                <li><b>Quét lùi</b>: 14 ngày, tối đa 20 bài mỗi kênh, comment chỉ ở 10 bài nhiều tương tác nhất, mỗi bài 10 comment.</li>
                <li><b>Bị chặn</b> (429, “Try again later”): Agent báo lại, Social Listening tạm dừng nền tảng đó 6 giờ với tài khoản Agent đó (bị liên tiếp: 12 rồi 24 giờ), việc trả về hàng chờ, nền tảng khác vẫn chạy.</li>
                <li>Một tài khoản Agent phục vụ nhiều khách mà hay bị chặn hoặc việc chờ dồn lâu: chuyển bớt khách sang tài khoản khác ở Khách hàng.</li>
              </ul>
            </Sec>
          )}

          {show('team') && (
            <Sec id="team" title="Khách hàng và quyền">
              <ol>
                <li><Link to="/khach-hang">Khách hàng</Link> → <b>Thêm khách</b>, chọn tài khoản Agent phục vụ. Social Listening tạo sẵn ngữ cảnh và lịch quét mặc định.</li>
                <li>Bấm <b>Mở</b> để vào workspace của khách: thêm đối thủ, thương hiệu, chỉnh ngữ cảnh. Ô tên khách dưới logo cho biết đang xem khách nào.</li>
                <li>Cột <b>Thành viên</b> → tạo tài khoản đăng nhập cho khách (bạn đặt mật khẩu và gửi cho khách), chọn quyền Biên tập hoặc Xem.</li>
                <li>Gửi khách địa chỉ ngrok để đăng nhập. Khách chỉ thấy workspace của mình, kể cả ảnh.</li>
              </ol>
              <div className="table-wrap">
                <table>
                  <thead><tr><th>Việc</th><th>Vận hành</th><th>Biên tập</th><th>Xem</th></tr></thead>
                  <tbody>
                    <tr><td>Xem dashboard, Explorer, chat, xuất báo cáo</td><td>✓</td><td>✓</td><td>✓</td></tr>
                    <tr><td>Thêm, sửa, xoá đối thủ và kênh; thương hiệu</td><td>✓</td><td>✓</td><td>—</td></tr>
                    <tr><td>Ngữ cảnh, lưu ngữ cảnh từ chat</td><td>✓</td><td>✓</td><td>—</td></tr>
                    <tr><td>Hàng đợi Agent: gọi làm ngay, giao lại, huỷ, việc theo yêu cầu</td><td>✓</td><td>✓</td><td>—</td></tr>
                    <tr><td>Tần suất quét</td><td>Tự do</td><td>Tối thiểu 12 giờ (Story 6 giờ)</td><td>—</td></tr>
                    <tr><td>Kết nối Agent, chat phân tích, Cài đặt, Tự động, Thành viên, Khách hàng</td><td>✓ (mọi khách)</td><td>—</td><td>—</td></tr>
                  </tbody>
                </table>
              </div>
              <p>Người nội bộ (workspace Nội bộ) tạo ở Cài đặt → Thành viên. Địa chỉ ngrok chỉ chạy khi máy này bật.</p>
            </Sec>
          )}

          {show('quyen') && (
            <Sec id="quyen" title="Quyền của bạn">
              <p>Bạn đang dùng quyền <Pill tone={edit ? 'info' : undefined}>{edit ? 'Biên tập' : 'Xem'}</Pill>. Tài khoản do bên vận hành cấp; đổi mật khẩu hoặc đăng xuất ở nút tài khoản dưới cùng thanh trái.</p>
              <ul>
                <li>Xem Tổng quan, Explorer, Đối thủ, Thương hiệu; hỏi Chat AI; xuất báo cáo PDF/Excel.</li>
                {edit ? (
                  <>
                    <li>Thêm, sửa, lưu trữ đối thủ và kênh; sửa hồ sơ thương hiệu.</li>
                    <li>Chỉnh ngữ cảnh (chủ đề, bối cảnh chat, nhiệm vụ cho Agent).</li>
                    <li>Hàng đợi Agent: gọi làm ngay, giao lại, huỷ, thêm việc theo yêu cầu; chỉnh tần suất quét (tối thiểu 12 giờ, Story 6 giờ).</li>
                  </>
                ) : (
                  <li>Cần thêm đối thủ hoặc đổi lịch quét: nhờ người có quyền Biên tập hoặc bên vận hành.</li>
                )}
              </ul>
            </Sec>
          )}

          <Sec id="su-co" title="Xử lý sự cố">
            <div className="table-wrap">
              <table>
                <thead><tr><th>Thấy gì</th><th>Làm gì</th></tr></thead>
                <tbody>
                  <tr><td>Tổng quan trống</td><td>{edit ? 'Agent chưa nộp lượt đầu. Xem cột Trạng thái quét ở trang Đối thủ.' : 'Dữ liệu chưa về (đối thủ mới thêm cần vài giờ). Đợi hoặc báo bên vận hành.'}</td></tr>
                  <tr><td>Ô sản phẩm, khách hàng nói gì, khuyến mãi trống</td><td>{ops ? 'Dữ liệu chưa được phân tích. Trang Agent → ô Phân tích: kiểm tra link chat phân tích, bấm “Gọi chat phân tích”. Trang Tự động → “AI phân tích” xem dòng lỗi.' : 'Bài mới chưa được gắn nhãn, thường có trong vòng 1 giờ. Kéo dài thì báo bên vận hành.'}</td></tr>
                  <tr><td>Thẻ bài hiện ô màu, không có ảnh</td><td>Bài chỉ có chữ (thường trên Threads). Video không có ảnh bìa thì hiện bản nhúng thu nhỏ, đợi vài giây.</td></tr>
                  <tr><td>Đối thủ có 0 quảng cáo dù thấy họ chạy quảng cáo</td><td>{edit ? 'Quảng cáo có thể chạy từ trang khác (nhà phân phối, trang toàn cầu). Mở Ad Library kiểm tra trang đó, thêm page ID vào kênh Ad Library của đối thủ.' : 'Quảng cáo có thể chạy từ trang khác. Báo người có quyền Biên tập để thêm trang đó.'}</td></tr>
                  {edit && <tr><td>Kênh hiện “không được quét”</td><td>Rê chuột vào chữ đó để xem lý do, sửa trong form.</td></tr>}
                  {edit && <tr><td>Việc lỗi “không tìm thấy”</td><td>Link kênh sai hoặc trang đổi tên. Sửa link ở trang Đối thủ rồi giao lại.</td></tr>}
                  {edit && <tr><td>Việc lỗi “đòi đăng nhập”, “CAPTCHA”</td><td>{ops ? 'Agent không vào được trang. Thử lại sau; lặp lại thì đăng nhập lại tài khoản xem của Agent (mục Tài khoản xem của Agent).' : 'Agent không vào được trang. Social Listening tự thử lại; lặp lại nhiều lần thì báo bên vận hành.'}</td></tr>}
                  <tr><td>Chat AI báo lỗi hoặc quá tải</td><td>{ops ? 'Thử lại sau ít phút. Lặp lại thì kiểm tra Cài đặt → AI (khoá, hạn mức của nhà cung cấp).' : 'Thử lại sau ít phút. Lặp lại thì báo bên vận hành.'}</td></tr>
                  {ops && <tr><td>“Agent lâu chưa ghé”</td><td>Kiểm tra máy có bật, mở địa chỉ ngrok xem được không. Khách hàng → Tài khoản Agent → Tự kiểm tra. Vẫn lỗi: xem lịch chạy trong Agent còn bật, hồ sơ InviBrowser còn đăng nhập Agent.</td></tr>}
                  {ops && <tr><td>Có việc chờ mà Social Listening không tự gọi Agent</td><td>Khách hàng → Tài khoản Agent, dòng “Tự gọi Agent” ghi lý do đang chưa gọi (đợi gom việc, lịch tự ghé sắp tới, cần đăng nhập lại…).</td></tr>}
                  {ops && <tr><td>Trang không mở được sau khi bật máy</td><td>Chạy <span className="mono">npm run radar:start</span>, xem <span className="mono">data/logs</span>.</td></tr>}
                  {!ops && <tr><td>Không đăng nhập được</td><td>Nhờ bên vận hành đặt lại mật khẩu. Social Listening chỉ mở được khi máy chủ của bên vận hành đang bật.</td></tr>}
                </tbody>
              </table>
            </div>
          </Sec>
        </div>
      </div>
    </div>
  );
}
