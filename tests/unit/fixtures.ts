/** Shared fixtures: the real v1 questionnaire content, and FlowState builders. */
import raw from '@content/questionnaire.vibe.v1.json';
import type { ProfileDTO } from '@shared/contract.ts';
import type { FlowState } from '../../site/src/froggy/machine.ts';
import { toQuestionnaireDTO } from '../../site/src/froggy/mock.ts';
import type { ContentDoc, Picks } from '../../site/src/froggy/scoring.ts';

export const DOC = raw as unknown as ContentDoc;
export const Q = toQuestionnaireDTO(DOC);
export const QUESTIONS = Q.questions;
export const FIRST = QUESTIONS[0]!;
export const LAST = QUESTIONS.at(-1)!;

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

/** Answers every question with its first option (scale: initial value). */
export function answered(s: FlowState = fresh()): FlowState {
  for (const q of QUESTIONS) {
    s.answers[q.key] = q.kind === 'scale' ? { options: [], scale: q.scale!.initial } : { options: [q.options[0]!.key], scale: null };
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

/** The persona pick-sets from supabase/tests/04_scoring.test.sql, in the client's Picks shape. */
export const PERSONAS: Record<string, { expected: string; picks: Record<string, string | number | string[]> }> = {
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

export function toPicks(raw: Record<string, string | number | string[]>): Picks {
  const out: Picks = {};
  for (const [k, v] of Object.entries(raw)) {
    out[k] = typeof v === 'number' ? { options: [], scale: v } : { options: Array.isArray(v) ? v : [v], scale: null };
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

/** A valid random answer set for the questionnaire (respects min/max selects and scale steps). */
export function randomPicks(random: () => number): Record<string, string | number | string[]> {
  const out: Record<string, string | number | string[]> = {};
  for (const q of DOC.questions) {
    if (q.kind === 'scale') {
      const s = q.scale!;
      const steps = Math.floor((s.max - s.min) / s.step);
      out[q.key] = s.min + Math.floor(random() * (steps + 1)) * s.step;
      continue;
    }
    const keys = (q.options ?? []).map((o) => o.key);
    if (q.kind === 'multi') {
      const min = q.minSelect ?? 1;
      const max = q.maxSelect ?? 1;
      const n = min + Math.floor(random() * (max - min + 1));
      const pool = [...keys];
      const chosen: string[] = [];
      while (chosen.length < n && pool.length) chosen.push(pool.splice(Math.floor(random() * pool.length), 1)[0]!);
      out[q.key] = chosen;
    } else {
      out[q.key] = keys[Math.floor(random() * keys.length)]!;
    }
  }
  return out;
}
