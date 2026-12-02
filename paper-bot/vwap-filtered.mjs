#!/usr/bin/env node
// YouTube intraday (VWAP) — the "filtered" version (library + CLI). The user's rule (30 Nov 2026): "when you feel today
// this stock is going to do good, buy only those, and if you feel today is not a good day for trade then don't do".
//
// PRE-REGISTERED (written 30 Nov 2026 before any result of these filters was computed; also in
// scratchpad loop25/vwapfilter/hypotheses.md). Not changed after the results.
//   Good day   the "Trade today?" INTRADAY level (trade-today.mjs signsAt + levelOf) is GO, computed at the last NIFTY
//              daily bar dated strictly BEFORE the session (only closes known before the open). CAREFUL, STAY OUT or
//              not computable = not a good day.
//   Good stock LONG signals only, and only in stocks whose Up/Down label is STRONG at the last NSE session strictly
//              before the day. The saved weekly label lists start 30 Oct 2026 (they do not cover 2020→), so the label
//              is recomputed point-in-time with the Up/Down card's own code (updown-outlook.mjs features / percentile /
//              labelOf, within the point-in-time NSE top 200 of bhav-history.mjs) — the real label, not a stand-in.
//              The 20/50-day uptrend stand-in is reported once for the main version as a check only.
//   Rest       the "improved" rules unchanged (daily trend + 3×ATR stop, 1:2, 09:30–13:00, out 15:00, 2 a day,
//              ₹1,000 risk, 5× cap, intraday charges + 0.03% slippage); the same gates also on the video rules.
//   Variants   F1 good day only · F2 good stock only · F3 both (MAIN = the paper version) · F4 both on the scanner's
//              20 stocks · F5 video rules + both · F6 video rules + both on the 20 stocks.
//   Periods    build 2020–22 · check 2023–24 · test 2025-01-01 → latest (run once).
//   "Works"    after-charges total > 0 in all three periods AND day-clustered t ≥ 2 in build AND > 0 without the best
//              10 trades (2020→) AND beats ₹1 lakh in an arbitrage fund (6.5%/yr, taxed 20.8%) after 31.2% business-
//              income tax (by financial year, losses carried forward). Any miss = does not work.
// Paper only, no orders. Not advice.
//
//   node paper-bot/vwap-filtered.mjs                                       today's check: level + qualifying stocks
//   node --max-old-space-size=12000 paper-bot/vwap-filtered.mjs --backtest  the 5-year test (saves data/vwap-filtered.json)

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { candles } from '../market-data.mjs';
import { writeJsonAtomic } from '../util.mjs';
import { signsAt, levelOf, SIGNS, KINDS, nextTradingDay } from './trade-today.mjs';
import { labelHistory } from './updown-outlook.mjs';
import { isTradingDay } from './market-calendar.mjs';
import * as vp from './vwap-pullback.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SAVED = () => process.env.VWAP_FILTERED_PATH || join(HERE, 'data', 'vwap-filtered.json');
export const loadVwapFiltered = () => {
  try {
    return JSON.parse(readFileSync(SAVED(), 'utf8'));
  } catch {
    return null;
  }
};

export const PERIODS = { build: ['2020-01-01', '2022-12-31'], check: ['2023-01-01', '2024-12-31'], test: ['2025-01-01', '9999-12-31'] };
export const BAR = { minT: 2, best: 10, capital: 100000, taxRate: 0.312, arbYield: 0.065, arbTax: 0.208 };
const IMPROVED = vp.PAPER_VARIANTS.improved.rules;
const SCANNER = vp.PAPER_VARIANTS.scanner.stocks;
const BOTH = { longOnly: true, goodDay: true, goodStock: true };
export const BASES = {
  improved: { label: 'Improved, unfiltered (4 stocks)', rules: IMPROVED, stocks: vp.VIDEO_STOCKS },
  improved20: { label: 'Improved, unfiltered (20 stocks)', rules: IMPROVED, stocks: SCANNER },
  video: { label: 'Video rules, unfiltered (4 stocks)', rules: vp.RULES, stocks: vp.VIDEO_STOCKS },
  video20: { label: 'Video rules, unfiltered (20 stocks)', rules: vp.RULES, stocks: SCANNER },
};
export const VARIANTS = {
  F1: { label: 'Good day only (improved, 4 stocks)', rules: { ...IMPROVED, goodDay: true }, stocks: vp.VIDEO_STOCKS, base: 'improved' },
  F2: { label: 'Good stock only: STRONG, buys only (improved, 4 stocks)', rules: { ...IMPROVED, longOnly: true, goodStock: true }, stocks: vp.VIDEO_STOCKS, base: 'improved' },
  F3: { label: 'Both: GO day + STRONG, buys only (improved, 4 stocks) — the paper version', rules: vp.PAPER_VARIANTS.filtered.rules, stocks: vp.VIDEO_STOCKS, base: 'improved', main: true },
  F4: { label: 'Both, on the scanner\'s 20 stocks (improved)', rules: { ...IMPROVED, ...BOTH }, stocks: SCANNER, base: 'improved20' },
  F5: { label: 'Both, video rules (4 stocks)', rules: { ...vp.RULES, ...BOTH }, stocks: vp.VIDEO_STOCKS, base: 'video' },
  F6: { label: 'Both, video rules, 20 stocks', rules: { ...vp.RULES, ...BOTH }, stocks: SCANNER, base: 'video20' },
  // Added 2 Dec 2026, AFTER F1–F6's results were known (the user asked for a 5th paper version): a CHECK, not a new
  // pass/fail search. Same rules and account limits as F3 (2 a day, 1 per stock, ₹1,000 risk); the universe is every
  // stock STRONG in the point-in-time top 200 at the last close before the session (not the video's 4 stocks).
  F7: { label: 'Both, every STRONG stock in the top 200 (improved) — check, added after F1–F6', rules: vp.PAPER_VARIANTS.strong200.rules, universe: 'strong', base: null, check: true },
};

// ------------------------------------------------------------------------------- gates ---
const lastBefore = (dates, d) => {
  let lo = 0;
  let hi = dates.length - 1;
  let k = -1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (dates[m] < d) {
      k = m;
      lo = m + 1;
    } else hi = m - 1;
  }
  return k;
};

/** Good-day gate from NIFTY + India VIX daily bars: the "Trade today?" intraday level for session d, from closes before d. */
export function dayGate(niftyRows, vixRows) {
  const byDate = new Map();
  for (const x of niftyRows) if (x.close > 0 && x.high > 0) byDate.set(x.date, x);
  const N = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  const vix = new Map(vixRows.filter((x) => x.close > 0).map((x) => [x.date, x.close]));
  const dates = N.map((x) => x.date);
  const cache = new Map();
  const at = (d) => {
    if (cache.has(d)) return cache.get(d);
    const i = lastBefore(dates, d);
    const s = i >= 0 ? signsAt(N, vix, i) : null;
    const out = s ? { level: levelOf('intraday', s.flags), asOf: N[i].date, signs: [...KINDS.intraday.stay, ...KINDS.intraday.careful].filter((k) => s.flags[k]) } : { level: null, asOf: i >= 0 ? N[i].date : null, signs: [] };
    cache.set(d, out);
    return out;
  };
  return { at, level: (d) => at(d).level, goodDay: (d) => at(d).level === 'go' };
}

// labelHistory (Up/Down labels point in time) lives in updown-outlook.mjs, so the collector can use it without an import cycle
export { labelHistory };

const bare = (s) => String(s).replace(/\.NS$/, '');
/** The stocks STRONG at the last close before session d, Yahoo form ("BHEL.NS"), sorted. */
export const strongBefore = (stock, d) => [...stock.before(d).labels].filter(([, l]) => l === 'strong').map(([s]) => `${s}.NS`).sort();
const prevTradingDay = (d) => {
  let t = Date.parse(`${d}T00:00:00Z`);
  for (let k = 0; k < 15; k++) {
    t -= 86400000;
    const x = new Date(t).toISOString().slice(0, 10);
    if (isTradingDay(x)) return x;
  }
  return null;
};
/** Good-stock gate: STRONG at the last NSE session strictly before d. */
export function stockGate(hist) {
  const before = (d) => {
    const k = lastBefore(hist.dates, d);
    return k >= 0 ? { asOf: hist.dates[k], labels: hist.byDate.get(hist.dates[k]) } : { asOf: null, labels: new Map() };
  };
  return { before, label: (sym, d) => before(d).labels.get(bare(sym)) || null, goodStock: (sym, d) => before(d).labels.get(bare(sym)) === 'strong' };
}

/** CHECK only (not a variant): the stock's own uptrend at the last NSE close before d — close > 20-day average > 50-day average. */
export function standInGate(series) {
  const idx = new Map();
  const get = (sym) => {
    if (!idx.has(sym)) {
      const rows = series.get(sym) || [];
      idx.set(sym, { dates: rows.map((r) => r.date), c: rows.map((r) => r.close) });
    }
    return idx.get(sym);
  };
  return (sym, d) => {
    const { dates, c } = get(bare(sym));
    const i = lastBefore(dates, d);
    if (i < 49) return false;
    const avg = (n) => c.slice(i - n + 1, i + 1).reduce((a, b) => a + b, 0) / n;
    return c[i] > avg(20) && avg(20) > avg(50);
  };
}

const monthsFrom = (from, to) => {
  const out = [];
  let [y, m] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
  }
  return out;
};

const gateCache = { key: null, at: 0, value: null };
/**
 * Both gates, ready for backtestStock's ctx. history: from 2009 NIFTY / 2018 NSE files (the 5-year test); otherwise the
 * last ~16 months (live and paper; same answers for recent days). Cached for 30 minutes.
 */
export async function loadGates({ loadCandles = candles, now = new Date(), history = false, series = null } = {}) {
  const today = new Date(now.getTime() + 19800_000).toISOString().slice(0, 10);
  const key = `${history}|${today}`;
  if (!series && gateCache.key === key && Date.now() - gateCache.at < 30 * 60_000) return gateCache.value;
  const p1 = Math.floor(Date.parse(history ? '2009-01-01' : `${Number(today.slice(0, 4)) - 3}${today.slice(4)}`) / 1000);
  const [n, v] = await Promise.all([loadCandles('^NSEI', { period1: p1, interval: '1d' }), loadCandles('^INDIAVIX', { period1: p1, interval: '1d' })]);
  const day = dayGate(n, v);
  let ser = series;
  if (!ser) {
    const { loadSeries } = await import('./bhav-history.mjs');
    const start = history ? '2018-06' : (() => {
      const t = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
      t.setUTCMonth(t.getUTCMonth() - 16);
      return t.toISOString().slice(0, 7);
    })();
    ser = loadSeries({ months: monthsFrom(start, today.slice(0, 7)) });
  }
  const { pointInTimeUniverse } = await import('./bhav-history.mjs');
  const fromLabels = history ? '2019-06-01' : (() => {
    const t = new Date(`${today}T00:00:00Z`);
    t.setUTCMonth(t.getUTCMonth() - 3);
    return t.toISOString().slice(0, 10);
  })();
  const stock = stockGate(labelHistory(ser, pointInTimeUniverse(ser), { from: fromLabels }));
  const value = {
    day, stock, series: history ? ser : null,
    goodDay: day.goodDay, goodStock: stock.goodStock,
    /** Every stock STRONG at the last close before session d ("SYM.NS"): the top-200 version's universe that day. */
    strong: (d) => strongBefore(stock, d),
    /** The morning check for a session: level, signs and which of `stocks` are STRONG (all from closes before it). */
    morning(date, stocks = vp.VIDEO_STOCKS) {
      const a = day.at(date);
      const b = stock.before(date);
      const labels = Object.fromEntries(stocks.map((s) => [bare(s), b.labels.get(bare(s)) || null]));
      const strongAll = [...b.labels].filter(([, l]) => l === 'strong').map(([s]) => s).sort();
      return {
        session: date, level: a.level, levelAsOf: a.asOf, signs: a.signs.map((k) => SIGNS[k]), good: a.level === 'go',
        labelsAsOf: b.asOf, labels, qualifying: stocks.filter((s) => b.labels.get(bare(s)) === 'strong').map(bare), strongCount: strongAll.length, strong: strongAll,
        // the labels should come from the session just before; an older date = NSE's file for that day is not saved yet
        prevSession: prevTradingDay(date), labelsStale: !!(b.asOf && prevTradingDay(date) && b.asOf < prevTradingDay(date)),
      };
    },
  };
  if (!series) Object.assign(gateCache, { key, at: Date.now(), value });
  return value;
}

// ------------------------------------------------------------------------------- stats ---
const inPeriod = (t, [a, b]) => t.date >= a && t.date <= b;
const fyOf = (d) => (Number(d.slice(5, 7)) >= 4 ? Number(d.slice(0, 4)) : Number(d.slice(0, 4)) - 1);
const daysBetween = (a, b) => (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000;

/** Net ₹ after 31.2% business-income tax by financial year (losses carried forward). */
export function afterTax(trades, rate = BAR.taxRate) {
  const fy = {};
  for (const t of trades) fy[fyOf(t.date)] = (fy[fyOf(t.date)] || 0) + t.net;
  let carry = 0;
  let tax = 0;
  for (const y of Object.keys(fy).sort()) {
    const net = fy[y] + carry;
    tax += net > 0 ? rate * net : 0;
    carry = net > 0 ? 0 : net;
  }
  return trades.reduce((a, t) => a + t.net, 0) - tax;
}
/** ₹1 lakh in an arbitrage fund over [from, to], after its tax. */
export const arbitrage = (from, to) => BAR.capital * ((1 + BAR.arbYield) ** (Math.max(0, daysBetween(from, to) + 1) / 365) - 1) * (1 - BAR.arbTax);

/** One block of numbers: trades, win %, average before / after charges, total, day-clustered t, without the best 10, by year. */
export function block(trades) {
  const s = vp.summarise(trades);
  const nets = trades.map((t) => t.net).sort((a, b) => b - a);
  const total = nets.reduce((a, b) => a + b, 0);
  const byYear = {};
  for (const t of trades) {
    const y = (byYear[t.date.slice(0, 4)] ||= { trades: 0, total: 0 });
    y.trades++;
    y.total += t.net;
  }
  return {
    trades: trades.length, days: s.days || 0, winRate: s.winRate ?? null, avgGross: s.avgGrossRs ?? null, avgNet: s.avgNetRs ?? null, total,
    tStat: s.tStat ?? null, noBest10: nets.slice(BAR.best).reduce((a, b) => a + b, 0), byYear,
  };
}
const key = (t) => `${t.date}|${t.symbol}|${t.side}|${t.time}`;
/** Filtered vs unfiltered on the same days: trades kept, removed (unfiltered only) and added (filtered only). */
export function versus(filtered, base) {
  const f = new Set(filtered.map(key));
  const b = new Set(base.map(key));
  const sum = (xs) => ({ trades: xs.length, total: xs.reduce((a, t) => a + t.net, 0), avg: xs.length ? xs.reduce((a, t) => a + t.net, 0) / xs.length : null });
  return { kept: sum(filtered.filter((t) => b.has(key(t)))), added: sum(filtered.filter((t) => !b.has(key(t)))), removed: sum(base.filter((t) => !f.has(key(t)))), base: sum(base) };
}
/** The pre-registered bar. */
export function judge(trades, { from, to }) {
  const per = Object.fromEntries(Object.entries(PERIODS).map(([k, p]) => [k, block(trades.filter((t) => inPeriod(t, p)))]));
  const all = block(trades);
  const taxed = afterTax(trades);
  const arb = arbitrage(from, to);
  const checks = {
    allPeriodsPositive: Object.values(per).every((x) => x.trades > 0 && x.total > 0),
    buildT2: per.build.tStat != null && per.build.tStat >= BAR.minT,
    positiveWithoutBest10: all.noBest10 > 0,
    beatsArbitrage: taxed > arb,
  };
  return { per, all, afterTax: taxed, arbitrage: arb, checks, works: Object.values(checks).every(Boolean) };
}

// ---------------------------------------------------------------------------- backtest ---
/**
 * The top-200 version on the saved 5-minute history (F7 here, "strong200" in the 5-year card and the Breakdown build — one
 * function, so all three agree): the filtered rules on every stock STRONG at the last close before each session, GO days
 * only, buys only, then the account limit (2 a day; 1 per stock is backtestStock's own rule). The daily-trend rule uses the
 * NSE daily closes the labels come from (no Yahoo request per stock). A STRONG stock with no saved 5-minute bars that day
 * takes no trade and is counted under "no intraday data" — prices are never guessed.
 * @param {{ read: Function, gates: object, symbols: string[], sessions: string[], rules?: object, series?: Map }} o
 */
export function strongUniverseTrades({ read, gates, symbols, sessions, rules = vp.PAPER_VARIANTS.strong200.rules, series = gates.series }) {
  const have = new Set(symbols);
  const goDays = sessions.filter((d) => gates.goodDay(d));
  const want = new Map(); // symbol → GO sessions it was STRONG on
  for (const d of goDays) for (const s of gates.strong(d)) (want.get(s) || want.set(s, []).get(s)).push(d);
  const trades = [];
  const cov = { goDays: goDays.length, strongStockDays: 0, withData: 0, noHistory: 0, noBars: 0, missing: {} };
  for (const [s, days] of [...want].sort(([a], [b]) => a.localeCompare(b))) {
    cov.strongStockDays += days.length;
    if (!have.has(s)) {
      cov.noHistory += days.length;
      cov.missing[bare(s)] = days.length;
      continue;
    }
    const rows = read(s).filter((r) => r.close > 0 && r.high > 0);
    const got = new Set(rows.map((r) => String(r.date).slice(0, 10)));
    const n = days.filter((d) => got.has(d)).length;
    cov.withData += n;
    cov.noBars += days.length - n;
    if (!n) continue;
    const daily = vp.dailyTrendLookup(series?.get(bare(s)) || []);
    trades.push(...vp.backtestStock(s, rows, rules, { goodDay: gates.goodDay, goodStock: gates.goodStock, daily }));
  }
  cov.stocks = want.size;
  cov.stocksWithHistory = [...want.keys()].filter((s) => have.has(s)).length;
  return { trades: vp.accountTrades(trades, rules.maxPerDay), coverage: cov };
}

/** Trades of one rule set on a stock list (account limit applied), on the saved 5-minute history. */
export function runRules(data, rules, stocks, ctx) {
  const list = data.filter((x) => stocks.includes(x.s));
  return vp.accountTrades(list.flatMap(({ s, rows, daily }) => vp.backtestStock(s, rows, rules, { ...ctx, daily })), rules.maxPerDay);
}

export async function filteredBacktest({ loadCandles = candles, read = null, gates = null, log = () => {} } = {}) {
  const rd = read || (await import('./groww-history.mjs')).readHist;
  const g = gates || (await loadGates({ loadCandles, history: true }));
  const p1 = Math.floor(Date.parse('2019-01-01') / 1000);
  const data = [];
  for (const s of SCANNER) {
    const rows = rd(s).filter((r) => r.close > 0 && r.high > 0);
    if (!rows.length) continue;
    let daily = new Map();
    try {
      daily = vp.dailyTrendLookup((await loadCandles(s, { period1: p1, interval: '1d' })).filter((r) => r.close > 0));
    } catch {
      /* no daily data: the improved rules take no trades in that stock */
    }
    data.push({ s, rows, daily });
  }
  log(`loaded ${data.length} stocks`);
  const ctx = { goodDay: g.goodDay, goodStock: g.goodStock };
  const sessions = [...new Set(data.filter((x) => vp.VIDEO_STOCKS.includes(x.s)).flatMap((x) => x.rows.map((r) => r.date.slice(0, 10))))].sort();
  const from = sessions[0];
  const to = sessions.at(-1);
  const base = Object.fromEntries(Object.entries(BASES).map(([k, b]) => [k, runRules(data, b.rules, b.stocks, ctx)]));
  const out = { at: new Date().toISOString(), from, to, sessions: sessions.length, periods: PERIODS, bar: BAR, bases: {}, variants: {}, levels: {} };
  for (const [k, b] of Object.entries(BASES)) out.bases[k] = { label: b.label, ...judge(base[k], { from, to }) };
  const tradesOf = {};
  for (const [k, v] of Object.entries(VARIANTS)) {
    let tr;
    let coverage = null;
    if (v.universe === 'strong') {
      if (!g.series) throw new Error('F7 needs the NSE daily history (loadGates history: true)');
      const { histSymbols } = await import('./groww-history.mjs');
      ({ trades: tr, coverage } = strongUniverseTrades({ read: rd, gates: g, symbols: histSymbols(), sessions: [...new Set(rd('^NSEI').map((r) => String(r.date).slice(0, 10)))].sort(), rules: v.rules })); // same sessions as intraday-5y.mjs
    } else tr = runRules(data, v.rules, v.stocks, ctx);
    tradesOf[k] = tr;
    const per = v.base ? Object.fromEntries([...Object.entries(PERIODS), ['all', ['0000', '9999']]].map(([p, r]) => [p, versus(tr.filter((t) => inPeriod(t, r)), base[v.base].filter((t) => inPeriod(t, r)))])) : null;
    out.variants[k] = { label: v.label, main: !!v.main, check: !!v.check, base: v.base, ...judge(tr, { from, to }), versus: per, ...(coverage ? { coverage } : {}) };
    log(`${k}: ${tr.length} trades`);
  }
  // F7 (the top-200 paper version): a check added after F1–F6, so it is described, not used to pick anything
  const f7 = out.variants.F7;
  if (f7) {
    const per = Object.entries(f7.per).map(([p, b]) => `${{ build: '2020–22', check: '2023–24', test: '2025 →' }[p]} ${b.total >= 0 ? '+' : '−'}₹${Math.abs(Math.round(b.total)).toLocaleString('en-IN')}`).join(', ');
    out.f7Verdict = `Check (added after F1–F6, not a new search): the same rules on every STRONG top-200 stock ${f7.works ? 'cleared' : 'did not clear'} the bar set for F3 — ${f7.all.trades} trades, ${per}; ${f7.all.noBest10 > 0 ? 'still' : 'not'} in profit without its best 10 trades. ${f7.works ? 'Even so it was not pre-registered: paper only.' : 'A wider stock list did not fix the filtered rules.'} ${f7.coverage ? `${f7.coverage.withData} of ${f7.coverage.strongStockDays} STRONG stock-days on GO days had saved 5-minute bars; the rest are stocks with no Groww 5-minute history (none of them is in today's NIFTY 200 list: they left it or were renamed), so those days are missing — survivorship that could flatter or hide results.` : ''}`;
    out.f7Trades = tradesOf.F7.map((t) => ({ date: t.date, time: t.time, symbol: t.symbol, side: t.side, entry: t.entry, stop: t.stop, target: t.target, exit: t.exit, qty: t.qty, reason: t.reason, gross: t.gross, charges: t.charges, net: t.net }));
  }
  // check only: the main version with the 20/50-day uptrend in place of STRONG
  if (g.series) {
    const up = standInGate(g.series);
    const tr = runRules(data, VARIANTS.F3.rules, VARIANTS.F3.stocks, { goodDay: g.goodDay, goodStock: up });
    out.standIn = { label: 'Check only: GO day + own 20/50-day uptrend, buys only (improved, 4 stocks)', ...judge(tr, { from, to }) };
  }
  // sessions by level and what the unfiltered versions did on each
  for (const [p, r] of [...Object.entries(PERIODS), ['all', ['0000', '9999']]]) {
    const ds = sessions.filter((d) => d >= r[0] && d <= r[1]);
    const lv = (d) => g.day.level(d) || 'unknown';
    const count = {};
    for (const d of ds) count[lv(d)] = (count[lv(d)] || 0) + 1;
    const by = (trades) => Object.fromEntries(['go', 'careful', 'stay', 'unknown'].map((l) => {
      const xs = trades.filter((t) => t.date >= r[0] && t.date <= r[1] && lv(t.date) === l);
      return [l, { trades: xs.length, total: xs.reduce((a, t) => a + t.net, 0), avg: xs.length ? xs.reduce((a, t) => a + t.net, 0) / xs.length : null }];
    }));
    out.levels[p] = { sessions: count, improved: by(base.improved), video: by(base.video) };
  }
  out.mainTrades = tradesOf.F3.map((t) => ({ date: t.date, time: t.time, symbol: t.symbol, side: t.side, entry: t.entry, stop: t.stop, target: t.target, exit: t.exit, qty: t.qty, reason: t.reason, gross: t.gross, charges: t.charges, net: t.net }));
  const m = out.variants.F3;
  out.verdict = m.works
    ? 'The main filtered version passed every pre-registered check. Still paper only — keep tracking it before any real money.'
    : `The filtered version does not work: it fails ${Object.entries(m.checks).filter(([, ok]) => !ok).map(([k]) => ({ allPeriodsPositive: 'a profit in all three periods', buildT2: 't ≥ 2 in 2020–22', positiveWithoutBest10: 'a profit without its best 10 trades', beatsArbitrage: 'beating an arbitrage fund after tax' }[k])).join(', ')}.`;
  writeJsonAtomic(SAVED(), out);
  return out;
}

// ---------------------------------------------------------------------------------- CLI ---
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const rs = (v) => (v == null ? '–' : `${v < 0 ? '−' : '+'}₹${Math.abs(Math.round(v)).toLocaleString('en-IN')}`);
    if (process.argv.includes('--backtest')) {
      const r = await filteredBacktest({ log: (x) => console.error(x) });
      const line = (name, x) => console.log(`${name.padEnd(62)} ${Object.entries(x.per).map(([p, b]) => `${p} ${String(b.trades).padStart(4)} ${rs(b.total).padStart(10)} t ${b.tStat?.toFixed(2) ?? '–'}`).join(' · ')} · all ${x.all.trades} ${rs(x.all.total)} w/o best10 ${rs(x.all.noBest10)} · after tax ${rs(x.afterTax)} vs arb ${rs(x.arbitrage)} → ${x.works ? 'WORKS' : 'fails'}`);
      console.log(`${r.from} → ${r.to} · ${r.sessions} sessions`);
      for (const b of Object.values(r.bases)) line(b.label, b);
      for (const [k, v] of Object.entries(r.variants)) line(`${k} ${v.label}`, v);
      if (r.standIn) line(r.standIn.label, r.standIn);
      console.log(r.verdict);
      if (r.f7Verdict) console.log(r.f7Verdict);
      const c = r.variants.F7?.coverage;
      if (c) console.log(`F7 coverage: ${c.stocks} stocks were STRONG on a GO day (${c.stocksWithHistory} with Groww history) · ${c.strongStockDays} STRONG stock-days on ${c.goDays} GO days · with 5-minute bars ${c.withData} · no saved history ${c.noHistory} · no bars that day ${c.noBars}`);
    } else {
      const now = new Date();
      const g = await loadGates({ now });
      const today = new Date(now.getTime() + 19800_000).toISOString().slice(0, 10);
      const word = { go: 'GO', careful: 'BE CAREFUL', stay: 'STAY OUT', null: 'UNKNOWN' };
      const show = (d) => {
        const m = g.morning(d);
        console.log(`Session ${d}: Trade today? ${word[m.level]} (from the ${m.levelAsOf} close)${m.signs.length ? ` — ${m.signs.join('; ')}` : ' — no warning signs'}`);
        console.log(`  Up/Down labels at the ${m.labelsAsOf} close: ${Object.entries(m.labels).map(([s, l]) => `${s} ${(l || '–').toUpperCase()}`).join(', ')} (${m.strongCount} STRONG in the top 200)`);
        console.log(`  ${!m.good ? 'No trades today: not a good day.' : m.qualifying.length ? `Qualifying (buys only): ${m.qualifying.join(', ')}` : 'No trades today: none of the 4 stocks is STRONG.'}`);
      };
      show(isTradingDay(today) ? today : nextTradingDay(today));
      if (isTradingDay(today)) show(nextTradingDay(today));
      // the top-200 version: the latest session's STRONG list, which have 5-minute bars (Yahoo), and its trades so far
      const sig = await vp.todaySignals({ now, gates: g });
      const s2 = sig.variants?.strong200;
      const m2 = s2?.filter;
      console.log(`\nTop-200 version (${vp.PAPER_VARIANTS.strong200.label}; record from ${vp.PAPER_VARIANTS.strong200.startedAt}) · ${sig.live ? 'live' : 'last session'} ${sig.date || '–'}, candles to ${sig.lastBar || '–'}`);
      if (m2) {
        console.log(`  Trade today? ${word[m2.level]} (from the ${m2.levelAsOf} close) · STRONG in the top 200 at the ${m2.labelsAsOf} close: ${m2.strong.length}${m2.labelsStale ? ` (NSE's ${m2.prevSession} file not saved yet: latest list)` : ''}`);
        console.log(`  With 5-minute data (${m2.withData.length}): ${m2.withData.join(', ') || 'none'}`);
        console.log(`  No intraday data (${m2.noData.length}): ${m2.noData.join(', ') || 'none'}`);
      }
      if (s2?.off) console.log(`  ${s2.off}`);
      for (const t of s2?.trades || []) console.log(`  ${t.symbol.replace('.NS', '')} ${t.side} ${t.time} · qty ${t.qty} · entry ${t.entry.toFixed(2)} stop ${t.stop.toFixed(2)} target ${t.target.toFixed(2)} · ${t.open ? 'open' : t.reason} ${t.exit.toFixed(2)} · ${rs(t.net)} after charges`);
      if (s2 && !s2.trades.length && !s2.off) console.log('  No trades so far.');
      console.log('Paper only — no orders. Not advice.');
    }
  } catch (err) {
    console.error('Error:', err.message);
    process.exit(1);
  }
}
