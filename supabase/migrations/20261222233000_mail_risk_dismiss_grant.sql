-- "I know them" and "It's safe" clear the warning flag from the browser; RLS limits it to the owner's rows.
grant update (risk) on public.mail_messages to authenticated;
