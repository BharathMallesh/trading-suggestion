// Round 83: the 5th YouTube intraday (VWAP) paper version — "Filtered: GO days + STRONG stocks (top 200)": the filtered
// rules unchanged (improved rules, buys only, GO days only, STRONG only, 2 trades a day, 1 per stock, ₹1,000 risk) on
// every top-200 stock STRONG at the last close before the session (paper-bot/vwap-pullback.mjs strong200,
// vwap-filtered.mjs F7 / strongUniverseTrades, collector.mjs extra STRONG stocks).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TMP = mkdtempSync(join(tmpdir(), 'trading-r83-'));
process.env.VWAP_PAPER_PATH = join(TMP, 'vwap-paper.json');
process.env.VWAP_SEEN_PATH = join(TMP, 'vwap-seen.json');
process.env.CANDLE_STORE = join(TMP, 'candles');
process.env.VWAP_FILTERED_PATH = join(TMP, 'vwap-filtered.json');
after(() => rmSync(TMP, { recursive: true, force: true }));

const v = await import('./paper-bot/vwap-pullback.mjs');
const f = await import('./paper-bot/vwap-filtered.mjs');
const c = await import('./paper-bot/collector.mjs');

const TIMES = [];
for (let m = 9 * 60 + 15; m <= 15 * 60 + 25; m += 5) TIMES.push(`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
/** One session: steady uptrend, a dip to the 20 MA at `dip` that closes back above it (a long signal), then a rally. */
function session(date, start = 100, dip = '11:00') {
  const rows = [];
  let p = start;
  const k = TIMES.indexOf(dip);
  TIMES.forEach((t, i) => {
    const o = p;
    let cl = p + 0.1;
    if (i === k) cl = p - 0.6;
    if (i > k && i < k + 12) cl = p + 0.4; // rally for an hour after the dip
    const lo = Math.min(o, cl) - 0.05;
    const hi = Math.max(o, cl) + 0.05;
    rows.push({ date: `${date} ${t}`, open: o, high: hi, low: i === k ? lo - 0.5 : lo, close: i === k ? p + 0.05 : cl, volume: 1000 });
    p = i === k ? p + 0.05 : cl;
  });
  return rows;
}
/** Daily bars rising into `date` (above the 20-day average at the previous close). */
const dailyUp = (date, n = 45) => Array.from({ length: n }, (_, i) => ({ date: new Date(Date.parse(`${date}T00:00:00Z`) - (n - i) * 86400000).toISOString().slice(0, 10), open: 90 + i, high: 91 + i, low: 89 + i, close: 90 + i }));
const yes = () => true;
const no = () => false;
const R = v.PAPER_VARIANTS.strong200.rules;

// ------------------------------------------------------------------ the version itself ---
test('the 5th version: same rules and limits as "filtered", top-200 STRONG universe, record from 3 Dec 2026', () => {
  const s = v.PAPER_VARIANTS.strong200;
  assert.deepEqual(Object.keys(v.PAPER_VARIANTS), ['video', 'improved', 'scanner', 'filtered', 'strong200']);
  assert.match(s.label, /^Filtered: GO days \+ STRONG stocks \(top 200\)/);
  assert.deepEqual(s.rules, v.PAPER_VARIANTS.filtered.rules, 'the filtered version\'s rules, unchanged');
  assert.equal(s.rules.maxPerDay, 2);
  assert.equal(s.rules.riskRs, 1000);
  assert.ok(s.rules.longOnly && s.rules.goodDay && s.rules.goodStock && s.rules.dailyTrend && s.rules.stopAtr === 3);
  assert.equal(s.universe, 'strong');
  assert.equal(s.stocks, undefined, 'no fixed list');
  assert.equal(s.startedAt, '2026-12-03', 'starts with the next session');
  assert.equal(f.VARIANTS.F7.rules, s.rules, 'F7 backtests exactly the paper rules');
  assert.equal(f.VARIANTS.F7.universe, 'strong');
});

// ------------------------------------------------- the universe from prior labels only ---
function stockSeries(n = 300) {
  const series = new Map();
  const dates = Array.from({ length: n }, (_, i) => new Date(Date.parse('2025-01-01T00:00:00Z') + i * 86400000).toISOString().slice(0, 10));
  // AAA and BBB climb (STRONG); the rest drift lower
  for (let k = 0; k < 10; k++) {
    const sym = k === 0 ? 'AAA' : k === 1 ? 'BBB' : `S${k}`;
    series.set(sym, dates.map((date, i) => ({ date, open: 1, high: 1, low: 1, close: k < 2 ? 100 * (1.003 + k * 0.0005) ** i : 100 * (1 - 0.0005 * (k + 1)) ** i, val: 1e9 - k })));
  }
  const uni = new Map();
  for (const d of dates) uni.set(d.slice(0, 7), new Set(series.keys()));
  return { series, uni, dates };
}

test('universe: every STRONG stock at the last close BEFORE the session — the day itself and later never change it', () => {
  const { series, uni, dates } = stockSeries();
  const d = dates.at(-1); // the session
  const g = f.stockGate(f.labelHistory(series, uni, { from: '2025-06-01' }));
  const list = f.strongBefore(g, d);
  assert.deepEqual(list, ['AAA.NS', 'BBB.NS']);
  assert.equal(g.before(d).asOf, dates.at(-2), 'labels from the previous close');
  // crash both on the session day: that day's universe is unchanged (only closes before it count)…
  const crash = new Map(series);
  for (const s of ['AAA', 'BBB']) crash.set(s, series.get(s).map((x) => (x.date === d ? { ...x, close: x.close * 0.4 } : x)));
  const g2 = f.stockGate(f.labelHistory(crash, uni, { from: '2025-06-01' }));
  assert.deepEqual(f.strongBefore(g2, d), list);
  // …but the next session no longer has them
  assert.deepEqual(f.strongBefore(g2, '2099-01-01'), []);
  // a crash at the PREVIOUS close does change the session's list
  const prev = new Map(series);
  prev.set('AAA', series.get('AAA').map((x) => (x.date === dates.at(-2) ? { ...x, close: x.close * 0.4 } : x)));
  assert.deepEqual(f.strongBefore(f.stockGate(f.labelHistory(prev, uni, { from: '2025-06-01' })), d), ['BBB.NS']);
  // labelHistory is the Up/Down card's own function (moved to updown-outlook.mjs, re-exported unchanged)
  assert.equal(typeof f.labelHistory, 'function');
});

test('stocksFor: the union of each session\'s STRONG list; no gates → no stocks (fail closed); fixed lists unchanged', () => {
  const strong = (d) => (d === '2026-12-03' ? ['AAA.NS', 'BBB.NS'] : ['BBB.NS', 'CCC.NS']);
  assert.deepEqual(v.stocksFor(v.PAPER_VARIANTS.strong200, { strong }, ['2026-12-03', '2026-12-04']), ['AAA.NS', 'BBB.NS', 'CCC.NS']);
  assert.deepEqual(v.stocksFor(v.PAPER_VARIANTS.strong200, null, ['2026-12-03']), []);
  assert.deepEqual(v.stocksFor(v.PAPER_VARIANTS.strong200, { goodDay: yes }, ['2026-12-03']), [], 'gates without a STRONG list');
  assert.deepEqual(v.stocksFor(v.PAPER_VARIANTS.filtered, null, []), v.VIDEO_STOCKS);
  assert.equal(v.stocksFor(v.PAPER_VARIANTS.scanner, null, []).length, 20);
});

// ------------------------------------------------------- shared backtest (F7 / 5-year) ---
const DAY = '2026-12-03';
/** Fake gates over one session: who is STRONG, GO or not, daily closes rising. */
function fakeGates({ strong, go = true }) {
  const series = new Map(strong.map((s) => [s.replace('.NS', ''), dailyUp(DAY)]));
  return { goodDay: () => go, goodStock: (s, d) => strong.includes(s) && d === DAY, strong: (d) => (d === DAY ? strong : []), series };
}
const MANY = ['A1.NS', 'A2.NS', 'A3.NS', 'A4.NS', 'A5.NS', 'A6.NS'];
const DIPS = { 'A1.NS': '11:30', 'A2.NS': '11:15', 'A3.NS': '12:00', 'A4.NS': '11:00', 'A5.NS': '11:45', 'A6.NS': '12:30' }; // the 20 MA is ready from 10:50
const read = (s) => (DIPS[s] ? session(DAY, 100, DIPS[s]) : []);

test('2 a day across many STRONG stocks: the two earliest signals; 1 per stock', () => {
  // each stock alone gives exactly one long (one per stock per day, even with later pullbacks)
  for (const s of MANY) assert.equal(v.backtestStock(s, read(s), R, { goodDay: yes, goodStock: yes, daily: v.dailyTrendLookup(dailyUp(DAY)) }).length, 1, s);
  const r = f.strongUniverseTrades({ read, gates: fakeGates({ strong: MANY }), symbols: MANY, sessions: [DAY] });
  assert.equal(r.trades.length, 2, 'the account takes at most 2 a day');
  assert.deepEqual(r.trades.map((t) => t.symbol), ['A4.NS', 'A2.NS'], 'earliest first (11:05, 11:20)');
  assert.ok(r.trades.every((t) => t.side === 'long' && t.date === DAY));
  assert.equal(new Set(r.trades.map((t) => t.symbol)).size, r.trades.length, 'one per stock');
  assert.ok(r.trades.every((t) => Math.abs((t.entry - t.stop) * t.qty - 1000) < (t.entry - t.stop) + 1e-9), '₹1,000 risk a trade');
  // a stock that is not STRONG that day is never traded, even with the earliest signal
  const r2 = f.strongUniverseTrades({ read, gates: fakeGates({ strong: ['A1.NS', 'A3.NS', 'A6.NS'] }), symbols: MANY, sessions: [DAY] });
  assert.deepEqual(r2.trades.map((t) => t.symbol), ['A1.NS', 'A3.NS']);
});

test('no trades on a non-GO day (backtest)', () => {
  const r = f.strongUniverseTrades({ read, gates: fakeGates({ strong: MANY, go: false }), symbols: MANY, sessions: [DAY] });
  assert.equal(r.trades.length, 0);
  assert.equal(r.coverage.goDays, 0);
  assert.equal(r.coverage.strongStockDays, 0, 'a non-GO day does not even count its STRONG list');
});

test('"no intraday data": a STRONG stock without saved bars takes no trade and is counted, never guessed', () => {
  // ZZZ is STRONG but has no history file; A5 has a file but no bars that day
  const strong = ['A5.NS', 'A6.NS', 'ZZZ.NS'];
  const rd = (s) => (s === 'A5.NS' ? session('2026-12-02', 100, '11:00') : read(s));
  const r = f.strongUniverseTrades({ read: rd, gates: fakeGates({ strong }), symbols: ['A5.NS', 'A6.NS'], sessions: [DAY] });
  assert.deepEqual(r.trades.map((t) => t.symbol), ['A6.NS']);
  assert.deepEqual([r.coverage.strongStockDays, r.coverage.withData, r.coverage.noHistory, r.coverage.noBars], [3, 1, 1, 1]);
  assert.deepEqual(r.coverage.missing, { ZZZ: 1 });
  // the live / paper side: which of the day's STRONG stocks have 5-minute bars
  const cov = v.strongCoverage({ strong: () => strong }, DAY, new Map([['A6.NS', read('A6.NS')], ['A5.NS', session('2026-12-02')]]));
  assert.deepEqual(cov, { strong: ['A5', 'A6', 'ZZZ'], withData: ['A6'], noData: ['A5', 'ZZZ'] });
});

// ------------------------------------------------------------------------ paper + live ---
const NOW_CLOSE = new Date('2026-12-03T12:00:00Z'); // 17:30 IST, after the close
const morning = (level) => (date) => ({ session: date, level, good: level === 'go', levelAsOf: '2026-12-02', signs: [], labelsAsOf: '2026-12-02', labels: {}, qualifying: [], strongCount: 0, strong: [] });
/** 5-minute bars per symbol (missing → throws, like Yahoo with no data), daily bars rising. */
const loader = (bySym) => async (s, o) => {
  if (o.interval !== '5m') return dailyUp(DAY);
  if (!bySym[s]) throw new Error('No data found, symbol may be delisted');
  return bySym[s];
};
const allBars = Object.fromEntries([...v.VIDEO_STOCKS, ...MANY].map((s) => [s, session(DAY, 100, DIPS[s] || '11:00')]));

test('paper record: 2 a day across many STRONG stocks, only STRONG ones, each session\'s check saved', async () => {
  process.env.VWAP_PAPER_PATH = join(TMP, 'p1.json');
  const gates = { goodDay: yes, goodStock: (s) => MANY.includes(s), strong: (d) => (d === DAY ? MANY : []), morning: morning('go') };
  const r = await v.paperUpdate({ loadCandles: loader(allBars), now: NOW_CLOSE, gates });
  const st = JSON.parse(readFileSync(process.env.VWAP_PAPER_PATH, 'utf8'));
  const mine = st.trades.filter((t) => t.variant === 'strong200');
  assert.deepEqual(mine.map((t) => t.symbol), ['A4.NS', 'A2.NS']);
  assert.equal(r.byVariant.strong200.trades, 2);
  assert.deepEqual(st.universeDays.strong200[DAY], { level: 'go', levelAsOf: '2026-12-02', labelsAsOf: '2026-12-02', strong: MANY.map((s) => s.replace('.NS', '')), withData: MANY.map((s) => s.replace('.NS', '')), noData: [] });
  assert.equal(st.trades.filter((t) => t.variant === 'filtered').length, 0, 'the 4-stock version: none of its stocks is STRONG here');
  assert.ok(st.trades.some((t) => t.variant === 'video'), 'the other versions still trade');
  assert.match(v.closeSummary(st, DAY)[4], /^Filtered top 200: 2 trades/);
  assert.equal(r.strongFrom, '2026-12-03');
});

test('paper record: no trades on a non-GO day; nothing before the 3 Dec start', async () => {
  process.env.VWAP_PAPER_PATH = join(TMP, 'p2.json');
  const gates = { goodDay: no, goodStock: (s) => MANY.includes(s), strong: () => MANY, morning: morning('careful') };
  await v.paperUpdate({ loadCandles: loader(allBars), now: NOW_CLOSE, gates });
  let st = JSON.parse(readFileSync(process.env.VWAP_PAPER_PATH, 'utf8'));
  assert.equal(st.trades.filter((t) => t.variant === 'strong200').length, 0);
  assert.equal(st.universeDays.strong200[DAY].level, 'careful');
  // 2 Dec (before the start) records nothing for it, even on a GO day
  process.env.VWAP_PAPER_PATH = join(TMP, 'p3.json');
  const bars2 = Object.fromEntries(Object.keys(allBars).map((s) => [s, session('2026-12-02', 100, DIPS[s] || '11:00')]));
  await v.paperUpdate({ loadCandles: loader(bars2), now: new Date('2026-12-02T12:00:00Z'), gates: { goodDay: yes, goodStock: yes, strong: () => MANY, morning: morning('go') } });
  st = JSON.parse(readFileSync(process.env.VWAP_PAPER_PATH, 'utf8'));
  assert.equal(st.trades.filter((t) => t.variant === 'strong200').length, 0);
  assert.equal(st.variants.strong200.startedAt, '2026-12-03');
});

test('today\'s signals: GO level, the STRONG list, which have data ("no intraday data" otherwise), 2-a-day', async () => {
  const now = new Date('2026-12-03T07:00:00Z'); // 12:30 IST, live
  const strong = [...MANY, 'NODATA.NS'];
  const gates = { goodDay: yes, goodStock: (s) => strong.includes(s), strong: () => strong, morning: morning('go') };
  const d = await v.todaySignals({ loadCandles: loader(allBars), now, gates });
  const s = d.variants.strong200;
  assert.equal(s.universe, 'strong');
  assert.equal(s.filter.level, 'go');
  assert.deepEqual(s.filter.noData, ['NODATA'], 'no bars → listed, never guessed');
  assert.equal(s.filter.withData.length, 6);
  assert.equal(s.off, null);
  assert.deepEqual(s.trades.map((t) => t.symbol), ['A4.NS', 'A2.NS']);
  assert.equal(s.slotsLeft, 0);
  assert.equal(s.recordFrom, '2026-12-03');
  assert.ok(!s.trades.some((t) => t.symbol === 'NODATA.NS'));
  // not GO: no trades, the list is still shown
  const off = await v.todaySignals({ loadCandles: loader(allBars), now, gates: { ...gates, goodDay: no, morning: morning('stay') } });
  assert.equal(off.variants.strong200.off, 'No trades today: not a good day.');
  assert.equal(off.variants.strong200.trades.length, 0);
  assert.equal(off.variants.strong200.filter.strong.length, 7);
  // every STRONG stock without data → no trades, said plainly
  const none = await v.todaySignals({ loadCandles: loader({ 'TRENT.NS': allBars['TRENT.NS'] }), now, gates: { ...gates, strong: () => ['NODATA.NS', 'ZZZ.NS'] } });
  assert.match(none.variants.strong200.off, /none of the STRONG stocks has 5-minute data/);
  assert.deepEqual(none.variants.strong200.filter.noData, ['NODATA', 'ZZZ']);
  // no gates at all (e.g. injected candles): fail closed
  const nog = await v.todaySignals({ loadCandles: loader(allBars), now, gates: null });
  assert.equal(nog.variants.strong200.trades.length, 0);
  assert.match(nog.variants.strong200.off, /not available/);
});

test('live snapshots from a server still on older code do not turn the new version\'s trades into "revised only"', () => {
  const t = { symbol: 'A4.NS', side: 'long', date: DAY, time: '11:05', net: 100 };
  // snapshots that day, saved before versions were listed (old server): they covered only the first four versions
  const old = { days: { [DAY]: 12 }, keys: {}, lastSnap: { [DAY]: '14:55' } };
  assert.equal(v.snapped(old, DAY, 'filtered'), true);
  assert.equal(v.snapped(old, DAY, 'strong200'), false);
  const r = v.liveFirstDay({ date: DAY, variant: 'strong200', recomputed: [t], seen: old, rules: R });
  assert.deepEqual(r.trades.map((x) => [x.symbol, x.seenLive]), [['A4.NS', null]], 'kept, marked "no live check"');
  assert.equal(r.revisedOnly.length, 0);
  // a new-code snapshot lists the versions it covered
  process.env.VWAP_SEEN_PATH = join(TMP, 'seen2.json');
  v.noteLiveSeen({ live: true, date: DAY, lastBar: '11:10', variants: { video: { trades: [] }, strong200: { trades: [t] } } }, new Date('2026-12-03T06:00:00Z'));
  const seen = v.loadSeen();
  assert.deepEqual(seen.variantsSeen[DAY], ['video', 'strong200']);
  assert.equal(v.snapped(seen, DAY, 'strong200'), true);
  assert.equal(v.liveFirstDay({ date: DAY, variant: 'strong200', recomputed: [t], seen, rules: R }).trades[0].seenLive, true);
  process.env.VWAP_SEEN_PATH = join(TMP, 'vwap-seen.json');
});

// ---------------------------------------------------------------------------- collector ---
test('collector: extra STRONG stocks — only those not already collected, capped, 5-minute only, one at a time', async () => {
  assert.deepEqual(c.extraStrong(['AAA.NS', 'BHEL.NS', 'ZZZ.NS', '^NSEI'], ['BHEL.NS']), ['AAA.NS', 'ZZZ.NS']);
  assert.equal(c.extraStrong(Array.from({ length: 60 }, (_, i) => `X${i}.NS`), []).length, c.MAX_EXTRA);
  let live = 0;
  let peak = 0;
  const calls = [];
  const ld = async (s, o) => {
    calls.push([s, o.interval]);
    live++;
    peak = Math.max(peak, live);
    await new Promise((r) => setTimeout(r, 5));
    live--;
    if (s === 'BAD.NS') throw new Error('boom');
    return [{ date: `${DAY} 10:00`, ts: 1764736200, open: 1, high: 1, low: 1, close: 1, volume: 1 }];
  };
  const rep = await c.collectExtra({ symbols: ['AAA.NS', 'BAD.NS', 'ZZZ.NS'], loadCandles: ld, now: Date.parse('2026-12-03T12:00:00Z'), pauseMs: 1, date: '2026-12-02' });
  assert.equal(peak, 1, 'paced: one request at a time');
  assert.ok(calls.every(([, i]) => i === '5m'), '5-minute only');
  assert.equal(calls.length, 4, '3 requests + 1 retry for the failure');
  assert.deepEqual(rep.map((r) => [r.symbol, r.added, !!r.error]), [['AAA.NS', 1, false], ['BAD.NS', 0, true], ['ZZZ.NS', 1, false]]);
  assert.equal(c.readStore('AAA.NS', '5m').length, 1);
  assert.deepEqual(c.readExtra().current, ['AAA.NS', 'BAD.NS', 'ZZZ.NS']);
  // the gap check ignores the extras (collected only while STRONG) but still checks the usual stocks
  const dir = join(process.env.CANDLE_STORE, '5m');
  mkdirSync(dir, { recursive: true });
  const bars = (days) => days.map((d, i) => ({ date: `${d} 10:00`, ts: 1764000000 + i * 86400 }));
  writeFileSync(join(dir, '^NSEI.json.gz'), gzipSync(JSON.stringify(bars(['2026-12-01', '2026-12-02', '2026-12-03']))));
  writeFileSync(join(dir, 'OLD.NS.json.gz'), gzipSync(JSON.stringify(bars(['2026-12-01']))));
  const gaps = c.storeGaps('2026-12-03').join(' ');
  assert.match(gaps, /OLD\.NS/);
  assert.doesNotMatch(gaps, /AAA\.NS|ZZZ\.NS/);
});

// ---------------------------------------------------------------------------- the card ---
test('the card: the red warning stays; the top-200 block, "no intraday data" and F7 are shown; Breakdown and 5-year wiring', () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  assert.match(html, /Don't act on these VWAP signals/);
  const js = readFileSync(new URL('./static/js/08-intraday-vwap.js', import.meta.url), 'utf8');
  assert.match(js, /function vpfStrong/);
  assert.match(js, /no intraday data/);
  assert.match(js, /f\.f7Verdict/);
  assert.match(js, /check only/);
  const bd = readFileSync(new URL('./paper-bot/breakdown.mjs', import.meta.url), 'utf8');
  assert.match(bd, /'filtered', 'strong200'\]\.map\(\(v\) => \[`vwap\|\$\{v\}`/);
  const i5 = readFileSync(new URL('./paper-bot/intraday-5y.mjs', import.meta.url), 'utf8');
  assert.match(i5, /strongUniverseTrades/);
});
