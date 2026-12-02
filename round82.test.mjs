// Round 82: Day after expiry (paper-bot/expiry-day-after.mjs) — the loop-24 E+1 finding as a pre-registered forward
// test, paper only — and the static "Who makes money in F&O" card on the Options & risk tab.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TMP = mkdtempSync(join(tmpdir(), 'trading-r82-'));
process.env.EXPIRY_DAY_AFTER_PAPER_PATH = join(TMP, 'eda-paper.json');
after(() => rmSync(TMP, { recursive: true, force: true }));

const E = await import('./paper-bot/expiry-day-after.mjs');
const { monthlyExpiryFor } = await import('./paper-bot/expiry.mjs');
const { tradingDaysBetween } = await import('./paper-bot/market-calendar.mjs');
const { orderCharges, slippedPrice } = await import('./paper-bot/costs.mjs');

// ---------------------------------------------------------------- expiry and E+1 ---
test('monthly expiry: last Tuesday, moved back on a holiday; E+1 skips the holiday (24 Nov 2026, Guru Nanak Jayanti)', () => {
  assert.equal(monthlyExpiryFor('2026-11', 2), '2026-11-23', 'Tue 24 Nov is a holiday → Mon 23 Nov');
  assert.equal(E.dayAfter('2026-11-23'), '2026-11-25', 'E+1 is Wed 25 Nov, not the holiday');
  assert.equal(E.monthlyExpiry('2026-11'), '2026-11-23', 'the app calendar agrees');
  assert.equal(E.monthlyExpiry('2026-12'), '2026-12-29');
  assert.equal(E.dayAfter('2026-12-29'), '2026-12-30');
  assert.equal(E.nextExpiry('2026-11-30'), '2026-12-29', 'the next expiry from the frozen date');
  assert.equal(E.nextExpiry('2026-11-23'), '2026-11-23', 'on the expiry day itself');
  assert.equal(E.RULES.firstExpiry, '2026-12-29');
  // an injected calendar: only expiries inside [from, to]
  const fn = (ym) => `${ym}-15`;
  assert.deepEqual(E.expiriesBetween('2026-11-20', '2027-02-14', fn), ['2026-12-15', '2027-01-15']);
});

// ---------------------------------------------------------------- liquidity picks ---
const days = tradingDaysBetween('2026-11-02', '2026-12-31');
/** A bhav map: each stock trades `val(sym, i)` on day i at open 100 → close `close(sym)`. */
function makeBhav(syms, { val = () => 1e9, open = () => 100, close = () => 101, skip = () => false, upto = days.at(-1) } = {}) {
  const m = new Map();
  days.filter((d) => d <= upto).forEach((d, i) => {
    const day = new Map();
    for (const s of syms) if (!skip(s, d, i)) day.set(s, { open: open(s, d), close: close(s, d), val: val(s, d, i) });
    m.set(d, day);
  });
  return m;
}
const SYMS = Array.from({ length: 14 }, (_, i) => `S${String(i + 1).padStart(2, '0')}`);

test('top-10 liquidity: 20 sessions ending on E, ETFs and avoid-list stocks out, too few sessions out', () => {
  const ex = '2026-12-29';
  const iE = days.indexOf(ex);
  const bhav = makeBhav([...SYMS, 'NIFTYBEES', 'OLDHOT', 'PATCHY'], {
    // S01 most liquid … S14 least; OLDHOT huge only BEFORE the 20-session window; PATCHY huge but on only 10 sessions
    val: (s, d, i) => (s === 'NIFTYBEES' ? 1e13 : s === 'OLDHOT' ? (i < iE - 19 ? 1e14 : 1) : s === 'PATCHY' ? 1e13 : (20 - Number(s.slice(1))) * 1e9),
    skip: (s, d, i) => s === 'PATCHY' && i % 2 === 0,
  });
  const avoid = new Map([['S02', ['entered short-term ASM']]]);
  const p = E.pickTop(bhav, ex, { avoid, etfs: new Set(['NIFTYBEES']) });
  assert.equal(p.sessions.length, 20);
  assert.equal(p.sessions.at(-1), ex);
  assert.deepEqual(p.picks.map((x) => x.symbol), ['S01', 'S03', 'S04', 'S05', 'S06', 'S07', 'S08', 'S09', 'S10', 'S11']);
  assert.deepEqual(p.picks.map((x) => x.rank), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal(p.picks[0].value, 19e9 * 20);
  assert.deepEqual(p.excluded.map((x) => x.symbol), ['S02'], 'the avoid-list stock is listed as left out');
  assert.match(p.excluded[0].reason, /Don't buy now: entered short-term ASM/);
  // no NSE file for E yet → no picks
  const early = E.pickTop(makeBhav(SYMS, { upto: '2026-12-28' }), ex);
  assert.equal(early.picks.length, 0);
  assert.match(early.missing, /no NSE file for 2026-12-29/);
});

test('avoid list: warnings raised by E and still in force on E; later or expired ones do not count', () => {
  const st = { events: [
    { symbol: 'A', reason: 'upper circuit', date: '2026-12-24', until: '2027-01-05' },
    { symbol: 'B', reason: 'band cut', date: '2026-12-01', until: '2026-12-10' }, // expired
    { symbol: 'C', reason: 'ASM', date: '2026-12-30', until: '2027-01-10' }, // raised after E's close
  ] };
  const m = E.avoidOn('2026-12-29', st);
  assert.deepEqual([...m.keys()], ['A']);
});

test('seeded random basket: same date → same stocks, another date → another basket', () => {
  const pool = Array.from({ length: 100 }, (_, i) => `R${i}`);
  const a = E.seededSample(pool, 10, '2026-12-30');
  assert.equal(a.length, 10);
  assert.equal(new Set(a).size, 10);
  assert.deepEqual(E.seededSample(pool, 10, '2026-12-30'), a);
  assert.notDeepEqual(E.seededSample(pool, 10, '2027-01-27'), a);
});

// ---------------------------------------------------------------- P&L and costs ---
test('open → close P&L: whole shares for ₹10,000, slippage on both fills, intraday charges on both orders', () => {
  const t = E.paperTrade({ symbol: 'X', entry: 1234.5, exit: 1250 });
  assert.equal(t.shares, 8);
  const buy = slippedPrice(1234.5, 'buy') * 8;
  const sell = slippedPrice(1250, 'sell') * 8;
  const ch = orderCharges({ side: 'buy', value: buy, product: 'intraday' }).total + orderCharges({ side: 'sell', value: sell, product: 'intraday' }).total;
  assert.ok(Math.abs(t.charges - ch) < 1e-9);
  assert.ok(Math.abs(t.net - (sell - buy - ch)) < 1e-9);
  assert.ok(Math.abs(t.gross - 15.5 * 8) < 1e-9);
  assert.ok(Math.abs(t.gross - t.slippage - t.charges - t.net) < 1e-9, 'gross − slippage − charges = net');
  assert.ok(Math.abs(t.retPct - (t.net / buy) * 100) < 1e-9);
  // a flat day loses the costs (≈ 0.2% a round trip)
  const flat = E.paperTrade({ symbol: 'F', entry: 100, exit: 100 });
  assert.ok(flat.net < 0 && flat.net > -30);
  assert.ok(E.roundTripNote().pct > 0.15 && E.roundTripNote().pct < 0.3);
  // one share above ₹10,000 → skipped, slot stays cash; delivery costs for the variant are higher
  assert.equal(E.paperTrade({ symbol: 'MRF', entry: 150000, exit: 151000 }).shares, 0);
  assert.match(E.paperTrade({ symbol: 'MRF', entry: 150000, exit: 151000 }).skipped, /more than ₹10,000/);
  const dl = E.paperTrade({ symbol: 'X', entry: 1234.5, exit: 1250 }, { product: 'delivery' });
  assert.ok(dl.charges > t.charges);
  // basket over the ₹1,00,000 account
  const b = E.basketTotals([t, flat, E.paperTrade({ symbol: 'MRF', entry: 150000, exit: 1 })]);
  assert.equal(b.n, 2);
  assert.equal(b.skipped, 1);
  assert.ok(Math.abs(b.net - (t.net + flat.net)) < 1e-9);
  assert.ok(Math.abs(b.netPct - ((t.net + flat.net) / 100000) * 100) < 1e-12);
});

test('settle one expiry: picks, NIFTY open → close, random 10, overnight variant from the 15:15 bar', () => {
  const day1 = new Map(Array.from({ length: 30 }, (_, i) => [`S${i}`, { open: 100, close: i < 10 ? 102 : 99 }]));
  const rec = { expiry: '2026-12-29', tradeDate: '2026-12-30', picks: Array.from({ length: 10 }, (_, i) => ({ symbol: `S${i}`, rank: i + 1 })) };
  const pool = Array.from({ length: 30 }, (_, i) => `S${i}`);
  const x = E.settleExpiry(rec, { day1, pool, nifty: { open: 26000, close: 26130 }, bar1515: (s) => (s === 'S0' ? 101 : null) });
  assert.equal(x.status, 'done');
  assert.equal(x.totals.n, 10);
  assert.ok(Math.abs(x.nifty.retPct - 0.5) < 1e-9);
  assert.equal(x.beatNifty, x.totals.netPct > 0.5);
  assert.equal(x.random.symbols.length, 10);
  assert.deepEqual(x.random.symbols, E.seededSample(pool, 10, '2026-12-30'));
  assert.equal(x.overnight.n, 1, 'only the stock with a 15:15 bar');
  assert.match(x.overnight.label, /Variant/);
  assert.equal(x.overnight.trades[0].entry, 101);
  assert.equal(x.overnight.trades[0].exit, 102);
});

// ---------------------------------------------------------------- scorecard ---
test('scorecard: per expiry and cumulative net, hit rate vs NIFTY, t-statistics', () => {
  const mk = (expiry, net, nifty) => ({ expiry, tradeDate: expiry, status: 'done', totals: { n: 10, net, netPct: net / 1000, charges: 200 }, nifty: nifty == null ? null : { retPct: nifty }, beatNifty: nifty == null ? null : net / 1000 > nifty, random: { netPct: -0.1, net: -100 }, beatRandom: net / 1000 > -0.1, overnight: { n: 0 } });
  const recs = [mk('2027-01-26', 500, 0.2), mk('2026-12-29', -300, -0.5), mk('2027-02-23', 100, 0.3), { expiry: '2027-03-30', status: 'planned', picks: [] }, mk('2027-04-27', 200, null)];
  const s = E.scorecard(recs);
  assert.equal(s.n, 4);
  assert.equal(s.totalNet, 500);
  assert.equal(s.won, 3);
  assert.deepEqual(s.rows.map((r) => r.expiry), ['2027-04-27', '2027-02-23', '2027-01-26', '2026-12-29'], 'newest first');
  assert.deepEqual(s.rows.map((r) => r.cumNet), [500, 300, 200, -300], 'cumulative in date order');
  const pcts = [-0.3, 0.5, 0.1, 0.2];
  const m = pcts.reduce((a, b) => a + b) / 4;
  const sd = Math.sqrt(pcts.reduce((a, b) => a + (b - m) ** 2, 0) / 3);
  assert.ok(Math.abs(s.avgNetPct - m) < 1e-12);
  assert.ok(Math.abs(s.tNet - m / (sd / 2)) < 1e-9);
  assert.equal(s.vsNifty.n, 3, 'an expiry without NIFTY data is not counted in the hit rate');
  assert.equal(s.vsNifty.beat, 2); // −0.3 > −0.5 ✓, 0.5 > 0.2 ✓, 0.1 > 0.3 ✗
  assert.ok(Math.abs(s.vsNifty.hitRate - 2 / 3) < 1e-12);
  assert.ok(Math.abs(s.vsNifty.avgExcessPct - (0.2 + 0.3 - 0.2) / 3) < 1e-12);
  assert.equal(E.tStat([1]), null);
  assert.equal(E.tStat([2, 2, 2]), null);
  assert.equal(s.need, 24);
  assert.equal(s.left, 20);
  assert.equal(s.proven, false);
  assert.match(s.verdict, /Unproven until ≥ 24 expiries \(2 years\)/);
  assert.match(s.verdict, /once a month/);
  const empty = E.scorecard([]);
  assert.equal(empty.n, 0);
  assert.equal(empty.tNet, null);
});

// ---------------------------------------------------------------- the paper record ---
test('no trades before the first expiry: the 23 Nov 2026 expiry is never traded; 29 Dec picks then settles on 30 Dec', async () => {
  const file = join(TMP, 'eda-flow.json');
  const bhav = makeBhav(SYMS, { val: (s) => (20 - Number(s.slice(1))) * 1e9, open: () => 500, close: (s, d) => (d === '2026-12-30' ? 505 : 500) });
  const opts = { file, bhav, avoid: () => new Map(), etfs: new Set(), getNifty: async () => ({ open: 26000, close: 26050 }), getBar1515: async () => () => null };
  // mid-December, with November's E (23 Nov) and E+1 (25 Nov) in the data: nothing
  let r = await E.expiryDayAfterUpdate({ ...opts, now: new Date('2026-12-15T12:00:00Z'), lastDate: '2026-12-15' });
  assert.equal(r.st.expiries.length, 0);
  assert.equal(r.summary.n, 0);
  assert.equal(r.next, '2026-12-29');
  // expiry evening: picks chosen, not traded yet
  r = await E.expiryDayAfterUpdate({ ...opts, now: new Date('2026-12-29T13:00:00Z'), lastDate: '2026-12-29', bhav: makeBhav(SYMS, { val: (s) => (20 - Number(s.slice(1))) * 1e9, upto: '2026-12-29' }) });
  assert.equal(r.st.expiries.length, 1);
  assert.equal(r.st.expiries[0].status, 'planned');
  assert.equal(r.st.expiries[0].tradeDate, '2026-12-30');
  assert.deepEqual(r.st.expiries[0].picks.map((p) => p.symbol), SYMS.slice(0, 10));
  assert.equal(r.summary.n, 0);
  const v = E.expiryDayAfterView({ file, now: new Date('2026-12-29T13:00:00Z') });
  assert.equal(v.planned.length, 1);
  assert.match(v.status, /Picks chosen for 2026-12-30/);
  // E+1 evening: settled from that day's open / close
  r = await E.expiryDayAfterUpdate({ ...opts, now: new Date('2026-12-30T13:00:00Z'), lastDate: '2026-12-30' });
  const x = r.st.expiries[0];
  assert.equal(x.status, 'done');
  assert.equal(x.trades.length, 10);
  assert.equal(x.trades[0].shares, 20);
  assert.ok(Math.abs(x.nifty.retPct - (26050 / 26000 - 1) * 100) < 1e-9);
  assert.equal(r.summary.n, 1);
  assert.ok(Math.abs(r.summary.totalNet - x.totals.net) < 1e-9);
  // the Breakdown adapter adds back to the card and validates
  const bd = await import('./paper-bot/breakdown.mjs');
  const out = { rows: [], curves: [], reported: [], warnings: [], skipped: [] };
  bd.PAPER_ADAPTERS['expiry-day-after-paper.json'](JSON.parse(readFileSync(file, 'utf8')), out, 'expiry-day-after-paper.json');
  assert.equal(out.rows.length, 10);
  assert.ok(out.rows.every((row) => row.entryDate === '2026-12-30' && row.strategy === 'expiry-day-after'));
  assert.ok(Math.abs(out.rows.reduce((a, row) => a + row.pnl, 0) - out.reported[0].net) < 1e-6);
  assert.equal(out.reported[0].trades, 10);
  assert.equal(bd.STRATEGIES['expiry-day-after'], 'Day after expiry');
});

test('the frozen rules are in the module header, dated 30 Nov 2026', () => {
  const src = readFileSync('paper-bot/expiry-day-after.mjs', 'utf8');
  const head = src.slice(0, src.indexOf('import '));
  assert.match(head, /FROZEN RULES — 30 Nov 2026, before any live result/);
  assert.match(head, /Tue 29 Dec 2026/);
  assert.match(head, /10 most liquid NSE stocks/);
  assert.match(head, /E\+1 OPEN, ₹10,000 each of a ₹1,00,000 paper account, whole shares/);
  assert.match(head, /unproven until ≥ 24 expiries \(2 years\)/);
  assert.match(head, /NOT pre-registered/);
  assert.equal(E.FROZEN_ON, '2026-11-30');
  assert.equal(E.RESEARCH.rows.length, 11, 'E−5 … E+5');
  assert.deepEqual(E.RESEARCH.rows.find((r) => r.tested).stocks, ['+0.51**', '+0.19', '+0.46*']);
  assert.deepEqual(E.RESEARCH.rows.find((r) => r.tested).nifty, ['+0.33*', '-0.23', '+0.32*']);
});

// ---------------------------------------------------------------- wiring ---
test('wiring: route, evening job, sub-tab, card, script, research summary', () => {
  const html = readFileSync('index.html', 'utf8');
  const js = readFileSync('static/js/06-home-views.js', 'utf8');
  assert.match(readFileSync('server.mjs', 'utf8'), /url\.pathname === '\/api\/expiry-day-after'\) return json\(res, 200, expiryDayAfterView\(\)\)/);
  const sh = readFileSync('scripts/run.sh', 'utf8');
  const line = sh.split('\n').find((l) => /expiry-day-after\.mjs --paper/.test(l));
  assert.ok(line && /\|\| true\s*$/.test(line));
  assert.ok(sh.indexOf('bhav-history.mjs') < sh.indexOf('expiry-day-after.mjs --paper') && sh.indexOf('avoid-list.mjs --paper') < sh.indexOf('expiry-day-after.mjs --paper') && sh.indexOf('expiry-day-after.mjs --paper') < sh.indexOf('do_refit()'), 'evening job, after the NSE file and the avoid list');
  assert.match(html, /data-sub="eda"[^>]*>Day after expiry</);
  assert.match(html, /<section class="card span2" id="edaCard">\s*<h2>Day after expiry /);
  assert.match(html, /<div id="edaOut"/);
  assert.match(html, /\/static\/js\/53-expiry-day-after\.js/);
  assert.match(js, /eda: \/\^Day after expiry\//);
  assert.match(js, /IPO apply\|Day after expiry\|(ML Short-1\|)?Matrix calendar\)\//);
  const card = readFileSync('static/js/53-expiry-day-after.js', 'utf8');
  assert.match(card, /api\('\/api\/expiry-day-after'\)/);
  assert.match(card, /Found after looking, so not proven/);
  const research = html.slice(html.indexOf('id="researchCard"'), html.indexOf('</section>', html.indexOf('id="researchCard"')));
  assert.match(research, /<b>Day after expiry<\/b>[^<]*on paper only/);
  const v = E.expiryDayAfterView({ file: join(TMP, 'none.json'), now: new Date('2026-11-30T12:00:00Z') });
  assert.equal(v.next.expiry, '2026-12-29');
  assert.equal(v.next.tradeDate, '2026-12-30');
  assert.match(v.note, /Not advice\.$/);
  assert.equal(v.summary.n, 0);
});

test('Who makes money in F&O: a static card first on the Options & risk tab, the table exactly as given, the source line', () => {
  const html = readFileSync('index.html', 'utf8');
  const js = readFileSync('static/js/06-home-views.js', 'utf8');
  const i = html.indexOf('id="foWinnersCard"');
  assert.ok(i > 0);
  const sec = html.slice(i, html.indexOf('</section>', i));
  assert.match(sec, /<h2>Who makes money in F&amp;O /);
  for (const row of [
    ['Lucky traders', 'Pure chance. When we simulated a million traders making random trades with real costs, about 1–2% made over ₹1 lakh. Only about 10% of those won again the next 3 years.', "No, luck doesn't repeat"],
    ['Option sellers', "They collect premium like an insurance company. Only 44% of them lose, against 90% of buyers. When they lose, it's huge: ₹51.7 lakh on average for those who lost.", 'No. One lot needs ₹2.5–7 lakh margin, and one bad week can wipe the account.'],
    ['Big-capital traders', 'They trade small relative to their wealth: losers drop to 36% for traders with over ₹1 crore of margin.', 'Only the habit, not the money'],
    ['Older, patient traders', 'They trade less. Over-60s lose less often (79–81%) than under-30s (89–93%).', 'Yes, the habit'],
    ['Steady winners', 'Mostly big capital and computer-driven trading', 'No'],
  ]) for (const cell of row) assert.ok(sec.includes(cell), `missing: ${cell}`);
  assert.ok(sec.includes('(most of the 9%)') && sec.includes('(about 2% of retail)') && sec.includes('(only 0.5% profitable every year for 5 years)'));
  assert.ok(sec.includes('Can you copy it with ₹1 lakh?'));
  assert.ok(sec.includes('Where the money goes: prop trading firms made ₹44,000 crore in FY26 (99% from algorithmic trading; the top 10 firms took 74.5%); brokers, exchanges and government take about 27% of retail losses.'));
  assert.ok(sec.includes('few trades, low costs, never buy options on expiry day, small size, stop when losing.'));
  assert.ok(sec.includes("Source: SEBI studies FY22–FY26 (Sep 2024, Jul 2025, Aug 2026); simulation from this app's research."));
  assert.match(sec.replace(/<[^>]+>/g, '').trim(), /Not advice\.$/, 'the card ends with Not advice');
  // Options & risk tab, ordered first there (the expiry banner sits above the cards)
  assert.match(js, /key: 'options', match: \/\^\([^)]*\|Who makes money in F&O\)\//);
  const order = js.slice(js.indexOf('const ORDER'), js.indexOf('];', js.indexOf('const ORDER')));
  assert.ok(order.indexOf("'Who makes money in F&O'") > 0 && order.indexOf("'Who makes money in F&O'") < order.indexOf("'Call / Put tournament'") && order.indexOf("'Who makes money in F&O'") < order.indexOf("'Spread paper tracker'"));
  // phone: the table scrolls inside its own box
  assert.match(sec, /<div class="fwBox">\s*<table class="fwTable">/);
  const css = readFileSync('static/app.css', 'utf8');
  assert.match(css, /\.fwBox \{[^}]*overflow-x: auto/);
  assert.match(css, /\.fwBox \{[^}]*max-width: 100%/);
});

test('node --check style sanity: the new files exist', () => {
  for (const f of ['paper-bot/expiry-day-after.mjs', 'static/js/53-expiry-day-after.js']) assert.ok(existsSync(f));
});
