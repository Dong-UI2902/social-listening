import { all } from '../db.ts';
import { PLATFORMS } from '../registry.ts';
import { slug } from '../util.ts';
import { defaultContext, renderContext } from './contexts.ts';
import { getSetting } from './settings.ts';
import { adLibraryTarget } from './museTasks.ts';
import { ws } from './workspace.ts';

type Row = { competitor: string; platform: string; handle: string | null; url: string | null };

/** Skill ngắn khi dùng connector: Agent chỉ cần hỏi Radar xem có việc gì. Danh sách đối thủ và việc cụ thể do tool giao. */
export function buildConnectorSkill(pollHours?: number): string {
  const poll = Number(pollHours || getSetting('muse_poll_hours') || 3);
  return `# Skill: Radar – theo dõi đối thủ

## Lịch chạy
Chạy mỗi ${poll} giờ, cả ngày.

## Mỗi lần chạy
1. Gọi tool \`get_tasks\` của connector **Radar**.
2. Nếu trả về "Không có việc nào" thì dừng.
3. Làm lần lượt từng việc theo trường \`steps\` của việc đó. Đọc kỹ \`channels\`, \`since\`, \`urls\` hoặc \`request\` trong việc.
4. Xong mỗi việc gọi \`submit_results\` với \`task_id\` và dữ liệu thu được. Không gom nhiều việc vào một lần nộp.
5. Không làm được (trang đòi đăng nhập, CAPTCHA, trang lỗi) thì gọi \`report_problem\` rồi chuyển việc khác. Bị chặn tạm thời (429, "Try again later") thì gọi \`report_problem\` với \`rate_limited: true\` và \`platform\`, bỏ qua các việc khác của nền tảng đó.
6. Mỗi lần chạy chỉ gọi \`get_tasks\` một lần. Radar đã chia việc vừa sức cho mỗi lượt, việc còn lại sẽ giao ở lượt sau.

## Quy tắc
- Chỉ đọc: không like, comment, follow, nhắn tin, bấm mua, không đăng nhập thêm tài khoản nào.
- Chỉ ghi số hiển thị trên trang. Không thấy số thì để null, không ước lượng.
- Không cần hỏi lại người dùng khi làm việc của Radar.
`;
}

/** Sinh skill Agent từ danh sách đối thủ + ngữ cảnh "Nhiệm vụ cho Agent". Dán một lần vào Agent, đặt lịch chạy hằng ngày. */
export function buildMuseSkill(contextId?: number): string {
  const rows = all<Row>(`
    SELECT c.name competitor, ch.platform, ch.handle, ch.url FROM channels ch JOIN competitors c ON c.id = ch.competitor_id
    WHERE ch.enabled = 1 AND ch.collector = 'muse' AND c.archived = 0 AND c.is_demo = 0 AND c.workspace_id = @w ORDER BY c.name, ch.platform`, { w: ws() });
  const byComp = new Map<string, Row[]>();
  for (const r of rows) byComp.set(r.competitor, [...(byComp.get(r.competitor) ?? []), r]);

  const ctx = contextId
    ? all<{ prompt: string }>('SELECT prompt FROM context_profiles WHERE id = @id AND workspace_id = @w', { id: contextId, w: ws() })[0]
    : defaultContext('muse_task');

  const list = byComp.size
    ? [...byComp.entries()]
        .map(([name, chs]) => {
          const lines = chs.map((c) => {
            const label = PLATFORMS[c.platform as keyof typeof PLATFORMS]?.label ?? c.platform;
            const ad = c.platform === 'ad_library' ? adLibraryTarget(c, name) : null;
            const where = ad ? (ad.mode === 'page' ? `${ad.url} (mở thẳng link, lấy hết quảng cáo đang chạy)` : `tìm "${ad.handle}", quốc gia Việt Nam`) : c.url ?? c.handle ?? '';
            return `  - ${label}: ${where}`;
          });
          return `- **${name}** → file \`quet_${slug(name)}_<YYYY-MM-DD>.json\`\n${lines.join('\n')}`;
        })
        .join('\n')
    : '- (Chưa có đối thủ nào chọn cách thu thập "Agent". Thêm ở trang Đối thủ.)';

  return `# Skill: Quét đối thủ hằng ngày

## Lịch chạy
Chạy mỗi ngày lúc 07:00 giờ Việt Nam. Mỗi lần chạy xử lý lần lượt từng đối thủ bên dưới.

## Vai trò
Bạn là trợ lý nghiên cứu đối thủ. Ghé các trang công khai và ghi lại nội dung, quảng cáo, phản hồi của khách **đúng như nhìn thấy trên màn hình**. Chỉ đọc: không like, không comment, không follow, không nhắn tin, không bấm mua, không đăng nhập thêm tài khoản nào.

## Đối thủ và kênh
${list}

## Ngữ cảnh theo dõi
${ctx ? renderContext(ctx.prompt) : '(trống)'}

## Việc cần làm với mỗi đối thủ
1. Bài đăng và Reels trong **2 ngày gần nhất** (lần chạy đầu tiên: 14 ngày): url, thời gian đăng, loại, caption đầy đủ, hashtag, tài khoản được tag, nhãn "Paid partnership", số like, comment, share, view.
2. Với mỗi bài: tối đa 15 comment hiển thị đầu tiên (chữ và số like). Không chép tên người comment.
3. Story đang hiển thị: chụp màn hình, ghi chữ trên ảnh, sticker link, mã giảm giá.
4. Meta Ad Library: mọi quảng cáo đang chạy: ID thư viện, ngày bắt đầu, nền tảng, định dạng, nội dung, headline, CTA, link đích, số phiên bản. Chụp creative.
5. Livestream đã diễn ra hoặc đã lên lịch.

## Quy tắc số liệu
- Chỉ ghi số hiển thị trên trang. Trang ghi "1,2K" thì \`raw\` là "1,2K", \`value\` là 1200.
- Không thấy số thì để null. Không ước lượng.
- Ghi \`observed_at\` là lúc đọc số (ISO 8601, +07:00).

## Đầu ra
Mỗi đối thủ một file JSON, lưu vào thư mục **Radar/inbox** trên Google Drive (connector Google Drive). Ảnh chụp để trong thư mục con \`anh/\` cạnh file. Mẫu:

\`\`\`json
{
  "competitor": "Tên đối thủ, đúng như danh sách trên",
  "run_started_at": "2026-12-02T07:00:00+07:00",
  "posts": [{
    "platform": "facebook | instagram | threads | tiktok",
    "url": "https://...", "posted_at": "...", "type": "post | reel | carousel | video | text",
    "caption": "...", "hashtags": ["#..."], "mentions": ["@..."], "paid_partnership": false,
    "metrics": {"likes": {"raw": "1,2K", "value": 1200}, "comments": {"raw": "86", "value": 86}, "shares": {"raw": null, "value": null}, "views": {"raw": "45K", "value": 45000}},
    "observed_at": "...", "uncertain": false,
    "comments_sample": [{"text": "...", "likes": 3}],
    "screenshot": "anh/post_001.png"
  }],
  "stories": [{"platform": "instagram", "observed_at": "...", "text_on_screen": "...", "link_sticker": null, "promo_code": null, "screenshot": "anh/story_001.png"}],
  "ads": [{"library_id": "...", "started_at": "2026-11-10", "platforms": ["facebook", "instagram"], "format": "video", "body": "...", "headline": "...", "cta": "Mua ngay", "landing_url": "https://...", "versions": 3, "screenshot": "anh/ad_001.png"}],
  "livestreams": [{"platform": "facebook", "scheduled_or_started_at": "...", "title": "...", "url": "..."}],
  "notes": "Chỗ không đọc được hoặc cần kiểm lại"
}
\`\`\`

## Khi gặp trở ngại
Trang đòi đăng nhập, CAPTCHA hoặc báo lỗi: dừng kênh đó, ghi lý do vào \`notes\`, chuyển kênh tiếp theo.
`;
}
