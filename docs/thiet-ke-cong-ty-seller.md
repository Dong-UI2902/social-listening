# Thiết kế: Chấm "Công ty seller" theo tín hiệu tuyển dụng

Ngày: 14/12/2026 · Module: Tìm khách FFM · Dùng chung cho mọi xưởng (không riêng Printbelle)

## 1. Vì sao làm

- Chị Tracy (Printbelle) cần biết **lead có volume lớn không**. Đo theo shop Etsy thì bị nghẽn (hết lượt tra, Amazon không có số), nên cần một cách khác.
- Đây là **cách nextclaw.vn suy luận** (tool bắt lead từ group Facebook mà Printposs đang dùng), theo lời bên đó giải thích khi anh Trịnh gọi hỏi ngày 14/12/2026:
  - Bắt 3 tín hiệu: bài tuyển dụng, tần suất đăng, manh mối xác minh (địa chỉ văn phòng ở khu xịn hay nhà lều, đuôi email, rồi lần ra website).
  - Công ty sắp chết thì không ai đi tuyển dụng → **đang tuyển = còn sống, đang lớn**.
  - Coi số lượng tuyển, mức lương, chức vụ… như **nhân khẩu học của công ty** để đánh giá lead ngon hay không.
  - Trọng số tuỳ từng bên cung cấp insight; người dùng tự **đặt luật** để tìm và chấm. Trong ảnh chụp, nextclaw có ô "Your shop's lead criteria (rules for the AI)" và chia lead thành 2 loại: HR lead (tuyển dụng) và Fulfillment lead.
- Thiết kế này lấy cùng logic đó nhưng khác nextclaw ở 4 điểm:
  - không tự quét Facebook bằng tài khoản đăng nhập;
  - chấm theo **công ty** (gộp nhiều bài, nhiều group) thay vì theo từng bài;
  - mỗi điểm kèm lý do và câu trích;
  - có vòng phản hồi và chỉnh trọng số theo khách thật. Trong ảnh, nextclaw có 339 lead/tháng nhưng tỉ lệ chốt 0% và cả phễu nằm ở bước "New", tức không biết lead nào ra đơn.
- Hiện tool đang **loại hẳn tin tuyển dụng** (`server/services/intent.ts`, luật `job`, cấp X). Thiết kế này đổi tin tuyển dụng của **công ty seller** thành tín hiệu quy mô. Tin tuyển của xưởng hay agency vẫn bị loại.

## 2. Đơn vị chấm: Công ty seller

Một công ty (hoặc team, hộ kinh doanh) bán POD trên Etsy, Amazon, TikTok Shop US, Shopify… Một công ty có thể có nhiều shop.

**Bảng `seller_companies`**

| Trường | Ghi chú |
|---|---|
| `workspace_id`, `name`, `norm_name` | `norm_name` = tên bỏ "Công ty TNHH/CP/…", bỏ dấu, chữ thường (dùng để gộp) |
| `fb_url`, `website`, `email_domain`, `tax_code`, `address`, `city` | thông tin công khai |
| `address_class` | `office` (toà văn phòng) / `home` (nhà trong ngõ) / `unknown` |
| `founded_at`, `tax_status` | từ mã số thuế (Sales nhập tay) |
| `platforms` | JSON, ví dụ `["etsy","amazon"]` |
| `score`, `size_band`, `confidence`, `grade`, `reasons` | kết quả chấm (`size_band`: S/M/L/?) |
| `status`, `note`, `created_at`, `updated_at` | |

**Bảng `hiring_posts`**: mỗi bài tuyển dụng.

- `company_id`, `source` (`fb_group` / `job_site` / `manual`), `url`, `posted_at`, `text`, `hash`.
- `wave_id`: gộp các bài trùng vào cùng một **đợt tuyển**.
- `extract` (JSON):
  - `roles[]`, mỗi vai có `role`, `count`, `salary_min`, `salary_max`, `upto`, `exp_years`;
  - `bonus_by_revenue`, `platforms[]`, `products[]`;
  - `claims[]`: số tự khai như "team 30 người", "doanh thu 2 tỷ/tháng", "500 đơn/ngày", mỗi số kèm câu trích;
  - `self_production`: tuyển thợ in hoặc thợ may → đang tự sản xuất;
  - `vendor`: bài của xưởng/agency, không phải seller.

**Liên kết**: thêm `lead_shops.company_id`. Shop Etsy nào tìm được của công ty (qua website, fanpage hoặc Sales gán tay) thì dùng số đơn Etsy cộng thêm vào điểm.

**Gộp công ty**:
- Tự gộp khi trùng tên miền email, trùng website hoặc trùng link fanpage.
- Chỉ trùng `norm_name` thì **gợi ý** gộp, Sales bấm xác nhận.

## 3. Lấy dữ liệu (không tự quét Facebook bằng tài khoản đăng nhập)

| Nguồn | Cách lấy |
|---|---|
| Bài trong group Facebook | Agent đọc group (chỉ đọc, như hiện tại). Bài bị luật `job` bắt sẽ **không vứt** mà chuyển sang hàng "Tuyển dụng" để tách công ty |
| Trang tuyển dụng công khai (TopCV, JobsGO, Glints, 123job…) | Việc Agent mới `job_sites`: tìm theo từ khoá xưởng khai ("seller etsy", "seller amazon", "designer pod"…), chép nguyên văn tin và tên công ty. Không đăng nhập, không ứng tuyển. Kiểm điều khoản từng trang trước khi bật |
| Sales dán tay | Dán link hoặc chữ tin tuyển dụng ở trang "Gửi trang" (giống bookmarklet Etsy) |
| Danh sách khách đưa | Nhập CSV/XLSX tên công ty, fanpage, website (ví dụ list của chị Tracy) |
| Xác minh tự động (rẻ, hợp lệ) | Bản ghi MX của tên miền email (tra DNS); tuổi tên miền (RDAP công khai); tải **một trang chủ** website để tìm link Etsy/Amazon |
| Xác minh tay | Mã số thuế, ngày thành lập, tình trạng (Sales tra masothue hoặc Cổng ĐKDN rồi nhập; tool không tự quét các trang này) |

**Tách thông tin từ bài**: luật (regex) chạy trước, AI chạy sau. AI phải trả **câu trích nguyên văn** cho mỗi số (giống cách `intent.ts` đang kiểm `quote_ok`). Số không có câu trích thì bỏ.

## 4. Bộ luật (xưởng tự chỉnh trong Hồ sơ xưởng)

### 4.1 Dạng một luật

```
{ id, group, label, field, op, value, points, kind: 'score' | 'veto' | 'flag', on: true }
```

- **Field** có sẵn:
  - `hiring_30d`, `hiring_90d`, `waves_90d`, `trend` (90 ngày gần so với 90 ngày trước);
  - `headcount_90d`, `role.<seller|designer|cs|ops|leader|printer>`, `salary_max`, `upto_max`, `exp_years_max`, `bonus_by_revenue`;
  - `claim.orders_day`, `claim.team_size`, `claim.revenue_month`;
  - `address_class`, `email_domain_own`, `website_ok`, `website_links_store`, `tax_active`, `years_since_founded`;
  - `platforms`, `products`, `self_production`, `repost_same_role`, `last_hiring_days`.
- **Op**: `>=`, `<=`, `=`, `in`, `contains`, `exists`.
- **Kind**:
  - `score` cộng hoặc trừ điểm;
  - `veto` loại hẳn;
  - `flag` chỉ gắn nhãn cảnh báo.

### 4.2 Bộ mặc định (điểm có thể sửa; tổng trần 100)

**A. Sức sống: đang tuyển = còn sống (trần 25)**

| Luật | Điểm |
|---|---|
| Có đợt tuyển trong 30 ngày | +15 |
| Có đợt tuyển 31–90 ngày (không có trong 30 ngày) | +8 |
| ≥3 đợt tuyển trong 90 ngày | +5 |
| Xu hướng tăng | +5 |
| Không tuyển >180 ngày | flag "có thể đã chậm lại" |
| Một vị trí đăng lại ≥4 đợt/90 ngày mà không tăng số người | −5, flag "tuyển lặp: có thể giữ người kém" |

**B. Quy mô: nhân khẩu học (trần 40)**

| Luật | Điểm |
|---|---|
| Số người cần tuyển trong 90 ngày ≥10 / 5–9 / 2–4 | +15 / +10 / +5 |
| Tuyển CS / chăm sóc khách | +8 (nhiều đơn mới cần CS) |
| Tuyển leader, trưởng nhóm, quản lý | +8 (nhiều team) |
| Tuyển seller hoặc vận hành sàn | +5 |
| Tuyển designer POD | +3 |
| Lương cứng tối đa ≥15 triệu **hoặc** thu nhập "upto" ≥30 triệu | +8 |
| Thưởng theo doanh số | +3 |
| Yêu cầu ≥2 năm kinh nghiệm | +3 |
| Tự khai số đơn/ngày, quy mô team, doanh thu | dùng thẳng để xếp hạng S/M/L, ghi "tự khai" |

**C. Xác thực: công ty thật (trần 20)**

| Luật | Điểm |
|---|---|
| Có mã số thuế, đang hoạt động | +5 |
| Thành lập ≥2 năm | +3 |
| Địa chỉ ở toà văn phòng (có chữ toà, tower, building, tầng…) | +4 |
| Địa chỉ nhà trong ngõ hoặc ngách | 0 |
| Không có địa chỉ | −3 |
| Email tên miền riêng (có MX) | +4 |
| Website hoạt động | +2 |
| Website có link shop Etsy/Amazon | +4 |

**D. Hợp với xưởng (trần 15)**

| Luật | Điểm |
|---|---|
| Nền tảng nằm trong thị trường xưởng khai (ví dụ Etsy, Amazon) | +8 |
| Sản phẩm khớp danh sách xưởng in được | +7 |
| Tự sản xuất (tuyển thợ in, thợ may, kho in) | −10, flag "tự sản xuất" |

**Veto (loại hẳn)**

- Bài của xưởng, FFM hoặc agency tuyển người (dùng lại luật vendor đã có).
- Chỉ bán nội địa (Shopee, Lazada, TikTok Shop VN) **khi xưởng chỉ nhận thị trường quốc tế**. Đúng yêu cầu chị Tracy "không quan tâm seller nội địa".
- Dấu hiệu lừa đảo: đòi phí, chỉ liên lạc qua Telegram, "việc online tại nhà" không có công ty.
- Khớp từ khoá "không nhận" trong Hồ sơ xưởng.

### 4.3 Kết quả

- **Điểm 0–100** và **quy mô ước tính**:
  - **L**: tự khai ≥ ngưỡng lớn, **hoặc** tuyển ≥10 người/90 ngày có leader/CS;
  - **M** và **S**: theo ngưỡng giữa và nhỏ trong Hồ sơ xưởng;
  - **?**: thiếu dữ liệu.
- **Độ tin** = số nhóm A–D đã có dữ liệu trên 4. Thiếu thì ghi "chưa rõ" (không tính 0, giữ nguyên tắc "Unknown không phải 0").
- Mỗi điểm cộng hoặc trừ đều kèm **lý do và câu trích** từ bài hoặc nguồn.

## 5. "Luật tìm": bộ lọc lưu sẵn kèm báo

- Xưởng lưu điều kiện tìm bằng cùng dạng luật ở mục 4.1.
- Ví dụ: "Tuyển ≥3 seller Etsy/Amazon trong 30 ngày, lương ≥15 triệu, ở Hà Nội hoặc HCM, không tự sản xuất".
- Khi có công ty mới khớp (sau mỗi lượt Agent đọc), tool gửi cảnh báo `company_match` vào mục Cảnh báo.
- Mỗi bộ lọc hiện: số công ty khớp, số mới trong 7 ngày, tỉ lệ Đạt/Không đạt theo phản hồi.

## 6. Chỉnh trọng số theo dữ liệu thật của xưởng

- Hồ sơ xưởng đã có ô "khách hiện tại". Xưởng nhập thêm **số đơn/ngày thật** của 20–30 khách đang có.
- Tool chấm các khách đó bằng bộ luật hiện tại, rồi hiện:
  - luật nào tách được khách lớn với khách nhỏ;
  - luật nào không có tác dụng;
  - gợi ý điểm mới.
- Xưởng bấm "Áp dụng" mới đổi.
- Dùng tiếp phản hồi Đạt/Không đạt (`lead_feedback`, ref_type `company`) và trang Độ chính xác.

## 7. Giao diện

- **Trang mới "Công ty seller"** (`/cong-ty-seller`, module FFM).
  - Bảng gồm: tên, quy mô S/M/L/?, điểm, độ tin, đang tuyển (30 ngày), số người cần tuyển, lương cao nhất, nền tảng, dấu xác thực (MST ✓, email ✓, văn phòng ✓, web ✓), nguồn, trạng thái chăm sóc.
  - Lọc theo bộ lọc đã lưu.
- **Ngăn chi tiết** của một công ty:
  - Dòng thời gian các đợt tuyển (đã gộp bài trùng, bấm mở bài gốc).
  - Bảng tín hiệu A–D: từng luật khớp, số điểm, câu trích.
  - Danh sách xác thực: ô nhập mã số thuế, ngày thành lập, địa chỉ; nút "Kiểm email/web".
  - Shop Etsy đã liên kết (kèm volume), nút "Gắn shop".
  - Phản hồi Đạt/Không đạt, ghi chú, bước chăm sóc.
- **Hồ sơ xưởng**: thêm thẻ "Luật chấm công ty" và "Luật tìm".
  - Bảng luật có công tắc bật/tắt và ô sửa điểm, nút "Thêm luật" (chọn field, op, value).
  - Nút "Chạy thử" hiện bao nhiêu công ty đổi hạng trước khi lưu.
- **Trang Gửi trang**: nhận thêm tin tuyển dụng (dán link hoặc chữ) → tách công ty → xem trước → lưu.
- **Ẩn tên nhà cung cấp** (AI, Agent) với khách như quy tắc hiện tại.

## 8. Thứ tự làm

1. DB: bảng `seller_companies`, `hiring_posts`, cột `lead_shops.company_id`; tách thông tin bằng luật, gộp đợt tuyển, gộp công ty.
2. Bộ luật và chấm điểm (`server/services/companies.ts`) kèm bộ mặc định; đổi luật `job` trong `intent.ts` để chuyển bài tuyển dụng sang hàng mới.
3. Trang Công ty seller, ngăn chi tiết, nhập tay hoặc CSV, xác minh email/web.
4. Luật tìm và cảnh báo; thẻ luật trong Hồ sơ xưởng, có chạy thử.
5. AI tách thông tin kèm câu trích; việc Agent `job_sites`.
6. Chỉnh trọng số theo khách thật.
7. Kiểm thử trên bản sao DB, rồi mới triển khai.

## 9. Rủi ro và giới hạn

- **Tuyển dụng là tín hiệu "còn sống, đang lớn", không phải số đơn.** Tool ra **hạng quy mô ước tính**, không ra số đơn/ngày. Muốn ra số thì cần bước 6 (dữ liệu khách thật) hoặc shop Etsy liên kết.
- Công ty lớn ổn định có thể ít đăng tuyển. Vì vậy "không tuyển" chỉ gắn cờ, không trừ điểm.
- Tin tuyển có thể phóng đại (lương "upto"). Vì vậy số tự khai được ghi rõ "tự khai".
- Trang tuyển dụng: kiểm điều khoản từng trang. Chỉ đọc công khai, không đăng nhập, tần suất thấp.
- Không lưu số điện thoại cá nhân của người đăng. Chỉ lưu tên công ty, fanpage, website và tên miền email.
