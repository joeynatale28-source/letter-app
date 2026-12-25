-- Delivery checks through a service that allows 3 lookups a day (UTC), repeats included. check_ref is now the UTC day a
-- parcel was last asked about, and check_error why that failed: quota, not_found, unknown_carrier, postcode, key or
-- unavailable. The day's 3 are handed out here, one caller at a time, so no page or schedule can go over.
alter table public.mail_orders add column if not exists live_events jsonb not null default '[]';   -- newest first: at, local, text, place
update public.mail_orders set check_ref = null, check_error = null, next_check_at = null, checked_at = case when live_status is null then null else checked_at end
  where check_ref is not null or check_error is not null or next_check_at is not null or checked_at is not null;

create or replace function public.mail_ships_left() returns int
language sql stable security definer set search_path = '' as $$
  select case when bool_or(check_error in ('quota', 'key')) then 0 else greatest(0, 3 - count(*)::int) end
  from public.mail_orders where check_ref = to_char(now() at time zone 'utc', 'YYYY-MM-DD')
$$;
-- The evening check: parcels expected about now first, then ones never asked about, then the longest unasked.
create or replace function public.mail_ships_due(p_limit int default 3) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare today text := to_char(now() at time zone 'utc', 'YYYY-MM-DD'); n int; out jsonb;
begin
  perform pg_advisory_xact_lock(hashtext('mail_ships'));
  n := least(p_limit, public.mail_ships_left());
  if n < 1 then return '{"rows": []}'; end if;
  with due as (
    select id from public.mail_orders
    where status <> 'delivered' and tracking ~ '^[A-Za-z0-9]{8,40}$' and check_ref is distinct from today and last_at > now() - interval '30 days'
      and coalesce(live_status, '') <> 'Returned' and coalesce(check_error, '') not in ('unknown_carrier', 'postcode')
    order by coalesce(eta, last_at::date) >= current_date - 2 desc, check_ref nulls first, last_at desc limit n
  ), got as (
    update public.mail_orders o set check_ref = today from due where o.id = due.id returning o.id, o.tracking, o.carrier, o.status
  )
  select jsonb_build_object('rows', coalesce(jsonb_agg(to_jsonb(got)), '[]')) into out from got;
  return out;
end $$;
-- One parcel whose email is open, if it was not asked about today and a lookup is left.
create or replace function public.mail_ship_open(p_user uuid, p_order uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare today text := to_char(now() at time zone 'utc', 'YYYY-MM-DD'); out jsonb;
begin
  perform pg_advisory_xact_lock(hashtext('mail_ships'));
  if public.mail_ships_left() < 1 then return '[]'; end if;
  with got as (
    update public.mail_orders o set check_ref = today
    where id = p_order and user_id = p_user and status <> 'delivered' and tracking ~ '^[A-Za-z0-9]{8,40}$' and check_ref is distinct from today and last_at > now() - interval '30 days'
      and coalesce(live_status, '') <> 'Returned' and coalesce(check_error, '') not in ('unknown_carrier', 'postcode')
    returning o.id, o.tracking, o.carrier, o.status
  )
  select coalesce(jsonb_agg(to_jsonb(got)), '[]') into out from got;
  return out;
end $$;
-- A failed check keeps everything known and records only why. live_changed_at moves with every check (at most one a day),
-- so open pages and phones pick up the new "checked" time; updated_at never does (it means "new order mail").
create or replace function public.mail_ships_save(p_rows jsonb) returns int
language sql volatile security definer set search_path = '' as $$
  with r as (
    select * from jsonb_to_recordset(p_rows) as x(id uuid, checked boolean, live_status text, detail text, location text, at timestamptz, eta date, stage text, late boolean, events jsonb, error text)
  ), done as (
    update public.mail_orders o set
      checked_at = case when r.checked then now() else o.checked_at end, check_error = r.error, next_check_at = null,
      live_status = coalesce(r.live_status, o.live_status), live_detail = coalesce(r.detail, o.live_detail), live_events = coalesce(r.events, o.live_events),
      live_location = case when r.live_status is null then o.live_location else r.location end, live_at = coalesce(r.at, o.live_at),
      eta = coalesce(r.eta, o.eta), eta_note = case when r.eta is not null and r.eta is distinct from o.eta then '' else o.eta_note end,
      delayed = coalesce(r.late, o.delayed), status = coalesce(r.stage, o.status),
      delivered_at = case when r.stage = 'delivered' then coalesce(o.delivered_at, r.at, now()) else o.delivered_at end,
      live_changed_at = clock_timestamp()
    from r where o.id = r.id returning 1
  ) select count(*)::int from done
$$;
revoke all on function public.mail_ships_left(), public.mail_ships_due(int), public.mail_ship_open(uuid, uuid), public.mail_ships_save(jsonb) from public, anon, authenticated;
grant execute on function public.mail_ships_left(), public.mail_ships_due(int), public.mail_ship_open(uuid, uuid), public.mail_ships_save(jsonb) to service_role;

-- As before, and an order now says which day it was last asked about (check_ref).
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
      from (select * from public.mail_list where user_id = me and updated_at > since order by updated_at fetch first (lim) rows with ties) r;
  end if;
  out := jsonb_build_object(
    'now', at, 'rows', rows, 'more', n >= lim, 'next', case when p_since is not null and n >= lim then nxt + interval '10 seconds' else at end,
    'reset', p_since is not null and p_since < at - interval '29 days',
    'gone', case when p_since is null then '[]'::jsonb else (select coalesce(jsonb_agg(d.id), '[]') from public.mail_deleted d where d.user_id = me and d.deleted_at > since) end,
    'accounts', (select coalesce(jsonb_agg(to_jsonb(a) order by a.position, a.created_at), '[]') from (select id, provider, email, display_name, label, color, position, status, status_detail, account_kind, last_sync_at, last_sync_ok_at, last_error, signature_html, created_at, scopes, server from public.mail_accounts where user_id = me) a),
    'labels', (select coalesce(jsonb_agg(to_jsonb(l) order by l.name), '[]') from (select id, account_id, provider_id, name, color, kind from public.mail_labels where user_id = me) l),
    'drafts', (select coalesce(jsonb_agg(d.account_id), '[]') from public.mail_drafts d where d.user_id = me and d.status in ('draft', 'scheduled', 'failed')),
    'prefs', (select s.prefs from public.mail_settings s where s.user_id = me),
    'orders', (select coalesce(jsonb_agg(to_jsonb(o) - 'user_id'), '[]') from (select * from public.mail_orders where user_id = me and (since is null or p_full or greatest(updated_at, coalesce(live_changed_at, updated_at)) > since) order by last_at desc nulls last limit 200) o));
  if p_since is null or p_full then
    out := out || jsonb_build_object(
      'senders', (select coalesce(jsonb_agg(to_jsonb(s) order by s.created_at desc), '[]') from public.mail_senders s where s.user_id = me),
      'dismissals', (select coalesce(jsonb_agg(jsonb_build_object('message_id', x.message_id, 'kind', x.kind, 'answer', x.answer)), '[]') from public.mail_dismissals x where x.user_id = me));
  end if;
  return out;
end $$;
