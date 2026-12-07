/** The words each automatic message uses, per channel, with a live preview and a test send. */
import { SENDER_VARS, TemplatePatchBody, type MessageStatsDTO, type TemplateDTO } from '@shared/admin-contract.ts';
import { usedVars } from '@shared/email-render.ts';
import { errorText, fieldErrors, num, rel } from '../../format.ts';
import { useMutation, useQuery } from '../../query.ts';
import { queryOf, route, setQuery } from '../../router.ts';
import { api, can } from '../../session.ts';
import { Button, Copy, Notice, Pill, toast, toastError } from '../../ui/core.tsx';
import { FormGrid, TextArea, TextField, Toggle, useForm, zodErrors } from '../../ui/form.tsx';
import { Drawer } from '../../ui/overlay.tsx';
import { DataTable } from '../../ui/table.tsx';
import { EmailPreview, WhatsAppPreview } from './preview.tsx';

const local = () => Object.assign(new Error('invalid'), { local: true });
const isLocal = (e: unknown) => Boolean((e as { local?: boolean } | null)?.local);
const SENDER = SENDER_VARS as readonly string[];

/** {{variables}} in the text that this template doesn't offer. */
export function unknownVars(text: string, allowed: readonly string[]): string[] {
  return usedVars(text).filter((v) => !allowed.includes(v) && !SENDER.includes(v));
}

function TemplateDrawer({ t, emailReady, onClose }: { t: TemplateDTO; emailReady: boolean; onClose: () => void }) {
  const f = useForm({
    email_enabled: t.email_enabled, email_subject: t.email_subject, email_body: t.email_body,
    whatsapp_enabled: t.whatsapp_enabled, wa_template: t.wa_template ?? '', wa_language: t.wa_language, wa_params: t.wa_params.join(', '),
  });
  const v = f.values;
  const editable = can('templates.write');
  const params = v.wa_params.split(/[\s,]+/).filter(Boolean);
  const consent = t.kind === 'announcement' ? 'marketing' : 'transactional';

  const check = (): Record<string, unknown> => {
    const errs: Record<string, string> = {};
    const badSubject = unknownVars(v.email_subject, t.vars);
    const badBody = unknownVars(v.email_body, t.vars);
    if (badSubject.length) errs.email_subject = `{{${badSubject[0]}}} isn't one of this message's variables`;
    if (badBody.length) errs.email_body = `{{${badBody[0]}}} isn't one of this message's variables`;
    const badParam = params.find((p) => !t.vars.includes(p));
    if (badParam) errs.wa_params = `“${badParam}” isn't one of this message's variables`;
    if (v.whatsapp_enabled && !v.wa_template.trim()) errs.wa_template = 'the approved template\'s name is needed to switch WhatsApp on';
    if (Object.keys(errs).length) { f.setErrors(errs); throw local(); }
    const all: Record<string, unknown> = {
      email_enabled: v.email_enabled, email_subject: v.email_subject.trim(), email_body: v.email_body.trim(),
      whatsapp_enabled: v.whatsapp_enabled, wa_template: v.wa_template.trim() || null, wa_language: v.wa_language.trim(), wa_params: params,
    };
    const patch = Object.fromEntries(f.changed.map((k) => [k, all[k]]));
    const parsed = TemplatePatchBody.safeParse({ patch, expected_updated_at: t.updated_at });
    if (!parsed.success) { f.setErrors(zodErrors(parsed.error)); throw local(); }
    return patch;
  };

  const save = useMutation(async () => api().templates.update(t.key, check(), t.updated_at), {
    invalidates: ['templates', 'messages'],
    onSuccess: () => { toast('saved: the next messages use the new words'); onClose(); },
    onError: (e) => { if (!isLocal(e)) f.setErrors(fieldErrors(e)); },
  });
  const test = useMutation(async () => {
    const bad = [...unknownVars(v.email_subject, t.vars), ...unknownVars(v.email_body, t.vars)];
    if (bad.length) { f.setErrors({ email_body: `{{${bad[0]}}} isn't one of this message's variables` }); throw local(); }
    return api().templates.test(t.key, { email_subject: v.email_subject.trim(), email_body: v.email_body.trim() });
  }, {
    onSuccess: (r) => toast(`test sent to ${r.to}`),
    onError: (e) => { if (!isLocal(e)) toastError(e); },
  });

  return (
    <Drawer
      open
      wide
      onClose={onClose}
      title={t.label}
      sub={<>{t.description} {t.kind === 'announcement' ? <Pill tone="info" icon={false}>announcement</Pill> : null}</>}
      footer={editable ? (
        <>
          <Button icon="send" busy={test.pending} disabled={!emailReady || !v.email_subject.trim() || !v.email_body.trim()} onClick={() => void test.run(undefined)}>
            send me a test
          </Button>
          <span class="grow" />
          <Button variant="ghost" onClick={onClose}>close</Button>
          <Button variant="primary" busy={save.pending} disabled={!f.dirty} onClick={() => void save.run(undefined)}>save</Button>
        </>
      ) : null}
    >
      {save.error && !isLocal(save.error) ? <p class="field-error">{errorText(save.error)}</p> : null}
      <div class="var-list" aria-label="variables you can use">
        <span class="muted">variables:</span>
        {[...t.vars, ...SENDER].map((x) => <Copy key={x} value={`{{${x}}}`} />)}
      </div>
      <p class="hint">a variable that's empty for someone simply disappears, and so does a paragraph or link left with nothing in it.</p>

      <fieldset disabled={!editable} class="tpl-section">
        <legend>email</legend>
        <Toggle label="send by email" checked={v.email_enabled} onChange={(x) => f.set('email_enabled', x)} />
        <TextField label="subject" value={v.email_subject} onValue={(x) => f.set('email_subject', x)} error={f.errors.email_subject} maxLength={160} />
        <TextArea
          label="message"
          value={v.email_body}
          onValue={(x) => f.set('email_body', x)}
          error={f.errors.email_body}
          maxLength={5000}
          rows={11}
          hint={<>blank line = new paragraph · <code>**bold**</code> · <code>[link text](https://… or {'{{events_url}}'})</code></>}
        />
        <EmailPreview subject={v.email_subject} body={v.email_body} vars={t.sample} consent={consent} />
      </fieldset>

      <fieldset disabled={!editable} class="tpl-section">
        <legend>WhatsApp</legend>
        {t.wa_template === null && !v.wa_template ? (
          <p class="muted">this message doesn't go on WhatsApp{t.kind === 'announcement' ? ' (news is email only)' : ''}.</p>
        ) : (
          <>
            <Notice tone="info">
              WhatsApp only sends templates Meta has approved. create it in WhatsApp Manager with the same name and the
              parameters {'{{1}}'}, {'{{2}}'}… in this order; once it's approved, switch it on here.
            </Notice>
            <Toggle label="send on WhatsApp" checked={v.whatsapp_enabled} onChange={(x) => f.set('whatsapp_enabled', x)} hint="only to people who gave a number and haven't replied STOP; never during quiet hours" />
            <FormGrid>
              <TextField label="approved template name" value={v.wa_template} onValue={(x) => f.set('wa_template', x.toLowerCase())} error={f.errors.wa_template} maxLength={512} placeholder="venue_drop" />
              <TextField label="language" value={v.wa_language} onValue={(x) => f.set('wa_language', x)} error={f.errors.wa_language} maxLength={6} placeholder="en" />
            </FormGrid>
            <TextField label="parameters, in order" value={v.wa_params} onValue={(x) => f.set('wa_params', x)} error={f.errors.wa_params} hint="variable names, comma-separated: the first fills {{1}}, the next {{2}}…" />
            <WhatsAppPreview template={v.wa_template || null} language={v.wa_language} params={params} vars={t.sample} />
          </>
        )}
      </fieldset>
    </Drawer>
  );
}

export function Templates({ stats }: { stats: MessageStatsDTO | undefined }) {
  const qp = queryOf(route.value);
  const q = useQuery('templates', () => api().templates.list());
  const open = qp.template_key ? q.data?.find((t) => t.key === qp.template_key) : undefined;
  return (
    <>
      <DataTable
        label="message templates"
        rows={q.data}
        rowKey={(t) => t.key}
        onRowClick={(t) => setQuery({ template_key: t.key })}
        loading={q.loading}
        error={q.error}
        onRetry={() => void q.refetch()}
        columns={[
          { key: 'label', label: 'message', fixed: true, sort: (t) => t.label, render: (t) => <span class="cell-main"><span class="cell-title">{t.label}</span><span class="cell-sub">{t.description}</span></span> },
          { key: 'email', label: 'email', render: (t) => (t.email_enabled ? <Pill tone="ok">on</Pill> : <Pill>off</Pill>) },
          {
            key: 'whatsapp', label: 'WhatsApp',
            render: (t) => (t.whatsapp_enabled ? <Pill tone="ok">on</Pill> : t.wa_template ? <Pill tone="warn" icon={false} title="switch it on once Meta approves the template">waiting for approval</Pill> : <span class="muted">—</span>),
          },
          { key: 'sent', label: 'sent (7 days)', align: 'right', sort: (t) => t.sent_7d, render: (t) => num(t.sent_7d) },
          { key: 'updated', label: 'edited', sort: (t) => t.updated_at, render: (t) => rel(t.updated_at) },
        ]}
      />
      {open ? <TemplateDrawer key={open.key} t={open} emailReady={stats?.channels.email ?? false} onClose={() => setQuery({ template_key: null })} /> : null}
    </>
  );
}
