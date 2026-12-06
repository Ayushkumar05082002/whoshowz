import { describe, expect, it } from 'vitest';
import {
  entryStep, flowSteps, frontier, isChapter, isQuestion, isSatisfied, nextAfter, nextInOrder, prevOf, progressOf,
  questionNumber, stepForMissing,
} from '../../site/src/froggy/machine.ts';
import { FIRST, LAST, Q, QUESTIONS, answered, complete, fresh } from './fixtures.ts';

const firstOfChapter = (n: number) => QUESTIONS.find((q) => q.chapter === Q.chapters[n]!.key)!;

describe('flowSteps', () => {
  const steps = flowSteps(Q);

  it('starts with the name, then an interlude before each chapter', () => {
    expect(steps[0]).toBe('name');
    expect(steps[1]).toBe(`chapter:${FIRST.chapter}`);
    expect(steps.filter(isChapter)).toEqual(Q.chapters.map((c) => `chapter:${c.key}`));
    for (let i = 1; i < Q.chapters.length; i++) {
      expect(steps[steps.indexOf(`q:${firstOfChapter(i).key}`) - 1]).toBe(`chapter:${Q.chapters[i]!.key}`);
    }
  });

  it('has every question once, then basics and contact', () => {
    expect(steps.filter(isQuestion)).toEqual(QUESTIONS.map((q) => `q:${q.key}`));
    expect(steps.slice(-9)).toEqual(['city', 'age', 'gender', 'tablePref', 'languages', 'whatsapp', 'email', 'otp', 'rules']);
  });
});

describe('frontier / nextAfter', () => {
  it('a new visitor starts at the name, then the first chapter', () => {
    const s = fresh();
    expect(frontier(s)).toBe('name');
    s.profile.displayName = 'Riya';
    expect(frontier(s)).toBe(`chapter:${FIRST.chapter}`);
  });

  it('a chapter counts as seen once any of its questions is answered', () => {
    const s = fresh();
    s.profile.displayName = 'Riya';
    s.answers[FIRST.key] = { options: [FIRST.options[0]?.key ?? ''], scale: null };
    expect(frontier(s)).toBe(`q:${QUESTIONS[1]!.key}`);
  });

  it('skips a city carried over from the landing page', () => {
    const s = answered(fresh());
    s.profile.displayName = 'Riya';
    s.profile.citySlug = 'gurgaon';
    expect(nextAfter(`q:${LAST.key}`, s)).toBe('age');
  });

  it('asks about women-only tables for everyone except men', () => {
    const s = answered(fresh());
    Object.assign(s.profile, { displayName: 'Riya', citySlug: 'gurgaon', ageBracket: '21_24' });
    s.profile.gender = 'man';
    expect(isSatisfied('tablePref', s)).toBe(true);
    expect(nextAfter('gender', s)).toBe('languages');
    for (const g of ['woman', 'non_binary', 'prefer_not']) {
      s.profile.gender = g;
      expect(nextAfter('gender', s)).toBe('tablePref');
    }
  });

  it('a pending code satisfies the email step but not the code step', () => {
    const s = complete();
    s.user = { isAnonymous: true, email: null };
    s.pendingEmail = 'riya@example.com';
    expect(isSatisfied('email', s)).toBe(true);
    expect(frontier(s)).toBe('otp');
    s.user = { isAnonymous: false, email: 'riya@example.com' };
    expect(frontier(s)).toBe('submit');
  });

  it("goes back to an earlier gap rather than finishing (e.g. a save that didn't land)", () => {
    const s = complete();
    delete s.answers[FIRST.key];
    // the chapter was already seen (its other answers are in), so straight to the question
    expect(nextAfter('rules', s)).toBe(`q:${FIRST.key}`);
  });

  it('is done once submitted', () => {
    const s = complete();
    s.submitted = true;
    expect(frontier(s)).toBe('done');
    expect(nextAfter('name', s)).toBe('done');
  });
});

describe('nextInOrder (walking "from the top")', () => {
  it('visits answered questions again, in order, with their interludes', () => {
    const s = complete();
    expect(nextInOrder('name', s)).toBe(`chapter:${FIRST.chapter}`);
    expect(nextInOrder(`chapter:${FIRST.chapter}`, s)).toBe(`q:${FIRST.key}`);
    expect(nextInOrder(`q:${FIRST.key}`, s)).toBe(`q:${QUESTIONS[1]!.key}`);
    expect(nextInOrder(`q:${LAST.key}`, s)).toBe('city');
  });

  it('skips the settled email + code steps of a verified account', () => {
    const s = complete();
    expect(nextInOrder('whatsapp', s)).toBe('rules');
  });
});

describe('prevOf', () => {
  const s = complete();

  it('skips interludes', () => {
    expect(prevOf(`q:${FIRST.key}`, s)).toBe('name');
    const c2 = firstOfChapter(1);
    const before = QUESTIONS[QUESTIONS.indexOf(c2) - 1]!;
    expect(prevOf(`q:${c2.key}`, s)).toBe(`q:${before.key}`);
  });

  it('the code screen goes back to the email', () => {
    expect(prevOf('otp', s)).toBe('email');
  });

  it("skips a verified email and a hidden table preference", () => {
    expect(prevOf('rules', s)).toBe('whatsapp');
    expect(prevOf('rules', { ...s, user: { isAnonymous: true, email: null } })).toBe('email');
    expect(prevOf('languages', s)).toBe('tablePref');
    expect(prevOf('languages', { ...s, profile: { ...s.profile, gender: 'man' } })).toBe('gender');
  });

  it('has nothing before the name', () => {
    expect(prevOf('name', s)).toBeNull();
  });
});

describe('entryStep', () => {
  it('welcome → resume → done', () => {
    const s = fresh();
    expect(entryStep(s)).toBe('welcome');
    s.profile.displayName = 'Riya';
    expect(entryStep(s)).toBe('resume');
    s.submitted = true;
    expect(entryStep(s)).toBe('done');
  });
});

describe('progressOf', () => {
  const s = fresh();
  const steps = flowSteps(Q);

  it('starts at 0, only moves forward, and stays below 1 until the end', () => {
    expect(progressOf('name', s)).toBe(0);
    const values = steps.filter((x) => !isChapter(x) && x !== 'otp').map((x) => progressOf(x, s));
    for (let i = 1; i < values.length; i++) expect(values[i]!).toBeGreaterThan(values[i - 1]!);
    expect(Math.max(...values)).toBeLessThan(1);
  });

  it('an interlude sits on its first question; the code screen on the email', () => {
    const c2 = firstOfChapter(1);
    expect(progressOf(`chapter:${c2.chapter}`, s)).toBe(progressOf(`q:${c2.key}`, s));
    expect(progressOf('otp', s)).toBe(progressOf('email', s));
  });

  it('is full at the end', () => {
    for (const x of ['submit', 'done', 'review']) expect(progressOf(x, s)).toBe(1);
  });
});

describe('questionNumber', () => {
  it('numbers questions from 1, and nothing else', () => {
    expect(questionNumber(`q:${FIRST.key}`, fresh())).toBe(1);
    expect(questionNumber(`q:${LAST.key}`, fresh())).toBe(QUESTIONS.length);
    expect(questionNumber('city', fresh())).toBeNull();
  });
});

describe('stepForMissing (server WS412 → where to fix it)', () => {
  const s = fresh();
  it('picks the earliest step in flow order', () => {
    expect(stepForMissing(['profile.whatsapp', 'account.email', 'profile.city'], s)).toBe('city');
    expect(stepForMissing(['profile.rules', 'account.email'], s)).toBe('email');
    expect(stepForMissing([LAST.key, FIRST.key], s)).toBe(`q:${FIRST.key}`);
  });

  it('ignores keys it does not know', () => {
    expect(stepForMissing(['nope'], s)).toBeNull();
    expect(stepForMissing([], s)).toBeNull();
  });
});
