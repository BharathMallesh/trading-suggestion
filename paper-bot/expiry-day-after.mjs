#!/usr/bin/env node
// Day after expiry (library + CLI), PAPER ONLY: a PRE-REGISTERED FORWARD TEST of the loop-24 calendar finding.
//
// The finding (loop 24, calendar research; monthly expiries rebuilt from NSE's F&O bhavcopy): on the session after the
// monthly stock / NIFTY expiry (E+1), the NSE top-200 stocks beat their all-day mean by +0.51% / +0.19% / +0.46%
// close-to-close (DEV 2008–19 / VAL 2020–22 / TEST 2023–26), and NIFTY by +0.33 / −0.23 / +0.32. It was found AFTER
// looking at many calendar cuts — it was NOT pre-registered — so it can only be tested forward, from here on.
//
// ======================================== FROZEN RULES — 30 Nov 2026, before any live result ========================
//   Expiry  each MONTHLY expiry (NSE stock options / NIFTY monthly, paper-bot/expiry.mjs; the last Tuesday of the
//           month, moved to the previous trading day on a holiday). E+1 = the next NSE trading day after E.
//           The first expiry in the test is Tue 29 Dec 2026 (E+1 = Wed 30 Dec 2026). Nothing before it counts.
//   Picks   on E, after the close: the 10 most liquid NSE stocks = the highest total traded value over the 20 sessions
//           ending on E (NSE's daily bhavcopy store, paper-bot/data/bhav-eq; ≥ 15 of the 20 sessions traded), ETFs
//           excluded (NSE's ETF list), and anything on the "Don't buy now" avoid list (paper-bot/avoid-list.mjs)
//           with a warning raised by E and still in force on E excluded.
//   Trade   buy each at the E+1 OPEN, ₹10,000 each of a ₹1,00,000 paper account, whole shares (a stock whose one share
//           costs more than ₹10,000 is skipped and its slot stays cash); sell at the E+1 CLOSE (NSE bhavcopy prices).
//   Costs   intraday (same day) from paper-bot/costs.mjs: orderCharges(product 'intraday') on each side + slippage
//           (slippedPrice) on each fill.
//   Variant "overnight" (shown apart, labelled a variant): buying at the E close and selling at the E+1 open is not
//           possible as a same-price trade, so instead: buy at the E 15:15 5-minute bar close (when the app's 5-minute
//           store has it), sell at the E+1 CLOSE, delivery costs.
//   Bench   (1) NIFTY 50 open → close on E+1 (index, no costs); (2) an equal-weight basket of 10 random stocks from the
//           100 most liquid (same filters), seeded by the E+1 date, traded exactly like the picks (same costs).
//   Score   per expiry and cumulative: net ₹ and % of the ₹1,00,000 account, hit rate vs NIFTY (net % > NIFTY's
//           open → close %), t-statistic of the per-expiry net % and of the excess over NIFTY.
//   Verdict unproven until ≥ 24 expiries (2 years). Expiries come once a month, so this takes two years.
// =====================================================================================================================
// No broker orders — the app never places one. Research only — not investment advice.
//
//   node paper-bot/expiry-day-after.mjs --paper    # evening: pick on expiry day, settle on E+1 (both from NSE files)
//   node paper-bot/expiry-day-after.mjs            # print the record

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { writeJsonAtomic } from '../util.mjs';
import { isTradingDay } from './market-calendar.mjs';
import { monthlyFor, nextSession } from './expiry.mjs';
import { orderCharges, slippedPrice, DEFAULT_COSTS } from './costs.mjs';
import { loadAvoidList, activeWarnings } from './avoid-list.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PAPER = () => process.env.EXPIRY_DAY_AFTER_PAPER_PATH || join(HERE, 'data', 'expiry-day-after-paper.json');
const BHAV_DIR = () => process.env.BHAV_EQ_DIR || join(HERE, 'data', 'bhav-eq');
const ETF_FILE = () => process.env.NSE_ETFS_PATH || join(HERE, 'data', 'nse-etfs.json');

export const FROZEN_ON = '2026-11-30';
export const RULES = {
  frozenOn: FROZEN_ON, startedAt: FROZEN_ON, firstExpiry: '2026-12-29',
  picks: 10, lookback: 20, minSessions: 15, perStock: 10000, capital: 100000,
  product: 'intraday', variantProduct: 'delivery', variantBar: '15:15', randomPool: 100, randomPicks: 10, minExpiries: 24,
};
export const VERDICT = 'Unproven until ≥ 24 expiries (2 years). Monthly expiries come once a month, so a fair answer takes about two years.';
const RULE_TEXT = [
  'Rules frozen on 30 Nov 2026, before any live result. First expiry in the test: Tue 29 Dec 2026 (trade on Wed 30 Dec).',
  'On each monthly stock / NIFTY expiry day (E), after the close: the 10 most liquid NSE stocks by traded value over the 20 sessions ending on E — ETFs and anything on the "Don\'t buy now" list excluded.',
  'On the next session (E+1): buy each at the open, ₹10,000 each on a ₹1,00,000 paper account, whole shares; sell at the close. Intraday costs + slippage (costs.mjs).',
  'Variant (shown apart): buy at the E 15:15 5-minute bar close, sell at the E+1 close, delivery costs — only stocks with that bar in the app\'s 5-minute store.',
  'Benchmarks: NIFTY 50 open → close on E+1, and 10 random stocks from the 100 most liquid (seeded by the date), traded the same way.',
];

// The loop-24 picture (out/picture.md, "Days relative to the monthly stock expiry E0"): mean excess over each split's
// all-day mean, % per day, DEV 2008–19 / VAL 2020–22 / TEST 2023–26 (* |t| ≥ 2, ** |t| ≥ 3 vs other days).
// "Stocks open → close" is what this paper trade captures; "close → close" is the headline number.
export const RESEARCH = {
  source: 'loop-24 calendar research (out/picture.md): monthly stock expiries rebuilt from NSE F&O bhavcopy; NSE top-200 stocks, equal weight',
  splits: ['DEV 2008–19', 'VAL 2020–22', 'TEST 2023–26'],
  rows: [
    { day: 'E−5', nifty: ['-0.08', '-0.00', '-0.07'], stocks: ['-0.24', '+0.10', '-0.15'], intraday: ['-0.26*', '+0.36*', '-0.15'] },
    { day: 'E−4', nifty: ['+0.16', '+0.08', '-0.14'], stocks: ['+0.07', '-0.26', '-0.25'], intraday: ['+0.08', '-0.24', '-0.03'] },
    { day: 'E−3', nifty: ['-0.06', '-0.76*', '-0.06'], stocks: ['-0.23', '-0.94*', '-0.07'], intraday: ['-0.22', '-0.63*', '-0.11'] },
    { day: 'E−2', nifty: ['-0.13', '+0.22', '-0.03'], stocks: ['-0.15', '+0.27', '-0.20'], intraday: ['-0.08', '+0.10', '-0.26'] },
    { day: 'E−1', nifty: ['-0.03', '+0.07', '-0.03'], stocks: ['-0.06', '-0.02', '+0.00'], intraday: ['-0.07', '+0.06', '-0.04'] },
    { day: 'E (expiry)', nifty: ['+0.05', '-0.02', '-0.15'], stocks: ['-0.15', '-0.12', '-0.06'], intraday: ['-0.15', '-0.03', '+0.07'] },
    { day: 'E+1', nifty: ['+0.33*', '-0.23', '+0.32*'], stocks: ['+0.51**', '+0.19', '+0.46*'], intraday: ['+0.34**', '+0.15', '+0.27'], tested: true },
    { day: 'E+2', nifty: ['+0.02', '+0.39', '+0.07'], stocks: ['+0.28', '+0.47', '+0.25'], intraday: ['+0.25*', '+0.43', '+0.14'] },
    { day: 'E+3', nifty: ['-0.06', '+0.56*', '-0.04'], stocks: ['+0.01', '+0.61**', '-0.02'], intraday: ['-0.04', '+0.31*', '-0.03'] },
    { day: 'E+4', nifty: ['+0.07', '+0.09', '+0.12'], stocks: ['+0.18', '+0.32*', '+0.20'], intraday: ['+0.19', '+0.15', '+0.34*'] },
    { day: 'E+5', nifty: ['-0.11', '+0.05', '+0.07'], stocks: ['-0.04', '+0.25', '+0.15'], intraday: ['-0.08', '+0.18', '-0.06'] },
  ],
  allDayMean: { nifty: ['+0.033', '+0.064', '+0.040'], stocks: ['+0.021', '+0.079', '+0.071'], intraday: ['-0.162', '-0.123', '-0.099'] },
  n: '144 / 36 / 46 expiries',
  caution: 'Found AFTER looking at many calendar cuts (month, weekday, holidays, turn of the month, expiry ± 5 days) — not pre-registered, so it is NOT proven. The numbers are excess over each period\'s all-day mean; the raw E+1 open → close of the average stock was only about +0.18% / +0.03% / +0.17% (excess + the negative all-day open → close mean), before costs. Only the forward record below can show whether it is real.',
};

// ------------------------------------------------------------------ small helpers ---
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const addDays = (d, n) => iso(Date.parse(`${d}T00:00:00Z`) + n * 86400000);
const todayIst = (now) => iso(now.getTime() + 19800_000);
const ymNext = (ym) => {
  const [y, m] = ym.split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
};
const ymPrev = (ym) => {
  const [y, m] = ym.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
};
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
/** One-sample t-statistic of the mean (null below 2 values or with no spread). */
export function tStat(xs) {
  const v = (xs || []).filter((x) => Number.isFinite(x));
  if (v.length < 2) return null;
  const m = mean(v);
  const sd = Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / (v.length - 1));
  return sd > 0 ? m / (sd / Math.sqrt(v.length)) : null;
}

// ------------------------------------------------------------------ the calendar ---
/** Monthly expiry for 'YYYY-MM' (NSE stock options; the same date as NIFTY monthly — the last Tuesday, shifted back on a holiday). */
export const monthlyExpiry = (ym) => monthlyFor('STOCKS', ym) || monthlyFor('NIFTY', ym);
/** The session after an expiry (E+1): the next NSE trading day. */
export const dayAfter = (expiry) => nextSession(expiry);
/** Monthly expiries in [from, to] (inclusive), oldest first. `expiryFn(ym)` → date. */
export function expiriesBetween(from, to, expiryFn = monthlyExpiry) {
  const out = [];
  for (let ym = from.slice(0, 7); ym <= to.slice(0, 7); ym = ymNext(ym)) {
    const e = expiryFn(ym);
    if (e && e >= from && e <= to) out.push(e);
  }
  return out;
}
/** The next monthly expiry on or after `date`. */
export function nextExpiry(date, expiryFn = monthlyExpiry) {
  for (let ym = date.slice(0, 7), k = 0; k < 3; ym = ymNext(ym), k++) {
    const e = expiryFn(ym);
    if (e && e >= date) return e;
  }
  return null;
}

// ------------------------------------------------------------------ data ---
/** NSE daily rows { date → Map(sym → { open, close, val }) } for the given months, from the bhavcopy store (raw prices). */
export function readBhav(months, dir = BHAV_DIR()) {
  const out = new Map();
  for (const ym of [...new Set(months)].sort()) {
    const f = join(dir, `${ym}.json.gz`);
    if (!existsSync(f)) continue;
    let m = null;
    try { m = JSON.parse(gunzipSync(readFileSync(f)).toString('utf8')); } catch { continue; }
    for (const d of Object.keys(m).sort()) {
      const day = new Map();
      for (const [sym, o, , , c, , val] of m[d]) day.set(sym, { open: o, close: c, val });
      out.set(d, day);
    }
  }
  return out;
}
/** The latest session in the bhavcopy store. */
export function bhavLastDate(dir = BHAV_DIR()) {
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir).filter((f) => /^\d{4}-\d{2}\.json\.gz$/.test(f)).sort();
  for (const f of files.reverse()) {
    const days = [...readBhav([f.slice(0, 7)], dir).keys()];
    if (days.length) return days.at(-1);
  }
  return null;
}
const etfSet = () => {
  try { return new Set(JSON.parse(readFileSync(ETF_FILE(), 'utf8')).symbols || []); } catch { return new Set(); }
};
/** Avoid-list symbols (→ reasons) known by `date`'s close and in force on `date`. */
export function avoidOn(date, st = loadAvoidList()) {
  const m = new Map();
  for (const e of activeWarnings(st, date)) if (!e.date || e.date <= date) m.set(e.symbol, [...(m.get(e.symbol) || []), e.reason]);
  return m;
}

// ------------------------------------------------------------------ the rule ---
/**
 * Liquidity ranking on expiry day E: total traded value over the `lookback` sessions ending on E (only those), stocks
 * traded on at least `minSessions` of them, ETFs and avoid-list stocks removed (listed in `excluded`).
 * `bhav`: Map(date → Map(sym → { val })). Returns { ranked: [{ symbol, value, sessions }], excluded, sessions }.
 */
export function rankLiquid(bhav, expiry, { lookback = RULES.lookback, minSessions = RULES.minSessions, avoid = new Map(), etfs = new Set() } = {}) {
  const days = [...bhav.keys()].filter((d) => d <= expiry).sort().slice(-lookback);
  if (!days.length || days.at(-1) !== expiry) return { ranked: [], excluded: [], sessions: days, missing: `no NSE file for ${expiry}` };
  const tot = new Map();
  for (const d of days) {
    for (const [sym, r] of bhav.get(d)) {
      const x = tot.get(sym) || { value: 0, sessions: 0 };
      x.value += Number(r.val) || 0;
      x.sessions += 1;
      tot.set(sym, x);
    }
  }
  const all = [...tot.entries()].filter(([, x]) => x.sessions >= minSessions).map(([symbol, x]) => ({ symbol, value: x.value, sessions: x.sessions })).sort((a, b) => b.value - a.value || (a.symbol < b.symbol ? -1 : 1));
  const excluded = [];
  const ranked = [];
  for (const x of all) {
    if (etfs.has(x.symbol)) continue; // ETFs are not stocks (not listed as exclusions — they are never candidates)
    if (avoid.has(x.symbol)) { excluded.push({ symbol: x.symbol, value: x.value, reason: `Don't buy now: ${avoid.get(x.symbol).join('; ')}` }); continue; }
    ranked.push(x);
  }
  return { ranked, excluded, sessions: days };
}
/** The 10 picks (and the excluded stocks that would otherwise have been among the top). */
export function pickTop(bhav, expiry, opts = {}) {
  const n = opts.n ?? RULES.picks;
  const r = rankLiquid(bhav, expiry, opts);
  const cut = r.ranked[n - 1]?.value ?? -Infinity;
  // excluded = avoid-list stocks liquid enough to have been picked otherwise
  return { picks: r.ranked.slice(0, n).map((x, i) => ({ ...x, rank: i + 1 })), excluded: r.excluded.filter((x) => x.value >= cut).map((x) => ({ ...x, value: Math.round(x.value) })), sessions: r.sessions, ranked: r.ranked, missing: r.missing };
}
/** Deterministic PRNG from a string seed (FNV-1a → mulberry32). */
export function seeded(seed) {
  let h = 2166136261;
  for (const ch of String(seed)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** `k` distinct items from `list`, drawn with the seeded PRNG (same seed → same basket). */
export function seededSample(list, k, seed) {
  const a = [...list];
  const rnd = seeded(seed);
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a.slice(0, k);
}

/**
 * One paper trade: whole shares for `alloc` at the entry price, slippage on both fills, `product` charges on both
 * orders. Returns null shares (skip) when one share costs more than `alloc`.
 */
export function paperTrade({ symbol, entry, exit }, { alloc = RULES.perStock, product = RULES.product, costs = DEFAULT_COSTS } = {}) {
  if (!(entry > 0) || !(exit > 0)) return { symbol, entry, exit, shares: 0, skipped: 'no price' };
  const shares = Math.floor(alloc / entry);
  if (shares < 1) return { symbol, entry, exit, shares: 0, skipped: `one share costs more than ₹${alloc.toLocaleString('en-IN')}` };
  const buyFill = slippedPrice(entry, 'buy', costs);
  const sellFill = slippedPrice(exit, 'sell', costs);
  const buyValue = buyFill * shares;
  const sellValue = sellFill * shares;
  const charges = orderCharges({ side: 'buy', value: buyValue, product, costs }).total + orderCharges({ side: 'sell', value: sellValue, product, costs }).total;
  const gross = (exit - entry) * shares;
  const net = sellValue - buyValue - charges;
  return { symbol, entry, exit, shares, buyFill, sellFill, invested: buyValue, gross, slippage: gross - (sellValue - buyValue), charges, net, retPct: (net / buyValue) * 100 };
}
/** Basket totals over the account (₹ and % of `capital`). */
export function basketTotals(trades, capital = RULES.capital) {
  const done = trades.filter((t) => t.shares > 0);
  const sum = (k) => done.reduce((a, t) => a + (t[k] || 0), 0);
  return { n: done.length, skipped: trades.length - done.length, invested: sum('invested'), gross: sum('gross'), charges: sum('charges'), slippage: sum('slippage'), net: sum('net'), netPct: (sum('net') / capital) * 100, won: done.filter((t) => t.net > 0).length };
}

/**
 * Settle one expiry on E+1: the picks at the open → close, the random basket, NIFTY, and the overnight variant.
 * `day1`: Map(sym → { open, close }) for E+1; `bar1515(sym)` → the E 15:15 bar close or null; `nifty` { open, close } | null.
 */
export function settleExpiry(rec, { day1, pool = [], nifty = null, bar1515 = () => null, r = RULES, costs = DEFAULT_COSTS }) {
  const trades = rec.picks.map((p) => {
    const px = day1.get(p.symbol);
    return px ? paperTrade({ symbol: p.symbol, entry: px.open, exit: px.close }, { alloc: r.perStock, product: r.product, costs }) : { symbol: p.symbol, shares: 0, skipped: 'no NSE price on E+1 (not traded)' };
  });
  const totals = basketTotals(trades, r.capital);
  const randSyms = seededSample(pool.filter((s) => day1.has(s)), r.randomPicks, rec.tradeDate);
  const randTrades = randSyms.map((s) => paperTrade({ symbol: s, entry: day1.get(s).open, exit: day1.get(s).close }, { alloc: r.perStock, product: r.product, costs }));
  const random = { symbols: randSyms, ...basketTotals(randTrades, r.capital), seed: rec.tradeDate, pool: pool.length };
  const ovTrades = rec.picks.map((p) => {
    const e = bar1515(p.symbol);
    const px = day1.get(p.symbol);
    return e > 0 && px ? paperTrade({ symbol: p.symbol, entry: e, exit: px.close }, { alloc: r.perStock, product: r.variantProduct, costs }) : { symbol: p.symbol, shares: 0, skipped: e > 0 ? 'no NSE price on E+1' : `no ${r.variantBar} 5-minute bar on E in the store` };
  });
  const overnight = { label: `Variant: E ${r.variantBar} bar → E+1 close (delivery costs)`, trades: ovTrades, ...basketTotals(ovTrades, r.capital) };
  const niftyPct = nifty?.open > 0 && nifty?.close > 0 ? (nifty.close / nifty.open - 1) * 100 : null;
  return {
    ...rec, status: 'done', trades, totals, random, overnight,
    nifty: nifty?.open > 0 ? { open: nifty.open, close: nifty.close, retPct: niftyPct, source: nifty.source || null } : null,
    beatNifty: niftyPct == null ? null : totals.netPct > niftyPct,
    beatRandom: totals.netPct > random.netPct,
  };
}

// ------------------------------------------------------------------ scorecard ---
/** Per expiry and cumulative: net ₹ and %, hit rate vs NIFTY, t of the net % and of the excess over NIFTY. */
export function scorecard(records, r = RULES) {
  const done = (records || []).filter((x) => x.status === 'done').sort((a, b) => (a.expiry < b.expiry ? -1 : 1));
  const rows = [];
  let cum = 0;
  for (const x of done) {
    cum += x.totals.net;
    const niftyPct = x.nifty?.retPct ?? null;
    rows.push({
      expiry: x.expiry, tradeDate: x.tradeDate, n: x.totals.n, net: x.totals.net, netPct: x.totals.netPct, charges: x.totals.charges,
      niftyPct, excessPct: niftyPct == null ? null : x.totals.netPct - niftyPct, randomPct: x.random?.netPct ?? null,
      overnightPct: x.overnight?.n ? x.overnight.netPct : null, beatNifty: x.beatNifty, cumNet: cum,
    });
  }
  const n = rows.length;
  const withNifty = rows.filter((x) => x.niftyPct != null);
  const pcts = rows.map((x) => x.netPct);
  const ex = withNifty.map((x) => x.excessPct);
  const ov = done.filter((x) => x.overnight?.n);
  return {
    rows: rows.slice().reverse(),
    n, need: r.minExpiries, left: Math.max(0, r.minExpiries - n),
    totalNet: cum, avgNetPct: n ? mean(pcts) : null, tNet: tStat(pcts),
    won: rows.filter((x) => x.net > 0).length,
    vsNifty: { n: withNifty.length, beat: withNifty.filter((x) => x.beatNifty).length, hitRate: withNifty.length ? withNifty.filter((x) => x.beatNifty).length / withNifty.length : null, avgExcessPct: withNifty.length ? mean(ex) : null, tExcess: tStat(ex) },
    random: { avgNetPct: n ? mean(done.map((x) => x.random?.netPct ?? 0)) : null, totalNet: done.reduce((a, x) => a + (x.random?.net || 0), 0), beat: done.filter((x) => x.beatRandom).length },
    overnight: { n: ov.length, totalNet: ov.reduce((a, x) => a + x.overnight.net, 0), avgNetPct: ov.length ? mean(ov.map((x) => x.overnight.netPct)) : null, tNet: tStat(ov.map((x) => x.overnight.netPct)) },
    verdict: VERDICT, proven: false,
  };
}

// ------------------------------------------------------------------ paper record ---
const readJ = (p) => {
  try { return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null; } catch { return null; }
};
export const loadExpiryDayAfter = (file = PAPER()) => readJ(file);

async function defaultNifty(date) {
  const { niftyBarsFor } = await import('./afternoon-trend.mjs');
  const { bars, source } = await niftyBarsFor(date);
  const day = bars.filter((b) => String(b.date).slice(0, 10) === date && b.close > 0).sort((a, b) => (a.date < b.date ? -1 : 1));
  const first = day.find((b) => String(b.date).slice(11, 16) === '09:15');
  return first && day.length > 10 ? { open: first.open, close: day.at(-1).close, source } : null;
}
async function defaultBar1515(date, r = RULES) {
  const { readStore } = await import('./collector.mjs');
  return (sym) => readStore(`${sym}.NS`, '5m').find((b) => b.date === `${date} ${r.variantBar}`)?.close ?? null;
}

/**
 * The evening update. For every monthly expiry from the start: on / after E's NSE file, pick the 10 stocks (once);
 * once E+1's NSE file is in, settle the trades. Expiries before the frozen start are never traded.
 * Injectable: `bhav` (Map date → Map sym → row), `lastDate`, `avoid(date)`, `etfs`, `getNifty(date)`, `getBar1515(date)`.
 */
export async function expiryDayAfterUpdate({ now = new Date(), file = PAPER(), r = RULES, bhav = null, lastDate = null, avoid = (d) => avoidOn(d), etfs = null, getNifty = defaultNifty, getBar1515 = (d) => defaultBar1515(d, r), expiryFn = monthlyExpiry, costs = DEFAULT_COSTS } = {}) {
  const today = todayIst(now);
  const st = readJ(file) || { startedAt: r.startedAt, frozenOn: r.frozenOn, openedAt: now.toISOString(), capital: r.capital, rules: r, expiries: [] };
  const last = lastDate || bhavLastDate();
  const ran = [];
  const etfList = etfs || etfSet();
  const due = last ? expiriesBetween(st.startedAt, last, expiryFn) : [];
  for (const e of due) {
    let rec = st.expiries.find((x) => x.expiry === e);
    if (rec?.status === 'done' && rec.nifty) continue;
    const e1 = dayAfter(e);
    const months = [ymPrev(ymPrev(e.slice(0, 7))), ymPrev(e.slice(0, 7)), e.slice(0, 7), e1.slice(0, 7)];
    const data = bhav || readBhav(months);
    if (!rec) {
      const p = pickTop(data, e, { n: r.picks, lookback: r.lookback, minSessions: r.minSessions, avoid: avoid(e), etfs: etfList });
      if (!p.picks.length) { ran.push({ expiry: e, status: 'waiting', reason: p.missing || 'no liquidity data' }); continue; }
      const pool = p.ranked.slice(0, r.randomPool).map((x) => x.symbol);
      rec = { expiry: e, tradeDate: e1, status: 'planned', pickedAt: now.toISOString(), sessions: [p.sessions[0], p.sessions.at(-1), p.sessions.length], picks: p.picks.map((x) => ({ symbol: x.symbol, rank: x.rank, value: Math.round(x.value), sessions: x.sessions })), excluded: p.excluded.slice(0, 10), pool };
      st.expiries.push(rec);
      ran.push({ expiry: e, status: 'picked', picks: rec.picks.map((x) => x.symbol) });
    }
    if (rec.status === 'planned' && data.has(e1)) {
      const nifty = await getNifty(e1).catch(() => null);
      const bar = await getBar1515(e).catch(() => () => null);
      const done = { ...settleExpiry(rec, { day1: data.get(e1), pool: rec.pool, nifty, bar1515: bar, r, costs }), settledAt: now.toISOString() };
      Object.assign(rec, done);
      ran.push({ expiry: e, status: 'settled', net: rec.totals.net, netPct: rec.totals.netPct, niftyPct: rec.nifty?.retPct ?? null });
    } else if (rec.status === 'done' && !rec.nifty) {
      // NIFTY's 5-minute bars were missing when it settled: fill in the benchmark only (the trades stay as recorded)
      const nifty = await getNifty(e1).catch(() => null);
      if (nifty?.open > 0 && nifty?.close > 0) {
        const retPct = (nifty.close / nifty.open - 1) * 100;
        rec.nifty = { open: nifty.open, close: nifty.close, retPct, source: nifty.source || null };
        rec.beatNifty = rec.totals.netPct > retPct;
      }
    }
  }
  st.expiries.sort((a, b) => (a.expiry < b.expiry ? -1 : 1));
  st.dataTo = last;
  st.updatedAt = now.toISOString();
  writeJsonAtomic(file, st);
  return { st, ran, next: nextExpiry(today, expiryFn), summary: scorecard(st.expiries, r) };
}

/** What the card shows. */
export function expiryDayAfterView({ now = new Date(), file = PAPER(), expiryFn = monthlyExpiry } = {}) {
  const st = loadExpiryDayAfter(file);
  const today = todayIst(now);
  let next = null;
  try {
    const e = nextExpiry(today < RULES.startedAt ? RULES.startedAt : today, expiryFn);
    next = e ? { expiry: e, tradeDate: dayAfter(e), daysAway: Math.round((Date.parse(`${e}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000) } : null;
  } catch { next = null; }
  const recs = st?.expiries || [];
  const planned = recs.filter((x) => x.status === 'planned');
  const status = planned.length ? `Picks chosen for ${planned.at(-1).tradeDate} (expiry ${planned.at(-1).expiry}): bought at that session's open, sold at its close — on paper.`
    : next ? `Waiting for the ${next.expiry} expiry: the 10 picks are chosen after that day's close, traded on ${next.tradeDate}.` : 'No expiry date found.';
  return {
    frozenOn: RULES.frozenOn, startedAt: st?.startedAt || RULES.startedAt, firstExpiry: RULES.firstExpiry, dataTo: st?.dataTo || null, updatedAt: st?.updatedAt || null,
    next, status, planned, done: recs.filter((x) => x.status === 'done').slice().reverse(),
    summary: scorecard(recs), rules: RULE_TEXT, research: RESEARCH, verdict: VERDICT,
    costNote: roundTripNote(),
    note: 'Paper only — no broker orders. Not advice.',
  };
}
/** Round-trip cost of one ₹10,000 intraday position (slippage + charges), as % — the hurdle the edge has to clear. */
export function roundTripNote(r = RULES) {
  const t = paperTrade({ symbol: 'X', entry: 100, exit: 100 }, { alloc: r.perStock, product: r.product });
  const pct = (-t.net / t.invested) * 100;
  return { pct, text: `Costs: a flat ₹10,000 intraday round trip loses about ${pct.toFixed(2)}% to slippage and charges — the research's raw E+1 open → close gain (+0.03% to +0.18% a day before costs) was smaller than that, so it may not survive costs.` };
}

// ------------------------------------------------------------------ CLI ---
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const rs = (v) => (v == null ? '–' : `${v < 0 ? '−' : '+'}₹${Math.abs(Math.round(v)).toLocaleString('en-IN')}`);
  const pc = (v) => (v == null ? '–' : `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`);
  try {
    if (process.argv.includes('--paper')) {
      const { st, ran, next, summary: s } = await expiryDayAfterUpdate();
      for (const x of ran) {
        if (x.status === 'picked') console.log(`${x.expiry}: picked ${x.picks.join(', ')}`);
        else if (x.status === 'settled') console.log(`${x.expiry}: settled — net ${rs(x.net)} (${pc(x.netPct)}) vs NIFTY ${pc(x.niftyPct)}`);
        else console.log(`${x.expiry}: ${x.status} (${x.reason})`);
      }
      const planned = st.expiries.filter((x) => x.status === 'planned');
      console.log(`Day after expiry (paper, frozen ${RULES.frozenOn}; NSE data to ${st.dataTo || '–'}): next monthly expiry ${next} → trade on ${next ? dayAfter(next) : '–'}.`);
      console.log(planned.length ? `Status: picks chosen for ${planned.at(-1).tradeDate}: ${planned.at(-1).picks.map((p) => p.symbol).join(', ')}.` : `Status: ${s.n ? `${s.n} expiries scored` : 'no trades yet'} — waiting for the ${next} expiry (picks after its close).`);
      console.log(`Scorecard: ${s.n} expiries · net ${rs(s.totalNet)} · ${s.n ? `avg ${pc(s.avgNetPct)} · beat NIFTY ${s.vsNifty.beat}/${s.vsNifty.n}` : 'nothing yet'}. ${VERDICT} Paper only — no broker orders. Not advice.`);
    } else {
      const v = expiryDayAfterView();
      console.log(JSON.stringify({ next: v.next, status: v.status, summary: { n: v.summary.n, totalNet: v.summary.totalNet }, verdict: v.verdict }, null, 2));
    }
  } catch (err) {
    console.error('Error:', err.message);
    process.exit(1);
  }
}
