-- Append-only, tamper-evident security audit log for user-facing security activity.
-- Records actor IP hash, event type, and timestamp — NEVER secrets or PINs.
--
-- Apply via: psql "$SUPABASE_DATABASE_URL" -f migrations/0030_security_audit_log.sql

create table if not exists public.tella_security_audit_log (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.tella_users (id) on delete cascade,
  event_type text not null check (
    event_type in (
      'pin_set',
      'pin_reset',
      'passkey_enrolled',
      'passkey_revoked',
      'account_frozen',
      'account_unfrozen',
      'delegate_authorized',
      'delegate_revoked'
    )
  ),
  actor_ip_hash text,
  prev_hash text,
  entry_hash text not null,
  created_at timestamptz not null default now()
);

create index if not exists tella_security_audit_log_user_idx
  on public.tella_security_audit_log (user_id, created_at desc);

alter table public.tella_security_audit_log enable row level security;

grant select, insert on public.tella_security_audit_log to service_role;

create or replace function public.prevent_security_audit_mutation()
returns trigger
language plpgsql
as $$
begin
  raise exception 'tella_security_audit_log is append-only';
end;
$$;

drop trigger if exists trg_tella_security_audit_append_only on public.tella_security_audit_log;
create trigger trg_tella_security_audit_append_only
  before update or delete on public.tella_security_audit_log
  for each row execute function public.prevent_security_audit_mutation();
