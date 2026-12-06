-- Scoring: archetypes come out where the content intends, deterministically.

create temp table _arch (persona text primary key, uid uuid, rid uuid, picks jsonb, expected text);
grant all on _arch to public;

insert into _arch (persona, picks, expected) values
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

update _arch set uid = pg_temp.new_user();
select api.start_response(uid) from _arch;
update _arch a set rid = r.id from public.responses r where r.user_id = a.uid;
select pg_temp.answer_all(uid, rid, picks) from _arch;
select pg_temp.make_ready(uid) from _arch;
select api.submit_response(uid, rid) from _arch;

select pg_temp.is(
  (select r.result -> 'archetype' ->> 'key' from public.responses r where r.id = a.rid),
  a.expected,
  format('a %s-style answer set lands on %s', a.persona, a.expected))
from _arch a order by a.persona;

select pg_temp.is(
  (select private.compute_result(rid) from _arch where persona = 'spark'),
  (select r.result from public.responses r join _arch a on a.rid = r.id where a.persona = 'spark'),
  'scoring is deterministic (recomputing gives the same result)');

select pg_temp.ok(
  (select (r.result -> 'traits' ->> 'energy')::numeric > 0.6 from public.responses r join _arch a on a.rid = r.id where a.persona = 'spark')
  and (select (r.result -> 'traits' ->> 'energy')::numeric < -0.4 from public.responses r join _arch a on a.rid = r.id where a.persona = 'blanket'),
  'energy separates the spark from the comfort blanket');

select pg_temp.is(
  (select r.result -> 'tags' -> 'humour' ->> 0 from public.responses r join _arch a on a.rid = r.id where a.persona = 'ceo'),
  'deadpan', 'categorical tags are kept (humour = deadpan)');

-- The scout picks no option that carries a directness weight. least()/greatest() ignore NULLs,
-- so a careless clamp turns "no signal" into the maximum (+1) — it must be neutral.
select pg_temp.is(
  (select (r.result -> 'traits' ->> 'directness')::numeric from public.responses r join _arch a on a.rid = r.id where a.persona = 'scout'),
  0::numeric, 'a trait none of the answers touch scores 0, not +1');

select pg_temp.ok(
  (select bool_and((t.value)::numeric between -1 and 1)
   from public.responses r join _arch a on a.rid = r.id, jsonb_each(r.result -> 'traits') t),
  'every trait stays within [-1, 1]');
