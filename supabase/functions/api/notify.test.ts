import { assert, assertEquals, assertFalse, assertRejects, assertStringIncludes } from '@std/assert';
import { bodyText, renderEmail, subjectText, waParams } from '../_shared/email-render.ts';
import { createApp, type Deps, type MessagingConfig } from './app.ts';
import { readUnsubscribeToken, runNotifications, unsubscribeToken, type ClaimedMessage, type NotifyDeps } from './notify.ts';
import { hmacHex } from './razorpay.ts';
import { createResend, SendError, verifySvix, type EmailMessage, type EmailSender } from './resend.ts';
import { createWhatsApp, parseWhatsAppWebhook, verifyMetaSignature, type WhatsAppMessage, type WhatsAppSender } from './whatsapp.ts';

const ORIGIN = 'https://www.whoshowz.in';
const UID = '33333333-3333-4333-8333-333333333333';
const NID = '44444444-4444-4444-8444-444444444444';
const UNSUB = 'unsubscribe-test-secret';
const API = 'https://ref.supabase.co/functions/v1/api';
const INTERNAL_SECRET = 'internal-test-secret';
const enc = (s: string) => new TextEncoder().encode(s);

/* ------------------------------------------------------------------ rendering */

Deno.test('render: variables are text, never markup; empty links and paragraphs vanish', () => {
  const out = renderEmail({
    subject: 'you\'re in: {{event_title}}\n🐸',
    body: 'hey {{name}},\n\n**{{event_title}}** · {{event_when}}\n\n[open the map]({{map_url}})\n\n{{meet_note}}\n\n[see your seat]({{event_url}})',
    vars: {
      name: '<script>alert(1)</script>', event_title: 'Dinner & [win](https://evil.example)', event_when: 'Tue, 8 Dec',
      map_url: '', meet_note: null, event_url: 'https://www.whoshowz.in/events/?e=x',
    },
    footer: { reason: 'because.', prefsUrl: 'https://www.whoshowz.in/unsubscribe/?t=abc', unsubscribeUrl: 'javascript:alert(1)' },
  });
  assertEquals(out.subject, 'you\'re in: Dinner & [win](https://evil.example) 🐸');
  assertStringIncludes(out.html, 'hey &lt;script&gt;alert(1)&lt;/script&gt;,');
  assertStringIncludes(out.html, '<strong>Dinner &amp; [win](https://evil.example)</strong>');
  assertFalse(out.html.includes('href="https://evil.example"'), 'a variable can\'t open a link');
  assertFalse(out.html.includes('open the map'), 'a link with no address is dropped');
  assertFalse(out.html.includes('javascript:'), 'only https links, even in the footer');
  assertEquals((out.html.match(/<p style="margin:0 0 16px;">/g) ?? []).length, 3, 'the empty meet-note and map paragraphs are gone');
  assertStringIncludes(out.html, 'href="https://www.whoshowz.in/events/?e=x"');
  assertStringIncludes(out.text, 'see your seat (https://www.whoshowz.in/events/?e=x)');
  assertStringIncludes(out.text, 'email preferences: https://www.whoshowz.in/unsubscribe/?t=abc');
  assertFalse(out.text.includes('unsubscribe:'), 'the unsafe unsubscribe URL is left out of the text part too');
});

Deno.test('render: plain text keeps line breaks, folds blank runs; subjects are one capped line', () => {
  assertEquals(bodyText('a\nb\n\n\n\nc  ', {}), 'a\nb\n\nc');
  assertEquals(subjectText('x'.repeat(200), {}).length, 160);
  assertEquals(waParams(['name', 'note', 'missing'], { name: 'Asha\nK', note: '  ' }), ['Asha K', '-', '-']);
});

/* ------------------------------------------------------------------ unsubscribe tokens */

Deno.test('unsubscribe token: round-trips, and a changed id or signature is refused', async () => {
  const t = await unsubscribeToken(UNSUB, UID);
  assert(/^[0-9a-f]{32}\.[0-9a-f]{32}$/.test(t));
  assertEquals(await readUnsubscribeToken(UNSUB, t), UID);
  assertEquals(await readUnsubscribeToken('another-secret', t), null);
  const other = await unsubscribeToken(UNSUB, NID);
  assertEquals(await readUnsubscribeToken(UNSUB, `${other.split('.')[0]}.${t.split('.')[1]}`), null, 'someone else\'s id with my signature');
  assertEquals(await readUnsubscribeToken(UNSUB, 'nope'), null);
  assertEquals(await readUnsubscribeToken(UNSUB, null), null);
});

/* ------------------------------------------------------------------ webhook signatures */

Deno.test('Svix (Resend webhooks): the documented test vector, replays and tampering', async () => {
  const secret = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';
  const body = enc('{"test": 2432232314}');
  const headers = { id: 'msg_p5jXN8AQM9LWM0D4loKWxJek', timestamp: '1614265330', signature: 'v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=' };
  const now = 1614265330 * 1000;
  assert(await verifySvix(secret, headers, body, now));
  assert(await verifySvix(secret, { ...headers, signature: `v1,bogus ${headers.signature}` }, body, now), 'any one of several signatures');
  assertFalse(await verifySvix(secret, headers, body, now + 6 * 60_000), 'more than 5 minutes old');
  assertFalse(await verifySvix(secret, headers, enc('{"test": 1}'), now));
  assertFalse(await verifySvix(secret, { ...headers, id: 'msg_other' }, body, now));
  assertFalse(await verifySvix(secret, { ...headers, signature: null }, body, now));
});

Deno.test('Meta (WhatsApp webhooks): sha256=HMAC of the raw body', async () => {
  const body = enc('{"entry":[]}');
  const sig = `sha256=${await hmacHex('app-secret', body)}`;
  assert(await verifyMetaSignature('app-secret', body, sig));
  assertFalse(await verifyMetaSignature('app-secret', enc('{"entry":[1]}'), sig));
  assertFalse(await verifyMetaSignature('other', body, sig));
  assertFalse(await verifyMetaSignature('app-secret', body, null));
});

Deno.test('WhatsApp webhook: delivery statuses and STOP replies; everything else ignored', () => {
  const out = parseWhatsAppWebhook({
    entry: [{
      changes: [{
        value: {
          statuses: [
            { id: 'wamid.1', status: 'delivered' },
            { id: 'wamid.2', status: 'failed', errors: [{ code: 131026, title: 'Message undeliverable' }] },
            { id: 'wamid.3', status: 'sent' },
          ],
          messages: [
            { from: '919876543210', type: 'text', text: { body: 'STOP' } },
            { from: '919800000000', type: 'text', text: { body: 'stop sending me the venue please' } },
            { from: '919811111111', type: 'button', button: { text: 'Stop' } },
          ],
        },
      }],
    }],
  });
  assertEquals(out.statuses, [
    { id: 'wamid.1', status: 'delivered', error: null },
    { id: 'wamid.2', status: 'failed', error: '131026 Message undeliverable' },
  ]);
  assertEquals(out.optOuts, ['+919876543210', '+919811111111']);
  assertEquals(parseWhatsAppWebhook('junk'), { statuses: [], optOuts: [] });
});

/* ------------------------------------------------------------------ senders (fake fetch) */

function fakeFetch(respond: (url: string, init: RequestInit) => Response) {
  const seen: Array<{ url: string; init: RequestInit; body: Record<string, unknown> }> = [];
  const f = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    seen.push({ url, init, body: JSON.parse(String(init.body ?? 'null')) });
    return respond(url, init);
  }) as typeof fetch;
  return { f, seen };
}

Deno.test('Resend: the request, idempotency key, and which errors are worth retrying', async () => {
  const { f, seen } = fakeFetch(() => Response.json({ id: 're_1' }));
  const mail = createResend({ apiKey: 're_key', from: 'Froggy <contact@whoshowz.in>', fetch: f });
  assertEquals(await mail.send({ to: 'a@b.co', subject: 's', html: '<p>h</p>', text: 'h', idempotencyKey: NID, headers: { 'List-Unsubscribe': '<x>' } }), { id: 're_1' });
  assertEquals(seen[0]!.url, 'https://api.resend.com/emails');
  const h = new Headers(seen[0]!.init.headers);
  assertEquals(h.get('authorization'), 'Bearer re_key');
  assertEquals(h.get('idempotency-key'), NID);
  assertEquals(seen[0]!.body.to, ['a@b.co']);
  assertEquals(seen[0]!.body.headers, { 'List-Unsubscribe': '<x>' });

  const bad = createResend({ apiKey: 'k', from: 'f', fetch: fakeFetch(() => Response.json({ name: 'validation_error', message: 'Invalid `to`' }, { status: 422 })).f });
  const e1 = await assertRejects(() => bad.send({ to: 'x', subject: 's', html: 'h', text: 't' }), SendError);
  assert(e1.permanent);
  const busy = createResend({ apiKey: 'k', from: 'f', fetch: fakeFetch(() => Response.json({ name: 'rate_limit_exceeded' }, { status: 429 })).f });
  const e2 = await assertRejects(() => busy.send({ to: 'x', subject: 's', html: 'h', text: 't' }), SendError);
  assertFalse(e2.permanent);
  const down = createResend({ apiKey: 'k', from: 'f', fetch: (() => Promise.reject(new TypeError('dns'))) as typeof fetch });
  assertEquals((await assertRejects(() => down.send({ to: 'x', subject: 's', html: 'h', text: 't' }), SendError)).status, 0);
});

Deno.test('WhatsApp: an approved template with body parameters; Meta error codes → retry or not', async () => {
  const { f, seen } = fakeFetch(() => Response.json({ messages: [{ id: 'wamid.X' }] }));
  const wa = createWhatsApp({ token: 'tok', phoneNumberId: '1234', fetch: f });
  assertEquals(await wa.sendTemplate({ to: '+919876543210', template: 'venue_drop', language: 'en', params: ['Asha', 'olive & oak'] }), { id: 'wamid.X' });
  assertEquals(seen[0]!.url, 'https://graph.facebook.com/v21.0/1234/messages');
  assertEquals(seen[0]!.body, {
    messaging_product: 'whatsapp', recipient_type: 'individual', to: '919876543210', type: 'template',
    template: { name: 'venue_drop', language: { code: 'en' }, components: [{ type: 'body', parameters: [{ type: 'text', text: 'Asha' }, { type: 'text', text: 'olive & oak' }] }] },
  });
  const notOnWa = createWhatsApp({ token: 't', phoneNumberId: '1', fetch: fakeFetch(() => Response.json({ error: { code: 131026, message: 'undeliverable' } }, { status: 400 })).f });
  assert((await assertRejects(() => notOnWa.sendTemplate({ to: '+91', template: 't', language: 'en', params: [] }), SendError)).permanent);
  const limited = createWhatsApp({ token: 't', phoneNumberId: '1', fetch: fakeFetch(() => Response.json({ error: { code: 130429, message: 'rate' } }, { status: 400 })).f });
  assertFalse((await assertRejects(() => limited.sendTemplate({ to: '+91', template: 't', language: 'en', params: [] }), SendError)).permanent);
});

/* ------------------------------------------------------------------ the outbox job */

const claimed = (over: Partial<ClaimedMessage> = {}): ClaimedMessage => ({
  id: NID, channel: 'email', template: 'booking_confirmed', kind: 'transactional', consent: 'transactional', attempt: 1,
  user_id: UID, to: 'asha@example.com', vars: { name: 'Asha', event_title: 'table one', event_slug: 'table-one' },
  subject: 'you\'re in: {{event_title}}', body: 'hey {{name}}\n\n[your seat]({{event_url}})', wa_template: 'booking_confirmed',
  wa_language: 'en', wa_params: ['name', 'event_title'], ...over,
});

function fakeSenders(fail?: (to: string) => SendError | null) {
  const mails: EmailMessage[] = [];
  const was: WhatsAppMessage[] = [];
  const email: EmailSender = {
    async send(m) {
      const e = fail?.(m.to);
      if (e) throw e;
      mails.push(m);
      return { id: `re_${mails.length}` };
    },
  };
  const whatsapp: WhatsAppSender = {
    async sendTemplate(m) {
      const e = fail?.(m.to);
      if (e) throw e;
      was.push(m);
      return { id: `wamid.${was.length}` };
    },
  };
  return { email, whatsapp, mails, was };
}

function notifyDeps(items: ClaimedMessage[], senders: Partial<Pick<NotifyDeps, 'email' | 'whatsapp'>>) {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const logs: Record<string, unknown>[] = [];
  const d: NotifyDeps = {
    async call<T>(fn: string, args: Record<string, unknown>) {
      calls.push({ fn, args });
      if (fn === 'claim_notifications') return items as T;
      if (fn === 'mark_notification') return (args.p_result === 'retry' ? 'retry' : args.p_result) as T;
      return null as T;
    },
    email: senders.email ?? null,
    whatsapp: senders.whatsapp ?? null,
    links: { site: ORIGIN, api: API, unsubscribeSecret: UNSUB },
    log: (l) => logs.push(l),
  };
  return { d, calls, logs };
}

Deno.test('outbox: renders and sends; announcements carry one-click unsubscribe, seat messages don\'t', async () => {
  const s = fakeSenders();
  const news = claimed({ id: '55555555-5555-4555-8555-555555555555', template: 'announcement', kind: 'announcement', consent: 'marketing' });
  const { d, calls } = notifyDeps([claimed(), news, claimed({ id: '66666666-6666-4666-8666-666666666666', channel: 'whatsapp', to: '+919876543210' })], s);
  assertEquals(await runNotifications(d, 'req-1'), { claimed: 3, sent: 3, failed: 0, retry: 0 });
  assertEquals(calls[0]!.args, { p_channels: ['email', 'whatsapp'], p_limit: 25, p_lease_seconds: 300 });

  const [seat, promo] = s.mails;
  assertEquals(seat!.subject, 'you\'re in: table one');
  assertEquals(seat!.idempotencyKey, NID, 'a retry after a lost response can\'t send twice');
  assertStringIncludes(seat!.html, 'href="https://www.whoshowz.in/events/?e=table-one"');
  assertEquals(seat!.headers, undefined, 'no unsubscribe from messages about your own seat');
  assertStringIncludes(seat!.text, `email preferences: https://www.whoshowz.in/unsubscribe/?t=${await unsubscribeToken(UNSUB, UID)}`);
  assertEquals(promo!.headers, {
    'List-Unsubscribe': `<${API}/v1/unsubscribe?t=${await unsubscribeToken(UNSUB, UID)}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  });
  assertEquals(s.was, [{ to: '+919876543210', template: 'booking_confirmed', language: 'en', params: ['Asha', 'table one'] }]);
  assertEquals(calls.filter((c) => c.fn === 'mark_notification').map((c) => [c.args.p_result, c.args.p_provider_id]),
    [['sent', 're_1'], ['sent', 're_2'], ['sent', 'wamid.1']]);
});

Deno.test('outbox: a permanent failure fails the message, a busy provider retries, logs carry no address', async () => {
  const s = fakeSenders((to) =>
    to === 'bad@example.com' ? new SendError(422, 'validation_error', 'Invalid `to`: bad@example.com', true)
    : to === 'busy@example.com' ? new SendError(429, 'rate_limit_exceeded', 'slow down', false) : null);
  const { d, calls, logs } = notifyDeps([claimed({ to: 'bad@example.com' }), claimed({ to: 'busy@example.com' })], s);
  assertEquals(await runNotifications(d, 'req-1'), { claimed: 2, sent: 0, failed: 1, retry: 1 });
  const marks = calls.filter((c) => c.fn === 'mark_notification').map((c) => [c.args.p_result, c.args.p_error]);
  assertEquals(marks, [['failed', '422 validation_error: Invalid `to`: bad@example.com'], ['retry', '429 rate_limit_exceeded: slow down']]);
  assertFalse(JSON.stringify(logs).includes('@example.com'), 'addresses stay in the outbox, out of the logs');
});

Deno.test("outbox: news and city launches wait for an unsubscribe link; seat messages don't", async () => {
  const s = fakeSenders();
  const news = claimed({ id: '55555555-5555-4555-8555-555555555555', template: 'announcement', kind: 'announcement', consent: 'marketing' });
  const launch = claimed({ id: '77777777-7777-4777-8777-777777777777', template: 'city_launch', kind: 'announcement', consent: 'waitlist' });
  const { d, calls } = notifyDeps([claimed(), news, launch], s);
  d.links = { ...d.links, unsubscribeSecret: null };
  assertEquals(await runNotifications(d, 'req-1'), { claimed: 3, sent: 1, failed: 0, retry: 2 });
  assertEquals(s.mails.map((m) => m.subject), ["you're in: table one"]);
  const marks = calls.filter((c) => c.fn === 'mark_notification').map((c) => c.args.p_error);
  assertEquals(marks.slice(1).map((e) => String(e).split(':')[0]), ['no_unsubscribe_link', 'no_unsubscribe_link']);
});

Deno.test('outbox: only configured channels are claimed; none configured → skipped', async () => {
  const s = fakeSenders();
  const { d, calls } = notifyDeps([], { email: s.email });
  await runNotifications(d, 'req-1');
  assertEquals(calls[0]!.args.p_channels, ['email']);
  assertEquals(await runNotifications(notifyDeps([], {}).d, 'req-1'), { skipped: true });
});

/* ------------------------------------------------------------------ routes */

function setup(opts: { messaging?: Partial<MessagingConfig>; db?: (fn: string, args: Record<string, unknown>) => unknown; now?: number } = {}) {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const s = fakeSenders();
  const messaging: MessagingConfig = {
    email: s.email, whatsapp: s.whatsapp, resendWebhookSecret: 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw',
    whatsappAppSecret: 'app-secret', whatsappVerifyToken: 'verify-me', unsubscribeSecret: UNSUB, apiUrl: API, ...opts.messaging,
  };
  const deps: Deps = {
    async verifyUser(req) {
      const m = /^Bearer user:([\w-]+)(:anon)?(:mfa)?$/.exec(req.headers.get('authorization') ?? '');
      if (!m) return { ok: false, status: 401, reason: 'invalid_token' };
      return { ok: true, user: { id: m[1]!, isAnonymous: !!m[2], email: m[2] ? null : 'team@whoshowz.in', aal: m[3] ? 'aal2' : 'aal1' } };
    },
    async rpc<T>(fn: string, args: Record<string, unknown>) {
      calls.push({ fn, args });
      return (opts.db ? opts.db(fn, args) : { ok: true }) as T;
    },
    async deleteUser() {},
    allowedOrigins: [ORIGIN],
    defaultSlug: 'vibe',
    newRequestId: () => 'req-00000001',
    log: () => {},
    messaging: () => messaging,
    payments: () => ({ gateway: null, webhookSecret: null, siteUrl: ORIGIN }),
    internalSecret: () => INTERNAL_SECRET,
    now: () => opts.now ?? Date.now(),
  };
  const app = createApp(deps);
  const req = (path: string, init: RequestInit & { user?: string } = {}) => {
    const headers = new Headers(init.headers);
    if (!headers.has('origin')) headers.set('origin', ORIGIN);
    if (init.user) headers.set('authorization', `Bearer user:${init.user}`);
    if (typeof init.body === 'string' && !headers.has('content-type')) headers.set('content-type', 'application/json');
    return app.request(`/api${path}`, { ...init, headers });
  };
  return { req, calls, ...s };
}

Deno.test('email preferences: the signed link is the key; a bad link is a 404', async () => {
  const prefs = { email: 'a•••@example.com', news: false, announcements: true, hasWhatsapp: true, whatsapp: true };
  const { req, calls } = setup({ db: () => prefs });
  const t = await unsubscribeToken(UNSUB, UID);
  const got = await req(`/v1/email-prefs?t=${t}`);
  assertEquals(got.status, 200);
  assertEquals(await got.json(), prefs);
  assertEquals(got.headers.get('cache-control'), 'no-store');
  assertEquals(calls[0], { fn: 'get_contact_prefs', args: { p_user: UID } });

  assertEquals((await req(`/v1/email-prefs`, { method: 'POST', body: JSON.stringify({ t, news: true }) })).status, 200);
  assertEquals(calls[1], { fn: 'set_contact_prefs', args: { p_user: UID, p_news: true, p_whatsapp: null, p_announcements: null } });

  const forged = `${t.split('.')[0]}.${'0'.repeat(32)}`;
  assertEquals((await req(`/v1/email-prefs?t=${forged}`)).status, 404);
  assertEquals((await req(`/v1/email-prefs?t=nope`)).status, 422);
  assertEquals(calls.length, 2, 'nothing reaches the database with a bad link');

  const off = setup({ messaging: { unsubscribeSecret: null } });
  assertEquals((await off.req(`/v1/email-prefs?t=${t}`)).status, 503);
});

Deno.test('one-click unsubscribe: mail apps POST (RFC 8058), people who open the link land on the page', async () => {
  const { req, calls } = setup();
  const t = await unsubscribeToken(UNSUB, UID);
  const res = await req(`/v1/unsubscribe?t=${t}`, {
    method: 'POST', body: 'List-Unsubscribe=One-Click', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: '' },
  });
  assertEquals(res.status, 200);
  assertEquals(calls, [{ fn: 'unsubscribe_email', args: { p_user: UID } }]);
  const page = await req(`/v1/unsubscribe?t=${t}`);
  assertEquals(page.status, 303);
  assertEquals(page.headers.get('location'), `${ORIGIN}/unsubscribe/?t=${t}`);
});

Deno.test('Resend webhook: signed receipts update the outbox; unsigned 400; not set up 503', async () => {
  const secret = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';
  const ts = 1_800_000_000;
  const body = JSON.stringify({ type: 'email.bounced', data: { email_id: 're_abc', bounce: { message: 'mailbox full' } } });
  const key = Uint8Array.from(atob(secret.slice(6)), (c) => c.charCodeAt(0));
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC', k, enc(`msg_1.${ts}.${body}`)))));
  const { req, calls } = setup({ now: ts * 1000, db: () => 'failed' });
  const headers = { 'svix-id': 'msg_1', 'svix-timestamp': String(ts), 'svix-signature': `v1,${sig}`, origin: '' };
  const ok = await req('/v1/webhooks/resend', { method: 'POST', body, headers });
  assertEquals(ok.status, 200);
  assertEquals(calls, [{ fn: 'apply_delivery_status', args: { p_channel: 'email', p_provider_id: 're_abc', p_status: 'bounced', p_detail: 'mailbox full' } }]);
  assertEquals((await req('/v1/webhooks/resend', { method: 'POST', body, headers: { ...headers, 'svix-signature': 'v1,AAAA' } })).status, 400);
  const off = setup({ messaging: { resendWebhookSecret: null } });
  assertEquals((await off.req('/v1/webhooks/resend', { method: 'POST', body, headers })).status, 503);
});

Deno.test('WhatsApp webhook: the GET handshake, then signed statuses and STOP replies', async () => {
  const { req, calls } = setup({ db: (fn) => (fn === 'whatsapp_opt_out' ? 1 : 'delivered') });
  const hs = await req('/v1/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=12345', { headers: { origin: '' } });
  assertEquals(hs.status, 200);
  assertEquals(await hs.text(), '12345');
  assertEquals((await req('/v1/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=1', { headers: { origin: '' } })).status, 403);

  const body = JSON.stringify({ entry: [{ changes: [{ value: {
    statuses: [{ id: 'wamid.1', status: 'read' }], messages: [{ from: '919876543210', type: 'text', text: { body: 'stop' } }],
  } }] }] });
  const signed = { 'x-hub-signature-256': `sha256=${await hmacHex('app-secret', enc(body))}`, origin: '' };
  const res = await req('/v1/webhooks/whatsapp', { method: 'POST', body, headers: signed });
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { ok: true, statuses: 1, opted_out: 1 });
  assertEquals(calls.map((c) => c.fn), ['apply_delivery_status', 'whatsapp_opt_out']);
  assertEquals(calls[1]!.args, { p_e164: '+919876543210' });
  assertEquals((await req('/v1/webhooks/whatsapp', { method: 'POST', body, headers: { ...signed, 'x-hub-signature-256': 'sha256=00' } })).status, 400);
});

Deno.test('Froggy\'s news opt-in is saved only for a signed-in account', async () => {
  const { req, calls } = setup({ db: () => ({}) });
  await req('/v1/me/profile', { method: 'PATCH', user: 'u1', body: JSON.stringify({ displayName: 'Asha', marketingOptIn: true }) });
  assertEquals(calls.map((c) => c.fn), ['upsert_profile', 'set_contact_prefs']);
  assertEquals(calls[0]!.args.p_patch, { displayName: 'Asha' }, 'the opt-in isn\'t a profile field');
  assertEquals(calls[1]!.args, { p_user: 'u1', p_news: true, p_whatsapp: null });
  calls.length = 0;
  await req('/v1/me/profile', { method: 'PATCH', user: 'u2:anon', body: JSON.stringify({ displayName: 'Ben', marketingOptIn: true }) });
  assertEquals(calls.map((c) => c.fn), ['upsert_profile']);
  assertEquals((await req('/v1/me/profile', { method: 'PATCH', user: 'u1', body: JSON.stringify({ marketingOptIn: false }) })).status, 422);
});

Deno.test('jobs: the scheduler and the outbox run without Razorpay', async () => {
  const { req, calls, mails } = setup({
    db: (fn) => fn === 'run_notification_scheduler' ? { venue_drops: 1, reminders: 0, campaigns: 0 }
      : fn === 'claim_notifications' ? [claimed()] : 'sent',
  });
  const res = await req('/v1/internal/jobs/run', { method: 'POST', headers: { 'x-internal-secret': INTERNAL_SECRET } });
  assertEquals(await res.json(), {
    refunds: { skipped: true }, reconcile: { skipped: true },
    scheduler: { venue_drops: 1, reminders: 0, campaigns: 0 }, messages: { claimed: 1, sent: 1, failed: 0, retry: 0 },
  });
  assertEquals(calls.map((c) => c.fn), ['run_notification_scheduler', 'claim_notifications', 'mark_notification']);
  assertEquals(mails.length, 1);
});

Deno.test('hq: test sends go to you (marked [test]), never through the outbox, and are audited', async () => {
  const template = {
    key: 'venue_drop', kind: 'transactional', label: 'venue drop', email_subject: '📍 {{venue_name}}', email_body: 'hey {{name}}',
    sample: { name: 'Asha', venue_name: 'olive & oak' },
  };
  const { req, calls, mails } = setup({ db: (fn) => (fn === 'admin_list_templates' ? [template] : 'ok') });
  const res = await req('/v1/admin/templates/venue_drop/test', { method: 'POST', user: 'staff-1:mfa', body: JSON.stringify({ email_body: 'draft for {{name}}' }) });
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { sent: true, to: 'team@whoshowz.in' });
  assertEquals(mails[0]!.subject, '[test] 📍 olive & oak');
  assertStringIncludes(mails[0]!.text, 'draft for Asha');
  assertEquals(calls.map((c) => c.fn), ['admin_assert', 'admin_list_templates', 'admin_audit']);
  assertEquals(calls[0]!.args, { p_actor: 'staff-1', p_perm: 'templates.write' });
  assertFalse(calls.some((c) => c.fn.includes('enqueue') || c.fn.includes('claim')));

  const off = setup({ messaging: { email: null }, db: (fn) => (fn === 'admin_list_templates' ? [template] : 'ok') });
  assertEquals((await off.req('/v1/admin/templates/venue_drop/test', { method: 'POST', user: 'staff-1:mfa', body: '{}' })).status, 503);
  assertEquals((await off.req('/v1/admin/templates/NOPE/test', { method: 'POST', user: 'staff-1:mfa', body: '{}' })).status, 404);
});

Deno.test('hq: campaign bodies are checked before the database sees them; stats say which channels work', async () => {
  const { req, calls } = setup({ messaging: { whatsapp: null }, db: (fn) => (fn === 'admin_message_stats' ? { pending: 0 } : { id: 'c1' }) });
  const bad = await req('/v1/admin/campaigns', { method: 'POST', user: 'staff-1:mfa', body: JSON.stringify({
    title: 'news', audience: { type: 'segment' }, channels: ['email', 'whatsapp'], subject: '', wa_text: 'line\nbreak',
  }) });
  assertEquals(bad.status, 422);
  const issues = JSON.stringify(await bad.json());
  for (const m of ['email needs a subject', 'news goes by email only', 'one line']) assertStringIncludes(issues, m);
  assertEquals(calls.length, 0);

  const ok = await req('/v1/admin/campaigns', { method: 'POST', user: 'staff-1:mfa', body: JSON.stringify({
    title: 'delhi launch', audience: { type: 'waitlist', city: 'new-delhi-ncr' }, channels: ['email'], subject: 'it\'s on', body: 'go',
  }) });
  assertEquals(ok.status, 201);
  assertEquals(calls[0]!.args.p_body, {
    title: 'delhi launch', audience: { type: 'waitlist', city: 'new-delhi-ncr' }, channels: ['email'], subject: 'it\'s on', body: 'go', wa_text: '',
  });
  const stats = await (await req('/v1/admin/messages/stats', { user: 'staff-1:mfa' })).json();
  assertEquals(stats.channels, { email: true, whatsapp: false });
});
