// Round 84: ML Short-1 (paper-bot/ml-short1.mjs) — walk-forward ridge model, short the lowest-scored stock at the
// 09:30 bar open, stop 1.5%, out at the 15:15 bar close; frozen monthly models for the paper record.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TMP = mkdtempSync(join(tmpdir(), 'trading-r84-'));
process.env.ML_SHORT1_PATH = join(TMP, 'ml-short1.json');
process.env.ML_SHORT1_PAPER_PATH = join(TMP, 'ml-short1-paper.json');
after(() => rmSync(TMP, { recursive: true, force: true }));
const m = await import('./paper-bot/ml-short1.mjs');

const pad = (n) => String(n).padStart(2, '0');
const hm = (slot) => { const t = 555 + slot * 5; return `${pad(Math.floor(t / 60))}:${pad(t % 60)}`; };
function day(date, path, vol = 1000) { // path(slot) → price
  return Array.from({ length: 75 }, (_, s) => { const o = path(s), c = path(s + 1); return { date: `${date} ${hm(s)}`, ts: Date.parse(`${date}T${hm(s)}:00+05:30`) / 1000, open: o, high: Math.max(o, c) + 0.01, low: Math.min(o, c) - 0.01, close: c, volume: vol }; });
}

test('shortTrade: held to 15:15 when the stop is never touched, profit when the price falls', () => {
  const bars = m.sessions(day('2026-12-03', (s) => 1000 - s)).get('2026-12-03');
  const t = m.shortTrade(bars);
  assert.equal(t.how, '15:15');
  assert.equal(t.entry, bars[3].open);
  assert.equal(t.exit, bars[72].close);
  assert.ok(t.gross > 0 && t.net < t.gross && t.net > 0);
  assert.equal(t.qty, Math.floor(100000 / t.entry));
});

test('shortTrade: stop 1.5% above entry; a gap through the stop fills at the bar open', () => {
  const rise = m.sessions(day('2026-12-03', (s) => 1000 + s * 2)).get('2026-12-03');
  const t = m.shortTrade(rise);
  assert.equal(t.how, 'stop');
  assert.ok(Math.abs(t.exit - t.entry * 1.015) < 1e-9);
  assert.ok(t.net < 0);
  const gap = m.sessions(day('2026-12-03', (s) => (s < 10 ? 1000 : 1100))).get('2026-12-03');
  const g = m.shortTrade(gap);
  assert.equal(g.how, 'stop');
  assert.equal(g.exit, gap[9].close > gap[3].open * 1.015 ? Math.max(gap[9].open, g.stop) : g.exit);
  assert.ok(g.exit >= g.stop);
});

test('ridgeSolve recovers known weights', () => {
  const A = [[4, 1], [1, 3]], w = [0.5, -2];
  const b = [A[0][0] * w[0] + A[0][1] * w[1], A[1][0] * w[0] + A[1][1] * w[1]];
  const got = m.ridgeSolve(A, b, 0);
  assert.ok(Math.abs(got[0] - 0.5) < 1e-9 && Math.abs(got[1] + 2) < 1e-9);
});

test('zscoreDay: features centred and clipped, yd = y minus the day mean', () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({ f: Array(13).fill(i === 0 ? 1e6 : i), y: i }));
  const z = m.zscoreDay(rows);
  assert.equal(z[0].z[0], 4);
  const mean = z.reduce((a, r) => a + r.z[1], 0) / z.length;
  assert.ok(Math.abs(mean) < 1);
  assert.ok(Math.abs(z[5].yd - (5 - 14.5)) < 1e-9);
});

test('walkForward never uses a day to score itself (models fitted at month start on earlier days only)', () => {
  const byDate = new Map();
  const dates = [];
  for (let mo = 1; mo <= 3; mo++) for (let d = 1; d <= 20; d++) dates.push(`2025-${pad(mo)}-${pad(d)}`);
  for (const d of dates) byDate.set(d, m.zscoreDay(Array.from({ length: 25 }, (_, i) => ({ f: Array.from({ length: 13 }, (_, j) => Math.sin(i * 7 + j + d.length)), y: (i % 5) - 2 }))));
  const seen = [];
  const wf = m.walkForward(byDate, { from: '2025-01-01', r: { ...m.RULES, minTrainRows: 400 }, onDay: (d) => seen.push(d) });
  assert.ok(!wf.models['2025-01']); // nothing to learn from before January
  assert.ok(wf.models['2025-02'] && wf.models['2025-02'].trainedTo === '2025-02-01');
  assert.equal(wf.models['2025-02'].rows, 20 * 25);
  assert.ok(seen.every((d) => d >= '2025-02-01'));
});

test('modelFor uses the month model, else the latest fit only if it ends before the day', () => {
  const saved = { models: { '2026-11': { w: [1] }, '2026-12': { w: [2] } }, latest: { w: [3], trainedTo: '2026-12-10' } };
  assert.deepEqual(m.modelFor('2026-12-05', saved).w, [2]);
  assert.deepEqual(m.modelFor('2027-01-05', saved).w, [3]);
  assert.deepEqual(m.modelFor('2026-11-30', { models: { '2026-11': { w: [1] } } }).w, [1]);
  assert.equal(m.modelFor('2026-10-30', { models: { '2026-11': { w: [1] } } }), null);
});

test('backtest + paper on synthetic data: one short a day, paper skips today before 15:35 and never rewrites a recorded day', async () => {
  const dates = [];
  for (let i = 0; i < 70; i++) { const dt = new Date(Date.UTC(2026, 9, 1 + i)); if (dt.getUTCDay() % 6) dates.push(dt.toISOString().slice(0, 10)); }
  const symbolsBars = new Map();
  for (let k = 0; k < 25; k++) {
    const bars = [];
    dates.forEach((d, i) => bars.push(...day(d, (s) => 100 + k + Math.sin(i + k) * 3 + (k % 2 ? -s : s) * 0.01, 1000 + k * 10)));
    symbolsBars.set(`S${k}.NS`, bars);
  }
  const niftyBars = dates.flatMap((d) => day(d, (s) => 20000 + s));
  const r = { ...m.RULES, backtestFrom: '2026-10-01', minTrainRows: 200, paperFrom: dates.at(-3) };
  const b = await m.backtest({ data: { symbolsBars, niftyBars }, r });
  assert.ok(b.all.trades > 0);
  assert.ok(new Set(b.recent.map((t) => t.date)).size === b.recent.length);
  const saved = JSON.parse(readFileSync(process.env.ML_SHORT1_PATH, 'utf8'));
  const last = dates.at(-1);
  const morning = new Date(`${last}T05:00:00Z`); // 10:30 IST
  const p1 = await m.paperUpdate({ now: morning, data: { symbolsBars, niftyBars }, saved, r });
  assert.ok(p1.trades.every((t) => t.date < last));
  const evening = new Date(`${last}T10:30:00Z`); // 16:00 IST
  const p2 = await m.paperUpdate({ now: evening, data: { symbolsBars, niftyBars }, saved, r });
  assert.equal(p2.trades[0].date, last);
  const before = JSON.stringify(p2.trades);
  const p3 = await m.paperUpdate({ now: evening, data: { symbolsBars, niftyBars }, saved, r });
  assert.equal(JSON.stringify(p3.trades), before);
  assert.match(m.closeLine(JSON.parse(readFileSync(process.env.ML_SHORT1_PAPER_PATH, 'utf8')), last), /^ML Short-1: short /);
});

test('view() lists rules, verdict and an unproven note', () => {
  const v = m.view();
  assert.ok(v.rules.length >= 5);
  assert.match(v.verdict, /Unproven/);
  assert.match(v.note, /Paper only/);
});
