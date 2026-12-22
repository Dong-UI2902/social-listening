# Thiết kế: Quy mô đa nguồn, Sức sống, Gộp seller, Chỉnh theo số thật, Luật riêng

Ngày: 15/12/2026 · Module: Tìm khách FFM · Dùng chung cho mọi xưởng. Tín hiệu tuyển dụng tạm gác (xem `thiet-ke-cong-ty-seller.md`).

## 0. Vì sao

So với cách suy luận theo tín hiệu (thu nhiều dấu vết → kiểm chéo → chấm theo trọng số → chỉnh theo thực tế), logic hiện tại có các chỗ hổng:

1. **Quy mô chỉ có một nguồn** (dữ liệu Etsy trả phí). Hết lượt tra thì Fit bị bỏ trống.
2. **Lỗi**: số "ước tính" đang dùng `est_monthly`. Đây là **trung bình cả đời shop** (tổng đã bán chia số tháng mở shop). Kiểm trên 22 shop của Printbelle:
   - CaitlynMinimalist: 3.915.020 / 26.504 ≈ 148 tháng, đúng tuổi shop.
   - Shop đang giảm bị thổi phồng: CitraGraphics hiện ~230 đơn/ngày trong khi tháng trước chỉ ~5.
3. Đơn vị chấm là **shop**, trong khi seller lớn thường chạy nhiều shop.
4. Thiếu tín hiệu **sức sống** (còn bán đều không).
5. Trọng số tự đặt, **chưa chỉnh theo số thật**.
6. Xưởng **không tự thêm luật** được.

Dữ liệu thật trên 22 shop: tỉ lệ review trên tổng đã bán nằm trong khoảng 10–28% (shop hàng in), trung vị ~18%. Như vậy tốc độ ra review ước ra được số đơn.

## 1. Quy mô từ nhiều nguồn (`server/services/volume.ts`)

Mỗi cách đo trả về: đơn/ngày, khoảng (thấp–cao), độ tin, diễn giải.

| Cách đo | Cách tính | Độ tin |
|---|---|---|
| **Đo thật** | Tổng đã bán tăng giữa bản số liệu mới nhất và bản cũ nhất trong 90 ngày trước đó (cách ≥2 ngày). Nguồn: dữ liệu Etsy **hoặc Agent chép số "Sales" trên trang shop (miễn phí)** | Cao |
| **Tháng trước** | `est_last_month / 30` (nguồn dữ liệu) | Vừa |
| **Theo review** | Số review/ngày ÷ tỉ lệ review trên đơn. Số review/ngày lấy từ lần đọc review 90 ngày qua nguồn dữ liệu, hoặc từ ≥10 review mới nhất do Agent chép (khoảng ngày ≥3). Tỉ lệ lấy theo thứ tự: tỉ lệ của chính shop (tổng review ÷ tổng đã bán) → trung vị các shop hàng in trong workspace (≥3 shop) → mặc định 18%. Khoảng tính theo tứ phân vị tỉ lệ | Vừa (đọc cả cửa sổ) / Thấp (mẫu) |
| **TB cả đời** | Tổng đã bán ÷ số ngày mở shop, hoặc `est_monthly / 30` | Thấp |

- **Chọn số chính** theo thứ tự: Đo thật > Tháng trước > Theo review (cửa sổ) > Theo review (mẫu) > TB cả đời.
- **Kiểm chéo**:
  - Có ≥2 cách đo (không tính TB cả đời) lệch nhau không quá 2 lần → "khớp", độ tin tăng 1 bậc (tối đa Cao).
  - Lệch quá 2,5 lần → "lệch", độ tin hạ 1 bậc, hiện cảnh báo.
- **Hệ số chỉnh** từng cách đo lấy từ Hồ sơ xưởng (mục 4). Mặc định là 1.
- **Nếu chỉ có TB cả đời**: điểm Quy mô tối đa 40% (bậc tối thiểu), lý do ghi "chỉ biết trung bình cả đời".
- `per_day_kind` giữ như cũ (observed / estimated / unknown). Thêm các trường `volume` = { method, confidence, range, methods[], agree }.

**Agent chép số trên trang shop** (việc `shop_reviews`):
- Thêm `header_raw`: dòng đầu trang shop nguyên văn (sao, số review, "N sales", số năm trên Etsy, vị trí).
- Tool tự tách số sales và số review, rồi ghi một bản số liệu (`lead_snapshots.src = 'agent'`).
- Đọc 25 review **mới nhất** (bấm sắp xếp "Most recent"), ghi ngày như trên trang.
- Trang **Gửi trang Etsy** của Sales cũng tách số sales nếu dán trang shop.
- Cột `lead_reviews.src` ('agent' | 'data'). Review cũ có tên người viết thì coi là 'agent'.

## 2. Sức sống

| Mức | Khi nào |
|---|---|
| **Đang chạy** | Review mới nhất ≤30 ngày, hoặc đang bán ≥80% mức trung bình cả đời, hoặc đo thật > 0 |
| **Chậm lại** | Đang bán <50% mức trung bình cả đời, hoặc xu hướng 3 tháng ≤ −20%, hoặc review mới nhất cách 45–90 ngày |
| **Gần như dừng** | Đo thật = 0 trong ≥7 ngày, hoặc review mới nhất >90 ngày |
| **Chưa rõ** | Không có dấu vết nào |

- "Đang bán so với trung bình cả đời" = số chính (không tính TB cả đời) ÷ TB cả đời.
- **Điểm Đà tăng**:
  - Nếu có xu hướng 3 tháng thì giữ như cũ.
  - Nếu không có:
    - so với TB cả đời ≥1,2 → 60%;
    - ≥0,8 → 30%;
    - thấp hơn → 0.
  - Đây là tín hiệu thay thế, độ tin thấp hơn.

## 3. Gộp shop theo seller

- Bảng `lead_sellers(id, workspace_id, name, note, created_at)`, cột `lead_shops.seller_id`.
- **Gợi ý gộp** (Sales bấm xác nhận, không tự gộp), khi các shop có chung:
  - website riêng (cùng tên miền, không tính mạng xã hội);
  - tài khoản mạng xã hội (cùng host + tên);
  - tên miền email riêng (không tính gmail, yahoo…);
  - tên chủ shop có ≥2 từ, trùng nhau.
- **Chấm**: điểm Quy mô dùng **tổng đơn/ngày cả seller** nếu seller có ≥2 shop. Lý do ghi "cả seller N shop: X đơn/ngày (shop này Y)". Hạng A/B/C vẫn theo shop. Thêm trường `seller` = { id, name, shops, per_day }.
- **API**:
  - `GET /leads/sellers`, `GET /leads/sellers/suggest`;
  - `POST /leads/sellers` { name, shop_ids, seller_id? };
  - `POST /leads/shops/:id/seller` { seller_id | null };
  - `DELETE /leads/sellers/:id` (tách hết shop).

## 4. Chỉnh theo số đơn thật (Hồ sơ xưởng)

- `profile.real_volumes`: danh sách "tên shop hoặc seller, đơn/ngày thật" xưởng biết, thường là khách đang làm.
- `GET /ffm/calibration` trả về:
  - Mỗi khách có trong Lead: số thật so với từng cách đo (chưa nhân hệ số), tỉ lệ thật ÷ ước tính.
  - Mỗi cách đo (từ ≥3 khách): số khách, tỉ lệ trung vị, độ lệch thường gặp, **hệ số gợi ý** = tỉ lệ trung vị (kẹp trong 0,2–5).
  - **Trọng số gợi ý** từ phản hồi Đạt/Không đạt (cần ≥3 Đạt và ≥3 Không đạt):
    - Với mỗi nhóm điểm: độ tách = tỉ lệ điểm trung bình của shop Đạt − của shop Không đạt.
    - Trọng số mới = trọng số cũ × (1 + 2 × độ tách, kẹp 0,2–2), quy về 100.
- `POST /ffm/calibration/apply` { factors?, weights? } chỉ lưu khi xưởng bấm.

## 5. Luật riêng của xưởng

`profile.rules`: tối đa 50 luật, mỗi luật `{ id, label, field, op, value, points, kind: 'score'|'veto'|'flag', on }`.

| Field | Kiểu |
|---|---|
| per_day, seller_per_day, shops_in_seller, active_listings, reviews, rating, shop_age_years, trend_3m (%), momentum (%), pain_pct (%), fit_score, intent_score, last_review_days | số |
| volume_conf (high/medium/low/none), vitality (active/slowing/inactive/unknown), production_mode (digital/self/outsourced/unknown) | lựa chọn |
| country, supplier, text (tên, tiêu đề, ngành) | chữ |

- **Phép so**:
  - số: `>=`, `<=`, `=`, `!=`;
  - chữ: `contains`, `not_contains`, `=`, `in` (danh sách cách nhau dấu phẩy);
  - lựa chọn: `=`, `!=`, `in`.
- **Thiếu dữ liệu** (null) thì luật **không khớp**, không bị coi là sai.
- **Áp dụng** sau khi chấm gốc:
  - `score`: cộng hoặc trừ vào Fit (kẹp 0–100; Fit chưa có thì bỏ qua), rồi xếp loại lại Nóng/Ấm/Để sau. Các hạng đặc biệt giữ nguyên.
  - `veto`: hạng "Ngoài khả năng xưởng", lý do "Luật: …".
  - `flag`: gắn nhãn.
- Kết quả có thêm `rule_hits`.
- `POST /ffm/rules/test` { rules }: chấm lại toàn bộ bằng luật thử, trả số shop khớp mỗi luật và danh sách shop đổi hạng. Chưa lưu.

## 6. Giao diện

- **Lead – bảng**:
  - Ô Đơn/ngày hiện số + nhãn cách đo (đo thật / tháng trước / theo review / TB cả đời) + chấm độ tin; rê chuột xem mọi cách đo.
  - Dưới số là nhãn Sức sống.
  - Dưới tên shop là "Seller: X · N shop".
- **Lead – đầu trang**: hộp "Gợi ý gộp seller" (mỗi nhóm có lý do, nút Gộp).
- **Lead – ngăn chi tiết** (Tổng quan):
  - Bảng "Quy mô: các cách đo", kèm dòng khớp/lệch.
  - Dòng Sức sống kèm lý do.
  - Khối Seller: tổng, các shop cùng seller, gộp vào seller có sẵn hoặc mới, tách ra.
  - Nhãn luật khớp.
- **Hồ sơ xưởng**:
  - Thẻ "Luật riêng": bảng luật bật/tắt, sửa, thêm, xoá; nút "Chạy thử" hiện kết quả trước khi lưu.
  - Thẻ "Chỉnh theo số đơn thật": ô nhập, bảng so sánh, hệ số và trọng số gợi ý, nút Áp dụng.

## 7. Kiểm thử

- Trên bản sao DB:
  - các cách đo đúng với số tay (Lamoriea, CitraGraphics, PersonalizedShed);
  - Agent nộp `header_raw` → ra bản số liệu → 2 lần cách ≥2 ngày ra đo thật;
  - gợi ý gộp;
  - tổng seller vào điểm;
  - luật score/veto/flag;
  - luật thiếu dữ liệu không khớp;
  - chạy thử không lưu;
  - chỉnh theo số thật;
  - các bài kiểm cũ (ffm2, v2, fitintent, doanxuong) vẫn qua.
- Giao diện kiểm trên máy test (8790/5174).
- Triển khai khi Agent rảnh, sao lưu trước.
