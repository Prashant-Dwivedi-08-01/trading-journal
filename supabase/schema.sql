-- Personal Indian Equity Trading Journal Schema
-- Run this in Supabase SQL Editor (https://supabase.com/dashboard/project/_/sql)

-- 1. Trades Table (stores manual trades, Zerodha tradebook imports, and optional baseline holdings)
CREATE TABLE IF NOT EXISTS public.trades (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    trade_id TEXT,                                -- Zerodha trade_id for deduplication (NULL for manual)
    symbol TEXT NOT NULL,                         -- Normalized uppercase symbol (e.g., RELIANCE, TCS)
    exchange TEXT NOT NULL DEFAULT 'NSE' CHECK (exchange IN ('NSE', 'BSE')),
    trade_type TEXT NOT NULL CHECK (trade_type IN ('BUY', 'SELL')),
    quantity NUMERIC(14, 4) NOT NULL CHECK (quantity > 0),
    price NUMERIC(14, 4) NOT NULL CHECK (price >= 0),
    fees NUMERIC(12, 2) NOT NULL DEFAULT 0,       -- Brokerage, STT, stamp duty, GST
    trade_date DATE NOT NULL,
    executed_at TIMESTAMPTZ,                      -- Optional execution timestamp (date + time)
    source TEXT NOT NULL DEFAULT 'MANUAL' CHECK (source IN ('MANUAL', 'ZERODHA_TRADEBOOK', 'ZERODHA_HOLDINGS')),
    notes TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, trade_id)                    -- Prevents duplicate Zerodha imports
);

CREATE INDEX IF NOT EXISTS idx_trades_user_date ON public.trades (user_id, trade_date DESC);
CREATE INDEX IF NOT EXISTS idx_trades_user_symbol ON public.trades (user_id, symbol);

-- 2. Capital Ledger (tracks deposits and withdrawals to calculate true account growth)
CREATE TABLE IF NOT EXISTS public.capital_ledger (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    entry_date DATE NOT NULL,
    entry_type TEXT NOT NULL CHECK (entry_type IN ('DEPOSIT', 'WITHDRAWAL')),
    amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
    notes TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_capital_user_date ON public.capital_ledger (user_id, entry_date DESC);

-- 3. Price Cache (shared/cached latest market prices to avoid excessive API calls)
CREATE TABLE IF NOT EXISTS public.price_cache (
    symbol TEXT PRIMARY KEY,                      -- Format: RELIANCE.NS or RELIANCE.BO
    ltp NUMERIC(14, 4) NOT NULL,
    prev_close NUMERIC(14, 4),
    day_change NUMERIC(14, 4),
    day_change_pct NUMERIC(8, 4),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Daily Portfolio Snapshots (powers the Account Growth Chart)
CREATE TABLE IF NOT EXISTS public.daily_snapshots (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    snapshot_date DATE NOT NULL,
    net_capital NUMERIC(14, 2) NOT NULL,          -- Total Deposits - Total Withdrawals
    invested_value NUMERIC(14, 2) NOT NULL,       -- Cost basis of open holdings
    current_value NUMERIC(14, 2) NOT NULL,        -- Market value of open holdings
    cash_balance NUMERIC(14, 2) NOT NULL,         -- Net Capital - Invested + Realized P&L
    total_account_value NUMERIC(14, 2) NOT NULL,  -- Current Value + Cash Balance
    unrealized_pnl NUMERIC(14, 2) NOT NULL,
    realized_pnl NUMERIC(14, 2) NOT NULL,
    UNIQUE (user_id, snapshot_date)
);

CREATE INDEX IF NOT EXISTS idx_snapshots_user_date ON public.daily_snapshots (user_id, snapshot_date ASC);

-- 5. Position Risk (manual current risk per share for each open holding)
CREATE TABLE IF NOT EXISTS public.position_risk (
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    symbol TEXT NOT NULL,
    exchange TEXT NOT NULL DEFAULT 'NSE' CHECK (exchange IN ('NSE', 'BSE')),
    risk_per_share NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (risk_per_share >= 0),
    sl_alert_sent_at TIMESTAMPTZ,
    sl_alert_sl_value NUMERIC(14, 4),
    alert_price NUMERIC(14, 4) CHECK (alert_price >= 0),
    alert_condition TEXT CHECK (alert_condition IN ('ABOVE', 'BELOW')),
    price_alert_sent_at TIMESTAMPTZ,
    price_alert_value NUMERIC(14, 4),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, symbol, exchange)
);

-- Enable RLS on all tables
ALTER TABLE public.trades ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.capital_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.price_cache ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.daily_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.position_risk ENABLE ROW LEVEL SECURITY;

-- RLS Policies (Owner-only access)
CREATE POLICY "Owner full access trades" ON public.trades
    FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Owner full access capital" ON public.capital_ledger
    FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Owner full access snapshots" ON public.daily_snapshots
    FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Owner full access position_risk" ON public.position_risk
    FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Authenticated read/write price_cache" ON public.price_cache
    FOR ALL USING (auth.role() = 'authenticated') WITH CHECK (auth.role() = 'authenticated');

-- 6. Follow-up Notes (pending reminders; EOD email sent when non-empty)
CREATE TABLE IF NOT EXISTS public.follow_up_notes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notes_user_created ON public.follow_up_notes (user_id, created_at ASC);

ALTER TABLE public.follow_up_notes ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Owner full access follow_up_notes" ON public.follow_up_notes
    FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
