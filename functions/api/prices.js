/**
 * Cloudflare Pages Function: GET /api/prices?symbols=RELIANCE.NS,TCS.NS
 * Fetches live/latest NSE (.NS) and BSE (.BO) quotes from Yahoo Finance.
 */

const MAX_SYMBOLS = 50;
const SYMBOL_REGEX = /^(\^NSEI|\^NSEBANK|[A-Z0-9._&-]{1,24}\.(NS|BO))$/i;

async function fetchYahooQuote(symbol) {
  const hosts = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];
  let lastStatus = 500;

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

      if (!res.ok) {
        lastStatus = res.status;
        continue;
      }

      const data = await res.json();
      const meta = data?.chart?.result?.[0]?.meta;
      if (!meta || typeof meta.regularMarketPrice !== 'number') {
        continue;
      }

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
        ltp,
        prev_close: prevClose,
        day_change: Number(dayChange.toFixed(4)),
        day_change_pct: Number(dayChangePct.toFixed(4)),
        updated_at: new Date().toISOString(),
      };
    } catch {
      // Try next host
    }
  }

  return { error: true, status: lastStatus };
}

export async function onRequestGet(context) {
  const url = new URL(context.request.url);
  const rawSymbols = url.searchParams.get('symbols') || '';

  const symbols = [
    ...new Set(
      rawSymbols
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter((s) => SYMBOL_REGEX.test(s))
    ),
  ].slice(0, MAX_SYMBOLS);

  if (symbols.length === 0) {
    return new Response(
      JSON.stringify({ error: 'Provide up to 50 valid .NS, .BO, or index symbols via ?symbols=' }),
      {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  }

  const entries = await Promise.all(
    symbols.map(async (sym) => [sym, await fetchYahooQuote(sym)])
  );

  const result = Object.fromEntries(entries);

  return new Response(JSON.stringify(result), {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
  });
}
