/** What hq publishes onto the site: categories, banners and FAQs. */
import { useState } from 'preact/hooks';
import {
  BannerCreateBody, BannerPatchBody, FaqCreateBody, FaqPatchBody, FormatBody, type BannerDTO, type FaqDTO, type FormatRowDTO,
} from '@shared/admin-contract.ts';
import { FORMAT_KEY_RE } from '@shared/rules.ts';
import { dayTime, errorText, fieldErrors, num } from '../format.ts';
import { useMutation, useQuery } from '../query.ts';
import { queryOf, route, setQuery } from '../router.ts';
import { api, can } from '../session.ts';
import { Button, EmptyState, ErrorState, PageHeader, Pill, Skeleton, StatusPill, toast, toastError } from '../ui/core.tsx';
import { DateTimeIST, FormGrid, NumberField, SelectField, TextArea, TextField, Toggle, useForm, zodErrors } from '../ui/form.tsx';
import { ConfirmDialog, Drawer, Tabs } from '../ui/overlay.tsx';
import { DataTable } from '../ui/table.tsx';
import { ImageUpload } from '../ui/upload.tsx';
import { cityName, useCities, useFormats } from './common.tsx';

const local = () => Object.assign(new Error('invalid'), { local: true });
const isLocal = (e: unknown) => Boolean((e as { local?: boolean } | null)?.local);

/* ------------------------------------------------------------------ categories */

function FormatDrawer({ row, onClose }: { row: FormatRowDTO | null; onClose: () => void }) {
  const f = useForm({
    key: row?.key ?? '', label: row?.label ?? '', plural: row?.plural ?? '', emoji: row?.emoji ?? '', sort: row?.sort ?? 100,
    cover_url: row?.cover_url ?? null, active: row?.active ?? true,
  });
  const v = f.values;
  const [del, setDel] = useState(false);
  const editable = can('content.write');
  const save = useMutation(
    async () => {
      if (!row && !FORMAT_KEY_RE.test(v.key)) { f.setErrors({ key: 'lowercase letters, digits and _ (2–40)' }); throw local(); }
      const body = {
        label: v.label.trim(), plural: v.plural.trim() || undefined, emoji: v.emoji.trim() || null, sort: v.sort ?? 100,
        cover_url: v.cover_url, active: v.active, expected_updated_at: row?.updated_at ?? null,
      };
      const parsed = FormatBody.safeParse(body);
      if (!parsed.success) { f.setErrors(zodErrors(parsed.error)); throw local(); }
      return api().formats.save(row?.key ?? v.key, body);
    },
    { invalidates: ['formats', 'events'], onSuccess: () => { toast(row ? 'saved' : 'category added'); onClose(); }, onError: (e) => f.setErrors(fieldErrors(e)) },
  );
  const remove = useMutation(() => api().formats.remove(row!.key), { invalidates: ['formats'], onSuccess: () => { toast('deleted'); onClose(); }, onError: toastError });
  return (
    <Drawer
      open
      onClose={onClose}
      title={row ? `${row.emoji ?? ''} ${row.label}`.trim() : 'new category'}
      sub={row ? (row.builtin ? 'built in: can be renamed or hidden, not deleted' : `${num(row.events)} events`) : 'a kind of event (dinner, run club, pottery…)'}
      footer={editable ? (
        <>
          {row && !row.builtin && row.events === 0 ? <Button variant="quiet-danger" icon="trash" onClick={() => setDel(true)}>delete</Button> : null}
          <span class="grow" />
          <Button variant="ghost" onClick={onClose}>close</Button>
          <Button variant="primary" busy={save.pending} disabled={Boolean(row) && !f.dirty} onClick={() => void save.run(undefined)}>{row ? 'save' : 'add'}</Button>
        </>
      ) : null}
    >
      <fieldset disabled={!editable}>
        {save.error && !isLocal(save.error) ? <p class="field-error">{errorText(save.error)}</p> : null}
        {!row ? <TextField label="key" required value={v.key} onValue={(x) => f.set('key', x.toLowerCase())} error={f.errors.key} hint="used in links and filters; can't change later" placeholder="run_club" /> : null}
        <FormGrid>
          <TextField label="name" required value={v.label} onValue={(x) => f.set('label', x)} error={f.errors.label} maxLength={40} placeholder="run club" />
          <TextField label="plural" optional value={v.plural} onValue={(x) => f.set('plural', x)} error={f.errors.plural} maxLength={40} placeholder="run clubs" />
          <TextField label="emoji" optional value={v.emoji} onValue={(x) => f.set('emoji', x)} error={f.errors.emoji} maxLength={16} placeholder="🏃" />
          <NumberField label="order" min={0} max={32000} value={v.sort} onValue={(x) => f.set('sort', x ?? 100)} hint="lower comes first" />
        </FormGrid>
        <Toggle label="shown on the site" checked={v.active} onChange={(x) => f.set('active', x)} hint="hidden categories keep their events but can't be picked for new ones, and leave the filters" />
        <ImageUpload label="default cover" folder="formats" value={v.cover_url} onValue={(x) => f.set('cover_url', x)} hint="used for events in this category that have no cover of their own" />
      </fieldset>
      <ConfirmDialog open={del} onClose={() => setDel(false)} onConfirm={() => void remove.run(undefined)} busy={remove.pending} danger title="delete this category?" confirmLabel="delete">
        <p>no events use it, so nothing else changes.</p>
      </ConfirmDialog>
    </Drawer>
  );
}

function Categories() {
  const q = useFormats();
  const [open, setOpen] = useState<FormatRowDTO | 'new' | null>(null);
  return (
    <>
      <DataTable
        label="categories"
        rows={q.data}
        rowKey={(r) => r.key}
        onRowClick={(r) => setOpen(r)}
        loading={q.loading}
        error={q.error}
        onRetry={() => void q.refetch()}
        toolbar={can('content.write') ? <Button size="sm" variant="primary" icon="plus" onClick={() => setOpen('new')}>new category</Button> : null}
        columns={[
          { key: 'label', label: 'category', fixed: true, sort: (r) => r.sort, render: (r) => <span class="cell-main"><span class="cell-title">{r.emoji} {r.label}</span><span class="cell-sub">{r.key} · {r.plural}</span></span> },
          { key: 'events', label: 'events', align: 'right', sort: (r) => r.events, render: (r) => num(r.events) },
          { key: 'cover', label: 'cover', render: (r) => (r.cover_url ? <img class="thumb" src={r.cover_url} alt="" /> : r.builtin ? <span class="muted">bundled</span> : '—') },
          { key: 'status', label: 'status', render: (r) => <>{r.active ? <Pill tone="ok">shown</Pill> : <Pill>hidden</Pill>} {r.builtin ? <Pill tone="info" icon={false}>built in</Pill> : null}</> },
        ]}
      />
      {open ? <FormatDrawer row={open === 'new' ? null : open} onClose={() => setOpen(null)} /> : null}
    </>
  );
}

/* ------------------------------------------------------------------ banners */

function BannerPreview({ b }: { b: { message: string; link_label: string; link_url: string; tone: string } }) {
  return (
    <div class={`banner-preview tone-${b.tone}`} aria-label="preview">
      <span>{b.message || 'your message'}</span>
      {b.link_url ? <span class="banner-link">{b.link_label || 'see more'} →</span> : null}
    </div>
  );
}

function BannerDrawer({ row, onClose }: { row: BannerDTO | null; onClose: () => void }) {
  const cities = useCities();
  const f = useForm({
    message: row?.message ?? '', link_url: row?.link_url ?? '', link_label: row?.link_label ?? '', tone: row?.tone ?? 'info',
    placement: row?.placement ?? 'all', city_slug: row?.city_slug ?? '', starts_at: row?.starts_at ?? null, ends_at: row?.ends_at ?? null,
    status: row?.status ?? 'draft', sort: row?.sort ?? 100,
  });
  const v = f.values;
  const [del, setDel] = useState(false);
  const editable = can('content.write');
  const data = () => ({
    message: v.message.trim(), link_url: v.link_url.trim() || null, link_label: v.link_label.trim() || null, tone: v.tone, placement: v.placement,
    city_slug: v.city_slug || null, starts_at: v.starts_at, ends_at: v.ends_at, status: v.status, sort: v.sort,
  });
  const save = useMutation(
    async () => {
      const d = data();
      if (!row) {
        const p = BannerCreateBody.safeParse(d);
        if (!p.success) { f.setErrors(zodErrors(p.error)); throw local(); }
        return api().content.createBanner(d);
      }
      const patch = Object.fromEntries(f.changed.map((k) => [k, d[k as keyof typeof d]]));
      const p = BannerPatchBody.safeParse({ patch, expected_updated_at: row.updated_at });
      if (!p.success) { f.setErrors(zodErrors(p.error)); throw local(); }
      return api().content.updateBanner(row.id, patch, row.updated_at);
    },
    { invalidates: ['content'], onSuccess: () => { toast('saved'); onClose(); }, onError: (e) => f.setErrors(fieldErrors(e)) },
  );
  const remove = useMutation(() => api().content.removeBanner(row!.id), { invalidates: ['content'], onSuccess: () => { toast('deleted'); onClose(); }, onError: toastError });
  return (
    <Drawer
      open
      onClose={onClose}
      title={row ? 'banner' : 'new banner'}
      sub="a card in the corner of the landing page and/or events page; visitors can close it"
      footer={editable ? (
        <>
          {row ? <Button variant="quiet-danger" icon="trash" onClick={() => setDel(true)}>delete</Button> : null}
          <span class="grow" />
          <Button variant="ghost" onClick={onClose}>close</Button>
          <Button variant="primary" busy={save.pending} disabled={Boolean(row) && !f.dirty} onClick={() => void save.run(undefined)}>{row ? 'save' : 'add'}</Button>
        </>
      ) : null}
    >
      <BannerPreview b={v} />
      <fieldset disabled={!editable}>
        {save.error && !isLocal(save.error) ? <p class="field-error">{errorText(save.error)}</p> : null}
        <TextField label="message" required value={v.message} onValue={(x) => f.set('message', x)} error={f.errors.message} maxLength={160} />
        <FormGrid>
          <TextField label="link" optional value={v.link_url} onValue={(x) => f.set('link_url', x)} error={f.errors.link_url} placeholder="/events/ or https://…" />
          <TextField label="link text" optional value={v.link_label} onValue={(x) => f.set('link_label', x)} error={f.errors.link_label} maxLength={40} placeholder="see tables" />
          <SelectField label="style" value={v.tone} onValue={(x) => f.set('tone', x)} options={[{ value: 'info', label: 'info (blue)' }, { value: 'promo', label: 'promo (neon)' }, { value: 'alert', label: 'alert (red)' }]} />
          <SelectField label="where" value={v.placement} onValue={(x) => f.set('placement', x)} options={[{ value: 'all', label: 'landing + events' }, { value: 'landing', label: 'landing page' }, { value: 'events', label: 'events page' }]} />
          <SelectField label="city" value={v.city_slug} onValue={(x) => f.set('city_slug', x)} placeholder="every city" options={(cities.data ?? []).map((c) => ({ value: c.slug, label: c.name }))} />
          <NumberField label="order" min={0} max={32000} value={v.sort} onValue={(x) => f.set('sort', x ?? 100)} />
          <DateTimeIST label="from" optional value={v.starts_at} onValue={(x) => f.set('starts_at', x)} error={f.errors.starts_at} />
          <DateTimeIST label="until" optional value={v.ends_at} onValue={(x) => f.set('ends_at', x)} error={f.errors.ends_at} />
        </FormGrid>
        <Toggle label="published" checked={v.status === 'published'} onChange={(x) => f.set('status', x ? 'published' : 'draft')} hint="shows on the site within a minute" />
      </fieldset>
      <ConfirmDialog open={del} onClose={() => setDel(false)} onConfirm={() => void remove.run(undefined)} busy={remove.pending} danger title="delete this banner?" confirmLabel="delete" />
    </Drawer>
  );
}

function bannerState(b: BannerDTO, now: number): { tone: 'ok' | 'neutral' | 'warn'; text: string } {
  if (b.status !== 'published') return { tone: 'neutral', text: 'draft' };
  if (b.starts_at && Date.parse(b.starts_at) > now) return { tone: 'warn', text: `from ${dayTime(b.starts_at)}` };
  if (b.ends_at && Date.parse(b.ends_at) <= now) return { tone: 'neutral', text: 'ended' };
  return { tone: 'ok', text: b.ends_at ? `live until ${dayTime(b.ends_at)}` : 'live' };
}

function Banners({ rows, loading, error, retry }: { rows: BannerDTO[] | undefined; loading: boolean; error: unknown; retry: () => void }) {
  const cities = useCities();
  const [open, setOpen] = useState<BannerDTO | 'new' | null>(null);
  const now = Date.now();
  return (
    <>
      <DataTable
        label="banners"
        rows={rows}
        rowKey={(b) => b.id}
        onRowClick={(b) => setOpen(b)}
        loading={loading}
        error={error}
        onRetry={retry}
        toolbar={can('content.write') ? <Button size="sm" variant="primary" icon="plus" onClick={() => setOpen('new')}>new banner</Button> : null}
        columns={[
          { key: 'message', label: 'message', fixed: true, render: (b) => <span class="cell-main"><span class="cell-title">{b.message}</span><span class="cell-sub">{b.link_url ?? ''}</span></span> },
          { key: 'where', label: 'where', render: (b) => `${b.placement === 'all' ? 'landing + events' : b.placement} · ${b.city_slug ? cityName(b.city_slug, cities.data) : 'all cities'}` },
          { key: 'tone', label: 'style', render: (b) => b.tone },
          { key: 'state', label: 'status', render: (b) => { const s = bannerState(b, now); return <Pill tone={s.tone}>{s.text}</Pill>; } },
        ]}
        empty={<EmptyState title="no banners">use one for a city launch, a sale or a heads-up.</EmptyState>}
      />
      {open ? <BannerDrawer row={open === 'new' ? null : open} onClose={() => setOpen(null)} /> : null}
    </>
  );
}

/* ------------------------------------------------------------------ faqs */

function FaqDrawer({ row, onClose }: { row: FaqDTO | null; onClose: () => void }) {
  const f = useForm({ question: row?.question ?? '', answer: row?.answer ?? '', placement: row?.placement ?? 'both', status: row?.status ?? 'draft', sort: row?.sort ?? 1000 });
  const v = f.values;
  const [del, setDel] = useState(false);
  const editable = can('content.write');
  const save = useMutation(
    async () => {
      const d = { question: v.question.trim(), answer: v.answer.trim(), placement: v.placement, status: v.status, sort: v.sort };
      if (!row) {
        const p = FaqCreateBody.safeParse(d);
        if (!p.success) { f.setErrors(zodErrors(p.error)); throw local(); }
        return api().content.createFaq(d);
      }
      const patch = Object.fromEntries(f.changed.map((k) => [k, d[k as keyof typeof d]]));
      const p = FaqPatchBody.safeParse({ patch, expected_updated_at: row.updated_at });
      if (!p.success) { f.setErrors(zodErrors(p.error)); throw local(); }
      return api().content.updateFaq(row.id, patch, row.updated_at);
    },
    { invalidates: ['content'], onSuccess: () => { toast('saved'); onClose(); }, onError: (e) => f.setErrors(fieldErrors(e)) },
  );
  const remove = useMutation(() => api().content.removeFaq(row!.id), { invalidates: ['content'], onSuccess: () => { toast('deleted'); onClose(); }, onError: toastError });
  return (
    <Drawer
      open
      onClose={onClose}
      title={row ? 'question' : 'new question'}
      footer={editable ? (
        <>
          {row ? <Button variant="quiet-danger" icon="trash" onClick={() => setDel(true)}>delete</Button> : null}
          <span class="grow" />
          <Button variant="ghost" onClick={onClose}>close</Button>
          <Button variant="primary" busy={save.pending} disabled={Boolean(row) && !f.dirty} onClick={() => void save.run(undefined)}>{row ? 'save' : 'add'}</Button>
        </>
      ) : null}
    >
      <fieldset disabled={!editable}>
        {save.error && !isLocal(save.error) ? <p class="field-error">{errorText(save.error)}</p> : null}
        <TextField label="question" required value={v.question} onValue={(x) => f.set('question', x)} error={f.errors.question} maxLength={200} />
        <TextArea label="answer" required value={v.answer} onValue={(x) => f.set('answer', x)} error={f.errors.answer} maxLength={2000} rows={6} hint={<>plain text. **bold** and [links](https://…) work.</>} />
        <FormGrid>
          <SelectField label="where" value={v.placement} onValue={(x) => f.set('placement', x)} options={[{ value: 'both', label: 'landing + events' }, { value: 'landing', label: 'landing page' }, { value: 'events', label: 'events page' }]} />
          <Toggle label="published" checked={v.status === 'published'} onChange={(x) => f.set('status', x ? 'published' : 'draft')} />
        </FormGrid>
      </fieldset>
      <ConfirmDialog open={del} onClose={() => setDel(false)} onConfirm={() => void remove.run(undefined)} busy={remove.pending} danger title="delete this question?" confirmLabel="delete" />
    </Drawer>
  );
}

function Faqs({ rows, loading, error, retry }: { rows: FaqDTO[] | undefined; loading: boolean; error: unknown; retry: () => void }) {
  const [open, setOpen] = useState<FaqDTO | 'new' | null>(null);
  const reorder = useMutation((ids: string[]) => api().content.reorderFaqs(ids), { invalidates: ['content'], onError: toastError });
  const list = [...(rows ?? [])].sort((a, b) => a.sort - b.sort);
  const move = (i: number, dir: -1 | 1) => {
    const ids = list.map((x) => x.id);
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    void reorder.run(ids);
  };
  if (error) return <ErrorState error={error} onRetry={retry} />;
  if (loading) return <Skeleton rows={6} />;
  return (
    <>
      <div class="dt-toolbar">
        <p class="hint">the order here is the order on the site. the landing page shows “both” and “landing”; the events page “both” and “events”.</p>
        {can('content.write') ? <Button size="sm" variant="primary" icon="plus" onClick={() => setOpen('new')}>new question</Button> : null}
      </div>
      {list.length ? (
        <ol class={`faq-list${reorder.pending ? ' is-refreshing' : ''}`}>
          {list.map((q, i) => (
            <li key={q.id} class="faq-row">
              {can('content.write') ? (
                <span class="faq-move">
                  <button type="button" class="icon-btn" aria-label={`move “${q.question}” up`} disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
                  <button type="button" class="icon-btn" aria-label={`move “${q.question}” down`} disabled={i === list.length - 1} onClick={() => move(i, 1)}>↓</button>
                </span>
              ) : null}
              <button type="button" class="faq-open" onClick={() => setOpen(q)}>
                <span class="faq-q">{q.question}</span>
                <span class="faq-a">{q.answer}</span>
              </button>
              <span class="faq-tags">
                <Pill icon={false}>{q.placement === 'both' ? 'landing + events' : q.placement}</Pill>
                <StatusPill status={q.status === 'published' ? 'published' : 'draft'} />
              </span>
            </li>
          ))}
        </ol>
      ) : <EmptyState title="no questions yet" />}
      {open ? <FaqDrawer row={open === 'new' ? null : open} onClose={() => setOpen(null)} /> : null}
    </>
  );
}

export function Content() {
  const tab = queryOf(route.value).tab ?? 'categories';
  const content = useQuery(tab === 'categories' ? null : 'content', () => api().content.list());
  return (
    <>
      <PageHeader title="content" sub="categories, banners and FAQs on the public site." />
      <Tabs
        label="content"
        active={tab}
        onChange={(t) => setQuery({ tab: t === 'categories' ? null : t })}
        tabs={[{ key: 'categories', label: 'categories' }, { key: 'banners', label: 'banners' }, { key: 'faqs', label: 'FAQs' }]}
      />
      <div class="tabpanel" role="tabpanel" aria-labelledby={`tab-${tab}`}>
        {tab === 'categories' ? <Categories /> : null}
        {tab === 'banners' ? <Banners rows={content.data?.banners} loading={content.loading} error={content.error} retry={() => void content.refetch()} /> : null}
        {tab === 'faqs' ? <Faqs rows={content.data?.faqs} loading={content.loading} error={content.error} retry={() => void content.refetch()} /> : null}
      </div>
    </>
  );
}
