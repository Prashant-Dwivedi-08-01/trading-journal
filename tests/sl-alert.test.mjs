import test from 'node:test';
import assert from 'node:assert/strict';
import { isMarketHoursIST, evaluateSlAlerts, evaluatePriceAlerts } from '../workers/sl-alert/sl-check.js';

test('isMarketHoursIST enforces Mon-Fri 09:15-15:30 IST', () => {
  // Monday 10:00 IST = 04:30 UTC
  assert.equal(isMarketHoursIST(new Date('2026-12-28T04:30:00Z')), true);
  // Monday 09:14 IST = 03:44 UTC
  assert.equal(isMarketHoursIST(new Date('2026-12-28T03:44:00Z')), false);
  // Monday 15:31 IST = 10:01 UTC
  assert.equal(isMarketHoursIST(new Date('2026-12-28T10:01:00Z')), false);
  // Sunday 11:00 IST = 05:30 UTC
  assert.equal(isMarketHoursIST(new Date('2026-12-27T05:30:00Z')), false);
});

test('evaluateSlAlerts triggers when LTP <= SL and deduplicates repeat alerts for same SL', () => {
  const holdings = [
    { symbol: 'CMPDI', exchange: 'NSE', ticker: 'CMPDI.NS', openQty: 50, avgBuyPrice: 220 },
    { symbol: 'TCS', exchange: 'NSE', ticker: 'TCS.NS', openQty: 10, avgBuyPrice: 3500 },
    { symbol: 'INFY', exchange: 'NSE', ticker: 'INFY.NS', openQty: 20, avgBuyPrice: 1500 },
  ];

  const positionRisk = [
    // Hit SL, not yet alerted
    { symbol: 'CMPDI', exchange: 'NSE', risk_per_share: 215, sl_alert_sent_at: null, sl_alert_sl_value: null },
    // Hit SL, already alerted for same SL -> skip
    { symbol: 'TCS', exchange: 'NSE', risk_per_share: 3450, sl_alert_sent_at: '2026-12-28T05:00:00Z', sl_alert_sl_value: 3450 },
    // Above SL -> skip
    { symbol: 'INFY', exchange: 'NSE', risk_per_share: 1450, sl_alert_sent_at: null, sl_alert_sl_value: null },
  ];

  const priceMap = new Map([
    ['CMPDI.NS', { ltp: 214.5 }],
    ['TCS.NS', { ltp: 3400 }],
    ['INFY.NS', { ltp: 1510 }],
  ]);

  const alerts = evaluateSlAlerts({ holdings, positionRisk, priceMap });
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].symbol, 'CMPDI');
  assert.equal(alerts[0].ltp, 214.5);
  assert.equal(alerts[0].currentSL, 215);

  // If user updates TCS SL to 3420, sl_alert_sl_value (3450) != 3420 -> triggers again
  positionRisk[1].risk_per_share = 3420;
  priceMap.set('TCS.NS', { ltp: 3415 });
  const alertsAfterSlUpdate = evaluateSlAlerts({ holdings, positionRisk, priceMap });
  assert.equal(alertsAfterSlUpdate.length, 2);
});

test('evaluatePriceAlerts triggers for ABOVE (>), BELOW (<), and deduplicates', () => {
  const holdings = [
    { symbol: 'CMPDI', exchange: 'NSE', ticker: 'CMPDI.NS', openQty: 50, avgBuyPrice: 220 },
    { symbol: 'TCS', exchange: 'NSE', ticker: 'TCS.NS', openQty: 10, avgBuyPrice: 3500 },
    { symbol: 'INFY', exchange: 'NSE', ticker: 'INFY.NS', openQty: 20, avgBuyPrice: 1500 },
  ];

  const positionRisk = [
    { symbol: 'CMPDI', exchange: 'NSE', alert_price: 230, alert_condition: 'ABOVE', price_alert_sent_at: null, price_alert_value: null },
    { symbol: 'TCS', exchange: 'NSE', alert_price: 3400, alert_condition: 'BELOW', price_alert_sent_at: null, price_alert_value: null },
    // Already alerted for 1550
    { symbol: 'INFY', exchange: 'NSE', alert_price: 1550, alert_condition: 'ABOVE', price_alert_sent_at: '2027-01-01T05:00:00Z', price_alert_value: 1550 },
  ];

  const priceMap = new Map([
    ['CMPDI.NS', { ltp: 231 }],
    ['TCS.NS', { ltp: 3400 }], // Equal to 3400, not strictly < 3400
    ['INFY.NS', { ltp: 1560 }],
  ]);

  const alerts = evaluatePriceAlerts({ holdings, positionRisk, priceMap });
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].symbol, 'CMPDI');
  assert.equal(alerts[0].alertCondition, 'ABOVE');

  // Now TCS drops strictly below 3400
  priceMap.set('TCS.NS', { ltp: 3399.5 });
  const alerts2 = evaluatePriceAlerts({ holdings, positionRisk, priceMap });
  assert.equal(alerts2.length, 2);
});
