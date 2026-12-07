/**
 * Announcements: one message to many. Who can get what is fixed by what they agreed to:
 *   one event's guests  → email + WhatsApp (it's about their seat)
 *   a city's waitlist   → email + WhatsApp (they asked to hear when it opens)
 *   opted in to news    → email only
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import {
  CampaignCreateBody, type AudienceInput, type CampaignDTO, type Channel, type MessageStatsDTO, type TemplateDTO,
} from '@shared/admin-contract.ts';
import { dayTime, errorText, fieldErrors, num, rel } from '../../format.ts';
import { useMutation, useQuery } from '../../query.ts';
import { href, queryOf, route, setQuery } from '../../router.ts';
import { api, can } from '../../session.ts';
import { Button, EmptyState, ErrorState, Facts, Notice, Pill, Skeleton, StatusPill, toast, toastError } from '../../ui/core.tsx';
import { Checkbox, DateTimeIST, FormGrid, SelectField, TextArea, TextField, useForm, zodErrors } from '../../ui/form.tsx';
import { ConfirmDialog, Drawer, Modal } from '../../ui/overlay.tsx';
import { DataTable } from '../../ui/table.tsx';
import { useCities } from '../common.tsx';
import { channelLabel } from './Outbox.tsx';
import { unknownVars } from './Templates.tsx';
import { EmailPreview } from './preview.tsx';

const local = () => Object.assign(new Error('invalid'), { local: true });
const isLocal = (e: unknown) => Boolean((e as { local?: boolean } | null)?.local);

type Kind = AudienceInput['type'];
const TEMPLATE_OF: Record<Kind, string> = { event: 'table_update', waitlist: 'city_launch', segment: 'announcement' };
const KIND_LABEL: Record<Kind, string> = { event: 'one event\'s guests', waitlist: 'a city\'s waitlist', segment: 'people who opted in to news' };
/** Big sends need the word typed, not just a click. */
const TYPED_FROM = 100;

type Draft = {
  title: string; kind: Kind; event_id: string; city: string; quiz: 'any' | 'done'; booked: 'any' | 'never' | 'attended';
  email: boolean; whatsapp: boolean; subject: string; body: string; wa_text: string;
};

const draftOf = (c: CampaignDTO | null): Draft => {
  const a = c?.audience;
  return {
    title: c?.title ?? '', kind: a?.type ?? 'event',
    event_id: a?.type === 'event' ? a.event_id : '', city: a?.type === 'waitlist' || a?.type === 'segment' ? a.city ?? '' : '',
    quiz: a?.type === 'segment' ? a.quiz ?? 'any' : 'any', booked: a?.type === 'segment' ? a.booked ?? 'any' : 'any',
    email: c ? c.channels.includes('email') : true, whatsapp: c ? c.channels.includes('whatsapp') : false,
    subject: c?.subject ?? '', body: c?.body ?? '', wa_text: c?.wa_text ?? '',
  };
};

function audienceOf(d: Draft): AudienceInput | null {
  if (d.kind === 'event') return d.event_id ? { type: 'event', event_id: d.event_id } : null;
  if (d.kind === 'waitlist') return d.city ? { type: 'waitlist', city: d.city } : null;
  return { type: 'segment', ...(d.city ? { city: d.city } : {}), quiz: d.quiz, booked: d.booked };
}

function bodyOf(d: Draft) {
  const channels: Channel[] = [...(d.email ? ['email' as const] : []), ...(d.whatsapp && d.kind !== 'segment' ? ['whatsapp' as const] : [])];
  return { title: d.title.trim(), audience: audienceOf(d), channels, subject: d.subject.trim(), body: d.body.trim(), wa_text: d.wa_text.trim() };
}

/** A debounced live count of who an audience reaches. */
function useAudience(a: AudienceInput | null) {
  const key = a ? JSON.stringify(a) : null;
  const [debounced, setDebounced] = useState(key);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(key), 350);
    return () => clearTimeout(t);
  }, [key]);
  return useQuery(debounced ? `campaigns/audience?${debounced}` : null, () => api().campaigns.audience(JSON.parse(debounced!) as AudienceInput));
}

function CampaignEditor({ c, templates, emailReady, onClose }: {
  c: CampaignDTO | null; templates: TemplateDTO[] | undefined; emailReady: boolean; onClose: () => void;
}) {
  const f = useForm(draftOf(c));
  const v = f.values;
  const cities = useCities();
  const [from] = useState(() => new Date().toISOString());
  const events = useQuery(v.kind === 'event' ? `events?campaign-picker` : null, () => api().events.list({ status: 'published', from, limit: 100 }));
  const audience = useAudience(audienceOf(v));
  const tpl = templates?.find((t) => t.key === TEMPLATE_OF[v.kind]);
  const waOn = Boolean(audience.data?.whatsapp_template_on ?? (tpl?.whatsapp_enabled && tpl.wa_template));
  const [confirm, setConfirm] = useState<null | 'send' | 'schedule' | 'delete'>(null);
  const [at, setAt] = useState<string | null>(null);
  const editable = can('notifications.send');

  // a new announcement starts from its audience's template words, and follows the audience until
  // someone edits them
  const filled = useRef({ subject: '', body: '' });
  useEffect(() => {
    if (c || !tpl || v.subject !== filled.current.subject || v.body !== filled.current.body) return;
    filled.current = { subject: tpl.email_subject, body: tpl.email_body };
    f.setMany(filled.current);
  }, [tpl?.key]);

  const persist = async (): Promise<CampaignDTO> => {
    const b = bodyOf(v);
    const errs: Record<string, string> = {};
    if (!b.audience) errs[v.kind === 'event' ? 'event_id' : 'city'] = v.kind === 'event' ? 'pick an event' : 'pick a city';
    const allowed = [...(tpl?.vars ?? []), 'city', 'message'];
    const bad = [...unknownVars(b.subject, allowed), ...unknownVars(b.body, allowed)];
    if (b.channels.includes('email') && bad.length) errs.body = `{{${bad[0]}}} isn't a variable announcements have`;
    const parsed = CampaignCreateBody.safeParse(b);
    if (!parsed.success) Object.assign(errs, zodErrors(parsed.error));
    if (Object.keys(errs).length) { f.setErrors(errs); throw local(); }
    if (c && !f.dirty) return c;
    return c ? api().campaigns.update(c.id, b, c.updated_at) : api().campaigns.create(b);
  };
  const opts = {
    invalidates: ['campaigns', 'notifications', 'messages'],
    onError: (e: unknown) => {
      setConfirm(null);
      if (isLocal(e)) return;
      const fields = fieldErrors(e);
      if (Object.keys(fields).length) f.setErrors(fields);
      else toastError(e);
    },
  };
  const save = useMutation(persist, { ...opts, onSuccess: (saved) => { toast('draft saved'); if (!c) setQuery({ campaign: saved.id }); } });
  const send = useMutation(async (when: string | null) => api().campaigns.send((await persist()).id, when), {
    ...opts,
    onSuccess: (r) => {
      setConfirm(null);
      toast(r.status === 'scheduled' ? `scheduled for ${dayTime(r.scheduled_for!)}` : `sending to ${num(r.recipients ?? 0)} people`);
      setQuery({ campaign: r.id });
    },
  });
  const test = useMutation(async () => api().campaigns.test((await persist()).id), {
    ...opts,
    onSuccess: (r) => toast(`test sent to ${r.to}`),
  });
  const remove = useMutation(() => api().campaigns.cancel(c!.id), {
    invalidates: ['campaigns'], onSuccess: () => { toast('draft deleted'); onClose(); }, onError: toastError,
  });

  const people = audience.data?.people ?? 0;
  const needsTyping = people >= TYPED_FROM;
  const previewVars = {
    name: 'Aarav', message: v.wa_text || 'your one-line message', city: cities.data?.find((x) => x.slug === v.city)?.name ?? 'your city',
    ...(v.kind === 'event' ? (() => {
      const e = events.data?.items.find((x) => x.id === v.event_id);
      return e ? { event_title: e.title, event_when: dayTime(e.starts_at), event_slug: e.slug } : tpl?.sample ?? {};
    })() : {}),
  };

  return (
    <Drawer
      open
      wide
      onClose={onClose}
      title={c ? c.title : 'new announcement'}
      sub={c ? <>draft · edited {rel(c.updated_at)}</> : 'one message to many people'}
      footer={editable ? (
        <>
          {c ? <Button variant="quiet-danger" icon="trash" onClick={() => setConfirm('delete')}>delete</Button> : null}
          <Button icon="send" busy={test.pending} disabled={!v.email || !emailReady} onClick={() => void test.run(undefined)}>send me a test</Button>
          <span class="grow" />
          <Button busy={save.pending} disabled={Boolean(c) && !f.dirty} onClick={() => void save.run(undefined)}>save draft</Button>
          <Button icon="clock" onClick={() => { setAt(null); setConfirm('schedule'); }}>schedule…</Button>
          <Button variant="primary" icon="send" disabled={!people} onClick={() => setConfirm('send')}>send now…</Button>
        </>
      ) : null}
    >
      <fieldset disabled={!editable}>
        {save.error && !isLocal(save.error) && !Object.keys(fieldErrors(save.error)).length ? <p class="field-error">{errorText(save.error)}</p> : null}
        <TextField label="name (only hq sees it)" required value={v.title} onValue={(x) => f.set('title', x)} error={f.errors.title} maxLength={80} placeholder="delhi weekend tables" />

        <h3 class="drawer-h3">who gets it</h3>
        <SelectField<Kind>
          label="audience"
          value={v.kind}
          onValue={(k) => { f.set('kind', k); if (k === 'segment') f.set('whatsapp', false); }}
          options={(['event', 'waitlist', 'segment'] as const).map((k) => ({ value: k, label: KIND_LABEL[k] }))}
          hint={v.kind === 'segment' ? 'news goes by email only, and only to people who ticked the box for it.' : v.kind === 'waitlist' ? 'everyone who picked this city in the quiz.' : 'everyone with a confirmed seat.'}
        />
        <FormGrid>
          {v.kind === 'event' ? (
            <SelectField
              label="event"
              required
              value={v.event_id}
              onValue={(x) => f.set('event_id', x)}
              error={f.errors.event_id ?? f.errors['audience.event_id']}
              placeholder={events.loading ? 'loading…' : 'pick an upcoming event'}
              options={(events.data?.items ?? []).map((e) => ({ value: e.id, label: `${e.title} · ${dayTime(e.starts_at)}` }))}
            />
          ) : (
            <SelectField
              label="city"
              required={v.kind === 'waitlist'}
              optional={v.kind === 'segment'}
              value={v.city}
              onValue={(x) => f.set('city', x)}
              error={f.errors.city ?? f.errors['audience.city']}
              placeholder={v.kind === 'segment' ? 'every city' : 'pick a city'}
              options={(cities.data ?? []).map((x) => ({ value: x.slug, label: `${x.name}${x.status === 'live' ? '' : ` (${x.status})`}` }))}
            />
          )}
          {v.kind === 'segment' ? (
            <>
              <SelectField<'any' | 'done'> label="quiz" value={v.quiz} onValue={(x) => f.set('quiz', x)} options={[{ value: 'any', label: 'anyone' }, { value: 'done', label: 'finished the quiz' }]} />
              <SelectField<'any' | 'never' | 'attended'> label="bookings" value={v.booked} onValue={(x) => f.set('booked', x)} options={[{ value: 'any', label: 'anyone' }, { value: 'never', label: 'never booked' }, { value: 'attended', label: 'came to a table' }]} />
            </>
          ) : null}
        </FormGrid>
        <p class="audience-count" aria-live="polite">
          {audience.error ? <span class="field-error">{errorText(audience.error)}</span>
            : audience.data ? <>reaches <b>{num(people)}</b> {people === 1 ? 'person' : 'people'} · {num(audience.data.email)} by email{v.kind !== 'segment' ? ` · ${num(audience.data.whatsapp)} on WhatsApp` : ''}</>
            : audienceOf(v) ? 'counting…' : null}
        </p>

        <h3 class="drawer-h3">how</h3>
        <Checkbox label="email" checked={v.email} onChange={(x) => f.set('email', x)} />
        <Checkbox
          label="WhatsApp"
          checked={v.whatsapp && v.kind !== 'segment'}
          onChange={(x) => { if (v.kind !== 'segment' && waOn) f.set('whatsapp', x); }}
          hint={v.kind === 'segment' ? 'news is email only.' : !waOn ? `the “${tpl?.label ?? TEMPLATE_OF[v.kind]}” WhatsApp template isn't switched on yet (templates tab).` : 'one line that fills the approved template.'}
        />
        {f.errors.channels ? <p class="field-error">{f.errors.channels}</p> : null}

        {v.email ? (
          <>
            <TextField label="email subject" required value={v.subject} onValue={(x) => f.set('subject', x)} error={f.errors.subject} maxLength={160} />
            <TextArea label="email message" required value={v.body} onValue={(x) => f.set('body', x)} error={f.errors.body} maxLength={5000} rows={9}
              hint={<>variables: <code>{'{{name}}'}</code> <code>{'{{message}}'}</code> {v.kind === 'waitlist' ? <code>{'{{city}}'}</code> : null} {v.kind === 'event' ? <code>{'{{event_title}}'}</code> : null} <code>{'{{events_url}}'}</code> · <code>**bold**</code> · <code>[text](https://…)</code></>} />
          </>
        ) : null}
        {v.whatsapp && v.kind !== 'segment' ? (
          <TextField label="WhatsApp line" required value={v.wa_text} onValue={(x) => f.set('wa_text', x)} error={f.errors.wa_text} maxLength={500} hint="one line, no line breaks: it fills {{message}} in the approved template (and the email, if you use {{message}} there)" />
        ) : null}
        {v.email ? <EmailPreview subject={v.subject} body={v.body} vars={previewVars} consent={v.kind === 'segment' ? 'marketing' : v.kind === 'waitlist' ? 'waitlist' : 'transactional'} /> : null}
      </fieldset>

      <ConfirmDialog
        open={confirm === 'send'}
        onClose={() => setConfirm(null)}
        onConfirm={() => void send.run(null)}
        busy={send.pending}
        typed={needsTyping ? 'send' : undefined}
        title={`send to ${num(people)} ${people === 1 ? 'person' : 'people'} now?`}
        confirmLabel="send"
      >
        {audience.data ? (
          <p>
            {v.email ? `${num(audience.data.email)} get it by email` : ''}
            {v.email && v.whatsapp && v.kind !== 'segment' ? ', ' : ''}
            {v.whatsapp && v.kind !== 'segment' ? `${num(audience.data.whatsapp)} on WhatsApp` : ''}
            .{Math.max(v.email ? audience.data.email : 0, v.whatsapp && v.kind !== 'segment' ? audience.data.whatsapp : 0) < people
              ? ' the rest have no address for it, or said no to these messages.' : ''}
          </p>
        ) : null}
        <p>you can stop it while it's still going out, not after.</p>
      </ConfirmDialog>
      <Modal
        open={confirm === 'schedule'}
        onClose={() => setConfirm(null)}
        title="schedule it"
        size="sm"
        footer={<><Button variant="ghost" onClick={() => setConfirm(null)}>cancel</Button><Button variant="primary" busy={send.pending} disabled={!at} onClick={() => void send.run(at)}>schedule</Button></>}
      >
        <DateTimeIST label="send at" required value={at} onValue={setAt} min={from} hint="India time · up to 60 days ahead · the audience is counted when it goes out" />
      </Modal>
      <ConfirmDialog open={confirm === 'delete'} onClose={() => setConfirm(null)} onConfirm={() => void remove.run(undefined)} busy={remove.pending} danger title="delete this draft?" confirmLabel="delete" />
    </Drawer>
  );
}

function CampaignView({ c, onClose }: { c: CampaignDTO; onClose: () => void }) {
  const [ask, setAsk] = useState(false);
  const queued = c.counts.queued ?? 0;
  const cancel = useMutation(() => api().campaigns.cancel(c.id), {
    invalidates: ['campaigns', 'notifications', 'messages'],
    onSuccess: () => { setAsk(false); toast(c.status === 'scheduled' ? 'back to a draft' : 'stopped: nothing more goes out'); },
    onError: (e) => { setAsk(false); toastError(e); },
  });
  const delivered = (c.counts.delivered ?? 0) + (c.counts.read ?? 0);
  const stoppable = can('notifications.send') && (c.status === 'scheduled' || (c.status === 'sent' && queued > 0));
  return (
    <Drawer
      open
      wide
      onClose={onClose}
      title={c.title}
      sub={<><StatusPill status={c.status} /> · {c.audience_label}</>}
      footer={stoppable ? (
        <>
          <span class="grow" />
          <Button variant={c.status === 'scheduled' ? 'default' : 'danger'} onClick={() => setAsk(true)}>{c.status === 'scheduled' ? 'unschedule (back to draft)' : `stop (${num(queued)} not sent yet)`}</Button>
        </>
      ) : null}
    >
      <Facts
        items={[
          ['audience', c.audience_label],
          ['channels', c.channels.map(channelLabel).join(' + ')],
          c.scheduled_for ? ['goes out', `${dayTime(c.scheduled_for)} (${rel(c.scheduled_for)})`] : null,
          c.sent_at ? ['sent', dayTime(c.sent_at)] : null,
          c.recipients !== null ? ['people', num(c.recipients)] : null,
          c.sent_at ? ['delivered', <>{num(delivered)} <a href={href('/messages', { campaign: c.id })}>see every message →</a></>] : null,
          c.counts.failed ? ['failed', num(c.counts.failed)] : null,
          c.counts.skipped ? ['skipped', <>{num(c.counts.skipped)} <span class="muted">(unsubscribed, bounced, no address…)</span></>] : null,
          ['by', c.created_by ?? '—'],
        ]}
      />
      {c.channels.includes('email') ? <EmailPreview subject={c.subject} body={c.body} vars={{ name: 'Aarav', message: c.wa_text }} consent={c.audience.type === 'segment' ? 'marketing' : 'transactional'} /> : null}
      {c.channels.includes('whatsapp') ? <p class="wa-line"><span class="muted">WhatsApp line:</span> {c.wa_text}</p> : null}
      <ConfirmDialog
        open={ask}
        onClose={() => setAsk(false)}
        onConfirm={() => void cancel.run(undefined)}
        busy={cancel.pending}
        danger={c.status === 'sent'}
        title={c.status === 'scheduled' ? 'unschedule it?' : 'stop this announcement?'}
        confirmLabel={c.status === 'scheduled' ? 'unschedule' : 'stop'}
      >
        <p>{c.status === 'scheduled' ? 'it becomes a draft again; nothing has gone out.' : `the ${num(queued)} messages not sent yet are dropped. what already went out can't be taken back.`}</p>
      </ConfirmDialog>
    </Drawer>
  );
}

export function Announcements({ stats }: { stats: MessageStatsDTO | undefined }) {
  const qp = queryOf(route.value);
  const q = useQuery('campaigns', () => api().campaigns.list());
  const templates = useQuery('templates', () => api().templates.list());
  const sel = qp.campaign && qp.campaign !== 'new' ? q.data?.find((c) => c.id === qp.campaign) : undefined;
  const close = () => setQuery({ campaign: null });
  return (
    <>
      {!stats?.channels.email ? <Notice tone="warn" title="email isn't set up yet">announcements wait in the outbox until the server has its email key (settings → system shows what's missing).</Notice> : null}
      <DataTable
        label="announcements"
        rows={q.data}
        rowKey={(c) => c.id}
        onRowClick={(c) => setQuery({ campaign: c.id })}
        loading={q.loading}
        error={q.error}
        onRetry={() => void q.refetch()}
        toolbar={can('notifications.send') ? <Button size="sm" variant="primary" icon="plus" onClick={() => setQuery({ campaign: 'new' })}>new announcement</Button> : null}
        columns={[
          { key: 'title', label: 'announcement', fixed: true, sort: (c) => c.title, render: (c) => <span class="cell-main"><span class="cell-title">{c.title}</span><span class="cell-sub">{c.audience_label}</span></span> },
          { key: 'channels', label: 'channels', render: (c) => c.channels.map(channelLabel).join(' + ') },
          { key: 'status', label: 'status', sort: (c) => c.status, render: (c) => <StatusPill status={c.status} /> },
          { key: 'when', label: 'when', sort: (c) => c.sent_at ?? c.scheduled_for ?? c.updated_at, render: (c) => (c.sent_at ? dayTime(c.sent_at) : c.scheduled_for ? <>{dayTime(c.scheduled_for)} <Pill tone="info" icon="clock">{rel(c.scheduled_for)}</Pill></> : <span class="muted">edited {rel(c.updated_at)}</span>) },
          { key: 'people', label: 'people', align: 'right', sort: (c) => c.recipients ?? -1, render: (c) => (c.recipients === null ? '—' : num(c.recipients)) },
          { key: 'delivered', label: 'delivered', align: 'right', render: (c) => (c.sent_at ? num((c.counts.delivered ?? 0) + (c.counts.read ?? 0)) : '—') },
        ]}
        empty={<EmptyState title="no announcements yet">tell one event's guests something, open a city to its waitlist, or send news to people who asked for it.</EmptyState>}
      />
      {qp.campaign === 'new' ? <CampaignEditor key="new" c={null} templates={templates.data} emailReady={stats?.channels.email ?? false} onClose={close} />
        : sel ? (sel.status === 'draft'
          ? <CampaignEditor key={sel.id} c={sel} templates={templates.data} emailReady={stats?.channels.email ?? false} onClose={close} />
          : <CampaignView key={sel.id} c={sel} onClose={close} />)
        : qp.campaign && q.error ? <ErrorState error={q.error} /> : qp.campaign && q.loading ? <Skeleton rows={3} /> : null}
    </>
  );
}
