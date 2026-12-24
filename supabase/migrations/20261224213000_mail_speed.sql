-- Speed: page and change indexes, a slim list view, "what changed since", keyset pages, indexed search, cheaper counts,
-- and one-call bookkeeping for the scheduled sync. Additive: no column, row or function that exists today goes away.
create extension if not exists pg_trgm with schema extensions;

-- Other mail providers (IMAP + SMTP). "server" holds host names, ports and the sign-in name, never a password: that is
-- sealed in mail_account_tokens like every other sign-in.
alter table public.mail_accounts add column if not exists server jsonb;
alter table public.mail_accounts drop constraint if exists mail_accounts_provider_check;
alter table public.mail_accounts add constraint mail_accounts_provider_check check (provider in ('gmail', 'outlook', 'imap'));

-- ---------- When a message last changed, and which ones were removed ----------
alter table public.mail_messages add column if not exists updated_at timestamptz not null default now();
alter table public.mail_messages alter column updated_at set default clock_timestamp();
create or replace function public.mail_messages_touch() returns trigger language plpgsql set search_path = '' as $$
begin
  -- Only what a reader can see counts as a change: bookkeeping (synced_at, triaged, order_checked) does not.
  if (new.thread_key, new.folder, new.labels, new.subject, new.from_name, new.from_email, new.to_addrs, new.cc_addrs, new.reply_to, new.snippet, new.received_at,
      new.is_read, new.is_starred, new.has_attachments, new.attachments, new.is_invite, new.snoozed_until, new.category, new.risk, new.list_unsub, new.list_unsub_post, new.auth, new.older)
     is distinct from
     (old.thread_key, old.folder, old.labels, old.subject, old.from_name, old.from_email, old.to_addrs, old.cc_addrs, old.reply_to, old.snippet, old.received_at,
      old.is_read, old.is_starred, old.has_attachments, old.attachments, old.is_invite, old.snoozed_until, old.category, old.risk, old.list_unsub, old.list_unsub_post, old.auth, old.older)
  then new.updated_at := clock_timestamp(); else new.updated_at := old.updated_at; end if;
  return new;
end $$;
drop trigger if exists mail_messages_touch on public.mail_messages;
create trigger mail_messages_touch before update on public.mail_messages for each row execute function public.mail_messages_touch();

-- Ids of removed messages, kept 30 days, so a device can drop them without reading its whole list again.
create table if not exists public.mail_deleted (
  id uuid primary key,
  user_id uuid not null,
  deleted_at timestamptz not null default clock_timestamp()
);
create index if not exists mail_deleted_user on public.mail_deleted (user_id, deleted_at);
alter table public.mail_deleted enable row level security;
drop policy if exists mail_deleted_own on public.mail_deleted;
create policy mail_deleted_own on public.mail_deleted for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists mail_deleted_no_oauth on public.mail_deleted;
create policy mail_deleted_no_oauth on public.mail_deleted as restrictive for all to authenticated using ((select auth.jwt() ->> 'client_id') is null) with check ((select auth.jwt() ->> 'client_id') is null);
revoke all on public.mail_deleted from anon, authenticated;
grant select on public.mail_deleted to authenticated;
grant all on public.mail_deleted to service_role;
create or replace function public.mail_messages_gone() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.mail_deleted (id, user_id) select id, user_id from gone on conflict (id) do nothing;
  return null;
end $$;
revoke all on function public.mail_messages_gone() from public, anon, authenticated;
drop trigger if exists mail_messages_gone on public.mail_messages;
create trigger mail_messages_gone after delete on public.mail_messages referencing old table as gone for each statement execute function public.mail_messages_gone();

-- ---------- Indexes ----------
create index if not exists mail_messages_changed on public.mail_messages (user_id, updated_at);
create index if not exists mail_messages_page on public.mail_messages (user_id, folder, received_at desc, id desc);
create index if not exists mail_messages_all_page on public.mail_messages (user_id, received_at desc, id desc);
create index if not exists mail_messages_inbox_cat on public.mail_messages (user_id, category, received_at desc, id desc) where folder = 'inbox';
create index if not exists mail_messages_account_page on public.mail_messages (account_id, folder, received_at desc, id desc);
create index if not exists mail_messages_unread on public.mail_messages (user_id, folder) include (account_id, category, snoozed_until) where not is_read;
create index if not exists mail_messages_starred on public.mail_messages (user_id, received_at desc, id desc) where is_starred;
create index if not exists mail_messages_labels on public.mail_messages using gin (labels) where labels <> '{}';
create index if not exists mail_messages_words on public.mail_messages using gin (subject extensions.gin_trgm_ops, from_name extensions.gin_trgm_ops, from_email extensions.gin_trgm_ops, snippet extensions.gin_trgm_ops);
create index if not exists mail_messages_check_v on public.mail_messages ((coalesce(auth ->> 'v', '')));
create index if not exists mail_messages_orders on public.mail_messages (account_id, received_at) where not order_checked;
-- mail_messages_page covers everything this one did.
drop index if exists public.mail_messages_list_idx;

-- ---------- What a list needs, and nothing else (no bodies, no search text) ----------
create or replace view public.mail_list with (security_invoker = true) as
  select id, user_id, account_id, thread_key, folder, labels, subject, from_name, from_email, to_addrs, cc_addrs, reply_to, internet_id, snippet, received_at,
         is_read, is_starred, has_attachments, attachments, is_invite, snoozed_until, category, risk, list_unsub, list_unsub_post, auth, older, updated_at
  from public.mail_messages;
revoke all on public.mail_list from public, anon, authenticated;
grant select on public.mail_list to authenticated, service_role;

-- ---------- Shipments: the carrier's own answer, saved on the order ----------
alter table public.mail_orders
  add column if not exists live_status text,             -- the carrier's words for where it is: InTransit, OutForDelivery, …
  add column if not exists live_detail text,             -- its latest event, as written
  add column if not exists live_location text,
  add column if not exists live_at timestamptz,          -- when that event happened
  add column if not exists checked_at timestamptz,       -- when Letter last asked
  add column if not exists next_check_at timestamptz,    -- when it asks again; empty once delivered or given up
  add column if not exists check_error text,
  add column if not exists check_ref text,               -- set once the parcel is registered with the tracking service
  add column if not exists live_changed_at timestamptz;
create index if not exists mail_orders_due on public.mail_orders (next_check_at) where status <> 'delivered' and tracking <> '';

-- ---------- What changed since: one call instead of a list, counts, orders, accounts and settings ----------
-- p_since null: the newest p_limit messages (a first visit). Otherwise rows changed after it, oldest change first; when
-- "more" is true, call again with "next". Ten seconds of overlap cover a write that was still being saved.
create or replace function public.mail_changes(p_since timestamptz default null, p_full boolean default false, p_limit int default 300)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  me uuid := auth.uid(); lim int := least(greatest(coalesce(p_limit, 300), 1), 500); at timestamptz := clock_timestamp();
  since timestamptz := p_since - interval '10 seconds'; rows jsonb; n int; nxt timestamptz; out jsonb;
begin
  if me is null then raise exception 'not signed in' using errcode = '28000'; end if;
  if p_since is null then
    select coalesce(jsonb_agg(to_jsonb(r) - 'user_id'), '[]'), count(*) into rows, n
      from (select * from public.mail_list where user_id = me order by received_at desc, id desc limit lim) r;
  else
    select coalesce(jsonb_agg(to_jsonb(r) - 'user_id'), '[]'), count(*), max(r.updated_at) into rows, n, nxt
      from (select * from public.mail_list where user_id = me and updated_at > since order by updated_at limit lim) r;
  end if;
  out := jsonb_build_object(
    'now', at, 'rows', rows, 'more', n = lim, 'next', case when p_since is not null and n = lim then nxt + interval '10 seconds' else at end,
    'reset', p_since is not null and p_since < at - interval '29 days',
    'gone', case when p_since is null then '[]'::jsonb else (select coalesce(jsonb_agg(d.id), '[]') from public.mail_deleted d where d.user_id = me and d.deleted_at > since) end,
    'accounts', (select coalesce(jsonb_agg(to_jsonb(a) order by a.position, a.created_at), '[]') from (select id, provider, email, display_name, label, color, position, status, status_detail, account_kind, last_sync_at, last_sync_ok_at, last_error, signature_html, created_at, scopes, server from public.mail_accounts where user_id = me) a),
    'labels', (select coalesce(jsonb_agg(to_jsonb(l) order by l.name), '[]') from (select id, account_id, provider_id, name, color, kind from public.mail_labels where user_id = me) l),
    'drafts', (select coalesce(jsonb_agg(d.account_id), '[]') from public.mail_drafts d where d.user_id = me and d.status in ('draft', 'scheduled', 'failed')),
    'prefs', (select s.prefs from public.mail_settings s where s.user_id = me),
    'orders', (select coalesce(jsonb_agg(to_jsonb(o) - 'user_id' - 'check_ref'), '[]') from (select * from public.mail_orders where user_id = me and (since is null or p_full or greatest(updated_at, coalesce(live_changed_at, updated_at)) > since) order by last_at desc nulls last limit 200) o));
  if p_since is null or p_full then
    out := out || jsonb_build_object(
      'senders', (select coalesce(jsonb_agg(to_jsonb(s) order by s.created_at desc), '[]') from public.mail_senders s where s.user_id = me),
      'dismissals', (select coalesce(jsonb_agg(jsonb_build_object('message_id', x.message_id, 'kind', x.kind, 'answer', x.answer)), '[]') from public.mail_dismissals x where x.user_id = me));
  end if;
  return out;
end $$;

-- ---------- One page of a mailbox, by keyset ----------
-- "next" is null on the last page, else the cursor for the following one. For the Inbox by category, the other Inbox
-- messages of the same conversations come along (after the page's own rows), so each conversation can be grouped whole.
create or replace function public.mail_page(p_folder text default null, p_categories text[] default null, p_account uuid default null, p_labels text[] default null,
  p_before timestamptz default null, p_before_id uuid default null, p_limit int default 50)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare me uuid := auth.uid(); lim int := least(greatest(coalesce(p_limit, 50), 1), 300); w text; page jsonb; ids uuid[]; last_at timestamptz; last_id uuid; more jsonb := '[]';
begin
  if me is null or auth.jwt() ->> 'client_id' is not null then raise exception 'not allowed' using errcode = '42501'; end if;
  w := format('user_id = %L', me);
  if p_account is not null then w := w || format(' and account_id = %L', p_account); end if;
  if p_labels is not null then w := w || format(' and labels <> ''{}'' and labels && %L::text[]', p_labels); end if;
  if p_folder is null then null;
  elsif p_folder = 'inbox' then w := w || ' and folder = ''inbox'' and not older and (snoozed_until is null or snoozed_until < now())';
  elsif p_folder = 'starred' then w := w || ' and is_starred and folder not in (''trash'', ''spam'') and not older';
  elsif p_folder = 'snoozed' then w := w || ' and snoozed_until > now()';
  elsif p_folder = 'all' then w := w || ' and folder not in (''trash'', ''spam'') and not older';
  else w := w || format(' and folder = %L and not older', p_folder); end if;
  if p_categories is not null then w := w || format(' and (category = any (%L::text[]) %s)', p_categories, case when 'primary' = any (p_categories) then 'or category is null' else '' end); end if;
  if p_before is not null then w := w || format(' and (received_at, id) < (%L::timestamptz, %L::uuid)', p_before, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)); end if;
  execute format('select coalesce(jsonb_agg(to_jsonb(r) - ''user_id'' order by r.received_at desc, r.id desc), ''[]''), array_agg(r.id), (array_agg(r.received_at order by r.received_at, r.id))[1], (array_agg(r.id order by r.received_at, r.id))[1]
    from (select * from public.mail_list where %s order by received_at desc, id desc limit %s) r', w, lim) into page, ids, last_at, last_id;
  if p_folder = 'inbox' and p_categories is not null and ids is not null then
    select coalesce(jsonb_agg(to_jsonb(s) - 'user_id'), '[]') into more from public.mail_list s
      where (s.account_id, s.thread_key) in (select m.account_id, m.thread_key from public.mail_messages m where m.id = any (ids))
        and s.user_id = me and s.folder = 'inbox' and not s.older and s.id <> all (ids) and (s.snoozed_until is null or s.snoozed_until < now());
  end if;
  return jsonb_build_object('rows', page || more, 'next', case when coalesce(array_length(ids, 1), 0) = lim then jsonb_build_object('at', last_at, 'id', last_id) end);
end $$;

-- ---------- Search ----------
-- Words match where a word begins, in the subject, sender or preview (trigram index). p_labels is a list of lists: a
-- message needs one from each. "elsewhere" is how many more conversations match in Trash and Spam.
create or replace function public.mail_search(p_words text[] default '{}', p_without text[] default '{}', p_from text[] default '{}', p_subject text[] default '{}', p_to text[] default '{}',
  p_folder text default 'all', p_accounts uuid[] default null, p_labels jsonb default '[]', p_read boolean default null, p_starred boolean default null, p_attachments boolean default null, p_invite boolean default null,
  p_after timestamptz default null, p_until timestamptz default null, p_older boolean default false, p_before timestamptz default null, p_before_id uuid default null, p_limit int default 100)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare me uuid := auth.uid(); lim int := least(greatest(coalesce(p_limit, 100), 1), 300); w text; f text := ''; x text; pat text; g jsonb; page jsonb; n int; last_at timestamptz; last_id uuid; other int := 0;
  any4 constant text := '(subject operator(pg_catalog.~*) %1$L or from_name operator(pg_catalog.~*) %1$L or from_email operator(pg_catalog.~*) %1$L or snippet operator(pg_catalog.~*) %1$L)';
begin
  if me is null or auth.jwt() ->> 'client_id' is not null then raise exception 'not allowed' using errcode = '42501'; end if;
  w := format('user_id = %L', me);
  if not coalesce(p_older, false) then w := w || ' and not older'; end if;
  foreach x in array coalesce(p_words, '{}') || coalesce(p_without, '{}') loop
    if length(x) > 200 then raise exception 'too long' using errcode = '22023'; end if;
  end loop;
  foreach x in array coalesce(p_words, '{}') loop
    pat := case when x ~ '^[a-zA-Z0-9]' then '(^|[^[:alnum:]])' else '' end || regexp_replace(x, '([\\.^$*+?()\[\]{}|])', '\\\1', 'g'); w := w || ' and ' || format(any4, pat); end loop;
  foreach x in array coalesce(p_without, '{}') loop
    pat := case when x ~ '^[a-zA-Z0-9]' then '(^|[^[:alnum:]])' else '' end || regexp_replace(x, '([\\.^$*+?()\[\]{}|])', '\\\1', 'g'); w := w || ' and not ' || format(any4, pat); end loop;
  foreach x in array coalesce(p_from, '{}') loop pat := '%' || regexp_replace(x, '([\\%_])', '\\\1', 'g') || '%'; w := w || format(' and (from_email operator(pg_catalog.~~*) %1$L or from_name operator(pg_catalog.~~*) %1$L)', pat); end loop;
  foreach x in array coalesce(p_subject, '{}') loop w := w || format(' and subject operator(pg_catalog.~~*) %L', '%' || regexp_replace(x, '([\\%_])', '\\\1', 'g') || '%'); end loop;
  foreach x in array coalesce(p_to, '{}') loop w := w || format(' and (to_addrs || cc_addrs)::text operator(pg_catalog.~~*) %L', '%' || regexp_replace(x, '([\\%_])', '\\\1', 'g') || '%'); end loop;
  if p_accounts is not null then w := w || format(' and account_id = any (%L::uuid[])', p_accounts); end if;
  for g in select * from jsonb_array_elements(coalesce(p_labels, '[]')) loop
    w := w || format(' and labels <> ''{}'' and labels && %L::text[]', array(select jsonb_array_elements_text(g))); end loop;
  if p_read is not null then w := w || case when p_read then ' and is_read' else ' and not is_read' end; end if;
  if p_starred then w := w || ' and is_starred'; end if;
  if p_attachments then w := w || ' and has_attachments'; end if;
  if p_invite then w := w || ' and is_invite'; end if;
  if p_after is not null then w := w || format(' and received_at >= %L', p_after); end if;
  if p_until is not null then w := w || format(' and received_at < %L', p_until); end if;
  if p_folder = 'all' then f := ' and folder not in (''trash'', ''spam'')';
  elsif p_folder = 'inbox' then f := ' and folder = ''inbox'' and (snoozed_until is null or snoozed_until < now())';
  elsif p_folder = 'starred' then f := ' and is_starred and folder not in (''trash'', ''spam'')';
  elsif p_folder = 'snoozed' then f := ' and snoozed_until > now()';
  elsif p_folder is not null and p_folder <> 'any' then f := format(' and folder = %L', p_folder); end if;
  execute format('select coalesce(jsonb_agg(to_jsonb(r) - ''user_id'' order by r.received_at desc, r.id desc), ''[]''), count(*), (array_agg(r.received_at order by r.received_at, r.id))[1], (array_agg(r.id order by r.received_at, r.id))[1]
    from (select * from public.mail_list where %s%s%s order by received_at desc, id desc limit %s) r', w, f,
    case when p_before is null then '' else format(' and (received_at, id) < (%L::timestamptz, %L::uuid)', p_before, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)) end, lim) into page, n, last_at, last_id;
  if p_folder = 'all' and p_before is null then
    execute format('select count(distinct (account_id, thread_key)) from public.mail_messages where %s and folder in (''trash'', ''spam'')', w) into other;
  end if;
  return jsonb_build_object('rows', page, 'next', case when n = lim then jsonb_build_object('at', last_at, 'id', last_id) end, 'elsewhere', other);
end $$;

-- ---------- Counts: the same answer as before, reading only unread, starred, snoozed and draft rows ----------
create or replace function public.mail_counts() returns jsonb language sql stable security invoker set search_path = '' as $$
  with m as (
    select account_id, folder, category, snoozed_until, is_starred, is_read from public.mail_messages where user_id = (select auth.uid()) and not is_read and folder in ('inbox', 'spam', 'trash')
    union all select account_id, folder, category, snoozed_until, is_starred, is_read from public.mail_messages where user_id = (select auth.uid()) and folder = 'drafts'
  ), a as (select id from public.mail_accounts where user_id = (select auth.uid())),
  u as (select account_id,
      count(*) filter (where folder = 'inbox' and (snoozed_until is null or snoozed_until < now())) as inbox,
      count(*) filter (where folder = 'inbox' and (snoozed_until is null or snoozed_until < now()) and coalesce(category, 'primary') = 'primary') as prim,
      count(*) filter (where folder = 'inbox' and (snoozed_until is null or snoozed_until < now()) and category in ('updates', 'social')) as upd,
      count(*) filter (where folder = 'inbox' and (snoozed_until is null or snoozed_until < now()) and category = 'promotions') as promo,
      count(*) filter (where folder = 'drafts') as drafts, count(*) filter (where folder = 'spam') as spam, count(*) filter (where folder = 'trash') as trash
    from m group by account_id),
  s as (select account_id, count(*) as n from public.mail_messages where user_id = (select auth.uid()) and is_starred and folder not in ('trash', 'spam') group by account_id),
  z as (select account_id, count(*) as n from public.mail_messages where user_id = (select auth.uid()) and snoozed_until > now() group by account_id)
  select coalesce(jsonb_object_agg(a.id, jsonb_build_object('inbox', coalesce(u.inbox, 0), 'primary', coalesce(u.prim, 0), 'updates', coalesce(u.upd, 0), 'promotions', coalesce(u.promo, 0),
    'starred', coalesce(s.n, 0), 'snoozed', coalesce(z.n, 0), 'drafts', coalesce(u.drafts, 0), 'spam', coalesce(u.spam, 0), 'trash', coalesce(u.trash, 0))), '{}')
  from a left join u on u.account_id = a.id left join s on s.account_id = a.id left join z on z.account_id = a.id
$$;

-- ---------- The scheduled sync's bookkeeping ----------
-- Claims the accounts that are due (nobody synced them within p_gap_ms) and hands back their sealed sign-ins, in one call.
create or replace function public.mail_sync_claim(p_gap_ms int default 0, p_user uuid default null, p_account uuid default null, p_limit int default 50)
returns jsonb language sql volatile security definer set search_path = '' as $$
  with due as (
    select id from public.mail_accounts
    where status <> 'reauth' and (p_user is null or user_id = p_user) and (p_account is null or id = p_account)
      and (p_gap_ms <= 0 or last_sync_at is null or last_sync_at < now() - make_interval(secs => p_gap_ms / 1000.0))
    order by last_sync_at nulls first limit p_limit for update skip locked
  ), got as (
    update public.mail_accounts a set last_sync_at = now() from due where a.id = due.id
    returning a.id, a.user_id, a.provider, a.email, a.status, a.sync_state, a.scopes, a.created_at, a.last_sync_ok_at, a.server
  )
  select coalesce(jsonb_agg(to_jsonb(got) || jsonb_build_object('token', (select to_jsonb(t) from public.mail_account_tokens t where t.account_id = got.id))), '[]') from got
$$;
-- Saves how each run went: the account's position and health, and its line in the run log.
create or replace function public.mail_sync_finish(p_runs jsonb) returns void language plpgsql volatile security definer set search_path = '' as $$
declare r jsonb; bad boolean;
begin
  for r in select * from jsonb_array_elements(p_runs) loop
    if (r ->> 'ok')::boolean then
      update public.mail_accounts set sync_state = coalesce(r -> 'state', sync_state), last_sync_at = now(), last_sync_ok_at = now(), last_error = null, status = 'active', status_detail = null where id = (r ->> 'account_id')::uuid;
    else
      -- One hiccup is retried by the next run. It only counts as failing after ten minutes without a good sync.
      select last_sync_ok_at is null or last_sync_ok_at < now() - interval '10 minutes' into bad from public.mail_accounts where id = (r ->> 'account_id')::uuid;
      update public.mail_accounts set last_sync_at = now(), last_error = r ->> 'error',
        status = case when bad and not coalesce((r ->> 'reauth')::boolean, false) then 'error' else status end,
        status_detail = case when bad and not coalesce((r ->> 'reauth')::boolean, false) then 'Sync is failing: ' || (r ->> 'error') else status_detail end
      where id = (r ->> 'account_id')::uuid and status <> 'reauth';
    end if;
    insert into public.mail_sync_runs (user_id, account_id, trigger, started_at, finished_at, ok, added, changed, removed, error)
      select a.user_id, a.id, r ->> 'trigger', (r ->> 'started_at')::timestamptz, now(), (r ->> 'ok')::boolean, coalesce((r ->> 'added')::int, 0), coalesce((r ->> 'changed')::int, 0), coalesce((r ->> 'removed')::int, 0), r ->> 'error'
      from public.mail_accounts a where a.id = (r ->> 'account_id')::uuid;
  end loop;
end $$;
-- What is left to do besides syncing. A quiet run asks this once and stops.
create or replace function public.mail_todo(p_check_version text) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'send', exists (select 1 from public.mail_drafts where status = 'scheduled' and send_at <= now()),
    'triage', exists (select 1 from public.mail_messages where not triaged),
    'verify', exists (select 1 from public.mail_messages where coalesce(auth ->> 'v', '') < p_check_version or coalesce(auth ->> 'v', '') > p_check_version),
    'vacation', exists (select 1 from public.mail_settings where prefs -> 'vacation' ->> 'on' = 'true'),
    'shipments', exists (select 1 from public.mail_orders where status <> 'delivered' and tracking <> '' and next_check_at <= now()))
$$;

revoke all on function public.mail_changes(timestamptz, boolean, int), public.mail_page(text, text[], uuid, text[], timestamptz, uuid, int),
  public.mail_search(text[], text[], text[], text[], text[], text, uuid[], jsonb, boolean, boolean, boolean, boolean, timestamptz, timestamptz, boolean, timestamptz, uuid, int),
  public.mail_counts(), public.mail_sync_claim(int, uuid, uuid, int), public.mail_sync_finish(jsonb), public.mail_todo(text) from public, anon, authenticated;
grant execute on function public.mail_changes(timestamptz, boolean, int), public.mail_page(text, text[], uuid, text[], timestamptz, uuid, int),
  public.mail_search(text[], text[], text[], text[], text[], text, uuid[], jsonb, boolean, boolean, boolean, boolean, timestamptz, timestamptz, boolean, timestamptz, uuid, int), public.mail_counts() to authenticated;
grant execute on function public.mail_sync_claim(int, uuid, uuid, int), public.mail_sync_finish(jsonb), public.mail_todo(text) to service_role;
