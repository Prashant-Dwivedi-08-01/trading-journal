import { formatINR, formatPct } from './calc.js';

let filterState = {
  search: '',
  dateFrom: '',
  dateTo: '',
};

let currentSort = { key: 'closeDate', dir: 'desc' };

function sortClosedTrades(trades) {
  const { key, dir } = currentSort;
  const mult = dir === 'asc' ? 1 : -1;
  return [...trades].sort((a, b) => {
    const va = a[key];
    const vb = b[key];
    if (typeof va === 'string' || typeof vb === 'string') {
      return String(va || '').localeCompare(String(vb || '')) * mult;
    }
    return ((Number(va) || 0) - (Number(vb) || 0)) * mult;
  });
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Render the Tradebook View (Closed Trades only) into `container`.
 */
export function renderTradebookView(
  container,
  { closedTrades, onViewClosedHistory, onDeleteClosedTrade, onOpenImport, onOpenCapital }
) {
  const filtered = sortClosedTrades(
    [...(closedTrades || [])].filter((t) => {
      if (filterState.search) {
        const q = filterState.search.trim().toUpperCase();
        if (!t.symbol.includes(q)) return false;
      }
      if (filterState.dateFrom && (t.closeDate || '') < filterState.dateFrom) return false;
      if (filterState.dateTo && (t.closeDate || '') > filterState.dateTo) return false;
      return true;
    })
  );

  const sortIcon = (key) => {
    if (currentSort.key !== key) return '<span class="opacity-30 ml-1">↕</span>';
    return currentSort.dir === 'asc'
      ? '<span class="ml-1 text-emerald-600 dark:text-emerald-400">↑</span>'
      : '<span class="ml-1 text-emerald-600 dark:text-emerald-400">↓</span>';
  };

  container.innerHTML = `
    <!-- Action & Filter Toolbar -->
    <section class="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm mb-5 space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex flex-wrap items-center gap-2">
          <button id="btn-tb-import" type="button"
            class="px-3.5 py-2 rounded-lg text-xs font-semibold bg-slate-900 hover:bg-slate-800 dark:bg-emerald-600 dark:hover:bg-emerald-700 text-white transition shadow-sm">
            Import Zerodha Tradebook
          </button>
          <button id="btn-tb-capital" type="button"
            class="px-3.5 py-2 rounded-lg text-xs font-semibold border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 transition">
            Capital Ledger
          </button>
        </div>
        <span class="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
          ${filtered.length} closed trade${filtered.length === 1 ? '' : 's'}
        </span>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
        <input id="tb-search" type="search" placeholder="Search symbol (e.g. ASKAUTOLTD)"
          value="${escapeHtml(filterState.search)}"
          class="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500" />
        <input id="tb-from" type="date" aria-label="Close date from"
          value="${escapeHtml(filterState.dateFrom)}"
          class="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500" />
        <input id="tb-to" type="date" aria-label="Close date to"
          value="${escapeHtml(filterState.dateTo)}"
          class="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500" />
      </div>
    </section>

    <!-- Closed Trades History -->
    <section class="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm overflow-hidden">
      ${
        filtered.length === 0
          ? `<div class="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
               No closed trades yet. A position appears here once all quantities are sold or imported via Zerodha Tradebook.
             </div>`
          : `
        <!-- Desktop Table -->
        <div class="hidden md:block overflow-x-auto">
          <table class="w-full text-left border-collapse text-sm">
            <thead>
              <tr class="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/50 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                <th class="py-3 px-4 cursor-pointer select-none" data-sort="symbol">Symbol ${sortIcon('symbol')}</th>
                <th class="py-3 px-3">First Entry Date</th>
                <th class="py-3 px-3">Trade Close Date</th>
                <th class="py-3 px-3 text-right">Qty</th>
                <th class="py-3 px-3 text-right">Average Buy</th>
                <th class="py-3 px-3 text-right">Average Sold</th>
                <th class="py-3 px-3 text-right cursor-pointer select-none" data-sort="totalValue">Total Value ${sortIcon('totalValue')}</th>
                <th class="py-3 px-3 text-right cursor-pointer select-none" data-sort="realizedPnL">P&amp;L ${sortIcon('realizedPnL')}</th>
                <th class="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100 dark:divide-slate-800">
              ${filtered
                .map((t) => {
                  const pnlClass =
                    t.realizedPnL >= 0
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-rose-600 dark:text-rose-400';

                  return `
                  <tr data-closed-symbol="${escapeHtml(t.symbol)}"
                      class="closed-row cursor-pointer hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors">
                    <td class="py-3 px-4 font-semibold text-slate-900 dark:text-white">
                      <div>${escapeHtml(t.symbol)}</div>
                      <div class="text-[11px] font-normal text-slate-400">${t.legs?.length || 0} leg${(t.legs?.length || 0) === 1 ? '' : 's'}</div>
                    </td>
                    <td class="py-3 px-3 tabular-nums text-xs text-slate-600 dark:text-slate-300">${escapeHtml(t.firstEntryDate || '—')}</td>
                    <td class="py-3 px-3 tabular-nums text-xs text-slate-600 dark:text-slate-300">${escapeHtml(t.closeDate || '—')}</td>
                    <td class="py-3 px-3 text-right tabular-nums">${Number(t.qty.toFixed(4))}</td>
                    <td class="py-3 px-3 text-right tabular-nums">${formatINR(t.avgBuyPrice)}</td>
                    <td class="py-3 px-3 text-right tabular-nums">${formatINR(t.avgSellPrice)}</td>
                    <td class="py-3 px-3 text-right tabular-nums font-medium">${formatINR(t.totalValue)}</td>
                    <td class="py-3 px-3 text-right tabular-nums ${pnlClass}">
                      <div class="font-semibold">${formatINR(t.realizedPnL)}</div>
                      <div class="text-[11px]">${formatPct(t.realizedPnLPct)}</div>
                    </td>
                    <td class="py-3 px-4 text-right whitespace-nowrap">
                      <button type="button" data-view-closed="${escapeHtml(t.symbol)}"
                        class="btn-view-closed text-xs font-medium text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white mr-2">
                        Details
                      </button>
                      <button type="button" data-delete-closed="${escapeHtml(t.symbol)}"
                        class="btn-del-closed text-xs font-medium text-rose-600 hover:text-rose-700 dark:text-rose-400">
                        Delete
                      </button>
                    </td>
                  </tr>`;
                })
                .join('')}
            </tbody>
          </table>
        </div>

        <!-- Mobile Cards -->
        <div class="md:hidden divide-y divide-slate-100 dark:divide-slate-800">
          ${filtered
            .map((t) => {
              const pnlClass =
                t.realizedPnL >= 0
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-rose-600 dark:text-rose-400';
              return `
              <div data-closed-symbol="${escapeHtml(t.symbol)}" class="closed-row p-3 space-y-2 cursor-pointer">
                <div class="flex items-start justify-between gap-2">
                  <div>
                    <div class="text-[13px] font-bold text-slate-900 dark:text-white">${escapeHtml(t.symbol)}</div>
                    <div class="text-[11px] text-slate-400 tabular-nums">
                      ${escapeHtml(t.firstEntryDate)} → ${escapeHtml(t.closeDate)}
                    </div>
                  </div>
                  <div class="text-right tabular-nums ${pnlClass}">
                    <div class="font-bold text-[13px]">${formatINR(t.realizedPnL)}</div>
                    <div class="text-[11px]">${formatPct(t.realizedPnLPct)}</div>
                  </div>
                </div>
                <div class="grid grid-cols-3 gap-2 text-[11px] bg-slate-50 dark:bg-slate-800/50 rounded-lg p-2 tabular-nums">
                  <div>
                    <div class="text-slate-400">Qty</div>
                    <div class="font-semibold text-slate-800 dark:text-slate-200">${Number(t.qty.toFixed(4))}</div>
                  </div>
                  <div>
                    <div class="text-slate-400">Avg Buy</div>
                    <div class="font-semibold text-slate-800 dark:text-slate-200">${formatINR(t.avgBuyPrice)}</div>
                  </div>
                  <div class="text-right">
                    <div class="text-slate-400">Avg Sold</div>
                    <div class="font-semibold text-slate-800 dark:text-slate-200">${formatINR(t.avgSellPrice)}</div>
                  </div>
                </div>
                <div class="flex items-center justify-between text-xs pt-1">
                  <span class="text-slate-500 tabular-nums">Total Value: <strong class="text-slate-800 dark:text-slate-200">${formatINR(t.totalValue)}</strong></span>
                  <div class="flex gap-2">
                    <button type="button" data-view-closed="${escapeHtml(t.symbol)}"
                      class="btn-view-closed px-2.5 py-1 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-medium">
                      Details
                    </button>
                    <button type="button" data-delete-closed="${escapeHtml(t.symbol)}"
                      class="btn-del-closed px-2.5 py-1 rounded bg-rose-50 dark:bg-rose-900/30 text-rose-600 dark:text-rose-300 font-medium">
                      Delete
                    </button>
                  </div>
                </div>
              </div>`;
            })
            .join('')}
        </div>`
      }
    </section>
  `;

  container.querySelector('#btn-tb-import')?.addEventListener('click', () => onOpenImport?.());
  container.querySelector('#btn-tb-capital')?.addEventListener('click', () => onOpenCapital?.());

  const rerender = () =>
    renderTradebookView(container, {
      closedTrades,
      onViewClosedHistory,
      onDeleteClosedTrade,
      onOpenImport,
      onOpenCapital,
    });

  const searchInput = container.querySelector('#tb-search');
  searchInput?.addEventListener('input', (e) => {
    filterState.search = e.target.value;
    rerender();
    const nextInput = container.querySelector('#tb-search');
    if (nextInput) {
      nextInput.focus();
      nextInput.setSelectionRange(nextInput.value.length, nextInput.value.length);
    }
  });

  container.querySelector('#tb-from')?.addEventListener('change', (e) => {
    filterState.dateFrom = e.target.value;
    rerender();
  });
  container.querySelector('#tb-to')?.addEventListener('change', (e) => {
    filterState.dateTo = e.target.value;
    rerender();
  });

  container.querySelectorAll('th[data-sort]').forEach((th) => {
    th.addEventListener('click', () => {
      const key = th.dataset.sort;
      if (currentSort.key === key) {
        currentSort.dir = currentSort.dir === 'asc' ? 'desc' : 'asc';
      } else {
        currentSort = { key, dir: key === 'symbol' ? 'asc' : 'desc' };
      }
      rerender();
    });
  });

  container.querySelectorAll('.closed-row').forEach((row) => {
    row.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      onViewClosedHistory?.(row.dataset.closedSymbol);
    });
  });

  container.querySelectorAll('.btn-view-closed').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      onViewClosedHistory?.(btn.dataset.viewClosed);
    });
  });

  container.querySelectorAll('.btn-del-closed').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      onDeleteClosedTrade?.(btn.dataset.deleteClosed);
    });
  });
}
