/** The mock backend mirrors the server's rules, so the UI behaves the same in dev and in prod. */
import { describe, expect, it } from 'vitest';
import { type AnswerBody, type ApiError, missingFrom } from '../../site/src/froggy/backend.ts';
import { MockBackend } from '../../site/src/froggy/mock.ts';
import { DOC, DOC_V1, PERSONAS, PERSONAS_V1, REQUIRED, type PickValue } from './fixtures.ts';

class MemoryStorage {
  data = new Map<string, string>();
  get length() {
    return this.data.size;
  }
  clear = () => this.data.clear();
  key = (i: number) => [...this.data.keys()][i] ?? null;
  getItem = (k: string) => this.data.get(k) ?? null;
  setItem = (k: string, v: string) => void this.data.set(k, v);
  removeItem = (k: string) => void this.data.delete(k);
}

const make = (storage = new MemoryStorage()) => new MockBackend(storage as unknown as Storage, () => 0);
const fail = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as ApiError);

function bodyFor(key: string, v: PickValue): AnswerBody {
  if (v === null) return { skip: true };
  if (typeof v === 'number') return { scale: v };
  if (DOC.questions.find((q) => q.key === key)?.kind === 'text') return { text: String(v) };
  if (Array.isArray(v)) return { options: v };
  if (typeof v === 'object') return { options: v.options, custom: v.custom };
  return { options: [v] };
}

async function answerAll(b: MockBackend, rid: string, picks = PERSONAS.ceo!.picks) {
  for (const [key, v] of Object.entries(picks)) await b.saveAnswer(rid, key, bodyFor(key, v));
}

const verify = async (b: MockBackend, email: string) => {
  await b.patchProfile({
    displayName: 'Riya', citySlug: 'gurgaon', ageBracket: '21_24', gender: 'woman', tablePref: 'either',
    languages: ['english'], whatsapp: '+919876543210', acceptRules: true,
  });
  await b.requestEmailCode(email);
  await b.verifyCode(email, '123456', 'link');
};

describe('MockBackend', () => {
  it('opening Froggy does not create an account; "let\'s go" does', async () => {
    const b = make();
    expect(await b.restoreSession()).toBeNull();
    const u = await b.ensureSession();
    expect(u.isAnonymous).toBe(true);
    expect((await b.ensureSession()).id).toBe(u.id);
  });

  it('validates answers like the server', async () => {
    const b = make();
    await b.ensureSession();
    const { response } = await b.start();
    const rid = response!.id;
    const multi = DOC.questions.find((q) => q.kind === 'multi')!;
    const single = DOC.questions.find((q) => q.kind === 'single')!;
    const why = async (key: string, body: AnswerBody) => (await fail(b.saveAnswer(rid, key, body)))?.message;
    expect((await fail(b.saveAnswer(rid, single.key, { options: ['nope'] })))?.code).toBe('validation_failed');
    expect((await fail(b.saveAnswer(rid, single.key, { options: [] })))?.code).toBe('validation_failed');
    expect((await fail(b.saveAnswer(rid, multi.key, { options: multi.options!.map((o) => o.key) })))?.code).toBe('validation_failed');
    expect((await fail(b.saveAnswer('someone-else', single.key, { options: [single.options![0]!.key] })))?.status).toBe(404);
    expect((await fail(b.saveAnswer(rid, 'no_such_question', { options: ['x'] })))?.status).toBe(404);

    // the same rules and messages as api.save_answer
    expect(await why('stranger_room', { skip: true })).toBe('answer_required');
    expect(await why('job_title', { skip: true, text: 'CA' })).toBe('skip_conflict');
    expect(await why('job_title', { text: '   ' })).toBe('text_required');
    expect(await why('job_title', { text: 'x'.repeat(61) })).toBe('text_too_long');
    expect(await why('drinks_smoking', { options: ['neither', 'drinks_socially'] })).toBe('exclusive_option');
    expect(await why('drinks_smoking', { options: ['drinks_socially', 'drinks_regularly'] })).toBe('option_group_conflict');
    expect(await why('favourite_titles', { options: ['rrr', 'dark', 'friends'], custom: ['Delhi 6'] })).toBe('selection_count_invalid');
    expect(await why('favourite_titles', { options: [], custom: ['x'.repeat(81)] })).toBe('custom_too_long');
    expect(await why('talk_topics', { options: ['travel'], custom: ['knitting'] })).toBe('custom_not_allowed');

    expect((await b.saveAnswer(rid, 'job_title', { text: '  Product   designer ' })).answer?.text).toBe('Product designer');
    expect((await b.saveAnswer(rid, 'job_title', { skip: true })).answer?.skipped).toBe(true);
    expect((await b.saveAnswer(rid, 'drinks_smoking', { options: ['drinks_socially', 'smokes_occasionally'] })).answer?.options)
      .toEqual(['drinks_socially', 'smokes_occasionally']);
    // own titles that are in the list become picks (by name or alias); repeats are dropped
    const titles = (await b.saveAnswer(rid, 'favourite_titles', { options: ['rrr'], custom: ['ddlj', 'Delhi 6', 'delhi-6'] })).answer;
    expect(titles?.options).toEqual(['ddlj', 'rrr']);
    expect(titles?.custom).toEqual(['Delhi 6']);
  });

  it('optional questions never block submitting', async () => {
    const b = make();
    await b.ensureSession();
    const rid = (await b.start()).response!.id;
    await answerAll(b, rid, { ...PERSONAS.ceo!.picks, job_title: null, drinks_smoking: null });
    await verify(b, 'skip@example.com');
    const done = await b.submit(rid);
    expect(done.status).toBe('submitted');
    expect(done.progress).toEqual({ answered: REQUIRED.length, total: REQUIRED.length });
    expect(done.answers.job_title?.skipped).toBe(true);
    expect(done.result?.tags.drinks).toBeUndefined();
  });

  it('someone who took v1 keeps that result as `previous` until v2 is submitted', async () => {
    const storage = new MemoryStorage();
    const old = { id: 'r-v1', version: 1, status: 'submitted', currentQuestionKey: null, startedAt: '2026-12-01T10:00:00Z',
      submittedAt: '2026-12-01T10:05:00Z', lockedAt: null, answers: {}, progress: { answered: 14, total: 14 },
      result: { traits: {}, tags: {}, archetype: { key: 'the_spark', name: 'the spark', emoji: '✨', blurb: '' } } };
    storage.setItem('whoshowz-froggy-mock', JSON.stringify({
      users: { u1: { id: 'u1', email: 'old@example.com', isAnonymous: false, profile: null, response: old } }, session: 'u1', pending: null,
    }));
    const b = make(storage);
    const me = await b.me();
    expect(me.response).toBeNull();
    expect(me.previous).toMatchObject({ id: 'r-v1', version: 1, result: { archetype: { key: 'the_spark' } } });

    const rid = (await b.start()).response!.id;
    expect((await b.me()).previous?.version).toBe(1);
    await answerAll(b, rid);
    await verify(b, 'old2@example.com');
    await b.submit(rid);
    const after = await b.me();
    expect(after.previous).toBeNull();
    expect(after.response?.version).toBe(DOC.version);
    expect(after.response?.result?.archetype?.key).toBe(PERSONAS.ceo!.expected);
    expect(PERSONAS_V1.spark!.expected).toBe('the_spark'); // the same archetypes in both versions
    expect(DOC_V1.archetypes.map((a) => a.key)).toEqual(DOC.archetypes.map((a) => a.key));
  });

  it('submit needs every answer, a verified email and the basics — and says what is missing', async () => {
    const b = make();
    await b.ensureSession();
    const rid = (await b.start()).response!.id;

    const early = await fail(b.submit(rid));
    expect(early?.status).toBe(412);
    expect(missingFrom(early)).toEqual(REQUIRED.map((q) => q.key)); // optional questions are never "missing"

    await answerAll(b, rid);
    const noProfile = await fail(b.submit(rid));
    expect(missingFrom(noProfile)).toEqual([
      'account.email', 'profile.displayName', 'profile.city', 'profile.ageBracket', 'profile.gender',
      'profile.languages', 'profile.whatsapp', 'profile.rules',
    ]);

    await b.patchProfile({
      displayName: 'Riya', citySlug: 'gurgaon', ageBracket: '21_24', gender: 'woman', tablePref: 'either',
      languages: ['english', 'hindi'], whatsapp: '+919876543210', acceptRules: true,
    });
    expect(missingFrom(await fail(b.submit(rid)))).toEqual(['account.email']);

    expect(await b.requestEmailCode('riya@example.com')).toBe('sent');
    expect((await fail(b.verifyCode('riya@example.com', '000000', 'link')))?.code).toBe('otp_expired');
    const verified = await b.verifyCode('riya@example.com', '123456', 'link');
    expect(verified).toMatchObject({ isAnonymous: false, email: 'riya@example.com' });

    const done = await b.submit(rid);
    expect(done.status).toBe('submitted');
    expect(done.result?.archetype?.key).toBe(PERSONAS.ceo!.expected);
  });

  it('editing after submit recomputes the result', async () => {
    const b = make();
    await b.ensureSession();
    const rid = (await b.start()).response!.id;
    await answerAll(b, rid, PERSONAS.ceo!.picks);
    await b.patchProfile({
      displayName: 'Riya', citySlug: 'gurgaon', ageBracket: '21_24', gender: 'man',
      languages: ['english'], whatsapp: '+919876543210', acceptRules: true,
    });
    await b.requestEmailCode('ceo@example.com');
    await b.verifyCode('ceo@example.com', '123456', 'link');
    await b.submit(rid);
    await answerAll(b, rid, PERSONAS.spark!.picks);
    expect((await b.me()).response?.result?.archetype?.key).toBe(PERSONAS.spark!.expected);
  });

  it('a known email switches to sign-in; an unknown one is reported', async () => {
    const b = make();
    await b.ensureSession();
    expect(await b.requestEmailCode('taken@example.com')).toBe('exists');
    expect(await b.requestSignInCode('nobody@example.com')).toBe('unknown');
    expect(await b.requestSignInCode('taken@example.com')).toBe('sent');
    const u = await b.verifyCode('taken@example.com', '654321', 'signin');
    expect(u.email).toBe('taken@example.com');
    expect(b.currentUser()?.id).toBe(u.id);
  });

  it('men are never stored with a women-only table preference', async () => {
    const b = make();
    await b.ensureSession();
    await b.patchProfile({ gender: 'woman', tablePref: 'women_only' });
    const p = await b.patchProfile({ gender: 'man' });
    expect(p.tablePref).toBeNull();
  });

  it('survives a reload (state lives in storage)', async () => {
    const storage = new MemoryStorage();
    const a = make(storage);
    const u = await a.ensureSession();
    await a.patchProfile({ displayName: 'Riya' });
    const b = make(storage);
    expect((await b.restoreSession())?.id).toBe(u.id);
    expect((await b.me()).profile?.displayName).toBe('Riya');
  });
});
