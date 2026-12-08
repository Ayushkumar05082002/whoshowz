/**
 * Shared fixtures: the real questionnaire content (v2 = published; v1 = what earlier takers
 * answered), FlowState builders, persona pick-sets and random answer sets.
 */
import rawV1 from '@content/questionnaire.vibe.v1.json';
import raw from '@content/questionnaire.vibe.v2.json';
import type { ProfileDTO } from '@shared/contract.ts';
import type { FlowState } from '../../site/src/froggy/machine.ts';
import { toQuestionnaireDTO } from '../../site/src/froggy/mock.ts';
import type { ContentDoc, Picks } from '../../site/src/froggy/scoring.ts';

/** The published questionnaire (v2). */
export const DOC = raw as unknown as ContentDoc;
/** The questionnaire people answered before v2. */
export const DOC_V1 = rawV1 as unknown as ContentDoc;
export const Q = toQuestionnaireDTO(DOC);
export const QUESTIONS = Q.questions;
export const FIRST = QUESTIONS[0]!;
export const LAST = QUESTIONS.at(-1)!;
export const REQUIRED = QUESTIONS.filter((q) => q.required !== false);

export const emptyProfile = (): ProfileDTO => ({
  displayName: null, citySlug: null, cityOther: null, ageBracket: null, gender: null,
  tablePref: null, languages: [], whatsapp: null, rulesVersion: null, rulesAcceptedAt: null,
});

export function fresh(over: Partial<FlowState> = {}): FlowState {
  return {
    questionnaire: Q,
    profile: emptyProfile(),
    answers: {},
    user: { isAnonymous: true, email: null },
    pendingEmail: null,
    submitted: false,
    ...over,
  };
}

/** Answers every question: its first option, the scale's initial value, a job title for text. */
export function answered(s: FlowState = fresh()): FlowState {
  for (const q of QUESTIONS) {
    s.answers[q.key] = q.kind === 'scale' ? { options: [], scale: q.scale!.initial }
      : q.kind === 'text' ? { options: [], scale: null, text: 'Product designer' }
      : { options: [q.options[0]!.key], scale: null };
  }
  return s;
}

/** Everything a submit needs. */
export function complete(s: FlowState = answered()): FlowState {
  Object.assign(s.profile, {
    displayName: 'Riya', citySlug: 'gurgaon', ageBracket: '21_24', gender: 'woman', tablePref: 'either',
    languages: ['english'], whatsapp: '+919876543210', rulesVersion: 'v1',
  });
  s.user = { isAnonymous: false, email: 'riya@example.com' };
  return s;
}

/**
 * One question's pick, as the DB test harness (pg_temp.answer_all) takes it: an option key · keys
 * (multi/search) · a number (scale) · a string on text questions · own titles · null = skipped.
 */
export type PickValue = string | number | string[] | null | { options: string[]; custom: string[] };
export type PickSet = Record<string, PickValue>;
export interface Persona {
  expected: string;
  picks: PickSet;
}

/** v2 persona pick-sets (the same as supabase/tests/04_scoring.test.sql). */
export const PERSONAS: Record<string, Persona> = {
  spark: {
    expected: 'the_spark',
    picks: {
      friends_describe: ['extrovert', 'funny'], stranger_room: 'start_conversations', ideal_weekend: 'parties_nightlife',
      talk_topics: ['music_concerts', 'memes', 'cricket_sports'], music_taste: ['punjabi', 'edm_techno', 'bollywood'],
      free_day: 'concerts_festivals', favourite_titles: ['znmd', 'yjhd'], hangout_scene: ['clubs', 'rooftop_lounges'],
      job_title: 'Marketing lead', drinks_smoking: ['drinks_socially'], conversation_types: ['jokes_banter', 'bollywood_gossip_memes'],
      group_role: 'comedian', vibe_with: ['funny', 'adventurous_outgoing', 'easygoing'],
    },
  },
  philosopher: {
    expected: 'the_2am_philosopher',
    picks: {
      friends_describe: ['introvert', 'calm_observant'], stranger_room: 'observe_first', ideal_weekend: 'cafe_hopping',
      talk_topics: ['psychology_philosophy', 'travel'], music_taste: ['indie', 'classical_instrumental'],
      free_day: 'long_conversations', favourite_titles: ['masaan', 'dark'], hangout_scene: ['aesthetic_cafes', 'house_gatherings'],
      job_title: null, drinks_smoking: ['neither'], conversation_types: ['deep_conversations', 'travel_stories'],
      group_role: 'question_asker', vibe_with: ['intellectual_curious', 'creative_expressive', 'calm_understanding'],
    },
  },
  ceo: {
    expected: 'the_group_chat_ceo',
    picks: {
      friends_describe: ['ambivert'], stranger_room: 'find_common_ground', ideal_weekend: 'cafe_hopping',
      talk_topics: ['startups_tech', 'cricket_sports'], music_taste: ['english_pop_rnb', 'hip_hop_rap'],
      free_day: 'watch_sports', favourite_titles: ['scam_1992', 'the_social_network', 'suits'], hangout_scene: ['rooftop_lounges'],
      job_title: 'Founder', drinks_smoking: ['drinks_socially'], conversation_types: ['business_ambitions'],
      group_role: 'connector', vibe_with: ['ambitious'],
    },
  },
  goblin: {
    expected: 'the_chaos_goblin',
    picks: {
      friends_describe: ['extrovert', 'funny'], stranger_room: 'start_conversations', ideal_weekend: 'road_trips',
      talk_topics: ['travel', 'memes', 'food_cafes'], music_taste: ['everything'],
      free_day: 'explore_city', favourite_titles: { options: ['znmd', 'money_heist'], custom: ['Delhi 6'] },
      hangout_scene: ['street_food', 'outdoor_adventures'], job_title: null,
      drinks_smoking: ['drinks_regularly', 'smokes_occasionally'], conversation_types: ['a_mix'],
      group_role: 'comedian', vibe_with: ['adventurous_outgoing', 'easygoing', 'funny'],
    },
  },
  blanket: {
    expected: 'the_comfort_blanket',
    picks: {
      friends_describe: ['introvert', 'calm_observant'], stranger_room: 'stick_together', ideal_weekend: 'netflix_indoors',
      talk_topics: ['bollywood_ott', 'food_cafes'], music_taste: ['bollywood', 'classical_instrumental'],
      free_day: 'long_conversations', favourite_titles: ['kkhh', 'gullak', 'friends'],
      hangout_scene: ['house_gatherings', 'aesthetic_cafes'], job_title: 'Teacher', drinks_smoking: ['prefer_not_to_say'],
      conversation_types: ['deep_conversations'], group_role: 'listener', vibe_with: ['calm_understanding'],
    },
  },
  scout: {
    expected: 'the_side_quest_scout',
    picks: {
      friends_describe: ['ambivert', 'funny'], stranger_room: 'find_common_ground', ideal_weekend: 'road_trips',
      talk_topics: ['travel', 'food_cafes', 'psychology_philosophy'], music_taste: ['indie'],
      free_day: 'explore_city', favourite_titles: ['your_name', 'spirited_away'],
      hangout_scene: ['street_food', 'outdoor_adventures'], job_title: 'UX researcher', drinks_smoking: ['drinks_socially'],
      conversation_types: ['travel_stories', 'deep_conversations'], group_role: 'question_asker',
      vibe_with: ['creative_expressive', 'intellectual_curious', 'adventurous_outgoing'],
    },
  },
};

/** v1 persona pick-sets (supabase/tests/04_scoring.test.sql, "v1 responses still score"). */
export const PERSONAS_V1: Record<string, Persona> = {
  spark: {
    expected: 'the_spark',
    picks: {
      friday_invite: 'shoes_on', social_battery: 100, room_of_strangers: 'host_mode', deep_or_loud: 'loud_group',
      trip_planning: 'reels', breakup_friend: 'distraction', disagreement: 'joke_pivot', humour: 'unhinged',
      side_quests: ['dance', 'music', 'sports'], dream_sunday: 'rooftop', cafe_closed: 'you_pick',
      ideal_table: 'hype_crew', hoping_for: ['fun_nights', 'crew'], table_ick: 'silence',
    },
  },
  philosopher: {
    expected: 'the_2am_philosopher',
    picks: {
      friday_invite: 'whos_coming', social_battery: 20, room_of_strangers: 'snack_scout', deep_or_loud: 'deep_table',
      trip_planning: 'im_in', breakup_friend: 'listener', disagreement: 'curious', humour: 'deadpan',
      side_quests: ['books', 'art', 'movies'], dream_sunday: 'workshop', cafe_closed: 'you_pick',
      ideal_table: 'chill_listeners', hoping_for: ['friends'], table_ick: 'phone_zombie',
    },
  },
  ceo: {
    expected: 'the_group_chat_ceo',
    picks: {
      friday_invite: 'whos_coming', social_battery: 60, room_of_strangers: 'host_mode', deep_or_loud: 'deep_table',
      trip_planning: 'spreadsheet', breakup_friend: 'brutal', disagreement: 'debate', humour: 'deadpan',
      side_quests: ['tech', 'sports', 'games'], dream_sunday: 'board_games', cafe_closed: 'backup',
      ideal_table: 'like_me', hoping_for: ['my_field', 'crew'], table_ick: 'monologue',
    },
  },
  goblin: {
    expected: 'the_chaos_goblin',
    picks: {
      friday_invite: 'shoes_on', social_battery: 80, room_of_strangers: 'compliment', deep_or_loud: 'loud_group',
      trip_planning: 'ghost', breakup_friend: 'memes', disagreement: 'joke_pivot', humour: 'unhinged',
      side_quests: ['travel', 'fashion', 'dance'], dream_sunday: 'sunrise_trek', cafe_closed: 'weird_spot',
      ideal_table: 'wild_mix', hoping_for: ['fun_nights', 'new_city'], table_ick: 'silence',
    },
  },
  blanket: {
    expected: 'the_comfort_blanket',
    picks: {
      friday_invite: 'blanket', social_battery: 10, room_of_strangers: 'find_the_dog', deep_or_loud: 'deep_table',
      trip_planning: 'im_in', breakup_friend: 'listener', disagreement: 'let_it_go', humour: 'wholesome',
      side_quests: ['wellness', 'movies', 'games'], dream_sunday: 'board_games', cafe_closed: 'maggi',
      ideal_table: 'chill_listeners', hoping_for: ['friends'], table_ick: 'judgy',
    },
  },
  scout: {
    expected: 'the_side_quest_scout',
    picks: {
      friday_invite: 'plus_one', social_battery: 55, room_of_strangers: 'snack_scout', deep_or_loud: 'deep_table',
      trip_planning: 'reels', breakup_friend: 'distraction', disagreement: 'curious', humour: 'puns',
      side_quests: ['travel', 'art', 'food'], dream_sunday: 'sunrise_trek', cafe_closed: 'weird_spot',
      ideal_table: 'wild_mix', hoping_for: ['new_city', 'friends'], table_ick: 'phone_zombie',
    },
  },
};

/** A pick-set in scoring's Picks shape (skipped and text answers carry no score). */
export function toPicks(raw: PickSet, doc: ContentDoc = DOC): Picks {
  const out: Picks = {};
  for (const [k, v] of Object.entries(raw)) {
    const kind = doc.questions.find((q) => q.key === k)?.kind;
    if (v === null || kind === 'text') continue;
    if (typeof v === 'number') out[k] = { options: [], scale: v };
    else if (Array.isArray(v)) out[k] = { options: v, scale: null };
    else if (typeof v === 'object') out[k] = { options: v.options, scale: null, custom: v.custom };
    else out[k] = { options: [v], scale: null };
  }
  return out;
}

/** Deterministic PRNG (mulberry32) so "random" tests are reproducible. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A valid random answer set (respects min/max, scale steps, stand-alone options and option
 * groups; skips optional questions now and then; adds own titles on search questions).
 */
export function randomPicks(random: () => number, doc: ContentDoc = DOC): PickSet {
  const out: PickSet = {};
  for (const q of doc.questions) {
    if (q.required === false && random() < 0.25) {
      out[q.key] = null;
      continue;
    }
    if (q.kind === 'scale') {
      const s = q.scale!;
      const steps = Math.floor((s.max - s.min) / s.step);
      out[q.key] = s.min + Math.floor(random() * (steps + 1)) * s.step;
      continue;
    }
    if (q.kind === 'text') {
      out[q.key] = `Job ${Math.floor(random() * 100)}`;
      continue;
    }
    const opts = q.options ?? [];
    if (q.kind === 'multi' || q.kind === 'search') {
      const solo = opts.filter((o) => o.exclusive);
      if (solo.length && random() < 0.15) {
        out[q.key] = [solo[Math.floor(random() * solo.length)]!.key];
        continue;
      }
      const min = q.minSelect ?? 1;
      const max = q.maxSelect ?? 1;
      const n = min + Math.floor(random() * (max - min + 1));
      const custom = q.kind === 'search' && q.allowCustom && random() < 0.3 ? [`Indie film ${Math.floor(random() * 1000)}`] : [];
      const pool = opts.filter((o) => !o.exclusive);
      const chosen: typeof pool = [];
      while (chosen.length + custom.length < n && pool.length) {
        const o = pool.splice(Math.floor(random() * pool.length), 1)[0]!;
        if (o.group && chosen.some((c) => c.group === o.group)) continue;
        chosen.push(o);
      }
      const keys = chosen.map((o) => o.key);
      out[q.key] = custom.length ? { options: keys, custom } : keys;
    } else {
      out[q.key] = opts[Math.floor(random() * opts.length)]!.key;
    }
  }
  return out;
}
