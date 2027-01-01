import { getSupabase } from './config.js';

const PRICE_STALE_MS = 2 * 60 * 1000; // 2 minutes client-side throttle

/**
 * Fetch all core datasets for the authenticated user in parallel.
 * @param {string} userId
 */
export async function fetchAllUserData(userId) {
  const supabase = await getSupabase();
  const [tradesRes, capitalRes, priceRes, snapshotsRes, riskRes, notesRes] = await Promise.all([
    supabase
      .from('trades')
      .select('*')
      .eq('user_id', userId)
      .order('trade_date', { ascending: false })
      .order('created_at', { ascending: false }),
    supabase
      .from('capital_ledger')
      .select('*')
      .eq('user_id', userId)
      .order('entry_date', { ascending: false })
      .order('created_at', { ascending: false }),
    supabase.from('price_cache').select('*'),
    supabase
      .from('daily_snapshots')
      .select('*')
      .eq('user_id', userId)
      .order('snapshot_date', { ascending: true }),
    supabase.from('position_risk').select('*').eq('user_id', userId),
    supabase
      .from('follow_up_notes')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: true }),
  ]);

  for (const res of [tradesRes, capitalRes, priceRes, snapshotsRes, riskRes]) {
    if (res.error) throw res.error;
  }

  return {
    trades: tradesRes.data || [],
    capitalLedger: capitalRes.data || [],
    priceCache: priceRes.data || [],
    snapshots: snapshotsRes.data || [],
    positionRisk: riskRes.data || [],
    notes: notesRes.error ? [] : notesRes.data || [],
  };
}

/**
 * Create or update a manual/edited trade.
 */
export async function saveTrade(userId, trade, editId = null) {
  const supabase = await getSupabase();
  const payload = {
    user_id: userId,
    symbol: trade.symbol,
    exchange: trade.exchange,
    trade_type: trade.trade_type,
    quantity: trade.quantity,
    price: trade.price,
    fees: trade.fees ?? 0,
    trade_date: trade.trade_date,
    executed_at: trade.executed_at || null,
    notes: trade.notes || null,
    source: trade.source || 'MANUAL',
  };

  const runSave = async (body) => {
    if (editId) {
      return supabase
        .from('trades')
        .update(body)
        .eq('id', editId)
        .eq('user_id', userId)
        .select()
        .single();
    }
    return supabase.from('trades').insert(body).select().single();
  };

  let { data, error } = await runSave(payload);
  if (error && String(error.message || '').includes('executed_at')) {
    const { executed_at: _omit, ...fallback } = payload;
    ({ data, error } = await runSave(fallback));
  }
  if (error) throw error;
  return data;
}

/**
 * Delete a trade by ID.
 */
export async function deleteTrade(userId, tradeId) {
  const supabase = await getSupabase();
  const { error } = await supabase
    .from('trades')
    .delete()
    .eq('id', tradeId)
    .eq('user_id', userId);
  if (error) throw error;
}

/**
 * Delete all trade entries/exits for a given symbol (e.g., removing a closed trade from Tradebook).
 */
export async function deleteTradesForSymbol(userId, symbol) {
  const supabase = await getSupabase();
  const { error } = await supabase
    .from('trades')
    .delete()
    .eq('user_id', userId)
    .eq('symbol', symbol);
  if (error) throw error;
}

/**
 * Bulk upsert Zerodha imported trades with deduplication on (user_id, trade_id).
 */
export async function importTradesBatch(userId, records) {
  const supabase = await getSupabase();
  const rows = records.map((r) => ({
    ...r,
    user_id: userId,
  }));

  let { data, error } = await supabase
    .from('trades')
    .upsert(rows, {
      onConflict: 'user_id,trade_id',
      ignoreDuplicates: true,
    })
    .select();

  if (error && String(error.message || '').includes('executed_at')) {
    const fallbackRows = rows.map(({ executed_at: _omit, ...rest }) => rest);
    ({ data, error } = await supabase
      .from('trades')
      .upsert(fallbackRows, {
        onConflict: 'user_id,trade_id',
        ignoreDuplicates: true,
      })
      .select());
  }

  if (error) throw error;
  return data || [];
}

/**
 * Add a capital deposit or withdrawal entry.
 */
export async function addCapitalEntry(userId, entry) {
  const supabase = await getSupabase();
  const { data, error } = await supabase
    .from('capital_ledger')
    .insert({
      user_id: userId,
      entry_date: entry.entry_date,
      entry_type: entry.entry_type,
      amount: entry.amount,
      notes: entry.notes || null,
    })
    .select()
    .single();
  if (error) throw error;
  return data;
}

/**
 * Delete a capital ledger entry.
 */
export async function deleteCapitalEntry(userId, entryId) {
  const supabase = await getSupabase();
  const { error } = await supabase
    .from('capital_ledger')
    .delete()
    .eq('id', entryId)
    .eq('user_id', userId);
  if (error) throw error;
}

/**
 * Upsert risk_per_share for an open holding.
 */
export async function upsertPositionRisk(userId, symbol, exchange, riskPerShare) {
  const supabase = await getSupabase();
  const payload = {
    user_id: userId,
    symbol,
    exchange,
    risk_per_share: Math.max(0, Number(riskPerShare) || 0),
    sl_alert_sent_at: null,
    sl_alert_sl_value: null,
    updated_at: new Date().toISOString(),
  };

  let { data, error } = await supabase
    .from('position_risk')
    .upsert(payload, { onConflict: 'user_id,symbol,exchange' })
    .select()
    .single();

  if (error && String(error.message || '').includes('sl_alert_')) {
    const { sl_alert_sent_at: _a, sl_alert_sl_value: _b, ...fallback } = payload;
    ({ data, error } = await supabase
      .from('position_risk')
      .upsert(fallback, { onConflict: 'user_id,symbol,exchange' })
      .select()
      .single());
  }

  if (error) throw error;
  return data;
}

/**
 * Upsert or clear a stock's price alert on position_risk (preserves existing risk_per_share).
 */
export async function upsertPriceAlert(
  userId,
  symbol,
  exchange,
  { alertPrice = null, alertCondition = null, currentSL = 0 } = {}
) {
  const supabase = await getSupabase();
  const payload = {
    user_id: userId,
    symbol,
    exchange,
    risk_per_share: Math.max(0, Number(currentSL) || 0),
    alert_price: alertPrice && alertPrice > 0 ? Number(alertPrice) : null,
    alert_condition: alertPrice && alertPrice > 0 ? alertCondition : null,
    price_alert_sent_at: null,
    price_alert_value: null,
    updated_at: new Date().toISOString(),
  };

  const { data, error } = await supabase
    .from('position_risk')
    .upsert(payload, { onConflict: 'user_id,symbol,exchange' })
    .select()
    .single();

  if (error) throw error;
  return data;
}

/**
 * Add a follow-up note.
 */
export async function addFollowUpNote(userId, content) {
  const supabase = await getSupabase();
  const { data, error } = await supabase
    .from('follow_up_notes')
    .insert({ user_id: userId, content })
    .select()
    .single();
  if (error) throw error;
  return data;
}

/**
 * Delete a follow-up note by ID.
 */
export async function deleteFollowUpNote(userId, noteId) {
  const supabase = await getSupabase();
  const { error } = await supabase
    .from('follow_up_notes')
    .delete()
    .eq('id', noteId)
    .eq('user_id', userId);
  if (error) throw error;
}

/**
 * Refresh live prices via /api/prices and upsert into Supabase price_cache.
 * Respects 2-minute staleness unless force=true.
 * @param {string[]} tickers - e.g. ['RELIANCE.NS', 'TCS.NS']
 * @param {Array<Object>} currentPriceCache
 * @param {boolean} [force=false]
 */
export async function refreshPricesIfNeeded(tickers, currentPriceCache, force = false) {
  if (!tickers || tickers.length === 0) return { updated: [], skipped: true };

  const now = Date.now();
  const cacheMap = new Map((currentPriceCache || []).map((p) => [p.symbol, p]));

  const staleTickers = force
    ? [...new Set(tickers)]
    : [...new Set(tickers)].filter((t) => {
        const cached = cacheMap.get(t);
        if (!cached || !cached.updated_at) return true;
        return now - new Date(cached.updated_at).getTime() > PRICE_STALE_MS;
      });

  if (staleTickers.length === 0) {
    return { updated: [], skipped: true };
  }

  // Batch in chunks of 50 (API limit)
  const freshRows = [];
  for (let i = 0; i < staleTickers.length; i += 50) {
    const chunk = staleTickers.slice(i, i + 50);
    const res = await fetch(`/api/prices?symbols=${encodeURIComponent(chunk.join(','))}`);
    if (!res.ok) {
      throw new Error(`Price API returned ${res.status}`);
    }
    const json = await res.json();
    for (const [sym, quote] of Object.entries(json)) {
      if (quote && !quote.error && typeof quote.ltp === 'number') {
        freshRows.push({
          symbol: sym,
          ltp: quote.ltp,
          prev_close: quote.prev_close ?? quote.ltp,
          day_change: quote.day_change ?? 0,
          day_change_pct: quote.day_change_pct ?? 0,
          updated_at: quote.updated_at || new Date().toISOString(),
        });
      }
    }
  }

  if (freshRows.length > 0) {
    const supabase = await getSupabase();
    const { error } = await supabase
      .from('price_cache')
      .upsert(freshRows, { onConflict: 'symbol' });
    if (error) throw error;
  }

  return { updated: freshRows, skipped: false };
}
