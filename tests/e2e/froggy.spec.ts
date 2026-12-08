import { expect, test, type Page } from '@playwright/test';
import {
  V1_RESULT, answer, controls, dialog, expectAccessible, isQuestion, mockDb, nextStep, openFroggy, seedV1User, walk, walkTo,
} from './helpers.ts';

const me = async (page: Page) => {
  const db = await mockDb(page);
  return db!.users[db!.session!]!;
};

test.describe('save my seat → froggy', () => {
  test('happy path: 13 questions, basics, email code, rules → result (axe on every kind of step)', async ({ page }) => {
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

    const questions = steps.filter((s) => s.step === 'question');
    expect(questions).toHaveLength(13);
    expect(new Set(questions.map((s) => s.kind))).toEqual(new Set(['multi', 'single', 'search', 'text']));
    await expect(dialog(page)).toContainText("i've got everything i need. now let me find your kind of people! 💛");
    await expect(dialog(page).locator('.fg-card-name')).not.toBeEmpty();

    const u = await me(page);
    expect(u.isAnonymous).toBe(false);
    expect(u.email).toBe('riya.e2e@example.com');
    expect(u.response?.status).toBe('submitted');
    expect(u.response?.version).toBe(2);
    expect(Object.keys(u.response!.answers)).toHaveLength(13);
    expect(u.response!.answers.job_title).toMatchObject({ text: 'Product designer', skipped: false });
    expect(u.response!.answers.favourite_titles?.options).toEqual(['three_idiots']);
    expect(u.response!.answers.drinks_smoking?.options).toEqual(['drinks_socially']);
    expect(u.response!.result?.favourites).toEqual(['3 Idiots']);
    expect(u.response!.result?.tags?.drinks).toEqual(['social']);
    expect(u.profile).toMatchObject({ displayName: 'Riya', whatsapp: '+919876543210', rulesVersion: 'v1' });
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
    await expect(dialog(page)).toContainText(/question 3 of 13/);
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
    await expect(controls(page).locator('.fg-chip input').first()).toBeChecked();

    // extrovert → ambivert: one of a kind, so ambivert replaces extrovert
    await answer(page, s, 2);
    await nextStep(page);
    await expect.poll(async () => (await me(page)).response!.answers.friends_describe?.options).toEqual(['ambivert']);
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
    // q1 picks up to two: number keys tick chips, Tab reaches "these ones", Enter sends
    await page.keyboard.press('2');
    await page.keyboard.press('4');
    await expect(controls(page).locator('.fg-chip input:checked')).toHaveCount(2);
    for (let i = 0; i < 10 && !(await page.locator('.fg-multi .fg-go').evaluate((b) => b === document.activeElement)); i++) {
      await page.keyboard.press('Tab');
    }
    await page.keyboard.press('Enter');
    s = await nextStep(page);
    expect(s.kind).toBe('single');
    await page.keyboard.press('2'); // q2 is one tap
    await nextStep(page);
    await expect(dialog(page).locator('.fg-me').first()).toBeVisible();
    await expect.poll(async () => (await me(page)).response!.answers.friends_describe?.options).toEqual(['introvert', 'funny']);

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
    await expect.poll(async () => (await me(page)).response!.answers.friends_describe?.options).toEqual(['ambivert']);
    await expect(dialog(page).locator('.fg-review-item').filter({ hasText: 'job title' })).toContainText('Product designer');
  });
});

test.describe('v2 questions', () => {
  test('favourite titles: search, aliases, own titles, and the three-title limit (axe)', async ({ page }) => {
    await page.goto('/');
    await openFroggy(page);
    await walkTo(page, (s) => s.kind === 'search');
    const c = controls(page);
    const box = c.getByRole('combobox');
    await expect(c.locator('.fg-search-cap')).toHaveText('popular picks');
    await expect(c.locator('.fg-result')).toHaveCount(8);
    await expect(c.locator('.fg-go')).toBeDisabled(); // at least one title

    // an alias finds the title; Enter picks the highlighted match
    await box.fill('ddlj');
    await expect(c.locator('.fg-result').first()).toContainText('Dilwale Dulhania Le Jayenge');
    await expect(c.locator('.fg-result').first()).toContainText('1995 · movie · bollywood');
    await box.press('Enter');
    await expect(c.locator('.fg-pick')).toHaveText([/Dilwale Dulhania Le Jayenge/]);
    await expect(box).toBeFocused();
    await expect(box).toHaveValue('');

    // regional + anime, with the arrow keys
    await box.fill('naru');
    await box.press('ArrowDown');
    await box.press('ArrowUp');
    await box.press('Enter');
    await expect(c.locator('.fg-pick')).toHaveCount(2);

    // a title that isn't listed: add your own
    await box.fill('Delhi 6');
    const add = c.locator('.fg-result-add');
    await expect(add).toHaveText('+ add “Delhi 6”');
    await expectAccessible(page, 'title search');
    await add.click();
    await expect(c.locator('.fg-pick-own')).toContainText('Delhi 6');
    await expect(c.locator('.fg-pick-own')).toContainText('your pick');

    // three is the limit: the box locks until one is removed
    await expect(box).toBeDisabled();
    await expect(box).toHaveAttribute('placeholder', /3 picked/);
    await expect(c.locator('.fg-count')).toContainText('3/3');
    await expect(c.locator('.fg-result')).toHaveCount(0);
    await c.getByRole('button', { name: 'remove Naruto' }).click();
    await expect(box).toBeEnabled();
    await expect(c.locator('.fg-pick')).toHaveCount(2);
    await box.fill('3 idiots');
    await box.press('Enter');
    await expect(box).toBeDisabled();

    await c.locator('.fg-go').click();
    const next = await nextStep(page);
    expect(next.step).toBe('chapter'); // the last question of "your interests"
    await expect(dialog(page).locator('.fg-me').first()).toContainText('Delhi 6');
    await expect.poll(async () => {
      const a = (await me(page)).response!.answers.favourite_titles;
      return a && { options: a.options, custom: a.custom };
    }).toEqual({ options: ['three_idiots', 'ddlj'], custom: ['Delhi 6'] });
  });

  test('job title is optional, and the drinking & smoking rules hold (axe)', async ({ page }) => {
    await page.goto('/');
    await openFroggy(page);
    let s = await walkTo(page, isQuestion(/job title/));
    expect(s.kind).toBe('text');
    const c = controls(page);
    await expect(c.locator('.fg-help')).toContainText('students');
    await expectAccessible(page, 'job title');
    // an empty answer isn't one — but skipping is fine
    await page.locator('.fg-input').press('Enter');
    await expect(c.locator('.fg-err')).toContainText('skip this one');
    await c.getByRole('button', { name: 'skip this one' }).click();

    s = await nextStep(page);
    expect(s.prompt).toMatch(/drinking & smoking/);
    await expect(dialog(page).locator('.fg-me').first()).toContainText('skip this one');
    // tap the chips, as a person would
    const tap = (label: RegExp) => c.locator('.fg-chip').filter({ hasText: label }).click();
    const box = (label: RegExp) => c.locator('.fg-chip').filter({ hasText: label }).locator('input');
    await expectAccessible(page, 'drinking & smoking');

    await tap(/drink socially/);
    await tap(/drink regularly/); // one drinking habit: replaces "socially"
    await expect(box(/drink socially/)).not.toBeChecked();
    await expect(box(/drink regularly/)).toBeChecked();
    await tap(/smoke occasionally/); // a smoking habit goes with it
    await expect(c.locator('.fg-chip input:checked')).toHaveCount(2);
    await tap(/don't drink or smoke/); // stands alone
    await expect(c.locator('.fg-chip input:checked')).toHaveCount(1);
    await tap(/prefer not to say/); // so does this
    await expect(c.locator('.fg-chip input:checked')).toHaveCount(1);
    await expect(box(/prefer not to say/)).toBeChecked();
    await tap(/drink socially/); // and a habit clears it again
    await expect(box(/prefer not to say/)).not.toBeChecked();
    await tap(/smoke regularly/);
    await expect(c.locator('.fg-chip input:checked')).toHaveCount(2);
    await c.locator('.fg-go').click();

    await nextStep(page);
    await expect.poll(async () => {
      const a = (await me(page)).response!.answers;
      return { job: a.job_title?.skipped, drinks: a.drinks_smoking?.options };
    }).toEqual({ job: true, drinks: ['drinks_socially', 'smokes_regularly'] });
  });

  test('skipping both optional questions never blocks submitting', async ({ page }) => {
    await page.goto('/');
    await openFroggy(page);
    for (const prompt of [/job title/, /drinking & smoking/]) {
      await walkTo(page, isQuestion(prompt));
      await controls(page).getByRole('button', { name: 'skip this one' }).click();
    }
    await walk(page);
    await expect(dialog(page).locator('.fg-card-name')).not.toBeEmpty();
    const u = await me(page);
    expect(u.response?.status).toBe('submitted');
    expect(u.response!.answers.job_title?.skipped).toBe(true);
    expect(u.response!.answers.drinks_smoking?.skipped).toBe(true);
    expect(u.response!.result?.tags?.drinks).toBeUndefined();

    // the review shows them as skipped, and they can still be answered later
    await dialog(page).getByRole('button', { name: /tweak my answers/ }).click();
    await nextStep(page);
    await expect(dialog(page).locator('.fg-review-item').filter({ hasText: 'job title' })).toContainText('skipped');
  });

  test('took the old quiz: the old vibe still counts, and the new questions are one tap away', async ({ page }) => {
    await seedV1User(page);
    await page.goto('/');
    await openFroggy(page);
    let s = await nextStep(page);
    expect(s.step).toBe('refresh');
    await expect(dialog(page)).toContainText('new questions');
    await expect(dialog(page)).toContainText("nothing's lost");
    await expectAccessible(page, 'refresh');

    // maybe later: the result from last time
    await dialog(page).getByRole('button', { name: 'maybe later' }).click();
    s = await nextStep(page);
    expect(s.step).toBe('done');
    await expect(dialog(page).locator('.fg-card-name')).toHaveText(V1_RESULT.archetype.name);
    let u = await me(page);
    expect(u.response).toBeNull();
    expect(u.previous).toMatchObject({ version: 1, status: 'submitted' });

    // … then the new questions; the profile is done, so it's straight to the result after
    await dialog(page).getByRole('button', { name: /answer the new questions/ }).click();
    const steps = await walk(page);
    expect(steps.filter((x) => x.step === 'question')).toHaveLength(13);
    expect(steps.map((x) => x.step)).not.toContain('name');
    expect(steps.map((x) => x.step)).not.toContain('email');
    u = await me(page);
    expect(u.response).toMatchObject({ version: 2, status: 'submitted' });
    expect(u.previous?.version).toBe(1); // kept, never overwritten
    await expect(dialog(page).getByRole('button', { name: /tweak my answers/ })).toBeVisible();

    // and from now on it's the v2 result that shows
    await page.reload();
    await openFroggy(page);
    expect((await nextStep(page)).step).toBe('done');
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
