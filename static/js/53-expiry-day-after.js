// 53-expiry-day-after.js — Trading strategies → Day after expiry: the loop-24 calendar finding (E+1 after the monthly
// expiry), pre-registered on 30 Nov 2026 and tested forward only, PAPER ONLY (paper-bot/expiry-day-after.mjs).
// Shows the next expiry, the planned picks once chosen, the paper trades, the scorecard and the research table.
// Classic script (not a module): loaded in order by index.html.
const edaRs = (v) => (v == null ? '–' : `${v < 0 ? '−' : '+'}₹${Math.abs(Math.round(v)).toLocaleString('en-IN')}`);
const edaPc = (x, d = 2) => (x == null ? '–' : `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(d)}%`);
const edaCol = (v) => (v > 0 ? 'var(--up)' : v < 0 ? 'var(--down)' : 'var(--muted)');
const edaDay = (d) => (d ? new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '–');
const edaCr = (v) => `₹${(v / 1e7).toLocaleString('en-IN', { maximumFractionDigits: 0 })} cr`;
const edaT = (t) => (t == null ? '–' : t.toFixed(2));

function edaRender(d) {
  const s = d.summary;
  const n = d.next;
  let html = `<div style="padding:10px 12px;border-radius:10px;border:1px solid var(--line);font-size:14px">
    <b>Next monthly expiry: ${esc(edaDay(n?.expiry))}</b>${n ? ` · trade day (E+1) ${esc(edaDay(n.tradeDate))}${n.daysAway > 0 ? ` · in ${n.daysAway} day${n.daysAway === 1 ? '' : 's'}` : ''}` : ''}
    <div style="margin-top:4px;font-size:13px">${esc(d.status)}</div>
    <div class="note" style="margin:4px 0 0">Rules frozen ${esc(edaDay(d.frozenOn))} · first expiry in the test ${esc(edaDay(d.firstExpiry))} · NSE data to ${esc(edaDay(d.dataTo))}. Expiries come once a month, so the record grows by one trade day a month.</div></div>`;

  // planned picks (chosen after the expiry's close, traded on E+1)
  for (const p of d.planned || []) {
    html += `<div style="font-size:14px;margin-top:10px"><b>Planned for ${esc(edaDay(p.tradeDate))}</b> (expiry ${esc(p.expiry)}; liquidity over ${p.sessions?.[2] ?? 20} sessions ${esc(p.sessions?.[0] || '')} → ${esc(p.sessions?.[1] || '')})</div>
      <div style="overflow-x:auto"><table style="font-size:12px"><thead><tr><th style="text-align:left">#</th><th style="text-align:left">Stock</th><th>Traded value (20 sessions)</th><th>Plan</th></tr></thead><tbody>${p.picks.map((x) =>
        `<tr><td style="text-align:left">${x.rank}</td><td style="text-align:left"><b>${esc(x.symbol)}</b></td><td>${edaCr(x.value)}</td><td>₹10,000 at the open → sell at the close</td></tr>`).join('')}</tbody></table></div>`;
    if (p.excluded?.length) html += `<div class="note">Left out ("Don't buy now"): ${p.excluded.map((x) => `${esc(x.symbol)} (${esc(x.reason)})`).join('; ')}.</div>`;
  }

  // scorecard
  html += `<div style="font-size:14px;margin-top:12px"><b>Scorecard</b> (net of intraday costs, % of the ₹1,00,000 account)</div>`;
  if (!s.n) {
    html += `<div class="note">No trades yet — nothing is counted before the first expiry in the test (${esc(edaDay(d.firstExpiry))}).</div>`;
  } else {
    html += `<div style="overflow-x:auto"><table style="font-size:12px;width:100%"><tbody>
      <tr><td style="text-align:left;white-space:normal">Expiries scored</td><td><b>${s.n}</b> of ${s.need} needed</td></tr>
      <tr><td style="text-align:left;white-space:normal">Net ₹ (all expiries) · average a trade day</td><td style="color:${edaCol(s.totalNet)}">${edaRs(s.totalNet)} · ${edaPc(s.avgNetPct)}</td></tr>
      <tr><td style="text-align:left;white-space:normal">Beat NIFTY's open → close</td><td>${s.vsNifty.beat} of ${s.vsNifty.n}${s.vsNifty.hitRate == null ? '' : ` (${Math.round(s.vsNifty.hitRate * 100)}%)`} · average excess ${edaPc(s.vsNifty.avgExcessPct)}</td></tr>
      <tr><td style="text-align:left;white-space:normal">t-statistic: net % · excess over NIFTY</td><td>${edaT(s.tNet)} · ${edaT(s.vsNifty.tExcess)}</td></tr>
      <tr><td style="text-align:left;white-space:normal">10 random liquid stocks (same costs)</td><td style="color:${edaCol(s.random.totalNet)}">${edaRs(s.random.totalNet)} · ${edaPc(s.random.avgNetPct)} a day · picks beat it ${s.random.beat} of ${s.n}</td></tr>
      <tr><td style="text-align:left;white-space:normal">Variant: E 15:15 → E+1 close (delivery costs)</td><td style="color:${edaCol(s.overnight.totalNet)}">${s.overnight.n ? `${edaRs(s.overnight.totalNet)} · ${edaPc(s.overnight.avgNetPct)} a day (${s.overnight.n})` : '–'}</td></tr>
      </tbody></table></div>`;
    html += `<div style="overflow-x:auto;margin-top:6px"><table style="font-size:12px;white-space:nowrap"><thead><tr><th style="text-align:left">Expiry</th><th>Trade day</th><th>Net ₹</th><th>Net %</th><th>NIFTY o→c</th><th>Random 10</th><th>Variant</th><th>Cumulative</th></tr></thead><tbody>${s.rows.map((x) =>
      `<tr><td style="text-align:left">${esc(x.expiry)}</td><td>${esc(x.tradeDate)}</td><td style="color:${edaCol(x.net)}">${edaRs(x.net)}</td><td style="color:${edaCol(x.netPct)}">${edaPc(x.netPct)}</td><td>${edaPc(x.niftyPct)}${x.beatNifty == null ? '' : x.beatNifty ? ' ✓' : ' ✗'}</td><td>${edaPc(x.randomPct)}</td><td>${edaPc(x.overnightPct)}</td><td style="color:${edaCol(x.cumNet)}">${edaRs(x.cumNet)}</td></tr>`).join('')}</tbody></table></div>`;
  }
  html += `<div style="margin-top:6px;font-size:13px"><b>Verdict: ${esc(d.verdict)}</b> ${s.n} of ${s.need} so far.</div>`;

  // the paper trades of each settled expiry
  for (const x of d.done || []) {
    html += `<details style="margin-top:6px"><summary style="cursor:pointer;font-size:13px">Trades on ${esc(edaDay(x.tradeDate))} (expiry ${esc(x.expiry)}): <span style="color:${edaCol(x.totals.net)}">${edaRs(x.totals.net)}</span> · NIFTY ${edaPc(x.nifty?.retPct)}</summary>
      <div style="overflow-x:auto"><table style="font-size:12px;white-space:nowrap"><thead><tr><th style="text-align:left">Stock</th><th>Shares</th><th>Open → close</th><th>Costs</th><th>Net</th><th>Return</th></tr></thead><tbody>${x.trades.map((t) => t.shares
        ? `<tr><td style="text-align:left">${esc(t.symbol)}</td><td>${t.shares}</td><td>₹${t.entry.toFixed(2)} → ₹${t.exit.toFixed(2)}</td><td>₹${(t.charges + t.slippage).toFixed(0)}</td><td style="color:${edaCol(t.net)}">${edaRs(t.net)}</td><td style="color:${edaCol(t.retPct)}">${edaPc(t.retPct)}</td></tr>`
        : `<tr><td style="text-align:left">${esc(t.symbol)}</td><td colspan="5" class="note" style="text-align:left">skipped: ${esc(t.skipped || '')}</td></tr>`).join('')}</tbody></table></div>
      <div class="note">Random 10 (seed ${esc(x.random?.seed || '')}): ${esc((x.random?.symbols || []).join(', '))} → ${edaRs(x.random?.net)}. ${esc(x.overnight?.label || '')}: ${x.overnight?.n ? `${edaRs(x.overnight.net)} (${x.overnight.n} stocks with the bar)` : 'no 15:15 bars'}.</div></details>`;
  }

  // the research picture (found after looking — not proven)
  const R = d.research;
  if (R) {
    const cells = (a, hi) => a.map((v) => `<td${hi ? ' style="font-weight:600"' : ''}>${esc(v)}</td>`).join('');
    html += `<div style="font-size:14px;margin-top:12px"><b>The research picture</b> (excess over each period's all-day mean, % a day; ${esc(R.splits.join(' / '))}; * |t| ≥ 2, ** |t| ≥ 3)</div>
      <div style="overflow-x:auto"><table style="font-size:12px;white-space:nowrap"><thead><tr><th style="text-align:left">Day</th><th colspan="3">NIFTY close → close</th><th colspan="3">Stocks close → close</th><th colspan="3">Stocks open → close</th></tr><tr><th></th>${'<th>DEV</th><th>VAL</th><th>TEST</th>'.repeat(3)}</tr></thead><tbody>${R.rows.map((x) =>
        `<tr${x.tested ? ' style="background:var(--soft)"' : ''}><td style="text-align:left">${esc(x.day)}${x.tested ? ' ← tested' : ''}</td>${cells(x.nifty, x.tested)}${cells(x.stocks, x.tested)}${cells(x.intraday, x.tested)}</tr>`).join('')}</tbody></table></div>
      <div class="note"><b>Found after looking, so not proven.</b> ${esc(R.caution)} ${esc(d.costNote?.text || '')} Source: ${esc(R.source)}; ${esc(R.n)} per period.</div>`;
  }
  html += `<details style="margin-top:6px"><summary style="cursor:pointer;font-size:13px">The frozen rules</summary><ul style="font-size:12.5px;margin:6px 0 0 18px;padding:0">${d.rules.map((r) => `<li>${esc(r)}</li>`).join('')}</ul></details>`;
  html += `<div class="note">${esc(d.note)}</div>`;
  $('edaOut').innerHTML = html;
}
lazy('Day after expiry', async () => {
  try { edaRender(await api('/api/expiry-day-after')); } catch (e) { $('edaOut').innerHTML = `<div class="err">Error: ${esc(e.message)}. Not advice.</div>`; }
});
