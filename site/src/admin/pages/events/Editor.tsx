/**
 * Create or edit an event. Validates with the API's own schema before sending; edits send only
 * what changed, with the updated_at they started from (someone else's save in between → "stale").
 */
import { useEffect, useMemo, useState } from 'preact/hooks';
import { archetypes } from '@content/questionnaire.vibe.v1.json';
import { EventCreateBody, EventPatchBody, type AdminEventDetailDTO, type EventFieldsInput } from '@shared/admin-contract.ts';
import { AGE_BRACKETS, EVENT_TAGS, LANGUAGES, MAX_LANGUAGES } from '@shared/rules.ts';
import { AGE_LABEL, day, dayTime, fieldErrors, inr, istDate, time } from '../../format.ts';
import { setQueryData, useMutation, useQuery } from '../../query.ts';
import { navigate } from '../../router.ts';
import { api, can, city } from '../../session.ts';
import { Button, Card, ErrorState, InlineError, Notice, PageHeader, Skeleton, toast } from '../../ui/core.tsx';
import {
  DateTimeIST, FormGrid, FormSection, MoneyField, MultiChip, NumberField, SelectField, Slider, TextArea, TextField, Toggle, useForm, zodErrors,
} from '../../ui/form.tsx';
import { ImageUpload } from '../../ui/upload.tsx';
import { formatName, useCities, useFormats, useVenues } from '../common.tsx';

type Values = {
  title: string; slug: string; format: string; kind: 'matched' | 'partner'; city_slug: string;
  hook: string; description: string; area: string;
  venue_id: string | null; venue_name: string; venue_address: string; venue_map_url: string;
  host_name: string; host_blurb: string;
  starts_at: string | null; ends_at: string | null; booking_closes_at: string | null; venue_reveal_at: string | null;
  price_paise: number | null; price_note: string; spend_note: string;
  capacity: number | null; min_seats: number | null; pod_size: number | null;
  women_only: boolean; languages: string[]; age_brackets: string[]; energy: number; depth: number;
  tags: string[]; for_archetypes: string[]; cover_url: string | null;
};

const s = (v: string | null | undefined) => v ?? '';

function fromEvent(e: AdminEventDetailDTO): Values {
  return {
    title: e.title, slug: e.slug, format: e.format, kind: e.kind, city_slug: e.city_slug,
    hook: s(e.hook), description: s(e.description), area: e.area,
    venue_id: e.venue_id, venue_name: s(e.venue_name), venue_address: s(e.venue_address), venue_map_url: s(e.venue_map_url),
    host_name: s(e.host_name), host_blurb: s(e.host_blurb),
    starts_at: e.starts_at, ends_at: e.ends_at, booking_closes_at: e.booking_closes_at, venue_reveal_at: e.venue_reveal_at,
    price_paise: e.price_paise, price_note: s(e.price_note), spend_note: s(e.spend_note),
    capacity: e.capacity, min_seats: e.min_seats, pod_size: e.pod_size,
    women_only: e.women_only, languages: e.languages, age_brackets: e.age_brackets ?? [], energy: e.energy, depth: e.depth,
    tags: e.tags, for_archetypes: e.for_archetypes, cover_url: e.cover_url,
  };
}

function blank(defaults: Record<string, unknown>, citySlug: string): Values {
  const n = (k: string, d: number) => (typeof defaults[k] === 'number' ? (defaults[k] as number) : d);
  return {
    title: '', slug: '', format: 'dinner', kind: 'matched', city_slug: citySlug,
    hook: '', description: '', area: '',
    venue_id: null, venue_name: '', venue_address: '', venue_map_url: '',
    host_name: '', host_blurb: '',
    starts_at: null, ends_at: null, booking_closes_at: null, venue_reveal_at: null,
    price_paise: n('events.default_price_paise', 29900), price_note: '', spend_note: '',
    capacity: n('events.default_capacity', 12), min_seats: n('events.default_min_seats', 4), pod_size: n('events.default_pod_size', 6),
    women_only: false, languages: ['english', 'hindi'], age_brackets: [], energy: 0, depth: 0,
    tags: [], for_archetypes: [], cover_url: null,
  };
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
export function suggestSlug(title: string, startsAt: string | null): string {
  const base = title.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 44).replace(/-+$/, '');
  if (!startsAt) return base;
  const d = istDate(startsAt);
  return `${base || 'event'}-${Number(d.slice(8, 10))}${MONTHS[Number(d.slice(5, 7)) - 1]}`;
}

/** Form values → the API's fields (empty text → null). */
function toFields(v: Values): Partial<EventFieldsInput> {
  const t = (x: string) => x.trim() || null;
  return {
    title: v.title.trim(), slug: v.slug.trim(), format: v.format, kind: v.kind, city_slug: v.city_slug,
    hook: t(v.hook), description: t(v.description), area: v.area.trim(),
    venue_id: v.venue_id, venue_name: t(v.venue_name), venue_address: t(v.venue_address), venue_map_url: t(v.venue_map_url),
    host_name: t(v.host_name), host_blurb: t(v.host_blurb),
    starts_at: v.starts_at ?? undefined, ends_at: v.ends_at, booking_closes_at: v.booking_closes_at, venue_reveal_at: v.venue_reveal_at,
    price_paise: v.price_paise ?? undefined, price_note: t(v.price_note), spend_note: t(v.spend_note),
    capacity: v.capacity ?? undefined, min_seats: v.min_seats ?? undefined, pod_size: v.pod_size ?? undefined,
    women_only: v.women_only, languages: v.languages as EventFieldsInput['languages'],
    age_brackets: v.age_brackets.length ? (v.age_brackets as EventFieldsInput['age_brackets']) : null,
    energy: v.energy, depth: v.depth, tags: v.tags as EventFieldsInput['tags'], for_archetypes: v.for_archetypes, cover_url: v.cover_url,
  } as Partial<EventFieldsInput>;
}

const HOUR = 3_600_000;
const closeDefault = (v: Values) => (v.starts_at ? new Date(Date.parse(v.starts_at) - (v.kind === 'matched' ? 24 : 2) * HOUR).toISOString() : null);
const revealDefault = (v: Values) => (v.starts_at && v.kind === 'matched' ? new Date(Date.parse(v.starts_at) - 12 * HOUR).toISOString() : null);

function Preview({ v, formatLabel, coverFallback }: { v: Values; formatLabel: string; coverFallback: string | null }) {
  const cover = v.cover_url ?? coverFallback;
  return (
    <div class="ev-preview" aria-label="how the card looks on the site">
      <div class="ev-preview-cover" style={cover ? { backgroundImage: `url("${cover}")` } : undefined}>
        {!cover ? <span>{formatLabel.split(' ')[0]}</span> : null}
      </div>
      <div class="ev-preview-body">
        <p class="ev-preview-when">{v.starts_at ? `${day(v.starts_at)} · ${time(v.starts_at)}` : 'pick a date'}</p>
        <p class="ev-preview-title">{v.title || 'your event title'}</p>
        {v.hook ? <p class="ev-preview-hook">{v.hook}</p> : null}
        <p class="ev-preview-meta">
          {formatLabel} · {v.kind === 'partner' && v.venue_name ? v.venue_name : v.area || 'area'}
          {v.women_only ? ' · women only' : ''}
        </p>
        <p class="ev-preview-price">{v.price_paise === 0 ? 'free' : inr(v.price_paise)}</p>
      </div>
    </div>
  );
}

export function EventEditor({ id }: { id: string | null }) {
  const existing = useQuery(id ? `events/${id}` : null, () => api().events.get(id!));
  const settings = useQuery('settings', () => api().settings.get());
  const cities = useCities();

  if (id && !existing.data) {
    return existing.error ? <ErrorState error={existing.error} onRetry={() => void existing.refetch()} /> : <Skeleton rows={8} />;
  }
  if (!id && (!settings.data && !settings.error)) return <Skeleton rows={8} />;
  const defaults = Object.fromEntries(Object.entries(settings.data ?? {}).map(([k, x]) => [k, x.value]));
  const firstLive = cities.data?.find((c) => c.status === 'live')?.slug ?? 'new-delhi-ncr';
  return <EditorForm key={id ?? 'new'} event={existing.data ?? null} initial={existing.data ? fromEvent(existing.data) : blank(defaults, city.value ?? firstLive)} />;
}

function EditorForm({ event, initial }: { event: AdminEventDetailDTO | null; initial: Values }) {
  const f = useForm<Values>(initial);
  const v = f.values;
  const formats = useFormats();
  const cities = useCities();
  const venues = useVenues(v.city_slug);
  const [slugTouched, setSlugTouched] = useState(Boolean(event));
  const [serverError, setServerError] = useState<unknown>(null);
  const isNew = !event;
  const locked = event?.status === 'cancelled';
  const booked = (event?.stats.confirmed ?? 0) + (event?.stats.held ?? 0);

  useEffect(() => {
    if (!slugTouched) f.set('slug', suggestSlug(v.title, v.starts_at));
  }, [v.title, v.starts_at, slugTouched]);

  // leave-page guard
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (f.dirty) e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [f.dirty]);

  const fmt = formats.data?.find((x) => x.key === v.format);
  const formatLabel = formatName(v.format, formats.data);

  const save = useMutation(
    async (publish: boolean) => {
      setServerError(null);
      const fields = toFields(v);
      let saved: AdminEventDetailDTO;
      if (isNew) {
        const body = Object.fromEntries(Object.entries(fields).filter(([, x]) => x !== undefined));
        const parsed = EventCreateBody.safeParse(body);
        if (!parsed.success) {
          f.setErrors(zodErrors(parsed.error));
          throw Object.assign(new Error('invalid'), { local: true });
        }
        saved = await api().events.create(body);
      } else {
        const patch = Object.fromEntries(f.changed.map((k) => [k, fields[k as keyof EventFieldsInput]]));
        if (Object.keys(patch).length) {
          const parsed = EventPatchBody.safeParse({ patch, expected_updated_at: event.updated_at });
          if (!parsed.success) {
            f.setErrors(zodErrors(parsed.error));
            throw Object.assign(new Error('invalid'), { local: true });
          }
          saved = await api().events.update(event.id, patch, event.updated_at);
        } else saved = event;
      }
      if (publish && saved.status === 'draft') saved = await api().events.publish(saved.id);
      return saved;
    },
    {
      invalidates: ['events', 'dashboard'],
      onSuccess: (saved, publish) => {
        setQueryData(`events/${saved.id}`, saved);
        f.reset(fromEvent(saved));
        toast(publish ? 'published — it\'s on the site now' : isNew ? 'draft saved' : 'saved');
        navigate(`/events/${saved.id}`);
      },
      onError: (err) => {
        if ((err as { local?: boolean }).local) {
          toast('check the highlighted fields', 'bad');
          return;
        }
        f.setErrors(fieldErrors(err));
        setServerError(err);
      },
    },
  );

  const venueOpts = useMemo(() => (venues.data ?? []).map((x) => ({ value: x.id, label: `${x.name}${x.area ? ` · ${x.area}` : ''}` })), [venues.data]);
  const err = f.errors;

  return (
    <form
      class="editor"
      onSubmit={(e) => {
        e.preventDefault();
        void save.run(false);
      }}
      noValidate
    >
      <PageHeader
        title={isNew ? 'new event' : `edit: ${event.title}`}
        sub={isNew ? 'saved as a draft until you publish it.' : event.status === 'published' ? 'this event is live: changes show on the site straight away.' : undefined}
        back={{ href: isNew ? '#/events' : `#/events/${event.id}`, label: isNew ? 'events' : 'back to event' }}
      />
      {locked ? <Notice tone="bad" title="cancelled">a cancelled event can't be edited. duplicate it to run it again.</Notice> : null}
      {serverError ? <InlineError error={serverError} /> : null}

      <div class="editor-grid">
        <fieldset class="editor-main" disabled={locked}>
          <FormSection title="basics" id="basics">
            <TextField label="title" required value={v.title} onValue={(x) => f.set('title', x)} error={err.title} maxLength={80} placeholder="the overthinkers' dinner" />
            <FormGrid>
              <TextField
                label="link name"
                required
                value={v.slug}
                onValue={(x) => { setSlugTouched(true); f.set('slug', x.toLowerCase()); }}
                error={err.slug}
                hint={<>whoshowz.in/events/?e=<b>{v.slug || '…'}</b>{booked ? ' · changing it breaks shared links' : ''}</>}
              />
              <SelectField
                label="category"
                required
                value={v.format}
                onValue={(x) => f.set('format', x)}
                error={err.format}
                options={(formats.data ?? []).map((x) => ({ value: x.key, label: `${x.emoji ?? ''} ${x.label}${x.active ? '' : ' (hidden)'}`.trim() }))}
              />
            </FormGrid>
            <FormGrid>
              <SelectField
                label="kind"
                value={v.kind}
                onValue={(x) => f.set('kind', x)}
                error={err.kind}
                options={[{ value: 'matched', label: 'matched — we pick the table, venue revealed later' }, { value: 'partner', label: 'partner — venue and host shown up front' }]}
              />
              <SelectField
                label="city"
                value={v.city_slug}
                onValue={(x) => { f.set('city_slug', x); f.set('venue_id', null); }}
                error={err.city_slug}
                hint={booked ? 'can\'t move a booked event to another city' : undefined}
                options={(cities.data ?? []).map((c) => ({ value: c.slug, label: `${c.name}${c.status === 'live' ? '' : ` (${c.status})`}`, disabled: booked > 0 && c.slug !== initial.city_slug }))}
              />
            </FormGrid>
            <TextField label="one-liner" optional value={v.hook} onValue={(x) => f.set('hook', x)} error={err.hook} maxLength={160} hint="shown under the title on the card" />
            <TextArea label="description" optional value={v.description} onValue={(x) => f.set('description', x)} error={err.description} maxLength={1200} rows={5} />
          </FormSection>

          <FormSection title="when" id="when" sub="every time is India time (IST).">
            <FormGrid>
              <DateTimeIST label="starts" required value={v.starts_at} onValue={(x) => f.set('starts_at', x)} error={err.starts_at} />
              <DateTimeIST label="ends" optional value={v.ends_at} onValue={(x) => f.set('ends_at', x)} error={err.ends_at} />
            </FormGrid>
            <FormGrid>
              <DateTimeIST
                label="booking closes"
                optional
                value={v.booking_closes_at}
                onValue={(x) => f.set('booking_closes_at', x)}
                error={err.booking_closes_at}
                hint={v.booking_closes_at ? undefined : `leave empty for the usual: ${v.kind === 'matched' ? '24 hrs' : '2 hrs'} before${closeDefault(v) ? ` (${dayTime(closeDefault(v))})` : ''}`}
              />
              {v.kind === 'matched' ? (
                <DateTimeIST
                  label="venue revealed"
                  optional
                  value={v.venue_reveal_at}
                  onValue={(x) => f.set('venue_reveal_at', x)}
                  error={err.venue_reveal_at}
                  hint={v.venue_reveal_at ? undefined : `leave empty for 12 hrs before${revealDefault(v) ? ` (${dayTime(revealDefault(v))})` : ''}`}
                />
              ) : null}
            </FormGrid>
          </FormSection>

          <FormSection title="where" id="where" sub={v.kind === 'matched' ? 'guests see the area now; the venue (or each pod\'s venue) is revealed later.' : 'guests see the venue straight away.'}>
            <TextField label="area" required value={v.area} onValue={(x) => f.set('area', x)} error={err.area} placeholder="hauz khas" maxLength={60} />
            <SelectField
              label="venue"
              optional
              value={v.venue_id ?? ''}
              onValue={(x) => f.set('venue_id', x || null)}
              error={err.venue_id}
              placeholder={venueOpts.length ? 'none — type it below' : 'no venues in this city yet'}
              options={venueOpts}
              hint={<a href="#/venues?new=1" target="_blank" rel="noopener">add a venue</a>}
            />
            {!v.venue_id ? (
              <FormGrid>
                <TextField label="venue name" optional value={v.venue_name} onValue={(x) => f.set('venue_name', x)} error={err.venue_name} maxLength={80} />
                <TextField label="map link" optional value={v.venue_map_url} onValue={(x) => f.set('venue_map_url', x)} error={err.venue_map_url} placeholder="https://maps.app.goo.gl/…" />
              </FormGrid>
            ) : null}
            {!v.venue_id ? <TextField label="address" optional value={v.venue_address} onValue={(x) => f.set('venue_address', x)} error={err.venue_address} maxLength={240} /> : null}
          </FormSection>

          {v.kind === 'partner' ? (
            <FormSection title="host" id="host">
              <FormGrid>
                <TextField label="host name" optional value={v.host_name} onValue={(x) => f.set('host_name', x)} error={err.host_name} maxLength={80} />
                <TextField label="about the host" optional value={v.host_blurb} onValue={(x) => f.set('host_blurb', x)} error={err.host_blurb} maxLength={240} />
              </FormGrid>
            </FormSection>
          ) : null}

          <FormSection title="seats and price" id="seats">
            <FormGrid cols={3}>
              <MoneyField label="price" required paise={v.price_paise} onPaise={(x) => f.set('price_paise', x)} error={err.price_paise} hint={booked ? 'people who already paid keep their price' : '0 = free'} />
              <NumberField label="seats" required min={1} max={500} value={v.capacity} onValue={(x) => f.set('capacity', x)} error={err.capacity} hint={booked ? `${booked} taken` : undefined} />
              <NumberField label="minimum" required min={1} max={500} value={v.min_seats} onValue={(x) => f.set('min_seats', x)} error={err.min_seats} hint="below this, it's refunded" />
            </FormGrid>
            <FormGrid>
              <TextField label="price note" optional value={v.price_note} onValue={(x) => f.set('price_note', x)} error={err.price_note} maxLength={120} placeholder="includes a welcome drink" />
              <TextField label="spend at the venue" optional value={v.spend_note} onValue={(x) => f.set('spend_note', x)} error={err.spend_note} maxLength={120} placeholder="food & drinks ~₹600–900, on you" />
            </FormGrid>
            {v.kind === 'matched' ? (
              <NumberField label="people per table" min={2} max={12} value={v.pod_size} onValue={(x) => f.set('pod_size', x)} error={err.pod_size} hint="pods are drafted at this size" />
            ) : null}
          </FormSection>

          <FormSection title="who it's for" id="who">
            <Toggle label="women only" checked={v.women_only} onChange={(x) => f.set('women_only', x)} hint="only women (and people who asked for women-only tables) can book" />
            <MultiChip label="languages spoken at the table" required max={MAX_LANGUAGES} value={v.languages} onValue={(x) => f.set('languages', x)} error={err.languages} options={LANGUAGES.map((l) => ({ value: l, label: l }))} />
            <MultiChip label="ages" value={v.age_brackets} onValue={(x) => f.set('age_brackets', x)} error={err.age_brackets} hint="none picked = everyone 18+" options={AGE_BRACKETS.map((a) => ({ value: a, label: AGE_LABEL[a]! }))} />
          </FormSection>

          <FormSection title="matching" id="matching" sub="how picks find the right people. shown to nobody.">
            <FormGrid>
              <Slider label="energy" value={v.energy} onValue={(x) => f.set('energy', x)} left="calm" right="loud" />
              <Slider label="conversation" value={v.depth} onValue={(x) => f.set('depth', x)} left="light" right="deep" />
            </FormGrid>
            <MultiChip label="tags" value={v.tags} onValue={(x) => f.set('tags', x)} error={err.tags} options={EVENT_TAGS.map((t) => ({ value: t, label: t.replace(/_/g, ' ') }))} />
            <MultiChip label="great for" value={v.for_archetypes} onValue={(x) => f.set('for_archetypes', x)} error={err.for_archetypes} options={archetypes.map((a) => ({ value: a.key, label: `${a.emoji} ${a.name}` }))} />
          </FormSection>

          <FormSection title="cover" id="cover">
            <ImageUpload label="cover image" folder="events" value={v.cover_url} onValue={(x) => f.set('cover_url', x)} hint="landscape works best. resized to 1600 px and WebP before upload." />
          </FormSection>
        </fieldset>

        <aside class="editor-side">
          <Card title="preview">
            <Preview v={v} formatLabel={formatLabel} coverFallback={fmt?.cover_url ?? null} />
          </Card>
          <Card title="at a glance">
            <ul class="glance">
              <li><span>closes</span><b>{dayTime(v.booking_closes_at ?? closeDefault(v))}</b></li>
              {v.kind === 'matched' ? <li><span>venue drops</span><b>{dayTime(v.venue_reveal_at ?? revealDefault(v))}</b></li> : null}
              <li><span>seats</span><b>{v.capacity ?? '—'} (min {v.min_seats ?? '—'})</b></li>
              <li><span>if full</span><b>{inr((v.price_paise ?? 0) * (v.capacity ?? 0))}</b></li>
              <li><span>for</span><b>{v.women_only ? 'women only' : 'everyone'} · {v.age_brackets.length ? v.age_brackets.map((a) => AGE_LABEL[a]).join(', ') : 'all ages'}</b></li>
            </ul>
          </Card>
        </aside>
      </div>

      {!locked ? (
        <div class="sticky-bar">
          <span class="sticky-note">{f.dirty ? `${f.changed.length} unsaved change${f.changed.length === 1 ? '' : 's'}` : isNew ? '' : 'no changes'}</span>
          <Button variant="ghost" onClick={() => history.back()}>cancel</Button>
          <Button type="submit" busy={save.pending} disabled={!isNew && !f.dirty}>{isNew ? 'save draft' : 'save'}</Button>
          {can('events.publish') && (isNew || event.status === 'draft') ? (
            <Button variant="primary" busy={save.pending} onClick={() => void save.run(true)}>
              {isNew || f.dirty ? 'save and publish' : 'publish'}
            </Button>
          ) : null}
        </div>
      ) : null}
    </form>
  );
}
