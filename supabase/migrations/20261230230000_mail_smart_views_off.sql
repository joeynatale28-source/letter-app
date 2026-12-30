-- Needs Reply, Set Aside, the quiet account colours and the Social tab are out: everything they changed goes back to how it
-- was before them (the four functions are the ones of 20261224213000, unchanged). Their columns stay behind, empty and unused, and
-- the triggers that filled them are off.
alter table public.mail_messages disable trigger mail_messages_state_new;
alter table public.mail_messages disable trigger mail_messages_state_upd;
alter table public.mail_messages disable trigger mail_messages_aside;
revoke all on function public.mail_set_aside(uuid[], boolean), public.mail_dismiss_reply(uuid[], boolean) from public, anon, authenticated;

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

update public.mail_messages set needs_reply = false, reply_dismissed = false, set_aside_at = null, person = null
where needs_reply or reply_dismissed or set_aside_at is not null or person is not null;

-- Account colours: the first palette again.
alter table public.mail_accounts alter column color set default '#4C8DFF';
update public.mail_accounts set color = case upper(color)
  when '#7089AE' then '#4C8DFF' when '#A284AD' then '#E5534B' when '#769A7C' then '#4DBDB3' when '#AE945C' then '#E0AE57'
  when '#5F9698' then '#A58BEF' when '#A1867A' then '#E57FA6' when '#8E9362' then '#7CB86A' else color end
where upper(color) in ('#7089AE', '#A284AD', '#769A7C', '#AE945C', '#5F9698', '#A1867A', '#8E9362');
