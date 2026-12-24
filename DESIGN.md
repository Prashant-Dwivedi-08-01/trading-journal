# Design Document: Personal Indian Equity Trading Journal

## 1. Project Overview
Build a private, single-user, responsive web application (desktop and mobile) to track Indian equity trades (NSE/BSE), capital deployments, live portfolio valuation, active position risk, and historical performance.

### Core Requirements
* **Responsive Web UI:** Clean, fast interface with two primary views (**Portfolio View** and **Tradebook View**), optimized for both desktop browsers and mobile screens (installable as a PWA).
* **Active Risk Management:** Provide immediate visibility into current open risk across the portfolio. Allow manual entry of **Risk in ₹** (per share) for each open holding, auto-calculate **Total Risk**, and flag any position in red whenever its Total Risk exceeds **1.2% of Total Account Value**.
* **Data Entry:** Support importing trades and initial holdings from **Zerodha Console Excel/CSV files**, plus manual entry for individual trades and capital deposits/withdrawals.
* **Automatic Market Prices:** Automatically fetch live/latest NSE & BSE prices so all portfolio metrics (Current Value, Unrealized P&L, Day's P&L, Account Growth, Risk % of Account) calculate dynamically.
* **Zero-Cost Stack:** Built entirely on free tiers (**Cloudflare Pages**, **Supabase**, and **GitHub Actions**).

---

## 2. Tech Stack & Architecture

| Layer | Technology | Purpose |
| :--- | :--- | :--- |
| **Frontend** | HTML5, Tailwind CSS (CDN or Vite build), Vanilla ES6 Modules (or Alpine.js) | Lightweight, fast-loading responsive UI |
| **Charts** | Chart.js | Account growth curve (Portfolio Value vs. Net Capital) |
| **Excel/CSV Parsing** | SheetJS (`xlsx`) client-side | Parses Zerodha `.xlsx` and `.csv` exports directly in the browser |
| **Hosting & Serverless API** | Cloudflare Pages + Cloudflare Pages Functions | Static hosting + `/api/prices` serverless proxy to avoid browser CORS issues |
| **Database & Auth** | Supabase (PostgreSQL + Supabase Auth + RLS) | Persistent storage and single-user private login |
| **Scheduled Jobs** | GitHub Actions (Cron) | Daily EOD price refresh and portfolio snapshot at 3:45 PM IST (Mon–Fri); also keeps Supabase free tier active |

---

## 3. Repository Structure

```text
trading-journal/
├── DESIGN.md
├── package.json
├── .env.example
├── public/
│   ├── index.html               # App shell, Auth gate, Portfolio & Tradebook views
│   ├── manifest.json            # PWA manifest for mobile "Add to Home Screen"
│   ├── css/
│   │   └── styles.css           # Minimal custom styles (Tailwind utility overrides)
│   └── js/
│       ├── config.js            # Supabase client initialization
│       ├── auth.js              # Login/logout & session guard
│       ├── calc.js              # FIFO engine, holdings aggregation, P&L, capital & risk math
│       ├── importer.js          # SheetJS parser for Zerodha Tradebook & Holdings files
│       ├── api.js               # Supabase CRUD (incl. position_risk) & /api/prices client
│       ├── ui-portfolio.js      # Portfolio view rendering, inline risk inputs + Chart.js
│       ├── ui-tradebook.js      # Tradebook view rendering, filters, Add/Edit modals
│       └── app.js               # State management, tab routing, event wiring
├── functions/
│   └── api/
│       └── prices.js            # Cloudflare Pages Function: fetches NSE/BSE quotes
├── supabase/
│   └── schema.sql               # Tables, indexes, and Row-Level Security (RLS) policies
├── scripts/
│   └── eod-snapshot.mjs         # Node script run by GitHub Actions at 3:45 PM IST
└── .github/
    └── workflows/
        └── eod-snapshot.yml     # Weekday cron workflow
```

---

## 4. Database Schema & Security (`supabase/schema.sql`)

Use PostgreSQL in Supabase with **Row-Level Security (RLS)** enabled on all tables. All writes and reads require an authenticated user whose `auth.uid()` matches `user_id`. Public signups should be disabled in the Supabase dashboard after creating the single owner account.

```sql
-- 1. Trades Table (stores manual trades, Zerodha tradebook imports, and optional baseline holdings)
CREATE TABLE public.trades (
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
    source TEXT NOT NULL DEFAULT 'MANUAL' CHECK (source IN ('MANUAL', 'ZERODHA_TRADEBOOK', 'ZERODHA_HOLDINGS')),
    notes TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, trade_id)                    -- Prevents duplicate Zerodha imports
);

CREATE INDEX idx_trades_user_date ON public.trades (user_id, trade_date DESC);
CREATE INDEX idx_trades_user_symbol ON public.trades (user_id, symbol);

-- 2. Capital Ledger (tracks deposits and withdrawals to calculate true account growth)
CREATE TABLE public.capital_ledger (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    entry_date DATE NOT NULL,
    entry_type TEXT NOT NULL CHECK (entry_type IN ('DEPOSIT', 'WITHDRAWAL')),
    amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
    notes TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Price Cache (shared/cached latest market prices to avoid excessive API calls)
CREATE TABLE public.price_cache (
    symbol TEXT PRIMARY KEY,                      -- Format: RELIANCE.NS or RELIANCE.BO
    ltp NUMERIC(14, 4) NOT NULL,
    prev_close NUMERIC(14, 4),
    day_change NUMERIC(14, 4),
    day_change_pct NUMERIC(8, 4),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Daily Portfolio Snapshots (powers the Account Growth Chart)
CREATE TABLE public.daily_snapshots (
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

-- 5. Position Risk (manual current risk per share for each open holding)
CREATE TABLE public.position_risk (
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    symbol TEXT NOT NULL,
    exchange TEXT NOT NULL DEFAULT 'NSE' CHECK (exchange IN ('NSE', 'BSE')),
    risk_per_share NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (risk_per_share >= 0),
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
```

---

## 5. Financial Calculation Engine (`public/js/calc.js`)

All portfolio, P&L, and risk calculations must be deterministic and derived directly from `trades`, `capital_ledger`, `price_cache`, and `position_risk`.

### 5.1 Symbol Normalization
* Convert to uppercase and trim whitespace.
* Strip common NSE series suffixes (`-EQ`, `-BE`, `-BZ`, `-SM`) before building the quote ticker.
* Map exchange to Yahoo Finance suffix: `NSE` becomes `.NS` (e.g., `RELIANCE.NS`), `BSE` becomes `.BO`.

### 5.2 FIFO Holdings & Realized P&L Matching
Process all `trades` sorted chronologically by `trade_date ASC, created_at ASC`:
1. Maintain a FIFO queue of open buy lots per `(symbol, exchange)`: `{ qty, price, feePerShare }`.
2. On a **`BUY`**: Push lot onto the symbol's queue.
3. On a **`SELL`**:
   * Dequeue from the oldest buy lot(s) until the sold quantity is matched.
   * For each matched chunk:
     `realizedPnL += (sellPrice - buyPrice) * matchedQty - allocatedBuyFee - allocatedSellFee`
   * Annotate the sell trade in memory with its computed `realizedPnL` and `realizedPnLPct` for display in the Tradebook View.
4. Remaining lots in the queue form **Open Holdings**:
   * `openQty = sum(lot.qty)`
   * `investedValue = sum(lot.qty * lot.price)`
   * `avgBuyPrice = investedValue / openQty`

### 5.3 Portfolio KPI Formulas
* **Net Capital Deployed:** `SUM(DEPOSIT) - SUM(WITHDRAWAL)` from `capital_ledger`.
* **Current Holdings Value:** `SUM(openQty * ltp)` across all open holdings.
* **Unrealized P&L:** `Current Holdings Value - Invested Value` (and `% = (Unrealized P&L / Invested Value) * 100`).
* **Day's P&L:** `SUM(openQty * (ltp - prev_close))` across all open holdings.
* **Available Cash:** `Net Capital Deployed - Invested Value + Total Realized P&L - Total Unallocated Fees`.
* **Total Account Value:** `Current Holdings Value + Available Cash`.
* **Overall Account Growth (%):** `((Total Account Value - Net Capital Deployed) / Net Capital Deployed) * 100` (handle zero division gracefully).

### 5.4 Active Position Risk & 1.2% Red-Flag Rule
For each open holding (where `openQty > 0`), join its saved `risk_per_share` from `position_risk` (defaulting to `0` if not yet set):
* **Position Total Risk (₹):** `totalRisk = openQty * risk_per_share`
* **Position Risk (% of Account):** `riskPctOfAccount = totalAccountValue > 0 ? (totalRisk / totalAccountValue) * 100 : 0`
* **1.2% Per-Stock Risk Cap (₹):** `maxAllowedRiskPerStock = totalAccountValue * 0.012`
* **Red-Flag Breach Condition:** `isRiskBreached = totalAccountValue > 0 && totalRisk > maxAllowedRiskPerStock`
* **Excess Risk Over Cap (₹):** `excessRisk = isRiskBreached ? (totalRisk - maxAllowedRiskPerStock) : 0`

Portfolio-level risk rollups across all open holdings:
* **Total Open Risk (₹):** `totalPortfolioRisk = SUM(holding.totalRisk)`
* **Total Open Risk (% of Account):** `totalPortfolioRiskPct = totalAccountValue > 0 ? (totalPortfolioRisk / totalAccountValue) * 100 : 0`
* **Breached Positions Count:** `breachedPositionsCount = COUNT(holdings where isRiskBreached === true)`

*(Note: Once a position is fully closed and `openQty` reaches 0, it drops out of Open Holdings and automatically stops counting toward active portfolio risk. Trailing a stop-loss to breakeven/profit is represented by setting `risk_per_share = 0`.)*

---

## 6. Zerodha Excel/CSV Importer (`public/js/importer.js`)

Use **SheetJS (`xlsx`)** in the browser so files are parsed locally before uploading clean records to Supabase.

### 6.1 Dynamic Header Detection
Zerodha Console `.xlsx` exports include 10–15 metadata rows at the top (Client ID, Date Range, Logo). The parser **must not** assume row 1 is the header:
* Convert the first worksheet to a 2D array (`XLSX.utils.sheet_to_json(sheet, { header: 1 })`).
* Scan row-by-row to locate the header row:
  * **Tradebook detection:** Row contains `Symbol` and `Trade Date` (and `Trade Type` or `Order Execution Time`).
  * **Holdings detection:** Row contains `Symbol` and (`Quantity Available` or `Qty.`) and `Average Price`.

### 6.2 Column Mapping & Deduplication
* **Zerodha Tradebook Import:**
  * Map: `Symbol` to `symbol`, `Exchange` to `exchange` (default `NSE`), `Trade Type` (`buy`/`sell`) to `trade_type` (`BUY`/`SELL`), `Quantity` to `quantity`, `Price` to `price`, `Trade Date` to `trade_date` (`YYYY-MM-DD`), `Trade ID` to `trade_id`.
  * Set `source = 'ZERODHA_TRADEBOOK'`.
  * Upsert into `trades` with `onConflict: 'user_id,trade_id'` and `ignoreDuplicates: true` so re-importing overlapping date ranges never creates duplicate rows.
* **Zerodha Holdings Import (One-Time Baseline):**
  * Map: `Symbol` to `symbol`, `Quantity Available` (plus `Quantity Discrepant` / `Quantity Pledged` if present and non-zero) to `quantity`, `Average Price` to `price`.
  * Set `trade_type = 'BUY'`, `trade_date = today` (or user-selected baseline date), `source = 'ZERODHA_HOLDINGS'`, and generate a deterministic `trade_id` like `HOLDING_BASELINE_<SYMBOL>` to prevent duplicate baseline imports.

### 6.3 Preview Before Commit
Before writing to Supabase, display an **Import Preview Modal** showing:
* Detected file type (Tradebook vs. Holdings).
* Row count: valid rows ready to import, skipped/invalid rows, and estimated duplicates.
* A scrollable preview table of the first 10 parsed rows with a **Confirm Import** button.

---

## 7. Live Market Prices API & Daily EOD Cron

### 7.1 Cloudflare Pages Function (`functions/api/prices.js`)
* **Endpoint:** `GET /api/prices?symbols=RELIANCE.NS,TCS.NS,INFY.NS`
* **Behavior:**
  1. Parse and validate the comma-separated `symbols` query parameter (cap at 50 symbols per request).
  2. Fetch quotes concurrently from Yahoo Finance (`https://query1.finance.yahoo.com/v8/finance/chart/<SYMBOL>?interval=1d&range=2d`) with a standard `User-Agent` header.
  3. Extract `regularMarketPrice` (`ltp`) and `chartPreviousClose` (`prev_close`), compute `day_change` and `day_change_pct`.
  4. Return JSON map: `{ "RELIANCE.NS": { ltp, prev_close, day_change, day_change_pct, updated_at } }`.
  5. If an individual symbol fails, return `{ error: true }` for that symbol without failing the entire batch.
* **Client-Side Throttling:**
  * On Portfolio View load, read `price_cache` from Supabase first for instant rendering.
  * If any open holding's cached price is older than **2 minutes** (or user clicks **Refresh Prices**), call `/api/prices` for those symbols and upsert the fresh values back into `price_cache`.

### 7.2 Daily Snapshot & Keep-Alive Cron (`.github/workflows/eod-snapshot.yml`)
* **Schedule:** `15 10 * * 1-5` (3:45 PM IST, Monday–Friday, 15 minutes after NSE close) plus `workflow_dispatch` for manual testing.
* **Script (`scripts/eod-snapshot.mjs`):**
  1. Uses `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` (stored as GitHub Actions Secrets).
  2. Fetches all open holdings for the user, pulls closing prices from Yahoo Finance, updates `price_cache`.
  3. Runs the shared `calc.js` math and upserts today's valuation into `daily_snapshots`.
  4. Serves a dual purpose: builds the historical growth chart and guarantees the Supabase free tier never pauses due to 7-day inactivity.

---

## 8. UI / UX & Responsive Layout Specification

### 8.1 Design System
* **Theme:** Clean, high-contrast financial dashboard (default light mode with optional dark mode toggle; crisp slate neutrals, emerald green for profits, rose red for losses/risk breaches).
* **Currency Formatting:** Use `Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' })` for Indian comma grouping (e.g., `₹1,24,500.00`).
* **Navigation:**
  * **Desktop (768px and above):** Top navigation bar with App Title, tab switcher (`Portfolio` / `Tradebook`), `Refresh Prices` button with timestamp, and `Logout`.
  * **Mobile (below 768px):** Sticky top header with title + refresh icon, and a fixed bottom tab bar (`Portfolio`, `Tradebook`, `+ Add`).

### 8.2 Authentication Gate
* Unauthenticated visitors see a minimal centered **Sign In** card (Email + Password). No public registration link.

### 8.3 View 1: Portfolio View (Account Status)
1. **KPI Summary Grid** (2-column grid on mobile, 3–4 columns on desktop):
   * **Current Open Risk** *(Prominent Risk Card)*:
     * Primary value: `totalPortfolioRisk` in ₹ (e.g., `₹18,450.00`).
     * Sub-label: `totalPortfolioRiskPct` of Account Size (e.g., `2.46% of ₹7,50,000`) plus the current 1.2% single-stock cap in ₹.
     * Alert badge: When `breachedPositionsCount > 0`, display a rose-red alert pill (e.g., `2 positions > 1.2% cap`).
   * **Total Account Value** (with overall % growth badge)
   * **Current Holdings Value** vs. **Invested Value**
   * **Unrealized P&L** (₹ and %)
   * **Day's P&L** (₹ and %)
   * **Realized P&L** (₹)
   * **Available Cash** (with quick `+ Deposit / Withdraw` button)
2. **Account Growth Chart:**
   * Responsive **Chart.js** line chart plotting `total_account_value` vs. `net_capital` from `daily_snapshots` with timeframe toggles (`1M`, `3M`, `6M`, `1Y`, `ALL`).
3. **Open Holdings Section:**
   * **Desktop:** Sortable table with columns: `Symbol`, `Qty`, `Avg Buy`, `LTP`, `Day Chg %`, `Invested`, `Current Value`, `Unrealized P&L (₹ / %)`, **`Risk in ₹`**, and **`Total Risk`**.
     * **`Risk in ₹` Column:** Inline editable numeric input (`type="number"`, `step="0.05"`, `min="0"`) per holding. Auto-saves to `position_risk` via Supabase `upsert` on `blur` or `Enter`, immediately recalculating `Total Risk`, the 1.2% breach flag, and the top **Current Open Risk** KPI card without a page reload.
     * **`Total Risk` Column:** Displays `totalRisk` in ₹ with `riskPctOfAccount%` underneath.
       * **Normal (`<= 1.2%`):** Neutral slate text.
       * **Flagged (`> 1.2%`):** Bold rose-red text, light red cell highlight (`bg-rose-50 text-rose-700`), and a warning indicator icon. Hovering/tapping displays a tooltip with the exact excess amount above the 1.2% cap.
   * **Mobile:** Stacked cards per holding showing Symbol + LTP + P&L on the top row, Qty / Avg / Current Value in a compact 3-column sub-row, and a dedicated **Risk Strip** along the bottom of the card with the inline editable `Risk in ₹` input on the left and the live `Total Risk` pill (turning rose-red when `> 1.2%`) on the right.

### 8.4 View 2: Tradebook View (Past Trades)
1. **Action & Filter Toolbar:**
   * Search by symbol, filter by `Trade Type` (All / Buy / Sell), filter by date range.
   * Primary buttons: **`+ Add Trade`**, **`Import Zerodha`**, and **`Capital Ledger`** (to view/add deposits & withdrawals).
2. **Trade History List:**
   * **Desktop:** Table with `Date`, `Symbol`, `Type` (BUY/SELL pill), `Qty`, `Price`, `Fees`, `Total Value`, `Realized P&L` (for sells), `Source`, and `Edit / Delete` actions.
   * **Mobile:** Compact chronological cards with tap-to-expand notes and edit/delete buttons.

### 8.5 Modals / Slide-Over Drawers
* **Add / Edit Trade Modal:** Form fields for `Symbol`, `Exchange` (NSE/BSE), `Type` (BUY/SELL), `Trade Date`, `Quantity`, `Price`, `Fees` (optional, default 0), `Notes`. Live-calculates total trade value as the user types.
* **Capital Ledger Modal:** Add `DEPOSIT` or `WITHDRAWAL` with date, amount, and notes; shows list of past capital entries with delete option.
* **Import Zerodha Modal:** Drag-and-drop file zone accepting `.xlsx` and `.csv`, auto-detects Tradebook vs. Holdings, displays preview table, and commits via Supabase upsert.

---

## 9. Environment Variables (`.env.example`)

```env
# Frontend (Public / Safe for browser with RLS enabled)
PUBLIC_SUPABASE_URL=https://your-project-id.supabase.co
PUBLIC_SUPABASE_ANON_KEY=your-supabase-anon-key

# GitHub Actions Only (Never expose in frontend)
SUPABASE_SERVICE_ROLE_KEY=your-supabase-service-role-key
OWNER_USER_ID=your-supabase-auth-user-uuid
```

---

## 10. Implementation Plan & Verification Checklist for Agent

Execute in this order and verify each milestone before proceeding:

1. **Scaffold & Schema:** Create the folder structure, `supabase/schema.sql` (including `position_risk` and its RLS policy), `.env.example`, and `manifest.json`.
2. **Core Engine (`calc.js`):** Implement symbol normalization, FIFO matching, open holdings aggregation, portfolio KPI math, and the active risk engine (`totalRisk`, `riskPctOfAccount`, 1.2% `isRiskBreached` flag, and portfolio-level risk rollups). Write unit tests verifying partial sells, multiple buy lots, fees, zero-capital edge cases, and the exact 1.2% boundary condition (at 1.2% = not flagged; above 1.2% = flagged).
3. **Zerodha Importer (`importer.js`):** Implement dynamic header detection and parsing for both Zerodha Tradebook and Holdings `.xlsx`/`.csv` formats. Test with mock files containing 14+ leading metadata rows and duplicate `trade_id` entries.
4. **Prices API (`functions/api/prices.js`):** Implement the Cloudflare Pages Function to batch-fetch quotes from Yahoo Finance and verify JSON output for NSE (`.NS`) and BSE (`.BO`) tickers.
5. **UI & Views:** Build the Auth gate, Portfolio View (including the **Current Open Risk** KPI card, Chart.js graph, and responsive Holdings table/cards with inline editable **Risk in ₹** and red-flagged **Total Risk**), Tradebook View (filters, responsive table/cards), and all 3 modals (Add/Edit Trade, Capital Ledger, Zerodha Import Preview). Verify mobile layout at 375px width and desktop layout at 1280px+ width with no horizontal overflow.
6. **EOD Automation:** Implement `scripts/eod-snapshot.mjs` and `.github/workflows/eod-snapshot.yml`.