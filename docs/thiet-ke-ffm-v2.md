# Thiết kế FFM v2: Năng lực xưởng, Intent P1–P4, Phản hồi Sales (12/12/2026)

Nối tiếp `thiet-ke-ffm.md` (M1–M9). Logic học từ: Lead Signal Listener, Intent Score, Subscope (MIT), OctoSift (AGPL, chỉ lấy ý, tự viết code); dịch vụ 3PL (Fulfill.com, FulfilQ, 3PL Hub, Fulfilment.com); danh bạ POD (PODVerdict, PrintOnDemandDirectory, PODSellers…).

Nguyên tắc giữ nguyên: tool không tự nhắn tin; Agent chỉ đọc; không hoàn tiền theo lead (tool là phần mềm, không bán lead); minh bạch độ chính xác thay cho cam kết.

## 1. Sơ đồ

```
            ┌──────────── Hồ sơ xưởng (mỗi khách) ────────────┐
            │ sản phẩm · thị trường · volume · trọng số        │
            │ + NĂNG LỰC: phương pháp in, gửi từ, ngày xử lý,   │
            │   ngày giao, nỗi đau giải quyết được, không nhận, │
            │   lọc cứng (sản phẩm / thị trường)               │
            └───────┬───────────────────────────┬──────────────┘
                    │                           │
   Shop Etsy ──► scoreLead (Fit/Intent) ◄── chỉ cộng Intent cho nỗi đau xưởng giải quyết được
                    │  lọc cứng → hạng "Ngoài khả năng xưởng"
                    ▼
               Trang Lead ── Sales: Đạt / Không đạt + lý do ──┐
                                                              │
 Comment dưới bài đối thủ ─┐                                  ▼
 Bài trong group FB ───────┼─► Tầng 1: luật (miễn phí)     lead_feedback ──► Trang Độ chính xác
   (+ tên người đăng)      │    điểm có dấu ±, trần nhóm,      │              (theo nguồn, luật, mức P,
                           │    luật loại không trần,          │               lý do, ma trận nhầm lẫn)
                           │    chống trùng đăng chéo          │
                           ├─► Tầng 2: AI (chỉ vùng lưng chừng)│
                           │    trích câu nguyên văn → kiểm,   ◄┘ ví dụ Đạt/Không đạt đưa vào prompt
                           │    sai thì −20; lỗi thì dùng luật
                           ▼
                Trang Khách đang bực: P1 Đang tìm xưởng · P2 Đang tính đổi · P3 Đang gặp lỗi · P4 Nhắc chung · Đã loại
                điểm hiện tại = điểm × độ mới × trọng số nguồn (học từ phản hồi)

 Danh bạ xưởng: + nguồn & ngày kiểm từng thông tin (tự công bố / quan sát), + ngày giao,
                + số liệu tham khảo PrintOnDemandDirectory (CC BY 4.0, ghi nguồn), + ~17 xưởng mới (TQ, EU, Mỹ)
```

## 2. Danh bạ xưởng v2

| Hạng mục | Cách làm |
|---|---|
| Xưởng mới | MerchOne, Printed Mint, Inkthreadable, Teemill, Podbase, Subliminator, PODpartner, TPOP, JetPrint, InkedJoy, Yoycol, Printdoors, PrintKK, Tapstitch, BurgerPrints, Interestprint, Printbelle. Ghi rõ "chưa kiểm chứng" khi chỉ có 1 nguồn. |
| Sửa vị trí | ShineOn: Lutz FL, xưởng EU đã đóng. Gearment: thêm TP.HCM. District Photo: MD, PA, AZ. Merchize: xử lý 4–7 ngày từ VN. Teelaunch: thêm Sparks NV. Dreamship: CA + đối tác TQ/VN. |
| Nguồn & ngày kiểm | Cột mới `facts` (JSON: trường, giá trị, loại `stated`/`observed`, nguồn, link, ngày kiểm) và `checked_at`. Trang hiện ngày kiểm, bấm xem từng nguồn. |
| Ngày giao | `ship_min`, `ship_max`: xưởng châu Á giao 7–12 ngày; dùng để nhắc khi xưởng chào shop đang bị chê giao chậm. |
| Số liệu tham khảo | Nút "Cập nhật số liệu tham khảo" (Vận hành) + tác vụ hằng tuần: đọc `printondemanddirectory.com/api/suppliers.json` (CC BY 4.0), khớp theo tên/tên khác, lưu `ref_stats` (điểm Trustpilot, số sản phẩm, giá thấp nhất/trung vị, ngày). Trang ghi nguồn bắt buộc. Không lấy dữ liệu tự động từ PrintOnDemandBusiness, PODatlas, PODSellers (điều khoản không cho phép). |

## 3. Năng lực xưởng (Hồ sơ xưởng)

Trường mới trong `ffm_profile`:

| Trường | Ý nghĩa | Dùng ở đâu |
|---|---|---|
| `methods` | DTG, DTF, sublimation, thêu, UV, khắc laser, in lụa | Prompt AI, câu mở lời |
| `ship_from` | Mã nước xưởng gửi hàng | Prompt AI, nhắc khi lệch |
| `proc_days`, `ship_days` | Xử lý / giao tới khách (ngày, 0 = chưa khai) | Prompt AI, nhắc khi chào shop bị chê giao chậm |
| `solves` | Nỗi đau xưởng giải quyết được: giao nhanh, in đẹp, đúng hàng, đóng gói kỹ, tracking, support/hoàn tiền, giá, đủ phôi. Trống = coi như tất cả | **Ghép 2 chiều**: Intent của shop và điểm comment chỉ cộng cho nỗi đau trong danh sách này |
| `exclude` | Từ khoá "không nhận" (mỗi dòng một từ) | Lọc cứng shop (tên/tiêu đề/ngành) và comment |
| `hard_products`, `hard_markets` | Bật = shop không bán sản phẩm xưởng in được / ngoài thị trường bị loại hẳn | Hạng mới **Ngoài khả năng xưởng** |

Theo 3PL Hub: tiêu chí chia **lọc cứng** (loại) và **chỉ cộng điểm** (giữ lead). Mặc định tắt lọc cứng để không mất lead.

## 4. Intent P1–P4 cho comment và bài trong group

**Nguồn:** comment dưới bài của fanpage xưởng đối thủ (như cũ) + **bài đăng trong group Facebook** (mới; Agent ghi thêm tên và link người đăng bài, chỉ đọc).

**Tầng 1, luật** (`server/services/intent.ts`, chạy trên chữ đã bỏ dấu, tính lại mỗi lần xem nên đổi luật là chấm lại ngay, trạng thái lead không đổi):

| Nhóm | Ví dụ | Điểm | Trần |
|---|---|---|---|
| Tìm xưởng (P1) | tìm xưởng, xin review xưởng, xin báo giá, looking for a supplier, any reliable POD | +40 | 45 |
| Đổi xưởng (P2) | đổi xưởng, chuyển sang bên, alternative to, switching from, fed up with, X vs Y | +30 | 35 |
| Nỗi đau (P3) | 6 nhóm sẵn có: ship chậm, tracking, lỗi in, support, giá, hết phôi | +15 mỗi nhóm (0 nếu xưởng không giải quyết được) | 30 |
| Bối cảnh seller | shop em, Etsy/Amazon/TikTok Shop, "200 đơn/ngày" | +5 | 10 |
| Gấp | gấp, asap, urgent | +10 | 10 |
| Câu hỏi | "?" | +5 | 5 |
| **Loại** (không trần) | quảng cáo của xưởng (bên em nhận fulfill, inbox báo giá, số Zalo, we print, our factory), tuyển dụng, không cần/đã tìm được, khen xưởng | −15 đến −45 | không |

Mức: có luật quảng cáo/tuyển dụng → **Đã loại**; còn lại P1 nếu khớp Tìm xưởng, P2 nếu Đổi xưởng, P3 nếu có nỗi đau (hoặc AI gắn "phàn nàn"), không thì P4. Lý do hiện kèm dấu: `+40 đang tìm xưởng · +15 ship chậm · −30 bài quảng cáo của xưởng`.

**Chống trùng:** dấu vân tay 200 ký tự đầu (bỏ dấu, gộp khoảng trắng). Bài đăng chéo nhiều group hiện một dòng, ghi "đăng ở N nơi".

**Điểm hiện tại** = điểm × độ mới (≤1 ngày 1; ≤3 ngày 0,9; ≤7 ngày 0,75; ≤30 ngày 0,6; cũ hơn 0,5) × trọng số nguồn.

**Tầng 2, AI** (tác vụ mỗi giờ, tối đa 120 mục/ngày/khách, 10 mục mỗi lần gọi): chỉ mục điểm luật 15–64 hoặc AI gắn phàn nàn, chưa bị loại. AI nhận: năng lực xưởng (kể cả "không nhận", "không giải quyết được"), lý do của luật, 20 ghi chú gần nhất của Sales + 5 ví dụ Đạt + 5 Không đạt. Trả JSON: mức, giai đoạn mua (mới than phiền / đang cân nhắc / đang so sánh / sẵn sàng đổi), hợp xưởng (rõ / một phần / không), điểm, câu trích nguyên văn, lý do. Quy tắc "không chắc thì chọn mức thấp hơn". Câu trích không có thật trong bài → −20 và ghi "AI trích sai". AI lỗi → giữ kết quả luật. Luật loại thì AI không nâng lại được. Nội dung bài được rào là dữ liệu, không phải lệnh.

## 5. Phản hồi Sales và Độ chính xác

- Bảng `lead_feedback` (ref: shop / comment / post; Đạt / Không đạt; lý do; ghi chú; người; lúc; nguồn; mức P và luật khớp lúc chấm; bản sao chữ).
- **Comment/bài:** nút Đạt / Không đạt trên từng dòng. Lý do Không đạt: bài quảng cáo của xưởng, không phải seller, không cần xưởng, hiểu nhầm nỗi đau, trùng, xưởng không giải quyết được, khác.
- **Shop:** đổi trạng thái sang Không đạt thì chọn lý do (quá nhỏ, sai sản phẩm, tự sản xuất, hài lòng xưởng hiện tại, không liên hệ được, bán file số, shop ngừng bán, khác); Đủ chuẩn / Đã liên hệ / Thành khách tính là Đạt.
- **Trọng số nguồn** = 1 + 0,15 × Đạt − 0,20 × Không đạt, kẹp 0,1–2,0 (không đạt phạt nặng hơn).
- **Trang Độ chính xác** (`/do-chinh-xac`): tỉ lệ đạt tổng; theo nguồn (kèm trọng số); theo luật; theo mức P (luật và AI); lý do không đạt hay gặp; ma trận nhầm lẫn của bộ chấm trên các mục Sales đã chấm (gợi ý gọi = P1–P3); "Tool đã lọc 30 ngày" theo lý do; độ chính xác đoán xưởng.

## 6. Dữ liệu mới

| Bảng / cột | Nội dung |
|---|---|
| `ffm_suppliers.ship_min, ship_max, facts, checked_at, ref_stats` | Danh bạ v2 |
| `posts.author, posts.author_url` | Người đăng bài trong group |
| `lead_shops.post_id` | Lead tạo từ bài group |
| `intent_ai(workspace_id, ref_type, ref_id, level, stage, fit, score, quote, quote_ok, reason, at, error)` | Kết quả AI tầng 2 |
| `lead_feedback(...)` | Phản hồi Sales |

## 7. Giao diện

- **Hồ sơ xưởng:** thêm khung "Năng lực xưởng" (phương pháp in, gửi hàng từ, ngày xử lý, ngày giao, nỗi đau giải quyết được, không nhận, 2 ô lọc cứng).
- **Khách đang bực:** hàng tab P1/P2/P3/P4/Đã loại có số đếm; khung "Tool đã lọc"; cột Mức (P + điểm hiện tại), lý do có dấu ±, dòng AI (giai đoạn, hợp xưởng, câu trích), "đăng ở N nơi", nút Thêm vào Lead + Đạt/Không đạt; chuyển sắp theo điểm / mới nhất.
- **Lead:** hạng "Ngoài khả năng xưởng"; chọn lý do khi đánh Không đạt.
- **Danh bạ xưởng:** cột Đánh giá tham khảo (★, giá từ), cột Ngày kiểm (bấm xem nguồn), ô ngày giao; ghi nguồn PrintOnDemandDirectory.
- **Menu FFM:** thêm "Độ chính xác".

## 8. Thứ tự làm và kiểm tra

1. Danh bạ v2 → 2. Năng lực xưởng + ghép 2 chiều → 3. Intent P1–P4 + group posts → 4. Phản hồi + Độ chính xác.
Kiểm tra trên bản sao DB: bộ câu mẫu tiếng Việt/Anh (tìm xưởng, đổi xưởng, quảng cáo, tuyển dụng, đăng chéo), lọc cứng, trọng số nguồn, AI trích sai bị trừ; giao diện qua vite thử. Triển khai khi Agent rảnh, sao lưu trước.
