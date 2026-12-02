// Local research dashboard server for the trading module. Zero dependencies —
// built on Node's http module. It serves index.html and proxies the module's
// functions so the browser never sees your API key: OPENROUTER_API_KEY is read
// from the environment here, server-side, and never sent to the page.
//
// SCOPE: this is a research/education dashboard. Its endpoints return factual
// answers, read-only market data, and deterministic option maths. There is no
// endpoint that recommends a trade or connects to a broker — by design.
//
//   export OPENROUTER_API_KEY="sk-or-..."   # only needed for the Ask panel
//   node trading/server.mjs                  # then open http://localhost:3000
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { research, summarize, explain } from './research.mjs';
import { quote, candles, intraday } from './market-data.mjs';
import { greeks, payoff } from './blackscholes.mjs';
import { describeCandles } from './describe-candles.mjs';
import { generateSignal } from './paper-bot/signal.mjs';
import { PaperEngine } from './paper-bot/paper-engine.mjs';
import { PAPER, productFor } from './paper-bot/config.mjs';
import { runAgents } from './agents/coordinator.mjs';
import { researchAgent } from './agents/research-agent.mjs';
import { signalAgent } from './agents/signal-agent.mjs';
import { candlePredict } from './paper-bot/candle-predict.mjs';
import { growwProbability, resolveYahooSymbol } from './paper-bot/groww-predict.mjs';
import { evaluatePending, computeStats, getHistory, liveScorecard } from './paper-bot/prediction-log.mjs';
import { runBacktest } from './paper-bot/backtest.mjs';
import { evaluateModels, saveReport } from './paper-bot/evaluate.mjs';
import { loadCalibration } from './paper-bot/calibration.mjs';
import { newsBrief } from './paper-bot/news.mjs';
import { currentSettings, saveSettings, resetSettings } from './paper-bot/settings.mjs';
import * as portfolio from './paper-bot/portfolio.mjs';
import { evaluateRanking, liveRanking } from './paper-bot/ranking.mjs';
import { volCheck, evaluateVolForecasts } from './paper-bot/volatility.mjs';
import { healthChecks } from './paper-bot/health.mjs';
import { runWatchdog, loadWatchdog, watchdogFresh } from './paper-bot/watchdog.mjs';
import { scanEvents, updateEventReturns, eventStats, loadEvents } from './paper-bot/events.mjs';
import { runMonitor, latestReport, notify } from './paper-bot/monitor.mjs';
import { latestWeekly } from './paper-bot/weekly.mjs';
import { loadIndexList } from './paper-bot/ranking.mjs';
import { runStrategyTests } from './paper-bot/strategies.mjs';
import { optionOdds, evaluateOptionOdds } from './paper-bot/option-odds.mjs';
import { testFii } from './paper-bot/fii.mjs';
import { runAndSaveVolPremium, loadVolPremium } from './paper-bot/vol-premium.mjs';
import { analyzeHoldings, addLot, removeLot, setRealized, importTradebook } from './paper-bot/holdings.mjs';
import { trendHistory, saveTrendHistory, loadTrendHistory, crashBrake } from './paper-bot/trend-history.mjs';
import { expectations, goalPlan, monthlySeries } from './paper-bot/expectations.mjs';
import { ask as askApp } from './paper-bot/assistant.mjs';
import { indexFunds } from './paper-bot/index-funds.mjs';
import { loadDirectionLong } from './paper-bot/direction-long.mjs';
import { loadIntradayTest } from './paper-bot/intraday-test.mjs';
import { loadOdds, oddsFor } from './paper-bot/vwap-odds.mjs';
import { tradesVsIndex } from './paper-bot/vs-index.mjs';
import { loadFactorLab } from './paper-bot/factor-lab.mjs';
import { todayScan } from './paper-bot/today-scan.mjs';
import { loadJournal, saveSettings as saveJournalSettings, planTrade, addTrade, closeTrade, deleteTrade, journalStats, todayStatus, addAlert, deleteAlert, checkAlerts, SETUPS } from './paper-bot/journal.mjs';
import { loadAthSwing, athSwingScan, loadAthPaper, loadSurvivorship, summarise as athSummarise, activeRules, RULES as ATH_RULES } from './paper-bot/ath-swing.mjs';
import { dayResults } from './paper-bot/day-results.mjs';
import { loadFnoSpreads, fnoSpreadsTest, saveFnoSpreads } from './paper-bot/fno-spreads.mjs';
import { loadDayPatterns } from './paper-bot/day-patterns.mjs';
import { breakdownQuery } from './paper-bot/breakdown.mjs';
import { myPlan } from './paper-bot/my-plan.mjs';
import { loadRsiSwing, loadRsiSwingPaper, summarise as rsiSummarise } from './paper-bot/rsi-swing.mjs';
import { loadMomentum, loadMomentumPaper } from './paper-bot/momentum.mjs';
import { loadNewIdeas } from './paper-bot/new-ideas.mjs';
import { loadMomentum10, loadMomentum10Paper } from './paper-bot/momentum10.mjs';
import { loadSteadyMix, loadSteadyMixPaper } from './paper-bot/steady-mix.mjs';
import { thisMonth } from './paper-bot/this-month.mjs';
import { loadIndiaMix, loadIndiaMixPaper } from './paper-bot/india-mix.mjs';
import { loadOptionStrikes } from './paper-bot/option-strikes.mjs';
import { loadImbalanceSwing, loadImbalancePaper } from './paper-bot/imbalance-swing.mjs';
import { loadOneFifteen, paperSummary as oneFifteenPaper } from './paper-bot/one-fifteen.mjs';
import { loadMatrixCalendar } from './paper-bot/matrix-calendar.mjs';
import { tradePlan } from './paper-bot/trade-plan.mjs';
import { loadSwingOrb } from './paper-bot/swing-orb.mjs';
import { riskCheckLive, stockSymbols, stockLots, affordable } from './paper-bot/fo-riskcheck.mjs';
import { loadSpreadPaper, RULES as SPREAD_RULES } from './paper-bot/spread-paper.mjs';
import { tradeToday } from './paper-bot/trade-today.mjs';
import { loadE2Paper } from './paper-bot/e2-swing.mjs';
import { loadLbbPaper } from './paper-bot/lbb-swing.mjs';
import { loadBonusRunupPaper } from './paper-bot/bonus-runup.mjs';
import { loadIpoApplyPaper } from './paper-bot/ipo-apply.mjs';
import { avoidListView } from './paper-bot/avoid-list.mjs';
import { newsWatchView, addWatchSymbol, removeWatchSymbol, runNewsWatch } from './paper-bot/news-watch.mjs';
import { newsPickView } from './paper-bot/news-pick.mjs';
import { loadMlPaper } from './paper-bot/ml-picks.mjs';
import { loadGlobalMixPaper, RESEARCH as GLOBAL_RESEARCH } from './paper-bot/global-mix.mjs';
import { finalist2View } from './paper-bot/finalist2.mjs';
import { afternoonView } from './paper-bot/afternoon-trend.mjs';
import { expiryDayAfterView } from './paper-bot/expiry-day-after.mjs';
import { view as mlShort1View, livePick as mlShort1LivePick, liveDue as mlShort1LiveDue, liveStatus as mlShort1LiveStatus } from './paper-bot/ml-short1.mjs';
import { tournamentView } from './paper-bot/cp-tournament.mjs';
import { stocksView as cpStocksView } from './paper-bot/cp-stocks.mjs';
import { loadIntraday5y } from './paper-bot/intraday-5y.mjs';
import { foPlan } from './paper-bot/fo-plan.mjs';
import { expiryStatus } from './paper-bot/expiry.mjs';
import { algoPlan, trackRecord, setTick, saveSettings as saveAlgoSettings, savedCapital, foSizes, ALGO } from './paper-bot/algo-plan.mjs';
/**
 * A typed ticker for the single-stock tools: NIFTY → ^NSEI; a bare ticker is the NSE listing when Yahoo has one
 * (INFY → INFY.NS, not the US ADR at ₹12); anything with a suffix / ^ stays as typed (round 79, O-B6).
 */
/** A ₹ query value: blank → the default; otherwise a number within [lo, hi], else a 400 that names the range (round 79, L4). */
function rangedParam(raw, dflt, lo, hi, name) {
  if (raw == null || String(raw).trim() === '') return dflt;
  const v = Number(raw);
  if (!(Number.isFinite(v) && v >= lo && v <= hi)) throw badRequest(`${name} must be between ₹${lo.toLocaleString('en-IN')} and ₹${hi.toLocaleString('en-IN')}.`);
  return v;
}
async function nseFirst(raw) {
  const x = String(raw || '').trim();
  if (/^(NIFTY|NIFTY50|NIFTY 50)$/i.test(x)) return '^NSEI';
  if (!/^[A-Za-z0-9&]{1,20}$/.test(x)) return x; // suffixed / index / invalid: the tool validates it as before
  try {
    return await resolveYahooSymbol(x);
  } catch {
    return `${x.toUpperCase()}.NS`; // Yahoo unreachable: NSE is still the right guess (the tool reports the fetch error)
  }
}

const affordableCache = new Map();
import { outlookFor, loadUpdownLive, loadUpdownTable, features as udFeatures } from './paper-bot/updown-outlook.mjs';
import { whatWorksToday } from './paper-bot/day-today.mjs';
import { loadCoreSatellite, coreSatellite, saveCoreSatellite } from './paper-bot/core-satellite.mjs';
import { loadFoStrangle, loadFoStranglePaper, loadFoCondorPaper, foStrangleTest, saveFoStrangle, summarise as foSummarise } from './paper-bot/fo-strangle.mjs';
import { loadNiftyDip, niftyDipTest, saveNiftyDip, loadNiftyDipPaper, niftyDipToday, paperView as dipPaperView } from './paper-bot/nifty-dip.mjs';
import { loadBreakfast, breakfastTest, saveBreakfast, breakfastToday, loadBreakfastPaper, summarise as bfSummarise, isFlatOpen } from './paper-bot/breakfast.mjs';
import { compareStrategies } from './paper-bot/compare.mjs';
import { lanConfig, saveLan, isLoopback, isPrivate, localUrls, loginAttempt, validSession, logout, loginPage } from './paper-bot/lan.mjs';
import { loadVwapFiltered } from './paper-bot/vwap-filtered.mjs';
import { vwapPullbackTest, saveVwapPullback, loadVwapPullback, paperSummary, paperUpdate, loadImprove, todaySignals, parseSizing, sizeTrade, noteLiveSeen } from './paper-bot/vwap-pullback.mjs';
import { nseOpenNow, isTradingDay } from './paper-bot/market-calendar.mjs';
import { bigMove, evaluateBigMove, saveBigMoveEval, loadBigMoveEval } from './paper-bot/big-move.mjs';
import { testPositioning, saveResult as savePositioning, loadResult as loadPositioning } from './paper-bot/options-positioning.mjs';
import { llmLastModel } from './ling-client.mjs';
import { foundationForecast, foundationReplay, saveReplay, loadReplay, stopWorker, MODELS as FOUNDATION_MODELS } from './paper-bot/foundation.mjs';
import { rebalanceAccounts, resetAccounts, loadAccounts, summarize as summarizeAccounts } from './paper-bot/strategy-accounts.mjs';
import { HttpError, badRequest, parseSymbols, parseBool, mapLimit } from './util.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
let expectCache = null; // /api/expectations (daily)
let fundsCache = null; // /api/index-funds (daily)
let mlsQuoteCache = null; // /api/ml-short1 live price (1 minute)
let vwapTodayCache = null; // /api/vwap-today (1 minute)
let todayScanCache = null; // /api/today-scan (2 minutes)
let athScanCache = null; // /api/ath-swing/scan (10 minutes)
let myPlanCache = null; // /api/my-plan (10 minutes)
let dipTodayCache = null; // /api/nifty-dip status (10 minutes)
let bfTodayCache = null; // /api/breakfast/today (1 minute)
const monthlyCache = {}; // goal planner: index → { at, data }
// Bind to loopback only — this is a local tool holding a server-side API key,
// not something to expose on the network — unless "Phone access" was switched
// on (Research lab → Phone access): then the home network too, PIN-protected
// (see paper-bot/lan.mjs). Read once at start; changing it restarts the server.
const LAN = lanConfig();
const HOST = LAN.enabled ? '0.0.0.0' : '127.0.0.1';

// JSON can't represent Infinity (it becomes null); send it as the string
// "Infinity" so e.g. a profit factor with no losing trades survives the trip.
const json = (res, code, obj) => {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj, (_k, v) => (v === Infinity ? 'Infinity' : v === -Infinity ? '-Infinity' : v)));
};

const readBody = (req) =>
  new Promise((resolve, reject) => {
    let data = '';
    let tooBig = false;
    req.on('data', (c) => {
      if (tooBig) return; // keep draining (discarding) so the 413 response can actually be delivered
      data += c;
      if (data.length > 1e6) {
        tooBig = true;
        data = '';
        reject(new HttpError(413, 'Request body too large')); // ~1MB cap
      }
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });

/** Read a JSON object body. Empty → {}. Bad JSON / non-object → 400. */
async function readJson(req) {
  const raw = await readBody(req);
  if (!raw.trim()) return {};
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    throw badRequest('Request body must be valid JSON.');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw badRequest('Request body must be a JSON object.');
  return body;
}

// --- Local-only request guard ---------------------------------------------
// The server holds a paid API key, so only this dashboard may call it:
// - Host must be localhost / 127.0.0.1 / [::1] on our port (blocks DNS rebinding).
// - Browsers label cross-site requests with Sec-Fetch-Site / Origin; reject
//   any that don't come from this page (blocks CSRF from other tabs).
// - POSTs must be application/json, which a foreign page can't send without
//   a CORS preflight that this server never approves.
const ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`, `[::1]:${PORT}`, ...(LAN.enabled ? localUrls(PORT).map((u) => u.replace('http://', '')) : [])]);
function guard(req, url) {
  const host = String(req.headers.host || '').toLowerCase();
  if (!ALLOWED_HOSTS.has(host)) throw new HttpError(421, 'Unknown Host header — open the dashboard via http://localhost:' + PORT);
  if (!url.pathname.startsWith('/api/')) return;
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') throw new HttpError(403, 'Cross-site requests are not allowed.');
  const origin = req.headers.origin;
  if (origin && !ALLOWED_HOSTS.has(origin.replace(/^https?:\/\//, '').toLowerCase())) {
    throw new HttpError(403, 'Cross-origin requests are not allowed.');
  }
  if (req.method === 'POST' && !/^application\/json\b/i.test(req.headers['content-type'] || '')) {
    throw new HttpError(415, 'POST requests must use Content-Type: application/json.');
  }
}

let newsWatchBusy = false; // one News watch check at a time (it calls NSE, the news feeds and the AI)
const PAPER_INTERVALS = new Set(['1d', '15m', '5m', '1h']);

/**
 * News sentiment + event flags for NSE/BSE symbols (4 at a time, cached 10 min
 * in news.mjs). Shown next to signals; never changes them. Failures → null.
 */
async function sentimentFor(symbols) {
  const indian = [...new Set(symbols)].filter((s) => /\.(NS|BO)$/i.test(s));
  const res = await mapLimit(indian, 4, async (sym) => {
    try {
      const n = await newsBrief(sym);
      return [sym, { sentiment: n.sentiment, events: n.events || [], facts: n.facts || {}, headline: n.headlines?.[0]?.title || null, note: n.note || null }];
    } catch {
      return [sym, null];
    }
  });
  return Object.fromEntries(res);
}

/** Validate the paper-bot interval and resolve its data settings. */
function paperData(interval = '1d') {
  if (!PAPER_INTERVALS.has(interval)) throw badRequest(`Unsupported interval "${interval}". Use 1d, 15m, 5m, or 1h.`);
  if (interval === '1d') return { range: PAPER.candleRange, candleInterval: '1d', lookbackBars: PAPER.lookbackBars };
  const p = PAPER.intraday[interval];
  return { range: p.range, candleInterval: p.interval, lookbackBars: p.lookbackBars };
}

/** Required finite number from a query string. */
function num(params, key, label) {
  const raw = params.get(key);
  const n = Number(raw);
  if (raw === null || raw.trim() === '' || !Number.isFinite(n)) throw badRequest(`${label} is required and must be a number.`);
  return n;
}

const server = http.createServer(async (req, res) => {
  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch {
    return json(res, 400, { error: 'Bad URL' });
  }
  try {
    // phone access: devices other than this Mac need the PIN (and must be on the home network)
    const remote = req.socket.remoteAddress;
    if (!isLoopback(remote)) {
      if (!LAN.enabled || !isPrivate(remote)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Phone access is off. Switch it on from the Mac: Research lab → Phone access.');
      }
      guard(req, url);
      if (url.pathname === '/login') {
        if (req.method === 'POST') {
          const pin = new URLSearchParams(await readBody(req)).get('pin');
          const r = loginAttempt(remote, pin);
          if (r.ok) {
            res.writeHead(303, { Location: '/', 'Set-Cookie': r.cookie });
            return res.end();
          }
          res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8' });
          return res.end(loginPage(r.locked ? `Too many wrong tries. Try again in ${r.retryInMin ?? 15} minutes.` : `Wrong PIN. ${r.left} tries left.`));
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(loginPage());
      }
      if (!validSession(req.headers.cookie)) {
        if (url.pathname.startsWith('/api/')) return json(res, 401, { error: 'Log in first (open the page again).' });
        res.writeHead(303, { Location: '/login' });
        return res.end();
      }
      if (url.pathname === '/logout') {
        logout(req.headers.cookie);
        res.writeHead(303, { Location: '/login', 'Set-Cookie': 'tr_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
        return res.end();
      }
      if (url.pathname.startsWith('/api/lan')) return json(res, 403, { error: 'Phone access settings can be changed only on the Mac.' });
    }
    guard(req, url);

    // --- phone access settings (this Mac only) ---
    if (url.pathname === '/api/lan' && req.method === 'GET') {
      const c = lanConfig();
      return json(res, 200, { enabled: c.enabled, hasPin: c.hasPin, running: LAN.enabled, urls: localUrls(PORT) });
    }
    if (url.pathname === '/api/lan' && req.method === 'POST') {
      const body = await readJson(req);
      const c = saveLan({ enabled: !!body.enabled, pin: body.pin });
      const restart = c.enabled !== LAN.enabled || (body.pin && c.enabled);
      json(res, 200, { enabled: c.enabled, hasPin: c.hasPin, restarting: restart, urls: localUrls(PORT) });
      // the listening address is chosen at start: restart (launchd starts the server again)
      if (restart) setTimeout(() => process.exit(0), 500);
      return;
    }

    // --- static page ---
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      const html = await readFile(join(HERE, 'index.html'), 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(html);
    }
    // home-screen app: manifest + icons (fixed names only)
    if (req.method === 'GET' && (url.pathname === '/manifest.webmanifest' || /^\/static\/icon-(180|192|512)\.png$/.test(url.pathname))) {
      const file = url.pathname === '/manifest.webmanifest' ? 'static/manifest.webmanifest' : url.pathname.slice(1);
      const body = await readFile(join(HERE, file)).catch(() => null);
      if (body == null) return json(res, 404, { error: 'Not found' });
      res.writeHead(200, { 'Content-Type': file.endsWith('.png') ? 'image/png' : 'application/manifest+json', 'Cache-Control': 'max-age=86400' });
      return res.end(body);
    }
    // page assets: static/app.css and static/js/NN-name.js only (fixed patterns, no other paths)
    if (req.method === 'GET' && /^\/static\/(app\.css|js\/\d\d-[a-z-]+\.js)$/.test(url.pathname)) {
      const body = await readFile(join(HERE, url.pathname.slice(1)), 'utf8').catch(() => null);
      if (body == null) return json(res, 404, { error: 'Not found' });
      res.writeHead(200, { 'Content-Type': url.pathname.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' });
      return res.end(body);
    }
    // plain-language user guide (docs/user-guide.html)
    if (req.method === 'GET' && (url.pathname === '/guide' || url.pathname === '/guide/')) {
      const html = await readFile(join(HERE, 'docs', 'user-guide.html'), 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(html);
    }

    // --- Ask Ling: research / explain / summarize (needs the API key) ---
    if (req.method === 'POST' && url.pathname === '/api/ask') {
      const { mode = 'research', question = '', text = '', focus = '' } = await readJson(req);
      // Long-form answers can take 15–30s; allow more than the 25s default.
      const llm = { timeoutMs: 90_000 };
      let answer;
      if (mode === 'summarize') answer = await summarize(text, { focus, ...llm });
      else if (mode === 'explain') answer = await explain(question, llm);
      else answer = await research(question, llm);
      return json(res, 200, { answer, model: llmLastModel() });
    }

    // --- read-only market data ---
    if (req.method === 'GET' && url.pathname === '/api/quote') {
      return json(res, 200, await quote(url.searchParams.get('symbol')));
    }
    if (req.method === 'GET' && url.pathname === '/api/candles') {
      const rows = await candles(url.searchParams.get('symbol'), {
        range: url.searchParams.get('range') || '1mo',
        interval: url.searchParams.get('interval') || '1d',
      });
      return json(res, 200, { rows });
    }

    // --- one day of intraday candles with timestamps ---
    if (req.method === 'GET' && url.pathname === '/api/intraday') {
      const out = await intraday(url.searchParams.get('symbol'), {
        date: url.searchParams.get('date') || undefined,
        interval: url.searchParams.get('interval') || '1m',
      });
      return json(res, 200, out);
    }

    // --- factual description of the candles (stats always; narration needs key) ---
    if (req.method === 'GET' && url.pathname === '/api/describe') {
      const out = await describeCandles(url.searchParams.get('symbol'), {
        range: url.searchParams.get('range') || '3mo',
        interval: url.searchParams.get('interval') || '1d',
        narrate: url.searchParams.get('narrate') === '1',
        timeoutMs: 90_000,
      });
      return json(res, 200, out);
    }

    // --- offline option maths (no data, no key) ---
    if (req.method === 'GET' && url.pathname === '/api/option') {
      const p = url.searchParams;
      const type = (p.get('type') || 'CE').toUpperCase(); // first value if repeated
      if (type !== 'CE' && type !== 'PE') throw badRequest('type must be CE or PE.');
      const strike = num(p, 'strike', 'Strike');
      const days = num(p, 'days', 'Days');
      if (days < 0 || days > 365) throw badRequest('Days must be between 0 and 365.');
      const ivPct = num(p, 'iv', 'IV %');
      if (ivPct < 0 || ivPct > 300) throw badRequest('IV % must be between 0 and 300.');
      const g = greeks({
        spot: num(p, 'spot', 'Spot'),
        strike,
        tYears: days / 365,
        iv: ivPct / 100,
        type,
      });
      const out = { greeks: g };
      const action = p.get('action');
      if (action) {
        if (action !== 'buy' && action !== 'sell') throw badRequest('Action must be buy or sell.');
        const premium = p.get('premium') ? num(p, 'premium', 'Premium') : g.price;
        const lotSize = p.get('lot') ? num(p, 'lot', 'Lot size') : 1;
        out.payoff = payoff({ action, type, strike, premium, lotSize });
        out.premiumUsed = premium;
      }
      return json(res, 200, out);
    }

    // --- Paper-bot scan (experimental signals + paper snapshot) ---
    // POST /api/paper-scan  { symbols?: string[], techOnly?: boolean, interval?: string }
    if (req.method === 'POST' && url.pathname === '/api/paper-scan') {
      const body = await readJson(req);
      const techOnly = parseBool(body.techOnly);
      const interval = body.interval || '1d';
      const { range, candleInterval, lookbackBars } = paperData(interval);
      const given = parseSymbols(body.symbols);
      const symbolList = given.length ? given : PAPER.symbols.slice(0, 6); // keep UI scans light by default

      const signals = [];
      for (const sym of symbolList) {
        try {
          const data = await candles(sym, { range, interval: candleInterval });
          const sig = await generateSignal(sym, data, { techOnly, lookbackBars });
          signals.push(sig);
        } catch (err) {
          signals.push({
            symbol: sym,
            signal: 'FLAT',
            confidence: 0,
            reasoning: err.message || 'Fetch/signal error',
            techBias: 'NEUTRAL',
            indicators: null,
            error: true,
          });
        }
      }

      // Paper snapshot
      const engine = new PaperEngine({ product: productFor(interval) });
      const opened = [];
      for (const s of signals) {
        if (s.confidence < PAPER.minConfidence || !s.indicators?.close) continue;
        const px = s.indicators.close;
        let res;
        if (s.signal === 'LONG') {
          res = engine.openLong(s.symbol, px, s.date, s.indicators.atr14);
        } else if (s.signal === 'SHORT') {
          res = engine.openShort(s.symbol, px, s.date, s.indicators.atr14);
        }
        if (res?.ok) {
          opened.push({
            symbol: s.symbol,
            side: res.side,
            qty: res.qty,
            price: px,
            stop: res.stop,
            target: res.target,
          });
        }
      }

      const summary = engine.summary();
      if (parseBool(body.includeNews)) {
        const news = await sentimentFor(signals.map((s) => s.symbol));
        for (const s of signals) s.news = news[s.symbol] ?? null;
      }
      return json(res, 200, {
        mode: techOnly ? 'tech-only' : 'hybrid',
        interval,
        signals,
        paper: {
          startingCapital: summary.startingCapital,
          equity: summary.finalEquity,
          cash: summary.cash,
          openPositions: summary.openPositions,
          opened,
        },
        disclaimer:
          'Experimental research only. Not investment advice. Signals have no proven edge.',
      });
    }

    // --- Paper-bot backtest (tech-only recommended for speed) ---
    // POST /api/paper-backtest { symbols?, techOnly?, interval? }
    if (req.method === 'POST' && url.pathname === '/api/paper-backtest') {
      const body = await readJson(req);
      const techOnly = body.techOnly === undefined ? true : parseBool(body.techOnly); // default true for UI speed
      const interval = body.interval || '1d';
      const { candleInterval, lookbackBars } = paperData(interval);
      const range = PAPER.backtestRange[interval] || paperData(interval).range;
      const given = parseSymbols(body.symbols);
      const symbolList = given.length ? given : PAPER.symbols.slice(0, 4);

      const history = {};
      const loadErrors = [];
      for (const sym of symbolList) {
        try {
          history[sym] = await candles(sym, { range, interval: candleInterval });
        } catch (err) {
          loadErrors.push(`${sym}: ${err.message}`);
        }
      }
      if (!Object.keys(history).length) {
        throw badRequest(`No market data loaded for the requested symbols. ${loadErrors.join(' ')}`.trim());
      }

      const product = productFor(interval);
      let benchmarkRows = null;
      try {
        benchmarkRows = await candles('^NSEI', { range, interval: candleInterval });
      } catch {
        /* benchmark is optional */
      }
      const result = await runBacktest(history, { techOnly, lookbackBars, product, benchmarkRows });
      const s = result.summary;
      // Downsample equity curve for UI
      const curve = s.equityCurve.filter((_, idx) => idx % 3 === 0 || idx === s.equityCurve.length - 1);

      return json(res, 200, {
        mode: techOnly ? 'tech-only' : 'hybrid',
        interval,
        symbols: result.symbols,
        skipped: loadErrors,
        period: { from: result.startDate, to: result.endDate, bars: result.bars },
        benchmark: result.benchmark,
        summary: {
          startingCapital: s.startingCapital,
          finalEquity: s.finalEquity,
          totalReturnPct: s.totalReturnPct,
          closedTrades: s.closedTrades,
          sideBreakdown: s.sideBreakdown,
          winRatePct: s.winRatePct,
          profitFactor: s.profitFactor,
          maxDrawdownPct: s.maxDrawdownPct,
          exitReasons: s.exitReasons,
          totalCharges: s.totalCharges,
          product,
        },
        trades: s.trades.slice(-40), // last 40 trades
        equityCurve: curve,
        disclaimer:
          'Experimental backtest only. Not investment advice. Results are not indicative of future performance.',
      });
    }

    // --- Multi-agent run ---
    // POST /api/agents  { symbols?, question?, techOnly?, interval? }
    if (req.method === 'POST' && url.pathname === '/api/agents') {
      const body = await readJson(req);
      const interval = body.interval || '1d';
      paperData(interval); // validate
      const out = await runAgents({
        symbols: parseSymbols(body.symbols),
        question: body.question,
        techOnly: parseBool(body.techOnly),
        interval,
      });
      return json(res, 200, out);
    }

    // Individual agents
    if (req.method === 'POST' && url.pathname === '/api/agents/research') {
      const body = await readJson(req);
      return json(res, 200, await researchAgent({ symbol: body.symbol, question: body.question, mode: body.mode }));
    }
    if (req.method === 'POST' && url.pathname === '/api/agents/signal') {
      const body = await readJson(req);
      const interval = body.interval || '1d';
      paperData(interval); // validate
      return json(res, 200, await signalAgent({ symbols: parseSymbols(body.symbols), techOnly: parseBool(body.techOnly), interval }));
    }

    // --- Candle → Ling directional read (experimental prediction-style) ---
    // POST /api/candle-predict { symbol, range?, interval? }
    if (req.method === 'POST' && url.pathname === '/api/candle-predict') {
      const body = await readJson(req);
      const symbol = String(body.symbol || '').trim();
      if (!symbol) return json(res, 400, { error: 'symbol is required, e.g. RELIANCE.NS' });
      const out = await candlePredict(symbol, {
        range: body.range || '3mo',
        interval: body.interval || '1d',
      });
      return json(res, 200, out);
    }

    // --- Groww (or Yahoo fallback) → Ling up/down probabilities ---
    // POST /api/groww-predict { symbol, intervalMinutes?, lookbackDays?, preferYahoo?, mode? }
    if (req.method === 'POST' && url.pathname === '/api/groww-predict') {
      const body = await readJson(req);
      const symbol = String(body.symbol || '').trim();
      if (!symbol) return json(res, 400, { error: 'symbol is required, e.g. HDFCBANK or RELIANCE.NS' });
      const out = await growwProbability(symbol, {
        intervalMinutes: body.intervalMinutes ? Number(body.intervalMinutes) : 15,
        lookbackDays: Number(body.lookbackDays) > 0 ? Number(body.lookbackDays) : 10,
        preferYahoo: parseBool(body.preferYahoo),
        includeNews: parseBool(body.includeNews),
        mode: body.mode === '15m' ? '15m' : 'multi',
      });
      return json(res, 200, out);
    }

    // GET /api/prediction-stats — hit-rate calibration (research)
    if (req.method === 'GET' && url.pathname === '/api/prediction-stats') {
      return json(res, 200, {
        stats: computeStats(),
        disclaimer:
          'Hit-rates are descriptive research metrics only. Past accuracy does not guarantee future results. Not investment advice.',
      });
    }

    // POST /api/prediction-evaluate — score old predictions against later prices
    if (req.method === 'POST' && url.pathname === '/api/prediction-evaluate') {
      const body = await readJson(req);
      const result = await evaluatePending({
        minAgeMinutes: body.minAgeMinutes != null ? Number(body.minAgeMinutes) : 0,
        thresholdPct: body.thresholdPct != null ? Number(body.thresholdPct) : 0.15,
        limit: body.limit != null ? Number(body.limit) : 30,
      });
      return json(res, 200, {
        ...result,
        disclaimer:
          'Evaluation compares logged bias to later Yahoo price. Research calibration only — not investment advice.',
      });
    }

    // POST /api/model-eval { interval?, symbols?, save? } — replay history and
    // score the probability model vs baselines; save=true stores the fitted
    // calibration table for live predictions.
    if (req.method === 'POST' && url.pathname === '/api/model-eval') {
      const body = await readJson(req);
      const report = await evaluateModels({ interval: body.interval || '1d', symbols: parseSymbols(body.symbols) });
      if (parseBool(body.save)) saveReport(report);
      return json(res, 200, { ...report, saved: parseBool(body.save) });
    }

    // --- Cross-sectional ranking (weeks–months) ---
    if (req.method === 'GET' && url.pathname === '/api/rankings') {
      return json(res, 200, await liveRanking({
        symbols: parseSymbols(url.searchParams.get('symbols')),
        universe: url.searchParams.get('universe') || undefined,
        sortBy: url.searchParams.get('sortBy') || undefined,
      }));
    }
    if (req.method === 'POST' && url.pathname === '/api/ranking-eval') {
      const body = await readJson(req);
      return json(res, 200, await evaluateRanking({ horizon: Number(body.horizon) || 20, symbols: parseSymbols(body.symbols), universe: body.universe || undefined }));
    }

    // --- FII positioning test ---
    if (req.method === 'POST' && url.pathname === '/api/fii-test') {
      await readJson(req);
      return json(res, 200, await testFii({}));
    }

    // --- My portfolio: tax & risk for the user's own holdings (local only) ---
    if (req.method === 'GET' && url.pathname === '/api/holdings') {
      return json(res, 200, await analyzeHoldings({}));
    }
    if (req.method === 'POST' && url.pathname === '/api/holdings/add') {
      const b = await readJson(req);
      return json(res, 200, addLot({ symbol: b.symbol, qty: b.qty, price: b.price, date: b.date }));
    }
    if (req.method === 'POST' && url.pathname === '/api/holdings/remove') {
      const b = await readJson(req);
      return json(res, 200, removeLot(b.id));
    }
    if (req.method === 'GET' && url.pathname === '/api/holdings/vs-index') {
      return json(res, 200, await tradesVsIndex({}));
    }
    if (req.method === 'GET' && url.pathname === '/api/factor-lab') {
      return json(res, 200, loadFactorLab() || { rows: [], note: 'Not run yet (node paper-bot/factor-lab.mjs; the weekly refit runs it).' });
    }
    if (req.method === 'POST' && url.pathname === '/api/holdings/import') {
      const b = await readJson(req);
      return json(res, 200, importTradebook({ csv: b.csv, mode: b.mode === 'merge' ? 'merge' : 'replace' }));
    }
    if (req.method === 'GET' && url.pathname === '/api/expectations') {
      // history changes slowly: cache for a day
      if (!expectCache || Date.now() - expectCache.at > 86400000) expectCache = { at: Date.now(), data: await expectations({}) };
      return json(res, 200, expectCache.data);
    }
    if (req.method === 'GET' && url.pathname === '/api/callput-scorecard') {
      const mode = ['15m', 'multi'].includes(url.searchParams.get('mode')) ? url.searchParams.get('mode') : 'all';
      return json(res, 200, liveScorecard(null, { mode }));
    }
    if (req.method === 'GET' && url.pathname === '/api/vwap-pullback') {
      const sizing = parseSizing(url.searchParams.get('capital') ?? undefined, url.searchParams.get('riskPct') ?? undefined);
      return json(res, 200, { backtest: loadVwapPullback(), paper: paperSummary(undefined, sizing), improve: loadImprove(), odds: loadOdds(), fiveYear: loadIntraday5y()?.vwap || null, filtered: loadVwapFiltered() });
    }
    // --- trade planner, journal, daily loss limit, price alerts ---
    if (req.method === 'GET' && url.pathname === '/api/journal') {
      const st = loadJournal();
      return json(res, 200, { settings: st.settings, setups: SETUPS, today: todayStatus(st), stats: journalStats(st), trades: st.trades.slice(-200).reverse(), alerts: st.alerts.slice(-100).reverse() });
    }
    if (req.method === 'POST' && url.pathname === '/api/journal/settings') return json(res, 200, await saveJournalSettings(await readJson(req)));
    if (req.method === 'POST' && url.pathname === '/api/journal/plan') return json(res, 200, await planTrade(await readJson(req)));
    if (req.method === 'POST' && url.pathname === '/api/journal/add') {
      const body = await readJson(req);
      return json(res, 200, await addTrade(body, { withAlerts: !!body.withAlerts }));
    }
    if (req.method === 'POST' && url.pathname === '/api/journal/close') return json(res, 200, await closeTrade(await readJson(req), { notifyFn: notify }));
    if (req.method === 'POST' && url.pathname === '/api/journal/delete') return json(res, 200, await deleteTrade((await readJson(req)).id));
    if (req.method === 'POST' && url.pathname === '/api/alerts/add') return json(res, 200, await addAlert(await readJson(req)));
    if (req.method === 'POST' && url.pathname === '/api/alerts/delete') return json(res, 200, await deleteAlert((await readJson(req)).id));
    if (req.method === 'GET' && url.pathname === '/api/strategies/compare') return json(res, 200, compareStrategies());
    if (req.method === 'GET' && url.pathname === '/api/breakfast') {
      const paper = loadBreakfastPaper();
      const fy = loadIntraday5y()?.breakfast;
      return json(res, 200, { fiveYear: fy ? { breakfast: fy, flat: { ...fy.flatOpen, label: 'Breakfast · flat opens only' } } : null, backtest: loadBreakfast(), paper: paper ? { startedAt: paper.startedAt, updatedAt: paper.updatedAt, summary: bfSummarise(paper.trades), flatSummary: bfSummarise(paper.trades.filter((t) => isFlatOpen(t))), trades: paper.trades.slice(-20).reverse() } : null });
    }
    if (req.method === 'POST' && url.pathname === '/api/breakfast') {
      await readJson(req);
      const r = await breakfastTest({});
      saveBreakfast(r);
      return json(res, 200, { backtest: r });
    }
    if (req.method === 'GET' && url.pathname === '/api/breakfast/today') {
      if (!bfTodayCache || Date.now() - bfTodayCache.at > 60_000) bfTodayCache = { at: Date.now(), data: await breakfastToday({}) };
      return json(res, 200, bfTodayCache.data);
    }
    if (req.method === 'GET' && url.pathname === '/api/ath-swing') {
      const paper = loadAthPaper();
      const byVersion = paper ? Object.fromEntries([...new Set(paper.trades.map((t) => t.version || 'original'))].map((v) => [v, athSummarise(paper.trades.filter((t) => (t.version || 'original') === v))])) : {};
      return json(res, 200, { backtest: loadAthSwing(), survivorship: loadSurvivorship(), paper: paper ? { startedAt: paper.startedAt, updatedAt: paper.updatedAt, summary: athSummarise(paper.trades), byVersion, open: paper.trades.filter((t) => t.open), recent: paper.trades.filter((t) => !t.open).slice(-15).reverse() } : null });
    }
    if (req.method === 'GET' && url.pathname === '/api/fno-spreads') {
      // F&O spreads from the specification document (Black-Scholes priced) + real-NSE-price check
      return json(res, 200, { backtest: loadFnoSpreads() });
    }
    if (req.method === 'POST' && url.pathname === '/api/fno-spreads') {
      await readJson(req);
      const r = await fnoSpreadsTest({});
      saveFnoSpreads(r);
      return json(res, 200, { backtest: r });
    }
    if (req.method === 'GET' && url.pathname === '/api/rsi-swing') {
      const p = loadRsiSwingPaper();
      return json(res, 200, { backtest: loadRsiSwing(), paper: p ? { startedAt: p.startedAt, updatedAt: p.updatedAt, version: p.version, summary: rsiSummarise(p.trades), trades: p.trades.slice(-20).reverse(), scan: p.scan } : null });
    }
    if (req.method === 'GET' && url.pathname === '/api/my-plan') {
      // Home → My plan: what the tested rules say to do now (cached 10 minutes)
      if (!myPlanCache || Date.now() - myPlanCache.at > 600_000 || url.searchParams.has('fresh')) myPlanCache = { at: Date.now(), data: await myPlan({}) };
      return json(res, 200, myPlanCache.data);
    }
    if (req.method === 'GET' && url.pathname === '/api/momentum') {
      // Momentum 20: backtest (curves trimmed to month-ends) + this month's list + paper portfolio
      const b = loadMomentum();
      return json(res, 200, { backtest: b ? { ...b, methods: Object.fromEntries(Object.entries(b.methods).map(([k, m]) => [k, { ...m, curve: undefined }])) } : null, paper: loadMomentumPaper() });
    }
    if (req.method === 'GET' && url.pathname === '/api/this-month') {
      // Home → Do this month: the monthly action list, scaled to ?amount= (₹10,000 – ₹10 crore)
      // an amount outside the range is an error with the range, not silently swapped (round 79, L4)
      const amount = rangedParam(url.searchParams.get('amount'), 100000, 10000, 1e9, 'Amount');
      return json(res, 200, thisMonth({ amount }));
    }
    if (req.method === 'GET' && url.pathname === '/api/fo-plan') return json(res, 200, await foPlan()); // Options & risk → My F&O plan
    // Expiry-day warning banners (Home on expiry day / the day before, Options & risk, My F&O plan, the F&O cards)
    if (req.method === 'GET' && url.pathname === '/api/expiry') {
      let fo = null;
      try {
        // one NIFTY / stock-option lot next to the F&O practice money (the ₹10,000 of My F&O plan / the spread
        // tracker), not the India mix amount — this line shows only on the F&O tabs (round 79, O-B7; Home unchanged)
        fo = foSizes(loadSpreadPaper()?.rules?.capital || SPREAD_RULES.capital).text;
      } catch {
        fo = null;
      }
      return json(res, 200, { ...expiryStatus(), fo });
    }
    if (req.method === 'GET' && url.pathname === '/api/algo-plan') {
      // Home → Today's algo plan: the passed rules as one action list for the next session (?capital= overrides the saved one)
      const c = Number(url.searchParams.get('capital'));
      const capital = Number.isFinite(c) && c > 0 ? Math.min(ALGO.maxCapital, Math.max(ALGO.minCapital, c)) : null;
      return json(res, 200, { ...algoPlan({ capital }), record: trackRecord() });
    }
    if (req.method === 'POST' && url.pathname === '/api/algo-plan/tick') {
      const b = await readJson(req);
      return json(res, 200, setTick(b.date, b.id, b.done !== false));
    }
    if (req.method === 'POST' && url.pathname === '/api/algo-plan/settings') {
      const b = await readJson(req); // { capital: India mix money, ipoBuffer: separate IPO cash }
      return json(res, 200, saveAlgoSettings({ capital: b.capital, ipoBuffer: b.ipoBuffer }));
    }
    if (req.method === 'GET' && url.pathname === '/api/trade-today') return json(res, 200, await tradeToday({ fresh: url.searchParams.has('fresh') })); // Home → Trade today?
    if (req.method === 'GET' && url.pathname === '/api/spread-paper') return json(res, 200, loadSpreadPaper() || {});
    if (req.method === 'GET' && url.pathname === '/api/fo-affordable') {
      // Options & risk → Fits my budget: options a small account can buy (cost per lot within ?perTrade=)
      const capital = Math.min(1e8, Math.max(1000, Number(url.searchParams.get('capital')) || 10000));
      const perTrade = Math.min(capital, Math.max(200, Number(url.searchParams.get('perTrade')) || Math.round(capital * 0.3)));
      // cached 10 minutes per budget: it checks ~35 stocks (about 15 s the first time)
      const key = `${capital}|${perTrade}`;
      const hit = affordableCache.get(key);
      if (hit && Date.now() - hit.at < 600_000 && !url.searchParams.has('fresh')) return json(res, 200, hit.data);
      const data = await affordable({ capital, perTrade });
      affordableCache.set(key, { at: Date.now(), data });
      return json(res, 200, data);
    }
    if (req.method === 'GET' && url.pathname === '/api/fo-riskcheck') {
      // Options & risk → F&O risk check: blocks trades too big / unprotected for the account
      const q = url.searchParams;
      const num = (k, d, lo, hi) => {
        const v = q.has(k) && q.get(k) !== '' ? Number(q.get(k)) : NaN;
        return Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : d)); // 0 is a real value (at the money)
      };
      try {
        if (q.has('symbols')) return json(res, 200, { symbols: ['NIFTY', ...stockSymbols()] });
        // "SBIN.NS" is accepted (the .NS is dropped); indices other than NIFTY and non-F&O stocks get a plain answer
        // before any price download (round 79, O-B11)
        const symbol = String(q.get('symbol') || 'NIFTY').toUpperCase().trim().replace(/\.NS$/, '');
        if (!/^[A-Z0-9&-]{1,20}$/.test(symbol)) return json(res, 400, { error: 'Type an NSE F&O symbol, e.g. RELIANCE.' });
        if (symbol !== 'NIFTY') {
          const fo = stockSymbols();
          if (/^(BANKNIFTY|FINNIFTY|MIDCPNIFTY|NIFTYNXT50|SENSEX|BANKEX|NIFTY50)$/.test(symbol)) return json(res, 400, { error: `Only NIFTY and NSE stock options are covered here — not ${symbol}.` });
          if (fo.length && !fo.includes(symbol)) return json(res, 400, { error: `${symbol} has no NSE stock options (not in the F&O list). Only NIFTY and NSE stock options are covered here.` });
        }
        return json(res, 200, await riskCheckLive({ symbol, strategy: q.get('strategy') || 'strangle', account: num('account', 10000, 1000, 1e9), lots: Math.round(num('lots', 1, 1, 50)), distancePct: num('distance', 2, 0, 8), wing: Math.round(num('wing', 500, 100, 2000) / 50) * 50, wingPct: num('wingPct', 4, 0.5, 20), maxLossPct: num('maxLoss', 2, 0.5, 50) }));
      } catch (e) {
        return json(res, 400, { error: e.message });
      }
    }
    if (req.method === 'GET' && url.pathname === '/api/updown') {
      // Home → Up/Down outlook: a 1–3 month lean for one stock (?symbol=), today's lists, NIFTY's trend, the scorecard
      const live = loadUpdownLive();
      const table = loadUpdownTable();
      const sym = url.searchParams.get('symbol');
      let stock = null;
      if (sym) {
        if (!/^[A-Za-z0-9&\-.]{1,20}$/.test(sym)) return json(res, 400, { error: 'Type an NSE symbol such as RELIANCE.' });
        try {
          stock = await outlookFor(sym, { live, table });
        } catch (e) {
          stock = { symbol: sym.toUpperCase(), error: e.message };
        }
      }
      let nifty = null;
      try {
        const n = (await candles('^NSEI', { range: '2y', interval: '1d' })).filter((x) => x.close > 0);
        const f = udFeatures(n.map((x) => x.close), n.length - 1);
        nifty = { close: n.at(-1).close, above200: f.above200, sma200: f.sma200, odds: table?.nifty?.[f.above200 ? 'above' : 'below'], base: table?.nifty?.all };
      } catch {
        /* NIFTY is optional */
      }
      const lots = stockLots();
      const withLot = (x) => ({ ...x, foLot: lots[x.symbol] ?? null });
      return json(res, 200, { date: live?.date, stock, strong: (live?.rows || []).filter((x) => x.label === 'strong').map(withLot), weak: (live?.rows || []).filter((x) => x.label === 'weak').map(withLot), counts: live ? { strong: live.rows.filter((x) => x.label === 'strong').length, neutral: live.rows.filter((x) => x.label === 'neutral').length, weak: live.rows.filter((x) => x.label === 'weak').length } : null, odds: table?.labels || null, baskets: table?.baskets || null, tableFrom: table?.from, tableTo: table?.to, nifty, score: live?.score, since: live?.startedAt, weeks: live?.snapshots?.length || 0 });
    }
    if (req.method === 'GET' && url.pathname === '/api/swing-orb') return json(res, 200, loadSwingOrb() || {});
    if (req.method === 'GET' && url.pathname === '/api/trade-plan') {
      // Home → Swing trade plan: tomorrow's buys / sells / stops, shares for ?capital= (₹50,000 – ₹10 crore)
      const capital = rangedParam(url.searchParams.get('capital'), 500000, 50000, 1e9, 'Capital');
      return json(res, 200, tradePlan({ capital }));
    }
    if (req.method === 'GET' && url.pathname === '/api/matrix-calendar') return json(res, 200, loadMatrixCalendar() || {});
    if (req.method === 'GET' && url.pathname === '/api/lbb-swing') return json(res, 200, loadLbbPaper() || {}); // Trading strategies → Leader box breakout (paper)
    if (req.method === 'GET' && url.pathname === '/api/bonus-runup') return json(res, 200, loadBonusRunupPaper() || {}); // Trading strategies → Bonus/split run-up (paper)
    if (req.method === 'GET' && url.pathname === '/api/ml-short1') {
      // the live 09:25 pick + its latest price (quote cached 1 minute)
      const quoteFn = async (sym) => { if (!mlsQuoteCache || mlsQuoteCache.sym !== sym || Date.now() - mlsQuoteCache.at > 60_000) mlsQuoteCache = { at: Date.now(), sym, q: await quote(sym) }; return mlsQuoteCache.q; };
      return json(res, 200, { ...mlShort1View(), live: await mlShort1LiveStatus({ quoteFn }) });
    } // Trading strategies → ML Short-1 (walk-forward model, paper only)
    if (req.method === 'GET' && url.pathname === '/api/expiry-day-after') return json(res, 200, expiryDayAfterView()); // Trading strategies → Day after expiry (pre-registered forward test, paper only)
    if (req.method === 'GET' && url.pathname === '/api/ipo-apply') return json(res, 200, loadIpoApplyPaper() || {}); // Trading strategies → IPO apply (paper)
    if (req.method === 'GET' && url.pathname === '/api/avoid-list') return json(res, 200, avoidListView()); // Investing → Don't buy now (+ badges on the stock lists)
    // Investing → News watch: per-stock news, event type, AI call + its scorecard (calls never feed any strategy)
    if (req.method === 'GET' && url.pathname === '/api/news-watch') return json(res, 200, await newsWatchView());
    // Investing → News watch → Today's news pick (08:40 job): picks + random control, scored from the open (feeds nothing)
    if (req.method === 'GET' && url.pathname === '/api/news-pick') return json(res, 200, newsPickView());
    if (req.method === 'POST' && url.pathname === '/api/news-watch/add') return json(res, 200, addWatchSymbol((await readJson(req)).symbol));
    if (req.method === 'POST' && url.pathname === '/api/news-watch/remove') return json(res, 200, removeWatchSymbol((await readJson(req)).symbol));
    if (req.method === 'POST' && url.pathname === '/api/news-watch/check') {
      // read one stock's news now (same rules as the evening job: logged only while the market is closed)
      const sym = String((await readJson(req)).symbol || '').trim().toUpperCase().replace(/\.(NS|BO)$/, '');
      if (!/^[A-Z0-9&-]{1,20}$/.test(sym)) throw badRequest('symbol is required, e.g. TCS');
      if (newsWatchBusy) throw new HttpError(409, 'A news check is already running — try again in a minute.');
      newsWatchBusy = true;
      try {
        await runNewsWatch({ symbols: [sym] });
      } finally {
        newsWatchBusy = false;
      }
      return json(res, 200, await newsWatchView());
    }
    if (req.method === 'GET' && url.pathname === '/api/e2-swing') return json(res, 200, loadE2Paper() || {}); // Trading strategies → Momentum breakout (paper)
    if (req.method === 'GET' && url.pathname === '/api/imbalance-swing') return json(res, 200, { backtest: loadImbalanceSwing(), paper: loadImbalancePaper() });
    if (req.method === 'GET' && url.pathname === '/api/one-fifteen') return json(res, 200, { backtest: loadOneFifteen(), paper: oneFifteenPaper() });
    if (req.method === 'GET' && url.pathname === '/api/option-strikes') return json(res, 200, loadOptionStrikes() || {});
    if (req.method === 'GET' && url.pathname === '/api/finalist2') return json(res, 200, finalist2View()); // Investing → Finalist 2 (paper only)
    if (req.method === 'GET' && url.pathname === '/api/afternoon-trend') return json(res, 200, afternoonView()); // Options & risk → Afternoon trend (loop-23 option-buying near-miss, paper only)
    if (req.method === 'GET' && url.pathname === '/api/cp-tournament') return json(res, 200, tournamentView()); // Options & risk → Call / Put tournament (forward test, paper only)
    if (req.method === 'GET' && url.pathname === '/api/cp-stocks') return json(res, 200, cpStocksView()); // Options & risk → Call / Put tournament → Stocks toggle (forward test, paper only)
    if (req.method === 'GET' && url.pathname === '/api/global-mix') return json(res, 200, { paper: loadGlobalMixPaper(), research: GLOBAL_RESEARCH }); // Investing → Global mix (paper)
    if (req.method === 'GET' && url.pathname === '/api/ml-picks') return json(res, 200, loadMlPaper() || {}); // Investing → ML stock picks (paper)
    if (req.method === 'GET' && url.pathname === '/api/india-mix') return json(res, 200, { backtest: loadIndiaMix(), paper: loadIndiaMixPaper() });
    if (req.method === 'GET' && url.pathname === '/api/steady-mix') return json(res, 200, { backtest: loadSteadyMix(), paper: loadSteadyMixPaper() });
    if (req.method === 'GET' && url.pathname === '/api/momentum10') return json(res, 200, { backtest: loadMomentum10(), paper: loadMomentum10Paper() });
    if (req.method === 'GET' && url.pathname === '/api/new-ideas') return json(res, 200, loadNewIdeas() || {});
    if (req.method === 'GET' && url.pathname === '/api/day-patterns') return json(res, 200, loadDayPatterns() || {});
    // Breakdown: every strategy's backtest + paper results by weekday / week of month / month / quarter / FY quarter / year, validated both ways (rows cached by file mtimes)
    if (req.method === 'GET' && url.pathname === '/api/breakdown') return json(res, 200, breakdownQuery(Object.fromEntries(url.searchParams)));
    if (req.method === 'GET' && url.pathname === '/api/day-patterns/today') {
      // "What works today?": logics ranked for today's weekday / opening, with stocks and the last few days
      const logic = url.searchParams.get('logic') || null;
      return json(res, 200, await whatWorksToday({ logic: logic && /^[a-z-]{2,30}$/.test(logic) ? logic : null }));
    }
    if (req.method === 'GET' && url.pathname === '/api/core-satellite') return json(res, 200, loadCoreSatellite() || {});
    if (req.method === 'POST' && url.pathname === '/api/core-satellite') {
      await readJson(req);
      const r = await coreSatellite({});
      if (r) saveCoreSatellite(r);
      return json(res, 200, r || {});
    }
    if (req.method === 'GET' && url.pathname === '/api/fo-strangle') {
      // NIFTY weekly short strangle (F&O, paper only): backtest on real NSE option prices + paper record
      const paper = loadFoStranglePaper();
      const condor = loadFoCondorPaper();
      const view = (p) => (p ? { startedAt: p.startedAt, updatedAt: p.updatedAt, lastDataDate: p.lastDataDate, summary: foSummarise(p.trades), status: p.status, trades: p.trades.slice(-20).reverse() } : null);
      return json(res, 200, { backtest: loadFoStrangle(), paper: view(paper), condor: view(condor) });
    }
    if (req.method === 'POST' && url.pathname === '/api/fo-strangle') {
      await readJson(req);
      const r = await foStrangleTest({});
      saveFoStrangle(r);
      return json(res, 200, { backtest: r });
    }
    if (req.method === 'GET' && url.pathname === '/api/nifty-dip') {
      // NIFTY dip-buy: backtest, paper record and where NIFTY stands against the rules
      const paper = loadNiftyDipPaper();
      let today = null;
      try {
        if (!dipTodayCache || Date.now() - dipTodayCache.at > 600_000) dipTodayCache = { at: Date.now(), data: await niftyDipToday({}) };
        today = dipTodayCache.data;
      } catch {
        today = paper?.status ? { ...paper.status, versions: paper.statuses } : null;
      }
      return json(res, 200, { backtest: loadNiftyDip(), paper: dipPaperView(paper), today });
    }
    if (req.method === 'POST' && url.pathname === '/api/nifty-dip') {
      await readJson(req);
      const r = await niftyDipTest({});
      saveNiftyDip(r);
      return json(res, 200, { backtest: r });
    }
    if (req.method === 'GET' && url.pathname === '/api/day-results') {
      // Home → "Today's results": one day's paper trades across all three strategies
      let scan = null;
      try {
        if (!athScanCache || Date.now() - athScanCache.at > 600_000) athScanCache = { at: Date.now(), data: await athSwingScan({}) };
        scan = athScanCache.data;
      } catch {
        // swing signals are optional here
      }
      return json(res, 200, dayResults(url.searchParams.get('date') || null, { scan, swingVersion: activeRules() !== ATH_RULES ? 'improved' : 'original' }));
    }
    if (req.method === 'GET' && url.pathname === '/api/ath-swing/scan') {
      // strong-stock swing scan on completed daily candles (NIFTY 200)
      if (!athScanCache || Date.now() - athScanCache.at > 600_000) athScanCache = { at: Date.now(), data: await athSwingScan({}) };
      return json(res, 200, athScanCache.data);
    }
    if (req.method === 'GET' && url.pathname === '/api/today-scan') {
      // "Analyse today": NIFTY 50 trend scan; at most one fresh scan every 2 minutes
      if (!todayScanCache || Date.now() - todayScanCache.at > 120_000) todayScanCache = { at: Date.now(), data: await todayScan({}) };
      return json(res, 200, todayScanCache.data);
    }
    if (req.method === 'GET' && url.pathname === '/api/vwap-today') {
      // live view: refreshed at most once a minute (Yahoo 5-minute bars)
      const sizing = parseSizing(url.searchParams.get('capital') ?? undefined, url.searchParams.get('riskPct') ?? undefined);
      const oddsSaved = loadOdds();
      const key = sizing ? `${sizing.capital}|${sizing.riskPct}` : 'std';
      if (!vwapTodayCache || vwapTodayCache.key !== key || Date.now() - vwapTodayCache.at > 60_000) vwapTodayCache = { at: Date.now(), key, data: await todaySignals({ sizing, oddsLookup: (t) => oddsFor(t, oddsSaved) }) };
      return json(res, 200, vwapTodayCache.data);
    }
    if (req.method === 'GET' && url.pathname === '/api/position-size') {
      const q = (k) => url.searchParams.get(k) ?? undefined;
      return json(res, 200, sizeTrade({ entry: q('entry'), stop: q('stop'), capital: Number(q('capital') ?? 100000), riskPct: Number(q('riskPct') ?? 1) }));
    }
    if (req.method === 'POST' && url.pathname === '/api/vwap-pullback') {
      await readJson(req);
      const r = await vwapPullbackTest({});
      saveVwapPullback(r);
      const paper = await paperUpdate({});
      return json(res, 200, { backtest: r, paper, improve: loadImprove(), odds: loadOdds() });
    }
    if (req.method === 'GET' && url.pathname === '/api/intraday-test') {
      return json(res, 200, loadIntradayTest() || { note: 'Not run yet (node paper-bot/intraday-test.mjs).' });
    }
    if (req.method === 'GET' && url.pathname === '/api/direction-long') {
      return json(res, 200, loadDirectionLong() || { verdict: null, note: 'Not run yet (node paper-bot/direction-long.mjs).' });
    }
    if (req.method === 'POST' && url.pathname === '/api/assistant') {
      const b = await readJson(req);
      return json(res, 200, await askApp(b.question, { symbols: PAPER.symbols || [] }));
    }
    if (req.method === 'GET' && url.pathname === '/api/index-funds') {
      if (!fundsCache || Date.now() - fundsCache.at > 20 * 3600000) fundsCache = { at: Date.now(), data: await indexFunds({}) };
      return json(res, 200, fundsCache.data);
    }
    if (req.method === 'GET' && url.pathname === '/api/goal') {
      const q = url.searchParams;
      const target = Number(q.get('target'));
      const years = Number(q.get('years'));
      const lumpSum = Number(q.get('lump') || 0);
      const sip = q.get('sip') ? Number(q.get('sip')) : null;
      const index = q.get('index') === 'nifty' ? 'nifty' : 'sensex';
      if (!(target > 0 && target < 1e11)) throw badRequest('Target must be a positive amount in rupees.');
      if (!(Number.isInteger(years) && years >= 3 && years <= 25)) throw badRequest('Years must be a whole number from 3 to 25.');
      if (!(lumpSum >= 0 && lumpSum < 1e11)) throw badRequest('Lump sum must be 0 or more.');
      if (sip != null && !(sip >= 0 && sip < 1e9)) throw badRequest('Monthly SIP must be 0 or more.');
      const mc = monthlyCache[index];
      if (!mc || Date.now() - mc.at > 86400000) monthlyCache[index] = { at: Date.now(), data: await monthlySeries(index) };
      const { monthly, from, to } = monthlyCache[index].data;
      const plan = goalPlan(monthly, { target, years, lumpSum, sip });
      if (!plan) throw badRequest(`Not enough history for ${years} years on this index — try fewer years or the Sensex.`);
      return json(res, 200, { index, from, to, ...plan, note: 'Every past start month in the history; index + ~1.2% dividends − 0.2% fund cost, before tax. Past ranges, not a promise.' });
    }
    if (req.method === 'GET' && url.pathname === '/api/crash-brake') {
      return json(res, 200, await crashBrake({}));
    }
    if (req.method === 'POST' && url.pathname === '/api/holdings/realized') {
      const b = await readJson(req);
      return json(res, 200, setRealized({ stcg: b.stcg ?? 0, ltcg: b.ltcg ?? 0 }));
    }

    // --- Trend filter on 25+ years (crisis by crisis) ---
    if (req.method === 'GET' && url.pathname === '/api/trend-history') {
      return json(res, 200, loadTrendHistory() || { verdict: null, note: 'Not run yet.' });
    }
    if (req.method === 'POST' && url.pathname === '/api/trend-history') {
      await readJson(req);
      const r = await trendHistory({});
      saveTrendHistory(r);
      return json(res, 200, r);
    }

    // --- Big-move odds (size, not direction) ---
    if (req.method === 'GET' && url.pathname === '/api/big-move') {
      const symbol = await nseFirst(url.searchParams.get('symbol') || '^NSEI');
      let eventPending = false;
      if (/\.(NS|BO)$/i.test(symbol)) {
        try {
          eventPending = (await newsBrief(symbol, { useLlm: false })).events?.includes('results') || false;
        } catch {
          /* no news → no add-on */
        }
      }
      return json(res, 200, await bigMove({ symbol, eventPending }));
    }
    if (req.method === 'GET' && url.pathname === '/api/big-move-eval') {
      return json(res, 200, loadBigMoveEval() || { horizons: null, note: 'Not replayed yet.' });
    }
    if (req.method === 'POST' && url.pathname === '/api/big-move-eval') {
      await readJson(req);
      const r = await evaluateBigMove({});
      saveBigMoveEval(r);
      return json(res, 200, r);
    }

    // --- Options positioning test (PCR, OI change, skew → NIFTY) ---
    if (req.method === 'GET' && url.pathname === '/api/options-positioning') {
      return json(res, 200, loadPositioning() || { verdict: null, note: 'Not run yet.' });
    }
    if (req.method === 'POST' && url.pathname === '/api/options-positioning') {
      await readJson(req);
      const r = await testPositioning({});
      savePositioning(r);
      return json(res, 200, r);
    }

    // --- Volatility premium: is selling NIFTY options profitable after costs? ---
    if (req.method === 'GET' && url.pathname === '/api/vol-premium') {
      await readJson(req);
      return json(res, 200, loadVolPremium() || { verdict: null, note: 'Not run yet.' });
    }
    if (req.method === 'POST' && url.pathname === '/api/vol-premium') {
      await readJson(req);
      return json(res, 200, await runAndSaveVolPremium({}));
    }

    // --- Local foundation models: Kronos + Chronos-Bolt ---
    if (req.method === 'GET' && url.pathname === '/api/foundation') {
      const model = url.searchParams.get('model') || '';
      if (!FOUNDATION_MODELS[model]) throw badRequest('model must be kronos or chronos');
      return json(res, 200, await foundationForecast({ symbol: (url.searchParams.get('symbol') || '^NSEI').trim(), model }));
    }
    if (req.method === 'GET' && url.pathname === '/api/foundation-replay') {
      const model = url.searchParams.get('model') || '';
      if (!FOUNDATION_MODELS[model]) throw badRequest('model must be kronos or chronos');
      return json(res, 200, loadReplay(model) || { model, verdict: null, note: 'Not replayed yet.' });
    }
    if (req.method === 'POST' && url.pathname === '/api/foundation-replay') {
      const body = await readJson(req);
      if (!FOUNDATION_MODELS[body.model]) throw badRequest('model must be kronos or chronos');
      const n = Math.min(400, Math.max(30, Number(body.n) || 200));
      const r = await foundationReplay({ model: body.model, n });
      saveReplay(r);
      delete r.samples;
      return json(res, 200, r);
    }

    // --- Call / Put payoff odds (volatility-based) ---
    if (req.method === 'GET' && url.pathname === '/api/option-odds') {
      const p = url.searchParams;
      const symbol = await nseFirst(p.get('symbol') || '^NSEI');
      let eventPending = false;
      if (/\.(NS|BO)$/i.test(symbol)) {
        try {
          eventPending = (await newsBrief(symbol, { useLlm: false })).events?.includes('results') || false;
        } catch {
          /* no news → no add-on */
        }
      }
      return json(res, 200, await optionOdds({
        symbol, type: p.get('type') || 'CE', strike: p.get('strike'), premium: p.get('premium') || undefined,
        iv: p.get('iv') || undefined, days: Number(p.get('days') || 7), expiry: p.get('expiry') || undefined, eventPending,
      }));
    }
    if (req.method === 'POST' && url.pathname === '/api/option-odds-eval') {
      const body = await readJson(req);
      return json(res, 200, await evaluateOptionOdds({ symbols: parseSymbols(body.symbols), horizon: Number(body.horizon) || 5 }));
    }

    // --- Strategy backtests + forward-test accounts ---
    if (req.method === 'POST' && url.pathname === '/api/strategy-tests') {
      const body = await readJson(req);
      return json(res, 200, await runStrategyTests({ capital: Number(body.capital) || 1e6, universe: body.universe || 'nifty200' }));
    }
    if (req.method === 'GET' && url.pathname === '/api/strategy-accounts') {
      const st = loadAccounts();
      return json(res, 200, st ? summarizeAccounts(st) : { accounts: [], note: 'Not started yet — run Rebalance (or wait for the monitor).' });
    }
    if (req.method === 'POST' && url.pathname === '/api/strategy-accounts/rebalance') {
      await readJson(req);
      return json(res, 200, await rebalanceAccounts());
    }
    if (req.method === 'POST' && url.pathname === '/api/strategy-accounts/reset') {
      const body = await readJson(req);
      resetAccounts(body.capital ?? 1e6);
      return json(res, 200, await rebalanceAccounts());
    }

    // --- Health, events, Today ---
    if (req.method === 'GET' && url.pathname === '/api/health') {
      return json(res, 200, await healthChecks());
    }
    if (url.pathname === '/api/watchdog' && (req.method === 'GET' || req.method === 'POST')) {
      // Home → System check: the saved watchdog result (written after the evening run and the
      // backup), re-run only if missing / about an older run, or on "Check now" (POST)
      if (req.method === 'POST') await readJson(req);
      const saved = req.method === 'GET' ? loadWatchdog() : null;
      return json(res, 200, saved && watchdogFresh(saved) ? saved : await runWatchdog());
    }
    if (req.method === 'POST' && url.pathname === '/api/events/scan') {
      const body = await readJson(req);
      const symbols = parseSymbols(body.symbols).length ? parseSymbols(body.symbols) : (await loadIndexList(body.universe || 'nifty50')).symbols;
      const added = await scanEvents(symbols);
      await updateEventReturns();
      return json(res, 200, { added, tracked: loadEvents().length, stats: eventStats() });
    }
    if (req.method === 'GET' && url.pathname === '/api/events') {
      return json(res, 200, { events: loadEvents().slice(-100).reverse(), stats: eventStats() });
    }
    if (req.method === 'GET' && url.pathname === '/api/today') {
      return json(res, 200, { report: latestReport(), health: await healthChecks(), weekly: latestWeekly() });
    }
    if (req.method === 'POST' && url.pathname === '/api/today/run') {
      await readJson(req);
      // Runs the investor monitor in-process against this same server.
      const report = await runMonitor({ base: `http://127.0.0.1:${PORT}`, trade: true });
      return json(res, 200, { report, health: report.health });
    }

    // --- Volatility: implied vs forecast ---
    if (req.method === 'GET' && url.pathname === '/api/vol-check') {
      const p = url.searchParams;
      const symbol = await nseFirst(p.get('symbol') || '^NSEI');
      // Results due for a stock? (headline-based, no AI call) → event add-on.
      let eventPending = false;
      if (/\.(NS|BO)$/i.test(symbol)) {
        try {
          eventPending = (await newsBrief(symbol, { useLlm: false })).events?.includes('results') || false;
        } catch {
          /* no news → no add-on */
        }
      }
      return json(res, 200, await volCheck({ symbol, iv: p.get('iv') || undefined, days: Number(p.get('days') || 7), expiry: p.get('expiry') || undefined, eventPending }));
    }
    if (req.method === 'POST' && url.pathname === '/api/vol-eval') {
      const body = await readJson(req);
      return json(res, 200, await evaluateVolForecasts({ symbols: parseSymbols(body.symbols), horizon: Number(body.horizon) || 5 }));
    }

    // --- Persistent paper portfolio (delivery, long-only) ---
    if (req.method === 'GET' && url.pathname === '/api/portfolio') {
      const out = await portfolio.refresh();
      if (url.searchParams.get('news') !== '0') {
        const news = await sentimentFor(out.positions.map((p) => p.symbol));
        for (const p of out.positions) p.news = news[p.symbol] ?? null;
      }
      return json(res, 200, out);
    }
    if (req.method === 'POST' && url.pathname === '/api/portfolio/rebalance') {
      const body = await readJson(req);
      const out = await portfolio.rebalance({ techOnly: body.techOnly === undefined ? true : parseBool(body.techOnly), symbols: parseSymbols(body.symbols) });
      if (body.includeNews !== false) {
        const news = await sentimentFor([...out.actions.map((a) => a.symbol), ...out.positions.map((p) => p.symbol)]);
        for (const a of out.actions) a.news = news[a.symbol] ?? null;
        for (const p of out.positions) p.news = news[p.symbol] ?? null;
      }
      return json(res, 200, out);
    }
    if (req.method === 'POST' && url.pathname === '/api/portfolio/close') {
      const body = await readJson(req);
      const symbol = String(body.symbol || '').trim();
      if (!symbol) throw badRequest('symbol is required');
      return json(res, 200, await portfolio.closeOne(symbol));
    }
    if (req.method === 'POST' && url.pathname === '/api/portfolio/reset') {
      const body = await readJson(req);
      return json(res, 200, portfolio.reset(body.capital ?? PAPER.startingCapital));
    }

    // --- Settings (validated subset of config, saved to settings.json) ---
    if (req.method === 'GET' && url.pathname === '/api/settings') {
      return json(res, 200, { settings: currentSettings() });
    }
    if (req.method === 'POST' && url.pathname === '/api/settings') {
      const body = await readJson(req);
      return json(res, 200, { settings: body.reset ? resetSettings() : saveSettings(body.settings === undefined ? {} : body.settings) });
    }

    // GET /api/news?symbol= — recent headlines + factual Ling brief (sentiment shown, not used in numbers)
    if (req.method === 'GET' && url.pathname === '/api/news') {
      return json(res, 200, await newsBrief(url.searchParams.get('symbol'), { refresh: url.searchParams.get('refresh') === '1' }));
    }

    // GET /api/calibration — fitted tables currently stored
    if (req.method === 'GET' && url.pathname === '/api/calibration') {
      const cal = loadCalibration();
      const summary = Object.fromEntries(
        Object.entries(cal).map(([k, v]) => [
          k,
          { fittedAt: v.fittedAt, samples: v.samples, period: v.period, useCalibrated: v.useCalibrated, test: v.test,
            context: v.context ? { useContext: v.context.useContext, mode: v.context.mode, ablation: v.context.ablation } : null,
            variants: Object.fromEntries(Object.entries(v.variants || {}).map(([n, x]) => [n, { useCalibrated: x.useCalibrated, test: x.test }])) },
        ]),
      );
      return json(res, 200, { calibration: summary });
    }

    // GET /api/prediction-history
    if (req.method === 'GET' && url.pathname === '/api/prediction-history') {
      const rawLimit = url.searchParams.get('limit');
      if (rawLimit !== null && (rawLimit.trim() === '' || !Number.isFinite(Number(rawLimit)))) throw badRequest('limit must be a number between 1 and 500.');
      const limit = Math.min(500, Math.max(1, Math.round(rawLimit === null ? 30 : Number(rawLimit))));
      return json(res, 200, { entries: getHistory(limit) });
    }

    json(res, 404, { error: 'Not found' });
  } catch (err) {
    // Surface the module's own helpful messages (e.g. missing API key) to the UI,
    // with the status the module attached (400 bad input, 404 unknown symbol…).
    const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 600 ? err.status : 500;
    // Only our own HttpErrors carry messages meant for the UI; anything else may leak paths/internals.
    const isHttp = err instanceof HttpError;
    if (!isHttp) console.error('[server] unhandled error:', req.method, req.url, err);
    if (status === 413) {
      // Answer first, then drop the connection so the client still gets the 413.
      res.setHeader('Connection', 'close');
      res.once('finish', () => req.destroy());
    }
    if (!res.headersSent) json(res, status, { error: isHttp ? err.message : 'Internal error' });
  }
});

// Background jobs (auto-evaluate, monitor) must not take the whole server down.
process.on('unhandledRejection', (e) => console.error('[server] unhandledRejection:', e));

// Clean shutdown so launchd restarts don't orphan the foundation-model worker.
const shutdown = () => {
  try { stopWorker(); } catch { /* best effort */ }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref(); // keep-alive sockets must not block exit
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

server.listen(PORT, HOST, () => {
  console.log(`Trading research dashboard: http://${HOST}:${PORT}`);
  // Score due predictions automatically (every 15 min) so hit-rates stay current.
  if (process.env.AUTO_EVALUATE !== '0') {
    const tick = () => evaluatePending({}).catch(() => {});
    setTimeout(tick, 10_000).unref();
    setInterval(tick, 15 * 60_000).unref();
  }
  // Strategy: snapshot today's signals every 5 minutes while NSE is open, so the
  // after-close paper record can show which trades were actually visible live.
  if (process.env.VWAP_LIVE_SNAPSHOT !== '0') {
    const snap = async () => {
      if (!nseOpenNow()) return;
      try {
        noteLiveSeen(await todaySignals({}));
      } catch {
        /* data source busy: next snapshot */
      }
      try {
        await checkAlerts({ notifyFn: notify }); // your price alerts (My trades tab)
      } catch {
        /* next check */
      }
    };
    setTimeout(snap, 20_000).unref();
    setInterval(snap, 5 * 60_000).unref();
  }
  // ML Short-1: take the live 09:25 pick once a trading day, between 09:30 and 09:45 IST (paper only, no orders)
  if (process.env.ML_SHORT1_LIVE !== '0') {
    let busy = false;
    const mls = async () => {
      if (busy || !mlShort1LiveDue(new Date(), isTradingDay)) return;
      busy = true;
      try {
        const d = await mlShort1LivePick({});
        if (!d.pending) notify('ML Short-1 · paper pick', `Short ${d.symbol.replace('.NS', '')} @ ₹${d.entry.toFixed(2)} · stop ₹${d.stop.toFixed(2)} · out 15:15 · paper only`);
      } catch {
        /* retried in 30 s until 09:45 */
      } finally {
        busy = false;
      }
    };
    setInterval(mls, 30_000).unref();
  }
  if (!process.env.OPENROUTER_API_KEY) {
    console.log('(Ask panel needs OPENROUTER_API_KEY — market data and the option calculator work without it.)');
  }
});
