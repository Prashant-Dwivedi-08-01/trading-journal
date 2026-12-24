import { calculatePortfolio, formatINR, normalizeSymbol } from './calc.js';
import { getCurrentUser, signIn, signOut, onAuthChange } from './auth.js';
import {
  fetchAllUserData,
  saveTrade,
  deleteTrade,
  importTradesBatch,
  addCapitalEntry,
  deleteCapitalEntry,
  upsertPositionRisk,
  refreshPricesIfNeeded,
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
  portfolio: null,
  lastPriceRefresh: null,
  pendingImport: null,
};

const $ = (id) => document.getElementById(id);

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

  // Update desktop & mobile tab active styles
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
      onRiskSave: handleRiskSave,
      onOpenCapitalModal: openCapitalModal,
    });
  } else {
    renderTradebookView(tradebookEl, {
      annotatedTrades: state.portfolio.annotatedTrades,
      onAddTrade: () => openTradeModal(null),
      onEditTrade: (id) => {
        const trade = state.trades.find((t) => t.id === id);
        if (trade) openTradeModal(trade);
      },
      onDeleteTrade: handleDeleteTrade,
      onOpenImport: openImportModal,
      onOpenCapital: openCapitalModal,
    });
  }
}

async function handleRiskSave(symbol, exchange, riskPerShare) {
  // Optimistic update in local state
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
  renderActiveView();

  try {
    await upsertPositionRisk(state.user.id, symbol, exchange, riskPerShare);
    showToast(`Saved risk for ${symbol}`);
  } catch (err) {
    showToast(`Failed to save risk: ${err.message}`, true);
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

    recomputePortfolio();
    renderActiveView();

    // Fetch live prices if needed (2-minute throttle unless forcePrices=true)
    const openTickers = state.portfolio.holdings.map((h) => h.ticker);
    if (openTickers.length > 0) {
      const { updated, skipped } = await refreshPricesIfNeeded(
        openTickers,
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
        renderActiveView();
        if (forcePrices) showToast(`Refreshed ${updated.length} live prices`);
      } else if (forcePrices) {
        showToast('Prices are already up to date');
      }
    }
  } catch (err) {
    console.error(err);
    showToast(err.message || 'Failed to load portfolio data', true);
  }
}

// --- Modal: Add / Edit Trade ---
function openTradeModal(trade = null) {
  const modal = $('modal-trade');
  $('trade-modal-title').textContent = trade ? 'Edit Trade' : 'Add Trade';
  $('trade-edit-id').value = trade ? trade.id : '';
  $('trade-symbol').value = trade ? trade.symbol : '';
  $('trade-exchange').value = trade ? trade.exchange : 'NSE';
  $('trade-type').value = trade ? trade.trade_type : 'BUY';
  $('trade-date').value = trade ? trade.trade_date : new Date().toISOString().slice(0, 10);
  $('trade-qty').value = trade ? trade.quantity : '';
  $('trade-price').value = trade ? trade.price : '';
  $('trade-fees').value = trade ? trade.fees : '0';
  $('trade-notes').value = trade?.notes || '';
  updateTradeTotalPreview();
  modal.classList.remove('hidden');
  $('trade-symbol').focus();
}

function closeTradeModal() {
  $('modal-trade').classList.add('hidden');
}

function updateTradeTotalPreview() {
  const qty = Number($('trade-qty').value) || 0;
  const price = Number($('trade-price').value) || 0;
  $('trade-total-preview').textContent = formatINR(qty * price);
}

async function handleTradeSubmit(e) {
  e.preventDefault();
  const editId = $('trade-edit-id').value || null;
  const symbol = normalizeSymbol($('trade-symbol').value);
  const exchange = $('trade-exchange').value;
  const trade_type = $('trade-type').value;
  const trade_date = $('trade-date').value;
  const quantity = Number($('trade-qty').value);
  const price = Number($('trade-price').value);
  const fees = Number($('trade-fees').value) || 0;
  const notes = $('trade-notes').value.trim();

  if (!symbol || !(quantity > 0) || !(price >= 0) || !trade_date) {
    showToast('Please fill all required trade fields.', true);
    return;
  }

  try {
    await saveTrade(
      state.user.id,
      { symbol, exchange, trade_type, trade_date, quantity, price, fees, notes },
      editId
    );
    closeTradeModal();
    showToast(editId ? 'Trade updated' : 'Trade added');
    await loadDataAndRender();
  } catch (err) {
    showToast(err.message || 'Failed to save trade', true);
  }
}

async function handleDeleteTrade(tradeId) {
  if (!confirm('Delete this trade? This will recalculate your FIFO holdings and P&L.')) {
    return;
  }
  try {
    await deleteTrade(state.user.id, tradeId);
    showToast('Trade deleted');
    await loadDataAndRender();
  } catch (err) {
    showToast(err.message || 'Failed to delete trade', true);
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
          ${entry.notes ? `<div class="text-slate-400 mt-0.5">${entry.notes}</div>` : ''}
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

// --- Modal: Import Zerodha ---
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

    $('import-detected-type').textContent =
      parsed.fileType === 'TRADEBOOK' ? 'Zerodha Tradebook' : 'Zerodha Holdings Baseline';
    $('import-valid-count').textContent = String(parsed.records.length);
    $('import-skipped-count').textContent = String(parsed.skippedCount);
    $('import-dup-count').textContent = String(parsed.duplicateCount);

    const previewRows = parsed.records.slice(0, 10);
    $('import-preview-body').innerHTML = previewRows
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
      .join('');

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
    showToast(`Import complete (${inserted.length} new rows saved)`);
    await loadDataAndRender({ forcePrices: true });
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

  // Wire Auth Form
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

  // Wire Navigation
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
