// Xem nhật ký Muse gọi vào connector. node scripts/muse-calls.mjs [--clean-probe]
import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync('data/app.db');
if (process.argv.includes('--clean-probe')) {
  const r = db.prepare(
    "DELETE FROM muse_calls WHERE note LIKE '%WindowsPowe%' OR note = 'radar-self-test' OR (method = 'ping' AND at >= datetime('now', '-10 minutes'))",
  ).run();
  console.log('removed probe rows:', r.changes);
}
for (const row of db.prepare('SELECT id, at, method, tool, ok, note FROM muse_calls ORDER BY id DESC LIMIT 20').all()) {
  console.log([row.id, row.at, row.method, row.tool ?? '', row.ok ? 'ok' : 'FAIL', row.note ?? ''].join(' | '));
}
