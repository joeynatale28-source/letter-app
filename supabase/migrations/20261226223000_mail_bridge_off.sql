-- Proton and Bridge were taken out again. Their two tables (mail_bridge, mail_bridge_commands) stay, empty and unused.
create or replace function public.mail_sync_claim(p_gap_ms int default 0, p_user uuid default null, p_account uuid default null, p_limit int default 50)
returns jsonb language sql volatile security definer set search_path = '' as $$
  with due as (
    select id from public.mail_accounts
    where status <> 'reauth' and (p_user is null or user_id = p_user) and (p_account is null or id = p_account)
      and (p_gap_ms <= 0 or last_sync_at is null or last_sync_at < now() - make_interval(secs => p_gap_ms / 1000.0))
      -- The timer visits a quiet IMAP mailbox less often; a person asking never waits.
      and (p_user is not null or p_account is not null or coalesce((sync_state ->> 'nextAt')::numeric, 0) <= extract(epoch from now()) * 1000)
    order by last_sync_at nulls first limit p_limit for update skip locked
  ), got as (
    update public.mail_accounts a set last_sync_at = now() from due where a.id = due.id
    returning a.id, a.user_id, a.provider, a.email, a.status, a.sync_state, a.scopes, a.created_at, a.last_sync_ok_at, a.server
  )
  select coalesce(jsonb_agg(to_jsonb(got) || jsonb_build_object('token', (select to_jsonb(t) from public.mail_account_tokens t where t.account_id = got.id))), '[]') from got
$$;
