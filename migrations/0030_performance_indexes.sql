-- Composite Postgres indexes for hot transaction history, held-send release
-- sweeps, and case-insensitive channel display-name lookups (#141).
--
-- Safe to run repeatedly on live Mainnet Supabase: every index uses
-- `create index if not exists` and does not mutate rows or table locks beyond
-- standard index build metadata.
--
-- Schema column notes verified against migrations 0004, 0015, and 0016:
--   1. public.tella_transactions(user_id, created_at desc) was introduced in
--      0004_transactions.sql; we keep an idempotent guard on that exact key
--      path and add (user_id, status, created_at desc) for status-filtered
--      history / spend-reservation lookups (0022_spend_reservation.sql).
--   2. public.tella_held_send tracks lifecycle state in column `state`
--      ('holding' | 'executing' | 'sent' | 'failed' | 'unknown' | 'cancelled'
--      per 0015_held_sends.sql), so the composite release-sweep index keys on
--      (state, release_at).
--   3. public.tella_user_channel(provider, lower(display_name)) accelerates
--      case-insensitive provider + display_name channel resolution while
--      skipping rows where cosmetic display_name is null.
--
-- Apply via Supabase SQL editor or:
--   psql "$SUPABASE_DATABASE_URL" -f migrations/0030_performance_indexes.sql

create index if not exists tella_transactions_user_id_created_at_idx
  on public.tella_transactions (user_id, created_at desc);

create index if not exists tella_transactions_user_status_created_at_idx
  on public.tella_transactions (user_id, status, created_at desc);

create index if not exists tella_held_send_state_release_at_idx
  on public.tella_held_send (state, release_at);

create index if not exists tella_user_channel_provider_lower_display_name_idx
  on public.tella_user_channel (provider, lower(display_name))
  where display_name is not null;
