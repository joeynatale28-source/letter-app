-- Vacation replies: who has had one, so nobody gets a second within four days.
create table if not exists public.mail_vacation_log (
  user_id uuid not null references auth.users(id) on delete cascade,
  sender text not null,
  sent_at timestamptz not null default now(),
  primary key (user_id, sender)
);
alter table public.mail_vacation_log enable row level security;
drop policy if exists mail_vacation_log_read on public.mail_vacation_log;
create policy mail_vacation_log_read on public.mail_vacation_log for select to authenticated using (user_id = (select auth.uid()) and (select auth.jwt() ->> 'client_id') is null);

-- How much Letter keeps, per account, for Settings. Runs as you, so it only counts your rows.
create or replace function public.mail_storage() returns table (account_id uuid, messages bigint, bytes bigint)
language sql stable security invoker set search_path = '' as $$
  select m.account_id, count(*)::bigint,
         (coalesce(sum(pg_column_size(m.*)), 0) + coalesce(sum(coalesce(pg_column_size(b.html), 0) + coalesce(pg_column_size(b.text), 0)), 0))::bigint
  from public.mail_messages m left join public.mail_bodies b on b.message_id = m.id
  group by m.account_id
$$;
