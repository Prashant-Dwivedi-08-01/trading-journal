import { calculatePortfolio, estimateDeliveryFees, formatINR, formatPct, normalizeSymbol } from './calc.js';
import { getCurrentUser, signIn, signOut, onAuthChange } from './auth.js';
import {
  fetchAllUserData,
  saveTrade,
  deleteTrade,
  deleteTradesForSymbol,
  importTradesBatch,
  addCapitalEntry,
  deleteCapitalEntry,
  upsertPositionRisk,
  upsertPriceAlert,
  refreshPricesIfNeeded,
  addFollowUpNote,
  deleteFollowUpNote,
} from './api.js';
import { parseZerodhaFile } from './importer.js';
import { renderPortfolioView } from './ui-portfolio.js';
import { renderTradebookView } from './ui-tradebook.js';

const state = {
  user: null,
  activeTab: 'portfolio', // 'portfolio' | 'tradebook'
  trades: [],
  capitalLedger: [],
  priceCache: [],
  snapshots: [],
  positionRisk: [],
  notes: [],
  portfolio: null,
  lastPriceRefresh: null,
  pendingImport: null,
  editingHoldingQty: 0,
  feesManuallyEdited: false,
};

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showToast(message, isError = false) {
  const toast = $('toast');
  if (!toast) return;
  toast.textContent = message;
  toast.className = `fixed bottom-20 md:bottom-6 right-4 z-50 px-4 py-2.5 rounded-lg text-xs font-semibold shadow-lg transition-opacity duration-200 ${
    isError
      ? 'bg-rose-600 text-white'
      : 'bg-slate-900 dark:bg-emerald-600 text-white'
  }`;
  toast.classList.remove('hidden', 'opacity-0');
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => {
    toast.classList.add('hidden');
  }, 3200);
}

function initTheme() {
  const saved = localStorage.getItem('tj_theme');
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const isDark = saved ? saved === 'dark' : prefersDark;
  document.documentElement.classList.toggle('dark', isDark);
}

function toggleTheme() {
  const isDark = document.documentElement.classList.toggle('dark');
  localStorage.setItem('tj_theme', isDark ? 'dark' : 'light');
  if (state.portfolio && state.activeTab === 'portfolio') {
    renderActiveView();
  }
}

function recomputePortfolio() {
  state.portfolio = calculatePortfolio({
    trades: state.trades,
    capitalLedger: state.capitalLedger,
    priceCache: state.priceCache,
    positionRisk: state.positionRisk,
  });
}

function renderHeaderIndices() {
  const priceMap = new Map((state.priceCache || []).map((p) => [p.symbol, p]));
  const items = [
    {
      label: 'NIFTY',
      quote: priceMap.get('^NSEI'),
      tvUrl: 'https://www.tradingview.com/chart/?symbol=NSE%3ANIFTY',
    },
    {
      label: 'BANKNIFTY',
      quote: priceMap.get('^NSEBANK'),
      tvUrl: 'https://www.tradingview.com/chart/?symbol=NSE%3ABANKNIFTY',
    },
  ];

  const renderMinimalLink = ({ label, quote, tvUrl }, compactMobile = false) => {
    const hasQuote = Boolean(quote && Number.isFinite(Number(quote.ltp)));
    const ltp = hasQuote
      ? new Intl.NumberFormat('en-IN', {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        }).format(Number(quote.ltp))
      : '—';
    const chgPct = hasQuote ? Number(quote.day_change_pct) || 0 : 0;
    const isUp = chgPct >= 0;
    const tone = !hasQuote
      ? 'text-slate-400'
      : isUp
      ? 'text-emerald-600 dark:text-emerald-400'
      : 'text-rose-600 dark:text-rose-400';

    const trendSvg = isUp
      ? `<svg class="w-3.5 h-3.5 shrink-0 ${tone}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/></svg>`
      : `<svg class="w-3.5 h-3.5 shrink-0 ${tone}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="22 17 13.5 8.5 8.5 13.5 2 7"/><polyline points="16 17 22 17 22 11"/></svg>`;

    if (compactMobile) {
      return `
        <a href="${tvUrl}" target="_blank" rel="noopener noreferrer"
           class="flex items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs tabular-nums">
          <span class="flex items-center gap-1 font-semibold text-slate-700 dark:text-slate-200">${trendSvg}${label}</span>
          <span class="font-bold text-slate-900 dark:text-white">${ltp} <span class="font-medium ${tone}">${hasQuote ? formatPct(chgPct) : ''}</span></span>
        </a>`;
    }

    return `
      <a href="${tvUrl}" target="_blank" rel="noopener noreferrer"
         title="Open ${label} chart on TradingView"
         class="inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-xs tabular-nums hover:bg-slate-100 dark:hover:bg-slate-800 transition">
        ${trendSvg}
        <span class="font-semibold text-slate-600 dark:text-slate-300">${label}</span>
        <span class="font-bold text-slate-900 dark:text-white">${ltp}</span>
        ${hasQuote ? `<span class="font-medium ${tone}">(${formatPct(chgPct)})</span>` : ''}
      </a>`;
  };

  const desktopEl = $('header-indices');
  if (desktopEl) {
    desktopEl.innerHTML = items.map((item) => renderMinimalLink(item, false)).join('');
  }
  const mobileEl = $('mobile-indices');
  if (mobileEl) {
    mobileEl.innerHTML = items.map((item) => renderMinimalLink(item, true)).join('');
  }
}

function updateRefreshTimestampUI() {
  const label = state.lastPriceRefresh
    ? `Updated ${state.lastPriceRefresh.toLocaleTimeString('en-IN', {
        hour: '2-digit',
        minute: '2-digit',
      })}`
    : 'Prices';
  const desktopEl = $('price-timestamp');
  if (desktopEl) desktopEl.textContent = label;
}

function renderActiveView() {
  const portfolioEl = $('view-portfolio');
  const tradebookEl = $('view-tradebook');

  const isPortfolio = state.activeTab === 'portfolio';
  portfolioEl.classList.toggle('hidden', !isPortfolio);
  tradebookEl.classList.toggle('hidden', isPortfolio);

  document.querySelectorAll('[data-nav-tab]').forEach((btn) => {
    const active = btn.dataset.navTab === state.activeTab;
    if (btn.classList.contains('desktop-tab')) {
      btn.className = `desktop-tab px-3 py-1.5 rounded-lg text-sm font-medium transition ${
        active
          ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
          : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
      }`;
    } else {
      btn.className = `mobile-tab flex flex-col items-center justify-center py-2 text-[11px] font-medium ${
        active
          ? 'text-emerald-600 dark:text-emerald-400'
          : 'text-slate-500 dark:text-slate-400'
      }`;
    }
  });

  if (isPortfolio) {
    renderPortfolioView(portfolioEl, {
      portfolio: state.portfolio,
      snapshots: state.snapshots,
      priceCache: state.priceCache,
      onRiskSave: handleRiskSave,
      onOpenCapitalModal: openCapitalModal,
      onAddTrade: () => openTradeModal(null),
      onEditHolding: openEditHoldingModal,
      onOpenPriceAlert: openPriceAlertModal,
      onViewHoldingHistory: (symbol) => openHistoryModal(symbol, 'holding'),
    });
  } else {
    renderTradebookView(tradebookEl, {
      closedTrades: state.portfolio.closedTrades,
      onViewClosedHistory: (symbol) => openHistoryModal(symbol, 'closed'),
      onDeleteClosedTrade: handleDeleteClosedTrade,
      onOpenImport: openImportModal,
      onOpenCapital: openCapitalModal,
    });
  }
}

async function handleRiskSave(symbol, exchange, riskPerShare) {
  const idx = state.positionRisk.findIndex(
    (r) => normalizeSymbol(r.symbol) === symbol && r.exchange === exchange
  );
  const nextRow = {
    user_id: state.user.id,
    symbol,
    exchange,
    risk_per_share: riskPerShare,
    updated_at: new Date().toISOString(),
  };
  if (idx >= 0) {
    state.positionRisk[idx] = nextRow;
  } else {
    state.positionRisk.push(nextRow);
  }

  recomputePortfolio();
  renderHeaderIndices();
  renderActiveView();

  try {
    await upsertPositionRisk(state.user.id, symbol, exchange, riskPerShare);
    showToast(`Saved SL for ${symbol}`);
  } catch (err) {
    showToast(`Failed to save SL: ${err.message}`, true);
  }
}

async function loadDataAndRender({ forcePrices = false } = {}) {
  if (!state.user) return;
  try {
    const data = await fetchAllUserData(state.user.id);
    state.trades = data.trades;
    state.capitalLedger = data.capitalLedger;
    state.priceCache = data.priceCache;
    state.snapshots = data.snapshots;
    state.positionRisk = data.positionRisk;
    state.notes = data.notes || [];

    recomputePortfolio();
    renderHeaderIndices();
    updateNotesBadge();
    renderActiveView();

    const openTickers = state.portfolio.holdings.map((h) => h.ticker);
    const tickersToRefresh = ['^NSEI', '^NSEBANK', ...openTickers];
    const { updated, skipped } = await refreshPricesIfNeeded(
      tickersToRefresh,
      state.priceCache,
      forcePrices
    );
    if (!skipped && updated.length > 0) {
      const map = new Map(state.priceCache.map((p) => [p.symbol, p]));
      for (const row of updated) map.set(row.symbol, row);
      state.priceCache = [...map.values()];
      state.lastPriceRefresh = new Date();
      updateRefreshTimestampUI();
      recomputePortfolio();
      renderHeaderIndices();
      renderActiveView();
      if (forcePrices) showToast(`Refreshed ${updated.length} live prices`);
    } else if (forcePrices) {
      showToast('Prices are already up to date');
    }
  } catch (err) {
    console.error(err);
    showToast(err.message || 'Failed to load portfolio data', true);
  }
}

// --- Modal: Add / Edit Trade ---
function getNowTimeIST() {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date());
}

function updateSellAllButtonVisibility() {
  const btn = $('btn-sell-all');
  if (!btn) return;
  const isSell = $('trade-type').value === 'SELL';
  const avail = state.editingHoldingQty;
  if (isSell && avail > 0) {
    btn.textContent = `Sell All (${Number(avail.toFixed(4))})`;
    btn.classList.remove('hidden');
  } else {
    btn.classList.add('hidden');
  }
}

function openTradeModal(trade = null, presetHolding = null) {
  const modal = $('modal-trade');
  state.editingHoldingQty = presetHolding ? presetHolding.openQty : 0;
  state.feesManuallyEdited = Boolean(trade && Number(trade.fees) > 0);

  if (presetHolding) {
    $('trade-modal-title').textContent = `Update ${presetHolding.symbol} Position`;
    $('trade-edit-id').value = '';
    $('trade-symbol').value = presetHolding.symbol;
    $('trade-exchange').value = presetHolding.exchange || 'NSE';
    $('trade-type').value = 'BUY';
    $('trade-date').value = new Date().toISOString().slice(0, 10);
    $('trade-time').value = getNowTimeIST();
    $('trade-qty').value = '';
    $('trade-price').value = '';
    $('trade-fees').value = '0';
    $('trade-notes').value = '';
  } else {
    $('trade-modal-title').textContent = trade ? 'Edit Trade' : 'Add Trade';
    $('trade-edit-id').value = trade ? trade.id : '';
    $('trade-symbol').value = trade ? trade.symbol : '';
    $('trade-exchange').value = trade ? trade.exchange : 'NSE';
    $('trade-type').value = trade ? trade.trade_type : 'BUY';
    $('trade-date').value = trade ? trade.trade_date : new Date().toISOString().slice(0, 10);
    if (trade && trade.executed_at) {
      const dt = new Date(trade.executed_at);
      $('trade-time').value = !Number.isNaN(dt.getTime())
        ? new Intl.DateTimeFormat('en-GB', {
            timeZone: 'Asia/Kolkata',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          }).format(dt)
        : getNowTimeIST();
    } else {
      $('trade-time').value = getNowTimeIST();
    }
    $('trade-qty').value = trade ? trade.quantity : '';
    $('trade-price').value = trade ? trade.price : '';
    $('trade-fees').value = trade ? trade.fees : '0';
    $('trade-notes').value = trade?.notes || '';
  }

  updateSellAllButtonVisibility();
  updateTradeTotalPreview();
  modal.classList.remove('hidden');
  if (presetHolding) {
    $('trade-qty').focus();
  } else {
    $('trade-symbol').focus();
  }
}

function openEditHoldingModal(symbol) {
  const holding = state.portfolio?.holdings.find((h) => h.symbol === symbol);
  if (!holding) return;
  openTradeModal(null, holding);
}

function closeTradeModal() {
  $('modal-trade').classList.add('hidden');
  state.editingHoldingQty = 0;
}

function updateTradeTotalPreview() {
  const qty = Number($('trade-qty').value) || 0;
  const price = Number($('trade-price').value) || 0;
  $('trade-total-preview').textContent = formatINR(qty * price);

  if (!state.feesManuallyEdited) {
    const estimated = estimateDeliveryFees({
      tradeType: $('trade-type').value,
      exchange: $('trade-exchange').value,
      quantity: qty,
      price,
    });
    $('trade-fees').value = String(estimated);
  }
}

async function handleTradeSubmit(e) {
  e.preventDefault();
  const editId = $('trade-edit-id').value || null;
  const symbol = normalizeSymbol($('trade-symbol').value);
  const exchange = $('trade-exchange').value;
  const trade_type = $('trade-type').value;
  const trade_date = $('trade-date').value;
  const trade_time = $('trade-time').value;
  const quantity = Number($('trade-qty').value);
  const price = Number($('trade-price').value);
  const fees = Number($('trade-fees').value) || 0;
  const notes = $('trade-notes').value.trim();

  if (!symbol || !(quantity > 0) || !(price >= 0) || !trade_date) {
    showToast('Please fill all required trade fields.', true);
    return;
  }

  const executed_at = trade_time
    ? `${trade_date}T${trade_time}:00+05:30`
    : `${trade_date}T09:15:00+05:30`;

  try {
    await saveTrade(
      state.user.id,
      { symbol, exchange, trade_type, trade_date, executed_at, quantity, price, fees, notes },
      editId
    );
    closeTradeModal();
    showToast(editId ? 'Trade updated' : 'Trade saved');
    await loadDataAndRender();
  } catch (err) {
    showToast(err.message || 'Failed to save trade', true);
  }
}

async function handleDeleteClosedTrade(symbol) {
  if (
    !confirm(
      `Delete all entries & exits for closed trade ${symbol}? This will remove it from your Tradebook.`
    )
  ) {
    return;
  }
  try {
    await deleteTradesForSymbol(state.user.id, symbol);
    showToast(`Deleted closed trade ${symbol}`);
    await loadDataAndRender();
  } catch (err) {
    showToast(err.message || 'Failed to delete closed trade', true);
  }
}

// --- Modal 4: Position Entries & Exits History ---
function formatLegTimestamp(leg) {
  if (leg.executed_at) {
    const dt = new Date(leg.executed_at);
    if (!Number.isNaN(dt.getTime())) {
      return dt.toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: 'short',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      });
    }
  }
  return leg.trade_date || '—';
}

function openHistoryModal(symbol, mode = 'holding') {
  const item =
    mode === 'holding'
      ? state.portfolio?.holdings.find((h) => h.symbol === symbol)
      : state.portfolio?.closedTrades.find((c) => c.symbol === symbol);

  if (!item) return;

  $('history-modal-title').textContent = `${item.symbol} — Entries & Exits`;
  $('history-modal-subtitle').textContent =
    mode === 'holding'
      ? `Open Qty: ${Number(item.openQty.toFixed(4))} · Avg Buy: ${formatINR(item.avgBuyPrice)}`
      : `Closed Qty: ${Number(item.qty.toFixed(4))} · Avg Buy: ${formatINR(
          item.avgBuyPrice
        )} · Avg Sold: ${formatINR(item.avgSellPrice)}`;

  const legs = [...(item.legs || [])].reverse(); // newest first
  $('history-modal-body').innerHTML = `
    <table class="w-full text-left border-collapse text-xs">
      <thead class="bg-slate-50 dark:bg-slate-800 text-[11px] uppercase text-slate-500 sticky top-0">
        <tr>
          <th class="py-2 px-3">Date / Time</th>
          <th class="py-2 px-2">Type</th>
          <th class="py-2 px-2">Exch</th>
          <th class="py-2 px-2 text-right">Qty</th>
          <th class="py-2 px-2 text-right">Price</th>
          <th class="py-2 px-2 text-right">Value</th>
          <th class="py-2 px-3 text-right">Action</th>
        </tr>
      </thead>
      <tbody class="divide-y divide-slate-100 dark:divide-slate-800">
        ${legs
          .map((leg) => {
            const pill =
              leg.trade_type === 'BUY'
                ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
                : 'bg-rose-50 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300';
            return `
            <tr>
              <td class="py-2 px-3 tabular-nums text-slate-600 dark:text-slate-300">
                ${escapeHtml(formatLegTimestamp(leg))}
                ${
                  leg.notes
                    ? `<div class="text-[10px] text-slate-400 truncate max-w-[160px]">${escapeHtml(leg.notes)}</div>`
                    : ''
                }
              </td>
              <td class="py-2 px-2"><span class="px-1.5 py-0.5 rounded font-semibold text-[10px] ${pill}">${leg.trade_type}</span></td>
              <td class="py-2 px-2 text-slate-400">${escapeHtml(leg.exchange)}</td>
              <td class="py-2 px-2 text-right tabular-nums">${Number(leg.quantity.toFixed(4))}</td>
              <td class="py-2 px-2 text-right tabular-nums">${formatINR(leg.price)}</td>
              <td class="py-2 px-2 text-right tabular-nums font-medium">${formatINR(leg.quantity * leg.price)}</td>
              <td class="py-2 px-3 text-right whitespace-nowrap">
                <button type="button" data-edit-leg="${escapeHtml(leg.id)}"
                  class="btn-edit-leg text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white font-medium mr-2">Edit</button>
                <button type="button" data-del-leg="${escapeHtml(leg.id)}"
                  class="btn-del-leg text-rose-600 hover:text-rose-700 font-medium">Delete</button>
              </td>
            </tr>`;
          })
          .join('')}
      </tbody>
    </table>
  `;

  $('history-modal-body')
    .querySelectorAll('.btn-edit-leg')
    .forEach((btn) => {
      btn.addEventListener('click', () => {
        const legTrade = state.trades.find((t) => String(t.id) === String(btn.dataset.editLeg));
        if (!legTrade) return;
        closeHistoryModal();
        openTradeModal(legTrade);
      });
    });

  $('history-modal-body')
    .querySelectorAll('.btn-del-leg')
    .forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm('Delete this entry/exit leg?')) return;
        try {
          await deleteTrade(state.user.id, btn.dataset.delLeg);
          showToast('Entry deleted');
          await loadDataAndRender();
          // Re-open if symbol still has legs, else close
          const stillHolding = state.portfolio?.holdings.find((h) => h.symbol === symbol);
          const stillClosed = state.portfolio?.closedTrades.find((c) => c.symbol === symbol);
          if (stillHolding) openHistoryModal(symbol, 'holding');
          else if (stillClosed) openHistoryModal(symbol, 'closed');
          else closeHistoryModal();
        } catch (err) {
          showToast(err.message || 'Failed to delete entry', true);
        }
      });
    });

  $('modal-history').classList.remove('hidden');
}

function closeHistoryModal() {
  $('modal-history').classList.add('hidden');
}

// --- Modal 5: Follow-up Notes ---
function updateNotesBadge() {
  const badge = $('notes-badge');
  const btn = $('btn-notes');
  if (!badge || !btn) return;
  const count = state.notes.length;
  if (count > 0) {
    badge.textContent = count > 9 ? '9+' : String(count);
    badge.classList.remove('hidden');
    btn.classList.add('text-amber-600', 'dark:text-amber-400');
  } else {
    badge.classList.add('hidden');
    btn.classList.remove('text-amber-600', 'dark:text-amber-400');
  }
}

function renderNotesList() {
  const listEl = $('notes-list');
  if (!listEl) return;
  if (!state.notes.length) {
    listEl.innerHTML =
      '<div class="text-xs text-slate-400 text-center py-6">No pending follow-up notes. You are all caught up!</div>';
    return;
  }

  listEl.innerHTML = state.notes
    .map((n) => {
      const dt = n.created_at
        ? new Date(n.created_at).toLocaleString('en-IN', {
            timeZone: 'Asia/Kolkata',
            month: 'short',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
          })
        : '';
      return `
      <div class="flex items-start justify-between gap-3 py-2.5 border-b border-slate-100 dark:border-slate-800 last:border-0 text-xs">
        <div class="min-w-0">
          <p class="text-slate-800 dark:text-slate-100 leading-relaxed break-words">${escapeHtml(n.content)}</p>
          ${dt ? `<span class="text-[10px] text-slate-400 tabular-nums">${escapeHtml(dt)}</span>` : ''}
        </div>
        <button type="button" data-del-note="${escapeHtml(n.id)}"
          class="shrink-0 px-2 py-1 rounded bg-slate-100 hover:bg-emerald-50 hover:text-emerald-700 dark:bg-slate-800 dark:hover:bg-emerald-900/40 dark:hover:text-emerald-300 text-slate-600 dark:text-slate-300 font-medium transition">
          ✓ Done
        </button>
      </div>`;
    })
    .join('');

  listEl.querySelectorAll('[data-del-note]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await deleteFollowUpNote(state.user.id, btn.dataset.delNote);
        state.notes = state.notes.filter((n) => String(n.id) !== String(btn.dataset.delNote));
        updateNotesBadge();
        renderNotesList();
        showToast('Follow-up marked done');
      } catch (err) {
        showToast(err.message || 'Failed to remove note', true);
      }
    });
  });
}

function openNotesModal() {
  $('note-input').value = '';
  renderNotesList();
  $('modal-notes').classList.remove('hidden');
  $('note-input').focus();
}

function closeNotesModal() {
  $('modal-notes').classList.add('hidden');
}

async function handleNoteSubmit(e) {
  e.preventDefault();
  const content = $('note-input').value.trim();
  if (!content) return;
  try {
    const created = await addFollowUpNote(state.user.id, content);
    state.notes.push(created);
    $('note-input').value = '';
    updateNotesBadge();
    renderNotesList();
    showToast('Note added');
  } catch (err) {
    showToast(err.message || 'Failed to add note', true);
  }
}

// --- Modal 6: Price Alert ---
function openPriceAlertModal(symbol) {
  const holding = state.portfolio?.holdings.find((h) => h.symbol === symbol);
  if (!holding) return;

  $('alert-modal-title').textContent = `Price Alert — ${holding.symbol}`;
  $('alert-modal-subtitle').textContent = `Current LTP: ${formatINR(holding.ltp)}`;
  $('alert-symbol').value = holding.symbol;
  $('alert-exchange').value = holding.exchange || 'NSE';
  $('alert-condition').value = holding.alertCondition || 'ABOVE';
  $('alert-price').value = holding.alertPrice ? String(holding.alertPrice) : '';

  const delBtn = $('btn-delete-alert');
  if (holding.hasPriceAlert) {
    delBtn.classList.remove('hidden');
  } else {
    delBtn.classList.add('hidden');
  }

  $('modal-price-alert').classList.remove('hidden');
  $('alert-price').focus();
}

function closePriceAlertModal() {
  $('modal-price-alert').classList.add('hidden');
}

async function handlePriceAlertSubmit(e) {
  e.preventDefault();
  const symbol = $('alert-symbol').value;
  const exchange = $('alert-exchange').value;
  const alertCondition = $('alert-condition').value;
  const alertPrice = Number($('alert-price').value);
  if (!(alertPrice > 0)) {
    showToast('Enter a valid alert price.', true);
    return;
  }

  const holding = state.portfolio?.holdings.find((h) => h.symbol === symbol);
  const currentSL = holding?.currentSL || 0;

  try {
    const saved = await upsertPriceAlert(state.user.id, symbol, exchange, {
      alertPrice,
      alertCondition,
      currentSL,
    });
    const idx = state.positionRisk.findIndex((r) => normalizeSymbol(r.symbol) === symbol);
    if (idx >= 0) state.positionRisk[idx] = saved;
    else state.positionRisk.push(saved);

    recomputePortfolio();
    renderActiveView();
    closePriceAlertModal();
    showToast(`Price alert set for ${symbol}`);
  } catch (err) {
    showToast(err.message || 'Failed to save price alert', true);
  }
}

async function handleDeletePriceAlert() {
  const symbol = $('alert-symbol').value;
  const exchange = $('alert-exchange').value;
  const holding = state.portfolio?.holdings.find((h) => h.symbol === symbol);
  const currentSL = holding?.currentSL || 0;

  try {
    const saved = await upsertPriceAlert(state.user.id, symbol, exchange, {
      alertPrice: null,
      alertCondition: null,
      currentSL,
    });
    const idx = state.positionRisk.findIndex((r) => normalizeSymbol(r.symbol) === symbol);
    if (idx >= 0) state.positionRisk[idx] = saved;

    recomputePortfolio();
    renderActiveView();
    closePriceAlertModal();
    showToast(`Price alert removed for ${symbol}`);
  } catch (err) {
    showToast(err.message || 'Failed to remove price alert', true);
  }
}

// --- Modal: Capital Ledger ---
function renderCapitalList() {
  const listEl = $('capital-list');
  if (!state.capitalLedger.length) {
    listEl.innerHTML =
      '<div class="text-xs text-slate-400 text-center py-4">No deposits or withdrawals recorded yet.</div>';
    return;
  }
  listEl.innerHTML = state.capitalLedger
    .map((entry) => {
      const isDeposit = entry.entry_type === 'DEPOSIT';
      return `
      <div class="flex items-center justify-between gap-2 py-2.5 border-b border-slate-100 dark:border-slate-800 last:border-0 text-xs">
        <div>
          <div class="flex items-center gap-2">
            <span class="px-1.5 py-0.5 rounded font-semibold text-[10px] ${
              isDeposit
                ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
                : 'bg-rose-50 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300'
            }">${entry.entry_type}</span>
            <span class="text-slate-500 tabular-nums">${entry.entry_date}</span>
          </div>
          ${entry.notes ? `<div class="text-slate-400 mt-0.5">${escapeHtml(entry.notes)}</div>` : ''}
        </div>
        <div class="flex items-center gap-3">
          <span class="font-semibold tabular-nums ${
            isDeposit ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
          }">${isDeposit ? '+' : '-'}${formatINR(entry.amount)}</span>
          <button type="button" data-del-capital="${entry.id}"
            class="text-rose-500 hover:text-rose-700 font-medium">✕</button>
        </div>
      </div>`;
    })
    .join('');

  listEl.querySelectorAll('[data-del-capital]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await deleteCapitalEntry(state.user.id, btn.dataset.delCapital);
        showToast('Capital entry deleted');
        await loadDataAndRender();
        renderCapitalList();
      } catch (err) {
        showToast(err.message, true);
      }
    });
  });
}

function openCapitalModal() {
  $('capital-date').value = new Date().toISOString().slice(0, 10);
  $('capital-amount').value = '';
  $('capital-notes').value = '';
  renderCapitalList();
  $('modal-capital').classList.remove('hidden');
}

function closeCapitalModal() {
  $('modal-capital').classList.add('hidden');
}

async function handleCapitalSubmit(e) {
  e.preventDefault();
  const entry_type = $('capital-type').value;
  const entry_date = $('capital-date').value;
  const amount = Number($('capital-amount').value);
  const notes = $('capital-notes').value.trim();

  if (!(amount > 0) || !entry_date) {
    showToast('Enter a valid date and positive amount.', true);
    return;
  }

  try {
    await addCapitalEntry(state.user.id, { entry_type, entry_date, amount, notes });
    $('capital-amount').value = '';
    $('capital-notes').value = '';
    showToast(`${entry_type} recorded`);
    await loadDataAndRender();
    renderCapitalList();
  } catch (err) {
    showToast(err.message || 'Failed to add capital entry', true);
  }
}

// --- Modal: Import Zerodha Tradebook ---
function openImportModal() {
  state.pendingImport = null;
  $('import-file-input').value = '';
  $('import-preview-area').classList.add('hidden');
  $('btn-confirm-import').disabled = true;
  $('modal-import').classList.remove('hidden');
}

function closeImportModal() {
  $('modal-import').classList.add('hidden');
  state.pendingImport = null;
}

async function handleImportFile(file) {
  if (!file) return;
  try {
    const existingTradeIds = new Set(
      state.trades.map((t) => t.trade_id).filter(Boolean)
    );
    const parsed = await parseZerodhaFile(file, { existingTradeIds });
    state.pendingImport = parsed;

    $('import-closed-symbols').textContent = String(parsed.closedSymbols.length);
    $('import-valid-count').textContent = String(parsed.records.length);
    $('import-open-skipped-count').textContent = String(parsed.openSkippedRows);
    $('import-dup-count').textContent = String(parsed.duplicateCount);

    const previewRows = parsed.records.slice(0, 10);
    $('import-preview-body').innerHTML = previewRows.length
      ? previewRows
          .map(
            (r) => `
          <tr class="border-b border-slate-100 dark:border-slate-800 text-xs tabular-nums">
            <td class="py-1.5 px-2">${r.trade_date}</td>
            <td class="py-1.5 px-2 font-semibold">${r.symbol}</td>
            <td class="py-1.5 px-2">${r.trade_type}</td>
            <td class="py-1.5 px-2 text-right">${r.quantity}</td>
            <td class="py-1.5 px-2 text-right">${formatINR(r.price)}</td>
          </tr>`
          )
          .join('')
      : `<tr><td colspan="5" class="py-4 text-center text-xs text-slate-400">No closed trades (BUY = SELL) found in this Tradebook file.</td></tr>`;

    $('import-preview-area').classList.remove('hidden');
    $('btn-confirm-import').disabled = parsed.records.length === 0;
  } catch (err) {
    showToast(err.message || 'Could not parse file', true);
  }
}

async function handleConfirmImport() {
  if (!state.pendingImport || state.pendingImport.records.length === 0) return;
  const btn = $('btn-confirm-import');
  btn.disabled = true;
  btn.textContent = 'Importing...';
  try {
    const inserted = await importTradesBatch(state.user.id, state.pendingImport.records);
    closeImportModal();
    showToast(`Import complete (${inserted.length} new closed-trade rows saved)`);
    await loadDataAndRender();
  } catch (err) {
    showToast(err.message || 'Import failed', true);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Confirm Import';
  }
}

// --- Auth & App Bootstrap ---
function updateAuthUI(user) {
  state.user = user;
  const authGate = $('auth-gate');
  const appShell = $('app-shell');

  if (user) {
    authGate.classList.add('hidden');
    appShell.classList.remove('hidden');
    loadDataAndRender();
  } else {
    appShell.classList.add('hidden');
    authGate.classList.remove('hidden');
  }
}

async function bootstrap() {
  initTheme();

  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = $('login-email').value.trim();
    const password = $('login-password').value;
    const errEl = $('login-error');
    errEl.classList.add('hidden');
    try {
      const user = await signIn(email, password);
      updateAuthUI(user);
    } catch (err) {
      errEl.textContent = err.message || 'Invalid credentials';
      errEl.classList.remove('hidden');
    }
  });

  document.querySelectorAll('[data-nav-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeTab = btn.dataset.navTab;
      renderActiveView();
    });
  });

  $('btn-mobile-add')?.addEventListener('click', () => openTradeModal(null));
  $('btn-refresh-desktop')?.addEventListener('click', () =>
    loadDataAndRender({ forcePrices: true })
  );
  $('btn-refresh-mobile')?.addEventListener('click', () =>
    loadDataAndRender({ forcePrices: true })
  );
  $('btn-theme-toggle')?.addEventListener('click', toggleTheme);
  $('btn-logout')?.addEventListener('click', async () => {
    await signOut();
    updateAuthUI(null);
  });

  // Wire Trade Modal
  $('btn-close-trade-modal').addEventListener('click', closeTradeModal);
  $('trade-form').addEventListener('submit', handleTradeSubmit);
  $('trade-qty').addEventListener('input', updateTradeTotalPreview);
  $('trade-price').addEventListener('input', updateTradeTotalPreview);
  $('trade-exchange').addEventListener('change', updateTradeTotalPreview);
  $('trade-fees').addEventListener('input', () => {
    state.feesManuallyEdited = true;
  });
  $('trade-type').addEventListener('change', () => {
    updateSellAllButtonVisibility();
    updateTradeTotalPreview();
  });
  $('btn-sell-all').addEventListener('click', () => {
    if (state.editingHoldingQty > 0) {
      $('trade-qty').value = String(Number(state.editingHoldingQty.toFixed(4)));
      updateTradeTotalPreview();
    }
  });

  // Wire History Modal
  $('btn-close-history-modal').addEventListener('click', closeHistoryModal);

  // Wire Notes Modal
  $('btn-notes')?.addEventListener('click', openNotesModal);
  $('btn-close-notes-modal')?.addEventListener('click', closeNotesModal);
  $('notes-form')?.addEventListener('submit', handleNoteSubmit);

  // Wire Price Alert Modal
  $('btn-close-alert-modal')?.addEventListener('click', closePriceAlertModal);
  $('price-alert-form')?.addEventListener('submit', handlePriceAlertSubmit);
  $('btn-delete-alert')?.addEventListener('click', handleDeletePriceAlert);

  // Wire Capital Modal
  $('btn-close-capital-modal').addEventListener('click', closeCapitalModal);
  $('capital-form').addEventListener('submit', handleCapitalSubmit);

  // Wire Import Modal
  $('btn-close-import-modal').addEventListener('click', closeImportModal);
  $('import-file-input').addEventListener('change', (e) =>
    handleImportFile(e.target.files?.[0])
  );
  const dropzone = $('import-dropzone');
  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('border-emerald-500');
  });
  dropzone.addEventListener('dragleave', () => {
    dropzone.classList.remove('border-emerald-500');
  });
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('border-emerald-500');
    handleImportFile(e.dataTransfer?.files?.[0]);
  });
  $('btn-confirm-import').addEventListener('click', handleConfirmImport);

  try {
    const user = await getCurrentUser();
    updateAuthUI(user);
    await onAuthChange((nextUser) => {
      if (Boolean(nextUser) !== Boolean(state.user)) {
        updateAuthUI(nextUser);
      }
    });
  } catch (err) {
    $('login-error').textContent = err.message;
    $('login-error').classList.remove('hidden');
  }
}

bootstrap();
