-- Sender verification (SPF / DKIM / DMARC result per message, logo per sender domain) and per-account mailbox counts.
-- Additive only: nothing existing is changed or removed.
alter table public.mail_messages add column if not exists auth jsonb;   -- { dmarc, spf, dkim, domain }
create index if not exists mail_messages_unverified on public.mail_messages (user_id, received_at desc) where auth is null;

create table if not exists public.mail_domains (
  user_id uuid not null references auth.users(id) on delete cascade,
  domain text not null,                 -- the From domain
  dmarc text,                           -- published policy: none / quarantine / reject
  bimi boolean not null default false,  -- publishes a BIMI logo
  official boolean not null default false, -- one of the known companies' own domains
  logo text,                            -- data: URL, fetched by the server
  logo_source text,                     -- 'bimi' or 'icon'
  checked_at timestamptz not null default now(),
  primary key (user_id, domain)
);
alter table public.mail_domains enable row level security;
drop policy if exists mail_domains_no_oauth on public.mail_domains;
create policy mail_domains_no_oauth on public.mail_domains as restrictive for all to authenticated using ((select auth.jwt() ->> 'client_id') is null) with check ((select auth.jwt() ->> 'client_id') is null);
drop policy if exists mail_domains_own_select on public.mail_domains;
create policy mail_domains_own_select on public.mail_domains for select to authenticated using (user_id = (select auth.uid()));

-- One row per account: what the sidebar and the category tabs show. Runs as the caller, so RLS applies.
create or replace function public.mail_counts() returns jsonb language sql stable security invoker set search_path = '' as $$
  select coalesce(jsonb_object_agg(account_id, c), '{}') from (
    select m.account_id, jsonb_build_object(
      'inbox',      count(*) filter (where m.folder = 'inbox' and not m.is_read and (m.snoozed_until is null or m.snoozed_until < now())),
      'primary',    count(*) filter (where m.folder = 'inbox' and not m.is_read and (m.snoozed_until is null or m.snoozed_until < now()) and coalesce(m.category, 'primary') = 'primary'),
      'updates',    count(*) filter (where m.folder = 'inbox' and not m.is_read and (m.snoozed_until is null or m.snoozed_until < now()) and m.category in ('updates', 'social')),
      'promotions', count(*) filter (where m.folder = 'inbox' and not m.is_read and (m.snoozed_until is null or m.snoozed_until < now()) and m.category = 'promotions'),
      'starred',    count(*) filter (where m.is_starred and m.folder not in ('trash', 'spam')),
      'snoozed',    count(*) filter (where m.snoozed_until > now()),
      'drafts',     count(*) filter (where m.folder = 'drafts'),
      'spam',       count(*) filter (where m.folder = 'spam' and not m.is_read),
      'trash',      count(*) filter (where m.folder = 'trash' and not m.is_read)
    ) as c from public.mail_messages m group by m.account_id) x
$$;
revoke all on function public.mail_counts() from public, anon;
grant execute on function public.mail_counts() to authenticated;

-- The addresses one account has written to or heard from (Contacts, filtered to one account).
create or replace function public.mail_account_emails(p_account uuid) returns setof text language sql stable security invoker set search_path = '' as $$
  select distinct lower(e) from (
    select from_email as e from public.mail_messages where account_id = p_account
    union all
    select a ->> 'email' from public.mail_messages, jsonb_array_elements(to_addrs || cc_addrs) a where account_id = p_account and folder in ('sent', 'drafts')
  ) x where coalesce(e, '') <> ''
$$;
revoke all on function public.mail_account_emails(uuid) from public, anon;
grant execute on function public.mail_account_emails(uuid) to authenticated;
