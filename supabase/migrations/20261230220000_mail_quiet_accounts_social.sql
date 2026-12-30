-- Account dots in quiet tones: the first palette was the most saturated thing on screen, and its red read as an alert.
update public.mail_accounts set color = case upper(color)
  when '#4C8DFF' then '#7089AE' when '#E5534B' then '#A284AD' when '#4DBDB3' then '#769A7C' when '#E0AE57' then '#AE945C'
  when '#A58BEF' then '#5F9698' when '#E57FA6' then '#A1867A' when '#7CB86A' then '#8E9362' when '#5FB7E5' then '#8C8C8C' else color end
where upper(color) in ('#4C8DFF', '#E5534B', '#4DBDB3', '#E0AE57', '#A58BEF', '#E57FA6', '#7CB86A', '#5FB7E5');
alter table public.mail_accounts alter column color set default '#7089AE';
-- A saved name that is the address with its ending cut off ("sam" for sam28@…) goes back to the whole of it.
update public.mail_accounts set label = split_part(email, '@', 1)
where label is not null and length(label) >= 5 and split_part(email, '@', 1) ~ ('^' || regexp_replace(label, '[^a-zA-Z0-9]', '.', 'g') || '[0-9]+$');
-- Social has its own tab. Mail from social networks that was filed under Promotions moves there, unless you put that sender elsewhere.
update public.mail_messages m set category = 'social'
where m.category = 'promotions'
  and split_part(lower(m.from_email), '@', 2) ~ '(^|\.)(facebookmail|facebook|linkedin|instagram|twitter|x|tiktok|pinterest|reddit|redditmail|discord|snapchat|nextdoor|strava)\.(com|net)$'
  and not exists (select 1 from public.mail_settings s where s.user_id = m.user_id and s.prefs -> 'categoryBySender' ? lower(m.from_email));
