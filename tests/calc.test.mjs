import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeSymbol,
  toYahooTicker,
  computeFIFO,
  calculatePortfolio,
  estimateDeliveryFees,
} from '../public/js/calc.js';

test('Symbol normalization strips NSE series suffixes and maps exchange', () => {
  assert.equal(normalizeSymbol(' reliance-eq '), 'RELIANCE');
  assert.equal(normalizeSymbol('TCS-BE'), 'TCS');
  assert.equal(normalizeSymbol('INFY-SM'), 'INFY');
  assert.equal(toYahooTicker('reliance-eq', 'NSE'), 'RELIANCE.NS');
  assert.equal(toYahooTicker('tcs', 'BSE'), 'TCS.BO');
});

test('FIFO handles multiple buy lots, partial sells, and fees accurately', () => {
  const trades = [
    {
      id: '1',
      symbol: 'RELIANCE',
      exchange: 'NSE',
      trade_type: 'BUY',
      quantity: 10,
      price: 2000,
      fees: 20, // ₹2/share
      trade_date: '2025-01-01',
    },
    {
      id: '2',
      symbol: 'RELIANCE',
      exchange: 'NSE',
      trade_type: 'BUY',
      quantity: 10,
      price: 2200,
      fees: 40, // ₹4/share
      trade_date: '2025-01-05',
    },
    {
      id: '3',
      symbol: 'RELIANCE',
      exchange: 'NSE',
      trade_type: 'SELL',
      quantity: 15,
      price: 2500,
      fees: 30, // ₹2/share
      trade_date: '2025-01-10',
    },
  ];

  const { holdings, annotatedTrades, totalRealizedPnL, totalUnallocatedFees } = computeFIFO(trades);

  // Lot 1 (10 @ 2000): profit = (2500 - 2000)*10 - 20 (buy fee) - 20 (sell fee) = 4960
  // Lot 2 (5 @ 2200): profit = (2500 - 2200)*5 - 20 (half buy fee) - 10 (sell fee) = 1470
  // Total realized = 6430
  assert.equal(totalRealizedPnL, 6430);
  // Remaining: 5 shares of Lot 2 @ 2200, unallocated buy fee = 20
  assert.equal(holdings.length, 1);
  assert.equal(holdings[0].openQty, 5);
  assert.equal(holdings[0].avgBuyPrice, 2200);
  assert.equal(holdings[0].investedValue, 11000);
  assert.equal(totalUnallocatedFees, 20);

  const sellTrade = annotatedTrades.find((t) => t.id === '3');
  assert.equal(sellTrade.realizedPnL, 6430);
});

test('Zero-capital edge case does not produce NaN or Infinity', () => {
  const { kpis } = calculatePortfolio({
    trades: [],
    capitalLedger: [],
    priceCache: [],
    positionRisk: [],
  });

  assert.equal(kpis.netCapital, 0);
  assert.equal(kpis.totalAccountValue, 0);
  assert.equal(kpis.accountGrowthPct, 0);
  assert.equal(kpis.totalPortfolioRiskPct, 0);
  assert.equal(kpis.breachedPositionsCount, 0);
  assert.equal(Number.isNaN(kpis.accountGrowthPct), false);
});

test('1.2% risk cap boundary with Current SL: exact 1.2% is NOT flagged, above 1.2% IS flagged', () => {
  // Account value = ₹1,00,000 => 1.2% cap = ₹1,200
  const capitalLedger = [{ entry_type: 'DEPOSIT', amount: 100000 }];
  const trades = [
    {
      id: 'b1',
      symbol: 'TCS',
      exchange: 'NSE',
      trade_type: 'BUY',
      quantity: 10,
      price: 3000,
      fees: 0,
      trade_date: '2025-02-01',
    },
    {
      id: 'b2',
      symbol: 'INFY',
      exchange: 'NSE',
      trade_type: 'BUY',
      quantity: 10,
      price: 1500,
      fees: 0,
      trade_date: '2025-02-01',
    },
    {
      id: 'b3',
      symbol: 'ITC',
      exchange: 'NSE',
      trade_type: 'BUY',
      quantity: 10,
      price: 50,
      fees: 0,
      trade_date: '2025-02-01',
    },
  ];
  const priceCache = [
    { symbol: 'TCS.NS', ltp: 3000, prev_close: 3000 },
    { symbol: 'INFY.NS', ltp: 1500, prev_close: 1500 },
    // ITC rallied to 80, but capital risk is still based on avgBuyPrice (50) - SL (45) = 50
    { symbol: 'ITC.NS', ltp: 80, prev_close: 80 },
  ];
  // Account value = 1,00,000 + 300 (ITC unrealized gain) = 1,00,300 => 1.2% = 1,203.60.
  // TCS: Avg 3000, SL 2879.64 => 10 * 120.36 = 1,203.60 (exact 1.2% -> NOT breached)
  // INFY: Avg 1500, SL 1379.63 => 10 * 120.37 = 1,203.70 (> 1.2% -> breached)
  // ITC: Avg 50, LTP 80, SL 45 => 10 * (50 - 45) = 50 (NOT breached)
  const positionRisk = [
    { symbol: 'TCS', exchange: 'NSE', risk_per_share: 2879.64 },
    { symbol: 'INFY', exchange: 'NSE', risk_per_share: 1379.63 },
    { symbol: 'ITC', exchange: 'NSE', risk_per_share: 45 },
  ];

  const { holdings, kpis } = calculatePortfolio({
    trades,
    capitalLedger,
    priceCache,
    positionRisk,
  });

  const tcs = holdings.find((h) => h.symbol === 'TCS');
  const infy = holdings.find((h) => h.symbol === 'INFY');
  const itc = holdings.find((h) => h.symbol === 'ITC');

  assert.equal(kpis.totalAccountValue, 100300);
  assert.ok(Math.abs(kpis.maxAllowedRiskPerStock - 1203.6) < 1e-6);

  assert.equal(tcs.currentSL, 2879.64);
  assert.ok(Math.abs(tcs.totalRisk - 1203.6) < 1e-6);
  assert.ok(Math.abs(tcs.riskPctOfAccount - 1.2) < 1e-6);
  assert.equal(tcs.isRiskBreached, false);
  assert.equal(tcs.excessRisk, 0);

  assert.ok(Math.abs(infy.totalRisk - 1203.7) < 1e-6);
  assert.equal(infy.isRiskBreached, true);
  assert.ok(Math.abs(infy.excessRisk - 0.1) < 1e-6);

  assert.equal(itc.totalRisk, 50);
  assert.equal(itc.isRiskBreached, false);

  assert.equal(kpis.breachedPositionsCount, 1);
  assert.ok(Math.abs(kpis.totalPortfolioRisk - 2457.3) < 1e-6);
});

test('Closed symbol across NSE/BSE leaves holdings and moves strictly to closedTrades', () => {
  const trades = [
    {
      id: 'a1',
      symbol: 'ASKAUTOLTD',
      exchange: 'NSE',
      trade_type: 'BUY',
      quantity: 10,
      price: 600,
      fees: 0,
      trade_date: '2026-11-17',
    },
    {
      id: 'a2',
      symbol: 'ASKAUTOLTD',
      exchange: 'BSE',
      trade_type: 'BUY',
      quantity: 10,
      price: 650,
      fees: 0,
      trade_date: '2026-11-19',
    },
    {
      id: 'a3',
      symbol: 'ASKAUTOLTD',
      exchange: 'NSE',
      trade_type: 'SELL',
      quantity: 20,
      price: 700,
      fees: 0,
      trade_date: '2026-12-21',
    },
  ];

  const { holdings, closedTrades } = computeFIFO(trades);
  assert.equal(holdings.length, 0);
  assert.equal(closedTrades.length, 1);

  const closed = closedTrades[0];
  assert.equal(closed.symbol, 'ASKAUTOLTD');
  assert.equal(closed.firstEntryDate, '2026-11-17');
  assert.equal(closed.closeDate, '2026-12-21');
  assert.equal(closed.qty, 20);
  assert.equal(closed.avgBuyPrice, 625);
  assert.equal(closed.avgSellPrice, 700);
  assert.equal(closed.totalValue, 14000);
  assert.equal(closed.realizedPnL, 1500);
  assert.equal(closed.legs.length, 3);
});

test('estimateDeliveryFees matches Zerodha NSE equity delivery rates', () => {
  const buyFee = estimateDeliveryFees({
    tradeType: 'BUY',
    exchange: 'NSE',
    quantity: 100,
    price: 1000,
  });
  const sellFee = estimateDeliveryFees({
    tradeType: 'SELL',
    exchange: 'NSE',
    quantity: 100,
    price: 1000,
  });

  assert.equal(buyFee, 118.74);
  assert.equal(sellFee, 119.08);

  // 50 * 222.90 = 11,145 -> STT = round(11.145) = 11, Stamp = round(1.67175) = 2
  assert.equal(
    estimateDeliveryFees({ tradeType: 'BUY', exchange: 'NSE', quantity: 50, price: 222.9 }),
    13.42
  );
  assert.equal(
    estimateDeliveryFees({ tradeType: 'SELL', exchange: 'NSE', quantity: 50, price: 222.9 }),
    26.76
  );
});
