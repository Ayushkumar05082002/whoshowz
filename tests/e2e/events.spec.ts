import { expect, test, type Page } from '@playwright/test';
import { MOCK_KEY, dialog, expectAccessible, mockDb, nextStep, openFroggy, seedV1User, walk } from './helpers.ts';

/*
 * /events/ on the in-browser mock (VITE_FROGGY_MOCK=1): the sample events, dated from today, and a
 * "test mode" checkout (pay / make it fail / close). Bookings use slow-sunday-coffee, which takes
 * bookings until three days out, so the suite passes whatever time of day it runs.
 */

const TABLE = { slug: 'slow-sunday-coffee', title: 'slow sunday coffee' };

const sheet = (page: Page) => page.locator('#sheet');
const cta = (page: Page) => page.locator('#sheet .sheet-cta');
const sheetToast = (page: Page) => page.locator('#sheet .toast');
const checkout = (page: Page) => page.locator('dialog.mock-pay');
const link = (page: Page, slug: string, within = '#list') => page.locator(`${within} a.card-link[href="?e=${slug}"]`);
const cardOf = (page: Page, slug: string, within = '#list') =>
  page.locator(`${within} article.card`).filter({ has: page.locator(`a.card-link[href="?e=${slug}"]`) });
const openDialogs = (page: Page, selector: string) => page.locator(`${selector}[open]`);

const RESULT = {
  traits: { energy: -0.3, depth: 0.9, spontaneity: -0.1, novelty: 0.3, directness: 0.2, pace: -0.6 },
  tags: { interests: ['books', 'food'], scenes: ['cozy'] },
  archetype: { key: 'the_2am_philosopher', name: 'the 2am philosopher', emoji: '🌙', blurb: 'small talk? skipped.' },
};

/**
 * Someone who's signed in, in the mock's storage, before any page script runs. Later loads in the
 * same test keep whatever the page saved since.
 */
async function signIn(page: Page, who: { status?: 'submitted' | 'in_progress' } = {}) {
  const submitted = (who.status ?? 'submitted') === 'submitted';
  const db = {
    users: {
      'e2e-riya': {
        id: 'e2e-riya',
        email: 'riya.e2e@example.com',
        isAnonymous: false,
        profile: {
          displayName: 'Riya', citySlug: 'new-delhi-ncr', cityOther: null, ageBracket: '21_24', gender: 'woman', tablePref: 'mixed',
          languages: ['english', 'hindi'], whatsapp: '+919876543210', rulesVersion: 'v1', rulesAcceptedAt: '2026-12-01T10:00:00.000Z',
        },
        response: {
          id: '5d1f9c2e-0000-4000-8000-0000000e2e00', version: 2, status: submitted ? 'submitted' : 'in_progress', currentQuestionKey: null,
          startedAt: '2026-12-01T10:00:00.000Z', submittedAt: submitted ? '2026-12-01T10:05:00.000Z' : null, lockedAt: null, answers: {},
          progress: { answered: submitted ? 11 : 6, total: 11 },
          result: submitted ? RESULT : null,
        },
      },
    },
    session: 'e2e-riya',
    pending: null,
  };
  await page.addInitScript(([key, value]) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, value);
  }, [MOCK_KEY, JSON.stringify(db)] as const);
}

async function openTable(page: Page, slug = TABLE.slug) {
  await page.goto(`/events/?e=${slug}`);
  await expect(sheet(page)).toHaveAttribute('open', '');
  await expect(page.locator('#sheet-title')).not.toBeEmpty();
}

test.describe('events page', () => {
  test('a visitor sees the week, a vibe check one tap away, and next week behind a button (axe)', async ({ page }) => {
    await page.goto('/events/');
    await expect(page.locator('#top')).toHaveAttribute('data-state', 'public');
    await expect(page.locator('#hero-title')).toHaveText('tables worth showing up for');
    await expect(page.locator('#hero-banner [data-froggy="events-hero"]')).toHaveText('take the vibe check →');
    await expect(page.locator('#picks')).toBeHidden();
    await expect(link(page, TABLE.slug)).toBeVisible();
    await expect(cardOf(page, TABLE.slug).locator('.card-price')).toContainText('₹299');
    await expect(page.locator('#count')).toHaveText('11 tables');

    await expect(link(page, 'board-games-and-beer')).toHaveCount(0); // nine days out
    await page.locator('#list .ev-later').click();
    await expect(cardOf(page, 'board-games-and-beer').locator('.card-badge')).toHaveText('sold out');
    await expectAccessible(page, 'events page (visitor)', 'body');
  });

  test('filters: chips, the filters sheet, removable applied filters and empty states (axe)', async ({ page }) => {
    await page.goto('/events/');
    await expect(link(page, 'pottery-and-chai')).toBeVisible();

    const cafes = page.locator('#chips [data-format="cafe"]');
    await cafes.click();
    await expect(cafes).toHaveAttribute('aria-pressed', 'true');
    await expect(link(page, TABLE.slug)).toBeVisible();
    await expect(link(page, 'pottery-and-chai')).toHaveCount(0);

    // nothing today → froggy offers the next day that has one
    await page.locator('#chips [data-day="today"]').click();
    await expect(page.locator('#list .ev-empty-text')).toContainText('nothing on today yet — try');
    await page.locator('#list .ev-empty-actions button').click();
    await expect(link(page, TABLE.slug)).toBeVisible();

    // the sheet's changes apply together
    await page.locator('#chips .chip-more').click();
    const filters = page.locator('#filters');
    await expect(filters).toHaveAttribute('open', '');
    await expectAccessible(page, 'filters sheet', '#filters');
    await filters.getByLabel('women-only tables').check();
    await expect(filters.locator('.filters-apply')).toHaveText('no tables match');
    await filters.locator('.filters-apply').click();
    await expect(page.locator('#list .ev-empty-text')).toHaveText('no tables match those filters 🫥');
    await page.locator('#list').getByRole('button', { name: 'clear filters' }).click();
    await expect(cafes).toHaveAttribute('aria-pressed', 'false');
    await expect(link(page, 'pottery-and-chai')).toBeVisible();

    await page.locator('#chips .chip-more').click();
    await filters.getByLabel('women-only tables').check();
    await expect(filters.locator('.filters-apply')).toHaveText('show 1 table');
    await filters.locator('.filters-apply').click();
    await expect(page.locator('#list article.card')).toHaveCount(1);
    await expect(link(page, 'womens-supper-club')).toBeVisible();
    await expect(page.locator('#chips .chip-n')).toHaveText('1');
    await page.getByRole('button', { name: 'remove filter: 💛 women-only tables' }).click();
    await expect(page.locator('#count')).toHaveText('11 tables');
    await expect(page.locator('#applied')).toBeHidden();
  });

  test('a card opens its sheet; Back closes it, Forward reopens it; ?e= links work (axe)', async ({ page }) => {
    await page.goto('/events/');
    await link(page, 'pottery-and-chai').click();
    await expect(sheet(page)).toHaveAttribute('open', '');
    await expect(page.locator('#sheet-title')).toHaveText('pottery & chai');
    await expect(sheet(page)).toContainText('the clay house'); // partner venue: shown up front
    await expect(sheet(page)).toContainText('non-refundable if you cancel');
    expect(new URL(page.url()).searchParams.get('e')).toBe('pottery-and-chai');
    await expectAccessible(page, 'event sheet', '#sheet');

    await page.goBack();
    await expect(sheet(page)).not.toHaveAttribute('open');
    expect(new URL(page.url()).pathname).toBe('/events/');
    expect(new URL(page.url()).searchParams.has('e')).toBe(false);
    await page.goForward();
    await expect(sheet(page)).toHaveAttribute('open', '');
    await page.keyboard.press('Escape');
    await expect(sheet(page)).not.toHaveAttribute('open');
    expect(new URL(page.url()).searchParams.has('e')).toBe(false);

    // a shared link opens straight on the table (matched: the venue stays a surprise)
    await openTable(page, 'overthinkers-dinner');
    await expect(page.locator('#sheet-title')).toHaveText("the overthinkers' dinner");
    await expect(sheet(page)).toContainText('the exact spot drops');
    await sheet(page).locator('.sheet-x').click();
    await expect(sheet(page)).not.toHaveAttribute('open');
    expect(new URL(page.url()).searchParams.has('e')).toBe(false);

    await page.goto('/events/?e=not-a-real-table');
    await expect(page.locator('#toast')).toContainText("that table's not on anymore");
    expect(new URL(page.url()).searchParams.has('e')).toBe(false);
  });

  test("signed in: froggy's picks with reasons; \"not my vibe\" hides one, remembered, undoable", async ({ page }) => {
    await signIn(page);
    await page.goto('/events/');
    await expect(page.locator('#top')).toHaveAttribute('data-state', 'personal');
    await expect(page.locator('#hero-title')).toHaveText('Riya, your people are out there 👀');
    await expect(page.locator('#vibe-name')).toHaveText('the 2am philosopher');
    await expect(page.locator('#nav-cta')).toBeHidden();

    const picks = page.locator('#picks article.card');
    await expect(picks).toHaveCount(3);
    await expect(picks.first()).toHaveClass(/is-hero/);
    await expect(picks.first().locator('.card-reasons li').first()).toBeVisible();
    await expect(link(page, 'chaos-happy-hour', '#picks')).toHaveCount(0); // 25+: not for a 21–24
    await expect(cardOf(page, 'chaos-happy-hour').locator('.card-reason.is-blocked')).toBeVisible();

    const top = await picks.first().locator('a.card-link').getAttribute('href');
    await picks.first().locator('.card-hide').click();
    await expect(page.locator('#toast')).toContainText("froggy won't push that one");
    await expect(page.locator(`#picks a.card-link[href="${top}"]`)).toHaveCount(0);
    await expect(picks).toHaveCount(3);

    await page.reload();
    await expect(picks).toHaveCount(3);
    await expect(page.locator(`#picks a.card-link[href="${top}"]`)).toHaveCount(0);
    await page.locator('#picks .picks-unhide').click();
    await expect(picks.first().locator('a.card-link')).toHaveAttribute('href', top!);
  });

  test('took the old quiz: that vibe still counts — picks, and booking without retaking it', async ({ page }) => {
    await seedV1User(page);
    // Froggy has seen the new version (the old response is now `previous`)
    await page.goto('/');
    await openFroggy(page);
    expect((await nextStep(page)).step).toBe('refresh');
    await page.keyboard.press('Escape');
    const db = await mockDb(page);
    expect(db!.users['e2e-asha']).toMatchObject({ response: null, previous: { version: 1, status: 'submitted' } });

    await page.goto('/events/');
    await expect(page.locator('#top')).toHaveAttribute('data-state', 'personal');
    await expect(page.locator('#picks')).toBeVisible();
    await openTable(page);
    await expect(cta(page)).toHaveText('save my seat · ₹299');
    await cta(page).click();
    await checkout(page).locator('.is-pay').click();
    await expect(page.locator('#confirm .cf-kick')).toHaveText('seat locked ✓');
  });

  test('quiz half done: the hero offers to finish it', async ({ page }) => {
    await signIn(page, { status: 'in_progress' });
    await page.goto('/events/');
    await expect(page.locator('#top')).toHaveAttribute('data-state', 'resume');
    await expect(page.locator('#hero-banner')).toContainText("you're 6/11 in");
    await expect(page.locator('#hero-banner [data-froggy="events-resume"]')).toBeVisible();
    await expect(page.locator('#picks')).toBeHidden();
  });

  test('pay: the seat is locked and celebrated, shows under "your next table", and can be released (axe)', async ({ page }) => {
    await signIn(page);
    await openTable(page);
    await expect(cta(page)).toHaveText('save my seat · ₹299');
    await cta(page).click();
    await expect(checkout(page)).toContainText('₹299');
    await checkout(page).locator('.is-pay').click();

    const confirm = page.locator('#confirm');
    await expect(confirm).toHaveAttribute('open', '');
    await expect(confirm.locator('.cf-kick')).toHaveText('seat locked ✓');
    await expect(confirm.locator('.cf-title')).toHaveText("you're in, Riya.");
    await expect(confirm.locator('.cf-where')).toContainText('the exact spot drops in');
    await expectAccessible(page, 'confirmation', '#confirm');
    await confirm.locator('.cf-back').click();
    await expect(confirm).not.toHaveAttribute('open');
    await expect(sheet(page)).not.toHaveAttribute('open');

    const seat = page.locator('#seats .seat');
    await expect(seat).toHaveCount(1);
    await expect(seat.locator('.seat-link')).toHaveText(TABLE.title);
    await expect(cardOf(page, TABLE.slug).locator('.card-cta')).toHaveText("you're in ✓ →");

    // opening it again: you're in, with the venue countdown
    await seat.locator('.seat-link').click();
    await expect(cta(page)).toContainText("you're in ✓ · venue drops in");
    await page.keyboard.press('Escape');
    await expect(sheet(page)).not.toHaveAttribute('open');

    await seat.locator('.seat-release').click();
    const release = page.locator('#release');
    await expect(release).toHaveAttribute('open', '');
    await release.getByRole('button', { name: 'release my seat' }).click();
    await expect(page.locator('#toast')).toContainText('seat released');
    await expect(page.locator('#seats')).toBeHidden();
    await expect(cardOf(page, TABLE.slug).locator('.card-cta')).toHaveText('save my seat →');
  });

  test('closing checkout keeps the seat held with a countdown; "let it go" frees it', async ({ page }) => {
    await signIn(page);
    await openTable(page);
    await cta(page).click();
    await checkout(page).locator('.is-close').click();
    await expect(openDialogs(page, 'dialog.mock-pay')).toHaveCount(0);
    await expect(cta(page)).toHaveText(/^finish paying · 1[45]:\d\d left$/);
    await expect(page.locator('#seats .seat.is-held')).toHaveCount(1);

    await sheet(page).locator('.sheet-letgo').click();
    await expect(sheetToast(page)).toContainText('seat released — no money taken');
    await expect(cta(page)).toHaveText('save my seat · ₹299');
    await expect(sheet(page).locator('.sheet-letgo')).toBeHidden();
    await expect(page.locator('#seats .seat')).toHaveCount(0);
  });

  test('a failed payment says no money was taken; "finish paying" tries again', async ({ page }) => {
    await signIn(page);
    await openTable(page);
    await cta(page).click();
    await checkout(page).locator('.is-fail').click();
    await expect(sheetToast(page)).toContainText('no money taken');
    await expect(cta(page)).toHaveText(/^finish paying/);

    await cta(page).click();
    await checkout(page).locator('.is-pay').click();
    await expect(page.locator('#confirm .cf-title')).toHaveText("you're in, Riya.");
  });

  test('sold out → "notify me"; not open to you → says why', async ({ page }) => {
    await signIn(page);
    await openTable(page, 'board-games-and-beer');
    await expect(cta(page)).toHaveText('notify me if a seat opens');
    await cta(page).click();
    await expect(sheetToast(page)).toContainText('froggy will ping you if a seat opens');
    await expect(cta(page)).toHaveText("we'll ping you ✓");
    await expect(cta(page)).toBeDisabled();

    await openTable(page, 'chaos-happy-hour'); // 25+, and Riya is 21–24
    await expect(cta(page)).toHaveText("this one's for a different age group");
    await expect(cta(page)).toBeDisabled();
    await expect(sheet(page).locator('.sheet-blocked')).toHaveText("this one's for a different age group");
  });

  test('straight from the quiz, the hero is painted before the app loads (and the name stays text)', async ({ page }) => {
    await page.route((url) => /\/assets\/events-[^/]*\.js$/.test(url.pathname), (route) => route.abort());
    await page.addInitScript((result) => {
      sessionStorage.setItem('ws:handoff', JSON.stringify({ at: Date.now(), name: '<b>Riya</b>', result, profile: null }));
    }, RESULT);
    await page.goto('/events/?via=froggy');
    await expect(page.locator('html')).toHaveClass(/ws-handoff/);
    await expect(page.locator('#top')).toHaveAttribute('data-state', 'personal');
    await expect(page.locator('#hero-kick')).toHaveText("froggy's picks · new delhi ncr");
    await expect(page.locator('#hero-title')).toHaveText('<b>Riya</b>, your people are out there 👀');
    await expect(page.locator('#hero-title b')).toHaveCount(0);
    await expect(page.locator('#vibe')).toBeVisible();
    await expect(page.locator('#vibe-name')).toHaveText('the 2am philosopher');
    await expect(page.locator('#hero-banner')).toBeHidden();
  });

  test('a list that fails to load says why, never blames a working connection, and "try again" recovers', async ({ page }) => {
    const EVENTS_KEY = 'whoshowz-events-mock';
    const failWith = (how: 'server' | 'network' | null) =>
      page.evaluate(([k, how]) => {
        if (how) localStorage.setItem(k!, JSON.stringify({ bookings: [], interest: [], failList: how }));
        else localStorage.removeItem(k!);
      }, [EVENTS_KEY, how] as const);
    await signIn(page);
    await page.addInitScript((k) => {
      if (!sessionStorage.getItem('e2e-seeded')) {
        sessionStorage.setItem('e2e-seeded', '1');
        localStorage.setItem(k, JSON.stringify({ bookings: [], interest: [], failList: 'server' }));
      }
    }, EVENTS_KEY);
    await page.goto('/events/');

    // the API answered with an error (e.g. a function that isn't deployed yet): not the connection's fault
    const list = page.locator('#list');
    await expect(list).toContainText("froggy couldn't load the tables just now");
    await expect(list).not.toContainText('connection');
    await expect(page.locator('#top')).toHaveAttribute('data-state', 'personal');
    await expect(page.locator('#picks')).toBeHidden(); // no skeleton picks forever

    // no answer at all
    await failWith('network');
    await page.getByRole('button', { name: 'try again' }).click();
    await expect(list).toContainText("froggy couldn't reach the tables — check your connection");

    // back up: tables and picks return
    await failWith(null);
    await page.getByRole('button', { name: 'try again' }).click();
    await expect(page.locator('#count')).toHaveText('11 tables');
    await expect(page.locator('#picks')).toBeVisible();
    await expect(page.locator('#picks article.card')).toHaveCount(3);
  });

  test('an old handoff (over 30 min) is ignored', async ({ page }) => {
    await page.addInitScript((result) => {
      sessionStorage.setItem('ws:handoff', JSON.stringify({ at: Date.now() - 31 * 60_000, name: 'Riya', result, profile: null }));
    }, RESULT);
    await page.goto('/events/');
    await expect(page.locator('#top')).toHaveAttribute('data-state', 'public');
    await expect(page.locator('#vibe')).toBeHidden();
  });
});

test.describe('from the quiz', () => {
  test('landing → vibe check → "show me my tables" → a page that knows you; Back does not reopen froggy (axe)', async ({ page }) => {
    test.setTimeout(180_000);
    await page.goto('/');
    await openFroggy(page);
    await walk(page);
    await dialog(page).getByRole('button', { name: 'show me my tables →' }).click();
    await page.waitForURL((u) => u.pathname === '/events/');
    expect(new URL(page.url()).searchParams.has('via')).toBe(false);

    const db = await mockDb(page);
    const archetype = db!.users[db!.session!]!.response!.result!.archetype!;
    await expect(page.locator('#top')).toHaveAttribute('data-state', 'personal');
    await expect(page.locator('#hero-title')).toHaveText('Riya, your people are out there 👀');
    await expect(page.locator('#vibe-name')).toHaveText(archetype.name);
    const picks = page.locator('#picks article.card');
    await expect(picks).toHaveCount(3);
    await expect(picks.first()).toHaveClass(/is-hero/);
    await expectAccessible(page, 'events page (from the quiz)', 'body');

    await page.goBack();
    await page.waitForURL((u) => u.pathname === '/');
    await expect(page.locator('#join')).toBeAttached();
    await expect(openDialogs(page, 'dialog.fg')).toHaveCount(0);
  });

  test('a first-timer: save my seat → vibe check → back on the same table → pay', async ({ page }) => {
    test.setTimeout(180_000);
    await page.goto('/events/');
    await link(page, TABLE.slug).click();
    await expect(cta(page)).toHaveText('save my seat · ₹299');
    await cta(page).click();
    await expect(dialog(page)).toHaveAttribute('open', '');

    const steps = await walk(page);
    expect(steps.map((s) => s.step)).not.toContain('city'); // the table's city came along
    await dialog(page).getByRole('button', { name: `back to ${TABLE.title} →` }).click();
    await expect(openDialogs(page, 'dialog.fg')).toHaveCount(0);
    await expect(sheet(page)).toHaveAttribute('open', '');
    await expect(page.locator('#sheet-title')).toHaveText(TABLE.title);
    await expect(sheetToast(page)).toContainText("you're all set");
    await expect(cta(page)).toBeFocused();
    expect(new URL(page.url()).searchParams.get('e')).toBe(TABLE.slug);
    await expect(page.locator('#top')).toHaveAttribute('data-state', 'personal');

    await cta(page).click();
    await checkout(page).locator('.is-pay').click();
    await expect(page.locator('#confirm .cf-title')).toHaveText("you're in, Riya.");
  });
});

test.describe('@motion with animations on', () => {
  test.use({ reducedMotion: 'no-preference' });

  test('cards deal in; the sheet slides up and away', async ({ page }) => {
    await page.goto('/events/');
    await expect(page.locator('#list')).toHaveClass(/deal/);
    await link(page, TABLE.slug).click();
    await expect(sheet(page)).toHaveAttribute('open', '');
    await expect(cta(page)).toBeInViewport();
    await page.keyboard.press('Escape');
    await expect(sheet(page)).not.toHaveAttribute('open');
    await expect(link(page, TABLE.slug)).toBeVisible();
  });
});
