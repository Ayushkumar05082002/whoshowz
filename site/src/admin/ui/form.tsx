/**
 * Form fields and a small form-state hook. Validation uses the same Zod schemas as the Edge
 * Function (_shared/admin-contract.ts), so a form shows the server's rules before it sends.
 */
import type { ComponentChildren } from 'preact';
import { useId, useMemo, useState } from 'preact/hooks';
import type { z } from 'zod';
import { fromIstInput, toIstInput } from '../format.ts';

/* ------------------------------------------------------------------ state */

export interface FormState<T extends Record<string, unknown>> {
  values: T;
  set: <K extends keyof T>(k: K, v: T[K]) => void;
  setMany: (patch: Partial<T>) => void;
  errors: Record<string, string>;
  setErrors: (e: Record<string, string>) => void;
  /** Keys whose value differs from the initial one. */
  changed: (keyof T)[];
  dirty: boolean;
  reset: (to?: T) => void;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export function useForm<T extends Record<string, unknown>>(initial: T): FormState<T> {
  const [base, setBase] = useState(initial);
  const [values, setValues] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const changed = useMemo(() => (Object.keys(values) as (keyof T)[]).filter((k) => !same(values[k], base[k])), [values, base]);
  return {
    values,
    set: (k, v) => {
      setValues((old) => ({ ...old, [k]: v }));
      if (errors[k as string]) setErrors(({ [k as string]: _, ...rest }) => rest);
    },
    setMany: (patch) => setValues((old) => ({ ...old, ...patch })),
    errors,
    setErrors,
    changed,
    dirty: changed.length > 0,
    reset: (to) => {
      const v = to ?? base;
      setBase(v);
      setValues(v);
      setErrors({});
    },
  };
}

/** Zod issues → { path: message } (first message per field). */
/** zod's default wording ("Too small: expected string to have >=3 characters") in hq's voice; custom messages pass through. */
export function issueText(i: z.core.$ZodIssue): string {
  // hq's own messages are lowercase ("3–60 lowercase letters…"); zod's defaults start with a capital
  if (!/^[A-Z]/.test(i.message)) return i.message;
  const n = (v: unknown) => Number(v);
  switch (i.code) {
    case 'too_small':
      if (i.origin === 'string') return n(i.minimum) <= 1 ? 'required' : `at least ${n(i.minimum)} characters`;
      if (i.origin === 'array' || i.origin === 'set') return n(i.minimum) <= 1 ? 'pick at least one' : `pick at least ${n(i.minimum)}`;
      return `at least ${n(i.minimum)}`;
    case 'too_big':
      if (i.origin === 'string') return `at most ${n(i.maximum)} characters`;
      if (i.origin === 'array' || i.origin === 'set') return `pick at most ${n(i.maximum)}`;
      return `at most ${n(i.maximum)}`;
    case 'invalid_type':
      return i.input === undefined || i.input === null || i.input === '' ? 'required' : i.expected === 'number' ? 'a number' : 'not valid';
    case 'invalid_value':
      return 'pick one of the options';
    case 'invalid_format':
      return i.format === 'email' ? 'an email address' : i.format === 'datetime' ? 'pick a date and time' : i.format === 'url' ? 'a full link (https://…)' : 'not valid';
    case 'unrecognized_keys':
      return 'unexpected field';
    default:
      return 'not valid';
  }
}

export function zodErrors(err: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const i of err.issues) {
    const k = i.path.filter((p) => p !== 'patch').join('.') || '_';
    out[k] ??= issueText(i);
  }
  return out;
}

/* ------------------------------------------------------------------ fields */

export function Field({ label, hint, error, children, id, required, optional, class: cls }: {
  label: ComponentChildren; hint?: ComponentChildren; error?: string; children: (id: string, describedBy: string | undefined) => ComponentChildren;
  id?: string; required?: boolean; optional?: boolean; class?: string;
}) {
  const auto = useId();
  const fid = id ?? auto;
  const hintId = hint ? `${fid}-hint` : undefined;
  const errId = error ? `${fid}-err` : undefined;
  const describedBy = [hintId, errId].filter(Boolean).join(' ') || undefined;
  return (
    <div class={`field${error ? ' has-error' : ''}${cls ? ` ${cls}` : ''}`}>
      <label for={fid}>
        {label}
        {required ? <span class="req" aria-hidden="true"> *</span> : null}
        {optional ? <span class="opt"> optional</span> : null}
      </label>
      {children(fid, describedBy)}
      {hint ? <p class="hint" id={hintId}>{hint}</p> : null}
      {error ? <p class="field-error" id={errId}>{error}</p> : null}
    </div>
  );
}

interface InputProps {
  label: ComponentChildren; value: string; onValue: (v: string) => void; error?: string; hint?: ComponentChildren;
  required?: boolean; optional?: boolean; prefix?: string; class?: string;
  type?: 'text' | 'email' | 'time' | 'tel' | 'url'; placeholder?: string; maxLength?: number; disabled?: boolean;
  inputMode?: 'text' | 'decimal' | 'numeric' | 'email' | 'tel'; autoComplete?: string; autoFocus?: boolean;
}

export function TextField({ label, value, onValue, error, hint, required, optional, prefix, class: cls, type = 'text', placeholder, maxLength, disabled, inputMode, autoComplete, autoFocus }: InputProps) {
  return (
    <Field label={label} hint={hint} error={error} required={required} optional={optional} class={cls}>
      {(id, describedBy) => (
        <div class={`input-wrap${prefix ? ' has-prefix' : ''}`}>
          {prefix ? <span class="input-prefix" aria-hidden="true">{prefix}</span> : null}
          <input
            id={id}
            class="input"
            value={value}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
            required={required}
            type={type as 'text'}
            placeholder={placeholder}
            maxLength={maxLength}
            disabled={disabled}
            inputMode={inputMode}
            autoComplete={autoComplete}
            autoFocus={autoFocus}
            onInput={(e) => onValue(e.currentTarget.value)}
          />
        </div>
      )}
    </Field>
  );
}

export function TextArea({ label, value, onValue, error, hint, required, optional, maxLength, rows = 4 }: {
  label: ComponentChildren; value: string; onValue: (v: string) => void; error?: string; hint?: ComponentChildren;
  required?: boolean; optional?: boolean; maxLength?: number; rows?: number;
}) {
  return (
    <Field
      label={label}
      error={error}
      required={required}
      optional={optional}
      hint={
        <>
          {hint ? <span>{hint}</span> : null}
          {maxLength ? <span class={`counter${value.length > maxLength ? ' is-over' : ''}`}>{value.length}/{maxLength}</span> : null}
        </>
      }
    >
      {(id, describedBy) => (
        <textarea id={id} class="input textarea" rows={rows} value={value} aria-invalid={error ? true : undefined} aria-describedby={describedBy} onInput={(e) => onValue(e.currentTarget.value)} />
      )}
    </Field>
  );
}

export interface Option<V extends string = string> { value: V; label: string; disabled?: boolean }

export function SelectField<V extends string>({ label, value, onValue, options, error, hint, required, optional, placeholder }: {
  label: ComponentChildren; value: V | ''; onValue: (v: V) => void; options: Option<V>[]; error?: string; hint?: ComponentChildren;
  required?: boolean; optional?: boolean; placeholder?: string;
}) {
  return (
    <Field label={label} hint={hint} error={error} required={required} optional={optional}>
      {(id, describedBy) => (
        <select id={id} class="input select" value={value} aria-invalid={error ? true : undefined} aria-describedby={describedBy} onChange={(e) => onValue(e.currentTarget.value as V)}>
          {placeholder !== undefined ? <option value="">{placeholder}</option> : null}
          {options.map((o) => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>)}
        </select>
      )}
    </Field>
  );
}

/** A compact select for filter bars. */
export function FilterSelect<V extends string>({ label, value, onValue, options, all = 'all' }: {
  label: string; value: V | ''; onValue: (v: V | '') => void; options: Option<V>[]; all?: string;
}) {
  const id = useId();
  return (
    <span class="filter">
      <label for={id} class="filter-label">{label}</label>
      <select id={id} class="input select input-sm" value={value} onChange={(e) => onValue(e.currentTarget.value as V | '')}>
        <option value="">{all}</option>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </span>
  );
}

/** Pick several (languages, tags, ages): a row of toggle chips. */
export function MultiChip<V extends string>({ label, value, onValue, options, error, hint, max, required }: {
  label: ComponentChildren; value: V[]; onValue: (v: V[]) => void; options: Option<V>[]; error?: string; hint?: ComponentChildren; max?: number; required?: boolean;
}) {
  const id = useId();
  return (
    <fieldset class={`field${error ? ' has-error' : ''}`} aria-describedby={error ? `${id}-err` : undefined}>
      <legend>
        {label}
        {required ? <span class="req" aria-hidden="true"> *</span> : null}
      </legend>
      <div class="chips">
        {options.map((o) => {
          const on = value.includes(o.value);
          const full = !on && max !== undefined && value.length >= max;
          return (
            <button
              key={o.value}
              type="button"
              class="chip"
              aria-pressed={on}
              disabled={full || o.disabled}
              onClick={() => onValue(on ? value.filter((x) => x !== o.value) : [...value, o.value])}
            >
              {on ? <span aria-hidden="true">✓ </span> : null}
              {o.label}
            </button>
          );
        })}
      </div>
      {hint ? <p class="hint">{hint}</p> : null}
      {error ? <p class="field-error" id={`${id}-err`}>{error}</p> : null}
    </fieldset>
  );
}

/** A date and time in IST, whatever the browser's time zone. Value: ISO with +05:30, or null. */
export function DateTimeIST({ label, value, onValue, error, hint, required, optional, min }: {
  label: ComponentChildren; value: string | null; onValue: (iso: string | null) => void; error?: string; hint?: ComponentChildren;
  required?: boolean; optional?: boolean; min?: string | null;
}) {
  return (
    <Field label={<>{label} <span class="tz">IST</span></>} hint={hint} error={error} required={required} optional={optional}>
      {(id, describedBy) => (
        <input
          id={id}
          type="datetime-local"
          class="input"
          value={toIstInput(value)}
          min={min ? toIstInput(min) : undefined}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          onInput={(e) => onValue(fromIstInput(e.currentTarget.value))}
        />
      )}
    </Field>
  );
}

/** Rupees in the box, paise in the value. */
export function MoneyField({ label, paise, onPaise, error, hint, required }: {
  label: ComponentChildren; paise: number | null; onPaise: (p: number | null) => void; error?: string; hint?: ComponentChildren; required?: boolean;
}) {
  const [text, setText] = useState(paise === null ? '' : String(paise / 100));
  const shown = paise === null ? text : Number(text) * 100 === paise ? text : String(paise / 100);
  return (
    <TextField
      label={label}
      error={error}
      hint={hint}
      required={required}
      prefix="₹"
      inputMode="decimal"
      value={shown}
      onValue={(v) => {
        setText(v);
        const clean = v.replace(/[,\s₹]/g, '');
        if (clean === '') return onPaise(null);
        const n = Number(clean);
        onPaise(Number.isFinite(n) ? Math.round(n * 100) : null);
      }}
    />
  );
}

export function NumberField({ label, value, onValue, error, hint, required, min, max, suffix }: {
  label: ComponentChildren; value: number | null; onValue: (n: number | null) => void; error?: string; hint?: ComponentChildren;
  required?: boolean; min?: number; max?: number; suffix?: string;
}) {
  return (
    <Field label={label} hint={hint} error={error} required={required}>
      {(id, describedBy) => (
        <div class="input-wrap has-suffix">
          <input
            id={id}
            type="number"
            class="input"
            inputMode="numeric"
            min={min}
            max={max}
            value={value ?? ''}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
            onInput={(e) => {
              const v = e.currentTarget.value;
              onValue(v === '' ? null : Math.trunc(Number(v)));
            }}
          />
          {suffix ? <span class="input-suffix" aria-hidden="true">{suffix}</span> : null}
        </div>
      )}
    </Field>
  );
}

/** −2..2 slider with named ends. */
export function Slider({ label, value, onValue, left, right, hint }: {
  label: ComponentChildren; value: number; onValue: (n: number) => void; left: string; right: string; hint?: ComponentChildren;
}) {
  return (
    <Field label={label} hint={hint}>
      {(id, describedBy) => (
        <div class="slider">
          <span class="slider-end">{left}</span>
          <input
            id={id}
            type="range"
            min={-2}
            max={2}
            step={1}
            value={value}
            aria-describedby={describedBy}
            aria-valuetext={`${value > 0 ? '+' : ''}${value} (${value < 0 ? left : value > 0 ? right : 'middle'})`}
            onInput={(e) => onValue(Number(e.currentTarget.value))}
          />
          <span class="slider-end">{right}</span>
        </div>
      )}
    </Field>
  );
}

export function Toggle({ label, checked, onChange, hint, disabled }: { label: ComponentChildren; checked: boolean; onChange: (v: boolean) => void; hint?: ComponentChildren; disabled?: boolean }) {
  const id = useId();
  return (
    <div class="toggle-field">
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        class="switch"
        disabled={disabled}
        aria-describedby={hint ? `${id}-hint` : undefined}
        onClick={() => onChange(!checked)}
      >
        <span class="switch-knob" />
      </button>
      <div>
        <label for={id} class="toggle-label">{label}</label>
        {hint ? <p class="hint" id={`${id}-hint`}>{hint}</p> : null}
      </div>
    </div>
  );
}

export function Checkbox({ label, checked, onChange, hint }: { label: ComponentChildren; checked: boolean; onChange: (v: boolean) => void; hint?: ComponentChildren }) {
  const id = useId();
  return (
    <div class="check-field">
      <input id={id} type="checkbox" checked={checked} onChange={(e) => onChange(e.currentTarget.checked)} />
      <div>
        <label for={id}>{label}</label>
        {hint ? <p class="hint">{hint}</p> : null}
      </div>
    </div>
  );
}

export function SearchInput({ value, onValue, placeholder = 'search', label = 'search' }: { value: string; onValue: (v: string) => void; placeholder?: string; label?: string }) {
  const [text, setText] = useState(value);
  const [timer, setTimer] = useState<ReturnType<typeof setTimeout> | null>(null);
  return (
    <span class="search">
      <svg class="ic search-ic" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
        <path d="M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM21 21l-4.3-4.3" />
      </svg>
      <input
        type="search"
        class="input input-sm"
        aria-label={label}
        placeholder={placeholder}
        value={text}
        onInput={(e) => {
          const v = e.currentTarget.value;
          setText(v);
          if (timer) clearTimeout(timer);
          setTimer(setTimeout(() => onValue(v.trim()), 300));
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            if (timer) clearTimeout(timer);
            onValue(text.trim());
          }
        }}
      />
    </span>
  );
}

export const FormGrid = ({ children, cols = 2 }: { children: ComponentChildren; cols?: 1 | 2 | 3 }) => <div class={`form-grid cols-${cols}`}>{children}</div>;
export const FormSection = ({ title, sub, children, id }: { title: string; sub?: ComponentChildren; children: ComponentChildren; id?: string }) => (
  <section class="form-section" id={id} aria-labelledby={id ? `${id}-h` : undefined}>
    <div class="form-section-h">
      <h3 id={id ? `${id}-h` : undefined}>{title}</h3>
      {sub ? <p class="hint">{sub}</p> : null}
    </div>
    <div class="form-section-body">{children}</div>
  </section>
);
