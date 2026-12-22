-- The project has one consent page (Daylight's). So that it can hand a request for Letter over to Letter, it needs to
-- know which app the request is for. This returns only that address, for one authorization id, to a signed-in person.
create or replace function public.mail_oauth_resource(p_authorization_id text) returns text
language sql stable security definer set search_path = '' as $$
  select a.resource from auth.oauth_authorizations a
  where a.authorization_id = p_authorization_id
    and (select auth.uid()) is not null and (select auth.jwt() ->> 'client_id') is null
    and (a.user_id is null or a.user_id = (select auth.uid()))
$$;
revoke all on function public.mail_oauth_resource(text) from public, anon;
grant execute on function public.mail_oauth_resource(text) to authenticated;

-- Follow-up (mail_oauth_resource_signed_out): the hand-off happens before anyone signs in to Daylight.
create or replace function public.mail_oauth_resource(p_authorization_id text) returns text
language sql stable security definer set search_path = '' as $$
  select a.resource from auth.oauth_authorizations a
  where a.authorization_id = p_authorization_id and (select auth.jwt() ->> 'client_id') is null
$$;
grant execute on function public.mail_oauth_resource(text) to anon, authenticated;
