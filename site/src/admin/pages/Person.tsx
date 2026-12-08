/** One person: profile (editable), quiz, bookings, payments, waitlist, notes, history, and account actions. */
import { useState } from 'preact/hooks';
import { AdminProfilePatch, type NotificationDTO, type PersonDetailDTO, type QuizAnswerDTO } from '@shared/admin-contract.ts';
import { AGE_BRACKETS, GENDERS, LANGUAGES, MAX_LANGUAGES, TABLE_PREFS } from '@shared/rules.ts';
import { AGE_LABEL, GENDER_LABEL, SOURCE_LABEL, TABLE_PREF_LABEL, dayTime, download, errorText, inr, rel, words } from '../format.ts';
import { setQueryData, useMutation, useQuery } from '../query.ts';
import { href, navigate, queryOf, route, setQuery } from '../router.ts';
import { api, can } from '../session.ts';
import {
  Avatar, Button, Card, Copy, EmptyState, ErrorState, Facts, Notice, PageHeader, Pill, Skeleton, StatusPill, toast, toastError,
} from '../ui/core.tsx';
import { FormGrid, MultiChip, SelectField, TextArea, TextField, useForm, zodErrors } from '../ui/form.tsx';
import { ConfirmDialog, Menu, Tabs } from '../ui/overlay.tsx';
import { DataTable } from '../ui/table.tsx';
import { cityName, useCities } from './common.tsx';
import { ChannelIcon, SKIP_TEXT, channelLabel } from './messages/Outbox.tsx';

const TRAIT_ENDS: Record<string, [string, string]> = {
  energy: ['calm', 'loud'], depth: ['light', 'deep'], spontaneity: ['planner', 'spontaneous'],
  novelty: ['familiar', 'new'], directness: ['gentle', 'direct'], pace: ['slow', 'fast'],
};

/** One answer as hq reads it (v1 scales and choices, v2 text, own titles and skips). */
function answerText(a: QuizAnswerDTO): string {
  if (a.skipped) return 'skipped';
  if (a.kind === 'scale') return `${a.scale} / 5`;
  if (a.kind === 'text') return a.text ?? '—';
  const all = [...a.options, ...(a.custom ?? []).map((c) => `${c} (own)`)];
  return all.join(', ') || '—';
}

function TraitBars({ traits }: { traits: Record<string, number> }) {
  return (
    <ul class="traits">
      {Object.entries(traits).map(([t, v]) => {
        const [l, r] = TRAIT_ENDS[t] ?? ['−', '+'];
        const x = Math.max(-1, Math.min(1, v));
        return (
          <li key={t} class="trait">
            <span class="trait-name">{t}</span>
            <span class="trait-end">{l}</span>
            <span class="trait-track" role="img" aria-label={`${t}: ${x.toFixed(2)} (${x < 0 ? l : r})`}>
              <span class="trait-mid" />
              <span class="trait-fill" style={x >= 0 ? { left: '50%', width: `${x * 50}%` } : { left: `${50 + x * 50}%`, width: `${-x * 50}%` }} />
            </span>
            <span class="trait-end">{r}</span>
          </li>
        );
      })}
    </ul>
  );
}

function ProfileForm({ p }: { p: PersonDetailDTO }) {
  const prof = (p.profile ?? {}) as Record<string, unknown>;
  const cities = useCities();
  const f = useForm({
    displayName: String(prof.display_name ?? ''),
    citySlug: (prof.city_slug as string | null) ?? '',
    cityOther: String(prof.city_other ?? ''),
    ageBracket: String(prof.age_bracket ?? ''),
    gender: String(prof.gender ?? ''),
    tablePref: (prof.table_pref as string | null) ?? '',
    languages: (prof.languages as string[] | undefined) ?? [],
    whatsapp: p.whatsapp && !p.whatsapp.includes('•') ? p.whatsapp : '',
  });
  const v = f.values;
  const save = useMutation(
    async () => {
      const patch: Record<string, unknown> = {};
      for (const k of f.changed) {
        const x = v[k];
        patch[k] = k === 'citySlug' || k === 'tablePref' || k === 'cityOther' ? (x || null) : x;
      }
      const parsed = AdminProfilePatch.safeParse(patch);
      if (!parsed.success) {
        f.setErrors(zodErrors(parsed.error));
        throw new Error('invalid');
      }
      return api().users.updateProfile(p.user_id, patch);
    },
    {
      invalidates: ['users'],
      onSuccess: (r) => { setQueryData(`users/${p.user_id}`, r); toast('profile saved'); },
    },
  );
  if (!p.profile) return <EmptyState title="no profile yet">they haven't reached the profile step of the quiz.</EmptyState>;
  const editable = can('users.write');
  return (
    <form onSubmit={(e) => { e.preventDefault(); void save.run(undefined); }} class="profile-form">
      <fieldset disabled={!editable}>
        <FormGrid>
          <TextField label="name" value={v.displayName} onValue={(x) => f.set('displayName', x)} error={f.errors.displayName} maxLength={40} />
          <TextField label="WhatsApp" value={v.whatsapp} onValue={(x) => f.set('whatsapp', x)} error={f.errors.whatsapp} placeholder={can('users.pii') ? '+919876543210' : 'hidden'} disabled={!can('users.pii')} />
          <SelectField label="city" value={v.citySlug} onValue={(x) => f.set('citySlug', x)} placeholder="somewhere else" options={(cities.data ?? []).map((c) => ({ value: c.slug, label: c.name }))} />
          {!v.citySlug ? <TextField label="which city" value={v.cityOther} onValue={(x) => f.set('cityOther', x)} error={f.errors.cityOther} maxLength={60} /> : <span />}
          <SelectField label="age" value={v.ageBracket} onValue={(x) => f.set('ageBracket', x)} options={AGE_BRACKETS.map((a) => ({ value: a, label: AGE_LABEL[a]! }))} />
          <SelectField label="gender" value={v.gender} onValue={(x) => f.set('gender', x)} options={GENDERS.map((g) => ({ value: g, label: GENDER_LABEL[g]! }))} />
          <SelectField label="tables" value={v.tablePref} onValue={(x) => f.set('tablePref', x)} placeholder="not asked" options={TABLE_PREFS.map((t) => ({ value: t, label: TABLE_PREF_LABEL[t]! }))} />
        </FormGrid>
        <MultiChip label="languages" value={v.languages} onValue={(x) => f.set('languages', x)} error={f.errors.languages} max={MAX_LANGUAGES} options={LANGUAGES.map((l) => ({ value: l, label: l }))} />
      </fieldset>
      {save.error && (save.error as Error).message !== 'invalid' ? <p class="field-error">{errorText(save.error)}</p> : null}
      {editable ? <div class="form-actions"><Button type="submit" variant="primary" busy={save.pending} disabled={!f.dirty}>save profile</Button></div> : null}
    </form>
  );
}

function Actions({ p }: { p: PersonDetailDTO }) {
  const [dialog, setDialog] = useState<null | 'suspend' | 'unsuspend' | 'unlock' | 'delete'>(null);
  const [reason, setReason] = useState('');
  const refresh = { invalidates: [`users/${p.user_id}`, 'users', 'bookings', 'events', 'dashboard'], onError: toastError };
  const suspend = useMutation(() => api().users.suspend(p.user_id, reason.trim()), { ...refresh, onSuccess: () => { setDialog(null); toast('suspended — they\'re signed out and can\'t book'); } });
  const unsuspend = useMutation(() => api().users.unsuspend(p.user_id), { ...refresh, onSuccess: () => { setDialog(null); toast('active again'); } });
  const unlock = useMutation(() => api().users.unlockQuiz(p.user_id), { ...refresh, onSuccess: () => { setDialog(null); toast('quiz unlocked — they can retake it'); } });
  const del = useMutation(() => api().users.remove(p.user_id), { ...refresh, onSuccess: () => { setDialog(null); toast('account deleted'); navigate('/people'); } });
  const exportData = async () => {
    try {
      download(`whoshowz-person-${p.user_id.slice(0, 8)}.json`, await api().users.export(p.user_id), 'application/json');
      toast('export downloaded (and logged)');
    } catch (err) {
      toastError(err);
    }
  };
  const isStaff = Boolean(p.staff_role);
  return (
    <>
      <Menu
        buttonLabel="actions"
        items={[
          can('users.suspend') && !p.suspended_at && { label: 'suspend…', icon: 'lock', danger: true, onSelect: () => { setReason(''); setDialog('suspend'); }, disabled: isStaff, hint: isStaff ? 'staff: change their hq access in settings' : undefined },
          can('users.suspend') && Boolean(p.suspended_at) && { label: 'lift suspension', icon: 'unlock', onSelect: () => setDialog('unsuspend') },
          can('users.write') && Boolean(p.quiz?.locked_at) && { label: 'unlock quiz', icon: 'refresh', onSelect: () => setDialog('unlock') },
          can('data.export') && can('users.pii') && { label: 'download their data', icon: 'download', onSelect: () => void exportData() },
          can('users.delete') && { label: 'delete account…', icon: 'trash', danger: true, onSelect: () => setDialog('delete'), disabled: isStaff, hint: isStaff ? 'remove them from staff first' : undefined },
        ]}
      />
      <ConfirmDialog open={dialog === 'suspend'} onClose={() => setDialog(null)} onConfirm={() => { if (reason.trim().length >= 3) void suspend.run(undefined); }} busy={suspend.pending} danger title="suspend this account?" confirmLabel="suspend">
        <p>they're signed out everywhere, can't sign in or book, and any seat they're paying for is released. paid seats stay — cancel those separately if needed.</p>
        <TextArea label="reason (hq only)" required value={reason} onValue={setReason} maxLength={300} rows={2} />
      </ConfirmDialog>
      <ConfirmDialog open={dialog === 'unsuspend'} onClose={() => setDialog(null)} onConfirm={() => void unsuspend.run(undefined)} busy={unsuspend.pending} title="lift the suspension?" confirmLabel="make active">
        <p>they can sign in and book again.</p>
      </ConfirmDialog>
      <ConfirmDialog open={dialog === 'unlock'} onClose={() => setDialog(null)} onConfirm={() => void unlock.run(undefined)} busy={unlock.pending} title="unlock the quiz?" confirmLabel="unlock">
        <p>their answers stay; they can change them and get a new result.</p>
      </ConfirmDialog>
      <ConfirmDialog open={dialog === 'delete'} onClose={() => setDialog(null)} onConfirm={() => void del.run(undefined)} busy={del.pending} danger typed="delete" title="delete this account for good?" confirmLabel="delete account">
        <p>their profile, quiz and sign-in are erased. seats they hold go back on sale (no refund). bookings and payments stay for the accounts, without their name.</p>
        <p>use this for a deletion request; it can't be undone.</p>
      </ConfirmDialog>
    </>
  );
}

export function Person({ id }: { id: string }) {
  const q = useQuery(`users/${id}`, () => api().users.get(id));
  const cities = useCities();
  const tab = queryOf(route.value).tab ?? 'profile';
  const p = q.data;
  if (!p) return q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : <Skeleton rows={10} />;
  const name = p.display_name ?? (p.is_anonymous ? 'anonymous quiz taker' : 'no name yet');
  const result = p.quiz?.result;

  return (
    <>
      <PageHeader
        back={{ href: '#/people', label: 'people' }}
        title={<span class="title-person"><Avatar name={name} size={40} /> {name}</span>}
        sub={<>{p.email ?? 'no email'} · joined {rel(p.created_at)}{p.archetype ? ` · ${p.archetype.emoji} ${p.archetype.name}` : ''}</>}
        actions={<Actions p={p} />}
      />
      {p.suspended_at ? <Notice tone="bad" title="suspended">{p.suspended_reason ?? ''} · {dayTime(p.suspended_at)}</Notice> : null}
      {p.staff_role ? <Notice tone="info" title={`hq staff (${p.staff_role})`}>manage their access in <a href="#/settings?tab=staff">settings → staff</a>.</Notice> : null}
      <Tabs
        label="person sections"
        active={tab}
        onChange={(t) => setQuery({ tab: t === 'profile' ? null : t })}
        tabs={[
          { key: 'profile', label: 'profile' },
          { key: 'quiz', label: 'quiz' },
          { key: 'bookings', label: 'bookings', count: p.bookings.length },
          ...(can('payments.read') ? [{ key: 'payments', label: 'payments', count: p.payments.length }] : []),
          { key: 'waitlist', label: 'waitlist', count: p.interest.length || null },
          ...(can('notifications.read') ? [{ key: 'messages', label: 'messages' }] : []),
          { key: 'notes', label: 'notes', count: p.notes.length || null },
          { key: 'history', label: 'history' },
        ]}
      />
      <div class="tabpanel" role="tabpanel" aria-labelledby={`tab-${tab}`}>
        {tab === 'profile' ? (
          <div class="detail-grid">
            <Card class="detail-main"><ProfileForm key={p.user_id + (p.profile ? String((p.profile as { updated_at?: string }).updated_at) : '')} p={p} /></Card>
            <Card title="account" class="detail-side">
              <Facts
                items={[
                  ['user id', <Copy value={p.user_id} label={p.user_id.slice(0, 8)} />],
                  ['email', p.email],
                  ['WhatsApp', p.whatsapp],
                  ['city', p.city_slug ? cityName(p.city_slug, cities.data) : p.city_other ? `other: ${p.city_other}` : '—'],
                  ['last sign-in', p.last_sign_in_at ? rel(p.last_sign_in_at) : '—'],
                  ['account', p.is_anonymous ? 'anonymous (no email yet)' : 'email'],
                ]}
              />
            </Card>
          </div>
        ) : null}
        {tab === 'quiz' ? (
          p.quiz ? (
            <div class="detail-grid">
              <div class="detail-main">
                <Card title={`answers (${p.quiz.answers.length})${p.quiz.version ? ` · quiz v${p.quiz.version}${p.quiz.current === false ? ' (older version)' : ''}` : ''}`}>
                  <ol class="answers">
                    {p.quiz.answers.map((a) => (
                      <li key={a.key}>
                        <p class="answer-q">{a.prompt}</p>
                        <p class={a.skipped ? 'answer-a muted' : 'answer-a'}>{answerText(a)}</p>
                      </li>
                    ))}
                  </ol>
                </Card>
              </div>
              <div class="detail-side">
                <Card title="result">
                  {result?.archetype ? (
                    <div class="archetype">
                      <span class="archetype-emoji" aria-hidden="true">{result.archetype.emoji}</span>
                      <div>
                        <p class="archetype-name">{result.archetype.name}</p>
                        {result.archetype.blurb ? <p class="muted">{result.archetype.blurb}</p> : null}
                      </div>
                    </div>
                  ) : <p class="muted">not finished yet.</p>}
                  {result?.traits ? <TraitBars traits={result.traits} /> : null}
                  {result?.favourites?.length ? (
                    <p class="muted">favourites: {result.favourites.join(' · ')}</p>
                  ) : null}
                  <Facts
                    items={[
                      ['status', <StatusPill status={p.quiz.status} />],
                      ['started', dayTime(p.quiz.started_at)],
                      ['finished', p.quiz.submitted_at ? dayTime(p.quiz.submitted_at) : '—'],
                      ['locked', p.quiz.locked_at ? dayTime(p.quiz.locked_at) : 'no'],
                    ]}
                  />
                </Card>
              </div>
            </div>
          ) : <EmptyState title="hasn't started the quiz" />
        ) : null}
        {tab === 'bookings' ? (
          <DataTable
            label="bookings"
            rows={p.bookings}
            rowKey={(b) => b.id}
            rowHref={(b) => href('/bookings', { id: b.id })}
            columns={[
              { key: 'event', label: 'event', fixed: true, render: (b) => <span class="cell-main"><span class="cell-title">{b.event.title}</span><span class="cell-sub">{dayTime(b.event.starts_at)}</span></span> },
              { key: 'status', label: 'status', render: (b) => <StatusPill status={b.live_status === 'expired' ? 'expired' : b.status} /> },
              { key: 'paid', label: 'paid', align: 'right', render: (b) => (b.amount_paise ? inr(b.amount_paise) : 'free') },
              { key: 'via', label: 'via', render: (b) => SOURCE_LABEL(b.source) },
              { key: 'att', label: 'showed up', render: (b) => (b.attendance ? <StatusPill status={b.attendance} /> : '—') },
            ]}
            empty={<EmptyState title="no bookings" froggy={false} />}
          />
        ) : null}
        {tab === 'payments' ? (
          <DataTable
            label="payments"
            rows={p.payments}
            rowKey={(x) => x.id}
            rowHref={(x) => href('/payments', { id: x.id })}
            columns={[
              { key: 'id', label: 'payment', fixed: true, render: (x) => <code>{x.rzp_payment_id}</code> },
              { key: 'amount', label: 'amount', align: 'right', render: (x) => inr(x.amount_paise) },
              { key: 'status', label: 'status', render: (x) => <StatusPill status={x.status} /> },
              { key: 'event', label: 'event', render: (x) => x.event?.title ?? '—' },
              { key: 'at', label: 'when', render: (x) => dayTime(x.created_at) },
            ]}
            empty={<EmptyState title="no payments" froggy={false} />}
          />
        ) : null}
        {tab === 'waitlist' ? (
          p.interest.length ? (
            <Card>
              <ul class="mini-list">
                {p.interest.map((i) => <li key={i.event_id}><a href={href(`/events/${i.event_id}`)}>{i.title}</a> · {dayTime(i.starts_at)} · asked {rel(i.created_at)}{i.notified_at ? ` · told ${rel(i.notified_at)}` : ''}</li>)}
              </ul>
            </Card>
          ) : <EmptyState title="not waiting on anything" froggy={false} />
        ) : null}
        {tab === 'messages' ? <PersonMessages id={p.user_id} /> : null}
        {tab === 'notes' ? <PersonNotes p={p} /> : null}
        {tab === 'history' ? (
          <Card>
            {p.activity.length ? (
              <ol class="timeline">
                {p.activity.map((a, i) => (
                  <li key={i} class="tl-item">
                    <span class="tl-dot" aria-hidden="true" />
                    <span class="tl-text">{a.summary ?? words(a.action)}{a.actor_email ? <span class="muted"> — {a.actor_email}</span> : null}</span>
                    <time class="tl-time" dateTime={a.at}>{dayTime(a.at)}</time>
                  </li>
                ))}
              </ol>
            ) : <p class="muted">hq hasn't changed anything for this person.</p>}
          </Card>
        ) : null}
      </div>
    </>
  );
}

/** What we've sent them (and what we didn't, and why): the outbox for one person. */
function PersonMessages({ id }: { id: string }) {
  const q = useQuery(`notifications?user=${id}`, () => api().messages.list({ user: id, limit: 50 }));
  return (
    <DataTable<NotificationDTO>
      label="messages"
      rows={q.data?.items}
      rowKey={(n) => n.id}
      rowHref={(n) => href('/messages', { user: id, id: n.id })}
      loading={q.loading}
      error={q.error}
      onRetry={() => void q.refetch()}
      columns={[
        { key: 'when', label: 'when', fixed: true, sort: (n) => n.created_at, render: (n) => dayTime(n.created_at) },
        { key: 'message', label: 'message', render: (n) => <span class="cell-main"><span>{n.template_label ?? n.template}</span><span class="cell-sub">{n.campaign?.title ?? n.event?.title ?? ''}</span></span> },
        { key: 'channel', label: 'channel', render: (n) => <span class="chan"><ChannelIcon channel={n.channel} /> {channelLabel(n.channel)}</span> },
        {
          key: 'status', label: 'status',
          render: (n) => <span class="cell-main"><span><StatusPill status={n.status} /></span>{n.skip_reason ? <span class="cell-sub">{SKIP_TEXT[n.skip_reason] ?? n.skip_reason}</span> : n.error ? <span class="cell-sub">{n.error}</span> : null}</span>,
        },
      ]}
      empty={<EmptyState title="nothing sent to them yet" froggy={false} />}
    />
  );
}

function PersonNotes({ p }: { p: PersonDetailDTO }) {
  const [body, setBody] = useState('');
  const add = useMutation(() => api().users.note(p.user_id, body.trim()), {
    invalidates: [`users/${p.user_id}`],
    onSuccess: () => { setBody(''); toast('note added'); },
    onError: toastError,
  });
  return (
    <Card>
      {can('users.write') ? (
        <form class="note-form" onSubmit={(e) => { e.preventDefault(); if (body.trim()) void add.run(undefined); }}>
          <TextArea label="add a note (only hq sees it)" value={body} onValue={setBody} maxLength={2000} rows={2} />
          <Button type="submit" size="sm" busy={add.pending} disabled={!body.trim()}>add note</Button>
        </form>
      ) : null}
      {p.notes.length ? (
        <ul class="note-list">
          {p.notes.map((n) => <li key={n.id} class="note"><p class="note-body">{n.body}</p><p class="note-meta">{n.author_email ?? 'someone'} · {dayTime(n.created_at)}</p></li>)}
        </ul>
      ) : <p class="muted">no notes yet.</p>}
      <p class="hint"><Pill icon="info" tone="info">notes are included in their data export</Pill></p>
    </Card>
  );
}
