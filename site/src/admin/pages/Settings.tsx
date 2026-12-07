/** Staff and roles, platform settings, cities, integrations and the audit log. */
import { useState } from 'preact/hooks';
import { CityBody, type AuditDTO, type CityRowDTO, type StaffDTO } from '@shared/admin-contract.ts';
import { PERMISSIONS, PERMISSION_INFO, ROLES, ROLE_INFO, ROLE_PERMISSIONS, type Role } from '@shared/admin-perms.ts';
import { CITY_SLUG_RE } from '@shared/rules.ts';
import { SETTINGS, checkSetting, type SettingDef } from '@shared/settings.ts';
import { dayTime, errorText, num, rel, words } from '../format.ts';
import { useMutation, usePaged, useQuery } from '../query.ts';
import { queryOf, route, setQuery } from '../router.ts';
import { api, can, me } from '../session.ts';
import { Button, Card, EmptyState, ErrorState, Facts, Notice, PageHeader, Pill, Skeleton, StatusPill, toast, toastError } from '../ui/core.tsx';
import { FilterSelect, FormGrid, MoneyField, NumberField, SearchInput, SelectField, TextField, Toggle, useForm, zodErrors } from '../ui/form.tsx';
import { ConfirmDialog, Drawer, Menu, Modal, Tabs } from '../ui/overlay.tsx';
import { DataTable } from '../ui/table.tsx';

/* ------------------------------------------------------------------ staff */

function Staff() {
  const q = useQuery('staff', () => api().staff.list());
  const [invite, setInvite] = useState(false);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('ops');
  const [edit, setEdit] = useState<StaffDTO | null>(null);
  const [confirm, setConfirm] = useState<null | { kind: 'remove' | 'mfa'; s: StaffDTO }>(null);
  const myId = me.value?.staff.userId;
  const iAmOwner = me.value?.staff.role === 'owner';
  const roleOptions = ROLES.filter((r) => r !== 'owner' || iAmOwner).map((r) => ({ value: r, label: `${r} — ${ROLE_INFO[r].blurb}` }));

  const inv = useMutation(() => api().staff.invite(email.trim().toLowerCase(), role), {
    invalidates: ['staff'],
    onSuccess: () => { setInvite(false); setEmail(''); toast('invited — they sign in at /admin/ with an email code'); },
  });
  const save = useMutation((s: StaffDTO) => api().staff.update(s.user_id, s.role, s.status), {
    invalidates: ['staff'], onSuccess: () => { setEdit(null); toast('saved'); }, onError: toastError,
  });
  const remove = useMutation((s: StaffDTO) => api().staff.remove(s.user_id), {
    invalidates: ['staff'], onSuccess: () => { setConfirm(null); toast('removed from hq'); }, onError: toastError,
  });
  const mfa = useMutation((s: StaffDTO) => api().staff.resetMfa(s.user_id), {
    onSuccess: () => { setConfirm(null); toast('authenticator reset — they set up a new one at next sign-in'); }, onError: toastError,
  });
  const locked = (s: StaffDTO) => s.user_id === myId || (s.role === 'owner' && !iAmOwner);

  return (
    <>
      <DataTable
        label="staff"
        rows={q.data}
        rowKey={(s) => s.user_id}
        loading={q.loading}
        error={q.error}
        onRetry={() => void q.refetch()}
        toolbar={<Button size="sm" variant="primary" icon="plus" onClick={() => setInvite(true)}>invite</Button>}
        columns={[
          { key: 'who', label: 'person', fixed: true, sort: (s) => s.email, render: (s) => <span class="cell-main"><span class="cell-title">{s.display_name ?? s.email}{s.user_id === myId ? ' (you)' : ''}</span><span class="cell-sub">{s.email}</span></span> },
          { key: 'role', label: 'role', sort: (s) => ROLES.indexOf(s.role), render: (s) => <Pill tone={s.role === 'owner' ? 'brand' : 'neutral'} icon="shield">{s.role}</Pill> },
          { key: 'status', label: 'status', render: (s) => <StatusPill status={s.status} /> },
          { key: 'seen', label: 'last active', sort: (s) => s.last_seen_at, render: (s) => (s.last_seen_at ? rel(s.last_seen_at) : 'never') },
          { key: 'by', label: 'added by', render: (s) => s.created_by_email ?? '—', hidden: true },
          {
            key: 'actions', label: '', align: 'right', fixed: true,
            render: (s) => (locked(s) ? null : (
              <Menu
                label={`actions for ${s.email}`}
                items={[
                  { label: 'change role or status…', icon: 'edit', onSelect: () => setEdit({ ...s }) },
                  { label: 'reset authenticator…', icon: 'refresh', onSelect: () => setConfirm({ kind: 'mfa', s }) },
                  { label: 'remove from hq…', icon: 'trash', danger: true, onSelect: () => setConfirm({ kind: 'remove', s }) },
                ]}
              />
            )),
          },
        ]}
      />
      <Modal
        open={invite}
        onClose={() => setInvite(false)}
        title="invite to hq"
        footer={<><Button variant="ghost" onClick={() => setInvite(false)}>cancel</Button><Button variant="primary" busy={inv.pending} disabled={!/^\S+@\S+\.\S+$/.test(email.trim())} onClick={() => void inv.run(undefined)}>invite</Button></>}
      >
        <p class="muted">they sign in at <code>/admin/</code> with an email code, then set up an authenticator app. an account is created for the email if there isn't one.</p>
        <TextField label="email" type="email" value={email} onValue={setEmail} autoComplete="off" />
        <SelectField label="role" value={role} onValue={setRole} options={roleOptions} />
        {inv.error ? <p class="field-error">{errorText(inv.error)}</p> : null}
      </Modal>
      <Modal
        open={Boolean(edit)}
        onClose={() => setEdit(null)}
        title={`access for ${edit?.email ?? ''}`}
        size="sm"
        footer={<><Button variant="ghost" onClick={() => setEdit(null)}>cancel</Button><Button variant="primary" busy={save.pending} onClick={() => edit && void save.run(edit)}>save</Button></>}
      >
        {edit ? (
          <>
            <SelectField label="role" value={edit.role} onValue={(r) => setEdit({ ...edit, role: r })} options={roleOptions} />
            <Toggle label="active" checked={edit.status === 'active'} onChange={(x) => setEdit({ ...edit, status: x ? 'active' : 'suspended' })} hint="paused staff can sign in but can't do anything" />
          </>
        ) : null}
      </Modal>
      <ConfirmDialog
        open={confirm?.kind === 'remove'}
        onClose={() => setConfirm(null)}
        onConfirm={() => confirm && void remove.run(confirm.s)}
        busy={remove.pending}
        danger
        title="remove from hq?"
        confirmLabel="remove"
      >
        <p>{confirm?.s.email} loses hq access straight away. their account (and any bookings) stay.</p>
      </ConfirmDialog>
      <ConfirmDialog
        open={confirm?.kind === 'mfa'}
        onClose={() => setConfirm(null)}
        onConfirm={() => confirm && void mfa.run(confirm.s)}
        busy={mfa.pending}
        title="reset their authenticator?"
        confirmLabel="reset"
      >
        <p>for a lost or new phone. they'll scan a new QR code at their next sign-in. check it's really them first.</p>
      </ConfirmDialog>
    </>
  );
}

function Roles() {
  return (
    <div class="dt-card">
      <div class="dt-scroll">
        <table class="dt matrix" aria-label="what each role can do">
          <thead>
            <tr>
              <th scope="col">can…</th>
              {ROLES.map((r) => <th key={r} scope="col" class="is-center" title={ROLE_INFO[r].blurb}>{r}</th>)}
            </tr>
          </thead>
          <tbody>
            {PERMISSIONS.map((p) => (
              <tr key={p}>
                <th scope="row">{PERMISSION_INFO[p]}</th>
                {ROLES.map((r) => (
                  <td key={r} class="is-center">
                    {ROLE_PERMISSIONS[r].includes(p) ? <span class="tick-yes" aria-label="yes">✓</span> : <span class="tick-no" aria-label="no">·</span>}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p class="hint dt-foot">owners and admins can do everything; only owners can add or change other owners. roles are fixed (ask a developer to change one).</p>
    </div>
  );
}

/* ------------------------------------------------------------------ platform settings */

function SettingInput({ k, def, value, onValue, error, disabled }: { k: string; def: SettingDef; value: unknown; onValue: (v: unknown) => void; error?: string; disabled: boolean }) {
  switch (def.kind) {
    case 'boolean':
      return <Toggle label={def.label} checked={value === true} onChange={onValue} hint={def.help} disabled={disabled} />;
    case 'paise':
      return <MoneyField label={def.label} paise={typeof value === 'number' ? value : null} onPaise={onValue} hint={def.help} error={error} />;
    case 'int':
    case 'hours':
      return <NumberField label={def.label} value={typeof value === 'number' ? value : null} onValue={onValue} min={def.min} max={def.max} suffix={def.kind === 'hours' ? 'hrs' : undefined} hint={def.help} error={error} />;
    case 'time':
      return <TextField label={def.label} type="time" value={typeof value === 'string' ? value : ''} onValue={onValue} hint={def.help} error={error} />;
    default:
      return <TextField label={def.label} type={def.kind === 'email' ? 'email' : 'text'} value={typeof value === 'string' ? value : ''} onValue={(x) => onValue(x.trim() === '' ? null : x)} hint={def.help} error={error} placeholder={k === 'support.whatsapp' ? '+91…' : undefined} />;
  }
}

function Platform() {
  const q = useQuery('settings', () => api().settings.get());
  if (!q.data) return q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : <Skeleton rows={8} />;
  return <PlatformForm key={JSON.stringify(Object.values(q.data).map((x) => x.updated_at))} data={q.data} />;
}

function PlatformForm({ data }: { data: Record<string, { value: unknown; updated_at: string; updated_by: string | null }> }) {
  const keys = Object.keys(SETTINGS) as (keyof typeof SETTINGS)[];
  const f = useForm<Record<string, unknown>>(Object.fromEntries(keys.map((k) => [k, data[k]?.value ?? SETTINGS[k].default])));
  const editable = can('settings.write');
  const save = useMutation(
    async () => {
      const values = Object.fromEntries(f.changed.map((k) => [k, f.values[k as string]]));
      const errs = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, checkSetting(k, v)]).filter(([, e]) => e));
      if (Object.keys(errs).length) {
        f.setErrors(errs as Record<string, string>);
        throw new Error('invalid');
      }
      return api().settings.update(values);
    },
    { invalidates: ['settings', 'dashboard'], onSuccess: () => toast('settings saved') },
  );
  const groups = [...new Set(keys.map((k) => SETTINGS[k].group))];
  return (
    <form onSubmit={(e) => { e.preventDefault(); void save.run(undefined); }}>
      {f.values['booking.enabled'] === false ? <Notice tone="bad" title="booking is paused">nobody can take a new seat anywhere on the site.</Notice> : null}
      {groups.map((g) => (
        <Card key={g} title={g}>
          <FormGrid>
            {keys.filter((k) => SETTINGS[k].group === g).map((k) => (
              <div key={k}>
                <SettingInput k={k} def={SETTINGS[k]} value={f.values[k]} onValue={(v) => f.set(k, v)} error={f.errors[k]} disabled={!editable} />
                {data[k]?.updated_by ? <p class="hint">changed {rel(data[k]!.updated_at)} by {data[k]!.updated_by}</p> : null}
              </div>
            ))}
          </FormGrid>
        </Card>
      ))}
      {save.error && (save.error as Error).message !== 'invalid' ? <p class="field-error">{errorText(save.error)}</p> : null}
      {editable ? (
        <div class="sticky-bar">
          <span class="sticky-note">{f.dirty ? `${f.changed.length} unsaved` : 'no changes'}</span>
          <Button variant="ghost" disabled={!f.dirty} onClick={() => f.reset()}>undo</Button>
          <Button type="submit" variant="primary" busy={save.pending} disabled={!f.dirty}>save settings</Button>
        </div>
      ) : <p class="hint">your role can see these but not change them.</p>}
    </form>
  );
}

/* ------------------------------------------------------------------ cities */

function CityDrawer({ row, onClose }: { row: CityRowDTO | null; onClose: () => void }) {
  const f = useForm({ slug: row?.slug ?? '', name: row?.name ?? '', status: row?.status ?? 'waitlist', sort: row?.sort ?? 100 });
  const v = f.values;
  const [del, setDel] = useState(false);
  const editable = can('settings.write');
  const save = useMutation(
    async () => {
      if (!row && !CITY_SLUG_RE.test(v.slug)) { f.setErrors({ slug: 'lowercase letters, digits and - (2–40)' }); throw new Error('invalid'); }
      const body = { name: v.name.trim(), status: v.status, sort: v.sort, expected_updated_at: row?.updated_at ?? null };
      const p = CityBody.safeParse(body);
      if (!p.success) { f.setErrors(zodErrors(p.error)); throw new Error('invalid'); }
      return api().cities.save(row?.slug ?? v.slug, body);
    },
    { invalidates: ['cities'], onSuccess: () => { toast('saved'); onClose(); } },
  );
  const remove = useMutation(() => api().cities.remove(row!.slug), { invalidates: ['cities'], onSuccess: () => { toast('deleted'); onClose(); }, onError: toastError });
  return (
    <Drawer
      open
      onClose={onClose}
      title={row ? row.name : 'new city'}
      sub={row ? `${num(row.people)} people · ${num(row.events)} events · ${num(row.venues)} venues` : 'a place people can pick in the quiz'}
      footer={editable ? (
        <>
          {row && !row.people && !row.events && !row.venues ? <Button variant="quiet-danger" icon="trash" onClick={() => setDel(true)}>delete</Button> : null}
          <span class="grow" />
          <Button variant="ghost" onClick={onClose}>close</Button>
          <Button variant="primary" busy={save.pending} disabled={Boolean(row) && !f.dirty} onClick={() => void save.run(undefined)}>{row ? 'save' : 'add city'}</Button>
        </>
      ) : null}
    >
      <fieldset disabled={!editable}>
        {save.error && (save.error as Error).message !== 'invalid' ? <p class="field-error">{errorText(save.error)}</p> : null}
        {!row ? <TextField label="key" required value={v.slug} onValue={(x) => f.set('slug', x.toLowerCase())} error={f.errors.slug} placeholder="mumbai" hint="can't change later" /> : null}
        <TextField label="name" required value={v.name} onValue={(x) => f.set('name', x)} error={f.errors.name} maxLength={60} />
        <SelectField
          label="status"
          value={v.status}
          onValue={(x) => f.set('status', x)}
          hint="live: events run here · next: coming soon · waitlist: people can sign up to hear when it launches"
          options={[{ value: 'live', label: 'live' }, { value: 'next', label: 'next' }, { value: 'waitlist', label: 'waitlist' }]}
        />
        <NumberField label="order" min={0} max={32000} value={v.sort} onValue={(x) => f.set('sort', x ?? 100)} />
        {row && row.status !== 'live' && v.status === 'live' ? <Notice tone="info">going live? announce it to the {num(row.people)} people waiting from messages.</Notice> : null}
      </fieldset>
      <ConfirmDialog open={del} onClose={() => setDel(false)} onConfirm={() => void remove.run(undefined)} busy={remove.pending} danger title="delete this city?" confirmLabel="delete" />
    </Drawer>
  );
}

function Cities() {
  const q = useQuery('cities', () => api().cities.list());
  const [open, setOpen] = useState<CityRowDTO | 'new' | null>(null);
  return (
    <>
      <DataTable
        label="cities"
        rows={q.data}
        rowKey={(c) => c.slug}
        onRowClick={(c) => setOpen(c)}
        loading={q.loading}
        error={q.error}
        onRetry={() => void q.refetch()}
        toolbar={can('settings.write') ? <Button size="sm" variant="primary" icon="plus" onClick={() => setOpen('new')}>new city</Button> : null}
        columns={[
          { key: 'name', label: 'city', fixed: true, sort: (c) => c.sort, render: (c) => <span class="cell-main"><span class="cell-title">{c.name}</span><span class="cell-sub">{c.slug}</span></span> },
          { key: 'status', label: 'status', sort: (c) => c.status, render: (c) => <StatusPill status={c.status} /> },
          { key: 'people', label: 'people', align: 'right', sort: (c) => c.people, render: (c) => num(c.people) },
          { key: 'events', label: 'events', align: 'right', sort: (c) => c.events, render: (c) => num(c.events) },
          { key: 'venues', label: 'venues', align: 'right', sort: (c) => c.venues, render: (c) => num(c.venues) },
        ]}
      />
      {open ? <CityDrawer row={open === 'new' ? null : open} onClose={() => setOpen(null)} /> : null}
    </>
  );
}

/* ------------------------------------------------------------------ system */

const INTEGRATIONS: Record<string, { label: string; off: string }> = {
  razorpay: { label: 'Razorpay payments', off: 'RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET not set: booking can\'t take payments' },
  razorpay_webhook: { label: 'Razorpay webhook', off: 'RAZORPAY_WEBHOOK_SECRET not set: payments won\'t confirm' },
  jobs: { label: 'scheduled jobs', off: 'INTERNAL_SECRET not set: refunds, reminders and messages won\'t run' },
  storage: { label: 'image uploads', off: 'storage not available' },
  email: { label: 'email (Resend)', off: 'RESEND_API_KEY not set: no emails go out' },
  email_webhook: { label: 'email receipts', off: "RESEND_WEBHOOK_SECRET not set: bounces and complaints aren't caught" },
  unsubscribe: { label: 'unsubscribe links', off: "UNSUBSCRIBE_SECRET not set: announcements and city launches wait (they can't go out without one)" },
  whatsapp: { label: 'WhatsApp', off: 'WHATSAPP_TOKEN / WHATSAPP_PHONE_NUMBER_ID not set: no WhatsApp messages' },
  whatsapp_webhook: { label: 'WhatsApp receipts', off: "WHATSAPP_APP_SECRET / WHATSAPP_VERIFY_TOKEN not set: STOP replies and read receipts aren't caught" },
};

function System() {
  const q = useQuery('system', () => api().system());
  const s = q.data;
  if (!s) return q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : <Skeleton rows={8} />;
  return (
    <div class="detail-grid">
      <div class="detail-main">
        <Card title="integrations">
          <ul class="checklist">
            {Object.entries(INTEGRATIONS).map(([k, info]) => {
              const on = s.integrations[k as keyof typeof s.integrations];
              return (
                <li key={k} class={on ? 'is-on' : 'is-off'}>
                  <Pill tone={on ? 'ok' : 'warn'}>{on ? 'set up' : 'not set up'}</Pill>
                  <span><b>{info.label}</b>{!on ? <span class="muted"> — {info.off}</span> : null}</span>
                </li>
              );
            })}
          </ul>
          <p class="hint">secrets live in the Supabase dashboard (Edge Functions → secrets); hq only sees whether they're set.</p>
        </Card>
        <Card title="scheduled jobs" pad={false}>
          {s.cron.length ? (
            <table class="dt dt-mini">
              <thead><tr><th scope="col">job</th><th scope="col">every</th><th scope="col">last run</th><th scope="col">failures (24 h)</th></tr></thead>
              <tbody>
                {s.cron.map((c) => (
                  <tr key={c.jobname}>
                    <td>{c.jobname}{!c.active ? <> <Pill>paused</Pill></> : null}</td>
                    <td><code>{c.schedule}</code></td>
                    <td>{c.last_run ? <>{c.last_run.status === 'succeeded' ? <Pill tone="ok">ok</Pill> : <Pill tone="bad" title={c.last_run.message ?? ''}>{c.last_run.status}</Pill>} {rel(c.last_run.start_time)}</> : 'never'}</td>
                    <td class={c.failures_24h ? 'text-bad' : undefined}>{c.failures_24h}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <p class="card-pad muted">pg_cron isn't installed here (it is on the hosted project).</p>}
        </Card>
      </div>
      <Card title="right now" class="detail-side">
        <Facts
          items={[
            ['Razorpay', s.razorpay_mode ? (s.razorpay_mode === 'test' ? <Pill tone="warn">test mode</Pill> : <Pill tone="ok">live</Pill>) : 'not set up'],
            ['last payment webhook', s.last_payment_webhook ? rel(s.last_payment_webhook) : 'never'],
            ['refunds waiting', num(s.refunds.due)],
            ['refunds in progress', num(s.refunds.pending)],
            ['refunds failed', s.refunds.failed ? <a href="#/payments?tab=attention" class="text-bad">{num(s.refunds.failed)}</a> : '0'],
            ['people paying now', num(s.holds_open)],
            ['server time', dayTime(s.database_time)],
          ]}
        />
      </Card>
    </div>
  );
}

/* ------------------------------------------------------------------ audit */

function Diff({ before, after }: { before: unknown; after: unknown }) {
  const b = (before && typeof before === 'object' ? before : {}) as Record<string, unknown>;
  const a = (after && typeof after === 'object' ? after : {}) as Record<string, unknown>;
  const keys = [...new Set([...Object.keys(b), ...Object.keys(a)])].filter((k) => JSON.stringify(b[k]) !== JSON.stringify(a[k]) && k !== 'updated_at');
  if (!keys.length) return <p class="muted">no field changes recorded.</p>;
  const show = (v: unknown) => (v === undefined ? '—' : typeof v === 'string' ? v : JSON.stringify(v));
  return (
    <table class="dt dt-mini diff">
      <thead><tr><th scope="col">field</th><th scope="col">before</th><th scope="col">after</th></tr></thead>
      <tbody>{keys.map((k) => <tr key={k}><th scope="row">{k}</th><td class="diff-old">{show(b[k])}</td><td class="diff-new">{show(a[k])}</td></tr>)}</tbody>
    </table>
  );
}

function Audit() {
  const qp = queryOf(route.value);
  const params = { action: qp.action, entity_type: qp.entity_type, entity_id: qp.entity_id, limit: 50 };
  const page = usePaged<AuditDTO>(`audit?${JSON.stringify(params)}`, (cursor) => api().audit({ ...params, cursor }));
  const [open, setOpen] = useState<AuditDTO | null>(null);
  return (
    <>
      <div class="filterbar" role="search">
        <div class="filterbar-main">
          <SearchInput value={qp.action ?? ''} onValue={(v) => setQuery({ action: v.toLowerCase().replace(/[^a-z_.]/g, '') || null })} placeholder="action, e.g. event. or payment.refund" label="filter by action" />
          <FilterSelect
            label="about"
            value={qp.entity_type ?? ''}
            onValue={(v) => setQuery({ entity_type: v || null, entity_id: null })}
            options={['event', 'booking', 'payment', 'user', 'pods', 'venue', 'format', 'city', 'banner', 'faq', 'settings', 'staff', 'media'].map((x) => ({ value: x, label: x }))}
          />
          {qp.entity_id ? <Pill icon={false}>one {qp.entity_type ?? 'item'} <button type="button" class="link-btn" onClick={() => setQuery({ entity_id: null })}>clear</button></Pill> : null}
        </div>
      </div>
      <DataTable
        label="audit log"
        rows={page.items}
        rowKey={(a) => String(a.id)}
        onRowClick={setOpen}
        loading={page.loading}
        error={page.error}
        onRetry={() => void page.refetch()}
        hasMore={page.hasMore}
        loadingMore={page.loadingMore}
        onLoadMore={() => void page.loadMore()}
        csvName="audit.csv"
        columns={[
          { key: 'at', label: 'when', fixed: true, sort: (a) => a.at, csv: (a) => a.at, render: (a) => <span title={dayTime(a.at)}>{rel(a.at)}</span> },
          { key: 'who', label: 'who', sort: (a) => a.actor_email, render: (a) => a.actor_email ?? 'system' },
          { key: 'action', label: 'action', sort: (a) => a.action, render: (a) => <code>{a.action}</code> },
          { key: 'summary', label: 'what', render: (a) => a.summary ?? words(a.entity_type), csv: (a) => a.summary },
        ]}
        empty={<EmptyState title="nothing logged yet" froggy={false} />}
      />
      <Drawer open={Boolean(open)} onClose={() => setOpen(null)} title={open ? open.action : ''} sub={open ? `${open.actor_email ?? 'system'} · ${dayTime(open.at)}` : null}>
        {open ? (
          <>
            <Facts items={[['about', `${open.entity_type}${open.entity_id ? ` ${open.entity_id}` : ''}`], ['summary', open.summary], ['request', open.request_id]]} />
            <h3 class="drawer-h3">changes</h3>
            <Diff before={open.before} after={open.after} />
          </>
        ) : null}
      </Drawer>
    </>
  );
}

/* ------------------------------------------------------------------ page */

export function Settings() {
  const tabs = [
    can('staff.manage') && { key: 'staff', label: 'staff' },
    { key: 'roles', label: 'roles' },
    { key: 'platform', label: 'platform' },
    { key: 'cities', label: 'cities' },
    { key: 'system', label: 'system' },
    can('audit.read') && { key: 'audit', label: 'audit log' },
  ].filter(Boolean) as Array<{ key: string; label: string }>;
  const asked = queryOf(route.value).tab;
  const tab = tabs.some((t) => t.key === asked) ? asked! : tabs[0]!.key;
  return (
    <>
      <PageHeader title="settings" sub="who can use hq, how the platform behaves, and what's been changed." />
      <Tabs label="settings" active={tab} onChange={(t) => setQuery({ tab: t, action: null, entity_type: null, entity_id: null })} tabs={tabs} />
      <div class="tabpanel" role="tabpanel" aria-labelledby={`tab-${tab}`}>
        {tab === 'staff' ? <Staff /> : null}
        {tab === 'roles' ? <Roles /> : null}
        {tab === 'platform' ? <Platform /> : null}
        {tab === 'cities' ? <Cities /> : null}
        {tab === 'system' ? <System /> : null}
        {tab === 'audit' ? <Audit /> : null}
      </div>
    </>
  );
}

