import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

export const MOCK_KEY = 'whoshowz-froggy-mock';

export const dialog = (page: Page) => page.locator('dialog.fg');
export const controls = (page: Page) => page.locator('dialog.fg .fg-controls');

/** Opens Froggy from the first visible "save my seat" trigger. */
export async function openFroggy(page: Page, selector = '[data-froggy]:visible') {
  await page.locator(selector).first().click();
  await expect(dialog(page)).toHaveAttribute('open', '');
}

export interface StepInfo {
  step: string;
  kind: 'otp' | 'search' | 'text' | 'rules' | 'multi' | 'scale' | 'tot' | 'single' | 'review' | 'actions';
  prompt: string;
}

/** Waits for the next step's controls to render (each step replaces them). */
export async function nextStep(page: Page): Promise<StepInfo> {
  await page.waitForSelector('dialog.fg .fg-controls > :not([data-e2e-seen])');
  return page.evaluate(() => {
    const d = document.querySelector<HTMLElement>('dialog.fg')!;
    const c = d.querySelector('.fg-controls > :not([data-e2e-seen])')!;
    c.setAttribute('data-e2e-seen', '');
    const kind = c.matches('.fg-otp') ? 'otp' : c.matches('.fg-search') ? 'search' : c.querySelector('.fg-input') ? 'text' : c.matches('.fg-rules-wrap') ? 'rules'
      : c.matches('.fg-multi') ? 'multi' : c.matches('.fg-scale') ? 'scale' : c.matches('.fg-tot') ? 'tot'
      : c.matches('.fg-options') ? 'single' : c.matches('.fg-review-wrap') ? 'review' : 'actions';
    return { step: d.dataset.step ?? '', kind, prompt: d.querySelector('.fg-q')?.textContent ?? '' } as const;
  });
}

/** What to type on text steps (`question` = the job title). */
const TEXT: Record<string, string> = { name: 'Riya', whatsapp: '98765 43210', email: 'riya.e2e@example.com', city: 'Pune', question: 'Product designer' };

/** Answers whatever step is showing, the way a person would (pointer). */
export async function answer(page: Page, info: StepInfo, choice = 0) {
  const c = page.locator('dialog.fg .fg-controls > [data-e2e-seen]');
  switch (info.kind) {
    case 'otp':
      await page.locator('.fg-otp-box').first().fill('123456');
      return;
    case 'text':
      await page.locator('.fg-input').fill(TEXT[info.step] ?? 'Pune');
      await page.keyboard.press('Enter');
      return;
    case 'rules':
      for (const r of await c.locator('.fg-rule').all()) await r.click();
      await c.locator('.fg-go').click();
      return;
    case 'multi':
      await c.locator('.fg-chip').nth(choice).click();
      await c.locator('.fg-go').click();
      return;
    case 'search':
      // a featured title (shown before anything is typed)
      await c.locator('.fg-result').nth(choice).click();
      await c.locator('.fg-go').click();
      return;
    case 'scale':
      await c.locator('.fg-go').click();
      return;
    case 'tot':
      await c.locator('.fg-tot-card').nth(choice % 2).click();
      return;
    case 'single': {
      // skip "under 18" (first age option) unless asked for explicitly
      const idx = info.step === 'age' && choice === 0 ? 2 : choice;
      await c.locator('.fg-opt').nth(idx).click();
      return;
    }
    default:
      await c.locator('.fg-btn').first().click();
  }
}

/** Answers steps until one matches (returned unanswered). */
export async function walkTo(page: Page, match: (s: StepInfo) => boolean): Promise<StepInfo> {
  for (let i = 0; i < 60; i++) {
    const s = await nextStep(page);
    if (match(s)) return s;
    if (s.step === 'done') break;
    await answer(page, s);
  }
  throw new Error('never reached the step');
}

/** A question step by its prompt. */
export const isQuestion = (prompt: RegExp) => (s: StepInfo) => s.step === 'question' && prompt.test(s.prompt);

/** Runs the flow until `until` (a step id) or the end. Returns the steps seen. */
export async function walk(page: Page, opts: { until?: string; onStep?: (s: StepInfo) => Promise<void> | void } = {}) {
  const seen: StepInfo[] = [];
  for (let i = 0; i < 60; i++) {
    const s = await nextStep(page);
    seen.push(s);
    await opts.onStep?.(s);
    if (s.step === opts.until || s.step === 'done') return seen;
    await answer(page, s);
  }
  throw new Error(`flow did not finish: ${seen.map((s) => s.step).join(' → ')}`);
}

/** axe (WCAG 2.1 AA) on Froggy's open dialog, or on another part of the page. */
export async function expectAccessible(page: Page, label: string, include = 'dialog.fg') {
  const { violations } = await new AxeBuilder({ page })
    .include(include)
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  const summary = violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`);
  expect(summary, `axe violations on ${label}`).toEqual([]);
}

export const mockDb = (page: Page) =>
  page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? 'null') as {
    users: Record<string, {
      email: string | null; isAnonymous: boolean; profile: Record<string, unknown> | null;
      response: MockResponse | null;
      previous?: MockResponse | null;
    }>;
    session: string | null;
  } | null, MOCK_KEY);

interface MockResponse {
  id: string;
  version: number;
  status: string;
  answers: Record<string, { options: string[]; scale: number | null; text?: string | null; custom?: string[]; skipped?: boolean }>;
  result: { archetype: { key: string; name: string; emoji: string } | null; tags?: Record<string, string[]>; favourites?: string[] } | null;
}

/** A complete, verified profile (everything submit needs). */
export const READY_PROFILE = {
  displayName: 'Asha', citySlug: 'new-delhi-ncr', cityOther: null, ageBracket: '25_29', gender: 'woman', tablePref: 'either',
  languages: ['english', 'hindi'], whatsapp: '+919876543210', rulesVersion: 'v1', rulesAcceptedAt: '2026-12-01T10:00:00.000Z',
};

export const V1_RESULT = {
  traits: { energy: 0.8, depth: -0.4, spontaneity: 0.6, novelty: 0.2, directness: 0.1, pace: 0.9 },
  tags: { interests: ['music', 'dance'], scenes: ['nightlife'] },
  archetype: { key: 'the_spark', name: 'the spark', emoji: '✨', blurb: 'walks in, room lights up.' },
};

/**
 * Someone who took the quiz before it changed: signed in, profile done, and a submitted response
 * to version 1 (as the mock stored it then). Seeded once, before any page script runs.
 */
export async function seedV1User(page: Page) {
  const db = {
    users: {
      'e2e-asha': {
        id: 'e2e-asha', email: 'asha.e2e@example.com', isAnonymous: false, profile: READY_PROFILE,
        response: {
          id: '5d1f9c2e-0000-4000-8000-0000000e2e01', version: 1, status: 'submitted', currentQuestionKey: null,
          startedAt: '2026-12-01T10:00:00.000Z', submittedAt: '2026-12-01T10:05:00.000Z', lockedAt: null,
          answers: { friday_invite: { options: ['shoes_on'], scale: null, updatedAt: '2026-12-01T10:01:00.000Z' } },
          progress: { answered: 14, total: 14 }, result: V1_RESULT,
        },
      },
    },
    session: 'e2e-asha',
    pending: null,
  };
  await page.addInitScript(([key, value]) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, value);
  }, [MOCK_KEY, JSON.stringify(db)] as const);
}
