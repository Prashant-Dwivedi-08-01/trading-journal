import { normalizeSymbol } from '../../public/js/calc.js';

/**
 * Return true if `date` is within Indian equity market hours (Mon-Fri, 09:15-15:30 IST).
 * @param {Date} [date=new Date()]
 * @returns {boolean}
 */
export function isMarketHoursIST(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  if (map.weekday === 'Sat' || map.weekday === 'Sun') return false;

  const hh = Number(map.hour);
  const mm = Number(map.minute);
  const totalMinutes = hh * 60 + mm;
  return totalMinutes >= 9 * 60 + 15 && totalMinutes <= 15 * 60 + 30;
}

/**
 * Evaluate which open holdings have hit/breached their Current SL and have not yet been alerted.
 * @param {Object} params
 * @param {Array<Object>} params.holdings - Output from computeFIFO(trades).holdings
 * @param {Array<Object>} params.positionRisk - Rows from public.position_risk
 * @param {Map<string, Object>} params.priceMap - Map of ticker -> { ltp, ... }
 * @returns {Array<Object>}
 */
export function evaluateSlAlerts({ holdings, positionRisk, priceMap }) {
  const riskBySymbol = new Map();
  for (const row of positionRisk || []) {
    if (row && row.symbol) {
      riskBySymbol.set(normalizeSymbol(row.symbol), row);
    }
  }

  const triggered = [];

  for (const h of holdings || []) {
    if (!(h.openQty > 0)) continue;
    const riskRow = riskBySymbol.get(h.symbol);
    if (!riskRow) continue;

    const currentSL = Number(riskRow.risk_per_share) || 0;
    if (!(currentSL > 0)) continue;

    const quote = priceMap.get(h.ticker);
    if (!quote || quote.error || typeof quote.ltp !== 'number') continue;

    const ltp = Number(quote.ltp);
    if (!(ltp > 0) || ltp > currentSL) continue;

    const alreadySentForSameSL =
      Boolean(riskRow.sl_alert_sent_at) &&
      Number(riskRow.sl_alert_sl_value) === currentSL;

    if (alreadySentForSameSL) continue;

    triggered.push({
      symbol: h.symbol,
      exchange: riskRow.exchange || h.exchange,
      ticker: h.ticker,
      openQty: h.openQty,
      avgBuyPrice: h.avgBuyPrice,
      currentSL,
      ltp,
    });
  }

  return triggered;
}

/**
 * Evaluate which open holdings have met their Price Alert condition (ABOVE / BELOW)
 * and have not yet been alerted for that alert_price.
 * @param {Object} params
 * @param {Array<Object>} params.holdings
 * @param {Array<Object>} params.positionRisk
 * @param {Map<string, Object>} params.priceMap
 * @returns {Array<Object>}
 */
export function evaluatePriceAlerts({ holdings, positionRisk, priceMap }) {
  const riskBySymbol = new Map();
  for (const row of positionRisk || []) {
    if (row && row.symbol) {
      riskBySymbol.set(normalizeSymbol(row.symbol), row);
    }
  }

  const triggered = [];

  for (const h of holdings || []) {
    if (!(h.openQty > 0)) continue;
    const riskRow = riskBySymbol.get(h.symbol);
    if (!riskRow) continue;

    const alertPrice = Number(riskRow.alert_price) || 0;
    const alertCondition = riskRow.alert_condition;
    if (!(alertPrice > 0) || (alertCondition !== 'ABOVE' && alertCondition !== 'BELOW')) {
      continue;
    }

    const quote = priceMap.get(h.ticker);
    if (!quote || quote.error || typeof quote.ltp !== 'number') continue;

    const ltp = Number(quote.ltp);
    if (!(ltp > 0)) continue;

    const isMet =
      (alertCondition === 'ABOVE' && ltp > alertPrice) ||
      (alertCondition === 'BELOW' && ltp < alertPrice);

    if (!isMet) continue;

    const alreadySentForSameAlert =
      Boolean(riskRow.price_alert_sent_at) &&
      Number(riskRow.price_alert_value) === alertPrice;

    if (alreadySentForSameAlert) continue;

    triggered.push({
      symbol: h.symbol,
      exchange: riskRow.exchange || h.exchange,
      ticker: h.ticker,
      openQty: h.openQty,
      avgBuyPrice: h.avgBuyPrice,
      alertPrice,
      alertCondition,
      ltp,
    });
  }

  return triggered;
}
