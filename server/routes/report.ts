import { Router } from 'express';
import path from 'node:path';
import { competitorSummary, exportXlsx, generateReport, listReports, reportDir, reportInsights, reportWindow } from '../services/report.ts';
import { h } from './h.ts';

export const report = Router();

report.get('/report/competitors', h((req, res) => res.json(competitorSummary(req.query))));

report.post('/report/insights', h(async (req, res) => res.json(await reportInsights(req.body ?? {}))));

report.get('/export/xlsx', h(async (req, res) => {
  const win = reportWindow(req.query);
  const stamp = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  res.attachment(win.from && win.to ? `radar-doi-thu_${win.from}_den_${win.to}.xlsx` : `radar-doi-thu_${win.days}-ngay_${stamp}.xlsx`);
  res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.send(await exportXlsx(req.query));
}));

report.get('/reports', (_req, res) => res.json(listReports()));

report.get('/reports/:name', (req, res) => {
  const name = req.params.name;
  if (!/^[\w.-]+\.(pdf|xlsx)$/.test(name)) {
    res.status(400).json({ error: 'Tên file không hợp lệ' });
    return;
  }
  res.download(path.join(reportDir(), name), name, (err) => {
    if (err && !res.headersSent) res.status(404).json({ error: 'Không tìm thấy file' });
  });
});

report.post('/reports/generate', h(async (req, res) => {
  const b = req.body ?? {};
  const DAY = /^\d{4}-\d{2}-\d{2}$/;
  if (DAY.test(String(b.from ?? '')) && DAY.test(String(b.to ?? ''))) {
    const [from, to] = [String(b.from), String(b.to)].sort();
    res.json({ message: await generateReport(7, `${from}_den_${to}`, { from, to }) });
    return;
  }
  const days = Math.max(1, Math.min(90, Math.floor(Number(b.days) || 7)));
  res.json({ message: await generateReport(days, days === 7 ? 'tuan' : `${days}-ngay`) });
}));
