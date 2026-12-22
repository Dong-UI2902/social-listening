# Thiết kế phân hệ Tìm khách FFM (bản 12/12/2026)

Phân hệ dùng chung cho **mọi xưởng fulfillment** (POD/FFM). Mỗi xưởng là một workspace, tự khai **Hồ sơ xưởng**; mọi ngưỡng, sản phẩm, đối thủ đều đọc từ hồ sơ, không gắn cứng tên khách nào. Printbelle là khách đầu tiên.

Mục tiêu bán hàng của xưởng: **tìm đúng seller Etsy đủ lớn, đang có vấn đề với xưởng hiện tại, biết họ đang dùng xưởng nào, và chăm sóc họ tới khi thành khách** — sales liên hệ tay, từng người một.

---

## 0. Nguồn dữ liệu và giới hạn (kết quả kiểm tra thực tế)

| Nguồn | Lấy được gì | Chi phí / giới hạn | Ghi chú |
|---|---|---|---|
| **Alura API** (dữ liệu Etsy) | Hồ sơ shop, tổng đã bán (đếm thật của Etsy), ước tính đơn/tháng, xu hướng 3 tháng; danh sách sản phẩm (1 lượt/25 sp); chi tiết sản phẩm: tags, materials, who_made, is_personalizable (1 lượt/sp); **review của shop, lọc được theo số sao, khoảng ngày, từ khoá** (1 lượt/25 review, kèm bảng phân bố sao của cả tập khớp); lịch sử bán theo tháng (gói Growth) | Free 100 lượt/tháng · Basic $11.99 = 2.000 · Growth $29.99 = 20.000. Shop Alura chưa từng thấy: Free 6/ngày, Basic 20/ngày | Không trả: mô tả sản phẩm, "Ships from", thời gian xử lý, Production partner |
| **Agent (Muse, trình duyệt thật)** | Trang shop/sản phẩm Etsy: mục Production partners, "Ships from", thời gian xử lý, mô tả sản phẩm; fanpage, group Facebook | Chậm, mỗi lượt vài shop; Etsy có DataDome → có thể bị chặn, gặp là dừng | Chỉ đọc. Không bấm Message/Contact |
| **Trình duyệt của tool / máy chủ** | Không dùng để đọc Etsy | — | Etsy trả 403 DataDome với trình duyệt tự động; không vượt chặn |

**Hệ quả thiết kế:** cái gì Alura có thì lấy qua Alura (ổn định, chính xác, không bị chặn); Agent chỉ làm phần Alura không có. Mọi lần gọi Alura đi qua **sổ lượt tra** có ngân sách theo tháng cho từng workspace.

---

## 1. Sơ đồ hệ thống

```mermaid
flowchart LR
  subgraph Vào
    CSV[File list của xưởng<br/>CSV / Excel / dán link]
    AUTO[Tự tìm shop<br/>theo hồ sơ + shop tương tự]
    PAIN[Khách đang bực<br/>fanpage + group FB]
  end
  subgraph Tool
    Q[Hàng đợi tra cứu<br/>lead_jobs]
    LEDGER[Sổ lượt tra<br/>ngân sách tháng]
    SHOPS[(lead_shops<br/>+ snapshots)]
    REV[(Review chê<br/>lead_reviews)]
    EVI[(Dấu vết xưởng<br/>lead_evidence)]
    DIR[(Danh bạ xưởng<br/>ffm_suppliers)]
    SCORE[Chấm điểm 100]
    GUESS[Đoán xưởng<br/>đang dùng]
    ALERT[Cảnh báo + việc hôm nay]
    CARE[(Chăm sóc<br/>lead_activities)]
  end
  ALURA[(Alura API)]
  AGENT[Agent / Muse]
  CSV --> Q
  AUTO --> Q
  PAIN -->|Thêm vào Lead| SHOPS
  Q -->|lookup 1 lượt| ALURA --> SHOPS
  LEDGER -. chặn khi hết ngân sách .- Q
  SHOPS -->|định kỳ: đo lại volume| Q
  SHOPS -->|review ≤3 sao, 90 ngày| ALURA --> REV
  SHOPS -->|việc đọc trang shop| AGENT --> EVI
  REV --> EVI
  DIR --> GUESS
  EVI --> GUESS
  SHOPS --> SCORE
  REV --> SCORE
  GUESS --> SCORE
  SCORE --> ALERT
  GUESS --> ALERT
  ALERT --> CARE
```

Luồng chính: **list vào → tra volume → lọc ngưỡng → đọc review + dấu vết → đoán xưởng → chấm điểm → sales chăm sóc**. Shop dưới ngưỡng không tốn thêm lượt tra nào sau lần đầu.

---

## 2. Từng mục: phân rã yêu cầu → cách làm → cách làm tốt hơn

### M1. Nhập danh sách lead có sẵn
**Yêu cầu suy ra**
- Xưởng có list ở nhiều dạng: Excel, CSV, Google Sheet chép ra, chỉ link, chỉ tên shop, có thêm cột người liên hệ/ghi chú/nhóm.
- Phải biết **trước khi tiêu lượt**: bao nhiêu dòng hợp lệ, bao nhiêu trùng, tốn bao nhiêu lượt, còn bao nhiêu lượt.
- List lớn (vài trăm–vài nghìn) không xong trong một lần bấm: Alura giới hạn shop mới mỗi ngày, có thể trả "đang thu thập" (202) → phải có **hàng đợi chạy nền**, thử lại sau.
- Không mất thông tin xưởng đã có (người liên hệ, ghi chú, nhóm).

**Cách làm**: bảng `lead_jobs` (mỗi dòng một shop chờ tra) + job nền mỗi 2 phút xử lý theo nhịp giới hạn của gói; nhận diện cột tự động (link/tên shop, người liên hệ, email, ghi chú, nhóm); xem trước → xác nhận → chạy.

**Tốt hơn / chính xác hơn**
- Nhận cả link sản phẩm Etsy (`/listing/…`), link rút gọn có tên shop, tên shop trần; chuẩn hoá về tên shop, gộp trùng trong file và với lead đã có (trùng thì chỉ cập nhật ghi chú, không tra lại nếu số liệu còn mới < 7 ngày).
- Thứ tự tra: dòng có thông tin liên hệ trước (sales dùng được ngay).
- Báo cáo kết quả theo dòng: đã tra / trùng / không tìm thấy / shop tắt theo dõi / chờ thử lại; xuất lại file kèm volume.

### M2. Tự cập nhật volume (số "đo thật")
**Yêu cầu suy ra**: xưởng cần **xác nhận** volume chứ không cần ước tính. Etsy công khai tổng đã bán → hai lần đo cách nhau ≥2 ngày cho số đơn/ngày thật. Phải tiết kiệm lượt.

**Cách làm**: job hằng ngày chọn shop **đủ ngưỡng hoặc đang chăm sóc**, lâu hơn N ngày (mặc định 7) chưa đo, trong ngân sách tháng; gọi lookup; lưu snapshot.

**Tốt hơn**
- Bỏ qua nếu nguồn chưa có số mới (cùng `as_of`) → không phí lượt; nguồn tự xếp hàng cập nhật.
- Đo dày hơn cho shop Nóng/Ấm (3 ngày), thưa cho Để sau (14 ngày), không đo shop Dưới ngưỡng/Không có đơn/Đã loại.
- Hiện **độ tin** của số: số ngày giữa hai lần đo; khoảng ước tính so với đo thật lệch nhiều thì đánh dấu.
- Gói Growth trở lên: lấy lịch sử bán 12 tháng (1 lượt) cho shop Nóng → thấy mùa vụ (Q4) để không hiểu nhầm đỉnh mùa.

### M3. Đoán shop đang dùng xưởng nào
**Yêu cầu suy ra**
- Trả lời: "shop này đang dùng xưởng nào / ở đâu", kèm **mức chắc chắn và bằng chứng** để sales tin và dùng khi mở lời.
- Thu hẹp nhiều tầng: nước → bang/thành phố → danh sách xưởng ở đó → xưởng cụ thể.
- Shop lớn có thể dùng nhiều xưởng.
- Xưởng nào cũng có đối thủ riêng → danh bạ phải sửa/thêm được.

**Dấu vết (theo độ mạnh)**

| Dấu vết | Nguồn | Trọng số |
|---|---|---|
| Production partner shop tự khai (tên + nơi) | Agent đọc trang About / sản phẩm | rất mạnh (gần như chắc) |
| Mô tả/bảng size chép nguyên mẫu của nền tảng POD | Agent đọc 3 sản phẩm bán chạy | mạnh |
| Tên phôi trong tiêu đề/tags/materials (Bella+Canvas 3001, Gildan 18000…) | Alura chi tiết sản phẩm | vừa |
| "Ships from" (bang/thành phố) + thời gian xử lý | Agent | vừa — thu hẹp vùng |
| Review nhắc nơi gửi ("came from China", "shipped from Texas") | Review đã lưu | yếu–vừa |
| Danh mục sản phẩm khớp catalog xưởng | Alura | yếu |

**Cách suy luận**: mỗi xưởng trong danh bạ có: tên + tên gọi khác, nước, bang/thành phố, loại sản phẩm, khoảng ngày xử lý, câu mô tả đặc trưng, tên phôi đặc trưng. Mỗi dấu vết khớp cộng điểm theo trọng số (dạng log-odds), có ô "Xưởng chưa biết"; chuẩn hoá ra %. Hiện top 3 + từng bằng chứng.

**Tốt hơn / chính xác hơn**
- **Vòng xác nhận**: sales ghi "đã xác nhận dùng xưởng X" → lưu nhãn thật, hiện "Đã xác nhận", và đo **tỉ lệ đoán đúng** của tool theo thời gian (để chỉnh trọng số).
- **Phát hiện đổi xưởng**: lần đọc sau ra xưởng khác / nơi gửi khác → cảnh báo "có thể vừa đổi xưởng" (thời điểm vàng để chen vào… hoặc vừa mất cơ hội).
- Gắn xưởng đối thủ ở "Xưởng đối thủ" với danh bạ → lời chê ở fanpage đối thủ đó nối được sang shop đang dùng nó.

### M4. Cảnh báo và tóm tắt tuần
**Yêu cầu suy ra**: sales không mở từng shop; tool phải đẩy ra **cái gì vừa thay đổi và đáng gọi**.

**Loại cảnh báo**: shop vừa lên Nóng · review chê tăng mạnh · volume tăng ≥50% · có thể vừa đổi xưởng · tới hạn gọi lại · hàng đợi tra cứu bị dừng vì hết lượt.

**Tốt hơn**: gộp theo ngày (không spam), mỗi cảnh báo mở thẳng shop; khối **"Hôm nay nên làm"** đầu trang Lead: việc quá hạn, shop mới Nóng, shop vừa đổi xưởng.

### M5. Chăm sóc lead
**Yêu cầu suy ra**: biết ai phụ trách, đã liên hệ chưa, qua kênh nào, hẹn khi nào, kết quả; có sẵn câu mở lời đúng nỗi đau.

**Cách làm**: nhật ký `lead_activities` (ghi chú, gọi, email, nhắn, gặp, đổi trạng thái), người phụ trách, ngày hẹn tiếp; AI soạn **nháp** câu mở lời từ: review chê, xưởng đang dùng, điểm mạnh của xưởng (khai trong hồ sơ). Sales tự gửi.

**Tốt hơn**: câu mở lời không trích tên người mua; nêu lợi thế đúng điểm yếu của xưởng đối thủ (ví dụ đối thủ giao chậm → nhấn thời gian giao). Lưu câu đã dùng để so tỉ lệ phản hồi theo kiểu mở lời.

### M6. Tự tìm shop mới
**Yêu cầu suy ra**: ngoài list có sẵn, xưởng muốn nguồn lead đều đặn, đúng sản phẩm, đủ lớn — trong ngân sách lượt.

**Cách làm**: job tuần: (a) tìm theo từ khoá suy từ sản phẩm trong hồ sơ + ngưỡng volume + thị trường; (b) **shop tương tự** với shop điểm cao nhất / khách hiện tại (chính xác hơn tìm từ khoá vì giống hồ sơ khách tốt). Giới hạn lượt/tuần, bỏ shop đã có.

### M7. Thêm nguồn "khách đang bực": group Facebook
**Yêu cầu suy ra**: trong group seller, **người đăng bài** là khách (hỏi xưởng mới, kể lỗi xưởng). Group không thuộc xưởng nào.

**Cách làm**: ở "Xưởng đối thủ" thêm loại nguồn **Group**: Agent đọc bài mới trong group (tác giả + link hồ sơ + nội dung + vài comment), tool phân loại nỗi đau như comment; tác giả bài hiện ở trang Khách đang bực. Tài khoản Agent phải là thành viên group — người vận hành tự vào group, Agent không tự xin vào.

### M8. Chặn dữ liệu theo phân hệ
API của phân hệ đã tắt trả 403 cho tài khoản khách; giao diện tự chuyển về trang đầu của phân hệ họ dùng. Vận hành vẫn vào được tất cả.

### M9. Hướng dẫn cho khách FFM
Trang Hướng dẫn có phần riêng cho phân hệ Tìm khách: quy trình 5 bước, ý nghĩa điểm, giới hạn (đoán ≠ chắc chắn, liên hệ tay). Tài khoản đăng nhập của khách do người vận hành tạo ở trang Thành viên.

---

## 3. Dữ liệu mới

| Bảng / cột | Dùng cho |
|---|---|
| `lead_jobs(id, workspace_id, batch_id, input, shop_name, kind[lookup/refresh/reviews], status, attempts, retry_at, error, shop_id, meta)` | M1, M2: hàng đợi tra cứu |
| `lead_batches(id, workspace_id, name, total, created_at)` | M1: một lần nhập |
| `lead_credits(workspace_id, at, kind, credits)` | Sổ lượt tra, ngân sách |
| `ffm_suppliers(id, workspace_id NULL=chung, name, aliases, country, regions, products, proc_min, proc_max, fingerprints, blanks, notes, source_url, archived)` | M3: danh bạ |
| `lead_evidence(id, shop_id, kind, value, detail, source, seen_at)` | M3: dấu vết |
| `lead_shops`: `supplier_guess` (JSON), `supplier_confirmed`, `assignee`, `next_action_at`, `last_contact_at`, `group_name` | M3, M5 |
| `lead_activities(id, shop_id, at, user, kind, text)` | M5 |
| `workspaces.ffm_profile`: thêm `budget_month`, `refresh_days`, `usp`, `auto_find` | M2, M5, M6 |

## 4. Layout

**Trang Lead**
```
[Lead]                                    còn 1.840 lượt · tháng này đã dùng 160/500  [Nhập list] [Tìm shop] [Xuất Excel]
┌ Hôm nay nên làm ─────────────────────────────────────────────────────────┐
│ 3 hẹn gọi lại quá hạn · 2 shop mới Nóng · 1 shop có thể vừa đổi xưởng   │
└──────────────────────────────────────────────────────────────────────────┘
[Nóng 4] [Ấm 12] [Để sau 30] [Dưới ngưỡng 80] · [Hạng A/B/C] · [Nhóm ▼] [Người phụ trách ▼] [Sắp xếp ▼] [Tìm…]
┌ Shop ─────────┬ Điểm ─┬ Đơn/ngày ┬ Xưởng đang dùng (đoán) ┬ Lỗi FFM ──────┬ Hẹn ──┬ Trạng thái ┐
│ ShopA  ↗      │ 82 Nóng│ 640 đo thật│ Printify · NC 70%      │ 6/80 chê ship │ 14/12 │ Đã liên hệ │
```
Ngăn chi tiết shop: 4 tab **Tổng quan** (điểm từng nhóm, volume, lịch sử đo) · **Xưởng đang dùng** (top 3 + bằng chứng, nút "Xác nhận đúng xưởng…") · **Review chê** · **Chăm sóc** (nhật ký, hẹn, người phụ trách, nút "Soạn câu mở lời").

**Nhập list** (ngăn bên): 1. Dán/tải file → 2. Xem trước (cột nhận diện, dòng hợp lệ/trùng/lỗi, ước tính lượt) → 3. Chạy nền, thanh tiến độ theo đợt nhập.

**Hồ sơ xưởng**: thêm khối **Ngân sách lượt tra/tháng**, **Đo lại volume mỗi N ngày**, **Điểm mạnh của xưởng** (cho câu mở lời), **Tự tìm shop mới** (bật/tắt, lượt/tuần).

**Danh bạ xưởng** (trang mới trong nhóm Tìm khách): bảng xưởng (tên, nơi, sản phẩm, ngày xử lý, câu đặc trưng), danh bạ chung có sẵn + xưởng khách tự thêm; tỉ lệ đoán đúng theo các shop đã xác nhận.

## 5. Thứ tự làm
1. Sổ lượt tra + hàng đợi + Nhập list (M1) + đo lại định kỳ (M2) — đúng nhu cầu "có list, cần xác nhận volume".
2. Review qua Alura (thay đọc tay của Agent, chính xác hơn) + Danh bạ + dấu vết + đoán xưởng (M3).
3. Cảnh báo, Hôm nay nên làm (M4) + Chăm sóc, câu mở lời (M5) + Tự tìm (M6).
4. Chặn theo phân hệ (M8), Group FB (M7), Hướng dẫn (M9).
