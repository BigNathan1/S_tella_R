-- Out-of-band SEP-0005 wallet export/backup & wallet import support.
-- Secret material is NEVER stored in plaintext or logged in audit rows.
--
-- Apply via: psql "$SUPABASE_DATABASE_URL" -f migrations/0030_wallet_key_management.sql

alter table public.tella_users
  add column if not exists wallet_mnemonic_encrypted text,
  add column if not exists wallet_backed_up_at timestamptz,
  add column if not exists wallet_imported_at timestamptz;

create table if not exists public.tella_wallet_key_event (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.tella_users (id) on delete cascade,
  action text not null check (action in ('export', 'import')),
  source text,
  public_key text not null,
  created_at timestamptz not null default now()
);

create index if not exists tella_wallet_key_event_user_idx
  on public.tella_wallet_key_event (user_id, created_at desc);

alter table public.tella_wallet_key_event enable row level security;
