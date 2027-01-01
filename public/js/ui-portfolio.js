import { formatINR, formatPct } from './calc.js';

let growthChartInstance = null;
let currentSort = { key: 'currentValue', dir: 'desc' };
let currentTimeframe = 'ALL';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function pnlColorClass(val) {
  if (val > 0) return 'text-emerald-600 dark:text-emerald-400';
  if (val < 0) return 'text-rose-600 dark:text-rose-400';
  return 'text-slate-600 dark:text-slate-400';
}

function sortHoldings(holdings) {
  const { key, dir } = currentSort;
  const mult = dir === 'asc' ? 1 : -1;
  return [...holdings].sort((a, b) => {
    const va = a[key];
    const vb = b[key];
    if (typeof va === 'string') return va.localeCompare(vb) * mult;
    return ((Number(va) || 0) - (Number(vb) || 0)) * mult;
  });
}

function filterSnapshotsByTimeframe(snapshots, timeframe) {
  if (!snapshots || snapshots.length === 0 || timeframe === 'ALL') return snapshots || [];
  const now = new Date();
  const monthsMap = { '1M': 1, '3M': 3, '6M': 6, '1Y': 12 };
  const months = monthsMap[timeframe];
  if (!months) return snapshots;
  const cutoff = new Date(now.getFullYear(), now.getMonth() - months, now.getDate());
  const cutoffISO = cutoff.toISOString().slice(0, 10);
  return snapshots.filter((s) => s.snapshot_date >= cutoffISO);
}

function renderGrowthChart(canvasEl, snapshots) {
  if (!canvasEl || typeof globalThis.Chart === 'undefined') return;

  if (growthChartInstance) {
    growthChartInstance.destroy();
    growthChartInstance = null;
  }

  const filtered = filterSnapshotsByTimeframe(snapshots, currentTimeframe);
  const isDark = document.documentElement.classList.contains('dark');
  const gridColor = isDark ? 'rgba(148, 163, 184, 0.12)' : 'rgba(148, 163, 184, 0.2)';
  const tickColor = isDark ? '#94a3b8' : '#64748b';

  const labels = filtered.map((s) => s.snapshot_date);
  const accountValues = filtered.map((s) => Number(s.total_account_value));
  const netCapitals = filtered.map((s) => Number(s.net_capital));

  growthChartInstance = new globalThis.Chart(canvasEl.getContext('2d'), {
    type: 'line',
    data: {
      labels,
      datasets: [
        {
          label: 'Total Account Value',
          data: accountValues,
          borderColor: '#10b981',
          backgroundColor: 'rgba(16, 185, 129, 0.12)',
          borderWidth: 2,
          pointRadius: filtered.length > 45 ? 0 : 2.5,
          tension: 0.25,
          fill: true,
        },
        {
          label: 'Net Capital Deployed',
          data: netCapitals,
          borderColor: '#64748b',
          borderDash: [5, 5],
          borderWidth: 1.75,
          pointRadius: 0,
          tension: 0.1,
          fill: false,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: {
          position: 'top',
          align: 'end',
          labels: { color: tickColor, boxWidth: 12, usePointStyle: true },
        },
        tooltip: {
          callbacks: {
            label: (ctx) => `${ctx.dataset.label}: ${formatINR(ctx.parsed.y)}`,
          },
        },
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: { color: tickColor, maxTicksLimit: 7 },
        },
        y: {
          grid: { color: gridColor },
          ticks: {
            color: tickColor,
            callback: (val) => {
              if (Math.abs(val) >= 100000) return `₹${(val / 100000).toFixed(1)}L`;
              if (Math.abs(val) >= 1000) return `₹${(val / 1000).toFixed(0)}k`;
              return `₹${val}`;
            },
          },
        },
      },
    },
  });
}

/**
 * Render the Portfolio View into `container`.
 * @param {HTMLElement} container
 * @param {Object} params
 */
export function renderPortfolioView(
  container,
  {
    portfolio,
    snapshots,
    priceCache,
    onRiskSave,
    onOpenCapitalModal,
    onAddTrade,
    onEditHolding,
    onOpenPriceAlert,
    onViewHoldingHistory,
  }
) {
  const { holdings, kpis } = portfolio;
  const sortedHoldings = sortHoldings(holdings);

  const hasBreaches = kpis.breachedPositionsCount > 0;
  const riskCardBorder = hasBreaches
    ? 'border-rose-300 dark:border-rose-800 bg-rose-50/40 dark:bg-rose-950/20'
    : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900';

  const sortIcon = (key) => {
    if (currentSort.key !== key) return '<span class="opacity-30 ml-1">↕</span>';
    return currentSort.dir === 'asc'
      ? '<span class="ml-1 text-emerald-600 dark:text-emerald-400">↑</span>'
      : '<span class="ml-1 text-emerald-600 dark:text-emerald-400">↓</span>';
  };

  container.innerHTML = `
    <!-- KPI Summary Grid -->
    <section class="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4 mb-4 sm:mb-6">
      <!-- Prominent Active Risk Card -->
      <div class="col-span-2 lg:col-span-1 rounded-xl border ${riskCardBorder} p-3 sm:p-4 shadow-sm">
        <div class="flex items-center justify-between gap-2 mb-0.5 sm:mb-1">
          <span class="text-[10px] sm:text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Current Open Risk</span>
          ${
            hasBreaches
              ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] sm:text-[11px] font-semibold bg-rose-100 text-rose-700 dark:bg-rose-900/60 dark:text-rose-200">
                   ⚠ ${kpis.breachedPositionsCount} &gt; 1.2% cap
                 </span>`
              : `<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] sm:text-[11px] font-medium bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300">
                   Within 1.2% cap
                 </span>`
          }
        </div>
        <div class="text-lg sm:text-2xl font-bold tabular-nums ${
          hasBreaches ? 'text-rose-600 dark:text-rose-400' : 'text-slate-900 dark:text-white'
        }">${formatINR(kpis.totalPortfolioRisk)}</div>
        <div class="mt-0.5 sm:mt-1 text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 tabular-nums">
          ${kpis.totalPortfolioRiskPct.toFixed(2)}% of ${formatINR(kpis.totalAccountValue)}
        </div>
        <div class="mt-0.5 text-[10px] sm:text-[11px] text-slate-400 dark:text-slate-500 tabular-nums">
          1.2% per-stock cap: ${formatINR(kpis.maxAllowedRiskPerStock)}
        </div>
      </div>

      <!-- Total Account Value -->
      <div class="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 sm:p-4 shadow-sm">
        <div class="flex items-center justify-between gap-1 mb-0.5 sm:mb-1">
          <span class="text-[10px] sm:text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Account Value</span>
          <span class="text-[10px] sm:text-xs font-semibold tabular-nums px-1.5 py-0.5 rounded ${
            kpis.accountGrowthPct >= 0
              ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
              : 'bg-rose-50 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300'
          }">${formatPct(kpis.accountGrowthPct)}</span>
        </div>
        <div class="text-base sm:text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
          ${formatINR(kpis.totalAccountValue)}
        </div>
        <div class="mt-0.5 sm:mt-1 text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 tabular-nums">
          Net: ${formatINR(kpis.netCapital)}
        </div>
      </div>

      <!-- Holdings Value vs Invested -->
      <div class="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 sm:p-4 shadow-sm">
        <div class="text-[10px] sm:text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-0.5 sm:mb-1">Holdings Value</div>
        <div class="text-base sm:text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
          ${formatINR(kpis.totalCurrentValue)}
        </div>
        <div class="mt-0.5 sm:mt-1 text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 tabular-nums">
          Invested: ${formatINR(kpis.totalInvestedValue)}
        </div>
      </div>

      <!-- Unrealized P&L -->
      <div class="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 sm:p-4 shadow-sm">
        <div class="flex items-center justify-between gap-1 mb-0.5 sm:mb-1">
          <span class="text-[10px] sm:text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Unrealized P&amp;L</span>
          <span class="text-[10px] sm:text-xs font-semibold tabular-nums ${pnlColorClass(kpis.totalUnrealizedPnL)}">
            ${formatPct(kpis.totalUnrealizedPnLPct)}
          </span>
        </div>
        <div class="text-base sm:text-2xl font-bold tabular-nums ${pnlColorClass(kpis.totalUnrealizedPnL)}">
          ${formatINR(kpis.totalUnrealizedPnL)}
        </div>
        <div class="mt-0.5 sm:mt-1 text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 tabular-nums">
          ${holdings.length} open position${holdings.length === 1 ? '' : 's'}
        </div>
      </div>

      <!-- Day's P&L -->
      <div class="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 sm:p-4 shadow-sm">
        <div class="flex items-center justify-between gap-1 mb-0.5 sm:mb-1">
          <span class="text-[10px] sm:text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Day&apos;s P&amp;L</span>
          <span class="text-[10px] sm:text-xs font-semibold tabular-nums ${pnlColorClass(kpis.totalDaysPnL)}">
            ${formatPct(kpis.totalDaysPnLPct)}
          </span>
        </div>
        <div class="text-base sm:text-xl font-bold tabular-nums ${pnlColorClass(kpis.totalDaysPnL)}">
          ${formatINR(kpis.totalDaysPnL)}
        </div>
      </div>

      <!-- Realized P&L -->
      <div class="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 sm:p-4 shadow-sm">
        <div class="text-[10px] sm:text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-0.5 sm:mb-1">Realized P&amp;L</div>
        <div class="text-base sm:text-xl font-bold tabular-nums ${pnlColorClass(kpis.totalRealizedPnL)}">
          ${formatINR(kpis.totalRealizedPnL)}
        </div>
      </div>

      <!-- Available Cash -->
      <div class="col-span-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 sm:p-4 shadow-sm flex items-center justify-between gap-3">
        <div>
          <div class="text-[10px] sm:text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-0.5 sm:mb-1">Available Cash</div>
          <div class="text-base sm:text-xl font-bold tabular-nums text-slate-900 dark:text-white">
            ${formatINR(kpis.availableCash)}
          </div>
        </div>
        <button id="btn-quick-capital" type="button"
          class="px-2.5 sm:px-3 py-1.5 sm:py-2 rounded-lg text-[11px] sm:text-xs font-semibold bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition whitespace-nowrap">
          + Deposit / Withdraw
        </button>
      </div>
    </section>

    <!-- Account Growth Chart -->
    <section class="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 sm:p-5 shadow-sm mb-4 sm:mb-6">
      <div class="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div>
          <h2 class="text-sm font-semibold text-slate-900 dark:text-white">Account Growth</h2>
          <p class="text-xs text-slate-500 dark:text-slate-400">Total Account Value vs. Net Capital Deployed</p>
        </div>
        <div class="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-50 dark:bg-slate-800">
          ${['1M', '3M', '6M', '1Y', 'ALL']
            .map(
              (tf) => `
              <button type="button" data-timeframe="${tf}"
                class="tf-btn px-2.5 py-1 text-xs font-medium rounded-md transition ${
                  currentTimeframe === tf
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }">
                ${tf}
              </button>`
            )
            .join('')}
        </div>
      </div>
      ${
        snapshots && snapshots.length > 0
          ? `<div class="h-56 sm:h-64 w-full"><canvas id="account-growth-chart"></canvas></div>`
          : `<div class="h-40 flex flex-col items-center justify-center text-center text-xs text-slate-400 dark:text-slate-500 border border-dashed border-slate-200 dark:border-slate-800 rounded-lg p-4">
               <p class="font-medium text-slate-500 dark:text-slate-400">No daily snapshots yet</p>
               <p class="mt-1">The 3:45 PM IST GitHub Action will populate your daily equity curve automatically.</p>
             </div>`
      }
    </section>

    <!-- Open Holdings Section -->
    <section class="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm overflow-hidden">
      <div class="px-4 sm:px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 class="text-sm font-semibold text-slate-900 dark:text-white">Open Holdings (${holdings.length})</h2>
          <p class="text-xs text-slate-500 dark:text-slate-400">Click Qty to view entries &amp; exits · Enter Current SL (₹); positions with risk &gt; 1.2% are flagged red.</p>
        </div>
        <button id="btn-portfolio-add-trade" type="button"
          class="px-3.5 py-2 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white transition shadow-sm">
          + Add Trade
        </button>
      </div>

      ${
        sortedHoldings.length === 0
          ? `<div class="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
               No open holdings. Click <strong>+ Add Trade</strong> above to log a new position.
             </div>`
          : `
        <!-- Desktop Table (md and up) -->
        <div class="hidden md:block overflow-x-auto">
          <table class="w-full text-left border-collapse text-sm">
            <thead>
              <tr class="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/50 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                <th class="py-3 px-4 cursor-pointer select-none" data-sort="symbol">Symbol ${sortIcon('symbol')}</th>
                <th class="py-3 px-3 text-right cursor-pointer select-none" data-sort="openQty">Qty ${sortIcon('openQty')}</th>
                <th class="py-3 px-3 text-right cursor-pointer select-none" data-sort="avgBuyPrice">Avg Buy ${sortIcon('avgBuyPrice')}</th>
                <th class="py-3 px-3 text-right cursor-pointer select-none" data-sort="ltp">LTP ${sortIcon('ltp')}</th>
                <th class="py-3 px-3 text-right cursor-pointer select-none" data-sort="dayChangePct">Day % ${sortIcon('dayChangePct')}</th>
                <th class="py-3 px-3 text-right cursor-pointer select-none" data-sort="investedValue">Invested ${sortIcon('investedValue')}</th>
                <th class="py-3 px-3 text-right cursor-pointer select-none" data-sort="currentValue">Current ${sortIcon('currentValue')}</th>
                <th class="py-3 px-3 text-right cursor-pointer select-none" data-sort="unrealizedPnL">Unrealized P&amp;L ${sortIcon('unrealizedPnL')}</th>
                <th class="py-3 px-3 text-right">Current SL (₹)</th>
                <th class="py-3 px-3 text-right cursor-pointer select-none" data-sort="totalRisk">Total Risk ${sortIcon('totalRisk')}</th>
                <th class="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100 dark:divide-slate-800">
              ${sortedHoldings
                .map((h) => {
                  const riskCellClass = h.isRiskBreached
                    ? 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 font-semibold'
                    : 'text-slate-700 dark:text-slate-300';
                  const breachTooltip = h.isRiskBreached
                    ? `Exceeds 1.2% cap by ${formatINR(h.excessRisk)}`
                    : `Within 1.2% cap (${formatINR(kpis.maxAllowedRiskPerStock)})`;
                  const tvUrl = `https://www.tradingview.com/chart/?symbol=${encodeURIComponent(
                    `${h.exchange}:${h.symbol}`
                  )}`;
                  return `
                  <tr class="hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors">
                    <td class="py-3 px-4 font-semibold text-slate-900 dark:text-white">
                      <a href="${escapeHtml(tvUrl)}" target="_blank" rel="noopener noreferrer"
                         title="Open ${escapeHtml(h.symbol)} chart on TradingView"
                         class="group inline-flex items-center gap-1 hover:text-emerald-600 dark:hover:text-emerald-400 transition">
                        <span>${escapeHtml(h.symbol)}</span>
                        <span class="text-[11px] opacity-40 group-hover:opacity-100">↗</span>
                      </a>
                      <div class="text-[11px] font-normal text-slate-400">${escapeHtml(h.exchange)} · ${h.legs?.length || 0} leg${(h.legs?.length || 0) === 1 ? '' : 's'}</div>
                    </td>
                    <td class="py-3 px-3 text-right tabular-nums">
                      <button type="button" data-holding-symbol="${escapeHtml(h.symbol)}"
                        title="View entries & exits for ${escapeHtml(h.symbol)}"
                        class="qty-history-trigger font-medium underline decoration-dotted underline-offset-4 hover:text-emerald-600 dark:hover:text-emerald-400 transition cursor-pointer">
                        ${Number(h.openQty.toFixed(4))}
                      </button>
                    </td>
                    <td class="py-3 px-3 text-right tabular-nums">${formatINR(h.avgBuyPrice)}</td>
                    <td class="py-3 px-3 text-right tabular-nums font-medium">
                      ${formatINR(h.ltp)}
                      ${
                        !h.hasLivePrice
                          ? '<div class="text-[10px] text-amber-500 font-normal">Cached/Avg</div>'
                          : ''
                      }
                    </td>
                    <td class="py-3 px-3 text-right tabular-nums font-medium ${pnlColorClass(h.dayChangePct)}">
                      ${formatPct(h.dayChangePct)}
                    </td>
                    <td class="py-3 px-3 text-right tabular-nums">${formatINR(h.investedValue)}</td>
                    <td class="py-3 px-3 text-right tabular-nums font-medium">${formatINR(h.currentValue)}</td>
                    <td class="py-3 px-3 text-right tabular-nums ${pnlColorClass(h.unrealizedPnL)}">
                      <div class="font-semibold">${formatINR(h.unrealizedPnL)}</div>
                      <div class="text-[11px]">${formatPct(h.unrealizedPnLPct)}</div>
                    </td>
                    <td class="py-3 px-3 text-right">
                      <input type="number" step="0.05" min="0"
                        value="${h.currentSL ? h.currentSL : ''}"
                        placeholder="SL ₹"
                        data-risk-symbol="${escapeHtml(h.symbol)}"
                        data-risk-exchange="${escapeHtml(h.exchange)}"
                        data-prev-risk="${h.currentSL}"
                        aria-label="Current SL in INR for ${escapeHtml(h.symbol)}"
                        class="risk-input no-spinner w-24 text-right tabular-nums px-2 py-1 text-sm rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500" />
                    </td>
                    <td class="py-3 px-3 text-right tabular-nums ${riskCellClass}" title="${escapeHtml(breachTooltip)}">
                      <div class="inline-flex items-center justify-end gap-1">
                        ${h.isRiskBreached ? '<span aria-hidden="true">⚠</span>' : ''}
                        <span>${formatINR(h.totalRisk)}</span>
                      </div>
                      <div class="text-[11px] ${
                        h.isRiskBreached
                          ? 'text-rose-600 dark:text-rose-300'
                          : 'text-slate-400 dark:text-slate-500'
                      }">${h.riskPctOfAccount.toFixed(2)}%</div>
                    </td>
                    <td class="py-3 px-4 text-right whitespace-nowrap">
                      <div class="inline-flex items-center justify-end gap-1.5">
                        <button type="button" data-alert-holding="${escapeHtml(h.symbol)}"
                          title="${
                            h.hasPriceAlert
                              ? `Alert: LTP ${h.alertCondition === 'ABOVE' ? '>' : '<'} ${formatINR(h.alertPrice)}`
                              : 'Set Price Alert'
                          }"
                          aria-label="Price alert for ${escapeHtml(h.symbol)}"
                          class="btn-alert-holding p-1.5 rounded-md transition ${
                            h.hasPriceAlert
                              ? 'bg-amber-50 text-amber-500 ring-1 ring-amber-300 dark:bg-amber-950/60 dark:text-amber-400 dark:ring-amber-700 shadow-xs'
                              : 'bg-slate-100 text-slate-400 opacity-60 hover:opacity-100 dark:bg-slate-800 dark:text-slate-500'
                          }">
                          <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="${h.hasPriceAlert ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/>
                            <path d="M13.73 21a2 2 0 0 1-3.46 0"/>
                          </svg>
                        </button>
                        <button type="button" data-edit-holding="${escapeHtml(h.symbol)}"
                          class="btn-edit-holding px-2.5 py-1 rounded-md text-xs font-semibold bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition">
                          Edit
                        </button>
                      </div>
                    </td>
                  </tr>`;
                })
                .join('')}
            </tbody>
          </table>
        </div>

        <!-- Mobile Stacked Cards (below md) -->
        <div class="md:hidden divide-y divide-slate-100 dark:divide-slate-800">
          ${sortedHoldings
            .map((h) => {
              const riskBadgeClass = h.isRiskBreached
                ? 'bg-rose-100 text-rose-700 dark:bg-rose-900/60 dark:text-rose-200 font-semibold'
                : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300';
              const tvUrl = `https://www.tradingview.com/chart/?symbol=${encodeURIComponent(
                `${h.exchange}:${h.symbol}`
              )}`;
              return `
              <div class="p-3 space-y-2">
                <div class="flex items-start justify-between gap-2">
                  <div>
                    <div class="flex items-center gap-1.5">
                      <a href="${escapeHtml(tvUrl)}" target="_blank" rel="noopener noreferrer"
                         title="Open ${escapeHtml(h.symbol)} chart on TradingView"
                         class="inline-flex items-center gap-1 text-[13px] font-bold text-slate-900 dark:text-white hover:text-emerald-600 dark:hover:text-emerald-400 transition">
                        <span>${escapeHtml(h.symbol)}</span>
                        <span class="text-[10px] opacity-50">↗</span>
                      </a>
                      <span class="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500">${escapeHtml(h.exchange)}</span>
                    </div>
                    <div class="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
                      LTP: <span class="font-medium text-slate-800 dark:text-slate-200">${formatINR(h.ltp)}</span>
                      <span class="ml-1 ${pnlColorClass(h.dayChangePct)}">(${formatPct(h.dayChangePct)})</span>
                    </div>
                  </div>
                  <div class="flex items-start gap-1.5">
                    <div class="text-right tabular-nums ${pnlColorClass(h.unrealizedPnL)}">
                      <div class="font-bold text-[13px]">${formatINR(h.unrealizedPnL)}</div>
                      <div class="text-[11px]">${formatPct(h.unrealizedPnLPct)}</div>
                    </div>
                    <button type="button" data-alert-holding="${escapeHtml(h.symbol)}"
                      title="${
                        h.hasPriceAlert
                          ? `Alert: LTP ${h.alertCondition === 'ABOVE' ? '>' : '<'} ${formatINR(h.alertPrice)}`
                          : 'Set Price Alert'
                      }"
                      aria-label="Price alert for ${escapeHtml(h.symbol)}"
                      class="btn-alert-holding p-1.5 rounded-md transition ${
                        h.hasPriceAlert
                          ? 'bg-amber-50 text-amber-500 ring-1 ring-amber-300 dark:bg-amber-950/60 dark:text-amber-400 dark:ring-amber-700'
                          : 'bg-slate-100 text-slate-400 opacity-60 hover:opacity-100 dark:bg-slate-800 dark:text-slate-500'
                      }">
                      <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="${h.hasPriceAlert ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/>
                        <path d="M13.73 21a2 2 0 0 1-3.46 0"/>
                      </svg>
                    </button>
                    <button type="button" data-edit-holding="${escapeHtml(h.symbol)}"
                      class="btn-edit-holding px-2.5 py-1 rounded-md text-xs font-semibold bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-200">
                      Edit
                    </button>
                  </div>
                </div>

                <div class="grid grid-cols-3 gap-2 text-[11px] bg-slate-50 dark:bg-slate-800/50 rounded-lg p-2 tabular-nums">
                  <button type="button" data-holding-symbol="${escapeHtml(h.symbol)}"
                    title="View entries & exits for ${escapeHtml(h.symbol)}"
                    class="qty-history-trigger text-left cursor-pointer group">
                    <div class="text-slate-400">Qty</div>
                    <div class="font-semibold text-slate-800 dark:text-slate-200 underline decoration-dotted underline-offset-2 group-hover:text-emerald-600 dark:group-hover:text-emerald-400">${Number(h.openQty.toFixed(4))}</div>
                  </button>
                  <div>
                    <div class="text-slate-400">Avg Buy</div>
                    <div class="font-semibold text-slate-800 dark:text-slate-200">${formatINR(h.avgBuyPrice)}</div>
                  </div>
                  <div class="text-right">
                    <div class="text-slate-400">Current</div>
                    <div class="font-semibold text-slate-800 dark:text-slate-200">${formatINR(h.currentValue)}</div>
                  </div>
                </div>

                <!-- Dedicated Risk Strip -->
                <div class="flex items-center justify-between gap-2 pt-0.5">
                  <label class="flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-300">
                    <span class="font-medium whitespace-nowrap">SL ₹:</span>
                    <input type="number" step="0.05" min="0"
                      value="${h.currentSL ? h.currentSL : ''}"
                      placeholder="SL ₹"
                      data-risk-symbol="${escapeHtml(h.symbol)}"
                      data-risk-exchange="${escapeHtml(h.exchange)}"
                      data-prev-risk="${h.currentSL}"
                      class="risk-input no-spinner w-20 text-right tabular-nums px-2 py-1 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500" />
                  </label>
                  <div class="px-2 py-1 rounded-md text-[11px] tabular-nums ${riskBadgeClass}"
                       title="${
                         h.isRiskBreached
                           ? `Exceeds 1.2% cap by ${formatINR(h.excessRisk)}`
                           : 'Within 1.2% cap'
                       }">
                    ${h.isRiskBreached ? '⚠ ' : ''}${formatINR(h.totalRisk)} (${h.riskPctOfAccount.toFixed(2)}%)
                  </div>
                </div>
              </div>`;
            })
            .join('')}
        </div>`
      }
    </section>
  `;

  container.querySelector('#btn-quick-capital')?.addEventListener('click', () => {
    onOpenCapitalModal?.();
  });

  container.querySelector('#btn-portfolio-add-trade')?.addEventListener('click', () => {
    onAddTrade?.();
  });

  container.querySelectorAll('.tf-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      currentTimeframe = btn.dataset.timeframe;
      renderPortfolioView(container, {
        portfolio,
        snapshots,
        priceCache,
        onRiskSave,
        onOpenCapitalModal,
        onAddTrade,
        onEditHolding,
        onOpenPriceAlert,
        onViewHoldingHistory,
      });
    });
  });

  container.querySelectorAll('th[data-sort]').forEach((th) => {
    th.addEventListener('click', () => {
      const key = th.dataset.sort;
      if (currentSort.key === key) {
        currentSort.dir = currentSort.dir === 'asc' ? 'desc' : 'asc';
      } else {
        currentSort = { key, dir: key === 'symbol' ? 'asc' : 'desc' };
      }
      renderPortfolioView(container, {
        portfolio,
        snapshots,
        priceCache,
        onRiskSave,
        onOpenCapitalModal,
        onAddTrade,
        onEditHolding,
        onOpenPriceAlert,
        onViewHoldingHistory,
      });
    });
  });

  // Wire Qty click to open Entries/Exits popup
  container.querySelectorAll('.qty-history-trigger').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      onViewHoldingHistory?.(btn.dataset.holdingSymbol);
    });
  });

  // Wire Edit button on each holding
  container.querySelectorAll('.btn-edit-holding').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      onEditHolding?.(btn.dataset.editHolding);
    });
  });

  // Wire Alert button on each holding
  container.querySelectorAll('.btn-alert-holding').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      onOpenPriceAlert?.(btn.dataset.alertHolding);
    });
  });

  // Wire inline Risk in ₹ inputs
  container.querySelectorAll('.risk-input').forEach((input) => {
    const commit = () => {
      const symbol = input.dataset.riskSymbol;
      const exchange = input.dataset.riskExchange;
      const prev = Number(input.dataset.prevRisk) || 0;
      const next = Math.max(0, Number(input.value) || 0);
      if (Math.abs(next - prev) > 1e-6) {
        input.dataset.prevRisk = String(next);
        onRiskSave?.(symbol, exchange, next);
      }
    };

    input.addEventListener('click', (e) => e.stopPropagation());
    input.addEventListener('blur', commit);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        input.blur();
      }
    });
  });

  if (snapshots && snapshots.length > 0) {
    const canvas = container.querySelector('#account-growth-chart');
    renderGrowthChart(canvas, snapshots);
  }
}
