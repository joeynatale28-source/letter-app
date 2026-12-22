-- AI access: a Search switch of its own, what last went wrong, one live connection per assistant, and a check the
-- Test connection button can read.
alter table public.mail_mcp_grants add column if not exists can_search boolean;   -- null = follow can_read
alter table public.mail_mcp_grants add column if not exists last_error text;
alter table public.mail_mcp_grants add column if not exists last_error_at timestamptz;

create or replace function public.mail_mcp_one_per_name() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.revoked_at is null then
    update public.mail_mcp_grants g set revoked_at = now()
     where g.user_id = new.user_id and g.client_id <> new.client_id and g.revoked_at is null
       and lower(coalesce(g.client_name, '')) = lower(coalesce(new.client_name, ''));
  end if;
  return new;
end $$;
drop trigger if exists mail_mcp_one_per_name on public.mail_mcp_grants;
create trigger mail_mcp_one_per_name after insert or update of granted_at on public.mail_mcp_grants
  for each row execute function public.mail_mcp_one_per_name();

-- The mail-mcp function names a refused assistant so the refusal can be shown on its row.
create or replace function public.mail_oauth_client_name(p_client_id text) returns text
language sql stable security definer set search_path = '' as $$
  select c.client_name from auth.oauth_clients c where c.id::text = p_client_id
$$;
revoke all on function public.mail_oauth_client_name(text) from public, anon, authenticated;
grant execute on function public.mail_oauth_client_name(text) to service_role;

-- Only about the caller's own connection.
create or replace function public.mail_mcp_check(p_client_id text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'approved', exists(select 1 from auth.oauth_consents c where c.user_id = auth.uid() and c.client_id::text = p_client_id and c.revoked_at is null),
    'signed_in', exists(select 1 from auth.sessions s where s.user_id = auth.uid() and s.oauth_client_id::text = p_client_id and (s.not_after is null or s.not_after > now())),
    'access', exists(select 1 from public.mail_mcp_grants g where g.user_id = auth.uid() and g.client_id = p_client_id and g.revoked_at is null and g.can_read))
$$;
revoke all on function public.mail_mcp_check(text) from public, anon;
grant execute on function public.mail_mcp_check(text) to authenticated;
