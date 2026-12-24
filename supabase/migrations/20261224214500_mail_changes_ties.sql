-- Rows saved in one go share a moment: a page of changes always ends after a whole group of them, so none is skipped.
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
    'orders', (select coalesce(jsonb_agg(to_jsonb(o) - 'user_id' - 'check_ref'), '[]') from (select * from public.mail_orders where user_id = me and (since is null or p_full or greatest(updated_at, coalesce(live_changed_at, updated_at)) > since) order by last_at desc nulls last limit 200) o));
  if p_since is null or p_full then
    out := out || jsonb_build_object(
      'senders', (select coalesce(jsonb_agg(to_jsonb(s) order by s.created_at desc), '[]') from public.mail_senders s where s.user_id = me),
      'dismissals', (select coalesce(jsonb_agg(jsonb_build_object('message_id', x.message_id, 'kind', x.kind, 'answer', x.answer)), '[]') from public.mail_dismissals x where x.user_id = me));
  end if;
  return out;
end $$;
