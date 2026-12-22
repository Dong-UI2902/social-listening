import { all, run } from '../db.ts';
import { isUpset, PAIN_LABEL, painsOf } from './pains.ts';

function add(a: { kind: string; severity: string; title: string; body?: string; competitor_id?: number; ref_type?: string; ref_id?: number; key: string }): number {
  const r = run(
    `INSERT OR IGNORE INTO alerts(kind, severity, title, body, competitor_id, ref_type, ref_id, dedupe_key, workspace_id)
     VALUES (@kind, @severity, @title, @body, @competitor_id, @ref_type, @ref_id, @key, (SELECT workspace_id FROM competitors WHERE id = @competitor_id))`,
    { kind: a.kind, severity: a.severity, title: a.title, body: a.body ?? null, competitor_id: a.competitor_id ?? null, ref_type: a.ref_type ?? null, ref_id: a.ref_id ?? null, key: a.key },
  );
  return Number(r.changes);
}

const fmt = (n: number) => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : String(n));

/** Các quy tắc cảnh báo. Thêm quy tắc mới bằng một khối truy vấn. */
export function computeAlerts(): string {
  let created = 0;

  // 1. Bài viral: view gấp 3 lần trung bình 30 ngày của chính đối thủ đó.
  for (const r of all<{ id: number; competitor_id: number; name: string; views: number; avg: number; caption: string | null; platform: string }>(`
    WITH base AS (
      SELECT competitor_id, AVG(views) avg, COUNT(*) n FROM posts
      WHERE views IS NOT NULL AND posted_at >= datetime('now', '-30 days') GROUP BY competitor_id)
    SELECT p.id, p.competitor_id, c.name, p.views, b.avg, p.caption, p.platform
    FROM posts p JOIN base b ON b.competitor_id = p.competitor_id JOIN competitors c ON c.id = p.competitor_id
    WHERE b.n >= 5 AND p.views > 3 * b.avg AND p.posted_at >= datetime('now', '-7 days')`)) {
    created += add({
      kind: 'viral', severity: 'warn', competitor_id: r.competitor_id, ref_type: 'post', ref_id: r.id, key: `viral:${r.id}`,
      title: `${r.name}: bài ${r.platform} đạt ${fmt(r.views)} view, gấp ${(r.views / r.avg).toFixed(1)} lần trung bình`,
      body: (r.caption ?? '').slice(0, 160),
    });
  }

  // 2. Đợt quảng cáo: từ 5 quảng cáo mới cùng angle trong 3 ngày.
  for (const r of all<{ competitor_id: number; name: string; angle: string; n: number }>(`
    SELECT a.competitor_id, c.name, a.angle, COUNT(*) n FROM ads a JOIN competitors c ON c.id = a.competitor_id
    WHERE a.angle IS NOT NULL AND a.started_at >= datetime('now', '-3 days')
    GROUP BY a.competitor_id, a.angle HAVING n >= 5`)) {
    created += add({
      kind: 'ad_burst', severity: 'bad', competitor_id: r.competitor_id, key: `adburst:${r.competitor_id}:${r.angle}:${new Date().toISOString().slice(0, 10)}`,
      title: `${r.name} chạy ${r.n} quảng cáo mới cùng angle “${r.angle}”`,
    });
  }

  // 3. Khuyến mãi mới trong 3 ngày.
  for (const r of all<{ id: number; competitor_id: number; name: string; promo: string }>(`
    SELECT p.id, p.competitor_id, c.name, p.promo FROM posts p JOIN competitors c ON c.id = p.competitor_id
    WHERE json_extract(p.promo, '$.has') = 1 AND p.posted_at >= datetime('now', '-3 days')`)) {
    const promo = JSON.parse(r.promo) as { type?: string; discount?: string; campaign?: string };
    created += add({
      kind: 'promo', severity: 'info', competitor_id: r.competitor_id, ref_type: 'post', ref_id: r.id, key: `promo:${r.id}`,
      title: `${r.name} đăng khuyến mãi${promo.campaign ? ` “${promo.campaign}”` : ''}${promo.discount ? `: ${promo.discount}` : ''}`,
    });
  }

  // 4. Sản phẩm xuất hiện lần đầu (chỉ khi đối thủ đã có dữ liệu trên 7 ngày, tránh báo tràn ở lần nhập đầu).
  for (const r of all<{ competitor_id: number; name: string; product: string; first: string }>(`
    SELECT p.competitor_id, c.name, j.value product, MIN(p.posted_at) first
    FROM posts p, json_each(p.products) j JOIN competitors c ON c.id = p.competitor_id
    WHERE p.products IS NOT NULL
    GROUP BY p.competitor_id, j.value
    HAVING first >= datetime('now', '-3 days')
      AND (SELECT MIN(posted_at) FROM posts x WHERE x.competitor_id = p.competitor_id) < datetime('now', '-7 days')`)) {
    created += add({
      kind: 'new_product', severity: 'info', competitor_id: r.competitor_id, key: `product:${r.competitor_id}:${r.product.toLowerCase()}`,
      title: `${r.name} bắt đầu nhắc tới sản phẩm “${r.product}”`,
    });
  }

  // 5. Nhiều creator mới trong 48 giờ.
  for (const r of all<{ competitor_id: number; name: string; n: number }>(`
    SELECT p.competitor_id, c.name, COUNT(DISTINCT j.value) n FROM posts p, json_each(p.mentions) j JOIN competitors c ON c.id = p.competitor_id
    WHERE p.posted_at >= datetime('now', '-2 days') GROUP BY p.competitor_id HAVING n >= 5`)) {
    created += add({
      kind: 'creators', severity: 'warn', competitor_id: r.competitor_id, key: `creators:${r.competitor_id}:${new Date().toISOString().slice(0, 10)}`,
      title: `${r.name} có ${r.n} creator được tag trong 48 giờ`,
    });
  }
  // 6. Khách của đối thủ phàn nàn tăng vọt (chỉ workspace bật "Khách đang bực"): từ 5 comment bực trong 3 ngày
  //    và gấp đôi 3 ngày trước đó. Lúc này khách của họ dễ chuyển sang mình nhất.
  for (const w of all<{ id: number }>('SELECT id FROM workspaces WHERE pain_enabled = 1 AND archived = 0')) {
    const rows = all<{ competitor_id: number; name: string; text: string; kind: string | null; sentiment: string | null; recent: number }>(`
      SELECT c.id competitor_id, c.name, cm.text, cm.kind, cm.sentiment,
             COALESCE(cm.first_seen, p.posted_at) >= datetime('now', '-3 days') recent
      FROM comments cm JOIN posts p ON p.id = cm.post_id JOIN competitors c ON c.id = p.competitor_id
      WHERE c.workspace_id = @w AND c.archived = 0 AND c.is_self = 0 AND COALESCE(cm.first_seen, p.posted_at) >= datetime('now', '-6 days')`, { w: w.id });
    const by = new Map<number, { name: string; now: number; before: number; pains: Map<string, number> }>();
    for (const r of rows) {
      if (!isUpset(r.text, r.kind, r.sentiment)) continue;
      const g = by.get(r.competitor_id) ?? { name: r.name, now: 0, before: 0, pains: new Map() };
      if (r.recent) {
        g.now++;
        for (const k of painsOf(r.text, r.kind, r.sentiment)) g.pains.set(k, (g.pains.get(k) ?? 0) + 1);
      } else g.before++;
      by.set(r.competitor_id, g);
    }
    for (const [cid, g] of by) {
      if (g.now < 5 || g.now < 2 * g.before) continue;
      const top = [...g.pains].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([k, n]) => `${PAIN_LABEL[k].toLowerCase()} ${n}`).join(', ');
      created += add({
        kind: 'pain_spike', severity: 'bad', competitor_id: cid, key: `pain:${cid}:${new Date().toISOString().slice(0, 10)}`,
        title: `Khách của ${g.name} đang bực: ${g.now} comment phàn nàn trong 3 ngày${g.before ? `, gấp ${(g.now / g.before).toFixed(1)} lần 3 ngày trước` : ''}`,
        body: top ? `Nhiều nhất: ${top}. Xem danh sách người comment ở trang "Khách đang bực".` : 'Xem danh sách người comment ở trang "Khách đang bực".',
      });
    }
  }
  return `Tạo ${created} cảnh báo mới.`;
}
