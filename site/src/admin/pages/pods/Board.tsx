/**
 * The pod board for one event: guests in columns (one per table, plus "not seated"). Drag cards
 * between columns, or use each card's "move to" menu (keyboard and phones). Auto-draft proposes a
 * split (_shared/pods.ts); save keeps it as a draft; finalise locks it and lets the venue drop go.
 */
import { useEffect, useMemo, useState } from 'preact/hooks';
import type { PodsBoardDTO, RosterGuestDTO } from '@shared/admin-contract.ts';
import { draftPods, podHealth, type PodGuest } from '@shared/pods.ts';
import { AGE_LABEL, dayTime, errorText, rel } from '../../format.ts';
import { setQueryData, useMutation, useQuery } from '../../query.ts';
import { href } from '../../router.ts';
import { api, can } from '../../session.ts';
import { useMinuteTick } from '../../ui/charts.tsx';
import { Button, EmptyState, ErrorState, Notice, PageHeader, Pill, Skeleton, StatusPill, toast, toastError } from '../../ui/core.tsx';
import { Checkbox, TextField } from '../../ui/form.tsx';
import { ConfirmDialog, Modal } from '../../ui/overlay.tsx';
import { useVenues } from '../common.tsx';

interface LocalPod {
  key: string;
  id?: string;
  label: string;
  table_label: string;
  venue_id: string | null;
  meet_note: string;
  internal_note: string;
  members: string[];
}

const UNSEATED = '__unseated';
let keySeq = 0;
const newKey = () => `new-${++keySeq}`;

const toPodGuest = (g: RosterGuestDTO): PodGuest => ({
  id: g.booking_id,
  gender: g.gender,
  age_bracket: g.age_bracket,
  languages: g.languages,
  energy: g.traits?.energy ?? null,
  archetype: g.archetype?.key ?? null,
  womenOnly: g.table_pref === 'women_only',
  drinks: g.tags?.drinks?.[0] ?? null,
});

function fromBoard(b: PodsBoardDTO): LocalPod[] {
  return b.pods.map((p) => ({
    key: p.id,
    id: p.id,
    label: p.label,
    table_label: p.table_label ?? '',
    venue_id: p.venue_id,
    meet_note: p.meet_note ?? '',
    internal_note: p.internal_note ?? '',
    members: p.members,
  }));
}

function GuestCard({ g, pods, here, editable, onMove }: { g: RosterGuestDTO; pods: LocalPod[]; here: string; editable: boolean; onMove: (to: string) => void }) {
  const energy = g.traits?.energy;
  return (
    <li
      class="guest"
      draggable={editable}
      onDragStart={(e) => {
        e.dataTransfer?.setData('text/plain', g.booking_id);
        if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
        (e.currentTarget as HTMLElement).classList.add('is-dragging');
      }}
      onDragEnd={(e) => (e.currentTarget as HTMLElement).classList.remove('is-dragging')}
    >
      <div class="guest-top">
        <span class="guest-emoji" aria-hidden="true">{g.archetype?.emoji ?? '·'}</span>
        <span class="guest-name">{g.display_name ?? 'guest'}</span>
        {energy !== undefined && energy !== null ? (
          <span class={`energy e-${energy > 0.5 ? 'hi' : energy < -0.5 ? 'lo' : 'mid'}`} title={`energy ${energy.toFixed(1)}`}>
            <span class="sr-only">energy {energy > 0.5 ? 'high' : energy < -0.5 ? 'low' : 'middle'}</span>
          </span>
        ) : null}
      </div>
      <div class="guest-meta">
        {AGE_LABEL[g.age_bracket ?? ''] ?? '?'} · {g.gender === 'woman' ? 'W' : g.gender === 'man' ? 'M' : g.gender === 'non_binary' ? 'NB' : '–'}
        {g.table_pref === 'women_only' ? <> · <span title="asked for women-only tables">♀ only</span></> : null}
        {' · '}{g.languages.slice(0, 3).join(', ')}
      </div>
      {editable ? (
        <label class="guest-move">
          <span class="sr-only">move {g.display_name ?? 'guest'} to</span>
          <select class="input select input-xs" value={here} onChange={(e) => onMove(e.currentTarget.value)}>
            <option value={UNSEATED}>not seated</option>
            {pods.map((p) => <option key={p.key} value={p.key}>{p.label || 'table'}</option>)}
          </select>
        </label>
      ) : null}
    </li>
  );
}

function Column({ title, sub, chips, guests, pods, colKey, editable, onDrop, onMove, children }: {
  title: preact.ComponentChildren; sub?: preact.ComponentChildren; chips?: preact.ComponentChildren; guests: RosterGuestDTO[]; pods: LocalPod[];
  colKey: string; editable: boolean; onDrop: (bookingId: string) => void; onMove: (bookingId: string, to: string) => void; children?: preact.ComponentChildren;
}) {
  const [over, setOver] = useState(false);
  return (
    <section
      class={`pod-col${over ? ' is-over' : ''}${colKey === UNSEATED ? ' is-unseated' : ''}`}
      aria-label={typeof title === 'string' ? title : undefined}
      onDragOver={(e) => { if (editable) { e.preventDefault(); setOver(true); } }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const id = e.dataTransfer?.getData('text/plain');
        if (id && editable) onDrop(id);
      }}
    >
      <header class="pod-col-h">
        <div class="pod-col-title">{title}</div>
        {sub ? <div class="pod-col-sub">{sub}</div> : null}
        {chips ? <div class="pod-chips">{chips}</div> : null}
      </header>
      {children}
      <ul class="pod-guests">
        {guests.map((g) => <GuestCard key={g.booking_id} g={g} pods={pods} here={colKey} editable={editable} onMove={(to) => onMove(g.booking_id, to)} />)}
        {!guests.length ? <li class="pod-empty">{editable ? 'drop people here' : 'nobody'}</li> : null}
      </ul>
    </section>
  );
}

export function PodBoard({ eventId }: { eventId: string }) {
  const q = useQuery(`pods/${eventId}`, () => api().pods.get(eventId));
  if (!q.data) return q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : <Skeleton rows={10} />;
  return <Board key={`${q.data.layout?.version ?? 0}-${q.data.layout?.status ?? 'none'}`} board={q.data} />;
}

function Board({ board }: { board: PodsBoardDTO }) {
  const now = useMinuteTick();
  const ev = board.event;
  const venues = useVenues(ev.city_slug);
  const [pods, setPods] = useState<LocalPod[]>(() => fromBoard(board));
  const [dirty, setDirty] = useState(false);
  const [dialog, setDialog] = useState<null | 'finalize' | 'unfinalize' | 'draft' | { edit: string }>(null);
  const [notify, setNotify] = useState(true);
  const final = board.layout?.status === 'final';
  const editable = can('pods.write') && !final && ev.status === 'published';
  const guests = board.guests.filter((g) => g.status === 'confirmed');
  const byId = useMemo(() => new Map(guests.map((g) => [g.booking_id, g])), [guests]);
  const seated = new Set(pods.flatMap((p) => p.members));
  const unseated = guests.filter((g) => !seated.has(g.booking_id));

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (dirty) e.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const update = (fn: (p: LocalPod[]) => LocalPod[]) => {
    setPods(fn);
    setDirty(true);
  };
  const move = (bookingId: string, to: string) =>
    update((ps) => ps.map((p) => {
      const without = p.members.filter((m) => m !== bookingId);
      return p.key === to ? { ...p, members: [...without, bookingId] } : { ...p, members: without };
    }));
  const addPod = () => update((ps) => [...ps, { key: newKey(), label: `table ${ps.length + 1}`, table_label: '', venue_id: null, meet_note: '', internal_note: '', members: [] }]);
  const removePod = (key: string) => update((ps) => ps.filter((p) => p.key !== key));

  const autoDraft = () => {
    const r = draftPods(guests.map(toPodGuest), { podSize: ev.pod_size, seed: Date.parse(ev.starts_at) % 100_000 });
    update((ps) => r.pods.map((members, i) => {
      const keep = ps[i];
      return keep ? { ...keep, members } : { key: newKey(), label: `table ${i + 1}`, table_label: '', venue_id: null, meet_note: '', internal_note: '', members };
    }));
    setDialog(null);
    toast(`drafted ${r.pods.length} table${r.pods.length === 1 ? '' : 's'} — check them, then save`, 'info');
  };

  const apply = (b: PodsBoardDTO) => {
    setQueryData(`pods/${ev.id}`, b);
    setDirty(false);
  };
  const opts = { invalidates: [`events/${ev.id}`, 'events', 'dashboard', `events/${ev.id}/roster`], onError: toastError };
  const save = useMutation(
    () => api().pods.save(ev.id, board.layout?.version ?? 0, pods.map((p) => ({
      id: p.id, label: p.label.trim() || 'table', table_label: p.table_label.trim() || null, venue_id: p.venue_id,
      meet_note: p.meet_note.trim() || null, internal_note: p.internal_note.trim() || null, members: p.members,
    }))),
    { ...opts, onSuccess: (b) => { apply(b); toast('pods saved (draft)'); } },
  );
  const finalize = useMutation(
    (force: boolean) => api().pods.finalize(ev.id, board.layout!.version, force, notify),
    { ...opts, onSuccess: (b) => { apply(b); setDialog(null); toast('pods are final'); } },
  );
  const unfinalize = useMutation(() => api().pods.unfinalize(ev.id), { ...opts, onSuccess: (b) => { apply(b); setDialog(null); toast('unlocked — pods are a draft again'); } });

  const editing = typeof dialog === 'object' && dialog ? pods.find((p) => p.key === dialog.edit) : undefined;
  const venueName = (id: string | null) => venues.data?.find((v) => v.id === id)?.name ?? null;
  const reveal = ev.venue_reveal_at ? Date.parse(ev.venue_reveal_at) - now : null;

  return (
    <>
      <PageHeader
        back={{ href: '#/pods', label: 'pods' }}
        title={`pods: ${ev.title}`}
        sub={<>{dayTime(ev.starts_at)} · {guests.length} guests · tables of {ev.pod_size}{ev.women_only ? ' · women only' : ''} · venue drops {rel(ev.venue_reveal_at, now)} · {board.layout ? <StatusPill status={board.layout.status} /> : <Pill>not started</Pill>}</>}
        actions={
          <>
            <a class="btn btn-ghost" href={href(`/events/${ev.id}`, { tab: 'guests' })}>guest list</a>
            {editable ? <Button icon="sparkle" onClick={() => (pods.some((p) => p.members.length) ? setDialog('draft') : autoDraft())} disabled={!guests.length}>auto-draft</Button> : null}
            {editable ? <Button icon="plus" onClick={addPod}>table</Button> : null}
            {editable ? <Button busy={save.pending} disabled={!dirty} onClick={() => void save.run(undefined)}>save draft</Button> : null}
            {editable && board.layout ? <Button variant="primary" disabled={dirty || !pods.length} title={dirty ? 'save first' : undefined} onClick={() => setDialog('finalize')}>finalise</Button> : null}
            {final && can('pods.write') ? <Button onClick={() => setDialog('unfinalize')} icon="unlock">unlock</Button> : null}
          </>
        }
      />
      {final ? <Notice tone="ok" title="final">locked {board.layout?.finalized_at ? dayTime(board.layout.finalized_at) : ''}{board.layout?.finalized_by_email ? ` by ${board.layout.finalized_by_email}` : ''}. guests see their table and venue when the venue drops.</Notice> : null}
      {!final && reveal !== null && reveal < 24 * 3_600_000 && reveal > 0 && guests.length ? <Notice tone={reveal < 2 * 3_600_000 ? 'bad' : 'warn'} title={`venue drops ${rel(ev.venue_reveal_at, now)}`}>finalise before then, or guests won't get their venue.</Notice> : null}
      {dirty ? <p class="hint board-dirty" role="status">unsaved changes</p> : null}
      {save.error ? <p class="field-error">{errorText(save.error)}</p> : null}

      {!guests.length ? (
        <EmptyState title="no confirmed guests yet">pods are arranged once people have booked.</EmptyState>
      ) : (
        <div class="board" role="region" aria-label="pod board">
          <Column title={`not seated (${unseated.length})`} guests={unseated} pods={pods} colKey={UNSEATED} editable={editable} onDrop={(id) => move(id, UNSEATED)} onMove={move} />
          {pods.map((p) => {
            const members = p.members.map((m) => byId.get(m)).filter((g): g is RosterGuestDTO => Boolean(g));
            const health = podHealth(members.map(toPodGuest), { podSize: ev.pod_size });
            return (
              <Column
                key={p.key}
                colKey={p.key}
                title={<>{p.label || 'table'} <span class="muted">({members.length})</span></>}
                sub={<>{p.table_label ? `${p.table_label} · ` : ''}{venueName(p.venue_id) ?? (ev.venue?.name ? `${ev.venue.name} (event venue)` : 'no venue yet')}</>}
                chips={
                  <>
                    {health.commonLanguages.length ? <Pill tone="ok" icon={false}>{health.commonLanguages.slice(0, 2).join(' · ')}</Pill> : null}
                    {health.warnings.map((w) => <Pill key={w.code} tone={w.code === 'no_common_language' || w.code === 'women_only' ? 'bad' : 'warn'}>{w.text}</Pill>)}
                  </>
                }
                guests={members}
                pods={pods}
                editable={editable}
                onDrop={(id) => move(id, p.key)}
                onMove={move}
              >
                {editable ? (
                  <div class="pod-col-tools">
                    <Button size="sm" variant="ghost" icon="edit" onClick={() => setDialog({ edit: p.key })}>details</Button>
                    {!members.length ? <Button size="sm" variant="ghost" icon="trash" onClick={() => removePod(p.key)} aria-label={`remove ${p.label}`} /> : null}
                  </div>
                ) : null}
              </Column>
            );
          })}
        </div>
      )}

      <ConfirmDialog open={dialog === 'draft'} onClose={() => setDialog(null)} onConfirm={autoDraft} title="redo the tables?" confirmLabel="auto-draft">
        <p>auto-draft replaces who sits where (table names, venues and notes stay). nothing is saved until you press save.</p>
      </ConfirmDialog>
      <Modal
        open={dialog === 'finalize'}
        onClose={() => setDialog(null)}
        title="finalise pods?"
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDialog(null)}>not yet</Button>
            <Button variant="primary" busy={finalize.pending} onClick={() => void finalize.run(unseated.length > 0)}>{unseated.length ? `finalise (${unseated.length} not seated)` : 'finalise'}</Button>
          </>
        }
      >
        <p>{pods.length} tables, {guests.length - unseated.length} people seated. guests see their table name and venue when the venue drops ({dayTime(ev.venue_reveal_at)}).</p>
        {unseated.length ? <Notice tone="warn">{unseated.length} {unseated.length === 1 ? 'person isn\'t' : 'people aren\'t'} at a table. they'll get the event venue instead.</Notice> : null}
        {pods.some((p) => !p.venue_id) && !ev.venue ? <Notice tone="warn">some tables have no venue and the event has none either.</Notice> : null}
        <Checkbox label="tell guests their table is set" checked={notify} onChange={setNotify} />
        {finalize.error ? <p class="field-error">{errorText(finalize.error)}</p> : null}
      </Modal>
      <ConfirmDialog open={dialog === 'unfinalize'} onClose={() => setDialog(null)} onConfirm={() => void unfinalize.run(undefined)} busy={unfinalize.pending} title="unlock pods?" confirmLabel="unlock">
        <p>they go back to draft. if the venue has already dropped, guests keep seeing the old table until you finalise again.</p>
      </ConfirmDialog>
      <Modal
        open={Boolean(editing)}
        onClose={() => setDialog(null)}
        title={`table details: ${editing?.label ?? ''}`}
        footer={<Button variant="primary" onClick={() => setDialog(null)}>done</Button>}
      >
        {editing ? (
          <>
            <TextField label="name (hq only)" value={editing.label} maxLength={40} onValue={(x) => update((ps) => ps.map((p) => (p.key === editing.key ? { ...p, label: x } : p)))} />
            <TextField label="table name guests see" optional value={editing.table_label} maxLength={40} placeholder="the corner booth" onValue={(x) => update((ps) => ps.map((p) => (p.key === editing.key ? { ...p, table_label: x } : p)))} />
            <label class="field">
              <span>venue</span>
              <select class="input select" value={editing.venue_id ?? ''} onChange={(e) => { const x = e.currentTarget.value || null; update((ps) => ps.map((p) => (p.key === editing.key ? { ...p, venue_id: x } : p))); }}>
                <option value="">{ev.venue ? `the event's venue (${ev.venue.name})` : 'none'}</option>
                {(venues.data ?? []).map((v) => <option key={v.id} value={v.id}>{v.name}{v.area ? ` · ${v.area}` : ''}</option>)}
              </select>
            </label>
            <TextField label="where to meet (guests see it)" optional value={editing.meet_note} maxLength={240} placeholder="ask for the whoShowz table at the bar" onValue={(x) => update((ps) => ps.map((p) => (p.key === editing.key ? { ...p, meet_note: x } : p)))} />
            <TextField label="note for hq" optional value={editing.internal_note} maxLength={500} onValue={(x) => update((ps) => ps.map((p) => (p.key === editing.key ? { ...p, internal_note: x } : p)))} />
          </>
        ) : null}
      </Modal>
    </>
  );
}
