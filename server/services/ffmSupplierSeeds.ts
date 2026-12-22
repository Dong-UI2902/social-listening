/**
 * Danh bạ xưởng in theo yêu cầu dùng chung cho mọi khách (khách có thể sửa/ẩn/thêm trong trang Danh bạ xưởng).
 * Chỉ ghi thông tin có nguồn công khai; mục chưa kiểm chứng ghi rõ trong notes.
 * regions: "US-TX" (bang), "US-TX:Dallas" (thành phố), "CN", "VN"… proc: số ngày xử lý thường gặp [min, max]; ship: số ngày giao tới khách.
 * fingerprints: câu/cụm từ đặc trưng trong mô tả sản phẩm mẫu của xưởng (chuỗi thường hoặc "/regex/").
 * facts: từng thông tin kèm nguồn và ngày kiểm; k = 'stated' (xưởng tự công bố) hoặc 'observed' (quan sát thật: review, Etsy, trang trạng thái).
 */
export type SupplierFact = { f: string; v: string; k: 'stated' | 'observed'; src: string; url?: string; d: string };
export type SupplierSeed = {
  key: string; name: string; aliases?: string[]; kind?: 'platform' | 'factory' | 'network';
  country?: string; regions?: string[]; products?: string[]; proc?: [number, number]; ship?: [number, number];
  fingerprints?: string[]; blanks?: string[]; notes?: string; source?: string; facts?: SupplierFact[]; checked?: string;
};

const D = '2026-12-12';

/**
 * Điểm khởi đầu theo độ phổ biến trên Etsy (log-prior, ƯỚC LƯỢNG, không phải số đo): chỉ cộng cho xưởng đã có ít nhất một bằng chứng,
 * để phá thế hoà khi bằng chứng ngang nhau. Sẽ thay bằng số học từ shop sales đã xác nhận.
 */
export const SUPPLIER_SHARE: Record<string, number> = { printify: 0.6, printful: 0.5, gelato: 0.2, customcat: 0.15 };
export const SELF_SHARE = 0.2;
const PV = (slug: string) => `https://podverdict.com/providers/${slug}/`;

/** Nguồn: trang trợ giúp của từng xưởng + Etsy, ~80 sản phẩm Etsy đọc trực tiếp, các trang so sánh POD (12/2026). */
export const SUPPLIER_SEEDS: SupplierSeed[] = [
  {
    key: 'printify', name: 'Printify', aliases: ['Printify Inc', 'Printify, Inc.'], kind: 'network', country: 'US', regions: ['US-DE:Wilmington', 'LV', 'EE'],
    products: ['apparel', 'drinkware', 'wallart', 'ornament', 'textile', 'acrylic', 'phonecase', 'bag', 'mat', 'puzzle'], proc: [1, 4],
    fingerprints: ['/(^|\\n)\\s*\\.: /', 'honson ventures', 'this classic unisex jersey short sleeve tee fits like a well-loved favorite', 'the tear-away label minimizes skin irritations'],
    blanks: ['Bella+Canvas 3001', 'Gildan 18000', 'Gildan 18500', 'Comfort Colors 1717', 'Gildan 5000'],
    notes: 'Mạng nhiều xưởng in (khoảng 42 xưởng ở Mỹ). Printify hướng dẫn seller khai đối tác "Printify, Wilmington, DE"; ZIP gửi hàng mặc định 19801 nếu không dùng ZIP của xưởng in. Mô tả sản phẩm dòng bắt đầu bằng ".: " là dấu hiệu rất đặc trưng.',
    source: 'https://printify.com/etsy/',
    facts: [
      { f: 'Khai đối tác trên Etsy', v: 'Printify, Wilmington, DE', k: 'stated', src: 'Printify', url: 'https://printify.com/etsy/', d: '2026-12-10' },
      { f: 'Mô tả sản phẩm', v: 'Dòng bắt đầu bằng ".: "', k: 'observed', src: 'Sản phẩm Etsy đọc trực tiếp', d: '2026-12-10' },
    ],
    checked: '2026-12-10',
  },
  {
    key: 'printful', name: 'Printful', aliases: ['Printful Inc', 'Printful Latvia'], kind: 'factory', country: 'US',
    regions: ['US-NC:Charlotte', 'US-TX:Coppell', 'US-CA:Chatsworth', 'MX', 'LV', 'ES', 'CA', 'GB'],
    products: ['apparel', 'wallart', 'drinkware', 'bag', 'phonecase'], proc: [2, 5],
    fingerprints: ['this product is made especially for you as soon as you place an order', 'making products on demand instead of in bulk helps reduce overproduction', '/•\\s*fabric weight:/', 'blank product sourced from'],
    blanks: ['Bella+Canvas 3001', 'Comfort Colors 1717', 'Gildan 18000', 'Gildan 18500'],
    notes: 'Xưởng riêng: Charlotte NC, Coppell TX, Tijuana MX, Riga, Barcelona, Canada, Anh. Hay thấy khai "Printful, Chatsworth, CA" (địa chỉ cũ) nhưng gửi từ Charlotte, NC.',
    source: 'https://help.printful.com/hc/en-us/articles/360014067239',
    facts: [{ f: 'Xưởng', v: 'Charlotte NC, Coppell TX, Tijuana, Riga, Barcelona, Canada, Anh', k: 'stated', src: 'Printful', url: 'https://help.printful.com/hc/en-us/articles/360014067239', d: '2026-12-10' }],
    checked: '2026-12-10',
  },
  {
    key: 'gelato', name: 'Gelato', aliases: ['Gelato AS', 'Gelato Group'], kind: 'network', country: 'NO', regions: ['NO:Oslo', 'PL', 'US', 'GB', 'DE'],
    products: ['wallart', 'apparel', 'drinkware', 'paper'], proc: [1, 5],
    fingerprints: ['gelato says:', 'dronning eufemias gate'],
    notes: 'Trụ sở Oslo, chuyển đơn cho 140–250+ xưởng đối tác ở 32 nước, không có xưởng riêng. Hay khai "gelato, Oslo, Norway".',
    source: 'https://www.gelato.com/print-on-demand/etsy', checked: '2026-12-10',
  },
  {
    key: 'customcat', name: 'CustomCat', kind: 'factory', country: 'US', regions: ['US-MI:Detroit'],
    products: ['apparel', 'drinkware'], proc: [2, 3],
    notes: 'Detroit, MI. Chưa có câu mô tả đặc trưng đã kiểm chứng.', source: 'https://help.customcat.com/what-is-customcat',
    facts: [{ f: 'Xưởng', v: 'Detroit, MI', k: 'stated', src: 'PODSellers (bản đồ xưởng)', url: 'https://podsellers.com/pod-suppliers/', d: D }],
    checked: D,
  },
  {
    key: 'gearment', name: 'Gearment', kind: 'factory', country: 'US', regions: ['US-CA:Garden Grove', 'US-TX:Sugar Land', 'VN'],
    products: ['apparel', 'drinkware'],
    notes: 'Garden Grove CA và Sugar Land TX; PODSellers ghi thêm cơ sở ở TP.HCM. Thời gian xử lý và cách tích hợp Etsy chưa kiểm chứng.',
    source: 'https://gearment.com/about',
    facts: [
      { f: 'Xưởng', v: 'Garden Grove CA, Sugar Land TX', k: 'stated', src: 'Gearment', url: 'https://gearment.com/about', d: '2026-12-10' },
      { f: 'Cơ sở', v: 'TP. Hồ Chí Minh', k: 'stated', src: 'PODSellers (bản đồ xưởng)', url: 'https://podsellers.com/pod-suppliers/', d: D },
    ],
    checked: D,
  },
  {
    key: 'merchize', name: 'Merchize', kind: 'factory', country: 'VN', regions: ['VN', 'GB', 'AU'],
    products: ['apparel', 'ornament', 'acrylic', 'textile', 'drinkware', 'mat'], proc: [1, 7],
    notes: 'Xưởng chính ở Việt Nam, xưởng đối tác ở Mỹ/Anh/Úc/EU/TQ, văn phòng Mỹ ở Grand Prairie TX. PODVerdict ghi sản xuất 4–7 ngày làm việc từ VN, 3–5 ngày ở Mỹ/EU. Chưa có câu mô tả đặc trưng.',
    source: 'https://merchize.com/factory/',
    facts: [
      { f: 'Xưởng', v: 'Việt Nam + đối tác Mỹ/Anh/Úc/EU/TQ', k: 'stated', src: 'Merchize', url: 'https://merchize.com/factory/', d: '2026-12-10' },
      { f: 'Thời gian sản xuất', v: '4–7 ngày làm việc từ VN; 3–5 ngày ở Mỹ/EU', k: 'stated', src: 'PODVerdict', url: PV('merchize'), d: D },
    ],
    checked: D,
  },
  {
    key: 'printway', name: 'Printway', kind: 'factory', country: 'VN', regions: ['VN', 'US', 'PL'],
    products: ['acrylic', 'ornament', 'sign', 'apparel'], proc: [1, 3],
    notes: '3 xưởng ở Việt Nam, có năng lực ở Mỹ/Anh/TQ/Úc/EU (PODSellers ghi cơ sở ở Ba Lan). Đã thấy khai "Printway, Hanoi, Vietnam" trong khi gửi từ Delaware.',
    source: 'https://printway.io/',
    facts: [
      { f: 'Khai đối tác', v: 'Printway, Hanoi, Vietnam (gửi từ Delaware)', k: 'observed', src: 'Sản phẩm Etsy đọc trực tiếp', d: '2026-12-10' },
      { f: 'Cơ sở', v: 'Ba Lan', k: 'stated', src: 'PODSellers (bản đồ xưởng)', url: 'https://podsellers.com/pod-suppliers/', d: D },
    ],
    checked: D,
  },
  {
    key: 'dreamship', name: 'Dreamship', kind: 'network', country: 'US', regions: ['US-CA', 'CN', 'VN'],
    products: ['apparel', 'textile', 'jewelry', 'drinkware'], proc: [1, 3],
    notes: '30+ xưởng đối tác ở Bắc Mỹ/EU; PODSellers ghi California, đối tác ở Trung Quốc và Việt Nam.', source: 'https://help.dreamship.com/how-long-does-it-take-to-produce-my-order',
    facts: [{ f: 'Xưởng', v: 'California + đối tác TQ, VN', k: 'stated', src: 'PODSellers (bản đồ xưởng)', url: 'https://podsellers.com/pod-suppliers/', d: D }],
    checked: D,
  },
  {
    key: 'shineon', name: 'ShineOn', kind: 'factory', country: 'US', regions: ['US-FL:Lutz'],
    products: ['jewelry'], proc: [3, 5],
    notes: 'Trang sức kèm thiệp, nến. Sản xuất ở Lutz FL; xưởng EU (Amsterdam) đã đóng theo PrintOnDemandDirectory. 10/2024 ShineOn nói không có tích hợp Etsy trực tiếp.',
    source: 'https://printondemanddirectory.com/suppliers/shineon/',
    facts: [
      { f: 'Xưởng', v: 'Lutz, FL; xưởng EU đã đóng', k: 'stated', src: 'PrintOnDemandDirectory (CC BY 4.0)', url: 'https://printondemanddirectory.com/suppliers/shineon/', d: D },
      { f: 'Thời gian sản xuất', v: 'Áo 3–5 ngày làm việc', k: 'stated', src: 'PrintOnDemandDirectory (CC BY 4.0)', url: 'https://printondemanddirectory.com/suppliers/shineon/', d: D },
      { f: 'Xưởng', v: 'Florida + Hà Lan (thông tin cũ, mâu thuẫn)', k: 'stated', src: 'PODSellers (bản đồ xưởng)', url: 'https://podsellers.com/pod-suppliers/', d: D },
    ],
    checked: D,
  },
  {
    key: 'teelaunch', name: 'Teelaunch', kind: 'factory', country: 'US', regions: ['US-SD', 'US-NV:Sparks'],
    products: ['apparel', 'drinkware', 'jewelry', 'textile'], proc: [3, 7],
    notes: 'Trụ sở ghi South Dakota hoặc Sparks NV tuỳ nguồn; vị trí các xưởng chưa kiểm chứng.', source: 'https://support.teelaunch.com/portal/en/kb/articles/how-does-the-teelaunch-etsy-integration-work',
    facts: [
      { f: 'Thời gian sản xuất', v: '3–7 ngày làm việc', k: 'stated', src: 'PODVerdict', url: PV('teelaunch'), d: D },
      { f: 'Trụ sở', v: 'Sparks, NV', k: 'stated', src: 'MycroPod', url: 'https://mycropod.com/suppliers', d: D },
    ],
    checked: D,
  },
  {
    key: 'flashship', name: 'FlashShip', kind: 'factory', country: 'US', regions: ['US-TX:Richardson'],
    products: ['apparel'], proc: [1, 2],
    notes: 'Texas; Richardson TX chưa kiểm chứng (đã thấy "Ships from: Richardson, TX" trên hoodie in theo yêu cầu, chưa chắc là FlashShip).',
    source: 'https://wp.flashship.net/flashship-an-efficient-pod-fulfillment-solution',
  },
  {
    key: 'gooten', name: 'Gooten', kind: 'network', country: 'US', regions: ['US'],
    products: ['textile', 'apparel', 'wallart', 'drinkware'], proc: [1, 2],
    notes: 'Mạng 70–110+ xưởng đối tác, không có xưởng riêng.', source: 'https://www.gooten.com/print-on-demand/',
  },
  {
    key: 'spreadconnect', name: 'Spreadconnect', aliases: ['SPOD', 'Spreadshirt'], kind: 'factory', country: 'US', regions: ['US-NV:Las Vegas', 'DE'],
    products: ['apparel'], proc: [1, 2], notes: 'Sản xuất ở Mỹ tại Las Vegas NV; trụ sở Leipzig. SPOD là dịch vụ cùng nhà Spreadshirt.', source: 'https://apps.shopify.com/spreadconnect',
    facts: [{ f: 'Tốc độ', v: '95% đơn gửi trong 48 giờ', k: 'stated', src: 'PODVerdict', url: PV('spreadconnect'), d: D }],
    checked: D,
  },
  {
    key: 'prodigi', name: 'Prodigi', kind: 'factory', country: 'GB', regions: ['GB', 'US', 'NL'],
    products: ['wallart', 'paper'], proc: [1, 3], notes: 'Tranh in, khung, canvas. Xưởng riêng ở Anh, Mỹ, Hà Lan + 70 đối tác.', source: 'https://prodigi.com/faq/etsy',
    facts: [{ f: 'Thời gian gửi', v: '24–72 giờ', k: 'stated', src: 'PODVerdict', url: PV('prodigi'), d: D }],
    checked: D,
  },
  {
    key: 'apliiq', name: 'Apliiq', kind: 'factory', country: 'US', regions: ['US-CA:Los Angeles', 'US-PA:Philadelphia'],
    products: ['apparel'], proc: [5, 8], source: 'https://help.apliiq.com/portal/en/kb/articles/apliiq-x-etsy-getting-started-guide',
    facts: [{ f: 'Xưởng', v: 'Los Angeles, Philadelphia', k: 'stated', src: 'PODVerdict', url: PV('apliiq'), d: D }],
    checked: D,
  },
  // Xưởng in trong mạng Printify (seller thường khai "Printify", nơi gửi là của xưởng in).
  {
    key: 'monster-digital', name: 'Monster Digital', aliases: ['TSC Miami'], kind: 'factory', country: 'US', regions: ['US-FL:Miami', 'US-FL:Hialeah', 'MX'],
    products: ['apparel'], proc: [1, 1],
    notes: 'In cho Printify. Nhiều sản phẩm mô tả kiểu Printify gửi từ Hialeah, FL; có thể là xưởng này (chưa kiểm chứng).',
  },
  {
    key: 'swiftpod', name: 'SwiftPOD', kind: 'factory', country: 'US', regions: ['US-CA:San Jose', 'US-IL:Woodridge'], products: ['apparel', 'drinkware'], proc: [2, 5],
    notes: 'In cho Printify. Review trên Reddit có than đơn "kẹt ở khâu sản xuất".', source: 'https://printify.com/network-fulfillment-status/',
    facts: [
      { f: 'Thời gian sản xuất', v: '2–5 ngày làm việc (trang trạng thái mạng Printify)', k: 'observed', src: 'PODVerdict', url: PV('swiftpod'), d: D },
      { f: 'Xưởng', v: 'San Jose, CA', k: 'stated', src: 'PODVerdict', url: PV('swiftpod'), d: D },
    ],
    checked: D,
  },
  {
    key: 'district-photo', name: 'District Photo', kind: 'factory', country: 'US', regions: ['US-MD:Beltsville', 'US-PA', 'US-AZ'], products: ['wallart', 'paper', 'puzzle'],
    notes: 'In cho Printify. Cơ sở ở Maryland, Pennsylvania, Arizona theo PODSellers.', source: 'https://en.wikipedia.org/wiki/District_Photo',
    facts: [{ f: 'Xưởng', v: 'Maryland, Pennsylvania, Arizona', k: 'stated', src: 'PODSellers (bản đồ xưởng)', url: 'https://podsellers.com/pod-suppliers/', d: D }],
    checked: D,
  },
  { key: 'sensaria', name: 'Sensaria', kind: 'factory', country: 'US', regions: ['US-WA:Shelton'], products: ['apparel'], notes: 'In cho Printify.' },
  { key: 'dimona', name: 'Dimona Tee', kind: 'factory', country: 'US', regions: ['US-FL:Miami'], products: ['apparel'], proc: [1, 2], notes: 'In cho Printify (Miami/Dania FL).' },

  // ---- Bổ sung 12/12/2026 từ các trang so sánh POD (xuất hiện ở từ 2–3 trang trở lên). Chưa đọc trực tiếp sản phẩm Etsy. ----
  {
    key: 'merchone', name: 'MerchOne', aliases: ['merchOne'], kind: 'factory', country: 'LV', regions: ['LV', 'PL', 'DE', 'US'],
    products: ['apparel', 'wallart', 'drinkware', 'bag'], notes: 'Xưởng ở Latvia, Ba Lan, Đức, Mỹ. Chưa kiểm chứng trên Etsy.',
    facts: [{ f: 'Xưởng', v: 'Latvia, Ba Lan, Đức, Mỹ', k: 'stated', src: 'PODVerdict', url: PV('merchone'), d: D }], checked: D,
  },
  {
    key: 'printed-mint', name: 'Printed Mint', kind: 'factory', country: 'US', regions: ['US-AZ:Gilbert'], products: ['apparel'],
    notes: 'Gilbert, AZ. Chưa kiểm chứng trên Etsy.', facts: [{ f: 'Trụ sở', v: 'Gilbert, AZ', k: 'stated', src: 'MycroPod', url: 'https://mycropod.com/suppliers', d: D }], checked: D,
  },
  {
    key: 'inkthreadable', name: 'Inkthreadable', kind: 'factory', country: 'GB', regions: ['GB'], products: ['apparel', 'bag'],
    notes: 'Chỉ sản xuất ở Anh.', facts: [{ f: 'Xưởng', v: 'Anh', k: 'stated', src: 'PODVerdict', url: PV('inkthreadable'), d: D }], checked: D,
  },
  {
    key: 'teemill', name: 'Teemill', kind: 'factory', country: 'GB', regions: ['GB', 'US', 'DE'], products: ['apparel', 'bag'],
    notes: 'Áo hữu cơ, xưởng chính ở Anh, có xưởng ở Mỹ và EU.', facts: [{ f: 'Xưởng', v: 'Anh + Mỹ + EU', k: 'stated', src: 'PODSellers', url: 'https://podsellers.com/pod-suppliers/', d: D }], checked: D,
  },
  {
    key: 'podbase', name: 'Podbase', kind: 'factory', country: 'LT', regions: ['LT'], products: ['phonecase'],
    notes: 'Litva; ốp điện thoại và phụ kiện công nghệ.', facts: [{ f: 'Xưởng', v: 'Litva', k: 'stated', src: 'PrintOnDemandDirectory (CC BY 4.0)', url: 'https://printondemanddirectory.com/suppliers/podbase/', d: D }], checked: D,
  },
  {
    key: 'subliminator', name: 'Subliminator', kind: 'factory', country: 'CN', regions: ['CN', 'NL'], products: ['apparel', 'textile'], ship: [7, 14],
    notes: 'In tràn (all-over). Nguồn ghi TQ + Hà Lan, MycroPod ghi Bali: mâu thuẫn, chưa kiểm chứng.',
    facts: [{ f: 'Xưởng', v: 'Trung Quốc, Hà Lan', k: 'stated', src: 'PODSellers', url: 'https://podsellers.com/pod-suppliers/', d: D }], checked: D,
  },
  {
    key: 'podpartner', name: 'PODpartner', kind: 'factory', country: 'CN', regions: ['CN'], products: ['apparel', 'textile', 'drinkware', 'acrylic', 'ornament', 'jewelry'], ship: [7, 12],
    notes: 'Xưởng ở Trung Quốc.', facts: [{ f: 'Xưởng', v: 'Trung Quốc', k: 'stated', src: 'PrintOnDemandDirectory (CC BY 4.0)', url: 'https://printondemanddirectory.com/suppliers/podpartner/', d: D }], checked: D,
  },
  {
    key: 'tpop', name: 'TPOP', aliases: ['T-Pop'], kind: 'factory', country: 'FR', regions: ['FR'], products: ['apparel', 'bag', 'paper'],
    notes: 'Paris, Pháp; in hữu cơ.', facts: [{ f: 'Xưởng', v: 'Paris', k: 'stated', src: 'PrintOnDemandDirectory (CC BY 4.0)', url: 'https://printondemanddirectory.com/suppliers/tpop/', d: D }], checked: D,
  },
  {
    key: 'jetprint', name: 'JetPrint', kind: 'factory', country: 'CN', regions: ['CN'], products: ['apparel', 'textile', 'drinkware', 'jewelry', 'acrylic', 'ornament'], ship: [7, 12],
    notes: 'Hàng Châu, Trung Quốc.', facts: [{ f: 'Xưởng', v: 'Hàng Châu', k: 'stated', src: 'PrintOnDemandDirectory (CC BY 4.0)', url: 'https://printondemanddirectory.com/suppliers/jetprint/', d: D }], checked: D,
  },
  {
    key: 'inkedjoy', name: 'InkedJoy', kind: 'factory', country: 'CN', regions: ['CN'], products: ['apparel', 'textile', 'mat', 'bag'], ship: [7, 12],
    notes: 'Hàng Châu, Trung Quốc.', facts: [{ f: 'Xưởng', v: 'Hàng Châu', k: 'stated', src: 'PODSellers', url: 'https://podsellers.com/pod-suppliers/', d: D }], checked: D,
  },
  {
    key: 'yoycol', name: 'Yoycol', kind: 'factory', country: 'CN', regions: ['CN'], products: ['apparel', 'textile', 'bag'], ship: [7, 12],
    notes: 'Thâm Quyến, Trung Quốc.', facts: [{ f: 'Xưởng', v: 'Thâm Quyến', k: 'stated', src: 'PODSellers', url: 'https://podsellers.com/pod-suppliers/', d: D }], checked: D,
  },
  {
    key: 'printdoors', name: 'Printdoors', kind: 'factory', country: 'CN', regions: ['CN', 'US'], products: ['apparel', 'textile', 'drinkware'],
    notes: 'Trung Quốc + Mỹ.', facts: [{ f: 'Xưởng', v: 'Trung Quốc, Mỹ', k: 'stated', src: 'PODSellers', url: 'https://podsellers.com/pod-suppliers/', d: D }], checked: D,
  },
  {
    key: 'printkk', name: 'PrintKK', kind: 'factory', country: 'CN', regions: ['CN', 'US'], products: ['apparel', 'textile', 'drinkware', 'jewelry'],
    notes: 'Trung Quốc + Mỹ.', facts: [{ f: 'Xưởng', v: 'Trung Quốc, Mỹ', k: 'stated', src: 'PODSellers', url: 'https://podsellers.com/pod-suppliers/', d: D }], checked: D,
  },
  {
    key: 'tapstitch', name: 'Tapstitch', kind: 'factory', country: 'CN', regions: ['CN', 'US'], products: ['apparel'],
    notes: 'Trung Quốc + Mỹ.', facts: [{ f: 'Xưởng', v: 'Trung Quốc, Mỹ', k: 'stated', src: 'PODSellers', url: 'https://podsellers.com/pod-suppliers/', d: D }], checked: D,
  },
  {
    key: 'burgerprints', name: 'BurgerPrints', kind: 'network', country: 'US', regions: ['US', 'GB', 'VN', 'CN', 'IN'], products: ['apparel', 'drinkware', 'ornament', 'textile', 'acrylic'],
    notes: 'Xưởng ở Mỹ, Anh, EU, Việt Nam, Trung Quốc, Ấn Độ.', facts: [{ f: 'Xưởng', v: 'Mỹ, Anh, EU, VN, TQ, Ấn Độ', k: 'stated', src: 'PODSellers', url: 'https://podsellers.com/pod-suppliers/', d: D }], checked: D,
  },
  {
    key: 'interestprint', name: 'Interestprint', kind: 'factory', country: 'CN', regions: ['CN', 'US', 'AU'], products: ['apparel', 'textile', 'mat', 'bag'],
    notes: 'Mỹ, Úc, Trung Quốc.', facts: [{ f: 'Xưởng', v: 'Mỹ, Úc, Trung Quốc', k: 'stated', src: 'PODSellers', url: 'https://podsellers.com/pod-suppliers/', d: D }], checked: D,
  },
  {
    key: 'printbelle', name: 'Printbelle', kind: 'factory', country: 'CN', regions: ['CN', 'US', 'DE'],
    products: ['apparel', 'drinkware', 'jewelry', 'phonecase', 'wallart', 'textile', 'bag'], proc: [2, 5], ship: [7, 12],
    notes: 'Văn phòng ghi Wan Chai, Hong Kong (có nguồn ghi Hạ Môn); xưởng Mỹ, châu Âu, Trung Quốc; thành lập 2016. Thông tin giữa các trang và các bản ngôn ngữ chưa khớp.',
    facts: [
      { f: 'Văn phòng', v: 'Wan Chai, Hong Kong', k: 'stated', src: 'PrintOnDemandBusiness (tra tay)', url: 'https://www.printondemandbusiness.com/suppliers/printbelle/', d: D },
      { f: 'Xưởng', v: 'Mỹ, châu Âu, Trung Quốc', k: 'stated', src: 'PrintOnDemandBusiness (tra tay)', url: 'https://www.printondemandbusiness.com/suppliers/printbelle/', d: D },
      { f: 'Thời gian', v: 'Sản xuất 2–5 ngày; giao 7–12 ngày từ Trung Quốc tới Mỹ/Anh/EU', k: 'stated', src: 'PODSellers', url: 'https://podsellers.com/pod-suppliers/', d: D },
    ],
    checked: D,
  },
];
