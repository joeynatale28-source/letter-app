-- AI access: three sensitive permissions of their own (edit signature, edit settings, send email). They are off for
-- every connection until you switch them on in Settings, and go off again whenever a connection is approved, revoked
-- or reconnected, so the Allow popup can never carry them.
alter table public.mail_mcp_grants add column if not exists can_signature boolean not null default false;
alter table public.mail_mcp_grants add column if not exists can_settings boolean not null default false;
alter table public.mail_mcp_grants add column if not exists can_send boolean not null default false;

create or replace function public.mail_mcp_sensitive_off() returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.can_signature := false; new.can_settings := false; new.can_send := false;
  elsif new.revoked_at is distinct from old.revoked_at or new.granted_at is distinct from old.granted_at
     or new.client_id is distinct from old.client_id or not new.can_read then
    new.can_signature := false; new.can_settings := false; new.can_send := false;
  end if;
  return new;
end $$;
drop trigger if exists mail_mcp_sensitive_off on public.mail_mcp_grants;
create trigger mail_mcp_sensitive_off before insert or update on public.mail_mcp_grants
  for each row execute function public.mail_mcp_sensitive_off();

-- Which account and recipients a logged action was about.
alter table public.mail_mcp_audit add column if not exists meta jsonb;
