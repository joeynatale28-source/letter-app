-- Proton through Proton Mail Bridge (functions/mail/bridge.ts): the pairing of the connector on the owner's Mac, and
-- what Letter asks it to do. Only the mail function (service role) reads or writes either.
create table if not exists public.mail_bridge (
  account_id uuid primary key references public.mail_accounts(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  token_hash text not null unique,
  created_at timestamptz not null default now()
);
create table if not exists public.mail_bridge_commands (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.mail_accounts(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('modify', 'send', 'attachment')),
  payload jsonb,
  status text not null default 'queued' check (status in ('queued', 'taken', 'done', 'failed')),
  result jsonb,
  created_at timestamptz not null default now()
);
create index if not exists mail_bridge_commands_next on public.mail_bridge_commands (account_id, status, created_at);
alter table public.mail_bridge enable row level security;
alter table public.mail_bridge_commands enable row level security;
revoke all on public.mail_bridge, public.mail_bridge_commands from anon, authenticated;
grant all on public.mail_bridge, public.mail_bridge_commands to service_role;

-- The timer leaves Bridge accounts to the Mac, and visits a quiet IMAP mailbox less often.
create or replace function public.mail_sync_claim(p_gap_ms int default 0, p_user uuid default null, p_account uuid default null, p_limit int default 50)
returns jsonb language sql volatile security definer set search_path = '' as $$
  with due as (
    select id from public.mail_accounts
    where status <> 'reauth' and (p_user is null or user_id = p_user) and (p_account is null or id = p_account)
      and (p_gap_ms <= 0 or last_sync_at is null or last_sync_at < now() - make_interval(secs => p_gap_ms / 1000.0))
      and not coalesce(server ? 'bridge', false)
      and (p_user is not null or p_account is not null or coalesce((sync_state ->> 'nextAt')::numeric, 0) <= extract(epoch from now()) * 1000)
    order by last_sync_at nulls first limit p_limit for update skip locked
  ), got as (
    update public.mail_accounts a set last_sync_at = now() from due where a.id = due.id
    returning a.id, a.user_id, a.provider, a.email, a.status, a.sync_state, a.scopes, a.created_at, a.last_sync_ok_at, a.server
  )
  select coalesce(jsonb_agg(to_jsonb(got) || jsonb_build_object('token', (select to_jsonb(t) from public.mail_account_tokens t where t.account_id = got.id))), '[]') from got
$$;
revoke all on function public.mail_sync_claim(int, uuid, uuid, int) from public, anon, authenticated;
grant execute on function public.mail_sync_claim(int, uuid, uuid, int) to service_role;
