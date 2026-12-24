import { formatINR, formatPct } from './calc.js';

let filterState = {
  search: '',
  type: 'ALL',
  dateFrom: '',
  dateTo: '',
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function sourceLabel(source) {
  if (source === 'ZERODHA_TRADEBOOK') return 'Zerodha';
  if (source === 'ZERODHA_HOLDINGS') return 'Holdings';
  return 'Manual';
}

/**
 * Render the Tradebook View into `container`.
 */
export function renderTradebookView(
  container,
  { annotatedTrades, onAddTrade, onEditTrade, onDeleteTrade, onOpenImport, onOpenCapital }
) {
  // Show newest trades first
  const filtered = [...annotatedTrades]
    .sort((a, b) => {
      if (a.trade_date !== b.trade_date) return b.trade_date.localeCompare(a.trade_date);
      return String(b.created_at || '').localeCompare(String(a.created_at || ''));
    })
    .filter((t) => {
      if (filterState.search) {
        const q = filterState.search.trim().toUpperCase();
        if (!t.symbol.includes(q)) return false;
      }
      if (filterState.type !== 'ALL' && t.trade_type !== filterState.type) {
        return false;
      }
      if (filterState.dateFrom && t.trade_date < filterState.dateFrom) return false;
      if (filterState.dateTo && t.trade_date > filterState.dateTo) return false;
      return true;
    });

  container.innerHTML = `
    <!-- Action & Filter Toolbar -->
    <section class="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm mb-5 space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex flex-wrap items-center gap-2">
          <button id="btn-tb-add-trade" type="button"
            class="px-3.5 py-2 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white transition shadow-sm">
            + Add Trade
          </button>
          <button id="btn-tb-import" type="button"
            class="px-3.5 py-2 rounded-lg text-xs font-semibold bg-slate-900 hover:bg-slate-800 dark:bg-slate-700 dark:hover:bg-slate-600 text-white transition shadow-sm">
            Import Zerodha
          </button>
          <button id="btn-tb-capital" type="button"
            class="px-3.5 py-2 rounded-lg text-xs font-semibold border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 transition">
            Capital Ledger
          </button>
        </div>
        <span class="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
          Showing ${filtered.length} of ${annotatedTrades.length} trades
        </span>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-4 gap-2.5 pt-1">
        <input id="tb-search" type="search" placeholder="Search symbol (e.g. RELIANCE)"
          value="${escapeHtml(filterState.search)}"
          class="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500" />
        <select id="tb-type"
          class="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500">
          <option value="ALL" ${filterState.type === 'ALL' ? 'selected' : ''}>All Types</option>
          <option value="BUY" ${filterState.type === 'BUY' ? 'selected' : ''}>BUY only</option>
          <option value="SELL" ${filterState.type === 'SELL' ? 'selected' : ''}>SELL only</option>
        </select>
        <input id="tb-from" type="date" aria-label="From date"
          value="${escapeHtml(filterState.dateFrom)}"
          class="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500" />
        <input id="tb-to" type="date" aria-label="To date"
          value="${escapeHtml(filterState.dateTo)}"
          class="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500" />
      </div>
    </section>

    <!-- Trade History List -->
    <section class="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm overflow-hidden">
      ${
        filtered.length === 0
          ? `<div class="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
               No trades match your filters.
             </div>`
          : `
        <!-- Desktop Table -->
        <div class="hidden md:block overflow-x-auto">
          <table class="w-full text-left border-collapse text-sm">
            <thead>
              <tr class="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/50 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                <th class="py-3 px-4">Date</th>
                <th class="py-3 px-3">Symbol</th>
                <th class="py-3 px-3">Type</th>
                <th class="py-3 px-3 text-right">Qty</th>
                <th class="py-3 px-3 text-right">Price</th>
                <th class="py-3 px-3 text-right">Fees</th>
                <th class="py-3 px-3 text-right">Total Value</th>
                <th class="py-3 px-3 text-right">Realized P&amp;L</th>
                <th class="py-3 px-3">Source</th>
                <th class="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100 dark:divide-slate-800">
              ${filtered
                .map((t) => {
                  const totalVal = t.quantity * t.price;
                  const typePill =
                    t.trade_type === 'BUY'
                      ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
                      : 'bg-rose-50 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300';
                  const pnlHtml =
                    t.trade_type === 'SELL' && t.realizedPnL !== null
                      ? `<span class="font-semibold ${
                          t.realizedPnL >= 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }">${formatINR(t.realizedPnL)}</span>
                         <div class="text-[11px] text-slate-400">${formatPct(t.realizedPnLPct ?? 0)}</div>`
                      : '<span class="text-slate-400">—</span>';

                  return `
                  <tr class="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                    <td class="py-3 px-4 tabular-nums text-xs text-slate-600 dark:text-slate-300">${escapeHtml(t.trade_date)}</td>
                    <td class="py-3 px-3 font-semibold text-slate-900 dark:text-white">
                      ${escapeHtml(t.symbol)}
                      <span class="text-[10px] font-normal text-slate-400 ml-1">${escapeHtml(t.exchange)}</span>
                      ${
                        t.notes
                          ? `<div class="text-[11px] font-normal text-slate-400 truncate max-w-[180px]" title="${escapeHtml(t.notes)}">${escapeHtml(t.notes)}</div>`
                          : ''
                      }
                    </td>
                    <td class="py-3 px-3">
                      <span class="px-2 py-0.5 rounded text-[11px] font-semibold ${typePill}">${t.trade_type}</span>
                    </td>
                    <td class="py-3 px-3 text-right tabular-nums">${Number(t.quantity.toFixed(4))}</td>
                    <td class="py-3 px-3 text-right tabular-nums">${formatINR(t.price)}</td>
                    <td class="py-3 px-3 text-right tabular-nums text-slate-500">${formatINR(t.fees)}</td>
                    <td class="py-3 px-3 text-right tabular-nums font-medium">${formatINR(totalVal)}</td>
                    <td class="py-3 px-3 text-right tabular-nums">${pnlHtml}</td>
                    <td class="py-3 px-3 text-xs text-slate-500 dark:text-slate-400">${sourceLabel(t.source)}</td>
                    <td class="py-3 px-4 text-right whitespace-nowrap">
                      <button type="button" data-edit-id="${escapeHtml(t.id)}"
                        class="btn-edit-trade text-xs font-medium text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white mr-2">
                        Edit
                      </button>
                      <button type="button" data-delete-id="${escapeHtml(t.id)}"
                        class="btn-del-trade text-xs font-medium text-rose-600 hover:text-rose-700 dark:text-rose-400">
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
              const totalVal = t.quantity * t.price;
              const typePill =
                t.trade_type === 'BUY'
                  ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
                  : 'bg-rose-50 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300';
              return `
              <details class="group p-4">
                <summary class="list-none cursor-pointer">
                  <div class="flex items-center justify-between gap-2">
                    <div class="flex items-center gap-2">
                      <span class="px-1.5 py-0.5 rounded text-[10px] font-bold ${typePill}">${t.trade_type}</span>
                      <span class="font-bold text-slate-900 dark:text-white">${escapeHtml(t.symbol)}</span>
                      <span class="text-xs text-slate-400 tabular-nums">${escapeHtml(t.trade_date)}</span>
                    </div>
                    <div class="text-right tabular-nums">
                      <div class="text-sm font-semibold text-slate-900 dark:text-white">${formatINR(totalVal)}</div>
                      <div class="text-[11px] text-slate-500">${Number(t.quantity.toFixed(4))} × ${formatINR(t.price)}</div>
                    </div>
                  </div>
                  ${
                    t.trade_type === 'SELL' && t.realizedPnL !== null
                      ? `<div class="mt-1 text-xs tabular-nums ${
                          t.realizedPnL >= 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }">Realized P&amp;L: <span class="font-semibold">${formatINR(t.realizedPnL)} (${formatPct(t.realizedPnLPct ?? 0)})</span></div>`
                      : ''
                  }
                </summary>
                <div class="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 space-y-2">
                  <div class="flex justify-between">
                    <span>Exchange: ${escapeHtml(t.exchange)} · Source: ${sourceLabel(t.source)}</span>
                    <span class="tabular-nums">Fees: ${formatINR(t.fees)}</span>
                  </div>
                  ${t.notes ? `<p class="text-slate-600 dark:text-slate-300">${escapeHtml(t.notes)}</p>` : ''}
                  <div class="flex justify-end gap-3 pt-1">
                    <button type="button" data-edit-id="${escapeHtml(t.id)}"
                      class="btn-edit-trade px-2.5 py-1 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-medium">
                      Edit
                    </button>
                    <button type="button" data-delete-id="${escapeHtml(t.id)}"
                      class="btn-del-trade px-2.5 py-1 rounded bg-rose-50 dark:bg-rose-900/30 text-rose-600 dark:text-rose-300 font-medium">
                      Delete
                    </button>
                  </div>
                </div>
              </details>`;
            })
            .join('')}
        </div>`
      }
    </section>
  `;

  // Wire toolbar actions
  container.querySelector('#btn-tb-add-trade')?.addEventListener('click', () => onAddTrade?.());
  container.querySelector('#btn-tb-import')?.addEventListener('click', () => onOpenImport?.());
  container.querySelector('#btn-tb-capital')?.addEventListener('click', () => onOpenCapital?.());

  // Wire filters
  const rerender = () =>
    renderTradebookView(container, {
      annotatedTrades,
      onAddTrade,
      onEditTrade,
      onDeleteTrade,
      onOpenImport,
      onOpenCapital,
    });

  const searchInput = container.querySelector('#tb-search');
  searchInput?.addEventListener('input', (e) => {
    filterState.search = e.target.value;
    rerender();
    // Restore focus at end of input
    const nextInput = container.querySelector('#tb-search');
    if (nextInput) {
      nextInput.focus();
      nextInput.setSelectionRange(nextInput.value.length, nextInput.value.length);
    }
  });

  container.querySelector('#tb-type')?.addEventListener('change', (e) => {
    filterState.type = e.target.value;
    rerender();
  });
  container.querySelector('#tb-from')?.addEventListener('change', (e) => {
    filterState.dateFrom = e.target.value;
    rerender();
  });
  container.querySelector('#tb-to')?.addEventListener('change', (e) => {
    filterState.dateTo = e.target.value;
    rerender();
  });

  // Wire edit/delete
  container.querySelectorAll('.btn-edit-trade').forEach((btn) => {
    btn.addEventListener('click', () => onEditTrade?.(btn.dataset.editId));
  });
  container.querySelectorAll('.btn-del-trade').forEach((btn) => {
    btn.addEventListener('click', () => onDeleteTrade?.(btn.dataset.deleteId));
  });
}
