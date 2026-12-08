-- Scoring: archetypes come out where the content intends, deterministically, for the current
-- questionnaire (v2) and for responses still pinned to v1.

create temp table _arch (persona text primary key, uid uuid, rid uuid, picks jsonb, expected text);
grant all on _arch to public;

insert into _arch (persona, picks, expected) values
  ('spark', '{"friends_describe":["extrovert","funny"],"stranger_room":"start_conversations","ideal_weekend":"parties_nightlife",
              "talk_topics":["music_concerts","memes","cricket_sports"],"music_taste":["punjabi","edm_techno","bollywood"],
              "free_day":"concerts_festivals","favourite_titles":["znmd","yjhd"],"hangout_scene":["clubs","rooftop_lounges"],
              "job_title":"Marketing lead","drinks_smoking":["drinks_socially"],
              "conversation_types":["jokes_banter","bollywood_gossip_memes"],"group_role":"comedian",
              "vibe_with":["funny","adventurous_outgoing","easygoing"]}', 'the_spark'),
  ('philosopher', '{"friends_describe":["introvert","calm_observant"],"stranger_room":"observe_first","ideal_weekend":"cafe_hopping",
              "talk_topics":["psychology_philosophy","travel"],"music_taste":["indie","classical_instrumental"],
              "free_day":"long_conversations","favourite_titles":["masaan","dark"],"hangout_scene":["aesthetic_cafes","house_gatherings"],
              "job_title":null,"drinks_smoking":["neither"],"conversation_types":["deep_conversations","travel_stories"],
              "group_role":"question_asker","vibe_with":["intellectual_curious","creative_expressive","calm_understanding"]}',
   'the_2am_philosopher'),
  ('ceo', '{"friends_describe":["ambivert"],"stranger_room":"find_common_ground","ideal_weekend":"cafe_hopping",
              "talk_topics":["startups_tech","cricket_sports"],"music_taste":["english_pop_rnb","hip_hop_rap"],
              "free_day":"watch_sports","favourite_titles":["scam_1992","the_social_network","suits"],"hangout_scene":["rooftop_lounges"],
              "job_title":"Founder","drinks_smoking":["drinks_socially"],"conversation_types":["business_ambitions"],
              "group_role":"connector","vibe_with":["ambitious"]}', 'the_group_chat_ceo'),
  ('goblin', '{"friends_describe":["extrovert","funny"],"stranger_room":"start_conversations","ideal_weekend":"road_trips",
              "talk_topics":["travel","memes","food_cafes"],"music_taste":["everything"],
              "free_day":"explore_city","favourite_titles":{"options":["znmd","money_heist"],"custom":["Delhi 6"]},
              "hangout_scene":["street_food","outdoor_adventures"],"job_title":null,
              "drinks_smoking":["drinks_regularly","smokes_occasionally"],"conversation_types":["a_mix"],
              "group_role":"comedian","vibe_with":["adventurous_outgoing","easygoing","funny"]}', 'the_chaos_goblin'),
  ('blanket', '{"friends_describe":["introvert","calm_observant"],"stranger_room":"stick_together","ideal_weekend":"netflix_indoors",
              "talk_topics":["bollywood_ott","food_cafes"],"music_taste":["bollywood","classical_instrumental"],
              "free_day":"long_conversations","favourite_titles":["kkhh","gullak","friends"],
              "hangout_scene":["house_gatherings","aesthetic_cafes"],"job_title":"Teacher","drinks_smoking":["prefer_not_to_say"],
              "conversation_types":["deep_conversations"],"group_role":"listener","vibe_with":["calm_understanding"]}',
   'the_comfort_blanket'),
  ('scout', '{"friends_describe":["ambivert","funny"],"stranger_room":"find_common_ground","ideal_weekend":"road_trips",
              "talk_topics":["travel","food_cafes","psychology_philosophy"],"music_taste":["indie"],
              "free_day":"explore_city","favourite_titles":["your_name","spirited_away"],
              "hangout_scene":["street_food","outdoor_adventures"],"job_title":"UX researcher","drinks_smoking":["drinks_socially"],
              "conversation_types":["travel_stories","deep_conversations"],"group_role":"question_asker",
              "vibe_with":["creative_expressive","intellectual_curious","adventurous_outgoing"]}', 'the_side_quest_scout');

update _arch set uid = pg_temp.new_user();
select api.start_response(uid) from _arch;
update _arch a set rid = r.id from public.responses r where r.user_id = a.uid;
select pg_temp.answer_all(uid, rid, picks) from _arch;
select pg_temp.make_ready(uid) from _arch;
select api.submit_response(uid, rid) from _arch;

create function pg_temp.res(p_persona text) returns jsonb language sql as $$
  select r.result from public.responses r join _arch a on a.rid = r.id where a.persona = p_persona
$$;

select pg_temp.is(
  (select r.result -> 'archetype' ->> 'key' from public.responses r where r.id = a.rid),
  a.expected,
  format('v2: a %s-style answer set lands on %s', a.persona, a.expected))
from _arch a order by a.persona;

select pg_temp.is(
  (select private.compute_result(rid) from _arch where persona = 'spark'),
  pg_temp.res('spark'),
  'scoring is deterministic (recomputing gives the same result)');

select pg_temp.ok(
  (pg_temp.res('spark') -> 'traits' ->> 'energy')::numeric > 0.6
  and (pg_temp.res('blanket') -> 'traits' ->> 'energy')::numeric < -0.4,
  'energy separates the spark from the comfort blanket');

-- The scout picks no option that carries a directness weight. least()/greatest() ignore NULLs,
-- so a careless clamp turns "no signal" into the maximum (+1) — it must be neutral.
select pg_temp.is(
  (pg_temp.res('scout') -> 'traits' ->> 'directness')::numeric,
  0::numeric, 'a trait none of the answers touch scores 0, not +1');

select pg_temp.ok(
  (select bool_and((t.value)::numeric between -1 and 1)
   from public.responses r join _arch a on a.rid = r.id, jsonb_each(r.result -> 'traits') t),
  'every trait stays within [-1, 1]');

-- optional answers carry no weight: skipping them, or answering them, changes no trait
select pg_temp.is(
  pg_temp.res('philosopher') -> 'traits',
  (select private.compute_result(rid) -> 'traits' from _arch where persona = 'philosopher'),
  'a skipped job title / drinking answer does not move the traits');
select pg_temp.is(pg_temp.res('philosopher') -> 'tags' -> 'drinks', '["no"]'::jsonb, '"i don''t drink or smoke" → drinks: no');
select pg_temp.is(pg_temp.res('philosopher') -> 'tags' -> 'smokes', '["no"]'::jsonb, '… smokes: no');
select pg_temp.ok(not (pg_temp.res('blanket') -> 'tags' ? 'drinks'), '"prefer not to say" records nothing');
select pg_temp.is(
  pg_temp.res('goblin') -> 'tags' -> 'drinks', '["regular"]'::jsonb, 'drinks regularly → drinks: regular');

-- events matching keeps working off the same tag dimensions
select pg_temp.ok(
  (select bool_and(jsonb_typeof(pg_temp.res(persona) -> 'tags' -> 'interests') = 'array') from _arch),
  'every persona has interest tags for event matching');
select pg_temp.ok(pg_temp.res('spark') -> 'tags' -> 'scenes' ? 'nightlife', 'the spark''s scenes include nightlife');
select pg_temp.ok(pg_temp.res('ceo') -> 'tags' -> 'interests' ? 'tech', 'the ceo''s interests include tech');

-- favourite titles + their genres
select pg_temp.is(pg_temp.res('goblin') -> 'favourites', '["Zindagi Na Milegi Dobara", "Money Heist", "Delhi 6"]'::jsonb,
  'favourites: list picks in list order, then own titles');
select pg_temp.ok(pg_temp.res('ceo') -> 'tags' -> 'genres' ->> 0 is not null, 'genres of picked titles are tagged');
select pg_temp.is(pg_temp.res('scout') -> 'tags' -> 'screen', '["anime"]'::jsonb, '… and where they are from');

-- ---------------------------------------------------------------- v1 responses still score
create temp table _v1 (persona text primary key, uid uuid, rid uuid, picks jsonb, expected text);
grant all on _v1 to public;

insert into _v1 (persona, picks, expected) values
  ('spark', '{"friday_invite":"shoes_on","social_battery":100,"room_of_strangers":"host_mode","deep_or_loud":"loud_group",
              "trip_planning":"reels","breakup_friend":"distraction","disagreement":"joke_pivot","humour":"unhinged",
              "side_quests":["dance","music","sports"],"dream_sunday":"rooftop","cafe_closed":"you_pick",
              "ideal_table":"hype_crew","hoping_for":["fun_nights","crew"],"table_ick":"silence"}', 'the_spark'),
  ('philosopher', '{"friday_invite":"whos_coming","social_battery":20,"room_of_strangers":"snack_scout","deep_or_loud":"deep_table",
              "trip_planning":"im_in","breakup_friend":"listener","disagreement":"curious","humour":"deadpan",
              "side_quests":["books","art","movies"],"dream_sunday":"workshop","cafe_closed":"you_pick",
              "ideal_table":"chill_listeners","hoping_for":["friends"],"table_ick":"phone_zombie"}', 'the_2am_philosopher'),
  ('ceo', '{"friday_invite":"whos_coming","social_battery":60,"room_of_strangers":"host_mode","deep_or_loud":"deep_table",
              "trip_planning":"spreadsheet","breakup_friend":"brutal","disagreement":"debate","humour":"deadpan",
              "side_quests":["tech","sports","games"],"dream_sunday":"board_games","cafe_closed":"backup",
              "ideal_table":"like_me","hoping_for":["my_field","crew"],"table_ick":"monologue"}', 'the_group_chat_ceo'),
  ('goblin', '{"friday_invite":"shoes_on","social_battery":80,"room_of_strangers":"compliment","deep_or_loud":"loud_group",
              "trip_planning":"ghost","breakup_friend":"memes","disagreement":"joke_pivot","humour":"unhinged",
              "side_quests":["travel","fashion","dance"],"dream_sunday":"sunrise_trek","cafe_closed":"weird_spot",
              "ideal_table":"wild_mix","hoping_for":["fun_nights","new_city"],"table_ick":"silence"}', 'the_chaos_goblin'),
  ('blanket', '{"friday_invite":"blanket","social_battery":10,"room_of_strangers":"find_the_dog","deep_or_loud":"deep_table",
              "trip_planning":"im_in","breakup_friend":"listener","disagreement":"let_it_go","humour":"wholesome",
              "side_quests":["wellness","movies","games"],"dream_sunday":"board_games","cafe_closed":"maggi",
              "ideal_table":"chill_listeners","hoping_for":["friends"],"table_ick":"judgy"}', 'the_comfort_blanket'),
  ('scout', '{"friday_invite":"plus_one","social_battery":55,"room_of_strangers":"snack_scout","deep_or_loud":"deep_table",
              "trip_planning":"reels","breakup_friend":"distraction","disagreement":"curious","humour":"puns",
              "side_quests":["travel","art","food"],"dream_sunday":"sunrise_trek","cafe_closed":"weird_spot",
              "ideal_table":"wild_mix","hoping_for":["new_city","friends"],"table_ick":"phone_zombie"}', 'the_side_quest_scout');

update _v1 set uid = pg_temp.new_user();
update _v1 set rid = pg_temp.legacy_response(uid, 1, picks);

select pg_temp.is(
  (select r.result -> 'archetype' ->> 'key' from public.responses r where r.id = v.rid),
  v.expected,
  format('v1: a %s-style answer set still lands on %s', v.persona, v.expected))
from _v1 v order by v.persona;

select pg_temp.is(
  (select r.result -> 'tags' -> 'humour' ->> 0 from public.responses r join _v1 v on v.rid = r.id where v.persona = 'ceo'),
  'deadpan', 'v1 categorical tags are kept (humour = deadpan)');
select pg_temp.is(
  (select (r.result -> 'traits' ->> 'directness')::numeric from public.responses r join _v1 v on v.rid = r.id where v.persona = 'scout'),
  0::numeric, 'v1: an untouched trait still scores 0');
select pg_temp.ok(
  (select bool_and(not (r.result ? 'favourites')) from public.responses r join _v1 v on v.rid = r.id),
  'v1 results have no favourites key (same shape as before)');
