# Radar Đối Thủ

Tool social listening theo dõi đối thủ trên Facebook, Instagram, Threads (TikTok để phase 2).
Muse quét các trang công khai mỗi ngày → tool tự nhập → AI phân tích → dashboard và cảnh báo.

## Dùng hằng ngày

Radar và ngrok tự chạy ngầm 30 giây sau khi bạn đăng nhập Windows (tác vụ "Radar Doi Thu" trong Task Scheduler). Bạn chỉ cần:

- Mở dashboard: http://127.0.0.1:8787
- Muse tự ghé Radar mỗi 3 giờ qua địa chỉ cố định `https://ten-mien-cua-ban.ngrok-free.app/mcp` (lấy từ `NGROK_DOMAIN` trong `.env`).

Khi cần làm tay:

| Việc | Lệnh |
|---|---|
| Bật Radar + ngrok | `npm run radar:start` |
| Tắt Radar + ngrok | `npm run radar:stop` |
| Đăng ký tự chạy khi đăng nhập | `npm run radar:autostart` |
| Gỡ tự chạy | `powershell -ExecutionPolicy Bypass -File scripts\install-autostart.ps1 -Remove` |
| Xem Muse đã gọi vào chưa | `node scripts/muse-calls.mjs` |

### Chia sẻ cho team

- Trên máy chủ (http://127.0.0.1:8787) vào thẳng, toàn quyền, không cần đăng nhập.
- Người khác mở `https://ten-mien-cua-ban.ngrok-free.app` và đăng nhập. Lần đầu ngrok bản miễn phí hiện trang cảnh báo, bấm **Visit Site**.
- Tạo tài khoản ở **Cài đặt → Thành viên**. Hai quyền:
  - **Xem**: Tổng quan, Explorer, Đối thủ (chỉ đọc), Chat AI (mỗi người chỉ thấy chat của mình).
  - **Quản trị**: mọi thứ, kể cả Muse, Ngữ cảnh, Tự động, Cài đặt, Thành viên.
- Mật khẩu mã hoá bằng scrypt. Sai 5 lần liên tiếp thì khoá đăng nhập 15 phút. Khoá tài khoản hoặc đặt lại mật khẩu thì người đó bị đăng xuất ngay. Luôn phải còn ít nhất một quản trị viên.
- Máy chủ tắt thì người khác cũng không vào được.

Nhật ký nằm ở `data/logs/` (`startup.log`, `server.log`, `ngrok.log`). Máy tắt thì Muse không gọi được, dữ liệu cũ không mất, bật máy lên tự chạy lại.

Khi sửa code: chạy `npm run radar:stop` trước, rồi `npm run dev` (giao diện ở http://localhost:5173). Xong thì `npm run radar:start` lại.

## Chạy lần đầu

Cần Node.js 22.18 trở lên (máy này đang có Node 24).

```powershell
npm install
```

```powershell
npm run dev
```

Mở http://localhost:5173. Vào **Cài đặt → Tạo dữ liệu mẫu** nếu muốn xem giao diện trước khi có dữ liệu thật. Muốn bỏ dữ liệu mẫu thì bấm **Xoá dữ liệu mẫu**.

Chạy bản dựng sẵn (một cổng duy nhất, http://127.0.0.1:8787):

```powershell
npm run build; npm start
```

## Muse nối với tool qua connector

Tool có một connector MCP tại `/mcp/<khoá>`. Muse gọi vào theo lịch để nhận việc (`get_tasks`), quét đối thủ, rồi nộp kết quả (`submit_results`) hoặc báo lỗi (`report_problem`). Không cần lưu file.

Cài một lần, làm theo trang **Muse** trong tool:

```powershell
winget install --id Cloudflare.cloudflared
```

```powershell
npm run tunnel
```

1. Dán địa chỉ `https://….trycloudflare.com` mà lệnh tunnel in ra vào trang Muse, bấm **Kiểm tra connector**.
2. Trong Muse: Settings → Connectors → Add custom connector, dán địa chỉ connector.
3. Sao chép skill ngắn ở trang Muse, dán vào Muse. Muse ghé nhận việc mỗi 1–12 giờ, tuỳ bạn chọn.

Qua tunnel chỉ vào được `/mcp`. Dashboard, cài đặt và API key chỉ mở trên máy này. Địa chỉ trycloudflare đổi mỗi lần chạy lại tunnel; muốn cố định thì dùng named tunnel (cần tài khoản Cloudflare và tên miền).

Workflow và khoảng chờ chỉnh ở trang Muse:

| Workflow | Mặc định | Muse làm gì |
|---|---|---|
| Quét bài đăng | mỗi 1 ngày | Bài, Reels mới, số liệu, 15 comment đầu |
| Chụp Story | mỗi 12 giờ | Story đang hiện, chữ trên ảnh, mã giảm giá |
| Quét Ad Library | mỗi 1 ngày | Quảng cáo đang chạy, creative, headline, CTA |
| Đọc lại số liệu | mỗi 1 ngày | Mở lại bài đăng được 1, 3, 7 ngày |
| Quét lùi | một lần | Lùi 30 ngày khi thêm đối thủ mới |
| Theo yêu cầu | khi bạn giao | Bất kỳ yêu cầu nào, kết quả kèm nhận định |

## Lịch chạy của tool

| Tác vụ | Mặc định | Việc làm |
|---|---|---|
| Lên việc cho Muse | mỗi 10 phút | Tạo việc khi tới hạn, trả lại việc Muse nhận mà không nộp, cảnh báo khi Muse lâu chưa ghé |
| Nhập file (dự phòng) | mỗi 5 phút | Nhập file JSON trong inbox nếu không dùng được connector |
| Thu thập qua API | 6:00 hằng ngày | Instagram Graph API (Business Discovery), Threads API (khung sẵn) |
| AI phân tích | mỗi 30 phút | Gắn chủ đề, format, hook, sản phẩm, khuyến mãi, angle quảng cáo, loại comment |
| Tính cảnh báo | phút 10 mỗi giờ | Bài viral, đợt quảng cáo, khuyến mãi, sản phẩm mới, creator mới |

## Ngữ cảnh theo dõi

Trang **Ngữ cảnh** lưu các đoạn ngữ cảnh viết một lần dùng mãi, chia 3 loại:

- **Chat phân tích**: mỗi cuộc chat mới tự lấy ngữ cảnh mặc định. Trong cuộc chat có thể đổi sang ngữ cảnh khác, sửa riêng, rồi ghi đè về ngữ cảnh gốc hoặc lưu thành ngữ cảnh mới.
- **AI phân loại dữ liệu**: danh sách format, chủ đề, cách gọi tên sản phẩm cho AI dùng khi phân tích.
- **Nhiệm vụ cho Muse**: chèn vào skill Muse để Muse biết cần chú ý gì.

Biến dùng được: `{{brand}}`, `{{competitors}}`, `{{period}}`, `{{today}}`.

## AI

Điền ở **Cài đặt → AI**: địa chỉ API tương thích OpenAI (phần trước `/chat/completions`), tên model, API key. Dùng được Meta Model API, OpenAI, OpenRouter, Ollama… Chưa cấu hình thì tool vẫn chạy, chỉ bỏ qua bước AI.

## Cấu trúc

```
server/                 API Node + SQLite có sẵn trong Node (không cần cài database)
  index.ts              khởi động server, phục vụ web/dist khi đã build
  db.ts                 schema và hàm truy vấn
  registry.ts           danh mục kênh, cách thu thập, loại ngữ cảnh (thêm kênh mới ở đây)
  collectors/           Instagram Graph API, Threads API, TikTok (chờ)
  services/
    importer.ts         nhập file Muse (định dạng trong muse-skill-quet-doi-thu.md)
    scheduler.ts        lịch tự động
    enrich.ts, llm.ts   AI phân tích
    alerts.ts           quy tắc cảnh báo
    chat.ts             chat theo ngữ cảnh + tóm tắt dữ liệu
    contexts.ts         ngữ cảnh mặc định và thay biến
    museSkill.ts        sinh skill Muse từ danh sách đối thủ
    demo.ts             dữ liệu mẫu
  routes/               API REST
web/src/                giao diện React
data/                   app.db, inbox/, media/ (không đưa lên git)
```

Thêm kênh mới (ví dụ Shopee): thêm một dòng trong `server/registry.ts`, viết collector trong `server/collectors/index.ts` nếu lấy bằng API, hoặc để Muse quét và trả file cùng định dạng.

## Việc còn lại

- Hook 3 giây từ video: tải video, chép lời bằng Whisper, cắt khung hình đầu. Hiện AI chỉ lấy hook từ caption.
- Threads API collector: điền endpoint khi có quyền đọc hồ sơ công khai.
- Gửi cảnh báo ra Zalo/Telegram/email.
- TikTok (phase 2).
