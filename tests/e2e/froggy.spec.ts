import { expect, test } from '@playwright/test';
import { answer, controls, dialog, expectAccessible, mockDb, nextStep, openFroggy, walk } from './helpers.ts';

test.describe('save my seat → froggy', () => {
  test('happy path: 14 questions, basics, email code, rules → result (axe on every kind of step)', async ({ page }) => {
    test.setTimeout(240_000); // ~30 steps + a dozen axe scans
    await page.goto('/');
    await openFroggy(page);
    await expect(dialog(page)).toContainText("heyyy! i'm froggy");

    const checked = new Set<string>();
    const steps = await walk(page, {
      onStep: async (s) => {
        const kind = s.step === 'question' ? `question:${s.kind}` : s.step;
        if (!checked.has(kind)) {
          checked.add(kind);
          await expectAccessible(page, kind);
        }
      },
    });

    expect(steps.filter((s) => s.step === 'question')).toHaveLength(14);
    await expect(dialog(page)).toContainText("i've got everything i need. now let me find your kind of people! 💛");
    await expect(dialog(page).locator('.fg-card-name')).not.toBeEmpty();

    const db = await mockDb(page);
    const me = db!.users[db!.session!]!;
    expect(me.isAnonymous).toBe(false);
    expect(me.email).toBe('riya.e2e@example.com');
    expect(me.response?.status).toBe('submitted');
    expect(Object.keys(me.response!.answers)).toHaveLength(14);
    expect(me.profile).toMatchObject({ displayName: 'Riya', whatsapp: '+919876543210', rulesVersion: 'v1' });
  });

  test('a landing-page city is carried over (and its step skipped)', async ({ page }) => {
    await page.goto('/');
    await page.locator('[data-froggy="city"][data-city="gurgaon"]').click();
    await expect(dialog(page)).toContainText(/gurgaon/i);
    const steps = await walk(page);
    expect(steps.map((s) => s.step)).not.toContain('city');
    const db = await mockDb(page);
    expect(db!.users[db!.session!]!.profile?.citySlug).toBe('gurgaon');
  });

  test('closing mid-way saves; reopening (even after a reload) resumes at the same question', async ({ page }) => {
    await page.goto('/');
    await openFroggy(page);
    const seen = await walk(page, { until: 'question' }); // welcome → name → chapter → q1
    expect(seen.at(-1)!.step).toBe('question');
    await answer(page, seen.at(-1)!); // q1
    let s = await nextStep(page);
    await answer(page, s); // q2
    s = await nextStep(page);
    const q3 = s.prompt;

    await page.keyboard.press('Escape');
    await expect(dialog(page)).not.toHaveAttribute('open', '');
    await expect(page.locator('#toast, .toast').first()).toContainText(/saved/i);

    await page.reload();
    await openFroggy(page);
    s = await nextStep(page);
    expect(s.step).toBe('resume');
    await expect(dialog(page)).toContainText(/welcome back|hopped back in/); // a line from the resume pool
    await expect(dialog(page)).toContainText(/question 3 of 14/);
    await answer(page, s); // continue
    s = await nextStep(page);
    expect(s.prompt).toBe(q3);
  });

  test('back goes to the previous question with the answer still selected, and changing it persists', async ({ page }) => {
    await page.goto('/');
    await openFroggy(page);
    let s = (await walk(page, { until: 'question' })).at(-1)!;
    const firstPrompt = s.prompt;
    await answer(page, s, 0);
    await nextStep(page); // q2

    await dialog(page).locator('.fg-back').click();
    s = await nextStep(page);
    expect(s.prompt).toBe(firstPrompt);
    await expect(controls(page).locator('.fg-opt').first()).toHaveAttribute('aria-pressed', 'true');

    await answer(page, s, 2);
    await nextStep(page);
    await expect.poll(async () => {
      const db = await mockDb(page);
      return db!.users[db!.session!]!.response!.answers.friday_invite?.options[0];
    }).toBe('blanket');
  });

  test('keyboard only: number keys answer, Enter submits text, Escape closes', async ({ page }) => {
    await page.goto('/');
    await page.locator('[data-froggy]:visible').first().focus();
    await page.keyboard.press('Enter');
    await expect(dialog(page)).toHaveAttribute('open', '');

    await nextStep(page); // welcome
    await page.keyboard.press('Enter'); // "let's gooo" is focused
    let s = await nextStep(page);
    expect(s.step).toBe('name');
    await expect(page.locator('.fg-input')).toBeFocused();
    await page.keyboard.type('Riya');
    await page.keyboard.press('Enter');
    await nextStep(page); // chapter
    await page.keyboard.press('Enter');
    s = await nextStep(page);
    expect(s.step).toBe('question');
    await expect(page.locator('.fg-q')).toBeFocused();
    await page.keyboard.press('2');
    await nextStep(page);
    await expect(dialog(page).locator('.fg-me').first()).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(dialog(page)).not.toHaveAttribute('open', '');
  });

  test('the browser back button closes froggy instead of leaving the page', async ({ page }) => {
    await page.goto('/');
    await openFroggy(page);
    await nextStep(page);
    await page.goBack();
    await expect(dialog(page)).not.toHaveAttribute('open', '');
    expect(new URL(page.url()).pathname).toBe('/');
  });

  test('deep link #save-my-seat opens froggy on load', async ({ page }) => {
    await page.goto('/#save-my-seat');
    await expect(dialog(page)).toHaveAttribute('open', '');
    await expect(dialog(page)).toContainText("heyyy! i'm froggy");
  });

  test('under 18: a kind goodbye, and nothing is kept', async ({ page }) => {
    await page.goto('/');
    await openFroggy(page);
    let s = await nextStep(page);
    while (s.step !== 'age') {
      await answer(page, s);
      s = await nextStep(page);
    }
    await controls(page).locator('.fg-opt').first().click(); // under 18
    s = await nextStep(page);
    expect(s.step).toBe('underage');
    const db = await mockDb(page);
    expect(Object.keys(db!.users)).toHaveLength(0);
    expect(db!.session).toBeNull();
  });

  test('tweak my answers after submitting', async ({ page }) => {
    await page.goto('/');
    await openFroggy(page);
    await walk(page);
    await dialog(page).getByRole('button', { name: /tweak my answers/ }).click();
    let s = await nextStep(page);
    expect(s.step).toBe('review');
    await expectAccessible(page, 'review');
    await dialog(page).locator('.fg-review-item').first().click();
    s = await nextStep(page);
    expect(s.step).toBe('question');
    await answer(page, s, 2);
    s = await nextStep(page);
    expect(s.step).toBe('review');
    // saves are optimistic: the UI moves on before the write lands
    await expect.poll(async () => {
      const db = await mockDb(page);
      return db!.users[db!.session!]!.response!.answers.friday_invite?.options[0];
    }).toBe('blanket');
  });
});

test.describe('@motion with animations on', () => {
  test.use({ reducedMotion: 'no-preference' });

  test('froggy enters, reacts, and the flow still completes', async ({ page }) => {
    await page.goto('/');
    await openFroggy(page);
    await expect(page.locator('.fm')).toBeVisible();
    const steps = await walk(page, { until: 'chapter' });
    expect(steps.map((s) => s.step)).toEqual(['welcome', 'name', 'chapter']);
    // the reaction to the name lands as a bubble before the chapter card
    await expect(dialog(page).locator('.fg-me')).toHaveText('Riya');
  });
});
