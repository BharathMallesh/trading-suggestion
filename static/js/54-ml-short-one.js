// 54-ml-short-one.js — Trading strategies → ML Short-1: walk-forward model, short the lowest-scored stock at 09:30,
// stop 1.5%, out 15:15 (paper-bot/ml-short1.mjs). Shows the paper record, the backtest by year and the rules. Paper only.
// Classic script (not a module): loaded in order by index.html.
const mlsRs = (v) => (v == null ? '–' : `${v < 0 ? '−' : '+'}₹${Math.abs(Math.round(v)).toLocaleString('en-IN')}`);
const mlsCol = (v) => (v > 0 ? 'var(--up)' : v < 0 ? 'var(--down)' : 'var(--muted)');
const mlsPc = (x) => (x == null ? '–' : `${Math.round(x * 100)}%`);
const mlsT = (x) => (x == null ? '–' : x.toFixed(2));

function mlsSummaryRow(label, s) {
  return `<tr><td style="text-align:left">${esc(label)}</td><td>${s.trades}</td><td>${mlsPc(s.winRate)}</td><td style="color:${mlsCol(s.net)}"><b>${mlsRs(s.net)}</b></td><td>${mlsRs(s.avgNet)}</td><td>${mlsRs(s.worst)}</td><td>${mlsRs(s.deepestDip ? -s.deepestDip : 0)}</td><td>${mlsT(s.t)}</td></tr>`;
}
function mlsTrades(rows, paper) {
  return `<div style="overflow-x:auto"><table style="font-size:12px;white-space:nowrap"><thead><tr><th style="text-align:left">Day</th><th style="text-align:left">Stock</th><th>Gap</th><th>Short @ 09:30</th><th>Bought back</th><th>How</th><th>Net</th>${paper ? '<th style="text-align:left">Next 3 picks</th>' : ''}</tr></thead><tbody>${rows.map((t) =>
    `<tr><td style="text-align:left">${esc(t.date)}</td><td style="text-align:left"><b>${esc(String(t.symbol).replace('.NS', ''))}</b></td><td>${t.gapPct == null ? '–' : `${t.gapPct >= 0 ? '+' : '−'}${Math.abs(t.gapPct).toFixed(1)}%`}</td><td>₹${t.entry.toFixed(2)}</td><td>₹${t.exit.toFixed(2)}</td><td>${t.how === 'stop' ? `stop ${esc(t.exitTime)}` : '15:15'}</td><td style="color:${mlsCol(t.net)}">${mlsRs(t.net)}</td>${paper ? `<td style="text-align:left" class="note">${esc((t.runnersUp || []).map((s) => s.replace('.NS', '')).join(', '))}</td>` : ''}</tr>`).join('')}</tbody></table></div>`;
}

function mlsRender(d) {
  const p = d.paper, b = d.backtest;
  const head = '<thead><tr><th style="text-align:left"></th><th>Days</th><th>Won</th><th>Net ₹</th><th>Avg a day</th><th>Worst day</th><th>Deepest dip</th><th>t</th></tr></thead>';
  let html = `<div class="failWarn" style="margin:0 0 10px">Unproven — paper only. Found by a large search; judge it on the live paper record below, not the backtest.</div>`;
  html += `<div style="font-size:14px"><b>Paper record</b> (from ${esc(p.startedAt)}; filled each evening from the day's 5-minute bars)</div>`;
  if (!p.summary.trades) html += `<div class="note">No paper days yet — the first is ${esc(p.startedAt)}, recorded that evening after 15:35.</div>`;
  else html += `<div style="overflow-x:auto"><table style="font-size:12px">${head}<tbody>${mlsSummaryRow('Paper', p.summary)}</tbody></table></div>${mlsTrades(p.trades.slice(0, 30), true)}`;
  html += `<div style="margin-top:6px;font-size:13px"><b>Verdict:</b> ${esc(d.verdict)}</div>`;
  if (b) {
    html += `<div style="font-size:14px;margin-top:12px"><b>Walk-forward backtest</b> (${b.stocks} stocks, ${esc(b.from)} → ${esc(b.to)}; ₹1 lakh a trade, after charges)</div>
      <div style="overflow-x:auto"><table style="font-size:12px">${head}<tbody>${Object.entries(b.byYear).map(([y, s]) => mlsSummaryRow(y, s)).join('')}${mlsSummaryRow('All', b.all)}</tbody></table></div>
      <details style="margin-top:6px"><summary style="cursor:pointer;font-size:13px">Last 15 backtest trades</summary>${mlsTrades(b.recent, false)}</details>`;
    if (b.weights) html += `<details style="margin-top:6px"><summary style="cursor:pointer;font-size:13px">What the model looks at (newest weights; negative = pushes a stock towards being shorted when the signal is high)</summary><div style="overflow-x:auto"><table style="font-size:12px"><tbody>${d.features.map((f, i) => `<tr><td style="text-align:left">${esc(f)}</td><td style="color:${mlsCol(b.weights[i])}">${(b.weights[i] * 1000).toFixed(1)}</td></tr>`).join('')}</tbody></table></div></details>`;
  } else html += '<div class="note">Backtest not run yet (node paper-bot/ml-short1.mjs --backtest; it re-runs every Saturday).</div>';
  html += `<details style="margin-top:6px"><summary style="cursor:pointer;font-size:13px">The rules</summary><ul style="font-size:12.5px;margin:6px 0 0 18px;padding:0">${d.rules.map((r) => `<li>${esc(r)}</li>`).join('')}</ul></details>`;
  html += `<div class="note">${esc(d.note)}</div>`;
  $('mls1Out').innerHTML = html;
}
lazy('ML Short-1', async () => {
  try { mlsRender(await api('/api/ml-short1')); } catch (e) { $('mls1Out').innerHTML = `<div class="err">Error: ${esc(e.message)}. Not advice.</div>`; }
});
