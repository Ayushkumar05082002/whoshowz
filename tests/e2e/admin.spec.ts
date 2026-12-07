import { expect, test, type Page } from '@playwright/test';
import { expectAccessible } from './helpers.ts';

/*
 * hq (/admin/) on its in-browser demo (VITE_FROGGY_MOCK=1): seeded events, people, seats, payments,
 * pods and messages; owner@ / ops@ / finance@ / support@ / viewer@whoshowz.in; every code is 123456.
 * The demo keeps everything in the tab, so each test starts from the same seed.
 */

async function signIn(page: Page, who: 'owner' | 'ops' | 'finance' | 'support' | 'viewer' = 'owner') {
  await page.goto('/admin/');
  await page.getByLabel('email').fill(`${who}@whoshowz.in`);
  await page.getByRole('button', { name: 'send code' }).click();
  await page.getByLabel('code from the email').fill('123456');
  await page.getByRole('button', { name: 'continue' }).click();
  // first sign-in in this tab: set up the authenticator (the QR step), then the code from it
  await page.getByLabel('code from your app').fill('123456');
  await page.getByRole('button', { name: /^(turn on and continue|continue)$/ }).click();
  await expect(heading(page, 'dashboard')).toBeVisible();
}

const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name, exact: true });
const drawer = (page: Page) => page.locator('.drawer');
const modal = (page: Page) => page.getByRole('dialog').last();

/** Opens a page by its route and waits for it to finish loading. */
async function open(page: Page, route: string, title: string) {
  await page.goto(`/admin/#${route}`);
  await expect(heading(page, title)).toBeVisible();
  await expect(page.locator('.skeleton')).toHaveCount(0);
}

test('sign-in: email code, then an authenticator; the session stays in the tab', async ({ page }) => {
  await page.goto('/admin/');
  await expectAccessible(page, 'sign-in', 'body');
  await page.getByLabel('email').fill('nobody@example.com');
  await page.getByRole('button', { name: 'send code' }).click();
  await expect(page.getByText("that email doesn't have hq access.")).toBeVisible();

  await signIn(page);
  await expect(page.getByText('needs attention')).toBeVisible();
  await page.reload();
  await expect(heading(page, 'dashboard')).toBeVisible();
});

// every page, one test each (WCAG 2.1 AA)
const PAGES: Array<[route: string, title: string]> = [
  ['/', 'dashboard'], ['/analytics', 'analytics'], ['/events', 'events'], ['/pods', 'pods'],
  ['/bookings', 'bookings'], ['/venues', 'venues'], ['/people', 'people'], ['/payments', 'payments'],
  ['/messages', 'messages'], ['/messages?tab=announcements', 'messages'], ['/messages?tab=templates', 'messages'],
  ['/content', 'content'], ['/settings', 'settings'], ['/settings?tab=system', 'settings'], ['/settings?tab=audit', 'settings'],
];
for (const [route, title] of PAGES) {
  test(`axe: ${route}`, async ({ page }) => {
    await signIn(page);
    await open(page, route, title);
    await expectAccessible(page, `hq ${route}`, 'body');
  });
}

test('events: the editor explains what\'s missing, then saves, publishes and duplicates', async ({ page }) => {
  await signIn(page);
  await open(page, '/events/new', 'new event');
  await page.getByRole('button', { name: 'save draft' }).click();
  await expect(page.locator('.field-error').first()).toBeVisible();

  const title = `e2e supper club ${Date.now() % 100000}`;
  const start = new Date(Date.now() + 10 * 86_400_000 + 5.5 * 3_600_000); // ten days out, as India time
  const local = `${start.toISOString().slice(0, 10)}T20:00`;
  await page.getByRole('textbox', { name: 'title', exact: true }).fill(title);
  await page.getByRole('textbox', { name: 'area', exact: true }).fill('saket');
  await page.getByLabel('starts').fill(local);
  await expect(page.locator('.field-error')).toHaveCount(0);
  await page.getByRole('button', { name: 'save and publish' }).click();

  await expect(heading(page, title)).toBeVisible();
  await expect(page.locator('.page-h').getByText('published')).toBeVisible();
  await expectAccessible(page, 'event detail', 'body');

  await page.getByRole('button', { name: 'more actions' }).first().click();
  await page.getByRole('menuitem', { name: 'duplicate…' }).click();
  await modal(page).getByRole('button', { name: 'make a copy' }).click();
  // the copy opens in the editor, as a draft with the same details
  await expect(heading(page, `edit: ${title}`)).toBeVisible();
  await expect(page).toHaveURL(/#\/events\/[^/]+\/edit$/);
  await expect(page.getByRole('textbox', { name: 'title', exact: true })).toHaveValue(title);
  await expect(page.getByRole('button', { name: 'publish' })).toBeVisible();
});

test('seats: cancelling a paid seat with a refund needs the word typed', async ({ page }) => {
  await signIn(page);
  await open(page, '/bookings?status=confirmed', 'bookings');
  await page.locator('.dt tbody tr').filter({ hasText: '₹' }).first().click();
  await expect(drawer(page).getByRole('button', { name: 'cancel seat' })).toBeVisible();
  await drawer(page).getByRole('button', { name: 'cancel seat' }).click();

  const confirm = modal(page);
  await expect(confirm.getByLabel(/in full/)).toBeChecked();
  const go = confirm.getByRole('button', { name: /^cancel and refund/ });
  await expect(go).toBeDisabled();
  await confirm.getByLabel(/type .*refund.* to confirm/).fill('refund');
  await go.click();
  await expect(page.getByText('cancelled — refund on its way')).toBeVisible();
  await expect(drawer(page).getByText('voided').first()).toBeVisible();
});

test('pods: auto-draft, save, finalise', async ({ page }) => {
  await signIn(page);
  await open(page, '/pods', 'pods');
  await page.locator('.dt tbody tr').filter({ hasText: 'not started' }).first().locator('a').first().click();
  await expect(page.getByRole('button', { name: 'auto-draft' })).toBeEnabled();
  await page.getByRole('button', { name: 'auto-draft' }).click();
  await expect(page.locator('.pod-col:not(.is-unseated)').first()).toBeVisible();
  await page.getByRole('button', { name: 'save draft' }).click();
  await expect(page.getByRole('button', { name: 'finalise' })).toBeEnabled();
  await expectAccessible(page, 'pod board', 'body');
  await page.getByRole('button', { name: 'finalise' }).click();
  await modal(page).getByRole('button', { name: /^finalise/ }).click();
  await expect(page.getByRole('button', { name: 'unlock' })).toBeVisible();
});

test('people: search, then everything about one person, including what we sent them', async ({ page }) => {
  await signIn(page);
  await open(page, '/people', 'people');
  const first = page.locator('.dt tbody tr').first();
  const name = (await first.locator('.cell-title').first().innerText()).trim();
  await page.getByLabel('search people').fill(name.split(' ')[0]!);
  await page.locator('.dt tbody tr').filter({ hasText: name }).first().locator('a').first().click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText(name);
  await page.getByRole('tab', { name: 'messages' }).click();
  await expect(page.getByRole('table', { name: 'messages' })).toBeVisible();
  await expectAccessible(page, 'person', 'body');
});

test('viewer: read only, with contact details hidden', async ({ page }) => {
  await signIn(page, 'viewer');
  await open(page, '/people', 'people');
  await expect(page.locator('.dt tbody .cell-sub').filter({ hasText: '@' }).first()).toContainText('•••@');
  await open(page, '/events', 'events');
  await expect(page.getByRole('link', { name: 'new event' })).toHaveCount(0);
  await open(page, '/messages?tab=announcements', 'messages');
  await expect(page.getByRole('button', { name: 'new announcement' })).toHaveCount(0);
});

test('messages: previews are the real email, templates catch unknown variables, announcements schedule', async ({ page }) => {
  await signIn(page);
  await open(page, '/messages', 'messages');
  await page.locator('.dt tbody tr').first().click();
  const preview = drawer(page).frameLocator('iframe.mail-frame');
  await expect(preview.getByText('whoShowz', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');

  await open(page, '/messages?tab=templates', 'messages');
  await page.locator('.dt tbody tr').filter({ hasText: 'venue drop' }).first().click();
  await drawer(page).getByLabel('message', { exact: true }).fill('hi {{name}}, it\'s {{not_a_thing}}');
  await drawer(page).getByRole('button', { name: 'save' }).click();
  await expect(drawer(page).getByText('{{not_a_thing}} isn\'t one of this message\'s variables')).toBeVisible();
  await page.keyboard.press('Escape');

  await open(page, '/messages?tab=announcements', 'messages');
  await page.getByRole('button', { name: 'new announcement' }).click();
  const d = drawer(page);
  await d.getByLabel('name (only hq sees it)').fill('e2e: jaipur opens');
  await d.getByLabel('audience').selectOption('waitlist');
  await d.getByLabel('city').selectOption({ index: 1 });
  await expect(d.locator('.audience-count')).toContainText('reaches');
  await expect(d.getByLabel('email subject')).toHaveValue(/\{\{city\}\}/);
  await d.getByRole('button', { name: 'schedule…' }).click();
  const at = new Date(Date.now() + 3 * 86_400_000 + 5.5 * 3_600_000);
  await modal(page).getByLabel('send at').fill(`${at.toISOString().slice(0, 10)}T10:00`);
  await modal(page).getByRole('button', { name: 'schedule' }).click();
  await expect(page.getByText(/^scheduled for/)).toBeVisible();
  await expect(page.locator('.dt tbody tr').filter({ hasText: 'e2e: jaipur opens' })).toContainText('scheduled');
});
