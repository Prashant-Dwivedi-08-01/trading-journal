# Free-Tier Usage & Rate Limits

This document summarizes the scheduled jobs, free-tier quotas, and estimated usage for the Trading Journal stack.

## Scheduled Jobs

| Job | Platform | Schedule (Cron) | Schedule (IST) | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| **SL Alert Check** | Cloudflare Worker | `* 3-10 * * 1-5` | Every 1 min, Mon–Fri (`09:15–15:30` IST active window) | Refreshes LTPs for holdings with `Current SL > 0`, updates `price_cache`, and sends a one-time email if `LTP <= Current SL`. |
| **Follow-up Notes Reminder** | Cloudflare Worker | `35 14 * * *` | Daily at `8:05 PM` IST | Emails pending items from `follow_up_notes` if the list is non-empty. |
| **Daily EOD Snapshot** | GitHub Actions | `15 10 * * 1-5` | Mon–Fri at `3:45 PM` IST | Refreshes closing prices and saves today's portfolio valuation to `daily_snapshots`. |

---

## Service Limits vs. Estimated Usage

| Service | Free-Tier Limit | Estimated Usage | Headroom / Notes |
| :--- | :--- | :--- | :--- |
| **Cloudflare Workers** *(SL + Notes cron)* | **100,000 req/day**<br>10 ms CPU/run | **481 runs/day** (Mon–Fri)<br>`< 1 ms` CPU/run | `< 0.5%` of daily limit. Network `fetch()` wait time does not count against the 10 ms CPU limit. |
| **Cloudflare Pages** *(UI + `/api/prices`, `/api/config`)* | **Unlimited** static requests<br>100,000 Function req/day | ~10–50 Function req/day | `< 0.05%` of daily limit. |
| **Supabase** *(PostgreSQL + Auth)* | **500 MB** DB<br>**5 GB/month** egress | `< 1 MB` DB<br>**~30–50 MB/month** egress | `~1%` of monthly egress (primarily from the 1-min Worker polling `trades` and `position_risk`). |
| **Resend** *(Email)* | **100 emails/day**<br>**3,000 emails/month** | **0–5 emails/day** | `< 5%` of daily limit (SL alerts are deduplicated per SL value; notes reminder sends at most 1 email/day). |
| **GitHub Actions** *(EOD snapshot)* | **2,000 min/month** *(private repo)* | **~11 min/month** (22 weekdays × ~30 sec) | `< 0.6%` of monthly limit. |
| **Yahoo Finance** *(Market Quotes)* | Unofficial / no published SLA | 1 fetch/min per holding with `SL > 0` | **Only potential bottleneck:** Light for 5–20 stocks; at 30+ stocks every minute, Yahoo may occasionally return `429` (mitigated by `query1` → `query2` fallback). |

---

## Tuning Tips
- **Reduce Yahoo Finance / Supabase polling:** Change `* 3-10 * * 1-5` in `workers/sl-alert/wrangler.toml` to `*/2 3-10 * * 1-5` (every 2 minutes) or `*/5 3-10 * * 1-5` (every 5 minutes) to cut Worker, Supabase, and Yahoo requests by 50–80%.
- **Client-side price cache:** The browser UI reads `price_cache` first and only calls `/api/prices` if cached quotes are older than 2 minutes (or when manually refreshed).
