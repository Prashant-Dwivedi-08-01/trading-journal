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
 * Run FIFO matching on trades to compute open holdings, realized P&L, and annotated trades.
 * @param {Array<Object>} trades
 * @returns {{
 *   holdings: Array<Object>,
 *   annotatedTrades: Array<Object>,
 *   totalRealizedPnL: number,
 *   totalUnallocatedFees: number
 * }}
 */
export function computeFIFO(trades = []) {
  const sorted = [...trades].sort((a, b) => {
    const dateA = String(a.trade_date || '');
    const dateB = String(b.trade_date || '');
    if (dateA !== dateB) return dateA.localeCompare(dateB);
    const createdA = String(a.created_at || '');
    const createdB = String(b.created_at || '');
    if (createdA !== createdB) return createdA.localeCompare(createdB);
    return String(a.id || '').localeCompare(String(b.id || ''));
  });

  /** @type {Map<string, Array<{qty: number, price: number, feePerShare: number}>>} */
  const queues = new Map();
  let totalRealizedPnL = 0;
  let unmatchedSellFees = 0;

  const annotatedTrades = sorted.map((trade) => {
    const symbol = normalizeSymbol(trade.symbol);
    const exchange = String(trade.exchange || 'NSE').toUpperCase() === 'BSE' ? 'BSE' : 'NSE';
    const key = `${symbol}::${exchange}`;
    const type = String(trade.trade_type || '').toUpperCase();
    const qty = Number(trade.quantity) || 0;
    const price = Number(trade.price) || 0;
    const fees = Number(trade.fees) || 0;

    if (!queues.has(key)) {
      queues.set(key, []);
    }
    const queue = queues.get(key);

    if (type === 'BUY') {
      if (qty > 0) {
        queue.push({
          qty,
          price,
          feePerShare: fees / qty,
        });
      }
      return {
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
        // Track fees for any unmatched sell quantity so cash balance remains consistent
        unmatchedSellFees += sellFeePerShare * remainingToSell;
      }

      totalRealizedPnL += tradeRealizedPnL;
      const realizedPnLPct =
        matchedCostBasis > 0 ? (tradeRealizedPnL / matchedCostBasis) * 100 : null;

      return {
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
    }

    return { ...trade, symbol, exchange };
  });

  // Aggregate remaining open lots into holdings
  const holdings = [];
  let openBuyFees = 0;

  for (const [key, queue] of queues.entries()) {
    const [symbol, exchange] = key.split('::');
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
        exchange,
        ticker: toYahooTicker(symbol, exchange),
        openQty,
        investedValue,
        avgBuyPrice: investedValue / openQty,
      });
    }
  }

  holdings.sort((a, b) => a.symbol.localeCompare(b.symbol));

  return {
    holdings,
    annotatedTrades,
    totalRealizedPnL,
    totalUnallocatedFees: openBuyFees + unmatchedSellFees,
  };
}

/**
 * Compute full portfolio valuation, KPIs, and active position risk metrics.
 * @param {Object} params
 * @param {Array<Object>} [params.trades=[]]
 * @param {Array<Object>} [params.capitalLedger=[]]
 * @param {Array<Object>|Map<string, Object>|Object} [params.priceCache=[]]
 * @param {Array<Object>|Map<string, number>|Object} [params.positionRisk=[]]
 * @returns {{
 *   holdings: Array<Object>,
 *   annotatedTrades: Array<Object>,
 *   kpis: Object
 * }}
 */
export function calculatePortfolio({
  trades = [],
  capitalLedger = [],
  priceCache = [],
  positionRisk = [],
} = {}) {
  const { holdings: baseHoldings, annotatedTrades, totalRealizedPnL, totalUnallocatedFees } =
    computeFIFO(trades);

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

  // Normalize positionRisk lookup by `${symbol}::${exchange}`
  const riskMap = new Map();
  if (positionRisk instanceof Map) {
    for (const [k, v] of positionRisk.entries()) riskMap.set(k, Number(v) || 0);
  } else if (Array.isArray(positionRisk)) {
    for (const item of positionRisk) {
      if (item && item.symbol) {
        const sym = normalizeSymbol(item.symbol);
        const ex = String(item.exchange || 'NSE').toUpperCase() === 'BSE' ? 'BSE' : 'NSE';
        riskMap.set(`${sym}::${ex}`, Math.max(0, Number(item.risk_per_share) || 0));
      }
    }
  } else if (positionRisk && typeof positionRisk === 'object') {
    for (const [k, v] of Object.entries(positionRisk)) riskMap.set(k, Math.max(0, Number(v) || 0));
  }

  // Net Capital Deployed = SUM(DEPOSIT) - SUM(WITHDRAWAL)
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

  // First pass: value holdings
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

  // Second pass: compute active position risk & 1.2% red-flag rule against totalAccountValue
  const maxAllowedRiskPerStock =
    totalAccountValue > 0 ? totalAccountValue * RISK_CAP_RATIO : 0;

  let totalPortfolioRisk = 0;
  let breachedPositionsCount = 0;

  const holdingsWithRisk = valuedHoldings.map((h) => {
    const riskKey = `${h.symbol}::${h.exchange}`;
    const riskPerShare = riskMap.get(riskKey) ?? 0;
    const totalRisk = h.openQty * riskPerShare;
    const riskPctOfAccount = totalAccountValue > 0 ? (totalRisk / totalAccountValue) * 100 : 0;
    // Flag only when strictly above 1.2% (guard against floating-point epsilon)
    const isRiskBreached =
      totalAccountValue > 0 && totalRisk - maxAllowedRiskPerStock > 1e-9;
    const excessRisk = isRiskBreached ? totalRisk - maxAllowedRiskPerStock : 0;

    totalPortfolioRisk += totalRisk;
    if (isRiskBreached) {
      breachedPositionsCount += 1;
    }

    return {
      ...h,
      riskPerShare,
      totalRisk,
      riskPctOfAccount,
      isRiskBreached,
      excessRisk,
    };
  });

  const totalPortfolioRiskPct =
    totalAccountValue > 0 ? (totalPortfolioRisk / totalAccountValue) * 100 : 0;

  return {
    holdings: holdingsWithRisk,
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
