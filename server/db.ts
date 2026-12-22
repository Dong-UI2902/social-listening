import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

export const DATA_DIR = path.resolve(process.env.DATA_DIR ?? 'data');
export const MEDIA_DIR = path.join(DATA_DIR, 'media');
mkdirSync(MEDIA_DIR, { recursive: true });

export const db = new DatabaseSync(path.join(DATA_DIR, 'app.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS competitors (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT,
  notes TEXT,
  is_self INTEGER NOT NULL DEFAULT 0,
  is_demo INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS channels (
  id INTEGER PRIMARY KEY,
  competitor_id INTEGER NOT NULL REFERENCES competitors(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  handle TEXT,
  url TEXT,
  collector TEXT NOT NULL DEFAULT 'muse',
  enabled INTEGER NOT NULL DEFAULT 1,
  last_collected_at TEXT,
  last_status TEXT
);
CREATE TABLE IF NOT EXISTS posts (
  id INTEGER PRIMARY KEY,
  competitor_id INTEGER NOT NULL REFERENCES competitors(id) ON DELETE CASCADE,
  channel_id INTEGER REFERENCES channels(id) ON DELETE SET NULL,
  platform TEXT NOT NULL,
  url TEXT NOT NULL UNIQUE,
  posted_at TEXT,
  type TEXT,
  caption TEXT,
  hashtags TEXT,
  mentions TEXT,
  paid_partnership INTEGER NOT NULL DEFAULT 0,
  media_url TEXT,
  screenshot TEXT,
  source TEXT,
  uncertain INTEGER NOT NULL DEFAULT 0,
  likes INTEGER, comments_count INTEGER, shares INTEGER, views INTEGER,
  metrics_at TEXT,
  topic TEXT, format TEXT, hook TEXT, products TEXT, promo TEXT,
  enriched_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_posts_comp_time ON posts(competitor_id, posted_at);
CREATE TABLE IF NOT EXISTS post_metrics (
  id INTEGER PRIMARY KEY,
  post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  observed_at TEXT NOT NULL,
  likes INTEGER, comments INTEGER, shares INTEGER, views INTEGER,
  UNIQUE(post_id, observed_at)
);
CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY,
  post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  likes INTEGER,
  kind TEXT, sentiment TEXT, topic TEXT,
  UNIQUE(post_id, text)
);
CREATE TABLE IF NOT EXISTS stories (
  id INTEGER PRIMARY KEY,
  competitor_id INTEGER NOT NULL REFERENCES competitors(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  text TEXT, link TEXT, promo_code TEXT, screenshot TEXT,
  UNIQUE(competitor_id, platform, observed_at, text)
);
CREATE TABLE IF NOT EXISTS ads (
  id INTEGER PRIMARY KEY,
  competitor_id INTEGER NOT NULL REFERENCES competitors(id) ON DELETE CASCADE,
  library_id TEXT NOT NULL UNIQUE,
  started_at TEXT, last_seen_at TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  platforms TEXT, format TEXT, body TEXT, headline TEXT, cta TEXT, landing_url TEXT,
  versions INTEGER, screenshot TEXT, media_url TEXT, countries TEXT,
  angle TEXT, product TEXT, offer TEXT, enriched_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS livestreams (
  id INTEGER PRIMARY KEY,
  competitor_id INTEGER NOT NULL REFERENCES competitors(id) ON DELETE CASCADE,
  platform TEXT, at TEXT, title TEXT, url TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS context_profiles (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  scope TEXT NOT NULL DEFAULT 'chat',
  prompt TEXT NOT NULL DEFAULT '',
  is_default INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS chat_sessions (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL DEFAULT 'Cuộc trò chuyện mới',
  context_id INTEGER REFERENCES context_profiles(id) ON DELETE SET NULL,
  context_text TEXT NOT NULL DEFAULT '',
  competitor_ids TEXT NOT NULL DEFAULT '[]',
  days INTEGER NOT NULL DEFAULT 30,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS chat_messages (
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS jobs (
  name TEXT PRIMARY KEY,
  cron TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_run_at TEXT, last_status TEXT, last_message TEXT
);
CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY,
  job TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT,
  message TEXT
);
CREATE TABLE IF NOT EXISTS imports (
  id INTEGER PRIMARY KEY,
  filename TEXT, competitor TEXT, source TEXT,
  imported_at TEXT NOT NULL DEFAULT (datetime('now')),
  status TEXT, stats TEXT, error TEXT
);
CREATE TABLE IF NOT EXISTS alerts (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'info',
  title TEXT NOT NULL,
  body TEXT,
  competitor_id INTEGER REFERENCES competitors(id) ON DELETE CASCADE,
  ref_type TEXT, ref_id INTEGER,
  dedupe_key TEXT UNIQUE,
  read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS muse_workflows (
  key TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 1,
  interval_hours REAL NOT NULL,
  params TEXT
);
CREATE TABLE IF NOT EXISTS muse_tasks (
  id INTEGER PRIMARY KEY,
  type TEXT NOT NULL,
  competitor_id INTEGER REFERENCES competitors(id) ON DELETE CASCADE,
  payload TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  source TEXT NOT NULL DEFAULT 'auto',
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  claimed_at TEXT, finished_at TEXT,
  result TEXT, error TEXT
);
CREATE INDEX IF NOT EXISTS idx_muse_tasks ON muse_tasks(status, type, competitor_id);
CREATE TABLE IF NOT EXISTS analysis_jobs (
  id INTEGER PRIMARY KEY,
  post_ids TEXT NOT NULL DEFAULT '[]',
  ad_ids TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  claimed_at TEXT, finished_at TEXT,
  result TEXT, error TEXT
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'viewer',
  password_hash TEXT NOT NULL,
  disabled INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_login_at TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  ip TEXT, ua TEXT
);
CREATE TABLE IF NOT EXISTS muse_calls (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  method TEXT, tool TEXT, ok INTEGER, note TEXT
);`);
db.exec(`
`);

// Nâng cấp bảng cũ: mỗi cuộc chat thuộc về một người (0 = dùng trực tiếp trên máy chủ).
const chatCols = db.prepare('PRAGMA table_info(chat_sessions)').all() as Array<{ name: string }>;
if (!chatCols.some((c) => c.name === 'user_id')) db.exec('ALTER TABLE chat_sessions ADD COLUMN user_id INTEGER NOT NULL DEFAULT 0');

// Quét lùi theo từng kênh: kênh nào đã quét lùi xong thì ghi thời điểm. Kênh đã có bài từ trước coi như đã quét.
const chanCols = db.prepare('PRAGMA table_info(channels)').all() as Array<{ name: string }>;
if (!chanCols.some((c) => c.name === 'backfilled_at')) {
  db.exec('ALTER TABLE channels ADD COLUMN backfilled_at TEXT');
  db.exec(`UPDATE channels SET backfilled_at = datetime('now')
    WHERE EXISTS (SELECT 1 FROM posts p WHERE p.competitor_id = channels.competitor_id AND p.platform = channels.platform)`);
}

// Việc phân tích chỉ phân loại comment (comment đến sau khi bài đã phân tích).
const jobCols = db.prepare('PRAGMA table_info(analysis_jobs)').all() as Array<{ name: string }>;
if (!jobCols.some((c) => c.name === 'comment_ids')) db.exec("ALTER TABLE analysis_jobs ADD COLUMN comment_ids TEXT NOT NULL DEFAULT '[]'");

// Hồ sơ thương hiệu của mình (JSON: ngành, sản phẩm + giá, khách hàng, kênh bán, điểm khác biệt, mục tiêu).
const compCols = db.prepare('PRAGMA table_info(competitors)').all() as Array<{ name: string }>;
if (!compCols.some((c) => c.name === 'profile')) db.exec('ALTER TABLE competitors ADD COLUMN profile TEXT');

// Chat AI trước đây có thể chuyển câu hỏi cho Agent trả lời (đã gỡ, giờ chỉ dùng AI trong Cài đặt).
// Cột engine/pending giữ lại cho dữ liệu cũ; tin nhắn còn treo "Agent đang trả lời" thì đóng lại.
const sessCols = db.prepare('PRAGMA table_info(chat_sessions)').all() as Array<{ name: string }>;
if (!sessCols.some((c) => c.name === 'engine')) db.exec("ALTER TABLE chat_sessions ADD COLUMN engine TEXT NOT NULL DEFAULT 'llm'");
const msgCols = db.prepare('PRAGMA table_info(chat_messages)').all() as Array<{ name: string }>;
if (!msgCols.some((c) => c.name === 'pending')) db.exec('ALTER TABLE chat_messages ADD COLUMN pending INTEGER NOT NULL DEFAULT 0');
db.exec("UPDATE chat_messages SET pending = 0, content = 'Câu hỏi này chưa được trả lời. Bạn gửi lại câu hỏi để AI trả lời.' WHERE pending = 1");
db.exec("UPDATE chat_sessions SET engine = 'llm' WHERE engine <> 'llm'");
db.exec("DELETE FROM jobs WHERE name = 'agent_chat'");

// ---------- Workspace (mỗi khách một bộ) và nhiều tài khoản Agent ----------
db.exec(`
CREATE TABLE IF NOT EXISTS muse_accounts (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  mcp_key TEXT NOT NULL UNIQUE,
  invi_profile_id TEXT,
  poll_hours REAL NOT NULL DEFAULT 3,
  backfills_per_run INTEGER NOT NULL DEFAULT 1,
  analysis_chat_url TEXT,
  pauses TEXT NOT NULL DEFAULT '{}',
  pause_streak TEXT NOT NULL DEFAULT '{}',
  login_needed TEXT NOT NULL DEFAULT '{}',
  synced TEXT,
  kick_at TEXT, analysis_kick_at TEXT,
  archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS workspaces (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  muse_account_id INTEGER REFERENCES muse_accounts(id) ON DELETE SET NULL,
  archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);`);

const addCol = (table: string, col: string, def: string) => {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
};
// Dữ liệu có từ trước thuộc workspace 1 ("Nội bộ"). NULL ở alerts = cảnh báo hệ thống, chỉ Vận hành thấy.
for (const t of ['competitors', 'context_profiles', 'imports', 'chat_sessions', 'muse_tasks', 'analysis_jobs']) addCol(t, 'workspace_id', 'INTEGER NOT NULL DEFAULT 1');
addCol('alerts', 'workspace_id', 'INTEGER');
addCol('users', 'workspace_id', 'INTEGER'); // NULL = Vận hành (bên mình), thấy mọi workspace
// Thành viên Biên tập/Xem có từ trước là người nội bộ: gán workspace 1 để không bị chặn sau khi nâng cấp.
db.exec("UPDATE users SET workspace_id = 1 WHERE workspace_id IS NULL AND role <> 'admin'");
addCol('muse_tasks', 'claimed_by', 'INTEGER');
addCol('analysis_jobs', 'muse_account_id', 'INTEGER');
db.exec('CREATE INDEX IF NOT EXISTS idx_competitors_ws ON competitors(workspace_id)');
addCol('muse_calls', 'account_id', 'INTEGER');
// Tự gọi Agent khi có việc chờ mà Agent đang rảnh (không đợi lịch tự ghé).
addCol('muse_accounts', 'auto_kick', 'INTEGER NOT NULL DEFAULT 1');
addCol('muse_accounts', 'auto_kick_at', 'TEXT');
// Lịch workflow riêng từng workspace (khách chỉnh lịch của mình không ảnh hưởng khách khác).
db.exec(`CREATE TABLE IF NOT EXISTS ws_workflows (
  workspace_id INTEGER NOT NULL, key TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1, interval_hours REAL NOT NULL, params TEXT,
  PRIMARY KEY (workspace_id, key)
)`);
db.exec('INSERT OR IGNORE INTO ws_workflows(workspace_id, key, enabled, interval_hours, params) SELECT 1, key, enabled, interval_hours, params FROM muse_workflows');

// Workspace 1 + tài khoản Agent 1 lấy từ cấu hình cũ (giữ nguyên khoá connector để Muse đang chạy không phải cài lại).
if (!db.prepare('SELECT id FROM muse_accounts LIMIT 1').get()) {
  const s = Object.fromEntries((db.prepare('SELECT key, value FROM settings').all() as Array<{ key: string; value: string }>).map((r) => [r.key, r.value ?? '']));
  if (s.mcp_key) {
    db.prepare(`INSERT INTO muse_accounts(id, name, mcp_key, invi_profile_id, poll_hours, backfills_per_run, analysis_chat_url, pauses, pause_streak, login_needed, synced, kick_at, analysis_kick_at)
      VALUES (1, 'Agent 1', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      s.mcp_key, 'b01950bd-e2ab-4ee0-98b7-a10da2b1c879', Number(s.muse_poll_hours || 3), Number(s.muse_backfills_per_run || 1), s.muse_analysis_chat_url || null,
      s.muse_pauses || '{}', s.muse_pause_streak || '{}', s.muse_login_needed || '{}', s.muse_synced || null, s.muse_kick_at || null, s.muse_analysis_kick_at || null,
    );
  }
}
if (!db.prepare('SELECT id FROM workspaces LIMIT 1').get()) {
  db.prepare("INSERT INTO workspaces(id, name, muse_account_id) VALUES (1, 'Nội bộ', ?)").run((db.prepare('SELECT id FROM muse_accounts ORDER BY id LIMIT 1').get() as { id: number } | undefined)?.id ?? null);
}

/**
 * Khoá duy nhất của bài / quảng cáo / livestream trước đây là toàn cục (url, library_id): hai khách cùng theo dõi
 * một trang sẽ ghi đè nhau. Dựng lại bảng với khoá duy nhất theo từng đối thủ, giữ nguyên id và dữ liệu.
 */
function rebuildUnique(table: string, oldSnippet: string, createSql: string, indexes: string[]) {
  const cur = (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { sql: string } | undefined)?.sql ?? '';
  if (!cur.includes(oldSnippet)) return;
  const cols = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name).join(', ');
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec('BEGIN');
    db.exec(createSql.replace(`CREATE TABLE ${table} (`, `CREATE TABLE ${table}_new (`));
    db.exec(`INSERT INTO ${table}_new (${cols}) SELECT ${cols} FROM ${table}`);
    const before = (db.prepare(`SELECT COUNT(*) n FROM ${table}`).get() as { n: number }).n;
    const after = (db.prepare(`SELECT COUNT(*) n FROM ${table}_new`).get() as { n: number }).n;
    if (before !== after) throw new Error(`Chép ${table} lệch số dòng: ${before} → ${after}`);
    db.exec(`DROP TABLE ${table}`);
    db.exec(`ALTER TABLE ${table}_new RENAME TO ${table}`);
    for (const i of indexes) db.exec(i);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}
rebuildUnique('posts', 'url TEXT NOT NULL UNIQUE', `CREATE TABLE posts (
  id INTEGER PRIMARY KEY,
  competitor_id INTEGER NOT NULL REFERENCES competitors(id) ON DELETE CASCADE,
  channel_id INTEGER REFERENCES channels(id) ON DELETE SET NULL,
  platform TEXT NOT NULL,
  url TEXT NOT NULL,
  posted_at TEXT,
  type TEXT,
  caption TEXT,
  hashtags TEXT,
  mentions TEXT,
  paid_partnership INTEGER NOT NULL DEFAULT 0,
  media_url TEXT,
  screenshot TEXT,
  source TEXT,
  uncertain INTEGER NOT NULL DEFAULT 0,
  likes INTEGER, comments_count INTEGER, shares INTEGER, views INTEGER,
  metrics_at TEXT,
  topic TEXT, format TEXT, hook TEXT, products TEXT, promo TEXT,
  enriched_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(competitor_id, url)
)`, ['CREATE INDEX IF NOT EXISTS idx_posts_comp_time ON posts(competitor_id, posted_at)']);
rebuildUnique('ads', 'library_id TEXT NOT NULL UNIQUE', `CREATE TABLE ads (
  id INTEGER PRIMARY KEY,
  competitor_id INTEGER NOT NULL REFERENCES competitors(id) ON DELETE CASCADE,
  library_id TEXT NOT NULL,
  started_at TEXT, last_seen_at TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  platforms TEXT, format TEXT, body TEXT, headline TEXT, cta TEXT, landing_url TEXT,
  versions INTEGER, screenshot TEXT, media_url TEXT, countries TEXT,
  angle TEXT, product TEXT, offer TEXT, enriched_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(competitor_id, library_id)
)`, []);
rebuildUnique('livestreams', 'url TEXT NOT NULL UNIQUE', `CREATE TABLE livestreams (
  id INTEGER PRIMARY KEY,
  competitor_id INTEGER NOT NULL REFERENCES competitors(id) ON DELETE CASCADE,
  platform TEXT, at TEXT, title TEXT, url TEXT NOT NULL,
  UNIQUE(competitor_id, url)
)`, []);

// ---------- Shopee: sản phẩm theo ngày, kết quả tìm theo từ khoá (có đánh dấu "Tài trợ"), voucher/flash sale ----------
addCol('channels', 'ext_id', 'TEXT'); // Shopee: shop_id dạng số (Agent đọc được, Affiliate API cần)
db.exec(`
CREATE TABLE IF NOT EXISTS shopee_products (
  id INTEGER PRIMARY KEY,
  workspace_id INTEGER NOT NULL,
  item_id TEXT NOT NULL,
  shop_id TEXT,
  competitor_id INTEGER REFERENCES competitors(id) ON DELETE SET NULL,
  shop_name TEXT, name TEXT, url TEXT, image TEXT,
  price INTEGER, price_max INTEGER, price_before INTEGER, discount_pct REAL,
  sold INTEGER, sold_raw TEXT, rating REAL, is_mall INTEGER,
  source TEXT,
  first_seen TEXT NOT NULL DEFAULT (datetime('now')), last_seen TEXT,
  UNIQUE(workspace_id, item_id)
);
CREATE INDEX IF NOT EXISTS idx_shopee_products_comp ON shopee_products(workspace_id, competitor_id);
CREATE TABLE IF NOT EXISTS shopee_snapshots (
  product_id INTEGER NOT NULL REFERENCES shopee_products(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  price INTEGER, price_before INTEGER, discount_pct REAL, sold INTEGER, rating REAL,
  PRIMARY KEY (product_id, day)
);
CREATE TABLE IF NOT EXISTS shopee_keywords (
  id INTEGER PRIMARY KEY,
  workspace_id INTEGER NOT NULL,
  keyword TEXT NOT NULL COLLATE NOCASE,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_searched_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(workspace_id, keyword)
);
CREATE TABLE IF NOT EXISTS shopee_search_hits (
  id INTEGER PRIMARY KEY,
  workspace_id INTEGER NOT NULL,
  keyword TEXT NOT NULL COLLATE NOCASE,
  sort TEXT NOT NULL DEFAULT 'relevance',
  product_id INTEGER NOT NULL REFERENCES shopee_products(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  position INTEGER,
  sponsored INTEGER NOT NULL DEFAULT 0,
  UNIQUE(workspace_id, keyword, sort, product_id, day, sponsored)
);
CREATE INDEX IF NOT EXISTS idx_shopee_hits ON shopee_search_hits(workspace_id, day);
CREATE TABLE IF NOT EXISTS shopee_promos (
  id INTEGER PRIMARY KEY,
  workspace_id INTEGER NOT NULL,
  competitor_id INTEGER REFERENCES competitors(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  code TEXT NOT NULL DEFAULT '',
  detail TEXT, ends_at TEXT,
  first_seen TEXT NOT NULL DEFAULT (datetime('now')), last_seen TEXT,
  UNIQUE(workspace_id, competitor_id, kind, title, code)
);`);

// ---------- Kiểm tra lead: shop của seller tiềm năng (Etsy), số liệu theo từng lần nguồn cập nhật ----------
addCol('workspaces', 'leads_enabled', 'INTEGER NOT NULL DEFAULT 0'); // bật phân hệ Lead cho khách này
db.exec(`
CREATE TABLE IF NOT EXISTS lead_shops (
  id INTEGER PRIMARY KEY,
  workspace_id INTEGER NOT NULL,
  platform TEXT NOT NULL DEFAULT 'etsy',
  ext_id TEXT NOT NULL,
  name TEXT, title TEXT, url TEXT, icon_url TEXT,
  country TEXT, category TEXT, sub_category TEXT, opened_at TEXT,
  active_listings INTEGER, digital_listings INTEGER, avg_price_usd REAL, favorites INTEGER,
  reviews INTEGER, rating REAL,
  sales_lifetime INTEGER, est_monthly INTEGER, est_last_month INTEGER, est_trend_3m REAL,
  data_as_of TEXT,
  status TEXT NOT NULL DEFAULT 'new',
  note TEXT,
  source TEXT,
  first_seen TEXT NOT NULL DEFAULT (datetime('now')), last_checked TEXT,
  UNIQUE(workspace_id, platform, ext_id)
);
CREATE TABLE IF NOT EXISTS lead_snapshots (
  shop_id INTEGER NOT NULL REFERENCES lead_shops(id) ON DELETE CASCADE,
  as_of TEXT NOT NULL,
  sales_lifetime INTEGER, reviews INTEGER, est_monthly INTEGER, active_listings INTEGER,
  PRIMARY KEY (shop_id, as_of)
);
CREATE TABLE IF NOT EXISTS lead_searches (
  id INTEGER PRIMARY KEY,
  workspace_id INTEGER NOT NULL,
  query TEXT, params TEXT, results INTEGER, credits INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);`);
// "Khách đang bực đối thủ": workspace bật thì Agent ghi thêm tên + link hồ sơ người comment (công khai) để sales tự liên hệ tay.
addCol('workspaces', 'pain_enabled', 'INTEGER NOT NULL DEFAULT 0');
// Phân hệ theo khách: Mạng xã hội, Shopee (mặc định bật như trước), Tìm khách FFM = leads_enabled (+ pain_enabled đi cùng).
addCol('workspaces', 'social_enabled', 'INTEGER NOT NULL DEFAULT 1');
addCol('workspaces', 'shopee_enabled', 'INTEGER NOT NULL DEFAULT 1');
addCol('comments', 'author', 'TEXT');
addCol('comments', 'author_url', 'TEXT');
addCol('comments', 'first_seen', 'TEXT'); // lúc Radar nhận comment (comment cũ: NULL, dùng ngày đăng bài)
// Lead tạo từ comment: chưa có shop Etsy (platform 'contact'), có kênh liên hệ và nỗi đau.
addCol('lead_shops', 'contact_name', 'TEXT');
addCol('lead_shops', 'contact_url', 'TEXT');
addCol('lead_shops', 'pain', 'TEXT');
addCol('lead_shops', 'pain_text', 'TEXT');
addCol('lead_shops', 'comment_id', 'INTEGER');
// Chấm điểm lead theo hồ sơ xưởng (mỗi khách FFM tự khai: sản phẩm, thị trường, ngưỡng volume, trọng số, khách hiện tại).
addCol('workspaces', 'ffm_profile', 'TEXT');
// Agent đọc trang shop: tên chủ shop, link ngoài (website, mạng xã hội) để liên hệ tay.
addCol('lead_shops', 'owner_name', 'TEXT');
addCol('lead_shops', 'links', 'TEXT');
addCol('lead_shops', 'reviews_read_at', 'TEXT');
db.exec(`
CREATE TABLE IF NOT EXISTS lead_reviews (
  id INTEGER PRIMARY KEY,
  shop_id INTEGER NOT NULL REFERENCES lead_shops(id) ON DELETE CASCADE,
  ext_key TEXT NOT NULL,
  rating INTEGER, text TEXT, item TEXT, author TEXT, reviewed_at TEXT,
  pains TEXT,
  first_seen TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(shop_id, ext_key)
);
CREATE TABLE IF NOT EXISTS lead_review_runs (
  id INTEGER PRIMARY KEY,
  shop_id INTEGER NOT NULL REFERENCES lead_shops(id) ON DELETE CASCADE,
  read_at TEXT NOT NULL DEFAULT (datetime('now')),
  n INTEGER NOT NULL, pain_n INTEGER NOT NULL, low_n INTEGER NOT NULL, avg_rating REAL, counts TEXT
);`);
// Lần đọc review qua nguồn dữ liệu: tổng review trong cửa sổ (vd 90 ngày) và cách tính (sample = Agent đọc mẫu, window = cả cửa sổ).
addCol('lead_review_runs', 'window_days', 'INTEGER');
addCol('lead_review_runs', 'method', 'TEXT');
addCol('lead_review_runs', 'est_pain', 'REAL'); // số review chê khâu xưởng ước tính cho cả cửa sổ
// Hàng đợi tra cứu (nhập list, đo lại volume, đọc review), sổ lượt tra, danh bạ xưởng, dấu vết xưởng, chăm sóc lead.
db.exec(`
CREATE TABLE IF NOT EXISTS lead_batches (
  id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL, name TEXT, total INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS lead_jobs (
  id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL, batch_id INTEGER, kind TEXT NOT NULL DEFAULT 'lookup',
  input TEXT, shop_id INTEGER, meta TEXT,
  status TEXT NOT NULL DEFAULT 'queued', attempts INTEGER NOT NULL DEFAULT 0, retry_at TEXT, error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), finished_at TEXT
);
CREATE INDEX IF NOT EXISTS lead_jobs_q ON lead_jobs(workspace_id, status, retry_at);
CREATE TABLE IF NOT EXISTS lead_credits (
  id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL, kind TEXT, credits INTEGER NOT NULL, at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS ffm_suppliers (
  id INTEGER PRIMARY KEY, workspace_id INTEGER, seed_key TEXT,
  name TEXT NOT NULL, aliases TEXT, kind TEXT, country TEXT, regions TEXT, products TEXT,
  proc_min INTEGER, proc_max INTEGER, fingerprints TEXT, blanks TEXT, notes TEXT, source_url TEXT,
  archived INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(workspace_id, seed_key)
);
CREATE TABLE IF NOT EXISTS lead_evidence (
  id INTEGER PRIMARY KEY, shop_id INTEGER NOT NULL REFERENCES lead_shops(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, value TEXT, detail TEXT, source TEXT, seen_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS lead_evidence_shop ON lead_evidence(shop_id, kind);
CREATE TABLE IF NOT EXISTS lead_activities (
  id INTEGER PRIMARY KEY, shop_id INTEGER NOT NULL REFERENCES lead_shops(id) ON DELETE CASCADE,
  at TEXT NOT NULL DEFAULT (datetime('now')), user TEXT, kind TEXT NOT NULL, text TEXT
);`);
for (const [c, t] of [['supplier_guess', 'TEXT'], ['supplier_guess_at', 'TEXT'], ['supplier_confirmed', 'TEXT'], ['assignee', 'TEXT'], ['next_action_at', 'TEXT'],
  ['last_contact_at', 'TEXT'], ['group_name', 'TEXT'], ['contact_email', 'TEXT'], ['contact_phone', 'TEXT'], ['profile_read_at', 'TEXT'],
  // Cách shop làm hàng, suy từ trang shop: 'digital' (bán file số), 'self' (tự sản xuất), 'outsourced' (thuê xưởng), NULL = chưa rõ.
  ['production_mode', 'TEXT'],
  // Lead tạo từ bài đăng trong group (người đăng bài đang tìm xưởng).
  ['post_id', 'INTEGER']] as const) addCol('lead_shops', c, t);
// Danh bạ xưởng v2: ngày giao tới khách, nguồn + ngày kiểm từng thông tin, số liệu tham khảo (PrintOnDemandDirectory, CC BY 4.0).
for (const [c, t] of [['ship_min', 'INTEGER'], ['ship_max', 'INTEGER'], ['facts', 'TEXT'], ['checked_at', 'TEXT'], ['ref_stats', 'TEXT']] as const) addCol('ffm_suppliers', c, t);
// Người đăng bài (bài trong group Facebook: seller hỏi xưởng). Chỉ ghi tên + link hồ sơ công khai.
addCol('posts', 'author', 'TEXT');
addCol('posts', 'author_url', 'TEXT');
db.exec(`
CREATE TABLE IF NOT EXISTS intent_ai (
  id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL, ref_type TEXT NOT NULL, ref_id INTEGER NOT NULL,
  level TEXT, stage TEXT, fit TEXT, score INTEGER, quote TEXT, quote_ok INTEGER, reason TEXT, error TEXT,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(workspace_id, ref_type, ref_id)
);
CREATE TABLE IF NOT EXISTS lead_feedback (
  id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL, ref_type TEXT NOT NULL, ref_id INTEGER NOT NULL,
  verdict TEXT NOT NULL, reason TEXT, note TEXT, user TEXT, source TEXT, level TEXT, rules TEXT, text TEXT,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(workspace_id, ref_type, ref_id)
);
-- Đoán xưởng v2: chữ thô Agent/Sales chép từ trang Etsy (tách lại dấu vết được khi luật đổi).
CREATE TABLE IF NOT EXISTS lead_pages (
  id INTEGER PRIMARY KEY, shop_id INTEGER NOT NULL REFERENCES lead_shops(id) ON DELETE CASCADE,
  url TEXT, kind TEXT NOT NULL, captured_by TEXT NOT NULL, user TEXT, raw TEXT, quality TEXT,
  at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS lead_pages_shop ON lead_pages(shop_id, at);`);
// Chất lượng chép: 'ok' | 'suspect' (nghi Agent tóm tắt) | 'page' (cả trang Sales dán, không tách được mô tả).
addCol('lead_evidence', 'quality', 'TEXT');
addCol('lead_shops', 'capture_quality', 'TEXT');
addCol('lead_shops', 'capture_retry_at', 'TEXT');
// Quy mô đa nguồn: bản số liệu do Agent/Sales chép từ trang shop ('agent') hay nguồn dữ liệu ('data'); review do ai đọc.
addCol('lead_snapshots', 'src', 'TEXT');
addCol('lead_reviews', 'src', 'TEXT');
// Gộp shop theo seller (một seller chạy nhiều shop).
db.exec(`
CREATE TABLE IF NOT EXISTS lead_sellers (
  id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL, name TEXT NOT NULL, note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);`);
addCol('lead_shops', 'seller_id', 'INTEGER');
// Review cũ có tên người viết là do Agent chép (nguồn dữ liệu không trả tên).
db.exec("UPDATE lead_reviews SET src = CASE WHEN author IS NOT NULL THEN 'agent' ELSE 'data' END WHERE src IS NULL");

// ---------- Nền móng FFM (docs/thiet-ke-nen-mong-ffm.md, P0 bước 1–2): thực thể, quan hệ có bằng chứng, lần đọc, quan sát ----------
// Chỉ thêm bảng. Bảng cũ giữ nguyên và vẫn được ghi; bảng mới được ghi song song.
db.exec(`
CREATE TABLE IF NOT EXISTS lead_listings (
  id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL,
  shop_id INTEGER NOT NULL REFERENCES lead_shops(id) ON DELETE CASCADE,
  platform TEXT NOT NULL, ext_id TEXT NOT NULL, url TEXT, title TEXT, product_type TEXT, shape_hint TEXT,
  first_seen TEXT NOT NULL DEFAULT (datetime('now')), last_seen TEXT,
  status TEXT NOT NULL DEFAULT 'active', -- active | gone_unverified | gone_verified
  UNIQUE(workspace_id, platform, ext_id)
);
CREATE INDEX IF NOT EXISTS lead_listings_shop ON lead_listings(shop_id);
CREATE TABLE IF NOT EXISTS lead_variants (
  id INTEGER PRIMARY KEY, listing_id INTEGER NOT NULL REFERENCES lead_listings(id) ON DELETE CASCADE,
  ext_id TEXT NOT NULL, title TEXT, options TEXT, sku TEXT,
  first_seen TEXT NOT NULL DEFAULT (datetime('now')), last_seen TEXT,
  UNIQUE(listing_id, ext_id)
);
CREATE TABLE IF NOT EXISTS ffm_supplier_products (
  id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL,
  supplier_id INTEGER NOT NULL REFERENCES ffm_suppliers(id) ON DELETE CASCADE,
  product_type TEXT NOT NULL, name TEXT NOT NULL, ext_code TEXT, catalog_url TEXT, catalog_seen_at TEXT,
  status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(workspace_id, supplier_id, product_type, name)
);
CREATE TABLE IF NOT EXISTS lead_links (
  id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL,
  a_type TEXT NOT NULL, a_id INTEGER NOT NULL, rel TEXT NOT NULL, b_type TEXT NOT NULL, b_id INTEGER NOT NULL,
  scope TEXT, -- JSON: nhóm hàng, SKU, thị trường
  status TEXT NOT NULL, -- suggested | inferred | confirmed | rejected | superseded
  evidence_obs TEXT, observed_at TEXT, valid_from TEXT, valid_to TEXT,
  by TEXT, rule_version TEXT, note TEXT, superseded_by INTEGER, legacy_ref TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS lead_links_a ON lead_links(workspace_id, a_type, a_id);
CREATE INDEX IF NOT EXISTS lead_links_b ON lead_links(workspace_id, b_type, b_id);
CREATE UNIQUE INDEX IF NOT EXISTS lead_links_legacy ON lead_links(workspace_id, legacy_ref) WHERE legacy_ref IS NOT NULL;
CREATE TABLE IF NOT EXISTS lead_reads (
  id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL,
  entity_type TEXT NOT NULL, entity_id INTEGER NOT NULL, source_type TEXT NOT NULL, url TEXT,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  status TEXT NOT NULL, -- ok | partial | failed_transient | blocked | gone | not_allowed
  error TEXT, task_id INTEGER, page_id INTEGER, legacy_ref TEXT
);
CREATE INDEX IF NOT EXISTS lead_reads_entity ON lead_reads(workspace_id, entity_type, entity_id, at);
CREATE UNIQUE INDEX IF NOT EXISTS lead_reads_legacy ON lead_reads(workspace_id, legacy_ref) WHERE legacy_ref IS NOT NULL;
CREATE TABLE IF NOT EXISTS lead_obs (
  id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL,
  entity_type TEXT NOT NULL, entity_id INTEGER NOT NULL,
  signal TEXT NOT NULL,
  raw_value TEXT, value_num REAL, value_text TEXT, unit TEXT, qualifier TEXT, market TEXT,
  observed_at TEXT NOT NULL, occurred_at TEXT,
  source_type TEXT NOT NULL, source_url TEXT, read_id INTEGER, page_id INTEGER,
  evidence_text TEXT, locator TEXT, source_group TEXT,
  method TEXT NOT NULL, rule_version TEXT,
  value_status TEXT NOT NULL, -- observed | estimated | verified | unknown | not_applicable | negated
  valid_until TEXT, supersedes_id INTEGER, legacy_ref TEXT,
  dedupe_key TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(workspace_id, dedupe_key)
);
CREATE INDEX IF NOT EXISTS lead_obs_entity ON lead_obs(workspace_id, entity_type, entity_id, signal, observed_at);
CREATE INDEX IF NOT EXISTS lead_obs_signal ON lead_obs(workspace_id, signal);
-- Loại cơ hội (chỉ chuẩn bị cấu trúc ở P0, mục 6.2b).
CREATE TABLE IF NOT EXISTS lead_opportunities (
  id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL,
  scope_type TEXT NOT NULL, scope_id INTEGER NOT NULL, type TEXT NOT NULL, product_type TEXT,
  status TEXT NOT NULL DEFAULT 'open', reason TEXT, by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT,
  UNIQUE(workspace_id, scope_type, scope_id, type, product_type)
);`);
// Cờ theo workspace: luồng chấm mới (v3). Tắt = giao diện và chấm điểm theo luồng cũ; dữ liệu mới vẫn tích lũy.
addCol('workspaces', 'ffm_engine', "TEXT NOT NULL DEFAULT 'v2'");
// Ngữ cảnh tối thiểu của bằng chứng (JSON: tiêu đề listing, mục, biến thể, dòng trước/sau, lúc đọc) — trang gốc chỉ giữ 20 bản/shop.
addCol('lead_obs', 'context', 'TEXT');
// Quan sát còn hiệu lực = chưa bị bản sửa nào thay thế. Bản cũ vẫn nằm trong lead_obs để xem lại lịch sử.
db.exec(`CREATE INDEX IF NOT EXISTS lead_obs_supersedes ON lead_obs(supersedes_id) WHERE supersedes_id IS NOT NULL;
DROP VIEW IF EXISTS lead_obs_active;
CREATE VIEW lead_obs_active AS SELECT * FROM lead_obs o WHERE NOT EXISTS (SELECT 1 FROM lead_obs n WHERE n.supersedes_id = o.id);
-- Năng lực của khách fulfillment (client_key: một nhà fulfillment). data_kind: real | test (xưởng đóng vai khách) | demo (giả lập).
CREATE TABLE IF NOT EXISTS client_skus (
  id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL, client_key TEXT NOT NULL, data_kind TEXT NOT NULL CHECK (data_kind IN ('real','test','demo')),
  code TEXT NOT NULL, name TEXT NOT NULL, product_type TEXT NOT NULL, subtype TEXT, version TEXT NOT NULL DEFAULT '1',
  specs TEXT NOT NULL, commercial TEXT, valid_from TEXT, valid_to TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(workspace_id, client_key, data_kind, code, version)
);
CREATE TABLE IF NOT EXISTS client_policies (
  id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL, client_key TEXT NOT NULL, data_kind TEXT NOT NULL CHECK (data_kind IN ('real','test','demo')),
  incident TEXT NOT NULL, scope TEXT NOT NULL DEFAULT '*', version TEXT NOT NULL DEFAULT '1', terms TEXT NOT NULL,
  source TEXT, quote TEXT, valid_from TEXT, valid_to TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(workspace_id, client_key, data_kind, incident, scope, version)
);
CREATE TABLE IF NOT EXISTS opportunity_results (
  id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL, client_key TEXT NOT NULL, data_kind TEXT NOT NULL CHECK (data_kind IN ('real','test','demo')),
  shop_id INTEGER NOT NULL, listing_id INTEGER, action TEXT NOT NULL, result TEXT NOT NULL, rule_version TEXT NOT NULL, input_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(workspace_id, client_key, data_kind, shop_id, listing_id, rule_version, input_hash)
);`);
// Token mỗi lần gọi AI (báo chi phí thật theo mục đích).
db.exec(`CREATE TABLE IF NOT EXISTS llm_usage (
  id INTEGER PRIMARY KEY, at TEXT NOT NULL DEFAULT (datetime('now')), purpose TEXT, model TEXT, prompt_tokens INTEGER, completion_tokens INTEGER
)`);
type Params = Record<string, unknown>;

function clean(p?: Params): Record<string, string | number | bigint | null | Uint8Array> {
  const out: Record<string, string | number | bigint | null | Uint8Array> = {};
  if (!p) return out;
  for (const [k, v] of Object.entries(p)) {
    if (v === undefined || v === null) out[k] = null;
    else if (typeof v === 'boolean') out[k] = v ? 1 : 0;
    else if (typeof v === 'number' || typeof v === 'string' || typeof v === 'bigint') out[k] = v;
    else if (v instanceof Uint8Array) out[k] = v;
    else out[k] = JSON.stringify(v);
  }
  return out;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const all = <T = any>(sql: string, p?: Params): T[] => db.prepare(sql).all(clean(p)) as T[];
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const get = <T = any>(sql: string, p?: Params): T | undefined => db.prepare(sql).get(clean(p)) as T | undefined;
export const run = (sql: string, p?: Params) => db.prepare(sql).run(clean(p));

export function tx<T>(fn: () => T): T {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
