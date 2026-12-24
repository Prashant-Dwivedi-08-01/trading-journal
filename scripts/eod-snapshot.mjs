import { createClient } from '@supabase/supabase-js';
import { computeFIFO, calculatePortfolio } from '../public/js/calc.js';

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const OWNER_USER_ID = process.env.OWNER_USER_ID;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !OWNER_USER_ID) {
  console.error(
    'Missing required env vars: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, OWNER_USER_ID'
  );
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
});

function getTodayIST() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

async function fetchYahooQuote(symbol) {
  const hosts = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];
  for (const host of hosts) {
    const url = `https://${host}/v8/finance/chart/${encodeURIComponent(
      symbol
    )}?interval=1d&range=2d`;
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0',
          Accept: 'application/json',
        },
      });
      if (!res.ok) continue;
      const data = await res.json();
      const meta = data?.chart?.result?.[0]?.meta;
      if (!meta || typeof meta.regularMarketPrice !== 'number') continue;

      const ltp = Number(meta.regularMarketPrice);
      const prevClose =
        typeof meta.chartPreviousClose === 'number'
          ? Number(meta.chartPreviousClose)
          : typeof meta.previousClose === 'number'
          ? Number(meta.previousClose)
          : ltp;

      const dayChange = ltp - prevClose;
      const dayChangePct = prevClose > 0 ? (dayChange / prevClose) * 100 : 0;

      return {
        symbol,
        ltp,
        prev_close: prevClose,
        day_change: Number(dayChange.toFixed(4)),
        day_change_pct: Number(dayChangePct.toFixed(4)),
        updated_at: new Date().toISOString(),
      };
    } catch (err) {
      console.warn(`Failed to fetch quote for ${symbol} from ${host}:`, err.message);
    }
  }
  return null;
}

async function main() {
  const snapshotDate = getTodayIST();
  console.log(`Running EOD snapshot for ${snapshotDate} (user: ${OWNER_USER_ID})`);

  const [tradesRes, capitalRes, riskRes, priceRes] = await Promise.all([
    supabase.from('trades').select('*').eq('user_id', OWNER_USER_ID),
    supabase.from('capital_ledger').select('*').eq('user_id', OWNER_USER_ID),
    supabase.from('position_risk').select('*').eq('user_id', OWNER_USER_ID),
    supabase.from('price_cache').select('*'),
  ]);

  if (tradesRes.error) throw tradesRes.error;
  if (capitalRes.error) throw capitalRes.error;
  if (riskRes.error) throw riskRes.error;
  if (priceRes.error) throw priceRes.error;

  const trades = tradesRes.data || [];
  const capitalLedger = capitalRes.data || [];
  const positionRisk = riskRes.data || [];
  const existingPrices = priceRes.data || [];

  const { holdings } = computeFIFO(trades);
  const tickers = [...new Set(holdings.map((h) => h.ticker))];

  console.log(`Open holdings: ${holdings.length}, fetching ${tickers.length} tickers...`);

  const freshPrices = [];
  if (tickers.length > 0) {
    const quotes = await Promise.all(tickers.map(fetchYahooQuote));
    for (const q of quotes) {
      if (q) freshPrices.push(q);
    }
    if (freshPrices.length > 0) {
      const { error: upsertPriceErr } = await supabase
        .from('price_cache')
        .upsert(freshPrices, { onConflict: 'symbol' });
      if (upsertPriceErr) throw upsertPriceErr;
      console.log(`Updated ${freshPrices.length} prices in price_cache.`);
    }
  }

  // Merge existing cached prices with fresh prices
  const priceMap = new Map(existingPrices.map((p) => [p.symbol, p]));
  for (const p of freshPrices) {
    priceMap.set(p.symbol, p);
  }

  const { kpis } = calculatePortfolio({
    trades,
    capitalLedger,
    priceCache: priceMap,
    positionRisk,
  });

  const snapshotRow = {
    user_id: OWNER_USER_ID,
    snapshot_date: snapshotDate,
    net_capital: Number(kpis.netCapital.toFixed(2)),
    invested_value: Number(kpis.totalInvestedValue.toFixed(2)),
    current_value: Number(kpis.totalCurrentValue.toFixed(2)),
    cash_balance: Number(kpis.availableCash.toFixed(2)),
    total_account_value: Number(kpis.totalAccountValue.toFixed(2)),
    unrealized_pnl: Number(kpis.totalUnrealizedPnL.toFixed(2)),
    realized_pnl: Number(kpis.totalRealizedPnL.toFixed(2)),
  };

  const { error: snapErr } = await supabase
    .from('daily_snapshots')
    .upsert(snapshotRow, { onConflict: 'user_id,snapshot_date' });

  if (snapErr) throw snapErr;
  console.log('EOD snapshot saved:', snapshotRow);
}

main().catch((err) => {
  console.error('EOD snapshot failed:', err);
  process.exit(1);
});
