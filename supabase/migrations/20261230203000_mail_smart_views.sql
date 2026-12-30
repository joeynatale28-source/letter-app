-- Needs Reply and Set Aside, the two smart views. Both live in Letter only: nothing is moved, sent or deleted at the mail
-- provider. Needs Reply is worked out for each conversation; Set Aside is a time stamp on it. Additive.
alter table public.mail_messages
  add column if not exists person boolean,                               -- written by a person (triage decides; null = not looked at yet)
  add column if not exists reply_dismissed boolean not null default false, -- "doesn't need a reply", for this message only
  add column if not exists needs_reply boolean not null default false,   -- the conversation's last message, from a person, not answered
  add column if not exists set_aside_at timestamptz;
create index if not exists mail_messages_reply on public.mail_messages (user_id, received_at desc) where needs_reply;
create index if not exists mail_messages_aside on public.mail_messages (user_id, received_at desc) where set_aside_at is not null;

create or replace function public.mail_messages_touch() returns trigger language plpgsql set search_path = '' as $$
begin
  -- One parking place at a time: setting aside wakes a snoozed message, and snoozing takes it out of Set Aside.
  if new.set_aside_at is not null and old.set_aside_at is null then new.snoozed_until := null;
  elsif new.snoozed_until is not null and new.snoozed_until is distinct from old.snoozed_until then new.set_aside_at := null; end if;
  -- Only what a reader can see counts as a change: bookkeeping (synced_at, triaged, order_checked) does not.
  if (new.thread_key, new.folder, new.labels, new.subject, new.from_name, new.from_email, new.to_addrs, new.cc_addrs, new.reply_to, new.snippet, new.received_at,
      new.is_read, new.is_starred, new.has_attachments, new.attachments, new.is_invite, new.snoozed_until, new.category, new.risk, new.list_unsub, new.list_unsub_post, new.auth, new.older, new.needs_reply, new.set_aside_at)
     is distinct from
     (old.thread_key, old.folder, old.labels, old.subject, old.from_name, old.from_email, old.to_addrs, old.cc_addrs, old.reply_to, old.snippet, old.received_at,
      old.is_read, old.is_starred, old.has_attachments, old.attachments, old.is_invite, old.snoozed_until, old.category, old.risk, old.list_unsub, old.list_unsub_post, old.auth, old.older, old.needs_reply, old.set_aside_at)
  then new.updated_at := clock_timestamp(); else new.updated_at := old.updated_at; end if;
  return new;
end $$;

create or replace view public.mail_list with (security_invoker = true) as
  select id, user_id, account_id, thread_key, folder, labels, subject, from_name, from_email, to_addrs, cc_addrs, reply_to, internet_id, snippet, received_at,
         is_read, is_starred, has_attachments, attachments, is_invite, snoozed_until, category, risk, list_unsub, list_unsub_post, auth, older, updated_at, needs_reply, set_aside_at
  from public.mail_messages;

-- ---------- What a conversation is waiting for ----------
-- Its last message counts, leaving out drafts, Trash and Spam. Mail you sent (or sent from another of your accounts) is
-- never "person", so a reply ends it. A reply also takes the conversation out of Set Aside.
create or replace function public.mail_thread_state(p_account uuid, p_thread text) returns void language plpgsql security definer set search_path = '' as $$
declare l record; sent_at timestamptz;
begin
  select id, (person is true and not reply_dismissed and folder <> 'sent') as waiting into l from public.mail_messages
    where account_id = p_account and thread_key = p_thread and folder not in ('drafts', 'trash', 'spam')
    order by received_at desc, (folder = 'sent') desc, id desc limit 1;
  update public.mail_messages m set needs_reply = coalesce(m.id = l.id and l.waiting, false)
    where m.account_id = p_account and m.thread_key = p_thread and m.needs_reply is distinct from coalesce(m.id = l.id and l.waiting, false);
  select max(received_at) into sent_at from public.mail_messages where account_id = p_account and thread_key = p_thread and folder = 'sent';
  update public.mail_messages m set set_aside_at = null
    where m.account_id = p_account and m.thread_key = p_thread and m.set_aside_at < sent_at;
end $$;
create or replace function public.mail_messages_state() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op <> 'DELETE' then perform public.mail_thread_state(new.account_id, new.thread_key); end if;
  if tg_op = 'DELETE' or (tg_op = 'UPDATE' and old.thread_key is distinct from new.thread_key) then perform public.mail_thread_state(old.account_id, old.thread_key); end if;
  return null;
end $$;
-- mail_thread_state writes only needs_reply and set_aside_at, so it never sets these off again.
create or replace trigger mail_messages_state_new after insert or delete on public.mail_messages for each row execute function public.mail_messages_state();
create or replace trigger mail_messages_state_upd after update of folder, person, reply_dismissed, thread_key, received_at on public.mail_messages for each row
  when ((old.folder, old.person, old.reply_dismissed, old.thread_key, old.received_at) is distinct from (new.folder, new.person, new.reply_dismissed, new.thread_key, new.received_at))
  execute function public.mail_messages_state();

-- A new message in a conversation you set aside joins it there: nothing comes back on its own.
create or replace function public.mail_messages_aside() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.folder not in ('sent', 'drafts', 'trash', 'spam') then
    select max(m.set_aside_at) into new.set_aside_at from public.mail_messages m where m.account_id = new.account_id and m.thread_key = new.thread_key and m.set_aside_at is not null;
  end if;
  return new;
end $$;
create or replace trigger mail_messages_aside before insert on public.mail_messages for each row when (new.set_aside_at is null) execute function public.mail_messages_aside();

-- ---------- The two actions, on whole conversations. Yours only, and never for an assistant's sign-in ----------
create or replace function public.mail_set_aside(p_ids uuid[], p_on boolean default true) returns int language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := auth.uid(); n int;
begin
  if me is null or auth.jwt() ->> 'client_id' is not null then raise exception 'not allowed' using errcode = '42501'; end if;
  if coalesce(array_length(p_ids, 1), 0) > 500 then raise exception 'too many' using errcode = '22023'; end if;
  update public.mail_messages m set set_aside_at = case when p_on then coalesce(m.set_aside_at, now()) end
    where m.user_id = me and (m.account_id, m.thread_key) in (select x.account_id, x.thread_key from public.mail_messages x where x.user_id = me and x.id = any (p_ids))
      and (not p_on or m.folder not in ('drafts', 'trash', 'spam', 'sent')) and (m.set_aside_at is not null) is distinct from p_on;
  get diagnostics n = row_count; return n;
end $$;
create or replace function public.mail_dismiss_reply(p_ids uuid[], p_on boolean default true) returns int language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := auth.uid(); n int;
begin
  if me is null or auth.jwt() ->> 'client_id' is not null then raise exception 'not allowed' using errcode = '42501'; end if;
  if coalesce(array_length(p_ids, 1), 0) > 500 then raise exception 'too many' using errcode = '22023'; end if;
  update public.mail_messages m set reply_dismissed = p_on where m.user_id = me and m.id = any (p_ids) and m.reply_dismissed is distinct from p_on;
  get diagnostics n = row_count; return n;
end $$;

-- ---------- Lists, search and counts know the two views; the Inbox leaves out what is set aside ----------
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
  elsif p_folder = 'inbox' then w := w || ' and folder = ''inbox'' and not older and (snoozed_until is null or snoozed_until < now()) and set_aside_at is null';
  elsif p_folder = 'reply' then w := w || ' and needs_reply and folder = ''inbox'' and not older and set_aside_at is null and (snoozed_until is null or snoozed_until < now())';
  elsif p_folder = 'aside' then w := w || ' and set_aside_at is not null and folder not in (''trash'', ''spam'') and not older';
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
        and s.user_id = me and s.folder = 'inbox' and not s.older and s.set_aside_at is null and s.id <> all (ids) and (s.snoozed_until is null or s.snoozed_until < now());
  end if;
  return jsonb_build_object('rows', page || more, 'next', case when coalesce(array_length(ids, 1), 0) = lim then jsonb_build_object('at', last_at, 'id', last_id) end);
end $$;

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
  elsif p_folder = 'inbox' then f := ' and folder = ''inbox'' and (snoozed_until is null or snoozed_until < now()) and set_aside_at is null';
  elsif p_folder = 'reply' then f := ' and needs_reply and folder = ''inbox'' and set_aside_at is null and (snoozed_until is null or snoozed_until < now())';
  elsif p_folder = 'aside' then f := ' and set_aside_at is not null and folder not in (''trash'', ''spam'')';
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

create or replace function public.mail_counts() returns jsonb language sql stable security invoker set search_path = '' as $$
  with m as (
    select account_id, folder, category, snoozed_until, set_aside_at, is_starred, is_read from public.mail_messages where user_id = (select auth.uid()) and not is_read and folder in ('inbox', 'spam', 'trash')
    union all select account_id, folder, category, snoozed_until, set_aside_at, is_starred, is_read from public.mail_messages where user_id = (select auth.uid()) and folder = 'drafts'
  ), a as (select id from public.mail_accounts where user_id = (select auth.uid())),
  u as (select account_id,
      count(*) filter (where folder = 'inbox' and (snoozed_until is null or snoozed_until < now()) and set_aside_at is null) as inbox,
      count(*) filter (where folder = 'inbox' and (snoozed_until is null or snoozed_until < now()) and set_aside_at is null and coalesce(category, 'primary') = 'primary') as prim,
      count(*) filter (where folder = 'inbox' and (snoozed_until is null or snoozed_until < now()) and set_aside_at is null and category in ('updates', 'social')) as upd,
      count(*) filter (where folder = 'inbox' and (snoozed_until is null or snoozed_until < now()) and set_aside_at is null and category = 'promotions') as promo,
      count(*) filter (where folder = 'drafts') as drafts, count(*) filter (where folder = 'spam') as spam, count(*) filter (where folder = 'trash') as trash
    from m group by account_id),
  s as (select account_id, count(*) as n from public.mail_messages where user_id = (select auth.uid()) and is_starred and folder not in ('trash', 'spam') group by account_id),
  z as (select account_id, count(*) as n from public.mail_messages where user_id = (select auth.uid()) and snoozed_until > now() group by account_id),
  r as (select account_id, count(distinct thread_key) as n from public.mail_messages where user_id = (select auth.uid()) and needs_reply and folder = 'inbox' and not older and set_aside_at is null and (snoozed_until is null or snoozed_until < now()) group by account_id),
  k as (select account_id, count(distinct thread_key) as n from public.mail_messages where user_id = (select auth.uid()) and set_aside_at is not null and folder not in ('trash', 'spam') and not older group by account_id)
  select coalesce(jsonb_object_agg(a.id, jsonb_build_object('inbox', coalesce(u.inbox, 0), 'primary', coalesce(u.prim, 0), 'updates', coalesce(u.upd, 0), 'promotions', coalesce(u.promo, 0),
    'starred', coalesce(s.n, 0), 'snoozed', coalesce(z.n, 0), 'drafts', coalesce(u.drafts, 0), 'spam', coalesce(u.spam, 0), 'trash', coalesce(u.trash, 0), 'reply', coalesce(r.n, 0), 'aside', coalesce(k.n, 0))), '{}')
  from a left join u on u.account_id = a.id left join s on s.account_id = a.id left join z on z.account_id = a.id left join r on r.account_id = a.id left join k on k.account_id = a.id
$$;

revoke all on function public.mail_thread_state(uuid, text), public.mail_messages_state(), public.mail_messages_aside(), public.mail_set_aside(uuid[], boolean), public.mail_dismiss_reply(uuid[], boolean) from public, anon, authenticated;
grant execute on function public.mail_set_aside(uuid[], boolean), public.mail_dismiss_reply(uuid[], boolean) to authenticated;
