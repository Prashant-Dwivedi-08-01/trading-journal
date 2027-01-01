/**
 * Financial Calculation Engine for Personal Indian Equity Trading Journal.
 * Pure ES6 module — works in both browser and Node.js (e.g., EOD snapshot & unit tests).
 */

export const RISK_CAP_RATIO = 0.012; // 1.2% of Total Account Value per stock

/**
 * Normalize an Indian equity symbol: uppercase, trim, strip NSE series suffixes (-EQ, -BE, -BZ, -SM).
 * @param {string} rawSymbol
 * @returns {string}
 */
export function normalizeSymbol(rawSymbol) {
  if (!rawSymbol) return '';
  return String(rawSymbol)
    .trim()
    .toUpperCase()
    .replace(/-(EQ|BE|BZ|SM)$/i, '');
}

/**
 * Convert a normalized symbol and exchange to a Yahoo Finance ticker.
 * @param {string} symbol
 * @param {string} [exchange='NSE']
 * @returns {string}
 */
export function toYahooTicker(symbol, exchange = 'NSE') {
  const clean = normalizeSymbol(symbol);
  if (!clean) return '';
  const suffix = String(exchange || 'NSE').toUpperCase() === 'BSE' ? '.BO' : '.NS';
  return `${clean}${suffix}`;
}

/**
 * Format a number in Indian Rupee grouping (₹1,24,500.00).
 * @param {number} value
 * @returns {string}
 */
export function formatINR(value) {
  const num = Number(value) || 0;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(num);
}

/**
 * Format percentage with sign (+12.34% / -4.56%).
 * @param {number} value
 * @returns {string}
 */
export function formatPct(value) {
  const num = Number(value) || 0;
  const sign = num > 0 ? '+' : '';
  return `${sign}${num.toFixed(2)}%`;
}

/**
 * Estimate Zerodha Equity Delivery taxes & charges (STT, Stamp Duty / DP, Exchange Txn, SEBI, GST).
 * @param {Object} params
 * @param {'BUY'|'SELL'} params.tradeType
 * @param {'NSE'|'BSE'} [params.exchange='NSE']
 * @param {number} params.quantity
 * @param {number} params.price
 * @returns {number}
 */
export function estimateDeliveryFees({ tradeType, exchange = 'NSE', quantity, price }) {
  const qty = Number(quantity) || 0;
  const px = Number(price) || 0;
  const turnover = qty * px;
  if (!(turnover > 0)) return 0;

  const isBSE = String(exchange || 'NSE').toUpperCase() === 'BSE';
  const isSell = String(tradeType || 'BUY').toUpperCase() === 'SELL';

  const stt = Math.round(turnover * 0.001); // 0.1% rounded to nearest rupee
  const txnCharge = turnover * (isBSE ? 0.0000375 : 0.0000307); // 0.00307% NSE, 0.00375% BSE
  const sebiFee = turnover * 0.000001; // 0.0001%
  const gst = (txnCharge + sebiFee) * 0.18; // 18% on Txn + SEBI
  const stampDuty = isSell ? 0 : Math.round(turnover * 0.00015); // 0.015% rounded to nearest rupee on BUY
  const dpCharge = isSell ? 15.34 : 0; // ₹15.34 on SELL

  return Number((stt + stampDuty + txnCharge + sebiFee + gst + dpCharge).toFixed(2));
}

/**
 * Run FIFO matching on trades (grouped by symbol across NSE/BSE) to compute:
 * - Open holdings (with all entries/exits attached)
 * - Closed trades summary for Tradebook View (only symbols with openQty === 0)
 * - Annotated trades & realized P&L
 * @param {Array<Object>} trades
 */
export function computeFIFO(trades = []) {
  const sorted = [...trades].sort((a, b) => {
    const dateA = String(a.trade_date || '');
    const dateB = String(b.trade_date || '');
    if (dateA !== dateB) return dateA.localeCompare(dateB);
    const execA = String(a.executed_at || a.created_at || '');
    const execB = String(b.executed_at || b.created_at || '');
    if (execA !== execB) return execA.localeCompare(execB);
    return String(a.id || '').localeCompare(String(b.id || ''));
  });

  /** @type {Map<string, Array<{qty: number, price: number, feePerShare: number}>>} */
  const queues = new Map();
  /** @type {Map<string, Object>} */
  const symbolStats = new Map();

  let totalRealizedPnL = 0;
  let unmatchedSellFees = 0;

  const ensureStats = (symbol) => {
    if (!symbolStats.has(symbol)) {
      symbolStats.set(symbol, {
        symbol,
        exchanges: new Set(),
        legs: [],
        totalBuyQty: 0,
        totalBuyValue: 0,
        totalSellQty: 0,
        totalSellValue: 0,
        totalFees: 0,
        realizedPnL: 0,
        firstEntryDate: null,
        closeDate: null,
      });
    }
    return symbolStats.get(symbol);
  };

  const annotatedTrades = sorted.map((trade) => {
    const symbol = normalizeSymbol(trade.symbol);
    const exchange = String(trade.exchange || 'NSE').toUpperCase() === 'BSE' ? 'BSE' : 'NSE';
    const type = String(trade.trade_type || '').toUpperCase();
    const qty = Number(trade.quantity) || 0;
    const price = Number(trade.price) || 0;
    const fees = Number(trade.fees) || 0;

    if (!queues.has(symbol)) {
      queues.set(symbol, []);
    }
    const queue = queues.get(symbol);
    const stats = ensureStats(symbol);
    stats.exchanges.add(exchange);
    stats.totalFees += fees;

    if (type === 'BUY') {
      if (qty > 0) {
        queue.push({
          qty,
          price,
          feePerShare: fees / qty,
        });
        stats.totalBuyQty += qty;
        stats.totalBuyValue += qty * price;
        if (!stats.firstEntryDate || trade.trade_date < stats.firstEntryDate) {
          stats.firstEntryDate = trade.trade_date;
        }
      }
      const annotated = {
        ...trade,
        symbol,
        exchange,
        trade_type: 'BUY',
        quantity: qty,
        price,
        fees,
        realizedPnL: null,
        realizedPnLPct: null,
      };
      stats.legs.push(annotated);
      return annotated;
    }

    if (type === 'SELL') {
      let remainingToSell = qty;
      const sellFeePerShare = qty > 0 ? fees / qty : 0;
      let tradeRealizedPnL = 0;
      let matchedCostBasis = 0;
      let matchedTotalQty = 0;

      while (remainingToSell > 1e-9 && queue.length > 0) {
        const lot = queue[0];
        const matchedQty = Math.min(remainingToSell, lot.qty);
        const allocatedBuyFee = lot.feePerShare * matchedQty;
        const allocatedSellFee = sellFeePerShare * matchedQty;

        tradeRealizedPnL += (price - lot.price) * matchedQty - allocatedBuyFee - allocatedSellFee;
        matchedCostBasis += lot.price * matchedQty;
        matchedTotalQty += matchedQty;

        lot.qty -= matchedQty;
        remainingToSell -= matchedQty;

        if (lot.qty <= 1e-9) {
          queue.shift();
        }
      }

      if (remainingToSell > 1e-9) {
        unmatchedSellFees += sellFeePerShare * remainingToSell;
      }

      totalRealizedPnL += tradeRealizedPnL;
      stats.totalSellQty += qty;
      stats.totalSellValue += qty * price;
      stats.realizedPnL += tradeRealizedPnL;
      if (!stats.closeDate || trade.trade_date > stats.closeDate) {
        stats.closeDate = trade.trade_date;
      }

      const realizedPnLPct =
        matchedCostBasis > 0 ? (tradeRealizedPnL / matchedCostBasis) * 100 : null;

      const annotated = {
        ...trade,
        symbol,
        exchange,
        trade_type: 'SELL',
        quantity: qty,
        price,
        fees,
        realizedPnL: matchedTotalQty > 0 ? tradeRealizedPnL : null,
        realizedPnLPct,
      };
      stats.legs.push(annotated);
      return annotated;
    }

    return { ...trade, symbol, exchange };
  });

  // Separate symbols strictly into Open Holdings OR Closed Trades (never both)
  const holdings = [];
  const closedTrades = [];
  let openBuyFees = 0;

  for (const [symbol, queue] of queues.entries()) {
    const stats = symbolStats.get(symbol);
    const primaryExchange = stats?.exchanges.has('NSE') ? 'NSE' : 'BSE';

    let openQty = 0;
    let investedValue = 0;
    let lotFees = 0;

    for (const lot of queue) {
      if (lot.qty > 1e-9) {
        openQty += lot.qty;
        investedValue += lot.qty * lot.price;
        lotFees += lot.qty * lot.feePerShare;
      }
    }

    if (openQty > 1e-9) {
      openBuyFees += lotFees;
      holdings.push({
        symbol,
        exchange: primaryExchange,
        ticker: toYahooTicker(symbol, primaryExchange),
        openQty,
        investedValue,
        avgBuyPrice: investedValue / openQty,
        legs: stats?.legs || [],
      });
    } else if (
      stats &&
      stats.totalBuyQty > 1e-9 &&
      stats.totalSellQty > 1e-9 &&
      Math.abs(stats.totalBuyQty - stats.totalSellQty) <= 1e-6
    ) {
      const avgBuyPrice = stats.totalBuyValue / stats.totalBuyQty;
      const avgSellPrice = stats.totalSellValue / stats.totalSellQty;
      const realizedPnL = stats.totalSellValue - stats.totalBuyValue - stats.totalFees;
      const realizedPnLPct =
        stats.totalBuyValue > 0 ? (realizedPnL / stats.totalBuyValue) * 100 : 0;

      closedTrades.push({
        symbol,
        exchange: primaryExchange,
        firstEntryDate: stats.firstEntryDate,
        closeDate: stats.closeDate,
        qty: stats.totalSellQty,
        avgBuyPrice,
        avgSellPrice,
        totalValue: stats.totalSellValue,
        realizedPnL,
        realizedPnLPct,
        legs: stats.legs,
      });
    }
  }

  holdings.sort((a, b) => a.symbol.localeCompare(b.symbol));
  closedTrades.sort((a, b) => String(b.closeDate || '').localeCompare(String(a.closeDate || '')));

  return {
    holdings,
    closedTrades,
    annotatedTrades,
    totalRealizedPnL,
    totalUnallocatedFees: openBuyFees + unmatchedSellFees,
  };
}

/**
 * Compute full portfolio valuation, KPIs, and active position risk metrics.
 * @param {Object} params
 */
export function calculatePortfolio({
  trades = [],
  capitalLedger = [],
  priceCache = [],
  positionRisk = [],
} = {}) {
  const {
    holdings: baseHoldings,
    closedTrades,
    annotatedTrades,
    totalRealizedPnL,
    totalUnallocatedFees,
  } = computeFIFO(trades);

  // Normalize priceCache lookup by ticker (e.g., RELIANCE.NS)
  const priceMap = new Map();
  if (priceCache instanceof Map) {
    for (const [k, v] of priceCache.entries()) priceMap.set(k, v);
  } else if (Array.isArray(priceCache)) {
    for (const item of priceCache) {
      if (item && item.symbol) priceMap.set(item.symbol, item);
    }
  } else if (priceCache && typeof priceCache === 'object') {
    for (const [k, v] of Object.entries(priceCache)) priceMap.set(k, v);
  }

  // Normalize positionRisk lookup by symbol
  const riskMap = new Map();
  if (positionRisk instanceof Map) {
    for (const [k, v] of positionRisk.entries()) {
      const sym = normalizeSymbol(k.split('::')[0]);
      riskMap.set(sym, { risk_per_share: Math.max(0, Number(v) || 0) });
    }
  } else if (Array.isArray(positionRisk)) {
    for (const item of positionRisk) {
      if (item && item.symbol) {
        const sym = normalizeSymbol(item.symbol);
        riskMap.set(sym, item);
      }
    }
  } else if (positionRisk && typeof positionRisk === 'object') {
    for (const [k, v] of Object.entries(positionRisk)) {
      const sym = normalizeSymbol(k.split('::')[0]);
      riskMap.set(sym, { risk_per_share: Math.max(0, Number(v) || 0) });
    }
  }

  let netCapital = 0;
  for (const entry of capitalLedger) {
    const amount = Number(entry.amount) || 0;
    if (String(entry.entry_type || '').toUpperCase() === 'DEPOSIT') {
      netCapital += amount;
    } else if (String(entry.entry_type || '').toUpperCase() === 'WITHDRAWAL') {
      netCapital -= amount;
    }
  }

  let totalInvestedValue = 0;
  let totalCurrentValue = 0;
  let totalDaysPnL = 0;
  let totalPrevCloseValue = 0;

  const valuedHoldings = baseHoldings.map((h) => {
    const cached = priceMap.get(h.ticker);
    const hasLivePrice = Boolean(cached && Number.isFinite(Number(cached.ltp)) && !cached.error);
    const ltp = hasLivePrice ? Number(cached.ltp) : h.avgBuyPrice;
    const prevClose =
      hasLivePrice && Number.isFinite(Number(cached.prev_close))
        ? Number(cached.prev_close)
        : ltp;

    const currentValue = h.openQty * ltp;
    const unrealizedPnL = currentValue - h.investedValue;
    const unrealizedPnLPct = h.investedValue > 0 ? (unrealizedPnL / h.investedValue) * 100 : 0;
    const dayChange = ltp - prevClose;
    const dayChangePct = prevClose > 0 ? (dayChange / prevClose) * 100 : 0;
    const daysPnL = h.openQty * dayChange;

    totalInvestedValue += h.investedValue;
    totalCurrentValue += currentValue;
    totalDaysPnL += daysPnL;
    totalPrevCloseValue += h.openQty * prevClose;

    return {
      ...h,
      ltp,
      prevClose,
      hasLivePrice,
      priceUpdatedAt: cached?.updated_at || null,
      currentValue,
      unrealizedPnL,
      unrealizedPnLPct,
      dayChange,
      dayChangePct,
      daysPnL,
    };
  });

  const totalUnrealizedPnL = totalCurrentValue - totalInvestedValue;
  const totalUnrealizedPnLPct =
    totalInvestedValue > 0 ? (totalUnrealizedPnL / totalInvestedValue) * 100 : 0;
  const totalDaysPnLPct = totalPrevCloseValue > 0 ? (totalDaysPnL / totalPrevCloseValue) * 100 : 0;

  const availableCash =
    netCapital - totalInvestedValue + totalRealizedPnL - totalUnallocatedFees;
  const totalAccountValue = totalCurrentValue + availableCash;
  const accountGrowthPct =
    netCapital > 0 ? ((totalAccountValue - netCapital) / netCapital) * 100 : 0;

  const maxAllowedRiskPerStock =
    totalAccountValue > 0 ? totalAccountValue * RISK_CAP_RATIO : 0;

  let totalPortfolioRisk = 0;
  let breachedPositionsCount = 0;

  const holdingsWithRisk = valuedHoldings.map((h) => {
    const riskRow = riskMap.get(h.symbol);
    const currentSL = Math.max(0, Number(riskRow?.risk_per_share) || 0);
    const riskPerShare = currentSL > 0 ? Math.max(0, h.avgBuyPrice - currentSL) : 0;
    const totalRisk = h.openQty * riskPerShare;
    const riskPctOfAccount = totalAccountValue > 0 ? (totalRisk / totalAccountValue) * 100 : 0;
    const isRiskBreached =
      totalAccountValue > 0 && totalRisk - maxAllowedRiskPerStock > 1e-9;
    const excessRisk = isRiskBreached ? totalRisk - maxAllowedRiskPerStock : 0;

    const alertPrice = Number(riskRow?.alert_price) > 0 ? Number(riskRow.alert_price) : null;
    const alertCondition =
      riskRow?.alert_condition === 'ABOVE' || riskRow?.alert_condition === 'BELOW'
        ? riskRow.alert_condition
        : null;
    const hasPriceAlert = Boolean(alertPrice && alertCondition);

    totalPortfolioRisk += totalRisk;
    if (isRiskBreached) {
      breachedPositionsCount += 1;
    }

    return {
      ...h,
      currentSL,
      riskPerShare,
      totalRisk,
      riskPctOfAccount,
      isRiskBreached,
      excessRisk,
      alertPrice,
      alertCondition,
      hasPriceAlert,
    };
  });

  const totalPortfolioRiskPct =
    totalAccountValue > 0 ? (totalPortfolioRisk / totalAccountValue) * 100 : 0;

  return {
    holdings: holdingsWithRisk,
    closedTrades,
    annotatedTrades,
    kpis: {
      netCapital,
      totalInvestedValue,
      totalCurrentValue,
      totalUnrealizedPnL,
      totalUnrealizedPnLPct,
      totalDaysPnL,
      totalDaysPnLPct,
      totalRealizedPnL,
      totalUnallocatedFees,
      availableCash,
      totalAccountValue,
      accountGrowthPct,
      maxAllowedRiskPerStock,
      totalPortfolioRisk,
      totalPortfolioRiskPct,
      breachedPositionsCount,
    },
  };
}
