# Thiết kế: Đoán xưởng đang dùng v2

Ngày 12/12/2026. Áp dụng cho phân hệ Tìm khách FFM, mọi khách (không riêng Printbelle).

## 0. Vì sao làm

Dữ liệu thật của 7 shop Printbelle cho thấy ba lỗ hổng:

1. **Agent tóm tắt mô tả** thay vì chép nguyên văn. Task yêu cầu nguyên văn tối đa 3000 ký tự, nhưng Agent nộp đoạn 150–240 ký tự đã viết lại. Kết quả: dấu vết mạnh nhất (câu chép từ catalog xưởng) gần như không bao giờ khớp.
2. **Ngày giao dự kiến bị bỏ phí.** Agent đọc được "Order today to get by Dec 16–28" nhưng code chỉ hiểu dạng "1–3 business days".
3. **Khi bằng chứng yếu, các xưởng hoà nhau.** Mọi xưởng khởi đầu bằng nhau, nên shop chỉ có dấu vết "gửi từ Anh" ra 3 xưởng × 18%.

Research (xem tin nhắn ngày 12/12) cho thấy các dấu vết mạnh nhất nằm ngay trên trang Etsy:

| Dấu vết | Ý nghĩa |
|---|---|
| Thành phố "Ships from" | ZIP gốc do app xưởng tự điền: Wilmington DE là Printify; Charlotte NC hoặc Coppell TX là Printful |
| Tên, cách viết và nơi của đối tác sản xuất | Customily bắt viết thường, ví dụ `printify`; "Oslo, Norway" là Gelato |
| Khối GPSR "Manufacturer" | Chỉ hiện khi nơi nhận ở EU |
| Câu catalog | Ví dụ "Blank product sourced from…" của Printful |
| Shop ở nước A gửi từ nước B | Dấu hiệu thuê xưởng |

Nguồn ngoài Etsy:
- Etsy API không trả nơi gửi hàng và đối tác của shop người khác.
- Tự viết tool cào Etsy thì bị DataDome chặn và trái điều khoản Etsy, nên không làm.

## 1. Nguyên tắc: tách "chép thô" và "phân tích"

```
 Trang Etsy ──► Agent (Muse) chỉ CHÉP NGUYÊN VĂN ──┐
            └─► Sales bấm "Gửi vào tool"/dán trang ─┤──► lead_pages (lưu thô)
                                                    │        │
                                                    │        ▼
                                                    │   Kiểm nguyên văn ──► nghi tóm tắt → giao Agent đọc lại 1 lần
                                                    │        │
                                                    │        ▼
                                                    └──► Tách dấu vết (server, luật cố định) ──► lead_evidence
                                                                 │
                                                                 ▼
                                                        Đoán xưởng (cả shop + theo loại sản phẩm)
```

- Agent và Sales chỉ đưa chữ thô. Mọi phân tích chạy ở server, nên có thể chạy lại khi luật đổi mà không cần đọc lại trang.
- DeepSeek không đi lấy dữ liệu (nó không có trình duyệt). Nó vẫn làm phần phân tích như hiện nay.

## 2. Thu thập

### 2.1 Task Agent "Đọc trang shop Etsy" v2

| Mục | Cũ | Mới |
|---|---|---|
| Số sản phẩm mỗi shop | 2 | **4**, ưu tiên các loại sản phẩm khác nhau (áo, cốc, tranh…) |
| Số shop mỗi việc | 8 | **6**, để thời gian mỗi việc tương đương |
| Mô tả | "nguyên văn" | **`description_raw`**: chép bằng công cụ đọc trang hoặc JavaScript (`innerText` của khối Description), giữ xuống dòng, ký tự đầu dòng (`.:`, `•`, `-`), tối đa 4000 ký tự. Cấm tóm tắt, dịch hay viết lại. Phần thông số cuối mô tả là quan trọng nhất |
| Ngày giao | `processing_time` | **`delivery_estimate`**: dòng "Order today to get by …" nguyên văn với nơi nhận US 10001. Thêm `processing_raw` ("Ready to ship in …") nếu có |
| Đối tác sản xuất | name, location, description | Thêm **`title`** (nhãn chung như "A print shop" khi shop ẩn tên); `name` giữ **nguyên cách viết hoa/thường** |
| GPSR | — | Với sản phẩm đầu tiên: đổi nơi nhận sang **Germany**, chép nguyên văn khối "Manufacturer / Responsible person / Product safety" vào **`gpsr`**, rồi đổi lại United States 10001. Chỉ đổi nơi nhận để xem |
| Nơi shop đặt | — | **`shop_location`**: dòng vị trí ở đầu trang shop (vd "Hanoi, Vietnam") |

Các trường cũ (`processing_time`, `description`) vẫn nhận để không vỡ khi Agent dùng skill cũ.

### 2.2 Kiểm nguyên văn

`descQuality(text)` cho ra một trong ba giá trị:
- `ok`: có từ 2 dòng trở lên, hoặc dài ≥ 600 ký tự, hoặc có ký tự đầu dòng.
- `suspect`: một đoạn duy nhất dưới 450 ký tự. Gần như chắc chắn là bản tóm tắt, vì mô tả hàng POD trên Etsy luôn có phần thông số.
- `page`: mô tả lấy từ cả trang do Sales dán, không tách được khối Description.

Khi có mô tả `suspect`:
1. Dấu vết vẫn được lưu nhưng gắn nhãn "nghi bị tóm tắt" (cột `lead_evidence.quality`).
2. `lead_shops.capture_quality = 'suspect'`. Shop được xếp đọc lại **một lần** ở việc kế tiếp, với payload `verbatim_retry: true`. Chỉ thử lại một lần nhờ cột `capture_retry_at`.
3. Câu trả lời khi Agent nộp có thêm "LƯU Ý: mô tả của shop X có vẻ bị tóm tắt…", giống cảnh báo mất dấu tiếng Việt hiện có.

### 2.3 Nút "Gửi vào tool" cho Sales (bookmarklet + dán)

Trang mới **/gui-trang-etsy**, chỉ người có quyền Biên tập dùng:

- **Bookmarklet.** Sales kéo nút vào thanh dấu trang. Khi đang xem trang Etsy, bấm nút này sẽ mở tab tool và trang Etsy gửi sang bằng `postMessage`: URL, tiêu đề, `innerText` (tối đa 60.000 ký tự), khối mô tả nếu tìm thấy, tên shop (link `/shop/…` đầu tiên).
  - Dùng `window.open` + `postMessage` thay vì `fetch` thẳng, vì Etsy có CSP chặn gọi ra ngoài.
  - Tab tool chỉ nhận tin nhắn có `origin` là `https://www.etsy.com`.
- **Dán.** Đường dự phòng: Sales bấm Ctrl+A, Ctrl+C trên trang Etsy, rồi dán vào ô cùng với URL.
- **Xem trước.** Server tách và hiện: shop khớp lead nào, Ships from, ngày giao, đối tác, GPSR, đoạn mô tả và chất lượng. Sales bấm **Lưu** để ghi.
- Sales xem trang như người dùng bình thường nên không phải cào, và dữ liệu nguyên văn 100%.

Luật tách chữ từ trang Etsy (`parseEtsyText`):

| Trường | Cách nhận |
|---|---|
| ships_from | dòng chứa `Ships from` |
| delivery_estimate | `Order today to get by …` hoặc `Arrives by …` |
| processing_raw | `Ready to ship in …` |
| partner | `makes this item with help from <tên>, <nơi>` hoặc khối "Production partners" |
| gpsr | 1–4 dòng sau `Manufacturer` / `Responsible person` / `Hersteller` |
| description | từ dòng `Description` tới dòng dừng (`Delivery and return policies`, `Shipping and return policies`, `Meet your seller`, `Reviews for this item`, `Report this item`); không thấy thì dùng cả trang (`page`) |
| shop | từ URL `/shop/<tên>` hoặc trường `shop` của bookmarklet |

### 2.4 Lưu thô: bảng `lead_pages`

`lead_pages(id, shop_id, url, kind 'listing'|'shop'|'page', captured_by 'agent'|'sales', user, raw TEXT (JSON hoặc chữ), quality, at)`

Dùng để tách lại dấu vết khi luật đổi, và cho Vận hành kiểm tra Agent đã chép gì.

## 3. Logic đoán

### 3.1 Dấu vết mới

| Dấu vết | Điểm |
|---|---|
| **Ngày giao** (đổi "Dec 16–28" ra số ngày tính từ ngày đọc): tổng số ngày shop báo so với số ngày xử lý + giao của xưởng | khớp **+0,8**, lệch rõ **−1,5** (xưởng châu Á mà shop giao ≤ 8 ngày; xưởng Mỹ mà shop giao ≥ 14 ngày) |
| **Đối tác: thành phố khớp xưởng** (Wilmington DE, Charlotte NC, Oslo…) | **+3**, tăng từ +1,5 khi chỉ khớp bang |
| **Đối tác: tên viết thường kiểu Customily** (`printify`, `gearment`…) | thêm lý do "tên dạng Customily", không cộng điểm riêng |
| **Đối tác: nhãn chung** ("A print shop", "Apparel printer"…) | không trừ điểm như tên lạ; ghi lý do "shop ẩn tên đối tác"; "Tự sản xuất" −1 |
| **GPSR: tên nhà sản xuất khớp xưởng** (gồm tên pháp nhân EU: Printful Latvia, Gelato AS…) | **+5** |
| **GPSR: nhà sản xuất là chính shop** | "Tự sản xuất" +1,5 |
| **Shop ở nước A nhưng gửi từ nước B** | "Tự sản xuất" −2, kèm lý do "thuê xưởng ở nước khác". Lấy nước của shop từ Alura hoặc `shop_location` |
| **Mô tả nghi bị tóm tắt** | Không đổi điểm; kết quả đoán ghi "N/M mô tả nghi bị tóm tắt, độ tin thấp" |

### 3.2 Thị phần làm điểm khởi đầu

Seed có thêm trường `share` (log-prior, ước lượng): Printify 0,6, Printful 0,5, Gelato 0,2, CustomCat 0,15; các xưởng khác 0; "Tự sản xuất" 0,2.

- Chỉ cộng cho xưởng **đã có ít nhất một bằng chứng**, để phá thế hoà. Thị phần không tự tạo ứng viên.
- Không ghi thị phần vào danh sách bằng chứng. Ghi chú trên giao diện: "khi bằng chứng ngang nhau, ưu tiên xưởng phổ biến trên Etsy".
- Đây là ước lượng, không phải số đo. Sẽ thay bằng số học từ shop đã xác nhận (giai đoạn 2).

### 3.3 Đoán theo loại sản phẩm

- Mỗi dấu vết của sản phẩm (mô tả, ships_from, ngày giao, GPSR) gắn với tiêu đề sản phẩm. Loại sản phẩm lấy theo `PRODUCTS` (áo, cốc…).
- Dấu vết cấp shop (đối tác, review, nước của shop) dùng chung cho mọi loại.
- Shop có từ 2 loại sản phẩm trở lên thì chấm riêng từng loại bằng cùng hàm chấm. Kết quả lưu trong `Guess.by_product: [{product, label, listings, top, unknown_p}]`.
- Kết quả cả shop vẫn giữ để tính điểm lead như cũ.

### 3.4 Giữ nguyên

- Cách đổi điểm ra % (softmax với ô "chưa rõ").
- Trần 95% cho xưởng và 85% cho "Tự sản xuất".
- Ngưỡng 40% để ghi shop là thuê xưởng hay tự sản xuất.
- Cảnh báo khi nghi shop đổi xưởng.

### 3.5 Danh bạ

| Xưởng | Bổ sung |
|---|---|
| Printful | vùng `US-CA:Chatsworth` (địa chỉ cũ hay bị khai); tên khác `Printful Latvia`, `Printful Inc`; câu catalog "blank product sourced from" |
| Gelato | vùng `NO:Oslo`; tên khác `Gelato AS`, `Gelato Group` |
| Printify | tên khác `Printify Inc`, `Printify, Inc.` |
| Các xưởng EU (Spreadconnect, MerchOne, Teemill, Prodigi) | tên pháp nhân làm tên khác |

## 4. Giao diện

### 4.1 Tab "Xưởng đang dùng" trong chi tiết lead

- Thêm bảng **Theo loại sản phẩm** (khi có ≥ 2 loại): mỗi loại một dòng, gồm loại sản phẩm, số sản phẩm đã đọc, lựa chọn đầu kèm %, và phần chưa rõ.
- Nếu có mô tả nghi bị tóm tắt: hiện thông báo vàng "2/4 mô tả có vẻ bị Agent tóm tắt nên câu catalog chưa so được; tool đã giao Agent đọc lại" (hoặc "đã đọc lại một lần").
- Danh sách dấu vết:
  - Nhãn cho loại mới: "Thời gian đặt → nhận", "Nhà sản xuất (GPSR, EU)", "Nơi shop đặt".
  - Nhãn "Agent" hoặc "Sales gửi".
  - Nhãn "nghi tóm tắt" trên từng mô tả bị nghi.
- Nút **"Gửi trang Etsy"** mở /gui-trang-etsy đã chọn sẵn shop này.
- Ghi chú dưới bảng: "Khi bằng chứng ngang nhau, ưu tiên xưởng phổ biến trên Etsy."

### 4.2 Trang /gui-trang-etsy

1. **Cài nút:** giải thích 2 dòng, kèm nút bookmarklet để kéo vào thanh dấu trang. Link được dựng theo địa chỉ tool hiện tại: 127.0.0.1 hoặc domain ngrok.
2. **Dán:** ô URL, ô nội dung trang, nút "Đọc".
3. **Xem trước:** shop khớp (hoặc ô chọn lead), các trường đã tách, chất lượng mô tả, nút **Lưu vào lead**. Sau khi lưu, hiện kết quả đoán mới (top 3) và link mở lead.
4. Khi mở từ bookmarklet, ô dán tự điền và hiện xem trước luôn.

Trang Lead có thêm nút "Gửi trang Etsy" ở đầu trang. Trang Hướng dẫn thêm một mục.

## 5. API

| Route | Việc |
|---|---|
| `POST /leads/capture/parse` `{url, text, desc?, shop?, shop_id?}` | Tách dấu vết, tìm lead khớp, trả xem trước. Không ghi |
| `POST /leads/capture` (cùng body + `shop_id`) | Ghi `lead_pages` + `lead_evidence`, chạy đoán lại, trả kết quả đoán |

Cả hai cần quyền Biên tập và phân hệ FFM. Body tối đa 200 KB.

## 6. Dữ liệu

- `lead_pages` (mới).
- `lead_evidence.quality` (mới): `ok` / `suspect` / `page`.
- `lead_shops.capture_quality`, `lead_shops.capture_retry_at` (mới).
- Loại dấu vết mới: `delivery`, `gpsr`, `shop_location`.

## 7. Nộp đơn Etsy Open API (việc của người dùng, làm song song)

API chỉ cần key là đọc được mô tả nguyên văn, nơi shop đặt và nước gửi hàng (`getListing`, `findAllActiveListingsByShop`, `getShop`). Thành phố gửi hàng và đối tác sản xuất vẫn phải lấy từ trang.

Điều khoản API yêu cầu xin phép bằng văn bản nếu dùng cho phân tích, nên đơn cần ghi rõ:
- mục đích: tìm seller phù hợp cho dịch vụ fulfillment, liên hệ 1–1;
- không bán lại dữ liệu;
- không tự gửi tin nhắn.

Thời gian duyệt khoảng 1–3 tháng. Khi có key, thêm một nguồn chép thô thứ ba vào cùng đường ống ở mục 1.

## 8. Để sau (giai đoạn 2–3)

- Tự học câu đặc trưng từ shop đã xác nhận xưởng; lan kết quả sang các shop giống nhau.
- Hiệu chỉnh điểm và thị phần khi có khoảng 20–30 shop xác nhận.
- Đọc store Shopify cùng chủ (`/products.json`), tìm ảnh ngược bằng TinEye.
- Không làm: mò mã vận đơn, cào group Facebook, tự cào Etsy.

## 9. Kiểm tra

- Bộ test trên bản sao DB gồm:
  - đổi ngày giao (cùng năm, qua năm, một ngày);
  - kiểm nguyên văn;
  - `parseEtsyText` trên trang mẫu tự soạn theo nhãn Etsy;
  - luật mới: đối tác ở Wilmington → Printify, GPSR Printful Latvia, shop VN gửi từ US, nhãn chung;
  - thị phần phá thế hoà (A1GraphicsLtd);
  - đoán theo loại sản phẩm;
  - xếp đọc lại một lần.
- Chạy lại 3 bộ test cũ.
- Thử giao diện qua bản thử (vite 5174 → API 8790), gồm cả handshake bookmarklet giả lập bằng `postMessage`.
