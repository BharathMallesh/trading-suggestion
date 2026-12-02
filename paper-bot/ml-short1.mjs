#!/usr/bin/env node
// ML Short-1 — library + CLI: a walk-forward ridge model scores the ~200 stocks with 5-minute history at 09:25;
// the one with the LOWEST score is sold short at the 09:30 bar's open, stop 1.5% above entry, else bought back at the
// 15:15 bar's close. Found on 2 Dec 2026 by the "try every combination" search (session scratch ml-intraday.mjs):
// 2021 → Nov 2026 +₹1.68 lakh at ₹1 lakh a trade after charges, 5 of 6 years positive, net t ≈ 1.5 — NOT proven
// (the 1.5% stop was picked after seeing results). Forward paper record from 3 Dec 2026. Paper / research only.
//
// Model: 13 features at the decision bar (09:25 close), z-scored across stocks each day and clipped to ±4; target =
// return from the next bar's open to 15:15 close minus that day's cross-stock average; ridge (λ = 1% of rows), trained
// on all earlier days and re-fitted at the start of every month (never sees the month it trades).
//
//   node paper-bot/ml-short1.mjs --backtest   # walk-forward 2021 → latest, monthly models → data/ml-short1.json
//   node paper-bot/ml-short1.mjs --paper      # evening: forward paper record → data/ml-short1-paper.json

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { orderCharges } from './costs.mjs';
import { writeJsonAtomic } from '../util.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SAVED = () => process.env.ML_SHORT1_PATH || join(HERE, 'data', 'ml-short1.json');
const PAPER = () => process.env.ML_SHORT1_PAPER_PATH || join(HERE, 'data', 'ml-short1-paper.json');

export const RULES = {
  decisionSlot: 2, // 09:25 bar (closes 09:30)
  entrySlot: 3, // 09:30 bar open
  exitSlot: 72, // 15:15 bar close
  stopPct: 1.5,
  notional: 100000,
  slippagePct: 0.05, // each fill
  minTrainRows: 20000,
  lambdaFrac: 0.01,
  backtestFrom: '2021-01-01',
  paperFrom: '2026-12-03',
};
export const FEATURES = ['gap', 'move since open', 'move vs NIFTY', 'volume vs 10 days', 'yesterday', 'last 5 days', 'last 20 days', 'vs 20-day average', "yesterday's range", "today's range", 'place in range', 'vs VWAP', 'last 3 bars'];
const K = FEATURES.length;
const INTRA = { brokerageDeliveryPct: 0, brokerageDeliveryCap: 0, brokerageIntradayPct: 0.03, brokerageIntradayCap: 20, dpChargePerSell: 0, slippagePct: 0 };

export const istNow = (d = new Date()) => {
  const s = new Date(d.getTime() + 330 * 60000).toISOString();
  return { date: s.slice(0, 10), mins: +s.slice(11, 13) * 60 + +s.slice(14, 16) };
};
const slotOf = (d) => { const h = +d.slice(11, 13), m = +d.slice(14, 16); const s = (h * 60 + m - 555) / 5; return Number.isInteger(s) ? s : -1; };

/** bars (oldest first, "YYYY-MM-DD HH:MM" IST) → Map(date → 75 slots, null where missing). */
export function sessions(bars) {
  const by = new Map();
  for (const b of bars || []) {
    if (!(b && b.close > 0 && b.high > 0 && b.low > 0 && b.open > 0)) continue;
    const s = slotOf(String(b.date)); if (s < 0 || s > 74) continue;
    const d = String(b.date).slice(0, 10);
    if (!by.has(d)) by.set(d, new Array(75).fill(null));
    by.get(d)[s] = b;
  }
  return by;
}

/**
 * Feature rows of one stock: [{date, f[13] raw, y (% open of entry bar → exit close, long), bars}] for every day with
 * ≥ 20 earlier days. Same arithmetic as the research script.
 */
export function stockRows(by, nifty, r = RULES) {
  const D = r.decisionSlot;
  const ds = [...by.keys()].sort();
  const daily = [];
  const out = [];
  for (const d of ds) {
    const b = by.get(d);
    const present = b.filter(Boolean);
    const vol0 = b.slice(0, D + 1).reduce((a, x) => a + (x?.volume || 0), 0);
    if (b[0] && b[D] && daily.length >= 20) {
      const p = daily.at(-1), n = nifty?.get(d);
      const nr = n && n[0] && n[D] ? n[D].close / n[0].open - 1 : 0;
      const head = b.slice(0, D + 1);
      const hiD = Math.max(...head.map((x) => x?.high || 0)), loD = Math.min(...head.map((x) => x?.low || Infinity));
      const c = b[D].close, o = b[0].open;
      const s20 = daily.slice(-20).reduce((a, x) => a + x.c, 0) / 20;
      const vAvg = daily.slice(-10).reduce((a, x) => a + x.v0, 0) / 10;
      let pv = 0, vv = 0; for (const x of head) if (x) { pv += x.close * x.volume; vv += x.volume; }
      const f = [o / p.c - 1, c / o - 1, c / o - 1 - nr, Math.log((vol0 + 1) / (vAvg + 1)), p.c / daily.at(-2).c - 1, p.c / daily.at(-6).c - 1, p.c / daily.at(-20).c - 1, p.c / s20 - 1,
        (p.hi - p.lo) / p.c, (hiD - loD) / c, (c - loD) / Math.max(1e-9, hiD - loD), vv ? c / (pv / vv) - 1 : 0, b[D - 3] ? c / b[D - 3].close - 1 : 0];
      const e = b[r.entrySlot], x = b[r.exitSlot];
      const y = e && x ? (x.close / e.open - 1) * 100 : null;
      if (f.every(Number.isFinite)) out.push({ date: d, f, y: y != null && Number.isFinite(y) && Math.abs(y) < 25 ? y : null, bars: b });
    }
    if (present.length) daily.push({ c: present.at(-1).close, hi: Math.max(...present.map((x) => x.high)), lo: Math.min(...present.map((x) => x.low)), v0: vol0 });
  }
  return out;
}

/** Cross-sectional z-score (clipped ±4) of each feature on one day's rows; adds yd = y − day mean y (when y known). */
export function zscoreDay(rows) {
  const out = rows.map((r) => ({ ...r, z: new Array(K) }));
  for (let j = 0; j < K; j++) {
    const v = out.map((r) => r.f[j]);
    const m = v.reduce((a, b) => a + b, 0) / v.length;
    const sd = Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length) || 1;
    for (const r of out) r.z[j] = Math.max(-4, Math.min(4, (r.f[j] - m) / sd));
  }
  const ys = out.filter((r) => r.y != null);
  const ym = ys.length ? ys.reduce((a, r) => a + r.y, 0) / ys.length : 0;
  for (const r of out) r.yd = r.y != null ? r.y - ym : null;
  return out;
}

/** Solve (A + λI) w = b by Gauss–Jordan with partial pivoting. */
export function ridgeSolve(A, b, lam) {
  const n = b.length;
  const M = A.map((row, i) => [...row.map((x, j) => x + (i === j ? lam : 0)), b[i]]);
  for (let i = 0; i < n; i++) {
    let p = i; for (let k = i + 1; k < n; k++) if (Math.abs(M[k][i]) > Math.abs(M[p][i])) p = k;
    [M[i], M[p]] = [M[p], M[i]];
    for (let k = 0; k < n; k++) if (k !== i) { const fct = M[k][i] / M[i][i]; for (let j = i; j <= n; j++) M[k][j] -= fct * M[i][j]; }
  }
  return M.map((row, i) => row[n] / row[i]);
}
export const score = (z, w) => z.reduce((a, x, j) => a + x * w[j], 0);

/** Short trade on one session: entry at the entry bar's open, stop stopPct above, else the exit bar's close; charges at ₹notional. */
export function shortTrade(bars, r = RULES, costs = INTRA) {
  const e = bars[r.entrySlot], x = bars[r.exitSlot];
  if (!e || !x) return null;
  const entry = e.open, stop = entry * (1 + r.stopPct / 100);
  let exit = null, how = '15:15', time = '15:15';
  for (let s = r.entrySlot; s <= r.exitSlot; s++) {
    const b = bars[s]; if (!b) continue;
    if (b.high >= stop) { exit = s > r.entrySlot && b.open > stop ? b.open : stop; how = 'stop'; time = String(b.date).slice(11, 16); break; }
  }
  if (exit == null) exit = x.close;
  const qty = Math.max(1, Math.floor(r.notional / entry));
  const sellPx = entry * (1 - r.slippagePct / 100), buyPx = exit * (1 + r.slippagePct / 100);
  const charges = orderCharges({ side: 'sell', value: sellPx * qty, product: 'intraday', costs }).total + orderCharges({ side: 'buy', value: buyPx * qty, product: 'intraday', costs }).total;
  const gross = (entry - exit) * qty;
  const net = (sellPx - buyPx) * qty - charges;
  return { entry, exit, stop, qty, how, exitTime: time, gross, net, retPct: (net / (entry * qty)) * 100 };
}

/** Walk-forward over day rows: Map(date → zscored rows). Calls onDay(date, ranked, w) for days from `from` once a model exists. */
export function walkForward(byDate, { from = RULES.backtestFrom, r = RULES, onDay = () => {} } = {}) {
  const XtX = Array.from({ length: K }, () => new Array(K).fill(0)), Xty = new Array(K).fill(0);
  let w = null, curM = null, nTrain = 0;
  const models = {};
  for (const d of [...byDate.keys()].sort()) {
    const m = d.slice(0, 7);
    if (m !== curM) { if (nTrain >= r.minTrainRows) { w = ridgeSolve(XtX, Xty, nTrain * r.lambdaFrac); models[m] = { w, rows: nTrain, trainedTo: d }; } curM = m; }
    const rows = byDate.get(d);
    if (w && d >= from) onDay(d, rows.map((x) => ({ ...x, s: score(x.z, w) })).sort((a, b) => a.s - b.s), w);
    for (const x of rows) { if (x.yd == null) continue; for (let i = 0; i < K; i++) { Xty[i] += x.z[i] * x.yd; for (let j = 0; j < K; j++) XtX[i][j] += x.z[i] * x.z[j]; } nTrain++; }
  }
  const latest = nTrain >= r.minTrainRows ? ridgeSolve(XtX, Xty, nTrain * r.lambdaFrac) : null;
  return { models, latest, rows: nTrain };
}

/** Rows of all symbols grouped by date (z-scored). symbolsBars: Map(symbol → bars); niftyBars: bars of ^NSEI. */
export function buildDays(symbolsBars, niftyBars, r = RULES) {
  const nifty = sessions(niftyBars);
  const byDate = new Map();
  for (const [sym, bars] of symbolsBars) for (const x of stockRows(sessions(bars), nifty, r)) {
    if (!byDate.has(x.date)) byDate.set(x.date, []);
    byDate.get(x.date).push({ ...x, symbol: sym });
  }
  for (const [d, rows] of byDate) { if (rows.length < 20) byDate.delete(d); else byDate.set(d, zscoreDay(rows)); }
  return byDate;
}

export function tStat(xs) {
  const n = xs.length; if (n < 2) return null;
  const m = xs.reduce((a, b) => a + b, 0) / n, sd = Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (n - 1));
  return sd > 0 ? m / (sd / Math.sqrt(n)) : null;
}
export function summarize(trades) {
  const n = trades.length;
  if (!n) return { trades: 0, net: 0, winRate: null, avgNet: null, t: null, worst: null, deepestDip: 0 };
  let eq = 0, pk = 0, dip = 0;
  for (const t of trades) { eq += t.net; pk = Math.max(pk, eq); dip = Math.max(dip, pk - eq); }
  const net = trades.reduce((a, t) => a + t.net, 0);
  return { trades: n, net, winRate: trades.filter((t) => t.net > 0).length / n, avgNet: net / n, t: tStat(trades.map((t) => t.net)), worst: Math.min(...trades.map((t) => t.net)), best: Math.max(...trades.map((t) => t.net)), deepestDip: dip, stops: trades.filter((t) => t.how === 'stop').length };
}

async function loadAll() {
  const { readHist, histSymbols } = await import('./groww-history.mjs');
  const { readStore, mergeBars } = await import('./collector.mjs');
  const live = (s) => readStore(s, '5m');
  const syms = histSymbols().filter((s) => s.endsWith('.NS'));
  const m = new Map();
  for (const s of syms) m.set(s, mergeBars(readHist(s), live(s)));
  return { symbolsBars: m, niftyBars: mergeBars(readHist('^NSEI'), live('^NSEI')) };
}

export async function backtest({ data = null, r = RULES } = {}) {
  const { symbolsBars, niftyBars } = data || (await loadAll());
  const byDate = buildDays(symbolsBars, niftyBars, r);
  const trades = [];
  const wf = walkForward(byDate, { r, onDay: (d, ranked) => {
    const pick = ranked.find((x) => x.bars[r.entrySlot] && x.bars[r.exitSlot]);
    if (!pick) return;
    const t = shortTrade(pick.bars, r);
    if (t) trades.push({ date: d, symbol: pick.symbol, score: pick.s, gapPct: pick.f[0] * 100, ...t });
  } });
  const byYear = {};
  for (const t of trades) (byYear[t.date.slice(0, 4)] ||= []).push(t);
  const dates = [...byDate.keys()].sort();
  const out = {
    at: new Date().toISOString(), rules: r, features: FEATURES, from: trades[0]?.date || null, to: trades.at(-1)?.date || null, stocks: symbolsBars.size, days: dates.length,
    all: summarize(trades), byYear: Object.fromEntries(Object.entries(byYear).map(([y, ts]) => [y, summarize(ts)])),
    models: wf.models, latest: wf.latest ? { w: wf.latest, trainedTo: dates.at(-1) } : null,
    recent: trades.slice(-40).reverse(),
  };
  writeJsonAtomic(SAVED(), out);
  return out;
}

const readJ = (f) => { try { return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null; } catch { return null; } };
export const loadBacktest = () => readJ(SAVED());
export const loadPaper = () => readJ(PAPER());

/** Model for a paper day: the one fitted at the start of that month (trained only on earlier days), else the newest older one. */
export function modelFor(date, saved) {
  const ms = saved?.models || {};
  const ym = date.slice(0, 7);
  if (ms[ym]) return { w: ms[ym].w, month: ym };
  const older = Object.keys(ms).filter((m) => m < ym).sort().pop();
  if (saved?.latest && saved.latest.trainedTo < date) return { w: saved.latest.w, month: `fit to ${saved.latest.trainedTo}` };
  return older ? { w: ms[older].w, month: older } : null;
}

/**
 * Evening: replay each session since paperFrom on the merged history + live 5-minute store with the frozen monthly
 * model; closed trades are recorded once and never changed. Today counts only after 15:35 IST.
 */
export async function paperUpdate({ now = new Date(), data = null, saved = loadBacktest(), r = RULES } = {}) {
  const t = istNow(now);
  const st = loadPaper() || { startedAt: r.paperFrom, trades: [], skipped: [] };
  if (!saved) throw new Error('no model yet — run --backtest first');
  const { symbolsBars, niftyBars } = data || (await loadAll());
  const byDate = buildDays(symbolsBars, niftyBars, r);
  const have = new Set(st.trades.map((x) => x.date));
  for (const d of [...byDate.keys()].sort()) {
    if (d < st.startedAt || have.has(d)) continue;
    if (d > t.date || (d === t.date && t.mins < 15 * 60 + 35)) continue;
    const mdl = modelFor(d, saved);
    if (!mdl) continue;
    const ranked = byDate.get(d).map((x) => ({ ...x, s: score(x.z, mdl.w) })).sort((a, b) => a.s - b.s);
    const pick = ranked.find((x) => x.bars[r.entrySlot] && x.bars[r.exitSlot]);
    if (!pick) { st.skipped = [...(st.skipped || []).filter((x) => x.date !== d), { date: d, why: 'no stock had both the 09:30 and 15:15 bars' }]; continue; }
    const tr = shortTrade(pick.bars, r);
    const lv = loadLive().days[d];
    st.trades.push({ date: d, symbol: pick.symbol, model: mdl.month, livePick: lv?.symbol || null, liveMatched: lv?.symbol ? lv.symbol === pick.symbol : null, gapPct: pick.f[0] * 100, moveSinceOpenPct: pick.f[1] * 100, runnersUp: ranked.slice(1, 4).map((x) => x.symbol), ...tr });
  }
  st.trades.sort((a, b) => a.date.localeCompare(b.date));
  st.updatedAt = now.toISOString();
  writeJsonAtomic(PAPER(), st);
  return paperSummary(st);
}

export function paperSummary(st = loadPaper()) {
  if (!st) return { startedAt: RULES.paperFrom, summary: summarize([]), trades: [] };
  return { startedAt: st.startedAt, updatedAt: st.updatedAt, summary: summarize(st.trades), trades: st.trades.slice().reverse(), skipped: st.skipped || [] };
}

// ---------------------------------------------------------------- live 09:25 pick ---
const LIVE = () => process.env.ML_SHORT1_LIVE_PATH || join(HERE, 'data', 'ml-short1-live.json');
export const loadLive = () => readJ(LIVE()) || { days: {} };
export const LIVE_WINDOW = { from: 9 * 60 + 30, to: 9 * 60 + 45, minStocks: 120 }; // IST minutes; ≥ 120 stocks with the 09:25 bar

/** Yahoo intraday rows ({time:'YYYY-MM-DD HH:MM', open…}) → store bars ({date, ts, open…}). */
export const toBars = (rows) => (rows || []).filter((x) => x.open > 0 && x.close > 0).map((x) => ({ date: x.time, ts: Date.parse(`${x.time.replace(' ', 'T')}:00+05:30`) / 1000, open: x.open, high: x.high, low: x.low, close: x.close, volume: x.volume || 0 }));

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; try { out[k] = await fn(items[k]); } catch { out[k] = null; } } }));
  return out;
}

/**
 * The live 09:25 pick: today's first 5-minute bars (fetchToday(symbol) → bars of today) on top of the saved store
 * (earlier sessions), scored with the frozen model for today. Saved once per day; returns the saved day.
 * Same features and z-scoring as the backtest; the evening paper record still replays the day from the store.
 */
export async function livePick({ now = new Date(), fetchToday, history, symbols, saved = loadBacktest(), r = RULES, force = false } = {}) {
  const t = istNow(now);
  const st = loadLive();
  if (st.days[t.date] && !force) return st.days[t.date];
  if (!saved) throw new Error('no model yet — run --backtest first');
  const mdl = modelFor(t.date, saved);
  if (!mdl) throw new Error('no model for today');
  const { readStore } = await import('./collector.mjs');
  const hist = history || ((s) => readStore(s, '5m'));
  if (!symbols) symbols = (await import('./groww-history.mjs')).histSymbols().filter((s) => s.endsWith('.NS'));
  if (!fetchToday) {
    const { intraday } = await import('../market-data.mjs');
    fetchToday = async (s) => toBars((await intraday(s, { interval: '5m', date: t.date })).rows);
  }
  const before = (bars) => (bars || []).filter((b) => String(b.date).slice(0, 10) < t.date);
  const [niftyToday] = await pool(['^NSEI'], 1, fetchToday);
  const todays = await pool(symbols, 6, fetchToday);
  const nifty = sessions([...before(hist('^NSEI')), ...(niftyToday || [])]);
  const rows = [];
  symbols.forEach((s, k) => {
    const tb = (todays[k] || []).filter((b) => String(b.date).slice(0, 10) === t.date);
    if (!tb.length) return;
    const x = stockRows(sessions([...before(hist(s)), ...tb]), nifty, r).find((y) => y.date === t.date);
    if (x) rows.push({ ...x, symbol: s });
  });
  if (rows.length < LIVE_WINDOW.minStocks) return { date: t.date, pending: true, stocks: rows.length, why: `only ${rows.length} stocks had today's 09:25 bar yet` };
  const ranked = zscoreDay(rows).map((x) => ({ ...x, s: score(x.z, mdl.w) })).sort((a, b) => a.s - b.s);
  const p = ranked[0];
  const entry = p.bars[r.entrySlot]?.open ?? p.bars[r.decisionSlot].close;
  const day = {
    date: t.date, at: now.toISOString(), model: mdl.month, stocks: rows.length,
    symbol: p.symbol, entry, entryFrom: p.bars[r.entrySlot] ? '09:30 bar open' : '09:25 bar close (09:30 bar not out yet)', stop: entry * (1 + r.stopPct / 100),
    qty: Math.max(1, Math.floor(r.notional / entry)), gapPct: p.f[0] * 100, moveSinceOpenPct: p.f[1] * 100, vsNiftyPct: p.f[2] * 100,
    runnersUp: ranked.slice(1, 4).map((x) => ({ symbol: x.symbol, gapPct: x.f[0] * 100 })),
  };
  st.days[t.date] = day;
  const keep = Object.keys(st.days).sort().slice(-120);
  st.days = Object.fromEntries(keep.map((d) => [d, st.days[d]]));
  writeJsonAtomic(LIVE(), st);
  return day;
}

/** Is it time to take today's live pick (trading day, 09:30–09:45 IST, not yet taken)? */
export function liveDue(now = new Date(), isTradingDay = () => true) {
  const t = istNow(now);
  return isTradingDay(t.date) && t.mins >= LIVE_WINDOW.from && t.mins <= LIVE_WINDOW.to && !loadLive().days[t.date];
}

/** Today's live pick with the latest price and open P&L (quoteFn(symbol) → {price, dayHigh}). */
export async function liveStatus({ now = new Date(), quoteFn = null, r = RULES } = {}) {
  const t = istNow(now);
  const day = loadLive().days[t.date] || null;
  const last = Object.values(loadLive().days).filter((d) => d.date < t.date).sort((a, b) => a.date.localeCompare(b.date)).slice(-10).reverse();
  const out = { today: t.date, pick: day, recent: last, window: '09:30–09:45 IST' };
  if (!day || !quoteFn) return out;
  try {
    const q = await quoteFn(day.symbol);
    const stopped = q.dayHigh != null && q.dayHigh >= day.stop && t.mins >= LIVE_WINDOW.from; // day high may include 09:15–09:30; flagged as "maybe"
    const px = q.price;
    out.live = { price: px, at: q.marketTime, openPnl: (day.entry - px) * day.qty, movePct: (px / day.entry - 1) * 100, stopTouched: stopped ? 'day high is above the stop (may be from before 09:30 — the evening record decides)' : null, closeBy: '15:15' };
  } catch { out.live = null; }
  return out;
}

export const VERDICT ='Unproven: found by a large search on 2 Dec 2026 (backtest net t ≈ 1.5, stop chosen after seeing results). Judge on ≥ 60 live paper days (about 3 months): keep only if net > 0 after charges.';

export function view() {
  const b = loadBacktest();
  return {
    rules: [
      'Every trading day at 09:25 the model scores every stock with 5-minute history (~200 NSE stocks) on 13 signals.',
      'Short (intraday sell) the ONE stock with the lowest score at the 09:30 bar open, ₹1 lakh of shares.',
      'Stop: buy back if the price rises 1.5% above entry.',
      'Otherwise buy back at the 15:15 bar close. Never carried overnight.',
      'The model is re-fitted at the start of each month on all earlier days only (never sees the month it trades).',
      'Charges: intraday brokerage, STT, exchange, stamp, GST + 0.05% slippage on each fill.',
    ],
    features: FEATURES,
    backtest: b ? { at: b.at, from: b.from, to: b.to, stocks: b.stocks, all: b.all, byYear: b.byYear, recent: (b.recent || []).slice(0, 15), weights: b.latest?.w || null } : null,
    paper: paperSummary(),
    verdict: VERDICT,
    note: 'Paper only — no broker orders. Short selling intraday needs a margin (MIS) account; a stock that hits its upper circuit cannot be bought back that day. Not investment advice.',
  };
}

/** One line for the evening note. */
export function closeLine(st, date) {
  const x = (st?.trades || []).find((t) => t.date === date);
  if (!x) return 'ML Short-1: no trade today';
  return `ML Short-1: short ${x.symbol.replace('.NS', '')} ${x.how === 'stop' ? 'stopped' : 'closed 15:15'} ${x.net >= 0 ? '+' : '−'}₹${Math.abs(Math.round(x.net)).toLocaleString('en-IN')}`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const rs = (v) => (v == null ? '–' : `${v >= 0 ? '+' : '−'}₹${Math.abs(Math.round(v)).toLocaleString('en-IN')}`);
  const line = (k, s) => console.log(`${k.padEnd(6)} ${String(s.trades).padStart(5)} days · won ${s.winRate == null ? '–' : Math.round(s.winRate * 100)}% · ${rs(s.net).padStart(10)} · worst ${rs(s.worst)} · dip ${rs(-s.deepestDip)} · t ${s.t == null ? '–' : s.t.toFixed(2)}`);
  try {
    if (process.argv.includes('--backtest')) {
      const b = await backtest();
      console.log(`ML Short-1 walk-forward · ${b.stocks} stocks · ${b.from} → ${b.to}`);
      for (const [y, s] of Object.entries(b.byYear)) line(y, s);
      line('all', b.all);
    } else if (process.argv.includes('--paper')) {
      const p = await paperUpdate();
      const s = p.summary;
      console.log(`ML Short-1 paper since ${p.startedAt}: ${s.trades} days · ${rs(s.net)}`);
      console.log(closeLine(loadPaper(), istNow().date));
    } else if (process.argv.includes('--live')) {
      const d = await livePick({ force: process.argv.includes('--force') });
      console.log(d.pending ? `ML Short-1 live: not ready — ${d.why}` : `ML Short-1 live ${d.date}: short ${d.symbol} @ ₹${d.entry.toFixed(2)} (${d.entryFrom}), stop ₹${d.stop.toFixed(2)}, ${d.qty} shares · from ${d.stocks} stocks · next: ${d.runnersUp.map((x) => x.symbol).join(', ')}`);
    } else console.log('Usage: node paper-bot/ml-short1.mjs --backtest | --paper | --live [--force]');
  } catch (err) {
    console.error('Error:', err.message);
    process.exit(1);
  }
}
