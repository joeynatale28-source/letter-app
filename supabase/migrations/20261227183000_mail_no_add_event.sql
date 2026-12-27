-- Letter no longer adds events to Daylight, from the app or from an assistant.
revoke execute on function public.mail_add_daylight_event(jsonb) from authenticated;
