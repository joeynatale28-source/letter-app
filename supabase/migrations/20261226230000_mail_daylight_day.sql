-- Your own Daylight events around one day, for the "Add to Daylight" card. Read only.
-- One-off events that overlap the range, plus repeating series that began before it ends (Letter works out their dates).
create or replace function public.mail_daylight_events(p_from timestamptz, p_to timestamptz)
returns jsonb language sql security definer set search_path to '' stable as $$
  select coalesce(jsonb_agg(jsonb_build_object('title', e->>'title', 'start', e->>'start', 'end', e->>'end', 'allDay', e->'allDay',
    'repeat', e->'repeat', 'rrule', e->'rrule', 'repeatEnd', e->'repeatEnd', 'exdates', e->'exdates', 'recurrenceId', e->'recurrenceId', 'uid', e->'uid', 'cal', e->>'cal', 'color', c->>'color')), '[]')
  from public.workspace_snapshots w
  cross join lateral jsonb_array_elements(coalesce(w.payload->'events', '[]')) e
  join lateral (select x from jsonb_array_elements(coalesce(w.payload->'calendars', '[]')) x where x->>'id' = e->>'cal' limit 1) k(c) on true
  where w.user_id = (select auth.uid()) and p_to - p_from <= interval '8 days'
    and not coalesce((c->>'hidden')::boolean, false) and not coalesce((c->>'builtin')::boolean, false)
    and not coalesce((e->>'declined')::boolean, false) and upper(coalesce(e->>'status', '')) <> 'CANCELLED'
    and e->>'start' ~ '^\d{4}-\d{2}-\d{2}' and (e->>'start')::timestamptz < p_to + interval '1 day'
    and ((case when e->>'end' ~ '^\d{4}-\d{2}-\d{2}' then (e->>'end')::timestamptz end) > p_from - interval '1 day'
      or nullif(e->>'repeat', '') is not null or nullif(e->>'rrule', '') is not null or nullif(e->>'recurrenceId', '') is not null)
$$;
revoke all on function public.mail_daylight_events(timestamptz, timestamptz) from public, anon;
grant execute on function public.mail_daylight_events(timestamptz, timestamptz) to authenticated;
