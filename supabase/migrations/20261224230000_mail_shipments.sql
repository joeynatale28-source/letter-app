-- Live delivery status: takes the parcels whose check is due, and saves what the carrier said.
-- Taking one moves its next check ahead at once, so two runs never ask about the same parcel. A parcel never checked is
-- due as soon as it has a tracking number; delivered and given-up ones never are.
create or replace function public.mail_ships_due(p_limit int default 40) returns jsonb
language sql volatile security definer set search_path = '' as $$
  with due as (
    select id from public.mail_orders
    where status <> 'delivered' and tracking ~ '^[A-Za-z0-9]{8,40}$' and carrier <> 'amazon'
      and (next_check_at <= now() or (next_check_at is null and checked_at is null and last_at > now() - interval '30 days'))
    order by next_check_at nulls last, last_at desc limit p_limit for update skip locked
  ), got as (
    update public.mail_orders o set next_check_at = now() + interval '30 minutes' from due where o.id = due.id
    returning o.id, o.tracking, o.carrier, o.status, o.check_ref, o.checked_at, o.last_at, o.live_at
  )
  select jsonb_build_object('rows', coalesce((select jsonb_agg(to_jsonb(got)) from got), '[]'),
    'registered', (select count(*) from public.mail_orders where check_ref like to_char(now() at time zone 'utc', 'YYYY-MM') || '%'))
$$;
-- live_changed_at moves only when something a person sees changed; updated_at never does (it means "new order mail").
create or replace function public.mail_ships_save(p_rows jsonb) returns int
language sql volatile security definer set search_path = '' as $$
  with r as (
    select * from jsonb_to_recordset(p_rows) as x(id uuid, ref text, checked boolean, live_status text, detail text, location text, at timestamptz, eta date, stage text, late boolean, next_min int, error text)
  ), done as (
    update public.mail_orders o set
      check_ref = coalesce(r.ref, o.check_ref),
      checked_at = case when r.checked then now() else o.checked_at end,
      next_check_at = case when r.next_min is null then null else now() + make_interval(mins => r.next_min) end,
      check_error = r.error,
      live_status = coalesce(r.live_status, o.live_status), live_detail = coalesce(r.detail, o.live_detail),
      live_location = case when r.live_status is null then o.live_location else r.location end, live_at = coalesce(r.at, o.live_at),
      eta = coalesce(r.eta, o.eta), eta_note = case when r.eta is not null and r.eta is distinct from o.eta then '' else o.eta_note end,
      delayed = case when r.late is null then o.delayed else r.late end,
      status = coalesce(r.stage, o.status),
      delivered_at = case when r.stage = 'delivered' then coalesce(o.delivered_at, r.at, now()) else o.delivered_at end,
      live_changed_at = case when r.live_status is not null and (r.live_status, coalesce(r.detail, ''), coalesce(r.eta, o.eta, '1970-01-01')) is distinct from (o.live_status, coalesce(o.live_detail, ''), coalesce(o.eta, '1970-01-01')) then clock_timestamp() else o.live_changed_at end
    from r where o.id = r.id returning 1
  ) select count(*)::int from done
$$;
revoke all on function public.mail_ships_due(int), public.mail_ships_save(jsonb) from public, anon, authenticated;
grant execute on function public.mail_ships_due(int), public.mail_ships_save(jsonb) to service_role;
