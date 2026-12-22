# Thiết kế nền móng FFM: 5 lớp, bằng chứng và vòng tìm tiếp

**Ngày:** 21/12/2026  
**Trạng thái:** đã duyệt 4 điểm mục 17 (21/12). Đang triển khai P0. Bản sửa theo 9 điểm góp ý ngày 21/12 đã được đưa thẳng vào các mục bên dưới; danh sách thay đổi ở mục 18.  
**Đầu vào:**
- Hai bản research: `FFM_Social_Listening_Tong_hop.md` và `..._Bo_sung_Shopify_Evidence_Engine.md`.
- Bản góp ý `FFM_Gop_y_bo_sung_kien_truc_5_lop_cho_Claude.md`.
- Code và database thật, đọc ngày 21/12.

**Quy ước:**
- Số liệu ghi **[thật]** là số đọc từ database bản chạy ngày 21/12.
- Số liệu ghi **[minh họa]** là ví dụ giả định.
- Không có dòng nào khác được bịa.

---

## 0. Tóm tắt một trang

**Mục tiêu.** Khi mở một shop, người dùng thấy ngay 4 điều:
1. Tool **biết gì**: dữ kiện, nguồn, thời điểm.
2. Tool **suy ra gì**: nhận định, độ tin, phản chứng.
3. **Còn thiếu gì.**
4. **Lần tìm tiếp theo có thể đổi quyết định nào.**

Nếu kết quả vẫn là "chưa rõ xưởng", tool phải nói đúng điều cần xác minh và vì sao việc đó đáng làm trước.

**Năm lớp:**

| Lớp | Câu hỏi | Ai làm | Bảng chính (mới hoặc dùng lại) |
|---|---|---|---|
| 1. Thực thể | Đang nói về ai, shop nào, sản phẩm nào? | Code | `lead_shops`, `lead_sellers` (có) · `lead_listings`, `lead_variants`, `lead_links`, `ffm_supplier_products` (mới) |
| 2. Quan sát | Ghi nhận được gì, ở đâu, lúc nào? | Code (DeepSeek chỉ trích) | `lead_obs`, `lead_reads` (mới) · `lead_pages`, `lead_reviews` (giữ làm kho văn bản gốc) |
| 3. Suy luận | Giả thuyết nào giải thích được dữ liệu? Điều gì đi ngược lại? | **Code theo luật** | `lead_hypotheses` (mới) · `volume.ts`, `intent.ts` (có) |
| 4. Quyết định | Sales làm gì? Nên tìm thêm gì? | Code | `lead_actions` (tính, không lưu) · `lead_research` (mới) |
| 5. Phản hồi | Điều gì đúng, sai, chưa thể xác minh? | Người | `lead_feedback` (có, mở rộng) |

**Bốn nguyên tắc bất di bất dịch:**
1. **Chỉ thêm, không ghi đè.** Mọi dữ kiện là một dòng quan sát có nguồn và thời điểm. Đính chính thì thêm dòng mới trỏ về dòng cũ.
2. **Lần đọc thất bại khác "giá trị bằng 0".** Lỗi đọc được ghi riêng và không bao giờ tạo ra dữ kiện.
3. **DeepSeek chỉ trích dữ kiện và gợi ý.** Code kiểm tra câu trích, chấm điểm và quyết định. Chỉ người mới được đánh dấu "đã xác minh".
4. **Mỗi lần tìm thêm có câu hỏi cụ thể, có điều kiện dừng do code thực thi.**

**Thứ tự làm (P0):**
1. Khung dữ liệu.
2. Nạp thông số xưởng, làm song song với bước 1.
3. Trích dữ kiện và so khớp theo listing.
4. Lớp quyết định.
5. Sinh việc tìm tiếp.
6. Giao diện.

P1 là Shopify (10 store), quảng cáo và Reddit. P2 là TikTok, ảnh, biến động đồng thời, tìm ngược xưởng, cấu trúc giá.

**Phát hiện khi rà dữ liệu thật** (ảnh hưởng thiết kế, xem mục 2):
- Trong 22 shop **không có listing ceramic ornament nào** được chép mô tả. Listing ornament duy nhất là **acrylic** của PersonalizationMall. Phần mô phỏng ở mục 11 dùng listing thật này và dừng đúng chỗ dữ liệu dừng.
- Báo cáo trước của mình nói "Agent chưa chép review nào của 5 shop đủ chuẩn". **Câu đó sai.**
  - Đợt đọc ngày 12/12 đã chép 39–40 review cho 4 shop: PersonalizationMall, A1GraphicsLtd, NewMoonBeginnings, YourWeddingPlace.
  - Nhưng 40 review mới nhất của một shop khoảng 300 đơn/ngày **chỉ phủ 1–4 ngày**: của PersonalizationMall đều đề ngày 10/12.
  - Vấn đề thật là **mẫu review quá ngắn để bắt lời chê**, không phải không có review (mục 5.4).

---

## 1. Hiện trạng và phần tận dụng

### 1.1. Code đang có

| Phần | File | Làm gì | Tận dụng thế nào |
|---|---|---|---|
| Ước số đơn | `server/services/volume.ts` | 4 cách đo (mục 1.3), kiểm chéo, độ tin cao/vừa/thấp, sức sống | Giữ nguyên công thức; đổi đầu vào sang đọc `lead_obs` |
| Chấm Fit/Intent | `server/services/ffm.ts` (`scoreLead`, `baseGrade`) | Fit (quy mô, đà tăng, hợp xưởng, liên hệ) và Intent (pain review, dấu hiệu đổi xưởng) | Giữ hai trục riêng; tách "liên hệ" ra thành nhãn Contactability; thêm Confidence/Coverage |
| Đoán xưởng | `server/services/ffmSupplier.ts` | Theo shop và nhóm sản phẩm; bằng chứng: nơi gửi, ngày giao, câu catalog, đối tác tự khai | Giữ làm **bộ luật cấp shop**; thêm bộ so khớp cấp listing (mục 5) |
| Ý định bài đăng | `server/services/intent.ts` | P1–P4 theo luật; DeepSeek duyệt kèm câu trích kiểm chứng | Đưa kết quả thành quan sát `intent.*` |
| Gộp seller | `server/services/sellers.ts` | Gợi ý theo website, MXH, email riêng, tên chủ 2 chữ trở lên; Sales duyệt | Chuyển quan hệ sang `lead_links` (có bằng chứng, hoàn tác được) |
| Luật riêng, chỉnh theo số thật | `leadRules.ts`, `calibration.ts` | Luật cộng/trừ/loại/nhãn; gợi ý hệ số | Giữ; luật đọc thêm các trường mới |
| Hàng đợi Agent | `server/services/museTasks.ts` (`shop_reviews`) | Agent đọc trang shop, 4 listing, review; chép nguyên văn | Thêm loại việc `research` (câu hỏi cụ thể) |
| AI | `server/services/llm.ts` | Endpoint tương thích OpenAI; đang cấu hình model DeepSeek flash | Dùng `llmJson` cho trích dữ kiện |

### 1.2. Database: các bảng FFM và số dòng [thật]

| Bảng | Số dòng | Nội dung | Vai trò mới |
|---|---:|---|---|
| `lead_shops` | 22 (ws 3) | Shop + số liệu mới nhất + `supplier_guess` (JSON) | Thực thể "cửa hàng". Các cột số liệu thành **bộ đệm hiển thị**, nguồn thật là `lead_obs` |
| `lead_snapshots` | 22 | Mỗi shop 1 lần đo, mới nhất 10/12 | Chép sang `lead_obs` (`sales_total`, `review_count`) |
| `lead_reviews` | 235 | Review: 159 do Agent chép, 76 từ nguồn dữ liệu | **Giữ** làm kho văn bản; nhãn pain thành quan sát |
| `lead_review_runs` | 8 | Mỗi lần đọc review: số review, số chê, khung ngày | Chép sang `lead_obs` (`review_window`) |
| `lead_evidence` | 56 | ships_from 10, delivery 15, description 25, processing 2, partner 1, shop_location 3 | Chép sang `lead_obs`; description sinh `lead_listings` |
| `lead_pages` | 20 | Văn bản gốc Agent/Sales chép | **Giữ** làm kho văn bản gốc (nguồn để kiểm câu trích) |
| `ffm_suppliers` | 37 | Danh bạ xưởng | Thực thể "nhà cung cấp"; dữ kiện chi tiết chuyển sang `lead_obs` theo `supplier_product` |
| `lead_feedback` | 0 | Đạt / Không đạt | Mở rộng thành 3 loại phản hồi (mục 8) |
| `lead_sellers` | 0 | Seller đã gộp | Giữ; quan hệ seller–shop ghi thêm vào `lead_links` |

**Độ đầy đủ danh bạ xưởng [thật]:**
- Khu vực: 37/37. Số ngày sản xuất: 18/37.
- Câu catalog: **3/37**. Mã phôi: **2/37** (chỉ áo).
- **Thông số ornament: 0/6** xưởng có làm ornament.

**Kết quả đoán xưởng [thật]:** đã đoán cho 8 shop, 0 shop được xác nhận xưởng thật.

**Về con số "20%":** đó là **điểm khớp theo quy tắc** của ứng viên đứng đầu, thường 10–22%. Nó **không phải độ chính xác**.
- Giao diện mới sẽ ghi "điểm khớp theo quy tắc", kèm "so được n/N trường".
- Không dùng chữ "độ chính xác" cho tới khi có nhãn xác nhận.

### 1.3. Công thức volume hiện có (giữ nguyên khi chuyển)

Thứ tự ưu tiên khi chọn số dùng để chấm:

| # | Cách | Công thức | Độ tin mặc định |
|---|---|---|---|
| 1 | Đo thật | (sales lần sau − sales lần trước) ÷ số ngày; hai lần đo cách nhau ≥ 2 ngày, lần trước trong 90 ngày | cao |
| 2 | Tháng trước | `est_last_month` ÷ 30 × hệ số | vừa |
| 3 | Theo review | review/ngày ÷ tỉ lệ review trên đơn (trung vị các shop vật lý, mặc định 0,18) × hệ số | vừa (khung 90 ngày) hoặc thấp (mẫu Agent) |
| 4 | TB cả đời | `sales_lifetime` ÷ số ngày từ khi mở shop | thấp; điểm Quy mô tối đa 40% |

- Kiểm chéo: hai cách lệch nhau không quá 2 lần thì độ tin +1. Lệch trên 2,5 lần thì độ tin −1 và có ghi chú.
- Khi chuyển sang `lead_obs`, mỗi số được tính sẽ ghi lại **ID các quan sát đầu vào** để truy ngược.

---

## 2. Kiến trúc tổng thể và vòng lặp

```mermaid
flowchart TD
  subgraph Nguon["Nguồn (chỉ đọc)"]
    AG["Agent đọc trang"]
    SA["Sales gửi trang"]
    DS["Nguồn dữ liệu Etsy trả phí"]
    CT["Catalog xưởng công khai"]
  end
  Nguon --> RD["lead_reads: ghi mọi lần đọc, kể cả thất bại"]
  RD -->|ok| PG["lead_pages / lead_reviews: văn bản gốc"]
  PG --> EX["Trích dữ kiện: luật cố định + DeepSeek"]
  EX --> VF["Code kiểm câu trích, phủ định, đơn vị, phạm vi"]
  VF --> OB["lead_obs: quan sát (chỉ thêm)"]
  OB --> INF["Suy luận bằng code: volume, sức sống, intent, so khớp xưởng"]
  INF --> HY["lead_hypotheses: nhận định + ủng hộ + phản chứng + còn thiếu"]
  HY --> DEC["Quyết định: Fit, Intent, Confidence, Coverage, Contactability → hành động"]
  DEC --> CARD["Thẻ cơ hội / Watchlist"]
  DEC --> RS["lead_research: câu hỏi cụ thể, chống trùng, điều kiện dừng"]
  RS --> AG
  CARD --> FB["Phản hồi: sự thật / cơ hội / kết quả"]
  FB -->|xác nhận| OB
```

**Vòng lặp chạy được ở quy mô nhỏ.** Ví dụ:
1. Agent tìm đường kính.
2. Code kiểm câu trích.
3. Tính lại ứng viên.
4. **Dừng** nếu không còn câu hỏi nào có thể đổi quyết định.

Không có việc "cứ tìm đến khi biết xưởng".

**Tách tenant.** Mọi bảng mới có `workspace_id` và mọi truy vấn lọc theo `ws()` như hiện nay. Danh bạ xưởng vẫn theo từng workspace (`ffm_suppliers.workspace_id` đã có), nên thông số xưởng của khách A không lộ sang khách B.

---

## 3. Lớp 1: Thực thể và quan hệ

### 3.1. Sơ đồ

```mermaid
flowchart TD
  S["Seller / doanh nghiệp (lead_sellers)"] -->|vận hành| SH["Cửa hàng (lead_shops, có platform)"]
  SH --> L["Listing (lead_listings)"]
  L --> V["Variant / SKU (lead_variants)"]
  V -.->|"ứng viên, theo thời điểm"| SP["Sản phẩm phôi của nhà cung cấp (ffm_supplier_products)"]
  SP --> SU["Nhà cung cấp (ffm_suppliers: network / factory)"]
  SU -.->|"điều phối đơn tới"| SU2["Nhà in / nhà máy (ffm_suppliers)"]
  L -.->|"cùng sản phẩm, nếu đã xác minh"| L2["Listing ở sàn khác"]
```

**Chưa tạo bảng "Brand" riêng.** Một brand có nhiều shop được biểu diễn bằng quan hệ `member_of` (shop → seller) trong `lead_links`. Khi cần (nhiều brand dưới một seller) thì thêm loại thực thể `brand`, không phải đổi cấu trúc.

### 3.2. Bảng mới

**`lead_listings`**
- `id`, `workspace_id`, `shop_id`, `platform`, `ext_id` (mã listing trên sàn)
- `url`, `title`, `product_type` (khóa nhóm hàng của Hồ sơ xưởng: ornament, drinkware…), `shape_hint`
- `first_seen`, `last_seen`, `status` (`active` | `gone_unverified` | `gone_verified`)
- Khóa duy nhất: `(workspace_id, platform, ext_id)`.
- Listing biến mất chỉ chuyển sang `gone_unverified`. Phải có lần đọc xác nhận mới thành `gone_verified` (mục 4.5).

**`lead_variants`** (chuẩn bị sẵn; Etsy hiện ít khi chép được biến thể)
- `id`, `listing_id`, `ext_id`, `title`, `options` (JSON), `sku`, `first_seen`, `last_seen`.

**`ffm_supplier_products`**: một dòng là một phôi hoặc sản phẩm của nhà cung cấp.
- `id`, `workspace_id`, `supplier_id`, `product_type`, `name`, `ext_code` (ví dụ mã phôi)
- `catalog_url`, `catalog_seen_at` (phiên bản catalog), `status`
- Thông số **không** nằm trong bảng này. Mỗi thông số là một dòng `lead_obs` gắn `entity_type = 'supplier_product'`, nên có nguồn, ngày và lịch sử như mọi dữ kiện khác.

**`lead_links`**: mọi quan hệ có bằng chứng.

| Cột | Ý nghĩa |
|---|---|
| `a_type`, `a_id`, `rel`, `b_type`, `b_id` | Hai đầu và loại quan hệ: `member_of` (shop→seller, mỗi shop một seller đang hiệu lực), `uses` (listing→supplier), `routes_to` (network→nhà in), `same_blank` (listing↔listing), `same_product` (listing↔listing khác sàn) |
| `scope` | Phạm vi: nhóm hàng, SKU, thị trường |
| `status` | `suggested` / `inferred` / `confirmed` / `rejected` / `superseded` |
| `evidence_obs` | Danh sách ID quan sát làm căn cứ |
| `observed_at`, `valid_from`, `valid_to` | Ngày quan sát; thời hạn hiệu lực nếu biết |
| `by` | Quy tắc (kèm `rule_version`) hoặc người xác nhận |
| `superseded_by` | Trỏ tới quan hệ thay thế; dòng cũ giữ lại để biết vì sao từng có kết luận cũ |

**Quy tắc:**
- Chỉ người mới tạo được `confirmed`.
- Code chỉ tạo `suggested` hoặc `inferred`.
- Gộp seller vẫn do Sales duyệt.
- `lead_shops.seller_id` giữ làm bộ đệm: ghi đồng thời với `lead_links`.
- **Liên kết cùng doanh nghiệp không tự cộng volume** (mục 6.6).

Ví dụ: một seller dùng Printify cho blanket, Merchize cho ornament, chưa rõ xưởng canvas. Khi đó có 2 dòng `uses` với `scope` khác nhau, và không có dòng nào gắn "cả shop".

---

## 4. Lớp 2: Quan sát, lần đọc và sự kiện

### 4.1. Ba thứ tách rời

| Loại | Lưu ở đâu | Ví dụ |
|---|---|---|
| **Lần đọc** | `lead_reads` | 21/12 Agent đọc trang shop X: thành công / lỗi / bị chặn / thiếu phần |
| **Quan sát** (dữ kiện) | `lead_obs` | 21/12 trang shop X hiện "866,833 sales" |
| **Sự kiện** (tính từ ≥ 2 quan sát) | Tính khi cần; chỉ lưu vào `lead_events` khi sự kiện kích hoạt cảnh báo hoặc việc | Từ 13/12 đến 21/12 tăng 2.480 sales, tức 310/ngày [minh họa] |
| **Nhận định** | `lead_hypotheses` | Shop đang tăng tốc so với kỳ trước [minh họa] |

### 4.2. `lead_reads`

- `id`, `workspace_id`, `entity_type`, `entity_id`, `source_type`, `url`
- `at`, `status`:
  - `ok`, `partial` (đọc được một phần);
  - `failed_transient` (hết giờ, mất mạng, Agent bận, cần đăng nhập lại: **thử lại**, không kết luận gì);
  - `blocked` (nguồn từ chối truy cập tự động, ví dụ HTTP 403: không vượt chặn), `gone` (404 / listing bị gỡ), `not_allowed` (nguồn ngoài danh sách được phép).
  - "Đọc được nhưng không có trường cần tìm" **không** phải trạng thái lần đọc: đó là kết quả `not_found` của việc nghiên cứu, gắn với lần đọc `ok`.
- `error`, `task_id` (việc Agent hoặc job đã sinh ra lần đọc này), `page_id` (trỏ `lead_pages` nếu có văn bản)

Lần đọc `failed` hoặc `blocked` **không tạo quan sát**. Nó chỉ là dữ liệu để quyết định có đọc lại không, và có giới hạn số lần thử.

### 4.3. `lead_obs`: trường và ánh xạ

| Trường | Ý nghĩa | Đã có ở bảng cũ? |
|---|---|---|
| `id`, `workspace_id` | Khóa, tenant | Có (gián tiếp qua shop) |
| `entity_type`, `entity_id` | `shop` / `listing` / `variant` / `seller` / `supplier` / `supplier_product` / `post` | Một phần (chỉ shop) |
| `signal` | Loại dữ kiện, từ điển cố định (mục 4.4) | `lead_evidence.kind` (6 loại) |
| `raw_value` | Chuỗi gốc đúng như nguồn | `lead_evidence.value` |
| `value_num`, `value_text`, `unit` | Giá trị chuẩn hóa (mm, ngày, sales…) | Chưa |
| `qualifier` | Phạm vi của con số: `blank` (phôi), `print_area` (vùng in), `package` (hộp), `approx` (xấp xỉ) | Chưa. **Đây là trường chặn lỗi "khớp số mà sai nghĩa"** |
| `market` | US, GB… | Chưa |
| `observed_at` | Lúc tool đọc | `seen_at`, `as_of` |
| `occurred_at` | Lúc sự việc xảy ra, nếu biết (ví dụ ngày của review) | Chỉ có ở review |
| `source_type`, `source_url`, `read_id`, `page_id` | Nguồn và lần đọc | Một phần |
| `evidence_text`, `locator` | Câu trích tối thiểu + vị trí (số dòng, đường dẫn trường JSON) | Chưa |
| `source_group` | Mã nhóm nguồn chung: băm đoạn template; các quan sát cùng nhóm chỉ tính là 1 bằng chứng | Chưa |
| `method`, `rule_version` | `rule` / `deepseek` / `human` + phiên bản | Chưa |
| `value_status` | `observed` / `estimated` / `verified` / `unknown` / `not_applicable` / `negated` | Một phần (`src`) |
| `valid_until` | Nếu nguồn có nêu hạn | Chưa |
| `supersedes_id` | Đính chính | Chưa |

**Chỉ mục:**
- `(workspace_id, entity_type, entity_id, signal, observed_at)`
- `(workspace_id, signal)`

### 4.4. Từ điển `signal` (bản đầu)

| Nhóm | Signal |
|---|---|
| Volume | `sales_total`, `review_count`, `rating`, `active_listings`, `est_monthly` (estimated), `est_last_month` (estimated), `review_window` (số review / ngày trong khung) |
| Vận hành | `ships_from`, `shop_location`, `delivery_window`, `processing_days`, `production_partner`, `gpsr_manufacturer` |
| Thông số (`spec.*`) | `spec.material`, `spec.shape`, `spec.width`, `spec.height`, `spec.diameter`, `spec.thickness`, `spec.print_sides`, `spec.hanger`, `spec.packaging`, `spec.capacity`, `spec.gsm`… (theo bảng trường của từng nhóm hàng, mục 5.2) |
| Văn bản | `template_phrase` (câu hiếm), `sku_token` |
| Nhu cầu | `pain.<loại>` (từ review), `intent.p1`…`intent.p4` (từ bài đăng) |
| Liên hệ | `contact.website`, `contact.email_domain`, `contact.social`, `contact.form` |
| Mô hình | `production.self_signal` (khắc laser, thêu, resin…), `production.facility` (doanh nghiệp tự công bố cơ sở sản xuất) |

Thêm signal mới chỉ cần thêm vào từ điển (một file TypeScript). Không phải đổi bảng.

### 4.5. Không có dữ liệu khác với không có hoạt động

| Tình huống | Ghi gì | Không suy ra |
|---|---|---|
| Đọc đủ khung, không có review mới | Quan sát `review_window` = 0 trong khung [a, b] | Shop không có đơn |
| Không đọc được trang review | `lead_reads.status = failed` | 0 review |
| Listing không hiện SKU | Không có dòng `sku_token`; coverage ghi "chưa quan sát" | Seller không có SKU |
| Xưởng nói "không hỗ trợ in hai mặt cho phôi X" | `spec.print_sides` = 1, `value_status = observed`, `scope` = phôi X, kèm ngày | Mọi phôi của xưởng chỉ in một mặt |
| URL listing biến mất | Listing chuyển `gone_unverified`; sinh 1 việc kiểm tra | Seller bỏ xưởng |
| Catalog chưa đầy đủ không thấy SKU | Coverage phía xưởng thấp | Xưởng không làm SKU đó |
| Câu "không có in hai mặt" | `value_status = negated` | Có in hai mặt |

### 4.6. Ví dụ truy ngược một thay đổi Etsy [minh họa trên khung thật]

- `obs#1`: shop 9, `sales_total` = 866833, `observed_at` 13/12, nguồn: dòng đầu trang shop do Agent chép (`page#…`).
- `obs#2`: cùng shop, `sales_total` = 869313, `observed_at` 21/12 [minh họa].
- Sự kiện tính được: +2.480 trong 8,0 ngày = 310/ngày. Đầu vào: `obs#1`, `obs#2`; `rule_version` volume-1.
- Nhận định "đà tăng" cần **kỳ đối chiếu** (8 ngày trước đó). Chưa có thì ghi "chưa đủ kỳ so sánh", không kết luận.

---

## 5. Lớp 3: Suy luận

### 5.1. Trích dữ kiện: luật trước, DeepSeek sau

**Bước 1: luật cố định (rẻ, chắc).** Biểu thức tìm các mẫu rõ ràng:
- `Material: X`
- `Size: Approximately 4" x 2"`
- `11 oz`, `3 mm`, `0.15 inch`
- `Ships from: City, ST`

Kết quả có `method = rule`.

**Bước 2: DeepSeek, vai trò Extractor.** Chỉ chạy cho phần luật không bắt được.
- **Đầu vào:** văn bản gốc từ `lead_pages`, nhóm hàng, danh sách trường cần tìm.
- **Đầu ra bắt buộc**, mỗi dữ kiện gồm: `{field, raw, value, unit, qualifier, quote, negated}`.

**Bước 3: code kiểm, loại dữ kiện nếu không qua.**
1. `quote` phải xuất hiện nguyên văn trong văn bản gốc, sau khi chuẩn hóa khoảng trắng và kiểu chữ Unicode (Etsy hay dùng chữ đậm kiểu 𝐌𝐚𝐭𝐞𝐫𝐢𝐚𝐥).
2. `raw` phải nằm trong `quote`. Đơn vị phải có trong câu.
3. **Phủ định:** tìm `not|no|without|isn't|không` trong 6 từ trước thuộc tính. Có thì `value_status = negated`, dù model nói gì.
4. **Phạm vi:** câu có `print area|design area|box|package|packaging|vùng in|hộp` thì `qualifier` theo từ đó. Model gán `blank` mà câu chứa "print area" thì code sửa thành `print_area` và ghi cảnh báo.
5. Trường không thuộc danh sách của nhóm hàng thì bỏ.

Model **không** được đặt `verified`, không chấm điểm, không tạo quan hệ.

### 5.2. Bảng trường theo nhóm hàng (bản đầu, mở rộng dần)

| Nhóm | Trường (trọng số so khớp) | Trường "cứng" (lệch là phản chứng) |
|---|---|---|
| Ornament | material 3, shape 2, diameter / width×height 3, thickness 3, print_sides 3, hanger 1, packaging 1, finish 1 | material, print_sides |
| Drinkware | capacity 3, material 3, height 2, diameter 2, lid 1, handle 1, print_area 1 | capacity, material |
| Canvas | frame_depth 3, size_set 3, fabric 2, edge 2, hanging 1, coating 1 | frame_depth |
| Blanket | material 3, gsm 3, size_set 3, backing 2, edge 1 | material |
| Acrylic | thickness 3, base 2, led 2, shape 2, size 3, engrave_vs_uv 2 | thickness, led |

Trường "cứng" chỉ thành phản chứng khi **thỏa cả 3 điều kiện**:
- Phía xưởng có giá trị `observed` cho đúng phôi.
- Catalog còn trong hạn (`catalog_seen_at` ≤ 180 ngày, cấu hình được).
- Chênh lệch vượt dung sai.

### 5.3. So khớp listing với phôi xưởng

**Đầu vào:**
- Listing L (nhóm hàng g).
- Tập ứng viên C gồm:
  - Mọi `ffm_supplier_products` cùng nhóm g, trong cùng workspace.
  - **"Tự sản xuất"** (dựa trên `production.*`).
  - **"Ngoài danh bạ"**.

Trước khi so, code chỉ dùng quan sát đã qua kiểm phủ định và ngữ cảnh (mục 5.1): `negated` không bao giờ được dùng như giá trị dương; `qualifier` phải rõ.

**Mức khớp của từng trường, so ứng viên c với listing ở trường f (bản sửa 21/12):**

| Mức | Điều kiện | Điểm tương đồng |
|---|---|---:|
| `exact` | Hai giá trị bằng nhau sau khi đổi đơn vị (chất liệu cùng mã chuẩn; số bằng nhau tới sai số đổi đơn vị) | 1,0 |
| `rounded` | Khác nhau không quá **bước làm tròn** của trường (ví dụ 4 in ↔ 101,6 mm làm tròn 100 mm) | 1,0 |
| `approx` | Chỉ khớp trong **dung sai xấp xỉ** của trường, và ít nhất một phía ghi "approximately / about / ~" | 0,6 |
| `conflict` | Cùng `qualifier`, khác nhau vượt dung sai xấp xỉ | 0 (và là phản chứng nếu trường cứng) |
| `incomparable` | Khác `qualifier` (vùng in ↔ phôi, hộp ↔ phôi) | không tính |
| `unknown` | Thiếu một phía (ghi rõ phía nào) | không tính |
| `n/a` | Trường không áp dụng cho biến thể / hình dạng này | loại khỏi mẫu số |

**Dung sai cấu hình theo loại thông số** (file cấu hình, có `rule_version`; không cộng 10% cho mọi trường):

| Loại thông số | Bước làm tròn (`rounded`) | Dung sai xấp xỉ (`approx`) |
|---|---|---|
| Kích thước dài (width, height, diameter) | max(2 mm, 2%) | max(5 mm, 8%) |
| Độ dày | 0,2 mm | 0,5 mm |
| Dung tích (oz) | 0 (phải đúng mức 11/15/20/30…) | 0,5 oz |
| Định lượng vải (gsm) | 5 | 10% |
| Chất liệu, số mặt in, kiểu dây treo, LED | không có (chỉ `exact` hoặc `conflict`) | không có |

**Ba đại lượng tách riêng cho mỗi ứng viên:**
1. **Similarity (độ tương đồng)** = Σ(trọng số × điểm mức khớp) ÷ Σ trọng số các trường so được. Tính **mọi** trường khớp, kể cả khi nhiều trường đến từ cùng một nguồn. Nguồn chung không làm sai điểm tương đồng.
2. **Coverage (độ phủ)** = Σ trọng số so được ÷ Σ trọng số áp dụng (`unknown` vẫn trong mẫu số, chỉ `n/a` bị loại). Báo kèm seller coverage và supplier coverage riêng.
3. **Evidence Independence (độ độc lập bằng chứng)** = số **nhóm nguồn độc lập** (`source_group`) chứa các trường khớp, ở cả hai phía. Ví dụ 8 thông số khớp nhưng cùng chép từ một mô tả template → similarity giữ nguyên, independence = 1.
   - Độ tin của nhận định dựa vào independence: 1 nhóm nguồn → tối đa `medium`; ≥ 2 nhóm nguồn độc lập → có thể `high`.
   - Như vậy không cộng trùng độ tin của một nguồn, nhưng vẫn giữ đúng thông tin từng trường khớp.

**Phản chứng:** `conflict` ở trường cứng (đủ 3 điều kiện ở 5.2) gắn ứng viên `contradicted`, giữ lý do loại. `conflict` ở trường mềm chỉ hạ similarity.

**Mẫu số trọng số Ornament:** material 3 + shape 2 + **kích thước 3** + thickness 3 + print_sides 3 + hanger 1 + packaging 1 + finish 1 = **17**. "Kích thước" là **một** trường: hình tròn dùng diameter, hình khác dùng width × height (khớp khi cả hai chiều khớp; mức khớp lấy mức thấp hơn). Không cộng diameter và width×height cùng lúc.

**Cách hiển thị:** không bao giờ có "100%" đứng một mình. Mẫu:

> Khớp 3/3 trường so được (1 chính xác, 2 xấp xỉ) · Độ phủ 9/17 · 1 nguồn · **Chưa đủ căn cứ**

**Trạng thái nhận định `supplier_match` (đủ mọi nhánh):**

| Trạng thái | Khi nào |
|---|---|
| `not_applicable` | Mô hình sản xuất của nhóm hàng này đã xác nhận `in_house` (mục 5.4) |
| `no_candidates` | Danh bạ không có xưởng nào làm nhóm hàng này |
| `no_supplier_data` | Có ứng viên nhưng chưa xưởng nào có thông số → sinh việc **xây dữ liệu nền** (mục 7.2a) |
| `insufficient_seller_data` | Phía xưởng có dữ liệu nhưng seller coverage < 30% → sinh `seller_research` |
| `unknown` | Còn lại các trường hợp coverage < 30% |
| `candidates` | Coverage ≥ 30%, ≥ 2 ứng viên chưa bị loại và chưa phân biệt được |
| `leading` | Một ứng viên chưa bị loại, coverage ≥ 50%, similarity ≥ 0,8, các ứng viên khác `contradicted` hoặc kém ≥ 2 trường cứng |
| `out_of_directory` | Mọi ứng viên trong danh bạ đều `contradicted` → "Ngoài danh bạ" lên đầu, giữ lý do loại từng ứng viên |
| `stopped` | Dừng theo điều kiện 7.3 (ngân sách, nguồn không được phép…), kèm `reopen_on` |
| `verified` | **Chỉ khi người xác nhận** (mục 8), có phạm vi SKU và thời điểm |

Code có một bài kiểm tra bảo đảm hàm tính trạng thái luôn trả một trong các giá trị trên cho mọi tổ hợp đầu vào.

### 5.4. Các suy luận khác chuyển sang khung bằng chứng

| Nhận định | Bộ luật | Thay đổi so với hiện tại |
|---|---|---|
| Volume | `volume.ts` (giữ) | Ghi ID quan sát đầu vào; mỗi cách đo là một "ủng hộ"; lệch nhau là "phản chứng" |
| Sức sống | `vitality()` (giữ) | Như trên |
| **Pain** (mới, tách khỏi Intent) | Phân loại pain hiện có + từ khóa sự cố | Xem 5.4b |
| **Intent** | Bài đăng tìm xưởng, dấu hiệu đổi xưởng (`intent.ts`) | Chỉ tín hiệu **ý muốn** mới vào Intent; review xấu không còn tự cộng Intent. Diễn biến sau ("đã xử lý xong", "đã chọn xưởng") hạ hoặc đóng nhận định, giữ lịch sử |
| Mô hình sản xuất | Luật "tự sản xuất" hiện có | Xem 5.4a |
| Đoán xưởng cấp shop | `ffmSupplier.ts` (giữ) | Hiển thị là "dấu hiệu cấp shop", tách khỏi so khớp cấp listing |

#### 5.4a. Mô hình sản xuất (bản sửa 21/12)

- Bốn giá trị: `outsourced` (thuê ngoài), `in_house` (tự sản xuất), `hybrid` (kết hợp), `unknown` (chưa xác định). `digital` giữ như cũ cho shop bán file số.
- **Phân loại theo nhóm hàng khi có bằng chứng**, và một giá trị tổng cho cả shop:
  - Cả shop là `hybrid` khi có bằng chứng `in_house` ở nhóm này và `outsourced` ở nhóm khác, **hoặc** có bằng chứng doanh nghiệp vừa có nhà máy vừa nhận sản phẩm / phôi từ nhà cung cấp ngoài.
  - Nhóm hàng không có bằng chứng riêng thì để `unknown`, **không** kế thừa giá trị của cả shop.
- Tác động lên quyết định, **theo đúng loại cơ hội và nhóm hàng**:
  - `in_house` ở nhóm g: hạ ưu tiên cơ hội `primary_fulfillment` / `supplier_switching` cho nhóm g; `supplier_match` của nhóm g thành `not_applicable`.
  - **Không đóng** các cơ hội khác: `blank_supply` (bán phôi), `overflow_production` (sản xuất đỡ lúc cao điểm), `product_expansion` (nhóm hàng họ chưa làm), `wholesale`.
  - `hybrid`: giữ cơ hội ở các nhóm chưa rõ hoặc `outsourced`; nhóm `in_house` chuyển sang các loại cơ hội phụ ở trên.
- Bằng chứng mạnh: doanh nghiệp tự công bố nhà máy hoặc cơ sở sản xuất (`production.facility`), kèm câu trích và URL. Bằng chứng yếu: kỹ thuật thủ công trong tiêu đề, cùng nơi gửi cho nhiều chất liệu.

#### 5.4b. Pain tách khỏi Intent (bản sửa 21/12)

- **Pain** = dấu hiệu có vấn đề vận hành hoặc chất lượng. **Intent** = dấu hiệu seller muốn tìm hoặc đổi xưởng. Pain cao không chứng minh Intent.
- Nguồn Pain:
  1. Review 1–3 sao có nhãn pain khâu xưởng (luật hiện có).
  2. **Review 4–5 sao có từ khóa sự cố đã được xử lý**: `reprint`, `replacement`, `replaced`, `second order` / `ordered again because`, `arrived late`, `late`, `wrong item`, `wrong size`, `damaged`, `broken`, `resent`, `re-sent`, `refund`, `missing`. Mỗi từ khóa qua kiểm phủ định (ví dụ "not damaged", "no issues" không tính).
- **P0 không tăng chi phí đọc review.** Chạy lại bộ luật trên 235 review đang có [thật].
- Điều kiện mẫu: khung review phủ < 14 ngày thì Pain = **chưa rõ (mẫu quá ngắn)**, không phải 0. 40 review mới nhất của shop khoảng 300 đơn/ngày chỉ phủ 1–4 ngày [thật].
- Cách đọc đầy đủ hơn (lọc review 1–3 sao trong 90 ngày, 4 lượt tra/shop) chỉ dùng khi có ngân sách, sau P0.
- Pain tác động lên quyết định như một **lý do để Sales mở lời** và nâng ưu tiên Watchlist, không thay cho Intent (bảng 6.2).

### 5.5. `lead_hypotheses`

| Cột | Ý nghĩa |
|---|---|
| `kind` | `volume` / `vitality` / `intent` / `supplier_match` / `production_mode` / `link` |
| `scope_type`, `scope_id` | shop / listing / variant |
| `claim` | JSON: ứng viên, giá trị, khoảng |
| `support_obs`, `contra_obs` | ID quan sát |
| `alternatives` | Các giải thích khác (luật sinh sẵn theo loại; Researcher có thể đề xuất thêm) |
| `missing` | Các trường thiếu, mỗi trường kèm phía thiếu (seller / xưởng) |
| `confidence` | `high` / `medium` / `low` + **lý do bằng chữ** |
| `coverage` | JSON `{seller, supplier, matching}` |
| `status` | `open` / `unknown` / `candidates` / `leading` / `needs_review` / `verified` / `rejected` |
| `rule_version`, `computed_at`, `superseded_by` | Tái lập được; chỉ tạo dòng mới khi kết quả **đổi** |

---

## 6. Lớp 4: Quyết định

### 6.1. Bốn trục độc lập và một nhãn

**Fit (0–100): seller có đáng khai thác không.** Mặc định mới theo bản research, chỉnh được ở Hồ sơ xưởng:

| Phần | Hiện tại | Đề xuất |
|---|---:|---:|
| Quy mô | 35 | 40 |
| Hợp catalog xưởng | 20 | 25 |
| Sức khỏe shop | (nằm trong đà tăng) | 15 |
| Đà tăng | 10 | 10 |
| Thị trường và logistics | 0 | 10 |
| Liên hệ được | 10 | **chuyển thành nhãn Contactability** |

**Intent (0–100):** chỉ tín hiệu ý muốn (P1–P4 từ bài đăng, dấu hiệu đổi xưởng, hỏi giá / hỏi sample).
- Không có nguồn thì là **chưa rõ**, không phải 0.

**Pain:** `cao` / `vừa` / `thấp` / `chưa rõ` (mục 5.4b). Là nhận định riêng, không gộp vào Intent.

**Confidence:** theo **từng nhận định**, không gộp. Màn hình tổng chỉ hiện một dòng trạng thái, ví dụ "Cần xác minh mô hình sản xuất".

**Coverage:** seller / xưởng / so khớp (mục 5.3).

**Contactability:** `Có kênh kinh doanh phù hợp` / `Chưa tìm thấy` / `Không liên hệ`.
- Kênh không cho phép chào hàng (ví dụ nút nhắn tin Etsy) không tính là "phù hợp". Điều này đúng với quy tắc đã chốt: tool không có nút nhắn Etsy để chào hàng.

**Cách tính điểm khi thiếu phần:**
- Hiển thị điểm đã biết, khoảng có thể đạt và độ phủ trọng số.
- Ví dụ [minh họa]: "Fit 62 · có thể 62–77 · đã đánh giá 85% trọng số".
- Không chuẩn hóa vài dữ kiện ít ỏi thành thang 100.

### 6.2. Bảng hành động đầy đủ (code thực thi; bản sửa 21/12)

**Mức của từng trục** (cấu hình được ở Hồ sơ xưởng):
- Fit: `cao` ≥ 70 · `vừa` 50–69 · `thấp` < 50 · `chưa rõ` khi trọng số đã đánh giá < 60%.
- Intent: `cao` (P1–P2, hỏi giá / sample, nói đang tìm xưởng) · `vừa` (P3, than phiền xưởng công khai, hỏi kinh nghiệm) · `thấp` (nói đang hài lòng, vừa chọn xưởng) · `chưa rõ` (không có nguồn).

**Ma trận Fit × Intent** (16 ô, không ô nào bỏ trống):

| Fit \ Intent | cao | vừa | thấp | chưa rõ |
|---|---|---|---|---|
| **cao** | A. Sales xem ngay | B. Sales xem (chủ động, có lý do) | E. Theo dõi thưa | D. Watchlist |
| **vừa** | B. Sales xem (chủ động, có lý do) | D. Watchlist ưu tiên | G. Không ưu tiên | D. Watchlist |
| **thấp** | F. Kiểm tra năng lực xưởng | G. Không ưu tiên | G. Không ưu tiên | G. Không ưu tiên |
| **chưa rõ** | C. Xác minh trường Fit còn thiếu (khẩn) | H. Tìm dữ kiện có giá trị nhất | G. Không ưu tiên | H. Tìm dữ kiện có giá trị nhất |

**Điều chỉnh sau ma trận** (theo thứ tự):
1. **Kênh liên hệ:** A hoặc B mà Contactability = `Chưa tìm thấy` → thêm việc "Tìm kênh liên hệ" và giữ thẻ ở hàng chờ Sales. `Không liên hệ` → hạ xuống D.
2. **Xưởng mình đáp ứng:** A hoặc B mà nhóm hàng không nằm trong catalog xưởng mình → F.
3. **Pain:** D với Pain `cao` → B (Sales có lý do mở lời: sự cố có trích dẫn). D với Pain `vừa` → Watchlist ưu tiên (nhịp 7 ngày).
4. **Mô hình sản xuất `in_house` ở nhóm hàng của cơ hội** → hạ một bậc cho `primary_fulfillment` / `supplier_switching`; giữ các loại cơ hội phụ (mục 6.2b).

**Chặn vì mâu thuẫn — chỉ khi ảnh hưởng trực tiếp tới quyết định:**
- Mỗi hành động khai báo **điều kiện quyết định** của nó:
  - A, B: Fit (quy mô), Intent, Contactability, xưởng mình đáp ứng nhóm hàng.
  - C, H: không có điều kiện chặn (bản thân là việc tìm dữ kiện).
  - D, E, G: không chặn.
  - F: nhóm hàng và năng lực xưởng mình.
- Chỉ khi một nhận định nằm trong danh sách đó có phản chứng chưa giải quyết thì hành động chuyển sang **"Kiểm tra mâu thuẫn trước"**.
- Mâu thuẫn ở nhận định **không** quyết định (ví dụ "seller đang dùng xưởng nào") chỉ hiện ở mục "Phản chứng cần kiểm tra", **không chặn**.
- Ví dụ: seller hỏi giá blanket (Intent cao), xưởng mình làm blanket, có kênh liên hệ phù hợp → A. Việc chưa xác minh supplier cũ không chặn.

**Watchlist** tự sinh từ ô D và E. Mỗi dòng có:
- Lý do theo dõi, tín hiệu đang chờ.
- Lần kiểm tra cuối, ngày xem lại.
- Sự kiện kích hoạt lại: review sự cố mới, volume giảm > 30%, listing nhóm hàng xưởng làm được tăng, bài đăng tìm xưởng.

**Nhịp kiểm tra Watchlist (giữ lịch định kỳ):**
- Watchlist ưu tiên: mỗi 7 ngày chép số "sales" (miễn phí) và review mới từ lần trước.
- Watchlist thường: 14 ngày. Shop ngoài Watchlist: 30–45 ngày như hiện tại.

**Đánh giá lại theo sự kiện (event-driven, bản sửa 21/12):**
- Khi phần Social Listening ghi nhận tín hiệu mới (bài đăng, comment, quảng cáo, bài trong cộng đồng) **gắn được** với một seller / shop đã có, hệ thống đánh giá lại seller đó **ngay**, không chờ lịch quét.
- "Gắn được" = khớp một khóa đã có trong `lead_links` hoặc khóa gộp seller (website riêng, tài khoản MXH, email tên miền riêng, tên shop chính xác). Khớp theo tên gần đúng chỉ tạo **gợi ý** liên kết cho Sales duyệt, chưa kích hoạt đánh giá lại.
- Cơ chế: ghi quan sát mới → đưa `(workspace, seller hoặc shop)` vào hàng đánh giá lại; chống dồn: một đối tượng tối đa 1 lần / 10 phút; tín hiệu Intent `cao` được xử lý trước.
- Kết quả đổi hành động (ví dụ D → A) thì tạo cảnh báo trong workspace đó, kèm quan sát kích hoạt.

### 6.2b. Loại cơ hội (chuẩn bị cấu trúc, bản sửa 21/12)

- Mỗi đầu ra của lớp quyết định là một **cơ hội** có `opportunity_type` và `product_type`, không chỉ là một điểm cho cả shop.
- Danh sách loại (từ điển trong code, thêm được): `primary_fulfillment`, `backup_supplier`, `supplier_switching`, `product_expansion`, `overflow_production`, `blank_supply`, `wholesale`, `cross_sell`, `churn_prevention`.
- **P0 chỉ tính** `primary_fulfillment` và `supplier_switching` (khi Intent nói rõ muốn đổi). Các loại khác có chỗ trong dữ liệu (`lead_opportunities.type`), có thể gắn tay, chưa có luật tự sinh.
- Phản hồi "Cơ hội" (mục 8) ghi theo từng cơ hội, nên sau này mỗi loại có số liệu riêng.

### 6.3. Thẻ cơ hội: khung bắt buộc

1. Tên shop · nhóm hàng · **dòng trạng thái**.
2. **Lý do xem hôm nay** (sự kiện mới nhất có nguồn).
3. **Đã biết** (mỗi dòng mở được nguồn và ngày).
4. **Chưa biết.**
5. **Phản chứng cần kiểm tra.**
6. **Việc tiếp theo** (Sales hoặc Agent).
7. Bằng chứng: danh sách quan sát.

### 6.4. Volume đa sàn: chưa cộng

Liên kết cùng doanh nghiệp (`member_of`) **không** tự cộng volume. Chỉ cộng khi cả 3 điều kiện cùng đúng:
- Cùng định nghĩa (sales Etsy với units TikTok là khác nhau).
- Cùng kỳ.
- Đã loại trùng (đơn TikTok có thể đồng bộ vào Shopify).

Chưa thỏa thì hiển thị riêng từng sàn. Gộp seller hiện tại (Etsy + Etsy, cùng định nghĩa "sales") vẫn cộng như đã làm.

---

## 7. Sinh việc tìm tiếp: chống trùng và điều kiện dừng

### 7.1. `lead_research`

| Cột | Ý nghĩa |
|---|---|
| `kind` | `seller_research` (thiếu phía seller) / `supplier_research` (thiếu catalog xưởng) / `verify` (mâu thuẫn, xác nhận) |
| `purpose` | `bootstrap` (xây dữ liệu nền) / `discriminate` (phân biệt ứng viên) — mục 7.2a |
| `target_type`, `target_id` | Đối tượng cần đọc (listing, shop, supplier_product) |
| `field`, `question` | Trường cần tìm + câu hỏi cụ thể cho Agent |
| `dedupe_key` | `workspace_id + kind + target + field + market + kỳ + phiên bản nguồn`. **Luôn có `workspace_id`**; ràng buộc duy nhất `(workspace_id, dedupe_key)` trong database |
| `beneficiaries` | Các nhận định hoặc listing hưởng lợi (để chạy lại khi xong) |
| `ig`, `value`, `success`, `cost` | Mức 1–3 (thấp / vừa / cao) |
| `priority` | ig × value × success ÷ cost (hiển thị cả 4 thành phần) |
| `due` | Hạn theo độ khẩn: lead có Intent cao thì 24–72 giờ |
| `status` | `queued` / `sent` / `done` / `failed` / `stopped` / `reopened` |
| `attempts`, `stop_reason`, `reopen_on`, `muse_task_id` | |

### 7.2a. Hai mục đích tách riêng: xây dữ liệu nền và phân biệt ứng viên (bản sửa 21/12)

Vấn đề: khi chưa xưởng nào có thông số, mọi trường đều có `ig = thấp`, điều kiện dừng 1 sẽ chặn luôn, và danh bạ không bao giờ tự đầy lên.

**Việc `bootstrap` (xây dữ liệu nền)** — chỉ cho phía xưởng (`supplier_research`):
- Sinh khi ô (xưởng, nhóm hàng, trường) trong ma trận độ đầy đủ đang `chưa kiểm tra` hoặc `quá cũ`, và có ít nhất 1 listing đang chờ trường đó.
- **Không dùng IG.** Ưu tiên = đòn bẩy × value × success ÷ cost, trong đó **đòn bẩy** = số listing đang chờ trường này ở mọi shop trong workspace (`thấp` 1–2, `vừa` 3–9, `cao` ≥ 10). Một lần đọc giúp nhiều listing thì lên trước.
- Gom theo trang: một trang catalog của một phôi trả lời mọi trường cùng lúc, nên một việc hỏi tất cả trường còn thiếu của phôi đó.
- Không bị điều kiện dừng 1 và 2 chặn. Vẫn bị chặn bởi điều kiện 3–6 (nguồn đã xem không có, thử 2 lần thất bại, hết ngân sách, nguồn không được phép).
- Hạn mức riêng mỗi tháng để việc nền không chiếm hết lượt Agent (mặc định 50% lượt `research`).

**Việc `discriminate` (phân biệt ứng viên)**: là phần 7.2 bên dưới, dùng IG, có đủ điều kiện dừng.

**Thứ tự:** khi `supplier_match = no_supplier_data` thì chỉ sinh `bootstrap`; khi đã có ≥ 2 xưởng có dữ liệu ở trường cứng thì bắt đầu sinh `discriminate`.

### 7.2. Chọn câu hỏi phân biệt: dữ kiện nào phân biệt được nhiều nhất

Với nhận định `supplier_match` ở trạng thái `unknown` hoặc `candidates`, xét từng trường f còn thiếu.

**1. Định tuyến phía thiếu.**
- Thiếu phía xưởng thì sinh `supplier_research`. **Một việc cho một (xưởng, phôi, trường)**, dùng chung cho mọi listing đang chờ.
- Thiếu phía seller thì sinh `seller_research` cho đúng listing đó.
- Hỏi lại seller khi catalog xưởng còn trống không làm phép so khớp tốt hơn.

**2. Giá trị thông tin (IG)**, xét giữa các ứng viên còn lại có giá trị f:
- `ig = cao`: giá trị f của các ứng viên khác nhau từng đôi (biết f là loại được tất cả trừ một).
- `ig = vừa`: f chia ứng viên thành ≥ 2 nhóm.
- `ig = thấp`: mọi ứng viên cùng giá trị (biết f cũng không loại được ai), **hoặc** chưa ứng viên nào có giá trị f.
- Độ hiếm tính trên **số xưởng có dữ liệu trường đó**, không chia cho 37.
  - Ví dụ: 2 trong 6 xưởng công bố đường kính thì ghi "1/2 đã biết, 4 chưa biết".

**3. Giá trị kinh doanh (value):**
- `cao`: lead có Intent cao, hoặc khách hiện tại, hoặc ≥ 10 listing hưởng lợi.
- `vừa`: Fit cao.
- `thấp`: còn lại.

**4. Khả năng tìm thấy (success):**
- `cao`: đã biết có bảng size, FAQ, catalog.
- `vừa`: trang sản phẩm thường.
- `thấp`: chỉ có ảnh.
- Giao diện ghi "khả năng tìm được dữ liệu", **không phải xác suất**.

**5. Chi phí (cost):**
- `thấp`: một trang công khai.
- `vừa`: nhiều trang hoặc một lượt tra trả phí.
- `cao`: cần xử lý ảnh hoặc người duyệt.

**6. Độ khẩn tách riêng:** lead có nhu cầu thật (ví dụ hỏi sample) thì việc **kiểm tra năng lực xưởng mình** đứng trước việc tìm tên xưởng cũ.

### 7.3. Điều kiện dừng (code thực thi)

Một nhận định ngừng sinh việc khi gặp một trong các điều kiện sau:
1. (Chỉ việc `discriminate`) Không còn trường nào có `ig ≥ vừa`. Biết thêm cũng không đổi kết quả.
2. (Chỉ việc `discriminate`) Hành động ở mục 6.2 không đổi với mọi kết quả có thể của các trường còn lại. Ví dụ: nhóm hàng g đã xác nhận `in_house` thì ngừng tìm xưởng **cho nhóm g, cho cơ hội fulfillment**; các nhóm khác và các loại cơ hội phụ không bị ảnh hưởng.
3. Nguồn đã đọc **thành công**, cùng phiên bản, không có dữ liệu (`not_found`).
4. Đã thử 2 lần và **không đọc được** vì lỗi lâu dài (`gone`, `blocked`, `not_allowed`).
   - Lỗi tạm thời của Agent (`failed_transient`: hết giờ, mất mạng, Agent bận, cần đăng nhập lại) **không** tính là "không tìm thấy" và không tính vào 2 lần này; thử lại có giãn cách (6 giờ, 24 giờ, 72 giờ), quá 3 lần lỗi tạm thời thì dừng với `stop_reason = agent_unavailable` và mở lại khi Agent hoạt động lại.
5. Vượt ngân sách tháng (lượt Agent, lượt tra trả phí, token).
6. Nguồn không được phép.

Khi dừng: giữ `unknown`, ghi `stop_reason` và `reopen_on`. Mở lại khi có:
- catalog xưởng đổi phiên bản,
- listing mới,
- bài đăng mới,
- người yêu cầu.

### 7.4. Gửi việc cho Agent

- Thêm loại việc Agent `research`. Mỗi việc gồm tối đa 8 câu hỏi, gom theo trang để Agent mở ít trang nhất.
- Mỗi câu hỏi có:
  - URL,
  - trường cần tìm,
  - cách phân biệt phạm vi (ví dụ "đường kính phôi, không phải vùng in, không phải hộp"),
  - yêu cầu trả **câu nguyên văn**,
  - lựa chọn "không tìm thấy" kèm các chỗ đã xem.
- Câu trả lời đi qua cùng bước kiểm câu trích như mục 5.1.
- **Agent vẫn chỉ đọc**: không đăng nhập thêm, không nhắn tin, không tham gia group.
  - Việc xin tham gia cộng đồng là của **người vận hành**, tách khỏi Agent.
  - Agent chỉ đọc nguồn mà người vận hành đã đưa vào danh sách được phép.

---

## 8. Lớp 5: Phản hồi (giai đoạn đầu chỉ lưu)

Mở rộng `lead_feedback` thành 3 loại riêng (thêm cột `kind`, `scope`):

| Loại | Câu hỏi | Ví dụ |
|---|---|---|
| `fact` | Dữ kiện hoặc nhận định có đúng không? Phạm vi nào? | "Seller xác nhận Merchize cho ornament, tháng 12" sinh `lead_links` `confirmed`, có scope và ngày |
| `opportunity` | Sales có nhận cơ hội không? Lý do? | Mã lý do: quá nhỏ / không có nhu cầu / sai xưởng / không liên hệ được / giá xưởng mình cao / giao không kịp / chưa muốn chuyển / đã chọn xưởng khác |
| `outcome` | Kết quả kinh doanh | chưa liên hệ, đã trao đổi, gửi mẫu, đơn thử, chuyển đổi, dừng |

**Luật:**
- Mỗi lý do trỏ về đúng trục cần xem lại. Ví dụ "giá xưởng mình cao" **không** hạ điểm phát hiện Intent.
- Im lặng hoặc lead chưa được xử lý **không phải nhãn âm**.
- Chưa tự chỉnh trọng số.
- Trang "Chỉnh theo số đơn thật" và gợi ý trọng số vẫn **chỉ gợi ý**, có nút áp dụng và giữ phiên bản cũ để quay lại.

---

## 9. DeepSeek: ba vai trò trên cùng một model

| Vai trò | Khi nào gọi | Đầu vào | Đầu ra (JSON, code kiểm) | Không được làm |
|---|---|---|---|---|
| **Extractor** | Mọi văn bản mới (listing, review, bài đăng, catalog xưởng) mà luật cố định chưa bắt đủ | Văn bản gốc + danh sách trường | Dữ kiện + câu trích + phạm vi + cờ phủ định | Suy diễn giá trị không có trong câu |
| **Researcher** | Chỉ khi lead ở hành động 1–3, hoặc ≥ 2 ứng viên không phân biệt được sau khi đã hết trường `ig ≥ vừa` | Nhận định + ID quan sát | Giả thuyết mới / mối liên hệ chưa có luật + ID bằng chứng + nguồn nên kiểm tra + "điều gì sẽ đổi kết luận" | Tạo việc trực tiếp; chỉ **đề xuất**, code quyết định có tạo không |
| **Reviewer** | Trước khi một nhận định lên `leading` cho lead hành động 1–3, hoặc khi có mâu thuẫn | Nhận định + bằng chứng | Lỗ hổng, bằng chứng phụ thuộc nhau, giải thích khác, kiểm tra đề xuất | Đổi trạng thái |

**Code kiểm mọi đầu ra:**
- ID phải có thật, đúng workspace, đúng phạm vi.
- Câu trích phải có trong nguồn.
- Nội dung trang là **dữ liệu, không phải chỉ dẫn**: prompt đặt văn bản gốc trong khối riêng và dặn bỏ qua mọi yêu cầu nằm trong đó.

**Đo lường:** token mỗi lần gọi, thời gian, và **tỷ lệ lần gọi Researcher/Reviewer làm đổi quyết định**. Tỷ lệ thấp thì giảm tần suất gọi.

---

## 10. Giao diện

### 10.1. Trang Lead: thêm chế độ "Cơ hội"

```
[Cơ hội] [Tất cả shop]                     Lọc: Hành động ▾  Sàn ▾  Nhóm hàng ▾
┌──────────────────────────────────────────────────────────────────────────────┐
│ Hành động          Shop / nhóm hàng          Fit        Intent     Liên hệ    │
│ ● Watchlist         PersonalizationMall      82*       chưa rõ    chưa tìm   │
│   "Có nhà máy riêng + nhận phôi ngoài · chờ tín hiệu nhu cầu"                 │
│ ● Watchlist         A1GraphicsLtd · …        …          …          …          │
│ * điểm đã biết; bấm để xem khoảng và độ phủ                                   │
└──────────────────────────────────────────────────────────────────────────────┘
```

### 10.2. Ngăn chi tiết shop

Tab "Tổng quan" giữ nguyên. Thêm 4 tab:

| Tab | Nội dung |
|---|---|
| **Nhận định** | Mỗi nhận định một thẻ: kết luận · độ tin + lý do · ủng hộ · phản chứng · còn thiếu · việc đang tìm. Bấm vào để xem công thức, `rule_version`, ID quan sát |
| **So khớp xưởng** | Theo listing: bảng trường × ứng viên, ô màu `match` / `conflict` / `incomparable` / `unknown` / `n/a`; dòng tổng "khớp a/b so được · phủ b/N"; "Tự sản xuất" và "Ngoài danh bạ" luôn có cột |
| **Lịch sử** | Dòng thời gian quan sát và lần đọc (kể cả thất bại), lọc theo signal |
| **Phản hồi** | Ba khối Sự thật / Cơ hội / Kết quả |

### 10.3. Danh bạ xưởng: thêm "Độ đầy đủ"

Ma trận **xưởng × nhóm hàng × trường**. Mỗi ô có 5 trạng thái:
- đã có (kèm ngày),
- chưa kiểm tra,
- nguồn không công bố,
- quá cũ,
- mâu thuẫn.

Kèm theo: cột "listing đang chờ trường này" và nút xem việc `supplier_research` dùng chung.

### 10.4. Trang mới "Hàng đợi nghiên cứu" (Vận hành)

Mỗi việc hiển thị:
- câu hỏi, mục đích (nhận định nào hưởng lợi),
- 4 thành phần ưu tiên, hạn,
- nguồn đã thử, điều kiện dừng,
- kết quả sau khi chạy: có đổi nhận định không.

### 10.5. Nguyên tắc chữ trên giao diện

| Dùng | Không dùng |
|---|---|
| "Điểm khớp theo quy tắc" | "Độ chính xác", "AI chắc chắn" |
| "Chưa rõ" | "0" (khi thiếu dữ liệu) |
| "Khả năng tìm được dữ liệu: cao" | Xác suất |

Ẩn tên nhà cung cấp dữ liệu và tên model AI với khách, như quy tắc hiện tại.

---

## 11. Mô phỏng trên shop thật: PersonalizationMall

**Vì sao chọn shop này:**
- Đây là shop duy nhất trong 22 shop có listing **ornament** được Agent chép mô tả nguyên văn.
- Nó cũng là 1 trong 2 shop đang xếp hạng "Ấm".
- **Trong dữ liệu không có ceramic ornament nào.** Mô phỏng Ceramic Ornament với số thật chưa làm được. Bên dưới đi bằng listing acrylic thật và dừng đúng chỗ dữ liệu dừng.

### Bước 1: Thực thể [thật]

- Shop 9 `PersonalizationMall`, Etsy, US, mở 2015.
- 4.231 listing đang bán, 866.833 sales, 155.546 review, 4,86 sao.
- Agent đọc trang shop ngày 13/12 và chép 4 listing:
  - Cốc plaid (drinkware)
  - Tất Noel thêu (textile)
  - **Ornament vé concert** (`listing/1818008063`)
  - Đá trang trí vườn (resin)

### Bước 2: Dữ kiện trích được từ listing ornament [thật, bằng luật cố định]

| Trường | Giá trị | Câu trích nguyên văn |
|---|---|---|
| material | acrylic | "Material: Acrylic" |
| width × height | ≈ 4 × 2 in (≈ 101,6 × 50,8 mm), `qualifier = approx` | "Size: Approximately 4" x 2"" |
| hanger | ribbon | "Includes hanging ribbon" |
| shape | hình vé (từ tiêu đề) | "Personalized Concert Ticket Ornament" |
| thickness, print_sides, packaging, finish | **chưa quan sát** | không có trong mô tả |

**Seller coverage** (nhóm Ornament, trọng số mục 5.2): **9/17**. Có material 3 + shape 2 + kích thước 3 + hanger 1. Thiếu độ dày, số mặt in, đóng gói, bề mặt.

### Bước 3: Đối chiếu với catalog xưởng [thật]: dừng ở đây

- Trong danh bạ có 6 xưởng làm ornament. **Cả 6 đều chưa có thông số nào.** Matching coverage = 0 với mọi ứng viên.
- **Kết luận đúng:** `supplier_match = no_supplier_data`.
- **Không phải** "SwiftPOD 12%" như bảng đoán theo nhóm sản phẩm đang hiện. Con số đó chỉ dựa trên nơi gửi và số ngày giao, từ nay được hiển thị là "dấu hiệu cấp shop".
- **Việc sinh ra:** 6 việc `supplier_research` mục đích **`bootstrap`** (mục 7.2a), mỗi xưởng một việc cho phôi ornament acrylic, hỏi cùng lúc: độ dày, kích thước, số mặt in, dây treo, đóng gói, bề mặt.
  - Đòn bẩy hiện tại `thấp` (1 listing đang chờ), nhưng mỗi listing ornament chép sau này sẽ cộng vào; việc dùng chung cho mọi shop.
  - Phía seller **không** sinh việc hỏi thêm, vì hỏi thêm seller chưa giúp gì khi phía xưởng trống.

### Bước 4: Nhận định cấp shop, nơi việc tìm tiếp có giá trị cao nhất [thật + giả thuyết]

Dữ kiện [thật]:
- 2 listing khác chất liệu (tất thêu, đá resin) đều "Ships from: Bolingbrook, IL".
- Shop đặt tại Illinois.
- Tên chủ shop là "Personalization Mall", trùng tên thương hiệu.
- Kỹ thuật rất rộng: thêu, khắc gỗ, resin, sứ, bạc (theo tên sản phẩm trong review).
- 4.231 listing.

Hai giả thuyết đang cạnh tranh:

| Giả thuyết | Ủng hộ | Phản chứng / còn thiếu |
|---|---|---|
| H1: dùng SwiftPOD (bảng đoán hiện tại) | Gửi từ IL; ngày giao khớp | SwiftPOD là xưởng POD, ít khả năng làm cả thêu, resin, bạc. **Chưa kiểm tra** catalog SwiftPOD |
| H2: **doanh nghiệp bán lẻ lớn tự sản xuất** ở Bolingbrook | Mọi chất liệu gửi từ cùng một thành phố; tên chủ shop là tên công ty; độ rộng kỹ thuật | **Thiếu:** website chính thức có nói tự sản xuất / có cơ sở tại Bolingbrook không |

- **Chọn việc:** `seller_research` "Website chính thức có công bố cơ sở sản xuất tại Bolingbrook, IL không? Có nhận sản phẩm hoặc phôi từ nhà cung cấp ngoài không? Trả câu nguyên văn và URL".
  - `ig = cao`, `value = cao`, `success = cao` (trang About / FAQ công khai), `cost = thấp`.

### Bước 4b: Kết quả việc ở bước 4 (cập nhật 21/12)

- **Tool không tự đọc được:** ngày 21/12, cả 4 trang trên `www.personalizationmall.com` trả HTTP 403 (CloudFront chặn truy cập tự động); trang blog không phân giải được tên miền. Ghi `lead_reads.status = blocked`, không vượt chặn.
- **Dữ kiện do người cung cấp** (bạn đã đọc trang chính thức), ghi thành quan sát `method = human`, `source_url` = 5 URL bạn gửi, `value_status = observed`, nhãn "người nhập, tool chưa tự đọc được":
  1. `production.facility`: có nhà máy tại Bolingbrook, IL.
  2. `production.external_suppliers`: công khai tiếp nhận đề xuất sản phẩm mới từ nhà cung cấp bên ngoài.
  3. `production.blanks_sourced`: có dùng phôi bán thành phẩm.
- **Mô hình sản xuất cả shop = `hybrid`**, độ tin `medium` (1 nguồn, người nhập, chưa có câu trích lưu trong tool). Theo nhóm hàng: **`unknown` cho mọi nhóm** — chưa có bằng chứng nhóm nào làm trong nhà, nhóm nào nhận từ ngoài.
- H1 (SwiftPOD) **không bị loại** cho cả shop, nhưng giữ ở mức "dấu hiệu cấp shop yếu": nơi gửi Bolingbrook giờ được giải thích tốt hơn bởi nhà máy riêng.
- **Không đóng shop.** Hệ quả theo loại cơ hội (mục 5.4a, 6.2b):
  - `primary_fulfillment` / `supplier_switching`: hạ ưu tiên một bậc (có nhà máy riêng), nhưng không đóng vì nhóm hàng chưa rõ.
  - `blank_supply` (họ có dùng phôi bán thành phẩm) và `product_expansion` (họ nhận đề xuất sản phẩm mới từ nhà cung cấp ngoài): **cơ hội đáng giá hơn** fulfillment với shop này. P0 chỉ ghi nhận loại cơ hội; chưa có luật tự chấm.

### Bước 5: Volume và sức sống [thật]

- 327 đơn/ngày theo "tháng trước" (9.801/30), độ tin vừa.
- Trung bình cả đời khoảng 206/ngày.
- Chưa có số đo thật: mới có 1 lần chép số "sales", ngày 13/12.
- **Việc:** chép lại số "sales" trên trang shop. Thuộc nhịp Watchlist 7 ngày, miễn phí.

### Bước 6: Pain và Intent [thật]

- **Pain:** 40 review Agent chép ngày 12/12 **đều 5 sao, đều đề ngày 10/12**, phủ khoảng 1 ngày bán hàng. Bộ từ khóa sự cố (5.4b) chạy trên 40 review này sẽ báo kết quả thật ở giai đoạn trích dữ kiện; dù kết quả ra sao, mẫu < 14 ngày nên Pain = **chưa rõ (mẫu quá ngắn)**.
- **Intent:** không có bài đăng hay tín hiệu đổi xưởng nào gắn với shop này → **chưa rõ**.
- Không đọc thêm review trả phí ở P0.

### Bước 7: Contactability [thật]

`Chưa tìm thấy`: không có website, email hay link nào được ghi trong tool. (Website chính thức có tồn tại theo nguồn bạn gửi, nhưng chưa phải kênh kinh doanh phù hợp cho tới khi có trang liên hệ nhà cung cấp được ghi nhận.)

### Bước 8: Quyết định hiện tại

- Fit `cao`, Intent `chưa rõ` → ô **D: Watchlist**. Pain `chưa rõ` nên không nâng.
- Mâu thuẫn "SwiftPOD ↔ nhà máy riêng" thuộc nhận định "xưởng đang dùng", **không** phải điều kiện quyết định của D → **không chặn**, chỉ hiện ở mục phản chứng.
- **Điểm dừng trung thực:** chưa có thẻ cơ hội cho Sales xem ngay. Shop vào Watchlist với lý do rõ và 2 loại cơ hội phụ được ghi nhận.
- Việc đang có: 6 việc `bootstrap` thông số ornament (bước 3, dùng chung); chép lại số "sales" theo nhịp Watchlist (bước 5).

### Thẻ hiển thị [thật, không thêm tình tiết]

> **PersonalizationMall · quà cá nhân hóa (ornament, drinkware, thêu…) · Watchlist**
>
> **Lý do theo dõi.** Fit cao (khoảng 327 đơn/ngày theo tháng trước, đang hoạt động). Chưa có tín hiệu nhu cầu.
>
> **Đã biết.** Có nhà máy riêng tại Bolingbrook, IL; nhận đề xuất sản phẩm từ nhà cung cấp ngoài; có dùng phôi bán thành phẩm (người nhập 21/12, nguồn: trang chính thức). Gửi hàng từ Bolingbrook cho cả hàng thêu lẫn resin (2 listing, 13/12). Ornament vé concert: acrylic, khoảng 4 × 2 in, dây ruy băng (13/12).
>
> **Chưa biết.** Nhóm hàng nào làm trong nhà, nhóm nào nhận từ ngoài. Thông số ornament của 6 xưởng trong danh bạ. Lời chê (40 review chỉ phủ khoảng 1 ngày). Kênh liên hệ nhà cung cấp.
>
> **Phản chứng cần kiểm tra (không chặn).** Ứng viên SwiftPOD chỉ dựa trên nơi gửi và ngày giao; nhà máy riêng giải thích nơi gửi tốt hơn.
>
> **Loại cơ hội ghi nhận.** Fulfillment chính: thấp. Cung cấp phôi, mở rộng sản phẩm: đáng xem khi xưởng mình có hàng phù hợp.
>
> **Việc tiếp theo.** Đợi sự kiện (bài đăng, review sự cố) hoặc lần chép số "sales" sau 7 ngày. Sales có thể tìm trang liên hệ nhà cung cấp của doanh nghiệp nếu muốn chào phôi.

---

## 12. Chuyển dữ liệu và đường lùi

1. **Chỉ thêm bảng và cột mới** (`addCol`, `CREATE TABLE IF NOT EXISTS`). Không xóa hay đổi nghĩa cột cũ.
2. **Chép dữ liệu cũ sang (backfill)**, chạy lại nhiều lần vẫn ra cùng kết quả, giữ ID nguồn:

| Bảng cũ | Sang |
|---|---|
| `lead_snapshots` | `lead_obs` (`sales_total`, `review_count`, `est_monthly` = estimated) |
| `lead_evidence` | `lead_obs` (6 loại); `description` sinh `lead_listings` + `page_id` |
| `lead_review_runs` | `lead_obs` (`review_window`) |
| Nhãn pain trong `lead_reviews` | `lead_obs` (`pain.*`), `occurred_at` = ngày review |
| `lead_shops.seller_id` | `lead_links` (`member_of`, status **`suggested`**, `by = legacy`). Không có dấu vết ai gộp nên **không** tự thành `confirmed`; Sales bấm xác nhận lại |
| `lead_shops.supplier_guess` | `lead_hypotheses` (`supplier_match` cấp shop, status theo luật mới); **không** tạo `lead_links` |
| `lead_shops.supplier_confirmed` | `lead_links` (`uses`, `confirmed`) — chỉ vì cột này do người nhập |
| `lead_shops.production_mode` | Quan sát `production.mode_legacy` (`estimated`), không tự thành nhận định đã xác nhận |

   - Quy tắc chung: **không quan hệ / nhận định cũ nào tự thành `confirmed`**, trừ những cột chỉ người nhập được.
   - Dữ liệu cũ không có ngày xảy ra thật thì `occurred_at` để **trống**. Không lấy ngày chép thay vào.
3. **Ghi song song:** các chỗ đang ghi bảng cũ ghi thêm `lead_obs`. Bảng cũ vẫn đầy đủ.
4. **Cờ theo workspace** `ffm_engine = v3`. Tắt cờ thì giao diện và chấm điểm quay về luồng cũ; dữ liệu mới vẫn tích lũy.
5. **Chạy so sánh** trên bản sao database rồi trên bản chạy, cho 22 shop:
   - Bảng cũ / mới cạnh nhau: Fit, Intent, hành động, đoán xưởng.
   - Riêng 8 shop đã có đoán xưởng: mọi chênh lệch phải có lý do (ví dụ "SwiftPOD 12%" thành "chưa rõ, phía xưởng trống").
6. **Kiểm sau backfill:** số dòng, trùng lặp, liên kết hỏng, tenant sai, kết quả hiển thị trước và sau.
7. **Sao lưu** trước khi triển khai, theo quy trình hiện tại.

---

## 13. Ca kiểm thử bắt buộc

| # | Ca | Kết quả mong đợi |
|---|---|---|
| 1 | Đọc trang thất bại giữa hai ngày có số sales | Không tạo mốc 0; dùng 2 lần đọc hợp lệ |
| 2 | Cùng một lần đọc vào hàng đợi 2 lần | Không nhân đôi quan sát, sự kiện hay cảnh báo |
| 3 | 1 trường khớp trên 10 trường | Hiện "khớp 1/1 · phủ 1/10 · chưa đủ căn cứ"; không `leading` |
| 4 | Hai nguồn chép cùng một template | Cùng `source_group`, tính 1 bằng chứng |
| 5 | Ảnh ghi 7 cm vùng in, mô tả ghi 8 cm phôi | Hai quan sát `qualifier` khác nhau; `incomparable`, không `conflict` |
| 6 | "Does not support double-sided printing" | `print_sides` = `negated`; không thành "hỗ trợ 2 mặt" |
| 7 | 30 listing chờ một bảng size của xưởng | 1 việc `supplier_research`; xong thì chạy lại 30 nhận định |
| 8 | Mọi ứng viên mâu thuẫn ở trường cứng | "Ngoài danh bạ" lên đầu, giữ lý do loại từng ứng viên |
| 9 | Một shop 2 xưởng cho 2 nhóm hàng | 2 dòng `uses` khác `scope`; không ghi đè cả shop |
| 10 | Seller đăng tìm xưởng rồi báo "đã xử lý xong" | Intent hạ hoặc đóng; lịch sử giữ nguyên |
| 11 | Sales từ chối vì giá xưởng mình cao | Lưu lý do thương mại; Intent không bị hạ |
| 12 | Hết ngân sách khi chưa xác minh | Dừng, `stop_reason` = ngân sách, `reopen_on` = tháng sau |
| 13 | Quan sát của workspace khác | Không hiện, không dùng để suy luận |
| 14 | DeepSeek trả câu trích không có trong nguồn | Loại dữ kiện, ghi log |
| 15 | DeepSeek trả ID quan sát không tồn tại | Loại đầu ra, ghi log |
| 16 | Review mẫu phủ < 14 ngày | Pain = chưa rõ (mẫu ngắn), không phải 0; Intent không đổi |
| 17 | Nhóm hàng g xác nhận `in_house` | `supplier_match` nhóm g = `not_applicable`; fulfillment nhóm g hạ ưu tiên; nhóm khác và `blank_supply` / `product_expansion` không bị đóng |
| 18 | Listing biến mất 1 lần đọc | `gone_unverified` + 1 việc kiểm tra; không cảnh báo "bỏ xưởng" |
| 19 | Tắt cờ `ffm_engine` | Giao diện và điểm quay về luồng cũ, không lỗi |
| 20 | Có nhà máy + nhận phôi từ ngoài (PersonalizationMall) | Cả shop `hybrid`; mọi nhóm hàng `unknown`; shop không bị đóng |
| 21 | Chưa xưởng nào có thông số | `no_supplier_data`; sinh việc `bootstrap`, không dừng vì IG thấp |
| 22 | Một trang catalog giúp 12 listing | Việc `bootstrap` có đòn bẩy `cao`, đứng trước việc giúp 1 listing |
| 23 | 8 thông số khớp, cùng một mô tả template | Similarity tính đủ 8 trường; independence = 1; độ tin tối đa `medium` |
| 24 | Seller ghi "approximately 4 in", xưởng ghi 4,25 in | Kích thước: dung sai xấp xỉ max(5 mm, 8%) → `approx` (0,6); không phải `exact` |
| 25 | Seller ghi 11 oz, xưởng ghi 12 oz | Dung tích không có bước làm tròn → `conflict` |
| 26 | Mọi tổ hợp đầu vào của hàm trạng thái `supplier_match` | Luôn trả một trong 10 trạng thái mục 5.3 |
| 27 | Ornament tròn có diameter, không có width × height | Mẫu số vẫn 17; không cộng hai trường kích thước |
| 28 | Review 5 sao "they sent a replacement quickly" | Pain có dấu hiệu sự cố (`replacement`); Intent không đổi |
| 29 | Review 5 sao "nothing was damaged" | Không tính sự cố (phủ định) |
| 30 | Fit 60, Intent vừa | Ô "Watchlist ưu tiên", không rơi vào trường hợp thiếu |
| 31 | Seller hỏi giá blanket, xưởng mình làm blanket, có kênh; xưởng cũ chưa xác minh | Hành động A, không bị chặn |
| 32 | Mâu thuẫn ở quy mô (volume) với hành động A | Chuyển "Kiểm tra mâu thuẫn trước" |
| 33 | Bài đăng MXH mới khớp website riêng của seller đã có | Đánh giá lại ngay (không chờ lịch); hai bài trong 10 phút chỉ đánh giá 1 lần |
| 34 | Bài đăng khớp tên shop gần đúng | Chỉ tạo gợi ý liên kết; không đánh giá lại |
| 35 | Hai workspace sinh cùng một việc nghiên cứu | Hai việc riêng; không gộp xuyên workspace |
| 36 | Seller cũ đã gộp (dữ liệu trước nâng cấp) | Backfill thành `suggested`, không `confirmed` |
| 37 | Agent hết giờ 2 lần khi đọc catalog | `failed_transient`, thử lại có giãn cách; không ghi "không tìm thấy" |
| 38 | Trang đọc được nhưng không có độ dày | `not_found` cho trường đó, gắn lần đọc `ok`; tính vào điều kiện dừng 3 |
| 39 | Hai shop Etsy cùng seller, một shop có số đo 7 ngày, shop kia chỉ có "tháng trước" | Không cộng volume; hiển thị riêng, ghi lý do khác kỳ |

Kiểm thử chạy trên **bản sao database** theo quy trình hiện tại (`dbcopy`, `DATA_DIR` riêng, `RADAR_NO_SCHEDULER=1`).

**Tái lập được:** các ca dùng **snapshot cố định**: một file database sao chép ngày 21/12 đặt trong thư mục test, cộng các bộ dữ liệu nhỏ dựng tay cho từng ca. Mọi hàm tính nhận "giờ hiện tại" làm tham số, test đặt cố định `now = 2026-12-21T12:00:00Z`. Chạy hai lần phải ra cùng kết quả.

---

## 14. Tiêu chí nghiệm thu P0

1. Mở PersonalizationMall thấy đúng nội dung mục 11 (Watchlist, `hybrid`, `no_supplier_data`): mỗi dòng "Đã biết" mở được nguồn và ngày; dữ kiện người nhập có nhãn riêng.
2. Truy ngược được một con số volume tới các quan sát và lần đọc gốc.
3. Ma trận độ đầy đủ danh bạ hiển thị đúng [thật]: ornament 0/6, mã phôi 2/37…
4. Sau khi nạp thông số cho ít nhất 1 xưởng (thủ công hoặc qua việc Agent), so khớp listing chạy lại tự động và hiện đúng `match` / `unknown` / `incomparable`.
5. Hàng đợi nghiên cứu gộp được việc trùng (ca 7) và dừng đúng (ca 12, 17).
6. 39 ca kiểm thử mục 13 qua trên bản sao.
7. Bảng so sánh cũ / mới cho 22 shop: mọi chênh lệch có lý do.
8. Không báo "độ chính xác đoán xưởng" ở bất kỳ đâu khi chưa có nhãn xác nhận.

**Đo được ngay khi chưa có đáp án xưởng thật:**
- Tỷ lệ đọc thành công.
- Số trường trích được trên mỗi listing.
- Tỷ lệ trích đúng trên mẫu có người kiểm (đề xuất: người kiểm 30 listing).
- Độ phủ catalog 6 xưởng ornament.
- Số việc trùng được gộp.
- Chi phí cho một lần bổ sung bằng chứng **có làm đổi nhận định**.

Luôn báo kèm mẫu số.

---

## 15. Chi phí dự kiến

| Khoản | Ước tính | Ghi chú |
|---|---|---|
| DeepSeek Extractor | Khoảng 1.500–3.000 token / listing | Chỉ chạy phần luật cố định không bắt được. Đo thật ở bước 3 rồi báo lại |
| DeepSeek Researcher / Reviewer | Vài lần / ngày | Chỉ với lead hành động 1–3 |
| Lượt Agent | Watchlist khoảng 10–20 shop × 1 lần/tuần + việc `research` gom theo trang | Agent miễn phí nhưng có giới hạn mỗi lượt; gom câu hỏi để mở ít trang |
| Nguồn dữ liệu trả phí | Đọc review 1–3 sao 90 ngày: 4 lượt / shop | Tháng 12 đã hết lượt; dùng khi có ngân sách |
| Công nhập catalog xưởng | Ornament: 6 xưởng × khoảng 5–8 trường | Agent đọc trang catalog công khai; phần còn thiếu thì người nhập, có nguồn |
| Công cụ mới trả phí | **0** | Không mua thêm gì ở P0 |

---

## 16. Phân kỳ

### P0: nền móng và một luồng hoàn chỉnh trên dữ liệu Etsy thật

| Bước | Việc | Phụ thuộc | Đầu ra để review |
|---:|---|---|---|
| 1 | Bảng `lead_listings`, `lead_variants`, `lead_links`, `ffm_supplier_products` + chuyển dữ liệu | — | Sơ đồ + bảng đối chiếu trước / sau |
| 2 | `lead_obs`, `lead_reads`, ghi song song, từ điển signal | 1 | Truy ngược một thay đổi Etsy |
| 3 | Nạp thông số ornament (acrylic + ceramic) của 6 xưởng | Song song với 1–2 | Ma trận độ đầy đủ |
| 4 | Trích dữ kiện (luật + DeepSeek + kiểm câu trích) | 2 | Tỷ lệ trích đúng trên 30 listing có người kiểm |
| 5 | So khớp cấp listing + phản chứng + "Tự sản xuất" / "Ngoài danh bạ" | 3, 4 | Bảng so khớp cho các listing đã chép |
| 6 | Lớp quyết định: Confidence, Coverage, Contactability, bảng hành động, Watchlist | 2, 5 | Mục 11 hiển thị đúng |
| 7 | `lead_research` + loại việc Agent `research` + điều kiện dừng | 5, 6 | Một vòng: sinh việc → Agent → chạy lại → dừng |
| 8 | Giao diện (mục 10) + cờ `ffm_engine` | 6, 7 | Chụp màn hình + bảng so sánh cũ / mới |

### P1: mở nguồn (sau khi P0 nghiệm thu)

- **Shopify, thử 10 store** (chờ bạn duyệt phạm vi).
  - Chọn store POD (personalized gifts, ornament, canvas, blanket, tumbler).
  - Mỗi store thử lần lượt các nguồn công khai: catalog JSON, sitemap, trang sản phẩm, dữ liệu có cấu trúc trên trang, Help Center / FAQ / chính sách.
  - Đọc D0, D7, D14. Không vượt chặn, không đăng nhập, đọc thưa.
  - Báo: store thử được, trường lấy được, lỗi và nguyên nhân, thời gian, trường nào làm đổi nhận định.
  - Dữ liệu vào đúng `lead_obs` với `platform = shopify`. Không phải xây lớp mới.
- Gắn dữ liệu quảng cáo sẵn có của mảng Mạng XH cho brand có bằng chứng liên kết.
- Reddit qua RSS công khai: kiểm tra điều kiện sử dụng trước.

### P2: khi có lịch sử và dữ liệu đối chứng

TikTok Shop (khả năng truy cập và chi phí), so ảnh, biến động đồng thời, tìm ngược xưởng chưa biết, cấu trúc giá biến thể.

**Dữ liệu chuẩn bị ngay cho P2 (rẻ):** giá từng biến thể, trạng thái mở bán, ngày ra listing, URL ảnh (không lưu ảnh). Tất cả đã nằm sẵn trong khung `lead_obs` khi nguồn có.

---

## 17. Cần chốt trước khi code

1. **Trọng số Fit mặc định mới** (40 / 25 / 15 / 10 / 10) và **tách "liên hệ được" thành nhãn Contactability**: đồng ý không?
2. **Shopify 10 store**: duyệt phạm vi ở mục 16 để chạy khi tới P1.
3. **Catalog xưởng:** Agent đọc trang catalog công khai của 6 xưởng ornament; phần thiếu thì người nhập, có nguồn. Token Printify để sau, không chặn P0.
4. **Người vận hành xin tham gia cộng đồng**, Agent chỉ đọc nguồn trong danh sách được phép: xác nhận tách vai như vậy.

---

## 18. Thay đổi sau góp ý 21/12 (đã đưa vào các mục trên)

| # | Góp ý | Đã sửa ở |
|---|---|---|
| 1 | Mô hình sản xuất 4 giá trị, theo nhóm hàng; tự sản xuất chỉ hạ fulfillment tương ứng | 5.4a, 7.3 (điều kiện 2), 11 (bước 4b, 8), ca 17, 20 |
| 2 | Bootstrap dữ liệu xưởng, tách khỏi phân biệt ứng viên; ưu tiên việc giúp nhiều listing | 7.1 (`purpose`), 7.2a, ca 21, 22 |
| 3 | Similarity / Coverage / Evidence Independence; 6 mức khớp; dung sai theo loại thông số; đủ trạng thái; mẫu số 17 | 5.3, ca 23–27 |
| 4 | Pain tách khỏi Intent; từ khóa sự cố trong review 4–5 sao; không tăng chi phí đọc | 5.4b, 6.1, ca 16, 28, 29 |
| 5 | Ma trận đủ 16 ô; chỉ chặn khi mâu thuẫn ở điều kiện quyết định | 6.2, ca 30–32 |
| 6 | Đánh giá lại theo sự kiện, giữ lịch định kỳ | 6.2 (cuối), ca 33, 34 |
| 7 | Loại cơ hội: chỉ dự phòng cấu trúc | 6.2b |
| 8 | Dedupe theo workspace; không tự `confirmed`; lỗi tạm thời ≠ không tìm thấy; phủ định trước khi dùng; volume cùng kỳ; snapshot cố định | 4.2, 5.3, 7.1, 7.3, 12, 13, ca 35–39 |
| 9 | Một luồng P0 chạy thật trước; báo cáo sau mỗi giai đoạn | Mục này |

**Mẫu báo cáo sau mỗi giai đoạn:** đã làm gì · kết quả kiểm tra trên dữ liệu thật · số liệu trước / sau · lỗi hoặc vấn đề phát hiện · giả thuyết chưa chứng minh được.
## 19. Nhật ký triển khai P0

### Bước 1–2 (21/12): thực thể, quan hệ, lần đọc, quan sát — đã chạy trên bản chính

- Bảng mới: `lead_listings`, `lead_variants`, `ffm_supplier_products`, `lead_links`, `lead_reads`, `lead_obs`, `lead_opportunities`; cờ `workspaces.ffm_engine` (mặc định `v2` = luồng cũ). Code: `server/services/obs.ts`.
- Ghi song song ở: Agent nộp trang shop / listing / review, Sales gửi trang, nguồn dữ liệu (số liệu shop, review 90 ngày), Agent báo lỗi đọc, lỗi tra cứu, gộp / tách seller, ô "Xưởng đang dùng". Lỗi ở lớp mới chỉ ghi log, không làm hỏng luồng cũ.
- Chép dữ liệu cũ chạy lúc khởi động, chạy lại không thêm dòng.
- Sao lưu trước khi triển khai: `data/backups/truoc-nen-mong-p0-b12-20261221`.
- Phát hiện khi làm: `lead_pages` chỉ giữ 20 trang gần nhất mỗi shop và `lead_evidence` ghi đè lần thấy gần nhất; vì vậy quan sát giữ câu trích riêng, không phụ thuộc trang gốc còn hay mất.
### Bước 3–4 (21/12): catalog xưởng, trích dữ kiện, sự cố trong review

**Code mới:** `server/services/extract.ts` (trích thông số: luật trước, DeepSeek cho phần còn thiếu, code kiểm câu trích / phủ định / phạm vi / phụ kiện; mô hình sản xuất theo nhóm hàng), `incidents.ts` (sự cố ẩn trong review mọi mức sao), `catalog.ts` (nạp catalog + ma trận so sánh), `derive.ts` (chạy luật sau mỗi lần Agent nộp trang / nguồn trả review và lúc khởi động; không gọi AI). Bảng `llm_usage` ghi token mỗi lần gọi AI. `lead_obs.context` giữ ngữ cảnh bằng chứng. Thời gian tham chiếu cố định cho kiểm thử: biến `RADAR_NOW`.

**Dữ liệu nguồn catalog:** `data/seed/catalog-ornament-20261221/` (thu từ trang công khai; câu trích đi qua công cụ đọc web có tóm tắt nên cần đối chiếu nguyên văn trước khi dùng làm bằng chứng cứng).

#### Năm nhận định sản xuất là năm tín hiệu riêng

| Nhận định | Tín hiệu | Ghi chú |
|---|---|---|
| Có nhà máy riêng | `production.facility` | Không suy ra nhóm hàng nào làm trong nhà |
| Có mua phôi bên ngoài | `production.blanks_sourced` | Mua phôi ≠ thuê ngoài sản xuất |
| Có tiếp nhận supplier mới | `production.external_suppliers` | Cửa vào cho blank_supply / product_expansion |
| Có thuê ngoài sản xuất (theo nhóm hàng) | `production.outsourced` + `productionByGroup()` | Câu tự khai chỉ tính cho đúng listing và đúng khâu; cả nhóm chỉ được gán khi mọi listing đã đọc (từ 2 trở lên) khai như nhau |
| Có nhu cầu thuê ngoài hiện tại | `production.outsourcing_need` | Thiếu căn cứ → `unknown`, không phải "không" |

#### Ngữ cảnh tối thiểu của bằng chứng (vì `lead_pages` chỉ giữ 20 trang/shop)

Mỗi quan sát giữ: câu trích, tiêu đề listing, mục (dòng tiêu đề "Details:", "Sizes:"…), biến thể (vd "11 oz"), dòng trước / sau (≤160 ký tự), lúc đọc, cờ xấp xỉ. Catalog xưởng giữ thêm phạm vi (`product` / `variant:` / `accessory:`) và cờ "giá trị diễn giải" khi người thu thập không chép nguyên văn nhưng câu trích chuẩn hoá ra cùng giá trị.

#### Chiến lược chọn 10–20 listing đại diện / shop (đề xuất, chưa code)

Hiện tại Agent đọc 4 listing khác nhóm hàng / shop, chọn theo thứ tự hiển thị. Trên 25 listing đã có: 3 là file số (không có phôi), 7 không xếp được nhóm hàng, chỉ 1 là ornament. Đề xuất:

1. **Không mở listing để chọn:** chỉ dùng thông tin trên lưới trang shop (tiêu đề, giá, nhãn Bestseller / Popular now, số sao, mục shop).
2. **Bỏ trước:** file số (SVG / PNG / license / printable), nhóm hàng xưởng không làm (theo Hồ sơ xưởng).
3. **Hạn mức theo nhóm hàng:** tối đa 3 nhóm, ưu tiên nhóm có trong năng lực xưởng và chiếm nhiều listing nhất trên lưới; mỗi nhóm 3–5 listing.
4. **Trong mỗi nhóm, chọn theo vai:** 1–2 bestseller / nhiều review (đại diện volume); 1 listing có tiêu đề nhiều thông số (chất liệu, cỡ, mặt in) để so khớp; 1 listing mới (id lớn nhất trong nhóm) để thấy thay đổi gần đây; 1 listing đặc thù (biến thể nhiều hoặc chất liệu lạ) — loại dễ phân biệt xưởng.
5. **Dừng sớm:** khi mỗi nhóm đã có ≥ 2 listing độ phủ thông số ≥ 50% → không đọc thêm.
6. **Trần:** 20 listing / shop / lần, và theo lượt Agent còn lại trong tháng.

#### Kết quả trên dữ liệu thật (bản sao 21/12)

- 25 listing: 18 có nhóm hàng sẵn; DeepSeek phân loại 7 còn lại: 2 vào nhóm đã có (jewelry, textile), 3 "ngoài danh mục" (đá trang trí, thớt gỗ, dao khắc), 1 file số, 1 không đủ căn cứ. 3 listing bị loại khỏi trích thông số vì là file số.
- Catalog: 4/6 xưởng có dữ liệu (Merchize, Printway, JetPrint, BurgerPrints); Printify trang catalog không đọc được (trang dựng bằng script), PODpartner không có ornament. 130 thông số có nguồn; 16 bị loại (không có giá trị trong câu trích, thông số của phụ kiện, trường ngoài bảng).
- ~~Review: 233 review có chữ → 7 có sự cố, trong đó 1 review 5★ có sự cố ẩn (đã được shop gửi lại); 6 review là mua lại vì hài lòng (không tính sự cố). Pain tách khỏi Intent: không cộng vào Intent.~~ Đã đính chính ở mục 20.1.
- PersonalizationMall: báo cáo 10-K của công ty mẹ cũ xác nhận Bolingbrook là cơ sở sản xuất; mua phôi / nhận supplier mới chỉ có từ người dùng; thuê ngoài và nhu cầu hiện tại: chưa có căn cứ. **Dữ kiện mới:** PersonalizationMall đã được bán cho PlanetArt (tin 19/10/2026) — chủ mới có thể đổi cách sản xuất; mọi nhận định cũ về shop này cần đánh giá lại.

## 20. Mục 11: khám phá sản phẩm từ review, năng lực vận hành và so khớp (22/12, chạy trên bản sao)

Code: `reviewProducts.ts`, `capability.ts`, `matching.ts`; sửa `incidents.ts` (incident-2), `extract.ts` (extract-2), `catalog.ts`, `obs.ts`, `db.ts`. Ảnh chụp dữ liệu: 235 review, 233 có chữ, 25 listing. Không gọi AI.

### 20.1. Đính chính kết quả bước 3–4

| Chỗ sai | Trước | Sau |
|---|---|---|
| Đồ uống sau khi bỏ file số | 5 listing, 4 shop | 4 listing, 3 shop: 3 tumbler, 1 mug |
| Review #2 (5★) | Hàng lỗi, làm lại | Tracking báo đã giao, khách chưa nhận; shop đã gửi lại; chưa rõ khách đã nhận hàng thay chưa |
| A1GraphicsLtd in tại xưởng | Cả nhóm acrylic tự sản xuất | Chỉ khâu in của listing #5; cả nhóm chưa rõ |
| Tiêu đề bài PlanetArt | Suy từ URL | Đã đọc lại bài gốc 22/12: tiêu đề đúng, thương vụ đã hoàn tất. Câu trích chưa đối chiếu từng ký tự |
| Listing #8 (A1Graphics) | Biển | Thảm cửa |
| 7 thông số catalog | Đọc nhầm đơn vị ("4 × 3 in" thành 40 mm); "not customizable" thành cắt riêng | Đã chuẩn hoá lại |
| Số review có sự cố | 7 | 63 (luật cũ bỏ sót "chưa nhận hàng", màu, kích thước, khó đọc) |

Mọi bản sửa là dòng mới trỏ `supersedes_id` về dòng cũ. Đọc dữ liệu đang hiệu lực qua view `lead_obs_active`.

### 20.2. Review nghi không phải chép nguyên văn

109 review do Agent nộp ngày 12/12 (A1GraphicsLtd 40, NewMoonBeginnings 40, YourWeddingPlace 29) có cùng một tên sản phẩm mỗi shop và gần như chỉ có câu khen chung chung. Đây là dấu hiệu nghi ngờ, chưa phải kết luận. Chúng bị gác khỏi phân tích, không xoá, chờ người mở trang shop đối chiếu.

Soát dấu vết 22/12: 98/109 review ghi người viết là "Etsy buyer" (PersonalizationMall cùng đợt: 4/40); mỗi shop chỉ một sản phẩm dù bán hàng nghìn listing; NewMoonBeginnings và A1GraphicsLtd có nhiều ngày đúng 10 review. Đưa vào hay bỏ ra không đổi số đơn/ngày, chỉ đổi nhãn độ tin: A1GraphicsLtd "cao" thành "vừa", NewMoonBeginnings "thấp" thành "vừa".

Lỗi khác tìm thấy, chưa sửa: `toDate` trong `ffm.ts` đổi "Dec 11, 2026" thành 2026-12-10 (lệch múi giờ), nên ngày của 159 review Agent chép sớm hơn một ngày. Khoá chống trùng chứa ngày, nên khi sửa phải chuyển cả dữ liệu cũ.

Chưa triển khai: `refreshDerived` trên bản chính chỉ chạy khi `settings.ffm_derive = 'on'`.

### 20.3. Quy tắc

- Tên trong review chứng minh sản phẩm từng được bán, không chứng minh còn bán. File số xét trước. Mẫu chỉ gồm review 1–3 sao không dùng đo cơ cấu.
- Thông số đang bán và yêu cầu bắt buộc của seller là hai dữ kiện. Chỉ yêu cầu bắt buộc bị vi phạm mới ra Incompatible.
- Trạng thái: vi phạm → Incompatible; thiếu dữ kiện quyết định → Unknown; khác lớn → Alternative; khác nhỏ → Compatible; còn lại Exact. Khác dòng (acrylic / ceramic, tumbler / mug) thì không so.
- Kỹ thuật, tiến độ, chi phí là ba kết luận riêng. Thiếu một trong hai giá, giá hết hạn hoặc chưa rõ thị trường thì không nói tiết kiệm.
- Sự cố chỉ thành cơ hội khi có từ 2 nguồn độc lập trên cùng dòng sản phẩm hoặc 3 nguồn trên cả shop, và khâu sản xuất / giao hàng tác động được.
- `data_kind`: `real` khách thật, `test` xưởng đóng vai khách, `demo` giả lập. Danh sách cho Sales (`salesCards`) chỉ đọc `real`.

### 20.4. Chưa làm

Màn hình thẻ trong app; nạp SKU và chính sách thật; đối chiếu nguyên văn câu trích catalog; DeepSeek đối chiếu sự cố theo luật mới; đọc các listing trong danh sách cần đọc.
