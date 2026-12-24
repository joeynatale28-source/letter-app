-- A deleted draft goes to Trash and an archived one to Archive, so they need their own states.
-- Only 'draft', 'scheduled' and 'failed' can ever be claimed for sending, so neither of these can go out.
alter table public.mail_drafts drop constraint mail_drafts_status_check;
alter table public.mail_drafts add constraint mail_drafts_status_check check (status in ('draft','scheduled','sending','sent','failed','trashed','archived'));
