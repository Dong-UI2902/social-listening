# Báo cáo hiện trạng: phân hệ Tìm khách FFM

Cập nhật 22/12/2026, đối chiếu với mã nguồn và cơ sở dữ liệu đang chạy.
**Tài liệu nội bộ:** có tên nhà cung cấp dữ liệu và AI, không gửi nguyên bản cho khách.

## 1. Tóm tắt

- **Tool làm gì:** tìm shop Etsy có khả năng cần xưởng fulfillment, ước quy mô, đọc vấn đề trong review, chấm điểm và hỗ trợ Sales tiếp cận.
- **Đang có:** 170 shop, gồm 1 Nóng và 39 Ấm. 794 review, 37 xưởng trong danh bạ.
- **Mức đạt mục tiêu: khoảng 30%** (tự chấm, xem mục 6).
- **Nghẽn nhất:** chưa liên hệ shop nào, mới có email của 5 shop, chưa có nguồn cho biết seller muốn đổi xưởng.

## 2. Thư mục dự án nằm ở đâu

Thư mục gốc: `C:\Users\Chu Ba\Desktop\tool\Social listening`

FFM **không phải dự án riêng**. Nó là một phân hệ trong tool Social Listening, dùng chung máy chủ, cơ sở dữ liệu và giao diện với phần theo dõi đối thủ.

```text
Social listening/
├─ server/                  Máy chủ
│  ├─ index.ts              Điểm khởi động, cổng 8787
│  ├─ db.ts                 Cấu trúc cơ sở dữ liệu
│  ├─ routes/               API (FFM: leads.ts; nhận dữ liệu Agent: mcp.ts)
│  └─ services/             Xử lý nghiệp vụ (bảng bên dưới)
├─ web/src/                 Giao diện (FFM: Leads, Pains, Suppliers, FfmProfile, Accuracy, CaptureEtsy)
├─ docs/                    Thiết kế, báo cáo, danh sách lead
├─ scripts/                 Khởi động, dừng, tự chạy khi mở máy, gọi Agent
├─ data/
│  ├─ app.db                Toàn bộ dữ liệu đang chạy
│  ├─ backups/              Bản sao lưu trước các lần thay đổi lớn
│  └─ logs/muse-submissions Bài Agent nộp, giữ nguyên bản
└─ .env                     Khoá bí mật, không gửi cho ai
```

### Các file FFM chính trong `server/services`

| File | Việc | Trạng thái |
|---|---|---|
| `leads.ts` | Gọi nguồn dữ liệu Etsy, lưu shop, xếp danh sách | Đang chạy |
| `ffm.ts` | Hồ sơ xưởng, nhận trang Agent đọc, chấm điểm Fit và Intent | Đang chạy |
| `ffmJobs.ts` | Hàng đợi tra cứu, đọc review, tự tìm shop | Đang chạy |
| `volume.ts` | Ước số đơn mỗi ngày bằng nhiều cách | Đang chạy |
| `ffmSupplier.ts`, `ffmSupplierSeeds.ts` | Danh bạ xưởng, đoán shop đang dùng xưởng nào | Đang chạy |
| `pains.ts`, `intent.ts` | Tìm người bực xưởng hoặc đang tìm xưởng trong comment, bài viết | Có chức năng, **chưa có dữ liệu** |
| `ffmCare.ts` | Việc hôm nay, hẹn liên hệ, câu mở lời, cảnh báo | Đang chạy |
| `sellers.ts`, `calibration.ts`, `leadRules.ts`, `feedback.ts` | Gộp shop cùng seller, chỉnh theo số thật, luật riêng, độ chính xác | Có chức năng, chưa có dữ liệu thật |
| `obs.ts` | Lưu từng dữ kiện kèm nguồn và thời điểm | Đang chạy |
| `extract.ts`, `incidents.ts`, `derive.ts` | Trích thông số sản phẩm và sự cố trong review | Bản mới **đang khoá, chờ duyệt** |
| `catalog.ts`, `capability.ts`, `matching.ts`, `reviewProducts.ts` | SKU xưởng, chính sách, so khớp, sản phẩm nên đọc tiếp | Phần so khớp mới chạy **trên bản sao**, tạm dừng |

## 3. Sơ đồ hệ thống

### 3.1. Luồng tổng thể

```mermaid
flowchart LR
  subgraph N["Nguồn dữ liệu"]
    A["Alura API<br/>số liệu shop, review"]
    M["Agent Muse<br/>đọc trang shop, sản phẩm"]
    S["Sales gửi trang<br/>hoặc nhập danh sách"]
    C["Comment, bài viết<br/>về xưởng đối thủ<br/>(CHƯA CÓ DỮ LIỆU)"]
  end
  subgraph T["Tool, chạy trên máy này"]
    H["Hàng đợi<br/>và lịch tự động"]
    DB[("app.db<br/>shop, review, dữ kiện")]
    P["Ước số đơn<br/>đọc vấn đề<br/>đoán xưởng"]
    G["Chấm Fit và Intent<br/>xếp loại"]
  end
  X["Hồ sơ xưởng<br/>sản phẩm, thị trường, ngưỡng"]
  U["Trang Lead<br/>việc hôm nay, câu mở lời"]
  K["Sales liên hệ thật<br/>(CHƯA BẮT ĐẦU)"]
  A --> H
  H --> DB
  M --> DB
  S --> DB
  C -.-> DB
  DB --> P --> G --> U --> K
  X --> G
  K -.->|"phản hồi để chỉnh điểm"| G
```

### 3.2. Cách xếp loại một shop

```mermaid
flowchart TD
  A["Shop"] --> B{"Đang là khách,<br/>bán file số hoặc bị loại?"}
  B -->|Có| C["Để riêng, không chào"]
  B -->|Không| D{"Đủ số đơn tối thiểu?<br/>Printbelle: 50/ngày"}
  D -->|"Không, và không tăng mạnh"| E["Dưới ngưỡng"]
  D -->|"Đủ hoặc tăng mạnh"| F["Fit: quy mô, đà tăng,<br/>hợp sản phẩm, liên hệ được"]
  F --> I["Intent: review chê khâu xưởng,<br/>dấu hiệu đổi xưởng"]
  I --> J{"Fit ≥ 65 và Intent ≥ 40?"}
  J -->|Có| N["Nóng"]
  J -->|Không| L{"Fit ≥ 60, hoặc<br/>Fit ≥ 40 và Intent ≥ 40?"}
  L -->|Có| O["Ấm"]
  L -->|Không| Q["Để sau"]
```

Shop không bán được đơn nào được xếp riêng là "Không có đơn". Phần chưa đo hiện dấu "?", không bị tính 0 điểm. Vì vậy **shop Ấm có thể là shop chưa ai đọc review**, không có nghĩa là đang cần xưởng.

### 3.3. Tool chạy ở đâu

```mermaid
flowchart LR
  W["Mở máy"] --> TS["Tác vụ Windows<br/>Radar Doi Thu"] --> SV["Máy chủ<br/>127.0.0.1:8787"]
  SV --> UI["Giao diện web"]
  SV <--> NG["Đường hầm ngrok"] <--> MU["Agent Muse"]
  SV --> AI["DeepSeek<br/>đọc phần luật chưa chắc"]
  SV --> AL["Alura API"]
```

Tắt máy là tool dừng và Agent không nộp được bài.

## 4. Tool đang tự làm gì

| Việc | Lịch | Tình trạng lần chạy gần nhất |
|---|---|---|
| Tra cứu shop trong hàng đợi | 2 phút | Bình thường, không có việc chờ |
| Giao việc cho Agent | 10 phút | Vừa tạo 1 việc đọc 6 shop mới |
| Cảnh báo lead | Mỗi giờ | Bình thường |
| AI đọc comment tìm xưởng | Mỗi giờ | Không có gì để đọc |
| Xếp lịch đo lại, đọc review | 5:15 sáng | Bình thường |
| Tự tìm shop mới | Thứ Hai | **Đang tắt** (giới hạn tuần bằng 0) |
| Cập nhật số tham khảo xưởng | Chủ nhật | Bình thường |

## 5. Dữ liệu hiện có (khách Printbelle)

| Dữ liệu | Số lượng | Ghi chú |
|---|---|---|
| Shop Etsy | 170 | Nóng 1, Ấm 39, Để sau 63, Dưới ngưỡng 65, Bán file số 2 |
| Shop có số đơn tháng gần nhất | 101/170 | Còn lại dựa vào cách ước kém chắc hơn |
| Shop có review thấp đã đọc | 14/170 | 635 review từ nguồn dữ liệu Etsy |
| Review Agent chép | 159 | **109 đang nghi tự điền** |
| Sản phẩm của seller đã đọc | 25 | |
| Xưởng trong danh bạ | 37 | |
| Sản phẩm xưởng có thông số | 14 | Từ 4 xưởng, chỉ có ornament |
| Dữ kiện có nguồn và thời điểm | 1.434 | |
| Shop có email | 5/170 | |
| Hoạt động Sales đã ghi | **0** | |
| Phản hồi Sales | **0** | |
| Xưởng đối thủ đang theo dõi | **0** | Nên trang "Khách đang bực" trống |

**Lượt tra cứu Etsy:** gói miễn phí 250 lượt/tháng, còn 17 lượt, có lại ngày 1/1. App hiện 143/300, vì trước đây có lượt dùng ngoài app không được ghi.

## 6. Mức đạt mục tiêu

Mỗi mục tiêu có 4 mốc, mỗi mốc 25%: có cách làm, đủ dữ liệu, đã kiểm chứng, Sales có kết quả thật. Đây là đánh giá thủ công.

| Mục tiêu | Mức đạt | Còn thiếu |
|---|---|---|
| Tìm seller ở đâu? | 🟡 50% | Mới có Etsy; chưa biết shop tìm ra có thành khách không |
| Quy mô đủ lớn không? | 🟡 40% | Chưa đối chiếu với số đơn thật |
| Đang gặp vấn đề gì? | 🟡 35% | Mới đọc 14 shop; chưa biết lỗi có do xưởng không |
| Khi nào muốn đổi xưởng? | 🔴 10% | Chưa có dữ liệu từ chính seller |
| Nên chào ai, chào gì? | 🔴 25% | 4 shop sẵn sàng để chào, chưa ai liên hệ |

## 7. Vấn đề và rủi ro

| Mức | Vấn đề | Nên làm |
|---|---|---|
| Cao | **Agent sắp chép review tiếp.** Việc đang chờ yêu cầu 25 review mỗi shop, trong khi lần trước có 109 review nghi tự điền | Tạm bỏ phần review khỏi việc của Agent, lấy review từ nguồn dữ liệu Etsy |
| Cao | Không có nguồn nghe seller nói | Thêm các xưởng đối thủ để theo dõi; người của mình gửi bài trong group vào |
| Cao | Chưa có phản hồi Sales nên không biết điểm đúng hay sai | Chào thử 15–20 shop |
| Vừa | Mã nguồn chưa có git, bộ kiểm thử nằm trong thư mục tạm của Windows | Đưa vào git và chuyển kiểm thử vào dự án |
| Vừa | Sao lưu nằm cùng máy với bản chính | Chép thêm một bản ra ổ khác |
| Vừa | Các cách đo số đơn có lúc lệch nhiều (PersonalizationMall: 63 và 382 đơn/ngày) | Xem nhãn "lệch" trước khi chào |
| Thấp | Ngày của review Agent chép bị lưu sớm một ngày | Sửa cùng lúc đưa bản mới lên |
| Thấp | Tìm shop chỉ lấy 25 kết quả dù 10 lượt được tới 100 | Sửa một dòng trong `leads.ts` |

**Về kiểm thử:** ngày 22/12, bảy bộ kiểm thử đạt toàn bộ. Bộ `ffm2` có 2 ca báo sai, có vẻ do ca kiểm thử đã cũ, chưa xác minh.

## 8. Việc nên làm tiếp

1. Bỏ phần chép review khỏi việc của Agent.
2. Tìm kênh liên hệ cho nhóm Nóng và Ấm, đủ 15–20 shop.
3. Thêm xưởng đối thủ để trang "Khách đang bực" có dữ liệu.
4. Chào thử trong khoảng 5–15/1/2027 và ghi mọi phản hồi vào tool.
5. Dùng phản hồi để quyết định chỉnh điểm, mở sang Shopify hay làm tiếp phần so khớp SKU.

## 9. Tài liệu liên quan

| Tài liệu | Nội dung |
|---|---|
| [lead-etsy-2026-12-22.md](lead-etsy-2026-12-22.md) | 10 shop nên xem trước và câu mở lời |
| [lead-etsy-2026-12-22.csv](lead-etsy-2026-12-22.csv) | 155 shop của đợt tìm 22/12 |
| [thiet-ke-ffm.md](thiet-ke-ffm.md) | Thiết kế ban đầu của phân hệ |
| [thiet-ke-ffm-v2.md](thiet-ke-ffm-v2.md) | Năng lực xưởng, mức nhu cầu, phản hồi Sales |
| [thiet-ke-doan-xuong-v2.md](thiet-ke-doan-xuong-v2.md) | Cách đoán xưởng seller đang dùng |
| [thiet-ke-quy-mo-da-nguon.md](thiet-ke-quy-mo-da-nguon.md) | Cách ước số đơn |
| [thiet-ke-nen-mong-ffm.md](thiet-ke-nen-mong-ffm.md) | Nền móng 5 lớp và nhật ký triển khai |
| [thiet-ke-cong-ty-seller.md](thiet-ke-cong-ty-seller.md) | Ý tưởng dùng tin tuyển dụng, đang tạm gác |
| [huong-dan-muse-invibrowser.md](huong-dan-muse-invibrowser.md) | Cách nối và vận hành Agent |

Các trang trong app (chọn khách Printbelle): `/lead`, `/khach-dang-buc`, `/xuong-doi-thu`, `/danh-ba-xuong`, `/ho-so-xuong`, `/do-chinh-xac`, `/gui-trang-etsy`.
