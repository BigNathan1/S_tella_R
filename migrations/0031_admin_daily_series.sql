-- Daily time series for the /admin growth charts (7-day / 30-day toggle).
--
-- Same rules as 0020_admin_analytics.sql: `stable`, a single SELECT, not
-- security definer. Read-only by construction.
--
-- One function, one round trip, every series bucketed in Postgres. Each
-- source table is aggregated ONCE (group by day) and the per-day results are
-- joined onto a generate_series of the window, rather than joining raw rows
-- onto every day — so the cost is one scan per table regardless of the
-- window length, and quiet days come back as explicit zeros instead of
-- vanishing (a chart that drops empty days compresses time).
--
-- Series:
--   sent_count / sent_usdc  Sends only, matching tella_admin_transaction_totals:
--                           counting received as well would double-count
--                           every tella-to-tella transfer.
--   new_wallets             Users whose sponsored wallet is active, by the day
--                           they signed up. There is no wallet-activation
--                           timestamp in the schema; the wallet is provisioned
--                           during onboarding, so sign-up day is the closest
--                           recorded date. The UI labels it that way.
--   telegram_new /          Channels verified that day, by provider. WhatsApp
--   whatsapp_new            is both of its providers (twilio, meta).
--
-- p_days is clamped to 1..90 so a bad argument can't request an unbounded
-- series. The window ends today (current_date) and is p_days long.
--
-- Apply via Supabase SQL editor or
-- `psql $SUPABASE_DB_URL -f migrations/0031_admin_daily_series.sql`.

create or replace function public.tella_admin_daily_series(p_days integer)
returns table (
  day date,
  sent_count bigint,
  sent_usdc numeric,
  new_wallets bigint,
  telegram_new bigint,
  whatsapp_new bigint
)
language sql
stable
as $$
  with bounds as (
    select (current_date - (greatest(1, least(coalesce(p_days, 30), 90)) - 1))::date
             as start_day
  ),
  days as (
    select d::date as day
      from bounds,
           generate_series(bounds.start_day, current_date, interval '1 day') as d
  ),
  sends as (
    select t.created_at::date as day,
           count(*) as n,
           sum(t.amount_usdc::numeric) as usdc
      from public.tella_transactions t, bounds
     where t.direction = 'sent'
       and t.created_at >= bounds.start_day
     group by 1
  ),
  wallets as (
    select u.created_at::date as day, count(*) as n
      from public.tella_users u, bounds
     where u.wallet_status = 'active'
       and u.created_at >= bounds.start_day
     group by 1
  ),
  channels as (
    select c.verified_at::date as day,
           count(*) filter (where c.provider = 'telegram') as tg,
           count(*) filter (where c.provider in ('twilio', 'meta')) as wa
      from public.tella_user_channel c, bounds
     where c.verified_at is not null
       and c.verified_at >= bounds.start_day
     group by 1
  )
  select
    days.day,
    coalesce(s.n, 0),
    coalesce(round(s.usdc, 2), 0),
    coalesce(w.n, 0),
    coalesce(ch.tg, 0),
    coalesce(ch.wa, 0)
  from days
  left join sends s on s.day = days.day
  left join wallets w on w.day = days.day
  left join channels ch on ch.day = days.day
  order by days.day;
$$;

-- Sanity check after applying:
--
--   select * from tella_admin_daily_series(7);
--   select count(*) from tella_admin_daily_series(30);  -- 30
