-- Mail found by searching further back is marked older and left out of the mailboxes. Setting it aside is asking to keep it at hand, so it joins them.
create or replace function public.mail_set_aside(p_ids uuid[], p_on boolean default true) returns int language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := auth.uid(); n int;
begin
  if me is null or auth.jwt() ->> 'client_id' is not null then raise exception 'not allowed' using errcode = '42501'; end if;
  if coalesce(array_length(p_ids, 1), 0) > 500 then raise exception 'too many' using errcode = '22023'; end if;
  update public.mail_messages m set set_aside_at = case when p_on then coalesce(m.set_aside_at, now()) end, older = m.older and not p_on
    where m.user_id = me and (m.account_id, m.thread_key) in (select x.account_id, x.thread_key from public.mail_messages x where x.user_id = me and x.id = any (p_ids))
      and (not p_on or m.folder not in ('drafts', 'trash', 'spam', 'sent')) and (m.set_aside_at is not null) is distinct from p_on;
  get diagnostics n = row_count; return n;
end $$;
