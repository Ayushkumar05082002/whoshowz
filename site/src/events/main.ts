/**
 * /events/ — discovery, Froggy's picks and booking.
 *
 * The quiz handoff (if any) has already painted the personal hero (inline script in index.html).
 * Here we fetch the public list and — only if this browser has a session — who's looking and
 * their seats. Picks and eligibility are worked out in the browser (rank.ts), so the list stays
 * one cacheable response for everyone.
 *
 * URL: ?e=<slug> is the open sheet (Back closes it, the link can be shared) · ?booking=&status=
 * is the return from Razorpay's redirect flow · ?via=froggy came straight from the quiz.
 */
import type { BookingDTO, EventDTO, EventInfoDTO, MyBookingDTO, ResultDTO, VenueDTO, VerifyResultDTO } from '@shared/contract.ts';
import type { FroggyDone } from '../froggy/app.ts';
import { isApiError } from '../froggy/backend.ts';
import { loadSiteContent } from '../shared/content.ts';
import { $$, must, wait } from '../shared/dom.ts';
import { initFroggyLauncher, openFroggyWith } from '../shared/froggy-launcher.ts';
import { readHandoff, type HandoffProfile } from '../shared/handoff.ts';
import { toast } from '../shared/toast.ts';
import { createEventsBackend, type EventsBackend, type PayOutcome, type Viewer } from './backend.ts';
import { COPY, INELIGIBLE, cityLabel, formatKeys, setFormats } from './copy.ts';
import { NO_FILTERS, bookable, type Filters } from './filters.ts';
import { countdown, dateLabel, timeLabel } from './format.ts';
import { downloadIcs, googleCalendarUrl, type CalendarEvent } from './ics.ts';
import { fitOf, ineligible, tasteOf, topPicks, type Ineligible, type Person } from './rank.ts';
import { shareLink } from './share.ts';
import { fill } from './ui/card.ts';
import { showConfirm } from './ui/confirm.ts';
import { renderHero, type HeroState } from './ui/hero.ts';
import { openFiltersSheet, renderApplied, renderChips, renderList, type CardInfo, type ListHandlers } from './ui/list.ts';
import { confirmRelease, renderSeats } from './ui/seats.ts';
import { ctaState, renderSheet, updateSheetCta, type CtaState } from './ui/sheet.ts';

type SheetHistory = { ev?: string; pushed?: boolean } | null;

const DEFAULT_CITY = 'new-delhi-ncr';
const HIDDEN_KEY = 'ws:not-my-vibe';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REFRESH_AFTER_MS = 60_000;

const params = new URLSearchParams(location.search);

const S = {
  backend: null as EventsBackend | null,
  events: null as EventDTO[] | null,
  /** Why the list couldn't load: no answer came back (network), or the API answered with an error (server). */
  loadError: false as false | 'network' | 'server',
  fetchedAt: 0,
  /** undefined = not known yet (the quiz handoff stands in) · null = nobody signed in. */
  viewer: undefined as Viewer | null | undefined,
  handoff: readHandoff(),
  bookings: [] as MyBookingDTO[],
  filters: { ...NO_FILTERS, formats: [] } as Filters,
  showLater: false,
  hidden: readHidden(),
  notified: new Set<string>(),
  /** The event a booking/notify request is in flight for. */
  busy: null as string | null,
  /** Slug of the open sheet. */
  open: null as string | null,
  origin: 'list',
  /** What to pick back up after the quiz. */
  pending: null as { slug: string; action: 'book' | 'notify' } | null,
  via: params.get('via') === 'froggy' ? 'froggy' : null,
  /** The API said payments aren't switched on yet: paid tables offer "notify me" instead. */
  paymentsOff: false,
};

const sheet = must<HTMLDialogElement>('#sheet');
const confirmDlg = must<HTMLDialogElement>('#confirm');
const filtersDlg = must<HTMLDialogElement>('#filters');
const releaseDlg = must<HTMLDialogElement>('#release');

let viewerLoad: Promise<void> | null = null;

/* ---------------------------------------------------------------- storage */

function readHidden(): Set<string> {
  try {
    const a: unknown = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? '[]');
    return new Set(Array.isArray(a) ? a.filter((x): x is string => typeof x === 'string').slice(-100) : []);
  } catch {
    return new Set();
  }
}

function saveHidden(): void {
  try {
    localStorage.setItem(HIDDEN_KEY, JSON.stringify([...S.hidden]));
  } catch {
    /* private mode: hidden for this visit only */
  }
}

/* ---------------------------------------------------------------- who's looking */

function profile(): HandoffProfile | null {
  if (S.viewer) return S.viewer.profile;
  return S.viewer === undefined ? (S.handoff?.profile ?? null) : null;
}

function person(): Person | null {
  const p = profile();
  return p ? { gender: p.gender, ageBracket: p.ageBracket, languages: p.languages ?? [], tablePref: p.tablePref } : null;
}

function result(): ResultDTO | null {
  if (S.viewer) return S.viewer.result;
  return S.viewer === undefined ? (S.handoff?.result ?? null) : null;
}

function displayName(): string | null {
  if (S.viewer) return S.viewer.profile?.displayName ?? null;
  return S.viewer === undefined ? (S.handoff?.name ?? null) : null;
}

function heroState(): HeroState {
  const v = S.viewer;
  if (v === undefined) return S.handoff?.result ? 'personal' : 'public';
  if (!v) return 'public';
  if (v.quiz === 'submitted') return 'personal';
  return v.quiz === 'in_progress' ? 'resume' : 'public';
}

/** The person's city if it has tables, else the city with the most. */
function shownCity(): string {
  const counts = new Map<string, number>();
  for (const e of S.events ?? []) counts.set(e.citySlug, (counts.get(e.citySlug) ?? 0) + 1);
  const mine = profile()?.citySlug;
  if (mine && counts.has(mine)) return mine;
  let best = DEFAULT_CITY;
  let most = 0;
  for (const [city, n] of counts) {
    if (n > most) {
      best = city;
      most = n;
    }
  }
  return best;
}

function waitCity(): string | null {
  const p = profile();
  if (!p?.citySlug || !S.events || p.citySlug === shownCity()) return null;
  return p.citySlug === 'other' ? p.cityOther?.trim() || 'your city' : cityLabel(p.citySlug);
}

const cityEvents = (): EventDTO[] => {
  const city = shownCity();
  return (S.events ?? []).filter((e) => e.citySlug === city);
};

const eventBySlug = (slug: string): EventDTO | undefined => S.events?.find((e) => e.slug === slug);
const eventFor = (b: MyBookingDTO): EventInfoDTO => S.events?.find((e) => e.id === b.eventId) ?? b.event;

/** The seat that matters for an event: confirmed, else a hold that's still running. */
function bookingFor(eventId: string, now = Date.now()): MyBookingDTO | null {
  let held: MyBookingDTO | null = null;
  for (const b of S.bookings) {
    if (b.eventId !== eventId) continue;
    if (b.status === 'confirmed') return b;
    if (b.status === 'held' && Date.parse(b.holdExpiresAt ?? '') > now) held = b;
  }
  return held;
}

function mergeBooking(b: BookingDTO, e: EventInfoDTO): void {
  const prev = S.bookings.find((x) => x.id === b.id);
  S.bookings = [...S.bookings.filter((x) => x.id !== b.id), { ...b, event: prev?.event ?? e }];
}

function cardInfo(e: EventDTO): CardInfo {
  const r = result();
  const p = person();
  return { booking: bookingFor(e.id), ineligible: ineligible(e, p), reasons: r ? fitOf(e, tasteOf(r), p).reasons : [] };
}

/* ---------------------------------------------------------------- render */

const listHandlers: ListHandlers = {
  onFilters: (f) => {
    S.filters = f;
    render();
  },
  onShowLater: () => {
    S.showLater = true;
    render();
  },
  onRetry: () => {
    S.loadError = false;
    render();
    void (S.backend ? loadEvents() : boot()).then(render);
  },
  onOpenFilters: () => openFiltersSheet(filtersDlg, cityEvents(), S.filters, Date.now(), listHandlers.onFilters),
};

function render(): void {
  const now = Date.now();
  const state = heroState();
  const r = result();
  const events = cityEvents();
  renderHero(
    {
      state,
      now,
      cityLabel: cityLabel(shownCity()),
      name: displayName(),
      archetype: r?.archetype ?? null,
      progress: S.viewer?.progress ?? null,
      waitCity: state === 'personal' ? waitCity() : null,
      picks: state !== 'personal' ? [] : S.events === null ? (S.loadError ? 'error' : null) : r ? topPicks(events, tasteOf(r), person(), now, S.hidden) : [],
      hiddenCount: events.filter((e) => S.hidden.has(e.id)).length,
      bookingFor: (id) => bookingFor(id, now),
    },
    { onHide: hideEvent, onShowHidden: unhideAll },
  );
  renderSeats(S.bookings, now, { onRelease: (b) => void releaseSeat(b), onFinish: (b) => void finishPaying(b) });
  renderChips(S.filters, listHandlers, chipFormats(events, S.filters));
  renderApplied(S.filters, listHandlers);
  renderList(
    { now, events: S.events ? events : S.loadError === 'network' ? 'network' : S.loadError ? 'error' : null, filters: S.filters, showLater: S.showLater, cardInfo },
    listHandlers,
  );
  syncNav(state);
  if (sheet.open && S.open) drawSheet();
}

/**
 * The "what" chips: formats that have something coming up (in display order, unknown ones last),
 * plus any you've switched on, so a filter can always be switched off again. Before the list
 * arrives: the built-ins.
 */
function chipFormats(events: readonly EventDTO[], f: Filters): string[] {
  if (!S.events) return formatKeys();
  const present = new Set(events.map((e) => e.format));
  const ordered = formatKeys();
  const keys = ordered.filter((k) => present.has(k) || f.formats.includes(k));
  for (const k of [...present, ...f.formats]) if (!keys.includes(k)) keys.push(k);
  return keys;
}

function syncNav(state: HeroState): void {
  const cta = document.getElementById('nav-cta');
  if (!cta) return;
  cta.hidden = state === 'personal';
  cta.textContent = state === 'resume' ? COPY.heroResumeCta.replace(/ →$/, '') : 'get my picks';
  cta.dataset.froggy = state === 'resume' ? 'events-nav-resume' : 'events-nav';
  document.documentElement.classList.add('ws-ready');
}

function hideEvent(e: EventDTO): void {
  S.hidden.add(e.id);
  saveHidden();
  toast(COPY.notMyVibeDone);
  render();
  document.querySelector<HTMLElement>('#picks .card-link')?.focus({ preventScroll: true });
}

function unhideAll(): void {
  S.hidden.clear();
  saveHidden();
  render();
}

/* ---------------------------------------------------------------- data */

async function loadEvents(): Promise<void> {
  if (!S.backend) return;
  try {
    const list = await S.backend.listEvents();
    setFormats(list.formats);
    S.events = list.events;
    S.loadError = false;
    S.fetchedAt = Date.now();
  } catch (err) {
    console.warn('[events] could not load the list', err);
    if (import.meta.env.DEV && isApiError(err) && err.status === 404) {
      console.warn(
        '[events] the API has no /v1/events route: push the events migrations and deploy the function ' +
          '(npm run db:push, npm run fn:deploy), or use the in-browser mock (VITE_FROGGY_MOCK=1 npm run dev).',
      );
    }
    if (!S.events) S.loadError = loadErrorKind(err);
  }
}

/** Only a request that got no answer at all might be the connection's fault; an HTTP error never is. */
const loadErrorKind = (err: unknown): 'network' | 'server' =>
  (isApiError(err) && err.status === 0) || !navigator.onLine ? 'network' : 'server';

async function loadViewer(): Promise<void> {
  if (!S.backend) return;
  try {
    S.viewer = await S.backend.viewer();
  } catch (err) {
    if (isApiError(err) && (err.status === 401 || err.status === 403)) S.viewer = null;
    else {
      viewerLoad = null; // keep the handoff's picture; tried again on the next action
      return;
    }
  }
  if (S.viewer && !S.viewer.isAnonymous) await refreshBookings();
  else S.bookings = [];
}

async function ensureViewer(): Promise<Viewer | null | undefined> {
  if (S.viewer === undefined) await (viewerLoad ??= loadViewer());
  return S.viewer;
}

async function refreshBookings(): Promise<void> {
  if (!S.backend || !S.viewer || S.viewer.isAnonymous) return;
  try {
    S.bookings = await S.backend.myBookings();
  } catch {
    /* keep what we have */
  }
}

const refreshAll = (): Promise<unknown> => Promise.all([loadEvents(), refreshBookings()]);

/* ---------------------------------------------------------------- sheet */

function urlWith(changes: Record<string, string | null>): string {
  const u = new URL(location.href);
  for (const [k, v] of Object.entries(changes)) {
    if (v === null) u.searchParams.delete(k);
    else u.searchParams.set(k, v);
  }
  return `${u.pathname}${u.search}${u.hash}`;
}

const currentEvent = (): EventDTO | null => (S.open ? (eventBySlug(S.open) ?? null) : null);

function ctaFor(e: EventDTO, now = Date.now()): CtaState {
  return ctaState(e, {
    now, booking: bookingFor(e.id, now), ineligible: ineligible(e, person()), notified: S.notified.has(e.id), busy: S.busy === e.id, paymentsOff: S.paymentsOff,
  });
}

function refreshCta(): void {
  const e = currentEvent();
  if (e && sheet.open) updateSheetCta(sheet, ctaFor(e), Date.now());
}

function drawSheet(): void {
  const e = currentEvent();
  if (!e) return;
  const now = Date.now();
  const info = cardInfo(e);
  const venue = info.booking?.event.venue ?? e.venue;
  const cal = calendarFor(e, venue);
  renderSheet(sheet, e, {
    now,
    booking: info.booking,
    reasons: info.reasons,
    personal: heroState() === 'personal',
    ineligible: info.ineligible,
    cta: ctaFor(e, now),
    onCta: () => void onCta(),
    onLetGo: () => void letGo(),
    onClose: closeSheet,
    onShare: () => void share(e),
    onCalendar: () => downloadIcs(cal, `${e.slug}.ics`),
    googleCalendarUrl: googleCalendarUrl(cal),
  });
}

function openSheet(slug: string, mode: 'push' | 'replace' | 'none', origin = S.origin): boolean {
  const e = eventBySlug(slug);
  if (!e) return false;
  if (mode === 'push') history.pushState({ ev: slug, pushed: true } satisfies SheetHistory, '', urlWith({ e: slug }));
  else if (mode === 'replace') history.replaceState({ ev: slug, pushed: false } satisfies SheetHistory, '', urlWith({ e: slug }));
  const fresh = S.open !== slug || !sheet.open;
  S.open = slug;
  S.origin = origin;
  drawSheet();
  if (!sheet.open) sheet.showModal();
  if (fresh) sheet.querySelector('.sheet-scroll')?.scrollTo(0, 0);
  if (bookable(e, Date.now())) S.backend?.warmPayments();
  return true;
}

/** Back closes a sheet we pushed; a deep-linked one just drops ?e= (Back still leaves the page). */
function closeSheet(): void {
  if (!sheet.open) return;
  const st = history.state as SheetHistory;
  if (st?.ev && st.pushed) {
    history.back(); // → popstate → hideSheet()
    return;
  }
  if (st?.ev) history.replaceState(null, '', urlWith({ e: null }));
  hideSheet();
}

function hideSheet(): void {
  if (sheet.open) sheet.close();
  S.open = null;
}

/* ---------------------------------------------------------------- booking */

const source = (): string => [S.via, S.origin].filter(Boolean).join('-');

async function onCta(): Promise<void> {
  const e = currentEvent();
  if (!e || S.busy) return;
  const cta = ctaFor(e);
  switch (cta.kind) {
    case 'book':
    case 'held':
      return book(e);
    case 'notify':
      return notify(e);
    case 'closed':
      closeSheet();
      must('#list').scrollIntoView({ block: 'start' });
      return;
    case 'in': {
      const b = bookingFor(e.id);
      if (b) celebrate(e, b, false);
      return;
    }
    default:
      return;
  }
}

function askFroggy(e: EventDTO, action: 'book' | 'notify'): void {
  S.pending = { slug: e.slug, action };
  void openFroggyWith({
    source: `events-${action}`,
    city: e.citySlug,
    returnFocus: sheet.querySelector<HTMLElement>('.sheet-cta') ?? undefined,
    onDone: (d) => void afterFroggy(d),
    doneLabel: fill(COPY.ctaDoneLabel, { title: e.title }),
  });
}

/** Back from the quiz: trust what it says for this frame, then confirm with the server. */
async function afterFroggy(d: FroggyDone): Promise<void> {
  S.handoff = { at: Date.now(), name: d.name, result: d.result, profile: d.profile };
  S.viewer = undefined;
  viewerLoad = null;
  render();
  await ensureViewer();
  render();
  const p = S.pending;
  S.pending = null;
  const e = p && eventBySlug(p.slug);
  if (!p || !e) return;
  if (!sheet.open || S.open !== e.slug) openSheet(e.slug, 'push');
  if (p.action === 'notify') return notify(e);
  toast(COPY.afterQuiz, 5000);
  sheet.querySelector<HTMLElement>('.sheet-cta')?.focus();
}

async function book(e: EventDTO, retry = true): Promise<void> {
  const backend = S.backend;
  if (S.busy || !backend) return;
  S.busy = e.id;
  refreshCta();
  try {
    const v = await ensureViewer();
    if (v === undefined) {
      toast(COPY.errNetwork);
      return;
    }
    if (!v || v.quiz !== 'submitted' || v.isAnonymous) {
      askFroggy(e, 'book');
      return;
    }
    const co = await backend.hold(e.id, source());
    mergeBooking(co.booking, e);
    if (!co.checkout) {
      await afterBooked(e, co.booking.id); // free tables confirm straight away
      return;
    }
    let out: PayOutcome;
    try {
      out = await backend.pay({
        keyId: co.checkout.keyId,
        orderId: co.checkout.orderId,
        amountPaise: co.checkout.amountPaise,
        bookingId: co.booking.id,
        holdExpiresAt: co.booking.holdExpiresAt,
        title: e.title,
        name: v.profile?.displayName ?? null,
        email: v.email,
        contact: v.profile?.whatsapp ?? null,
      });
    } catch (err) {
      console.warn('[events] checkout did not open', err);
      toast(COPY.errCheckoutLoad, 7000);
      await refreshBookings();
      return;
    }
    await settle(e, co.booking.id, out);
  } catch (err) {
    if (retry && isApiError(err) && (err.code === 'hold_expired' || err.code === 'conflict')) {
      S.busy = null;
      return await book(e, false);
    }
    await bookingFailed(err, e);
  } finally {
    if (S.busy === e.id) S.busy = null;
    render();
  }
}

async function settle(e: EventDTO, bookingId: string, out: PayOutcome): Promise<void> {
  switch (out.kind) {
    case 'paid': {
      let status: VerifyResultDTO['status'] | null = null;
      try {
        const r = await S.backend!.verify(bookingId, { orderId: out.orderId, paymentId: out.paymentId, signature: out.signature });
        mergeBooking(r.booking, e);
        status = r.status;
      } catch (err) {
        console.warn('[events] verify failed; waiting for the webhook', err);
      }
      if (status === 'confirmed') return afterBooked(e, bookingId);
      if (status === 'refund') {
        toast(COPY.payRefund, 9000);
        await refreshAll();
        return;
      }
      if (status === 'failed') {
        toast(COPY.payFailed, 9000);
        await refreshBookings();
        return;
      }
      toast(COPY.payPending, 8000);
      return awaitConfirmation(bookingId, 60_000);
    }
    case 'dismissed':
      await refreshBookings(); // the seat stays held: the button now reads "finish paying · 12:41 left"
      return;
    case 'failed':
      toast(COPY.payFailed, 9000);
      await refreshBookings();
      return;
    case 'redirect':
      toast(COPY.payRedirect);
      return;
  }
}

/** UPI can take a while to settle: poll our own record (the webhook is the source of truth). */
async function awaitConfirmation(bookingId: string, ms: number): Promise<void> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    await wait(2500);
    await refreshBookings();
    const b = S.bookings.find((x) => x.id === bookingId);
    if (b?.status === 'confirmed') return afterBooked(eventFor(b), bookingId);
    if (b?.refund) {
      toast(COPY.payRefund, 9000);
      return;
    }
    render();
  }
  toast(COPY.payPendingLong, 9000);
}

async function afterBooked(e: EventInfoDTO, bookingId: string): Promise<void> {
  await refreshAll();
  render();
  celebrate(e, S.bookings.find((x) => x.id === bookingId) ?? null, true);
}

function celebrate(e: EventInfoDTO, b: MyBookingDTO | null, party: boolean): void {
  const venue = b?.event.venue ?? e.venue;
  const cal = calendarFor(e, venue);
  showConfirm(
    confirmDlg,
    { event: e, venue, name: displayName(), now: Date.now(), party },
    {
      onCalendar: () => downloadIcs(cal, `${e.slug}.ics`),
      onShare: () => void share(e),
      googleCalendarUrl: googleCalendarUrl(cal),
      onBack: () => {
        confirmDlg.close();
        closeSheet();
      },
    },
  );
}

async function bookingFailed(err: unknown, e: EventDTO): Promise<void> {
  if (!isApiError(err)) {
    console.error('[events] booking failed', err);
    toast(COPY.errGeneric);
    return;
  }
  switch (err.code) {
    case 'sold_out':
      toast(COPY.errSoldOut, 6000);
      await loadEvents();
      return;
    case 'booking_closed':
      toast(COPY.errClosed, 6000);
      await loadEvents();
      return;
    case 'not_eligible': {
      const why = (err.details as { reason?: string } | undefined)?.reason;
      toast(why && why in INELIGIBLE ? INELIGIBLE[why as Ineligible] : COPY.errGeneric, 6000);
      return;
    }
    case 'already_booked':
      toast(COPY.errAlreadyBooked);
      await refreshBookings();
      return;
    case 'quiz_required':
    case 'account_required':
    case 'unauthorized':
      askFroggy(e, 'book');
      return;
    case 'payments_unavailable':
      // the button turns into "notify me when booking opens" on the re-render that follows
      S.paymentsOff = true;
      toast(COPY.errPaymentsOff, 7000);
      return;
    case 'gateway_error':
      toast(COPY.errGateway, 6000);
      return;
    default:
      toast(err.status === 0 ? COPY.errNetwork : COPY.errGeneric, 5000);
  }
}

async function notify(e: EventDTO): Promise<void> {
  const backend = S.backend;
  if (S.busy || !backend) return;
  S.busy = e.id;
  refreshCta();
  try {
    const v = await ensureViewer();
    if (v === undefined) {
      toast(COPY.errNetwork);
      return;
    }
    if (!v || v.quiz !== 'submitted' || v.isAnonymous) {
      askFroggy(e, 'notify');
      return;
    }
    await backend.notify(e.id);
    S.notified.add(e.id);
    toast(S.paymentsOff && e.seatsLeft > 0 ? COPY.notifyDoneOpen : COPY.notifyDone, 4500);
  } catch (err) {
    await bookingFailed(err, e);
  } finally {
    S.busy = null;
    render();
  }
}

async function letGo(): Promise<void> {
  const e = currentEvent();
  const b = e && bookingFor(e.id);
  if (!e || !b || b.status !== 'held' || S.busy || !S.backend) return;
  S.busy = e.id;
  refreshCta();
  try {
    await S.backend.releaseHold(b.id);
    toast(COPY.holdReleased);
    await refreshAll();
  } catch (err) {
    toast(isApiError(err) && err.status === 0 ? COPY.errNetwork : COPY.errGeneric);
  } finally {
    S.busy = null;
    render();
  }
}

function finishPaying(b: MyBookingDTO): void {
  const e = S.events?.find((x) => x.id === b.eventId);
  if (!e) return;
  openSheet(e.slug, 'push', 'seats');
  void book(e);
}

async function releaseSeat(b: MyBookingDTO): Promise<void> {
  if (!S.backend || !(await confirmRelease(releaseDlg, b))) return;
  try {
    await S.backend.releaseSeat(b.id);
    toast(COPY.releaseDone, 4500);
    await refreshAll();
  } catch (err) {
    toast(isApiError(err) && err.code === 'booking_closed' ? COPY.releaseTooLate : isApiError(err) && err.status === 0 ? COPY.errNetwork : COPY.errGeneric, 5000);
  } finally {
    render();
  }
}

/* ---------------------------------------------------------------- share + calendar */

const eventUrl = (e: EventInfoDTO): string => `${location.origin}/events/?e=${encodeURIComponent(e.slug)}`;

function calendarFor(e: EventInfoDTO, venue: VenueDTO | null): CalendarEvent {
  return {
    uid: `${e.id}@whoshowz.in`,
    title: `${e.title} · whoShowz`,
    startsAt: e.startsAt,
    endsAt: e.endsAt,
    location: venue?.name ? [venue.name, venue.address].filter(Boolean).join(', ') : `${e.area} — ${COPY.cardMatchedWhere}`,
    description: [e.hook, eventUrl(e)].filter(Boolean).join('\n\n'),
    url: eventUrl(e),
  };
}

async function share(e: EventInfoDTO): Promise<void> {
  await shareLink({
    title: e.title,
    text: fill(COPY.shareText, { title: e.title, when: `${dateLabel(e.startsAt)}, ${timeLabel(e.startsAt)}` }),
    url: eventUrl(e),
  });
}

/* ---------------------------------------------------------------- countdowns */

let refreshTimer: ReturnType<typeof setTimeout> | undefined;

/** Every `[data-until][data-tpl]` on the page ticks; one hitting zero refreshes the data. */
function tick(): void {
  const now = Date.now();
  let due = false;
  for (const el of $$<HTMLElement>('[data-until][data-tpl]')) {
    const left = Date.parse(el.dataset.until ?? '') - now;
    if (left <= 0 && !el.dataset.fired) {
      el.dataset.fired = '1';
      due = true;
    }
    const text = fill(el.dataset.tpl ?? '', { countdown: countdown(Math.max(0, left)) });
    if (el.textContent !== text) el.textContent = text;
  }
  if (due) {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => void refreshAll().then(render), 1500);
  }
}

/* ---------------------------------------------------------------- back from Razorpay's redirect */

async function handleReturn(bookingId: string, status: string): Promise<void> {
  history.replaceState(history.state, '', urlWith({ booking: null, status: null }));
  if (!UUID_RE.test(bookingId)) return;
  if (status === 'failed' || status === 'refund') {
    toast(status === 'failed' ? COPY.payFailed : COPY.payRefund, 9000);
    await refreshBookings();
    render();
    return;
  }
  await refreshBookings();
  const b = S.bookings.find((x) => x.id === bookingId);
  if (b?.status === 'confirmed') return afterBooked(eventFor(b), b.id);
  toast(status === 'paid' ? COPY.payConfirming : COPY.payPending, 6000);
  await awaitConfirmation(bookingId, status === 'paid' ? 45_000 : 90_000);
}

/* ---------------------------------------------------------------- wiring */

function wire(): void {
  initFroggyLauncher({ onDone: (d) => void afterFroggy(d), doneLabel: COPY.froggyDoneHere });

  // cards and seat rows are links (?e=slug): open the sheet in place, Back closes it
  document.addEventListener('click', (ev) => {
    if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
    const a = (ev.target as Element | null)?.closest<HTMLAnchorElement>('a.card-link, a.seat-link');
    const slug = a && new URL(a.href, location.href).searchParams.get('e');
    if (!a || !slug) return;
    ev.preventDefault();
    if (sheet.open && S.open === slug) return;
    openSheet(slug, 'push', a.closest('#picks') ? 'pick' : a.closest('#seats') ? 'seats' : 'list');
  });

  sheet.addEventListener('cancel', (ev) => {
    ev.preventDefault();
    closeSheet();
  });
  sheet.addEventListener('click', (ev) => {
    if (ev.target === sheet) closeSheet(); // the backdrop
  });
  sheet.addEventListener('close', () => {
    S.open = null;
  });
  for (const d of [filtersDlg, releaseDlg]) {
    d.addEventListener('click', (ev) => {
      if (ev.target === d) d.close();
    });
  }

  addEventListener('popstate', () => {
    const st = history.state as SheetHistory;
    if (st?.ev && openSheet(st.ev, 'none')) return;
    hideSheet();
  });

  const stale = () => Date.now() - S.fetchedAt > REFRESH_AFTER_MS;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && S.backend && stale()) void refreshAll().then(render);
  });
  addEventListener('pageshow', (ev) => {
    if (!ev.persisted) return;
    if (!(history.state as SheetHistory)?.ev) hideSheet();
    if (S.backend) void refreshAll().then(render);
  });

  setInterval(tick, 1000);
}

async function boot(): Promise<void> {
  try {
    S.backend = await createEventsBackend();
  } catch (err) {
    console.error('[events] backend unavailable', err);
    S.loadError = loadErrorKind(err);
    render();
    return;
  }
  viewerLoad = loadViewer();
  await loadEvents();
  render();

  const deep = params.get('e');
  if (deep && !openSheet(deep, 'none', 'link')) {
    history.replaceState(null, '', urlWith({ e: null }));
    if (S.events) toast(COPY.errLinkGone, 5000);
  }

  await viewerLoad;
  render();
  loadSiteContent('events', () => (S.events?.length ? shownCity() : null));

  const booking = params.get('booking');
  const status = params.get('status');
  if (booking && status) await handleReturn(booking, status);
}

function start(): void {
  wire();
  if (S.via) history.replaceState(history.state, '', urlWith({ via: null }));
  const deep = params.get('e');
  if (deep) history.replaceState({ ev: deep, pushed: false } satisfies SheetHistory, '', location.href);
  render();
  void boot();
}

start();
