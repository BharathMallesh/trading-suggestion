// Round 81: the YouTube intraday (VWAP) "filtered" version — trade only on "Trade today?" GO days, buys only, only in
// Up/Down STRONG stocks, both decided from closes BEFORE the open (paper-bot/vwap-filtered.mjs + vwap-pullback.mjs).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TMP = mkdtempSync(join(tmpdir(), 'trading-r81-'));
process.env.VWAP_PAPER_PATH = join(TMP, 'vwap-paper.json');
process.env.VWAP_SEEN_PATH = join(TMP, 'vwap-seen.json');
process.env.CANDLE_STORE = join(TMP, 'candles');
process.env.VWAP_FILTERED_PATH = join(TMP, 'vwap-filtered.json');
after(() => rmSync(TMP, { recursive: true, force: true }));

const v = await import('./paper-bot/vwap-pullback.mjs');
const f = await import('./paper-bot/vwap-filtered.mjs');

const TIMES = [];
for (let m = 9 * 60 + 15; m <= 15 * 60 + 25; m += 5) TIMES.push(`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
/** One session: steady uptrend, a dip to the 20 MA at 11:00 that closes back above it (a long signal), then a rally. */
function session(date, start = 100) {
  const rows = [];
  let p = start;
  for (const t of TIMES) {
    const o = p;
    let c = p + 0.1;
    if (t === '11:00') c = p - 0.6;
    if (t > '11:00' && t < '12:00') c = p + 0.4;
    const lo = Math.min(o, c) - 0.05;
    const hi = Math.max(o, c) + 0.05;
    rows.push({ date: `${date} ${t}`, open: o, high: hi, low: t === '11:00' ? lo - 0.5 : lo, close: t === '11:00' ? p + 0.05 : c, volume: 1000 });
    p = t === '11:00' ? p + 0.05 : c;
  }
  return rows;
}
/** The same session upside down: a short signal. */
const mirror = (rows) => rows.map((r) => ({ ...r, open: 300 - r.open, close: 300 - r.close, high: 300 - r.low, low: 300 - r.high }));
/** Daily bars rising into `date` (so the stock is above its 20-day average at the previous close). */
const dailyUp = (date, n = 40) => Array.from({ length: n }, (_, i) => ({ date: new Date(Date.parse(`${date}T00:00:00Z`) - (n - i) * 86400000).toISOString().slice(0, 10), open: 90 + i, high: 91 + i, low: 89 + i, close: 90 + i }));
const yes = () => true;
const no = () => false;

// ------------------------------------------------------------------------ good-day gate ---
function market(n = 320, from = '2025-01-01') {
  const N = [];
  const vix = [];
  let d = Date.parse(`${from}T00:00:00Z`);
  for (let i = 0; i < n; i++) {
    const date = new Date(d).toISOString().slice(0, 10);
    const c = 20000 + (i % 7) * 10; // quiet market
    N.push({ date, open: c, high: c + 40, low: c - 40, close: c });
    vix.push({ date, close: 30 - i * 0.02 }); // drifting lower: never in its top 20%, no jumps
    d += 86400000;
  }
  return { N, vix };
}

test('good-day gate: session d uses only closes before d — changing d itself or later never changes it', () => {
  const { N, vix } = market();
  const d = N[300].date;
  const before = f.dayGate(N, vix).at(d);
  assert.equal(before.level, 'go');
  assert.equal(before.asOf, N[299].date, 'the last close BEFORE the session');
  // a crash and a VIX spike ON d and after it: d's gate is unchanged
  const N2 = N.map((x, i) => (i >= 300 ? { ...x, close: x.close * 0.9, low: x.low * 0.85 } : x));
  const vix2 = vix.map((x, i) => (i >= 300 ? { ...x, close: x.close * 2 } : x));
  assert.deepEqual(f.dayGate(N2, vix2).at(d), before);
  // …but the next session sees it (STAY OUT after a ≥ 1.5% fall / VIX jump at the previous close)
  assert.equal(f.dayGate(N2, vix2).level(N[301].date), 'stay');
  // a fall at the previous close does change d
  const N3 = N.map((x, i) => (i === 299 ? { ...x, close: N[298].close * 0.98 } : x));
  assert.equal(f.dayGate(N3, vix).level(d), 'stay');
  assert.equal(f.dayGate(N3, vix).goodDay(d), false);
});

test('good-day gate: missing VIX or too little history = not a good day (fail closed)', () => {
  const { N, vix } = market();
  const d = N[300].date;
  const vixGap = vix.filter((x) => x.date !== N[299].date);
  assert.equal(f.dayGate(N, vixGap).level(d), null);
  assert.equal(f.dayGate(N, vixGap).goodDay(d), false);
  assert.equal(f.dayGate(N, vix).goodDay(N[100].date), false, 'fewer than 250 days before it');
});

test('good-day gate: the same intraday level as "Trade today?" (signsAt + levelOf at the previous close)', async () => {
  const tt = await import('./paper-bot/trade-today.mjs');
  const { N, vix } = market();
  const vmap = new Map(vix.map((x) => [x.date, x.close]));
  for (const i of [290, 300, 310]) assert.equal(f.dayGate(N, vix).level(N[i + 1].date), tt.levelOf('intraday', tt.signsAt(N, vmap, i).flags));
});

// ---------------------------------------------------------------------- good-stock gate ---
function stockSeries(n = 300) {
  const series = new Map();
  const dates = Array.from({ length: n }, (_, i) => new Date(Date.parse('2025-01-01T00:00:00Z') + i * 86400000).toISOString().slice(0, 10));
  // 10 stocks: AAA climbs steadily (top momentum, above 200d, at its high); the rest drift lower
  for (let k = 0; k < 10; k++) {
    const sym = k === 0 ? 'AAA' : `S${k}`;
    series.set(sym, dates.map((date, i) => ({ date, open: 1, high: 1, low: 1, close: k === 0 ? 100 * 1.003 ** i : 100 * (1 - 0.0005 * (k + 1)) ** i, val: 1e9 - k })));
  }
  const uni = new Map();
  for (const d of dates) uni.set(d.slice(0, 7), new Set(series.keys()));
  return { series, uni, dates };
}

test('good-stock gate: the Up/Down card\'s STRONG label from the session BEFORE the day', async () => {
  const u = await import('./paper-bot/updown-outlook.mjs');
  const { series, uni, dates } = stockSeries();
  const hist = f.labelHistory(series, uni, { from: '2025-01-01' });
  const last = dates.at(-1);
  // same label as the card's rule on the same cross-section
  const rows = [...series].map(([s, r]) => ({ s, f: u.features(r.map((x) => x.close), r.length - 1) }));
  const sorted = rows.map((x) => x.f.mom).sort((a, b) => a - b);
  for (const x of rows) assert.equal(hist.byDate.get(last).get(x.s), u.labelOf(x.f, u.percentile(sorted, x.f.mom, { member: true })));
  const g = f.stockGate(hist);
  assert.equal(g.label('AAA.NS', '2099-01-01'), 'strong');
  assert.equal(g.goodStock('AAA.NS', '2099-01-01'), true);
  assert.equal(g.goodStock('S5.NS', '2099-01-01'), false);
  // the day's own label is never used: a crash ON the day flips only the next day's answer
  const crash = new Map(series);
  crash.set('AAA', series.get('AAA').map((x) => (x.date === last ? { ...x, close: x.close * 0.5 } : x)));
  const g2 = f.stockGate(f.labelHistory(crash, uni, { from: '2025-01-01' }));
  assert.equal(g2.goodStock('AAA.NS', last), g.goodStock('AAA.NS', last));
  assert.equal(g2.goodStock('AAA.NS', '2099-01-01'), false);
  assert.equal(g.before(dates[0]).asOf, null, 'nothing before the first day');
});

test('backtestStock: good-stock gate and buys only', () => {
  const R = v.PAPER_VARIANTS.filtered.rules;
  const daily = v.dailyTrendLookup(dailyUp('2026-12-01'));
  const long = session('2026-12-01');
  assert.equal(v.backtestStock('X.NS', long, R, { daily, goodDay: yes, goodStock: yes }).length, 1);
  assert.equal(v.backtestStock('X.NS', long, R, { daily, goodDay: yes, goodStock: no }).length, 0, 'not STRONG → no trade');
  // a short signal: taken by the video rules, never by the filtered version
  const short = mirror(session('2026-12-01', 200));
  assert.equal(v.backtestStock('X.NS', short, v.RULES)[0]?.side, 'short');
  assert.equal(v.backtestStock('X.NS', short, { ...v.RULES, longOnly: true, goodDay: true, goodStock: true }, { goodDay: yes, goodStock: yes }).length, 0, 'buys only');
  assert.ok(v.backtestStock('X.NS', long, R, { daily, goodDay: yes, goodStock: yes }).every((t) => t.side === 'long'));
});

test('no trades on a non-GO day, and none when the gates are missing (fail closed)', () => {
  const R = v.PAPER_VARIANTS.filtered.rules;
  const daily = v.dailyTrendLookup(dailyUp('2026-12-01'));
  const long = session('2026-12-01');
  assert.equal(v.backtestStock('X.NS', long, R, { daily, goodDay: no, goodStock: yes }).length, 0);
  assert.equal(v.backtestStock('X.NS', long, R, { daily }).length, 0, 'no gate data → no trade');
  // a two-day file: only the GO day trades
  const two = [...session('2026-12-01'), ...session('2026-12-02', 110)];
  const tr = v.backtestStock('X.NS', two, R, { daily: v.dailyTrendLookup(dailyUp('2026-12-03', 45)), goodDay: (d) => d === '2026-12-02', goodStock: yes });
  assert.deepEqual(tr.map((t) => t.date), ['2026-12-02']);
});

test('sizing, stops, targets and charges are exactly the improved version\'s', () => {
  const R = v.PAPER_VARIANTS.filtered.rules;
  const I = v.PAPER_VARIANTS.improved.rules;
  const { longOnly, goodDay, goodStock, ...rest } = R;
  assert.deepEqual(rest, I);
  assert.deepEqual([longOnly, goodDay, goodStock], [true, true, true]);
  assert.equal(v.PAPER_VARIANTS.filtered.stocks, undefined, 'the 4 video stocks');
  const daily = v.dailyTrendLookup(dailyUp('2026-12-01'));
  const [a] = v.backtestStock('X.NS', session('2026-12-01'), R, { daily, goodDay: yes, goodStock: yes });
  const [b] = v.backtestStock('X.NS', session('2026-12-01'), I, { daily });
  assert.deepEqual(a, b);
  assert.equal(I.riskRs, 1000);
  assert.equal(I.stopAtr, 3);
});

// --------------------------------------------------------------------------- paper walk ---
const loaderFor = (rowsByDate) => async (s, o) => (o.interval === '5m' ? rowsByDate : dailyUp(rowsByDate[0].date.slice(0, 10), 45));

test('paper walk with fake bars: the filtered version records a buy on a GO day for a STRONG stock', async () => {
  process.env.VWAP_PAPER_PATH = join(TMP, 'p1.json');
  const r = await v.paperUpdate({ loadCandles: loaderFor(session('2026-12-01')), now: new Date('2026-12-01T12:00:00Z'), gates: { goodDay: yes, goodStock: (s) => s === 'TRENT.NS' } });
  const st = JSON.parse(readFileSync(process.env.VWAP_PAPER_PATH, 'utf8'));
  const mine = st.trades.filter((t) => t.variant === 'filtered');
  assert.equal(mine.length, 1);
  assert.equal(mine[0].symbol, 'TRENT.NS');
  assert.equal(mine[0].side, 'long');
  assert.equal(r.byVariant.filtered.trades, 1);
  assert.ok(st.trades.filter((t) => t.variant === 'improved').length >= 1, 'the other versions are unchanged');
});

test('paper walk: a non-GO day records nothing for the filtered version; the others still trade', async () => {
  process.env.VWAP_PAPER_PATH = join(TMP, 'p2.json');
  await v.paperUpdate({ loadCandles: loaderFor(session('2026-12-01')), now: new Date('2026-12-01T12:00:00Z'), gates: { goodDay: no, goodStock: yes } });
  const st = JSON.parse(readFileSync(process.env.VWAP_PAPER_PATH, 'utf8'));
  assert.equal(st.trades.filter((t) => t.variant === 'filtered').length, 0);
  assert.ok(st.trades.some((t) => t.variant === 'video'));
});

test('paper walk: the filtered record starts on 1 Dec 2026 (no back-filled days); no gates (injected candles) → no trades', async () => {
  process.env.VWAP_PAPER_PATH = join(TMP, 'p3.json');
  await v.paperUpdate({ loadCandles: loaderFor(session('2026-11-27')), now: new Date('2026-11-27T12:00:00Z'), gates: { goodDay: yes, goodStock: yes } });
  let st = JSON.parse(readFileSync(process.env.VWAP_PAPER_PATH, 'utf8'));
  assert.equal(st.trades.filter((t) => t.variant === 'filtered').length, 0);
  assert.equal(st.variants.filtered.startedAt, '2026-12-01');
  process.env.VWAP_PAPER_PATH = join(TMP, 'p4.json');
  await v.paperUpdate({ loadCandles: loaderFor(session('2026-12-01')), now: new Date('2026-12-01T12:00:00Z') });
  st = JSON.parse(readFileSync(process.env.VWAP_PAPER_PATH, 'utf8'));
  assert.equal(st.trades.filter((t) => t.variant === 'filtered').length, 0);
  assert.equal(v.closeSummary(st, '2026-12-01').length, 5); // round 83 added the top-200 version
  assert.match(v.closeSummary(st, '2026-12-01')[3], /^Filtered: no trades/);
});

test('today\'s signals: the morning check, and "No trades today: not a good day" when not GO', async () => {
  const morning = (level, qualifying) => (date) => ({ session: date, level, good: level === 'go', levelAsOf: '2026-11-30', signs: [], labelsAsOf: '2026-11-30', labels: { TRENT: qualifying.length ? 'strong' : 'neutral' }, qualifying, strongCount: 9 });
  const ld = loaderFor(session('2026-12-01'));
  const now = new Date('2026-12-01T12:00:00Z');
  const stay = await v.todaySignals({ loadCandles: ld, now, gates: { goodDay: no, goodStock: yes, morning: morning('careful', ['TRENT']) } });
  assert.equal(stay.variants.filtered.off, 'No trades today: not a good day.');
  assert.equal(stay.variants.filtered.trades.length, 0);
  assert.equal(stay.filter.level, 'careful');
  const go = await v.todaySignals({ loadCandles: ld, now, gates: { goodDay: yes, goodStock: (s) => s === 'TRENT.NS', morning: morning('go', ['TRENT']) } });
  assert.equal(go.variants.filtered.off, null);
  assert.deepEqual(go.variants.filtered.trades.map((t) => [t.symbol, t.side]), [['TRENT.NS', 'long']]);
  assert.deepEqual(go.filter.qualifying, ['TRENT']);
  const none = await v.todaySignals({ loadCandles: ld, now, gates: { goodDay: yes, goodStock: no, morning: morning('go', []) } });
  assert.match(none.variants.filtered.off, /none of the 4 stocks is STRONG/);
});

// --------------------------------------------------------------------------- the bar ---
test('the pre-registered bar: all periods positive, t ≥ 2 in build, without the best 10, after tax vs arbitrage', () => {
  const mk = (date, net) => ({ date, time: '10:00', symbol: 'X.NS', side: 'long', net, gross: net + 50, rNet: net / 1000 });
  const good = [];
  for (const y of ['2020', '2021', '2022', '2023', '2024', '2025']) for (let k = 1; k <= 28; k++) good.push(mk(`${y}-0${(k % 9) + 1}-${String(k).padStart(2, '0')}`, k % 4 ? 900 : -400));
  const j = f.judge(good, { from: '2020-01-01', to: '2025-12-31' });
  assert.equal(j.works, true, JSON.stringify(j.checks));
  // one losing period fails it, whatever the rest
  const bad = good.map((t) => (t.date >= '2025' ? { ...t, net: -Math.abs(t.net) } : t));
  const j2 = f.judge(bad, { from: '2020-01-01', to: '2025-12-31' });
  assert.equal(j2.checks.allPeriodsPositive, false);
  assert.equal(j2.works, false);
  // tax by financial year with losses carried forward
  assert.equal(Math.round(f.afterTax([mk('2021-03-01', 3000), mk('2021-05-01', -1000)])), Math.round(2000 - 0.312 * 3000), 'a later year\'s loss is not carried back');
  assert.equal(Math.round(f.afterTax([mk('2021-03-01', -1000), mk('2021-05-01', 3000)])), Math.round(2000 - 0.312 * 2000), 'a loss is carried forward');
  assert.ok(Math.abs(f.arbitrage('2020-01-01', '2020-12-30') - 100000 * 0.065 * 0.792) < 1);
  assert.equal(f.block(good).noBest10, good.map((t) => t.net).sort((a, b) => b - a).slice(10).reduce((a, b) => a + b, 0));
});

test('versus: trades kept / removed / added against the unfiltered version', () => {
  const t = (d, s, net) => ({ date: d, time: '10:00', symbol: s, side: 'long', net });
  const base = [t('2021-01-04', 'A', -100), t('2021-01-04', 'B', -300), t('2021-01-05', 'A', 200)];
  const filt = [t('2021-01-04', 'A', -100), t('2021-01-05', 'C', 50)];
  const r = f.versus(filt, base);
  assert.deepEqual([r.kept.trades, r.added.trades, r.removed.trades], [1, 1, 2]);
  assert.equal(r.removed.avg, -50);
});

test('the 6 variants are fixed: F3 (main) is the paper version; periods and Breakdown wiring', () => {
  // F7 (round 83) is a later check, added after F1–F6's results; F1–F6 themselves are unchanged
  assert.deepEqual(Object.keys(f.VARIANTS), ['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7']);
  assert.ok(f.VARIANTS.F7.check && !f.VARIANTS.F7.main);
  assert.equal(f.VARIANTS.F3.rules, v.PAPER_VARIANTS.filtered.rules);
  assert.ok(f.VARIANTS.F3.main);
  assert.deepEqual(f.PERIODS.test[0], '2025-01-01');
  const bd = readFileSync(new URL('./paper-bot/breakdown.mjs', import.meta.url), 'utf8');
  assert.match(bd, /'video', 'improved', 'scanner', 'filtered', 'strong200'\]\.map\(\(v\) => \[`vwap\|\$\{v\}`/);
  const i5 = readFileSync(new URL('./paper-bot/intraday-5y.mjs', import.meta.url), 'utf8');
  assert.match(i5, /v\.gates && !gates/);
});

test('the card keeps the red warning and ends with "Not advice"', () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  assert.match(html, /Don't act on these VWAP signals/);
  const js = readFileSync(new URL('./static/js/08-intraday-vwap.js', import.meta.url), 'utf8');
  assert.match(js, /No trades today: not a good day/);
  assert.match(js, /Paper only — no orders are placed\. Not advice\.<\/div>';\n  \$\('vpbOut'\)\.innerHTML = html;/);
});

test('Breakdown: a settled IPO application counts (its `open` field is the listing-day price, not "still open")', async () => {
  const bd = await import('./paper-bot/breakdown.mjs');
  const out = { rows: [], curves: [], reported: [], warnings: [], skipped: [] };
  const st = { applications: { A: { symbol: 'A', status: 'settled', closeDate: '2026-11-20', listingDate: '2026-11-26', open: 512.5, expPnl: 30 }, B: { symbol: 'B', status: 'awaiting listing', closeDate: '2026-11-27', listingDate: '2026-12-03', open: null } }, totals: { settled: 1, expected: { pnl: 30 } } };
  bd.PAPER_ADAPTERS['ipo-apply-paper.json'](st, out, 'ipo-apply-paper.json');
  assert.deepEqual(out.rows.map((r) => [r.symbol, r.pnl, r.open]), [['A', 30, false], ['B', null, true]]);
});
