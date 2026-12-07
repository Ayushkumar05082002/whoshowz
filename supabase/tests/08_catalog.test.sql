-- hq catalogue: events (create → publish → unpublish/cancel/duplicate/delete), formats, venues,
-- cities, banners, FAQs, settings (kill switch), notes. now() is fixed in a test transaction, so
-- "someone else saved since" is simulated by back-dating updated_at.

create temp table _c (k text primary key, v uuid);
grant all on _c to public;
create function pg_temp.c(p_key text) returns uuid language sql as $$ select v from _c where k = p_key $$;

insert into _c values ('ops', pg_temp.new_user('ops@whoshowz.in', false));
insert into _c values ('support', pg_temp.new_user('support@whoshowz.in', false));
insert into private.staff (user_id, role) values (pg_temp.c('ops'), 'ops'), (pg_temp.c('support'), 'support');

create function pg_temp.ops() returns uuid language sql as $$ select pg_temp.c('ops') $$;

create function pg_temp.quiz_user() returns uuid
language plpgsql as $$
declare
  v_user uuid := pg_temp.new_user();
  v_resp uuid;
begin
  perform pg_temp.make_ready(v_user);
  perform api.start_response(v_user);
  select id into v_resp from public.responses where user_id = v_user;
  perform pg_temp.answer_all(v_user, v_resp, '{}');
  perform api.submit_response(v_user, v_resp);
  return v_user;
end;
$$;

create function pg_temp.new_event(p_slug text, p_extra jsonb default '{}') returns jsonb
language sql as $$
  select api.admin_create_event(pg_temp.ops(), jsonb_build_object(
    'slug', p_slug, 'city_slug', 'new-delhi-ncr', 'format', 'dinner', 'title', 'table ' || p_slug,
    'area', 'hauz khas', 'starts_at', now() + interval '5 days') || p_extra)
$$;

-- ---------------------------------------------------------------- create
select pg_temp.lives($$ insert into _c select 'e1', (pg_temp.new_event('first-table') ->> 'id')::uuid $$, 'ops creates an event');
select pg_temp.is((select status from public.events where id = pg_temp.c('e1')), 'draft', 'new events start as drafts');
select pg_temp.is((select price_paise from public.events where id = pg_temp.c('e1')), 29900, '… at the default price');
select pg_temp.ok((select booking_closes_at = private.event_close_default(kind, starts_at) from public.events where id = pg_temp.c('e1')),
  '… with the derived booking close');
insert into private.settings (key, value) values ('events.default_capacity', '20');
select pg_temp.is((pg_temp.new_event('second-table') ->> 'capacity')::int, 20, 'new events take the default capacity setting');
select pg_temp.is(
  (select pg_temp.error_of($$ select pg_temp.new_event('bad', '{"status": "published"}') $$)),
  'WS422 unknown_field / status', 'status can''t be set through create (publish is its own action)');
select pg_temp.throws($$ select pg_temp.new_event('Bad Slug') $$, '23514', 'the table''s checks still apply (slug)');
select pg_temp.throws($$ select pg_temp.new_event('first-table') $$, '23505', 'a taken slug → 23505 (409 conflict)');
select pg_temp.throws($$ select pg_temp.new_event('nope', '{"format": "karaoke"}') $$, '23503', 'an unknown format → 23503');
select pg_temp.throws($$ select api.admin_create_event(pg_temp.c('support'), '{}') $$, 'WS403', 'support can''t create events');

-- ---------------------------------------------------------------- update + stale
select pg_temp.lives($$ select api.admin_update_event(pg_temp.ops(), pg_temp.c('e1'), '{"title": "the first table"}',
                                                       (select updated_at from public.events where id = pg_temp.c('e1'))) $$,
  'an edit with the current updated_at saves');
select pg_temp.is((select title from public.events where id = pg_temp.c('e1')), 'the first table', '… the change');
select pg_temp.ok(exists (select 1 from private.audit_log where action = 'event.update' and entity_id = pg_temp.c('e1')::text
                          and before ->> 'title' = 'table first-table' and after ->> 'title' = 'the first table'),
  '… audited with only the changed fields');
select pg_temp.throws($$ select api.admin_update_event(pg_temp.ops(), pg_temp.c('e1'), '{"title": "mine"}', now() - interval '2 minutes') $$,
  'WSA09', 'an edit from an older copy → WSA09 stale');
select pg_temp.throws($$ select api.admin_update_event(pg_temp.ops(), pg_temp.c('e1'), '{"cancel_reason": "x"}') $$,
  'WS422', 'fields outside the editable set → WS422');
select pg_temp.throws($$ select api.admin_update_event(pg_temp.ops(), gen_random_uuid(), '{}') $$, 'WS404', 'unknown event → WS404');

-- ---------------------------------------------------------------- publish
select pg_temp.lives($$ select api.admin_publish_event(pg_temp.ops(), pg_temp.c('e1')) $$, 'publish a draft');
select pg_temp.ok((select status = 'published' and published_at is not null from public.events where id = pg_temp.c('e1')),
  '… listed, with published_at');
select pg_temp.ok((api.list_events('new-delhi-ncr') -> 'events') @> jsonb_build_array(jsonb_build_object('slug', 'first-table')),
  '… and shows on the public list');
select pg_temp.throws($$ select api.admin_publish_event(pg_temp.ops(), pg_temp.c('e1')) $$, 'WS422', 'publishing twice → WS422');
insert into _c select 'past', (pg_temp.new_event('gone-table') ->> 'id')::uuid;
update public.events set starts_at = now() - interval '1 hour', booking_closes_at = now() - interval '2 hours' where id = pg_temp.c('past');
select pg_temp.is(pg_temp.error_of($$ select api.admin_publish_event(pg_temp.ops(), pg_temp.c('past')) $$),
  'WS422 starts_in_past', 'an event in the past can''t be published');
insert into _c select 'partner', (pg_temp.new_event('partner-night', '{"kind": "partner"}') ->> 'id')::uuid;
select pg_temp.throws($$ select api.admin_publish_event(pg_temp.ops(), pg_temp.c('partner')) $$, '23514',
  'a partner event needs a venue to publish');

-- ---------------------------------------------------------------- venues
select pg_temp.lives($$ insert into _c select 'v1', (api.admin_save_venue(pg_temp.ops(), null, jsonb_build_object(
    'city_slug', 'new-delhi-ncr', 'name', 'Café Lumen', 'type', 'cafe', 'area', 'Shahpur Jat',
    'address', '12 Main Rd', 'map_url', 'https://maps.example/lumen', 'contact_phone', '+919800000000')) ->> 'id')::uuid $$,
  'create a venue');
select pg_temp.throws($$ select api.admin_save_venue(pg_temp.ops(), null, '{"name": "x", "secret": 1}') $$, 'WS422', 'unknown venue field → WS422');
select pg_temp.lives($$ select api.admin_update_event(pg_temp.ops(), pg_temp.c('partner'), jsonb_build_object('venue_id', pg_temp.c('v1'))) $$,
  'pick the venue for the partner event');
select pg_temp.lives($$ select api.admin_publish_event(pg_temp.ops(), pg_temp.c('partner')) $$, '… which can now be published');
select pg_temp.is(
  (select e -> 'venue' ->> 'name' from jsonb_array_elements(api.list_events('new-delhi-ncr') -> 'events') e where e ->> 'slug' = 'partner-night'),
  'Café Lumen', 'the public card shows the venue record (no copied columns)');
select pg_temp.lives($$ select api.admin_save_venue(pg_temp.ops(), pg_temp.c('v1'), '{"name": "Café Lumen (rooftop)"}') $$, 'rename the venue');
select pg_temp.is(
  (select e -> 'venue' ->> 'name' from jsonb_array_elements(api.list_events('new-delhi-ncr') -> 'events') e where e ->> 'slug' = 'partner-night'),
  'Café Lumen (rooftop)', '… and every event at it follows');
select pg_temp.is((api.admin_get_venue(pg_temp.ops(), pg_temp.c('v1')) ->> 'upcoming')::int, 1, 'the venue counts its upcoming events');
select pg_temp.is(pg_temp.error_of($$ select api.admin_delete_venue(pg_temp.ops(), pg_temp.c('v1')) $$),
  'WSA10 venue_in_use', 'a venue in use can''t be deleted');
select pg_temp.lives($$ select api.admin_save_venue(pg_temp.ops(), pg_temp.c('v1'), '{"status": "archived"}') $$, '… but can be archived');
select pg_temp.is(jsonb_array_length(api.admin_list_venues(pg_temp.ops(), p_status => 'active')), 0, 'archived venues filter out');
select pg_temp.throws($$ select api.admin_save_venue(pg_temp.c('support'), null, '{"name": "x"}') $$, 'WS403', 'support can''t edit venues');

-- ---------------------------------------------------------------- bookings make edits careful
insert into _c values ('guest', pg_temp.quiz_user());
select api.hold_seat(pg_temp.c('guest'), pg_temp.c('e1'), 'test');
update public.bookings set status = 'confirmed', confirmed_at = now() where user_id = pg_temp.c('guest');
select pg_temp.is(pg_temp.error_of($$ select api.admin_update_event(pg_temp.ops(), pg_temp.c('e1'), '{"capacity": 0}') $$),
  'WS422 capacity_below_booked / 1', 'capacity can''t go below the seats taken');
update public.events set min_seats = 1 where id = pg_temp.c('e1');
select pg_temp.lives($$ select api.admin_update_event(pg_temp.ops(), pg_temp.c('e1'), '{"capacity": 1}') $$, 'capacity down to the seats taken is fine');
select pg_temp.is(pg_temp.error_of($$ select api.admin_update_event(pg_temp.ops(), pg_temp.c('e1'), '{"city_slug": "mumbai"}') $$),
  'WS422 has_bookings / city_slug', 'a booked event can''t move city');
select pg_temp.is(pg_temp.error_of($$ select api.admin_unpublish_event(pg_temp.ops(), pg_temp.c('e1')) $$),
  'WSA10 has_live_seats', 'a booked event can''t go back to draft');
select pg_temp.is(pg_temp.error_of($$ select api.admin_delete_event(pg_temp.ops(), pg_temp.c('e1')) $$),
  'WSA10 has_bookings', '… or be deleted');
select pg_temp.is((api.admin_get_event(pg_temp.ops(), pg_temp.c('e1')) -> 'stats' ->> 'confirmed')::int, 1, 'event stats count confirmed seats');
select pg_temp.is((api.admin_get_event(pg_temp.ops(), pg_temp.c('e1')) ->> 'can_delete')::boolean, false, '… and say it can''t be deleted');
select pg_temp.is(jsonb_array_length(api.admin_event_roster(pg_temp.ops(), pg_temp.c('e1'))), 1, 'the roster lists the confirmed guest');
select pg_temp.ok((api.admin_event_roster(pg_temp.ops(), pg_temp.c('e1')) -> 0 ->> 'email') like 'u-%@example.com', '… with contact details for ops');
select pg_temp.ok((api.admin_event_roster(pg_temp.ops(), pg_temp.c('e1')) -> 0 -> 'archetype') is not null, '… and their archetype');
select pg_temp.is(api.admin_add_note(pg_temp.ops(), 'event', pg_temp.c('e1'), '  host is running late  ') ->> 'body',
  'host is running late', 'notes are trimmed');
select pg_temp.is(jsonb_array_length(api.admin_get_event(pg_temp.ops(), pg_temp.c('e1')) -> 'notes'), 1, '… and show on the event');

-- ---------------------------------------------------------------- cancel
select pg_temp.is(pg_temp.error_of($$ select api.admin_cancel_event(pg_temp.ops(), pg_temp.c('e1'), '  ') $$),
  'WS422 reason_required', 'cancelling needs a reason');
select pg_temp.lives($$ select api.admin_cancel_event(pg_temp.ops(), pg_temp.c('e1'), 'venue flooded', false) $$, 'cancel the event');
select pg_temp.ok((select status = 'cancelled' and cancel_reason = 'venue flooded' from public.events where id = pg_temp.c('e1')),
  '… with its reason');
select pg_temp.is((select status || '/' || void_reason from public.bookings where user_id = pg_temp.c('guest')),
  'voided/event_cancelled', '… which voids the seat (full refund)');
select pg_temp.throws($$ select api.admin_update_event(pg_temp.ops(), pg_temp.c('e1'), '{"title": "back"}') $$, 'WS422', 'a cancelled event can''t be edited');

-- ---------------------------------------------------------------- duplicate, unpublish, delete
select pg_temp.is(
  api.admin_duplicate_event(pg_temp.ops(), pg_temp.c('e1'), '2027-01-15 20:00+05:30') ->> 'slug',
  'first-table-15jan', 'duplicate gets a dated slug');
select pg_temp.is(
  api.admin_duplicate_event(pg_temp.ops(), pg_temp.c('e1'), '2027-01-15 20:00+05:30') ->> 'slug',
  'first-table-15jan-2', '… unique on a second copy');
select pg_temp.is(
  api.admin_duplicate_event(pg_temp.ops(), (select id from public.events where slug = 'first-table-15jan'), '2027-02-01 20:00+05:30') ->> 'slug',
  'first-table-1feb', '… and a copy of a copy doesn''t stack dates');
select pg_temp.is((select status || '/' || title from public.events where slug = 'first-table-15jan'), 'draft/the first table',
  'the copy is a draft with the same details');
select pg_temp.throws($$ select api.admin_duplicate_event(pg_temp.ops(), pg_temp.c('e1'), now() - interval '1 day') $$, 'WS422',
  'a copy can''t start in the past');
select pg_temp.lives($$ select api.admin_unpublish_event(pg_temp.ops(), pg_temp.c('partner')) $$, 'an unbooked event goes back to draft');
select pg_temp.ok((select status = 'draft' and published_at is null from public.events where id = pg_temp.c('partner')), '… unlisted');
select pg_temp.lives($$ select api.admin_delete_event(pg_temp.ops(), pg_temp.c('partner')) $$, '… and can be deleted');
select pg_temp.ok(not exists (select 1 from public.events where id = pg_temp.c('partner')), '… gone');
select pg_temp.lives($$ select api.admin_delete_venue(pg_temp.ops(), pg_temp.c('v1')) $$, 'a venue no longer in use can be deleted');

-- ---------------------------------------------------------------- list + paging
select pg_temp.is(jsonb_array_length(api.admin_list_events(pg_temp.ops(), p_limit => 200) -> 'items'),
  (select count(*)::int from public.events), 'list_events lists every event');
select pg_temp.is(jsonb_array_length(api.admin_list_events(pg_temp.ops(), p_q => 'FIRST', p_status => 'draft') -> 'items'), 3,
  'search + status filter');
select pg_temp.ok(
  (select (api.admin_list_events(pg_temp.ops(), p_limit => 2, p_order => 'asc',
            p_cursor => api.admin_list_events(pg_temp.ops(), p_limit => 2, p_order => 'asc') ->> 'next_cursor') -> 'items' -> 0 ->> 'starts_at')::timestamptz
   >= (api.admin_list_events(pg_temp.ops(), p_limit => 2, p_order => 'asc') -> 'items' -> 1 ->> 'starts_at')::timestamptz),
  'the cursor continues where the page ended');
select pg_temp.throws($$ select api.admin_list_events(pg_temp.ops(), p_cursor => 'nope') $$, 'WS422', 'a bad cursor → WS422');
select pg_temp.throws($$ select api.admin_list_events(pg_temp.ops(), p_limit => 500) $$, 'WS422', 'limit is capped at 200');

-- ---------------------------------------------------------------- formats
select pg_temp.lives($$ select api.admin_save_format(pg_temp.ops(), 'karaoke', '{"label": "karaoke night", "emoji": "🎤", "sort": 60}') $$,
  'add a format');
select pg_temp.is((select plural from public.event_formats where key = 'karaoke'), 'karaoke night', 'plural defaults to the label');
select pg_temp.ok(private.formats_json() @> '[{"key": "karaoke"}]', 'the public formats include it');
select pg_temp.lives($$ select pg_temp.new_event('mic-drop', '{"format": "karaoke"}') $$, 'events can use it');
select pg_temp.ok(pg_temp.error_of($$ select api.admin_delete_format(pg_temp.ops(), 'karaoke') $$) like 'WSA10 format_in_use%',
  'a format in use can''t be deleted');
select pg_temp.ok(pg_temp.error_of($$ select api.admin_delete_format(pg_temp.ops(), 'dinner') $$) like 'WSA10 builtin_format%',
  'built-in formats can''t be deleted');
select pg_temp.lives($$ select api.admin_save_format(pg_temp.ops(), 'karaoke', '{"active": false}') $$, 'switch it off');
select pg_temp.ok(not private.formats_json() @> '[{"key": "karaoke"}]', '… gone from the public list');
select pg_temp.is(pg_temp.error_of($$ select api.admin_publish_event(pg_temp.ops(), (select id from public.events where slug = 'mic-drop')) $$),
  'WS422 format_inactive', '… and events using it can''t be published');
select pg_temp.throws($$ select api.admin_save_format(pg_temp.ops(), 'karaoke', '{"active": true}', now() - interval '2 hours') $$,
  'WSA09', 'format edits check for staleness');
select pg_temp.is((select count(*)::int from jsonb_array_elements(api.admin_list_formats(pg_temp.ops())) f where (f ->> 'builtin')::boolean), 5,
  'list_formats marks the five built-ins');

-- ---------------------------------------------------------------- cities
select pg_temp.throws($$ select api.admin_save_city(pg_temp.ops(), 'pune', '{"name": "Pune"}') $$, 'WS403', 'cities need settings.write');
insert into _c values ('admin', pg_temp.new_user('admin@whoshowz.in', false));
insert into private.staff (user_id, role) values (pg_temp.c('admin'), 'admin');
select pg_temp.lives($$ select api.admin_save_city(pg_temp.c('admin'), 'pune', '{"name": "Pune"}') $$, 'an admin adds a city');
select pg_temp.is((select status from public.cities where slug = 'pune'), 'waitlist', '… on the waitlist by default');
select pg_temp.ok(pg_temp.error_of($$ select api.admin_delete_city(pg_temp.c('admin'), 'new-delhi-ncr') $$) like 'WSA10 city_in_use%',
  'a city with people or events can''t be deleted');
select pg_temp.lives($$ select api.admin_delete_city(pg_temp.c('admin'), 'pune') $$, 'an empty city can');

-- ---------------------------------------------------------------- banners + FAQs + get_content
select pg_temp.ok(jsonb_array_length(api.get_content('landing') -> 'faqs') = 9, 'the landing FAQ is seeded (9)');
select pg_temp.ok(jsonb_array_length(api.get_content('events') -> 'faqs') = 6, 'the events FAQ is seeded (6)');
select pg_temp.lives($$ insert into _c select 'b1', (api.admin_save_banner(pg_temp.ops(), null,
    '{"message": "new tables every friday", "placement": "events", "status": "published"}') ->> 'id')::uuid $$,
  'publish a banner');
select pg_temp.is(jsonb_array_length(api.get_content('events') -> 'banners'), 1, 'it shows on /events/');
select pg_temp.is(jsonb_array_length(api.get_content('landing') -> 'banners'), 0, '… not on the landing page');
select pg_temp.lives($$ select api.admin_save_banner(pg_temp.ops(), pg_temp.c('b1'), jsonb_build_object('starts_at', now() + interval '1 day')) $$,
  'schedule it for tomorrow');
select pg_temp.is(jsonb_array_length(api.get_content('events') -> 'banners'), 0, '… hidden until then');
select pg_temp.throws($$ select api.admin_save_banner(pg_temp.ops(), null, '{"message": "x", "link_url": "javascript:alert(1)", "link_label": "go"}') $$,
  '23514', 'banner links are https or site paths only');
select pg_temp.lives($$ select api.admin_delete_banner(pg_temp.ops(), pg_temp.c('b1')) $$, 'delete a banner');
select pg_temp.lives($$ insert into _c select 'f1', (api.admin_save_faq(pg_temp.ops(), null,
    '{"question": "can i bring a friend?", "answer": "**no** — that''s the point.", "placement": "events", "status": "published"}') ->> 'id')::uuid $$,
  'add a FAQ');
select pg_temp.is((api.get_content('events') -> 'faqs' -> -1 ->> 'question'), 'can i bring a friend?', 'new questions go last');
select pg_temp.lives($$ select api.admin_reorder_faqs(pg_temp.ops(), array[pg_temp.c('f1')]
    || array(select id from public.faqs where placement = 'events' and id <> pg_temp.c('f1') order by sort)) $$, 'reorder');
select pg_temp.is((api.get_content('events') -> 'faqs' -> 0 ->> 'question'), 'can i bring a friend?', '… to the top');
select pg_temp.lives($$ select api.admin_delete_faq(pg_temp.ops(), pg_temp.c('f1')) $$, 'delete a FAQ');
select pg_temp.ok((api.admin_list_content(pg_temp.c('support')) -> 'faqs') is not null, 'support can read content');
select pg_temp.throws($$ select api.admin_save_faq(pg_temp.c('support'), null, '{"question": "x?", "answer": "y"}') $$, 'WS403', '… not change it');

-- ---------------------------------------------------------------- settings: the booking kill switch
insert into _c values ('booker', pg_temp.quiz_user());
select pg_temp.lives($$ select api.admin_update_settings(pg_temp.c('admin'), '{"booking.enabled": false}') $$, 'pause booking');
select pg_temp.is((api.admin_get_settings(pg_temp.ops()) -> 'booking.enabled' ->> 'value'), 'false', 'settings read back');
select pg_temp.is((api.admin_get_settings(pg_temp.ops()) -> 'booking.enabled' ->> 'updated_by'), 'admin@whoshowz.in', '… with who changed them');
update public.events set status = 'published', published_at = now() where slug = 'second-table';
select pg_temp.throws($$ select api.hold_seat(pg_temp.c('booker'), (select id from public.events where slug = 'second-table')) $$,
  'WSB07', 'paused: hold_seat → WSB07');
select pg_temp.lives($$ select api.admin_update_settings(pg_temp.c('admin'), '{"booking.enabled": true}') $$, 'resume booking');
select pg_temp.lives($$ select api.hold_seat(pg_temp.c('booker'), (select id from public.events where slug = 'second-table')) $$,
  'booking works again');
select pg_temp.ok(exists (select 1 from private.audit_log where action = 'settings.update' and summary = 'booking.enabled'),
  'settings changes are audited');
select pg_temp.throws($$ select api.admin_update_settings(pg_temp.c('admin'), '[1]') $$, 'WS422', 'settings must be an object');
