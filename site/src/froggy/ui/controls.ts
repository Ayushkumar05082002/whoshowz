/**
 * Inputs for each kind of step. Native elements underneath (buttons, checkboxes, range, inputs)
 * so keyboard, screen readers and autofill work. All text via textContent.
 */
import { OTP_LENGTH } from '@shared/rules.ts';
import { h, reducedMotion, rich } from '../../shared/dom.ts';

export interface ChoiceItem {
  key: string;
  label: string;
  emoji?: string | null;
  badge?: string;
  selected?: boolean;
}

const PICK_DELAY = 280;

function optionButton(item: ChoiceItem, n: number, cls: string): HTMLButtonElement {
  return h(
    'button',
    {
      class: cls,
      attrs: { type: 'button', 'aria-pressed': item.selected ? 'true' : 'false', 'data-key': item.key, 'data-shortcut': n <= 9 ? n : null },
    },
    item.emoji ? h('span', { class: 'fg-emo', text: item.emoji, attrs: { 'aria-hidden': 'true' } }) : null,
    h('span', { class: 'fg-label', text: item.label }),
    item.badge ? h('span', { class: 'fg-badge', text: item.badge }) : null,
    n <= 9 ? h('kbd', { class: 'fg-key', text: String(n), attrs: { 'aria-hidden': 'true' } }) : null,
  );
}

/** One tap = answer. Buttons (not radios) so arrow keys never answer by accident. */
export function singleChoice(o: {
  items: ChoiceItem[];
  labelledBy: string;
  layout?: 'list' | 'grid';
  onPick: (key: string, btn: HTMLButtonElement) => void;
}): HTMLElement {
  const group = h('div', {
    class: `fg-options fg-${o.layout ?? 'list'}`,
    attrs: { role: 'group', 'aria-labelledby': o.labelledBy },
  });
  let locked = false;
  o.items.forEach((item, i) => {
    const btn = optionButton(item, i + 1, 'fg-opt');
    btn.style.setProperty('--i', String(i));
    btn.addEventListener('click', () => {
      if (locked) return;
      locked = true;
      group.classList.add('is-picked');
      for (const b of group.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b === btn));
      btn.classList.add('picked');
      setTimeout(() => o.onPick(item.key, btn), reducedMotion() ? 0 : PICK_DELAY);
    });
    group.append(btn);
  });
  return group;
}

/** Two big cards with an "or" between them. */
export function thisOrThat(o: {
  items: ChoiceItem[];
  labelledBy: string;
  onPick: (key: string, btn: HTMLButtonElement) => void;
}): HTMLElement {
  const group = h('div', { class: 'fg-tot', attrs: { role: 'group', 'aria-labelledby': o.labelledBy } });
  let locked = false;
  o.items.slice(0, 2).forEach((item, i) => {
    const btn = optionButton(item, i + 1, 'fg-tot-card');
    btn.style.setProperty('--i', String(i));
    btn.addEventListener('click', () => {
      if (locked) return;
      locked = true;
      group.classList.add('is-picked');
      for (const b of group.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b === btn));
      btn.classList.add('picked');
      setTimeout(() => o.onPick(item.key, btn), reducedMotion() ? 0 : PICK_DELAY);
    });
    group.append(btn);
    if (i === 0) group.append(h('span', { class: 'fg-tot-or', text: 'or', attrs: { 'aria-hidden': 'true' } }));
  });
  return group;
}

/** Checkbox chips with a live counter and a continue button. */
export function multiChoice(o: {
  items: ChoiceItem[];
  min: number;
  max: number;
  labelledBy: string;
  hint: string;
  submitLabel: string;
  onSubmit: (keys: string[]) => void;
}): HTMLElement {
  const form = h('form', { class: 'fg-multi', attrs: { 'aria-labelledby': o.labelledBy, novalidate: true } });
  const chips = h('div', { class: 'fg-chips' });
  const count = h('span', { class: 'fg-count', attrs: { 'aria-live': 'polite' } });
  const submit = h('button', { class: 'fg-go', attrs: { type: 'submit' } }, h('span', { text: o.submitLabel }), h('span', { class: 'fg-arrow', text: '→', attrs: { 'aria-hidden': 'true' } }));
  const boxes: HTMLInputElement[] = [];

  const sync = () => {
    const n = boxes.filter((b) => b.checked).length;
    count.textContent = `${o.hint} · ${n}/${o.max}`;
    submit.disabled = n < o.min;
    for (const b of boxes) b.disabled = !b.checked && n >= o.max;
    form.classList.toggle('is-full', n >= o.max);
  };

  o.items.forEach((item, i) => {
    const input = h('input', { attrs: { type: 'checkbox', name: 'opt', value: item.key, 'data-shortcut': i < 9 ? i + 1 : null } });
    input.checked = Boolean(item.selected);
    input.addEventListener('change', sync);
    boxes.push(input);
    chips.append(
      h(
        'label',
        { class: 'fg-chip', style: { '--i': String(i) } },
        input,
        item.emoji ? h('span', { class: 'fg-emo', text: item.emoji, attrs: { 'aria-hidden': 'true' } }) : null,
        h('span', { class: 'fg-label', text: item.label }),
      ),
    );
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const keys = boxes.filter((b) => b.checked).map((b) => b.value);
    if (keys.length < o.min || keys.length > o.max) return;
    submit.disabled = true;
    o.onSubmit(keys);
  });
  form.append(chips, h('div', { class: 'fg-row' }, count, submit));
  sync();
  return form;
}

/** The social-battery slider. */
export function scaleInput(o: {
  min: number;
  max: number;
  step: number;
  value: number;
  left: string;
  right: string;
  labelledBy: string;
  submitLabel: string;
  onSubmit: (value: number) => void;
}): HTMLElement {
  const form = h('form', { class: 'fg-scale', attrs: { novalidate: true } });
  const fill = h('span', { class: 'fg-batt-fill' });
  const pctEl = h('span', { class: 'fg-batt-pct' });
  const range = h('input', {
    class: 'fg-range',
    attrs: { type: 'range', min: o.min, max: o.max, step: o.step, 'aria-labelledby': o.labelledBy },
  });
  range.value = String(o.value);
  const render = () => {
    const v = Number(range.value);
    const p = (v - o.min) / (o.max - o.min);
    form.style.setProperty('--p', String(p));
    pctEl.textContent = `${Math.round(p * 100)}%`;
    range.setAttribute('aria-valuetext', `${Math.round(p * 100)} percent`);
    form.dataset.level = p < 0.3 ? 'low' : p < 0.7 ? 'mid' : 'high';
  };
  range.addEventListener('input', render);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    o.onSubmit(Number(range.value));
  });
  form.append(
    h('div', { class: 'fg-batt', attrs: { 'aria-hidden': 'true' } }, h('span', { class: 'fg-batt-body' }, fill), h('span', { class: 'fg-batt-tip' }), pctEl),
    range,
    h('div', { class: 'fg-scale-ends', attrs: { 'aria-hidden': 'true' } }, h('span', { text: o.left }), h('span', { text: o.right })),
    h('div', { class: 'fg-row fg-row-end' }, h('button', { class: 'fg-go', attrs: { type: 'submit' } }, h('span', { text: o.submitLabel }), h('span', { class: 'fg-arrow', text: '→', attrs: { 'aria-hidden': 'true' } }))),
  );
  render();
  return form;
}

export interface FieldHandle {
  el: HTMLElement;
  input: HTMLInputElement;
  setError(msg: string | null): void;
  setBusy(busy: boolean): void;
}

/** A one-line text input + submit, with inline validation. */
export function textField(o: {
  label: string;
  labelledBy?: string;
  value?: string | null;
  placeholder?: string;
  type?: 'text' | 'email' | 'tel';
  autocomplete?: string;
  inputmode?: string;
  maxLength?: number;
  prefix?: string;
  help?: string;
  submitLabel: string;
  validate?: (v: string) => string | null;
  onSubmit: (v: string, handle: FieldHandle) => void;
}): FieldHandle {
  const uid = `fg-f-${Math.random().toString(36).slice(2, 8)}`;
  const input = h('input', {
    class: 'fg-input',
    attrs: {
      id: uid,
      type: o.type ?? 'text',
      placeholder: o.placeholder,
      autocomplete: o.autocomplete ?? 'off',
      inputmode: o.inputmode,
      maxlength: o.maxLength,
      enterkeyhint: 'go',
      spellcheck: 'false',
      autocapitalize: o.type === 'text' ? 'words' : 'off',
      'aria-describedby': `${uid}-err${o.help ? ` ${uid}-help` : ''}`,
      'aria-labelledby': o.labelledBy,
      'aria-label': o.labelledBy ? null : o.label,
    },
  });
  input.value = o.value ?? '';
  const err = h('p', { class: 'fg-err', attrs: { id: `${uid}-err`, role: 'alert' } });
  const go = h('button', { class: 'fg-go', attrs: { type: 'submit' } }, h('span', { text: o.submitLabel }), h('span', { class: 'fg-arrow', text: '→', attrs: { 'aria-hidden': 'true' } }));
  const form = h(
    'form',
    { class: 'fg-field', attrs: { novalidate: true } },
    h('div', { class: 'fg-input-wrap' }, o.prefix ? h('span', { class: 'fg-prefix', text: o.prefix, attrs: { 'aria-hidden': 'true' } }) : null, input, go),
    err,
    o.help ? h('p', { class: 'fg-help', text: o.help, attrs: { id: `${uid}-help` } }) : null,
  );
  const handle: FieldHandle = {
    el: form,
    input,
    setError(msg) {
      err.replaceChildren(msg ? rich(msg) : '');
      input.setAttribute('aria-invalid', String(Boolean(msg)));
      form.classList.toggle('has-error', Boolean(msg));
      if (msg && !reducedMotion()) form.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(-6px)' }, { transform: 'translateX(6px)' }, { transform: 'translateX(0)' }], { duration: 260 });
    },
    setBusy(busy) {
      go.disabled = busy;
      input.readOnly = busy;
      form.classList.toggle('is-busy', busy);
    },
  };
  input.addEventListener('input', () => {
    if (form.classList.contains('has-error')) handle.setError(null);
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const v = input.value;
    const problem = o.validate?.(v) ?? null;
    if (problem) {
      handle.setError(problem);
      input.focus();
      return;
    }
    o.onSubmit(v, handle);
  });
  return handle;
}

export interface OtpHandle {
  el: HTMLElement;
  focus(): void;
  clear(): void;
  setError(msg: string | null): void;
  setBusy(busy: boolean): void;
}

/** Six boxes; typing, paste and SMS/email autofill (one-time-code) all work. */
export function otpField(o: {
  labelledBy: string;
  resendLabel: string;
  resendInLabel: (s: number) => string;
  changeLabel: string;
  cooldown: number;
  onComplete: (code: string) => void;
  onResend: () => void;
  onChange: () => void;
}): OtpHandle {
  const boxes: HTMLInputElement[] = [];
  const err = h('p', { class: 'fg-err', attrs: { role: 'alert' } });
  const group = h('div', { class: 'fg-otp-boxes', attrs: { role: 'group', 'aria-labelledby': o.labelledBy } });
  let busy = false;

  const code = () => boxes.map((b) => b.value).join('');
  const maybeDone = () => {
    const c = code();
    if (!busy && /^\d{6}$/.test(c)) o.onComplete(c);
  };
  const spread = (digits: string, from: number) => {
    const ds = digits.replace(/\D/g, '').slice(0, OTP_LENGTH - from);
    [...ds].forEach((d, k) => {
      const box = boxes[from + k];
      if (box) box.value = d;
    });
    boxes[Math.min(from + ds.length, OTP_LENGTH - 1)]?.focus();
    maybeDone();
  };

  for (let i = 0; i < OTP_LENGTH; i++) {
    const box = h('input', {
      class: 'fg-otp-box',
      attrs: {
        type: 'text',
        inputmode: 'numeric',
        autocomplete: i === 0 ? 'one-time-code' : 'off',
        maxlength: i === 0 ? OTP_LENGTH : 1,
        'aria-label': `digit ${i + 1} of ${OTP_LENGTH}`,
        pattern: '[0-9]*',
      },
    });
    box.addEventListener('input', () => {
      if (err.textContent) handle.setError(null);
      const v = box.value.replace(/\D/g, '');
      if (v.length > 1) {
        box.value = '';
        spread(v, i);
        return;
      }
      box.value = v;
      if (v) boxes[i + 1]?.focus();
      maybeDone();
    });
    box.addEventListener('keydown', (e) => {
      if (e.key === 'Backspace' && !box.value && i > 0) {
        const prev = boxes[i - 1]!;
        prev.value = '';
        prev.focus();
        e.preventDefault();
      } else if (e.key === 'ArrowLeft' && i > 0) boxes[i - 1]!.focus();
      else if (e.key === 'ArrowRight' && i < OTP_LENGTH - 1) boxes[i + 1]!.focus();
    });
    box.addEventListener('paste', (e) => {
      const text = e.clipboardData?.getData('text') ?? '';
      if (!text) return;
      e.preventDefault();
      spread(text, i);
    });
    box.addEventListener('focus', () => box.select());
    boxes.push(box);
    group.append(box);
  }

  const resend = h('button', { class: 'fg-link', attrs: { type: 'button' } });
  let left = o.cooldown;
  let timer: ReturnType<typeof setInterval> | undefined;
  const tick = () => {
    resend.disabled = left > 0;
    resend.textContent = left > 0 ? o.resendInLabel(left) : o.resendLabel;
    if (left <= 0 && timer) clearInterval(timer);
    left -= 1;
  };
  const startCooldown = () => {
    left = o.cooldown;
    clearInterval(timer);
    tick();
    timer = setInterval(tick, 1000);
  };
  resend.addEventListener('click', () => {
    if (resend.disabled) return;
    o.onResend();
    startCooldown();
  });
  startCooldown();
  const change = h('button', { class: 'fg-link', text: o.changeLabel, attrs: { type: 'button' }, on: { click: () => o.onChange() } });

  const el = h('div', { class: 'fg-otp' }, group, err, h('div', { class: 'fg-row fg-row-links' }, resend, change));
  const handle: OtpHandle = {
    el,
    focus: () => (boxes.find((b) => !b.value) ?? boxes[0])?.focus(),
    clear: () => {
      for (const b of boxes) b.value = '';
      boxes[0]?.focus();
    },
    setError(msg) {
      err.replaceChildren(msg ? rich(msg) : '');
      el.classList.toggle('has-error', Boolean(msg));
      if (msg && !reducedMotion()) group.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(-8px)' }, { transform: 'translateX(8px)' }, { transform: 'translateX(0)' }], { duration: 280 });
    },
    setBusy(b) {
      busy = b;
      el.classList.toggle('is-busy', b);
      for (const box of boxes) box.readOnly = b;
    },
  };
  return handle;
}

/** Tap-to-promise rules; the button unlocks when all are tapped. */
export function rulesList(o: { rules: readonly string[]; labelledBy: string; submitLabel: string; onDone: () => void }): HTMLElement {
  const list = h('ul', { class: 'fg-rules', attrs: { 'aria-labelledby': o.labelledBy } });
  const go = h('button', { class: 'fg-go', attrs: { type: 'button', disabled: true } }, h('span', { text: o.submitLabel }));
  const items: HTMLButtonElement[] = [];
  o.rules.forEach((rule, i) => {
    const btn = h(
      'button',
      { class: 'fg-rule', attrs: { type: 'button', 'aria-pressed': 'false' }, style: { '--i': String(i) } },
      h('span', { class: 'fg-pinky', text: '🤙', attrs: { 'aria-hidden': 'true' } }),
      h('span', { class: 'fg-label', text: rule }),
    );
    btn.addEventListener('click', () => {
      btn.setAttribute('aria-pressed', String(btn.getAttribute('aria-pressed') !== 'true'));
      go.disabled = !items.every((b) => b.getAttribute('aria-pressed') === 'true');
    });
    items.push(btn);
    list.append(h('li', {}, btn));
  });
  go.addEventListener('click', () => {
    if (!go.disabled) {
      go.disabled = true;
      o.onDone();
    }
  });
  return h('div', { class: 'fg-rules-wrap' }, list, h('div', { class: 'fg-row fg-row-end' }, go));
}

/** A row of action buttons (primary = neon pill, ghost = outline, link = underlined). */
export function actions(items: Array<{ label: string; kind?: 'primary' | 'ghost' | 'link'; onClick: () => void; shortcut?: number }>): HTMLElement {
  return h(
    'div',
    { class: 'fg-actions' },
    ...items.map((it, i) =>
      h(
        'button',
        {
          class: it.kind === 'link' ? 'fg-link' : it.kind === 'ghost' ? 'fg-btn fg-ghost' : 'fg-btn fg-primary',
          attrs: { type: 'button', 'data-shortcut': it.shortcut ?? null },
          style: { '--i': String(i) },
          on: { click: () => it.onClick() },
        },
        rich(it.label),
      ),
    ),
  );
}
