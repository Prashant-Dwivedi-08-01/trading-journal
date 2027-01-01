import { computeFIFO, formatINR } from '../../public/js/calc.js';
import { isMarketHoursIST, evaluateSlAlerts, evaluatePriceAlerts } from './sl-check.js';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function supabaseFetch(env, path, options = {}) {
  const url = `${env.SUPABASE_URL.replace(/\/$/, '')}${path}`;
  const res = await fetch(url, {
    ...options,
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Supabase ${path} failed (${res.status}): ${body}`);
  }
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

async function fetchYahooQuote(symbol) {
  const hosts = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];
  for (const host of hosts) {
    const url = `https://${host}/v8/finance/chart/${encodeURIComponent(
      symbol
    )}?interval=1d&range=2d`;
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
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
    } catch {
      // Try next host
    }
  }
  return null;
}

async function getOwnerEmail(env) {
  if (env.ALERT_EMAIL_TO) return env.ALERT_EMAIL_TO;
  const user = await supabaseFetch(
    env,
    `/auth/v1/admin/users/${encodeURIComponent(env.OWNER_USER_ID)}`
  );
  if (!user?.email) {
    throw new Error('Could not resolve owner email from Supabase Auth');
  }
  return user.email;
}

async function sendResendEmail(env, toEmail, alerts) {
  const symbolsList = alerts.map((a) => a.symbol).join(', ');
  const subject = `Stop-Loss Alert: ${symbolsList}`;

  const rowsHtml = alerts
    .map(
      (a) => `
      <tr>
        <td style="padding:8px 12px;border-bottom:1px solid #e2e8f0;font-weight:600;">${a.symbol}</td>
        <td style="padding:8px 12px;border-bottom:1px solid #e2e8f0;text-align:right;">${Number(a.openQty.toFixed(4))}</td>
        <td style="padding:8px 12px;border-bottom:1px solid #e2e8f0;text-align:right;color:#e11d48;font-weight:600;">${formatINR(a.ltp)}</td>
        <td style="padding:8px 12px;border-bottom:1px solid #e2e8f0;text-align:right;">${formatINR(a.currentSL)}</td>
        <td style="padding:8px 12px;border-bottom:1px solid #e2e8f0;text-align:right;">${formatINR(a.avgBuyPrice)}</td>
      </tr>`
    )
    .join('');

  const html = `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a;max-width:600px;">
      <h2 style="margin:0 0 8px;color:#e11d48;">Stop-Loss Triggered</h2>
      <p style="margin:0 0 16px;font-size:14px;color:#475569;">
        The following open holding(s) reached or dropped below your Current SL price:
      </p>
      <table style="width:100%;border-collapse:collapse;font-size:13px;border:1px solid #e2e8f0;">
        <thead>
          <tr style="background:#f8fafc;text-align:left;color:#475569;">
            <th style="padding:8px 12px;">Symbol</th>
            <th style="padding:8px 12px;text-align:right;">Qty</th>
            <th style="padding:8px 12px;text-align:right;">LTP</th>
            <th style="padding:8px 12px;text-align:right;">Current SL</th>
            <th style="padding:8px 12px;text-align:right;">Avg Buy</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
      <p style="margin:16px 0 0;font-size:12px;color:#64748b;">
        This alert will not repeat unless you update your Current SL in Trading Journal.
      </p>
    </div>
  `;

  const text = alerts
    .map(
      (a) =>
        `${a.symbol} (Qty ${a.openQty}): LTP ${formatINR(a.ltp)} <= SL ${formatINR(a.currentSL)}`
    )
    .join('\n');

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: env.RESEND_FROM || 'Trading Journal <onboarding@resend.dev>',
      to: [toEmail],
      subject,
      html,
      text,
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Resend API error (${res.status}): ${errText}`);
  }
}

async function sendPriceAlertEmail(env, toEmail, alerts) {
  const symbolsList = alerts.map((a) => a.symbol).join(', ');
  const subject = `Price Alert: ${symbolsList}`;

  const rowsHtml = alerts
    .map((a) => {
      const condLabel = a.alertCondition === 'ABOVE' ? 'Above (&gt;)' : 'Below (&lt;)';
      const ltpColor = a.alertCondition === 'ABOVE' ? '#059669' : '#e11d48';
      return `
      <tr>
        <td style="padding:8px 12px;border-bottom:1px solid #e2e8f0;font-weight:600;">${escapeHtml(a.symbol)}</td>
        <td style="padding:8px 12px;border-bottom:1px solid #e2e8f0;">${condLabel}</td>
        <td style="padding:8px 12px;border-bottom:1px solid #e2e8f0;text-align:right;color:${ltpColor};font-weight:600;">${formatINR(a.ltp)}</td>
        <td style="padding:8px 12px;border-bottom:1px solid #e2e8f0;text-align:right;">${formatINR(a.alertPrice)}</td>
      </tr>`;
    })
    .join('');

  const html = `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a;max-width:600px;">
      <h2 style="margin:0 0 8px;color:#d97706;">Price Alert Triggered</h2>
      <p style="margin:0 0 16px;font-size:14px;color:#475569;">
        The following stock(s) met your price alert condition:
      </p>
      <table style="width:100%;border-collapse:collapse;font-size:13px;border:1px solid #e2e8f0;">
        <thead>
          <tr style="background:#f8fafc;text-align:left;color:#475569;">
            <th style="padding:8px 12px;">Symbol</th>
            <th style="padding:8px 12px;">Condition</th>
            <th style="padding:8px 12px;text-align:right;">LTP</th>
            <th style="padding:8px 12px;text-align:right;">Alert Price</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
      <p style="margin:16px 0 0;font-size:12px;color:#64748b;">
        This alert will not repeat unless you edit or re-save the price alert in Trading Journal.
      </p>
    </div>
  `;

  const text = alerts
    .map(
      (a) =>
        `${a.symbol}: LTP ${formatINR(a.ltp)} ${a.alertCondition === 'ABOVE' ? '>' : '<'} ${formatINR(
          a.alertPrice
        )}`
    )
    .join('\n');

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: env.RESEND_FROM || 'Trading Journal <onboarding@resend.dev>',
      to: [toEmail],
      subject,
      html,
      text,
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Resend API error (${res.status}): ${errText}`);
  }
}

async function runAlertCheck(env, { force = false } = {}) {
  if (!force && !isMarketHoursIST(new Date())) {
    return { status: 'skipped_outside_market_hours' };
  }

  const userId = env.OWNER_USER_ID;
  const [trades, positionRisk] = await Promise.all([
    supabaseFetch(
      env,
      `/rest/v1/trades?user_id=eq.${encodeURIComponent(userId)}&select=*`
    ),
    supabaseFetch(
      env,
      `/rest/v1/position_risk?user_id=eq.${encodeURIComponent(userId)}&select=*`
    ),
  ]);

  const { holdings } = computeFIFO(trades || []);
  const watchedSymbols = new Set(
    (positionRisk || [])
      .filter((r) => Number(r.risk_per_share) > 0 || Number(r.alert_price) > 0)
      .map((r) => r.symbol)
  );

  const watchedHoldings = holdings.filter((h) => watchedSymbols.has(h.symbol));
  if (watchedHoldings.length === 0) {
    return { status: 'no_holdings_watched', checked: 0, slAlerted: 0, priceAlerted: 0 };
  }

  const tickers = [...new Set(watchedHoldings.map((h) => h.ticker))];
  const quotes = (await Promise.all(tickers.map(fetchYahooQuote))).filter(Boolean);

  if (quotes.length > 0) {
    await supabaseFetch(env, '/rest/v1/price_cache?on_conflict=symbol', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify(quotes),
    });
  }

  const priceMap = new Map(quotes.map((q) => [q.symbol, q]));
  const slAlerts = evaluateSlAlerts({ holdings: watchedHoldings, positionRisk, priceMap });
  const priceAlerts = evaluatePriceAlerts({ holdings: watchedHoldings, positionRisk, priceMap });

  if (slAlerts.length === 0 && priceAlerts.length === 0) {
    return { status: 'ok', checked: tickers.length, slAlerted: 0, priceAlerted: 0 };
  }

  const toEmail = await getOwnerEmail(env);
  const nowISO = new Date().toISOString();

  if (slAlerts.length > 0) {
    await sendResendEmail(env, toEmail, slAlerts);
    const slUpdates = slAlerts.map((a) => ({
      user_id: userId,
      symbol: a.symbol,
      exchange: a.exchange,
      risk_per_share: a.currentSL,
      sl_alert_sent_at: nowISO,
      sl_alert_sl_value: a.currentSL,
      updated_at: nowISO,
    }));
    await supabaseFetch(env, '/rest/v1/position_risk?on_conflict=user_id,symbol,exchange', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify(slUpdates),
    });
  }

  if (priceAlerts.length > 0) {
    await sendPriceAlertEmail(env, toEmail, priceAlerts);
    const priceUpdates = priceAlerts.map((a) => ({
      user_id: userId,
      symbol: a.symbol,
      exchange: a.exchange,
      alert_price: a.alertPrice,
      alert_condition: a.alertCondition,
      price_alert_sent_at: nowISO,
      price_alert_value: a.alertPrice,
      updated_at: nowISO,
    }));
    await supabaseFetch(env, '/rest/v1/position_risk?on_conflict=user_id,symbol,exchange', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify(priceUpdates),
    });
  }

  return {
    status: 'alerted',
    checked: tickers.length,
    slAlerted: slAlerts.length,
    slSymbols: slAlerts.map((a) => a.symbol),
    priceAlerted: priceAlerts.length,
    priceSymbols: priceAlerts.map((a) => a.symbol),
  };
}

async function sendNotesReminderEmail(env, toEmail, notes) {
  const subject = `Trading Journal: ${notes.length} Pending Follow-up Note${
    notes.length === 1 ? '' : 's'
  }`;

  const listHtml = notes
    .map(
      (n) =>
        `<li style="margin-bottom:8px;line-height:1.5;color:#0f172a;">${escapeHtml(
          n.content
        )}</li>`
    )
    .join('');

  const html = `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a;max-width:600px;">
      <h2 style="margin:0 0 8px;color:#d97706;">Pending Follow-up Notes</h2>
      <p style="margin:0 0 14px;font-size:14px;color:#475569;">
        You have <strong>${notes.length}</strong> pending follow-up note${
    notes.length === 1 ? '' : 's'
  } in your Trading Journal:
      </p>
      <ul style="padding-left:20px;margin:0 0 16px;font-size:14px;">
        ${listHtml}
      </ul>
      <p style="margin:0;font-size:12px;color:#64748b;">
        Mark items done in Trading Journal to stop receiving this daily reminder.
      </p>
    </div>
  `;

  const text = notes.map((n, i) => `${i + 1}. ${n.content}`).join('\n');

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: env.RESEND_FROM || 'Trading Journal <onboarding@resend.dev>',
      to: [toEmail],
      subject,
      html,
      text,
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Resend API error (${res.status}): ${errText}`);
  }
}

async function runNotesReminder(env) {
  const userId = env.OWNER_USER_ID;
  const notes = await supabaseFetch(
    env,
    `/rest/v1/follow_up_notes?user_id=eq.${encodeURIComponent(
      userId
    )}&select=*&order=created_at.asc`
  );

  if (!notes || notes.length === 0) {
    return { status: 'no_pending_notes', count: 0 };
  }

  const toEmail = await getOwnerEmail(env);
  await sendNotesReminderEmail(env, toEmail, notes);

  return {
    status: 'notes_reminded',
    count: notes.length,
  };
}

export default {
  async scheduled(event, env, ctx) {
    if (event.cron === '35 14 * * *') {
      ctx.waitUntil(runNotesReminder(env));
    } else {
      ctx.waitUntil(runAlertCheck(env));
    }
  },

  // Optional HTTP trigger for manual testing (requires ?secret=ALERT_TEST_SECRET)
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!env.ALERT_TEST_SECRET || url.searchParams.get('secret') !== env.ALERT_TEST_SECRET) {
      return new Response('Unauthorized', { status: 401 });
    }
    const type = url.searchParams.get('type');
    if (type === 'notes') {
      const result = await runNotesReminder(env);
      return new Response(JSON.stringify(result, null, 2), {
        headers: { 'Content-Type': 'application/json' },
      });
    }
    const force = url.searchParams.get('force') === '1';
    const result = await runAlertCheck(env, { force });
    return new Response(JSON.stringify(result, null, 2), {
      headers: { 'Content-Type': 'application/json' },
    });
  },
};
