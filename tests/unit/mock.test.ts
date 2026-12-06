/** The mock backend mirrors the server's rules, so the UI behaves the same in dev and in prod. */
import { describe, expect, it } from 'vitest';
import { type ApiError, missingFrom } from '../../site/src/froggy/backend.ts';
import { MockBackend } from '../../site/src/froggy/mock.ts';
import { DOC, PERSONAS } from './fixtures.ts';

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

async function answerAll(b: MockBackend, rid: string, picks = PERSONAS.ceo!.picks) {
  for (const [key, v] of Object.entries(picks)) {
    await b.saveAnswer(rid, key, typeof v === 'number' ? { scale: v } : { options: Array.isArray(v) ? v : [v] });
  }
}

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
    const scale = DOC.questions.find((q) => q.kind === 'scale')!;
    const single = DOC.questions.find((q) => q.kind === 'single')!;
    expect((await fail(b.saveAnswer(rid, single.key, { options: ['nope'] })))?.code).toBe('validation_failed');
    expect((await fail(b.saveAnswer(rid, single.key, { options: [] })))?.code).toBe('validation_failed');
    expect((await fail(b.saveAnswer(rid, multi.key, { options: multi.options!.map((o) => o.key) })))?.code).toBe('validation_failed');
    expect((await fail(b.saveAnswer(rid, scale.key, { scale: scale.scale!.max + 1 })))?.code).toBe('validation_failed');
    expect((await fail(b.saveAnswer('someone-else', single.key, { options: [single.options![0]!.key] })))?.status).toBe(404);
    expect((await fail(b.saveAnswer(rid, 'no_such_question', { options: ['x'] })))?.status).toBe(404);
  });

  it('submit needs every answer, a verified email and the basics — and says what is missing', async () => {
    const b = make();
    await b.ensureSession();
    const rid = (await b.start()).response!.id;

    const early = await fail(b.submit(rid));
    expect(early?.status).toBe(412);
    expect(missingFrom(early)).toHaveLength(DOC.questions.length);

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
