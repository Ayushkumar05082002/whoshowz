-- =============================================================================
-- Cities: match the landing page — New Delhi NCR is live, every other city is "coming soon".
--
--   new-delhi-ncr  New Delhi NCR  live      (new; takes over the old "delhi" waitlist)
--   gurgaon        Gurgaon        waitlist  (was "next")
--   jaipur         Jaipur         waitlist  (absorbs MUJ)
--   bangalore      Bangalore      waitlist
--
-- muj-jaipur and delhi go away. Profiles that picked them are moved first, so nobody's city is
-- nulled by the `on delete set null` foreign key. Safe to re-run.
-- Keep in step with `cities` in supabase/content/questionnaire.vibe.v1.json (the local mock reads it).
-- =============================================================================

insert into public.cities (slug, name, status, sort) values
  ('new-delhi-ncr', 'New Delhi NCR', 'live', 10),
  ('gurgaon', 'Gurgaon', 'waitlist', 20),
  ('jaipur', 'Jaipur', 'waitlist', 30),
  ('bangalore', 'Bangalore', 'waitlist', 40)
on conflict (slug) do update
  set name = excluded.name, status = excluded.status, sort = excluded.sort;

update public.profiles set city_slug = 'new-delhi-ncr' where city_slug = 'delhi';
update public.profiles set city_slug = 'jaipur' where city_slug = 'muj-jaipur';

delete from public.cities where slug in ('delhi', 'muj-jaipur');
