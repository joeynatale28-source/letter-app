-- Scheduled sync: pg_cron calls the mail Edge Function every 2 minutes.
-- The shared secret is generated inside the database and kept in Vault, so no person or tool ever sees it.
-- The function reads it back through mail_cron_secret(), which only the service role may call.
create extension if not exists pg_cron;
create extension if not exists pg_net;

do $$
begin
  if not exists (select 1 from vault.secrets where name = 'mail_cron_secret') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'mail_cron_secret', 'Letter: shared secret for the scheduled mail sync');
  end if;
end $$;

create or replace function public.mail_cron_secret()
returns text language sql security definer set search_path = '' stable as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'mail_cron_secret' limit 1
$$;
revoke all on function public.mail_cron_secret() from public, anon, authenticated;
grant execute on function public.mail_cron_secret() to service_role;

select cron.unschedule(jobid) from cron.job where jobname = 'letter-mail-sync';
select cron.schedule('letter-mail-sync', '*/2 * * * *', $job$
  select net.http_post(
    url := 'https://pqnhcxtbaadzchtfufit.supabase.co/functions/v1/mail/cron',
    headers := jsonb_build_object('content-type', 'application/json', 'x-letter-cron', (select decrypted_secret from vault.decrypted_secrets where name = 'mail_cron_secret' limit 1)),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  ) where exists (select 1 from public.mail_accounts where status <> 'reauth')
$job$);
