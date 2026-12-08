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
  /** multi: picked on its own only ("prefer not to say") — picking it clears the rest. */
  exclusive?: boolean;
  /** multi: at most one pick per group (e.g. one drinking habit). */
  group?: string | null;
}

/** "skip this one" on optional questions. */
export interface SkipOption {
  label: string;
  onSkip: () => void;
}

/** A "skip this one" link on its own row (under one-tap choices). */
export function skipRow(skip: SkipOption): HTMLElement {
  return h('div', { class: 'fg-row fg-row-links' }, skipButton(skip));
}

function skipButton(skip: SkipOption, before?: () => void): HTMLButtonElement {
  const btn = h('button', { class: 'fg-link fg-skip', attrs: { type: 'button' } }, h('span', { text: skip.label }));
  btn.addEventListener('click', () => {
    before?.();
    btn.disabled = true;
    skip.onSkip();
  });
  return btn;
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

/**
 * Checkbox chips with a live counter and a continue button. Stand-alone options ("prefer not to
 * say") sit in their own row and clear the rest when picked; options in a group replace each other.
 */
export function multiChoice(o: {
  items: ChoiceItem[];
  min: number;
  max: number;
  labelledBy: string;
  hint: string;
  submitLabel: string;
  help?: string | null;
  skip?: SkipOption;
  onSubmit: (keys: string[]) => void;
}): HTMLElement {
  const form = h('form', { class: 'fg-multi', attrs: { 'aria-labelledby': o.labelledBy, novalidate: true } });
  const chips = h('div', { class: 'fg-chips' });
  const solo = h('div', { class: 'fg-chips fg-chips-solo' });
  const count = h('span', { class: 'fg-count', attrs: { 'aria-live': 'polite' } });
  const submit = h('button', { class: 'fg-go', attrs: { type: 'submit' } }, h('span', { text: o.submitLabel }), h('span', { class: 'fg-arrow', text: '→', attrs: { 'aria-hidden': 'true' } }));
  const boxes: HTMLInputElement[] = [];
  const itemOf = new Map<HTMLInputElement, ChoiceItem>();
  const picked = () => boxes.filter((b) => b.checked);

  const sync = () => {
    const n = picked().length;
    count.textContent = `${o.hint} · ${n}/${o.max}`;
    submit.disabled = n < o.min;
    const soloPicked = picked().some((b) => itemOf.get(b)!.exclusive);
    for (const b of boxes) {
      const it = itemOf.get(b)!;
      // picks that replace another one are always allowed, even when full
      const swaps = it.exclusive || soloPicked || (it.group != null && picked().some((x) => itemOf.get(x)!.group === it.group));
      b.disabled = !b.checked && n >= o.max && !swaps;
    }
    form.classList.toggle('is-full', n >= o.max);
  };

  const onChange = (input: HTMLInputElement) => {
    const it = itemOf.get(input)!;
    if (input.checked) {
      for (const b of boxes) {
        if (b === input || !b.checked) continue;
        const other = itemOf.get(b)!;
        if (it.exclusive || other.exclusive || (it.group != null && other.group === it.group)) b.checked = false;
      }
    }
    sync();
  };

  const ordered = [...o.items.filter((x) => !x.exclusive), ...o.items.filter((x) => x.exclusive)];
  ordered.forEach((item, i) => {
    const input = h('input', { attrs: { type: 'checkbox', name: 'opt', value: item.key, 'data-shortcut': i < 9 ? i + 1 : null } });
    input.checked = Boolean(item.selected);
    itemOf.set(input, item);
    input.addEventListener('change', () => onChange(input));
    boxes.push(input);
    (item.exclusive ? solo : chips).append(
      h(
        'label',
        { class: item.exclusive ? 'fg-chip fg-chip-solo' : 'fg-chip', style: { '--i': String(i) } },
        input,
        item.emoji ? h('span', { class: 'fg-emo', text: item.emoji, attrs: { 'aria-hidden': 'true' } }) : null,
        h('span', { class: 'fg-label', text: item.label }),
      ),
    );
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const keys = picked().map((b) => b.value);
    if (keys.length < o.min || keys.length > o.max) return;
    submit.disabled = true;
    o.onSubmit(keys);
  });
  form.append(
    chips,
    solo.childElementCount ? solo : '',
    o.help ? h('p', { class: 'fg-help', text: o.help }) : '',
    h('div', { class: 'fg-row' }, count, h('div', { class: 'fg-row-go' }, o.skip ? skipButton(o.skip, () => (submit.disabled = true)) : null, submit)),
  );
  sync();
  return form;
}

/* ------------------------------------------------------------------ search */

export interface SearchItem {
  key: string;
  label: string;
  /** "2009 · movie · bollywood" */
  meta?: string;
}

export interface SearchPick {
  options: string[];
  custom: string[];
}

let searchSeq = 0;

/**
 * Pick up to `max` titles from a long list by typing (an ARIA 1.2 combobox: the first match is
 * highlighted, ↑/↓ move, Enter picks), or add your own when nothing fits. Picks show as removable
 * chips above the box.
 */
export function searchPicker(o: {
  labelledBy: string;
  min: number;
  max: number;
  maxLength: number;
  allowCustom: boolean;
  placeholder: string;
  help?: string | null;
  featured: SearchItem[];
  search: (query: string) => SearchItem[];
  /** The listed item a typed title stands for (name or alias), if any. */
  match: (text: string) => SearchItem | undefined;
  /** Cleans a typed title ('' / null = nothing). */
  clean: (text: string) => string | null;
  /** Same-title test for own entries ("delhi-6" = "Delhi 6"). */
  sameTitle: (a: string, b: string) => boolean;
  selected: SearchItem[];
  custom: string[];
  text: {
    hint: string;
    featured: string;
    results: string;
    picks: string;
    add: (title: string) => string;
    none: string;
    full: string;
    own: string;
    remove: (title: string) => string;
    added: (title: string) => string;
    removed: (title: string) => string;
  };
  submitLabel: string;
  skip?: SkipOption;
  onSubmit: (pick: SearchPick) => void;
}): HTMLElement {
  const uid = `fg-s-${++searchSeq}`;
  type Pick = { key: string | null; label: string };
  const picks: Pick[] = [...o.selected.map((s) => ({ key: s.key, label: s.label })), ...o.custom.map((c) => ({ key: null, label: c }))];

  const form = h('form', { class: 'fg-search', attrs: { 'aria-labelledby': o.labelledBy, novalidate: true } });
  const chosen = h('ul', { class: 'fg-picked', attrs: { 'aria-label': o.text.picks } });
  const input = h('input', {
    class: 'fg-input',
    attrs: {
      id: `${uid}-input`, type: 'text', role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': 'false',
      'aria-controls': `${uid}-list`, 'aria-labelledby': o.labelledBy, 'aria-describedby': o.help ? `${uid}-help` : null,
      autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'search', maxlength: o.maxLength,
      placeholder: o.placeholder,
    },
  });
  const wrap = h('div', { class: 'fg-input-wrap fg-search-wrap' }, h('span', { class: 'fg-prefix', text: '🔎', attrs: { 'aria-hidden': 'true' } }), input);
  const caption = h('p', { class: 'fg-search-cap', attrs: { id: `${uid}-cap` } });
  const list = h('ul', { class: 'fg-results', attrs: { id: `${uid}-list`, role: 'listbox', 'aria-labelledby': `${uid}-cap` } });
  const status = h('p', { class: 'fg-sr', attrs: { 'aria-live': 'polite' } });
  const count = h('span', { class: 'fg-count', attrs: { 'aria-live': 'polite' } });
  const submit = h('button', { class: 'fg-go', attrs: { type: 'submit' } }, h('span', { text: o.submitLabel }), h('span', { class: 'fg-arrow', text: '→', attrs: { 'aria-hidden': 'true' } }));

  type Row = { el: HTMLElement; run: () => void };
  let rows: Row[] = [];
  let active = -1;

  const setActive = (i: number) => {
    active = rows.length ? (i + rows.length) % rows.length : -1;
    rows.forEach((r, j) => r.el.setAttribute('aria-selected', String(j === active)));
    const cur = rows[active];
    if (cur) {
      input.setAttribute('aria-activedescendant', cur.el.id);
      cur.el.scrollIntoView?.({ block: 'nearest' });
    } else {
      input.removeAttribute('aria-activedescendant');
    }
  };

  const option = (id: string, cls: string, run: () => void, ...kids: Array<Node | string | null>): Row => {
    const el = h('li', { class: cls, attrs: { id, role: 'option', 'aria-selected': 'false' } }, ...kids);
    // pointerdown keeps focus in the box (no keyboard flicker on phones); click does the work
    el.addEventListener('pointerdown', (e) => e.preventDefault());
    el.addEventListener('click', run);
    return { el, run };
  };

  const isPicked = (it: SearchItem) => picks.some((p) => p.key === it.key);

  const renderList = () => {
    const full = picks.length >= o.max;
    const query = input.value;
    const typed = o.clean(query);
    rows = [];
    input.disabled = full;
    input.placeholder = full ? o.text.full : o.placeholder;
    wrap.classList.toggle('is-full', full);
    if (full) {
      list.replaceChildren();
      list.hidden = true;
      caption.textContent = '';
      input.setAttribute('aria-expanded', 'false');
      setActive(-1);
      return;
    }
    const items = (typed ? o.search(query) : o.featured).filter((it) => !isPicked(it));
    caption.textContent = typed ? o.text.results : o.text.featured;
    items.forEach((it, i) => {
      rows.push(option(`${uid}-o${i}`, 'fg-result', () => choose(it), h('span', { class: 'fg-label', text: it.label }), it.meta ? h('span', { class: 'fg-result-meta', text: it.meta }) : null));
    });
    if (typed && o.allowCustom && !o.match(typed)) {
      rows.push(option(`${uid}-add`, 'fg-result fg-result-add', () => addOwn(typed), h('span', { class: 'fg-label', text: o.text.add(typed) })));
    }
    list.replaceChildren(...rows.map((r) => r.el));
    list.hidden = rows.length === 0; // a listbox holds options only; "nothing found" goes in the caption
    if (typed && !rows.length) caption.textContent = o.text.none;
    input.setAttribute('aria-expanded', String(rows.length > 0));
    setActive(typed && rows.length ? 0 : -1);
  };

  const renderPicks = () => {
    chosen.replaceChildren(
      ...picks.map((p, i) => {
        const x = h('button', { class: 'fg-pick-x', text: '×', attrs: { type: 'button', 'aria-label': o.text.remove(p.label) } });
        x.addEventListener('click', () => {
          picks.splice(i, 1);
          status.textContent = o.text.removed(p.label);
          refresh();
          input.focus();
        });
        return h('li', { class: p.key ? 'fg-pick' : 'fg-pick fg-pick-own' }, h('span', { class: 'fg-label', text: p.label }), p.key ? null : h('span', { class: 'fg-pick-tag', text: o.text.own }), x);
      }),
    );
    chosen.hidden = picks.length === 0;
    count.textContent = `${o.text.hint} · ${picks.length}/${o.max}`;
    submit.disabled = picks.length < Math.max(1, o.min) || picks.length > o.max;
  };

  const refresh = () => {
    renderPicks();
    renderList();
  };

  const added = (label: string) => {
    input.value = '';
    status.textContent = o.text.added(label);
    refresh();
    if (picks.length >= o.max) submit.focus();
    else input.focus();
  };

  function choose(it: SearchItem) {
    if (picks.length >= o.max) return;
    if (!isPicked(it)) picks.push({ key: it.key, label: it.label });
    added(it.label);
  }

  function addOwn(title: string) {
    if (picks.length >= o.max) return;
    const listed = o.match(title);
    if (listed) return choose(listed);
    if (!picks.some((p) => !p.key && o.sameTitle(p.label, title))) picks.push({ key: null, label: title.slice(0, o.maxLength) });
    added(title);
  }

  input.addEventListener('input', renderList);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!rows.length) return;
      e.preventDefault();
      setActive(active < 0 ? (e.key === 'ArrowDown' ? 0 : rows.length - 1) : active + (e.key === 'ArrowDown' ? 1 : -1));
    } else if (e.key === 'Enter') {
      e.preventDefault(); // never submits the form from the search box
      rows[active]?.run();
    } else if (e.key === 'Escape' && input.value) {
      e.preventDefault();
      e.stopPropagation(); // clears the box instead of closing the dialog
      input.value = '';
      renderList();
    }
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    o.onSubmit({ options: picks.filter((p) => p.key).map((p) => p.key!), custom: picks.filter((p) => !p.key).map((p) => p.label) });
  });

  form.append(
    chosen,
    wrap,
    o.help ? h('p', { class: 'fg-help', attrs: { id: `${uid}-help` } }, rich(o.help)) : '',
    h('div', { class: 'fg-results-wrap' }, caption, list),
    status,
    h('div', { class: 'fg-row' }, count, h('div', { class: 'fg-row-go' }, o.skip ? skipButton(o.skip, () => (submit.disabled = true)) : null, submit)),
  );
  refresh();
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
  /** Default: 'words' when type is 'text', else 'off'. */
  autocapitalize?: string;
  submitLabel: string;
  /** Optional questions: a "skip this one" link under the field. */
  skip?: SkipOption;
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
      autocapitalize: o.autocapitalize ?? (o.type === 'text' ? 'words' : 'off'),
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
    o.skip ? h('div', { class: 'fg-row fg-row-links' }, skipButton(o.skip, () => (go.disabled = true))) : null,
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
