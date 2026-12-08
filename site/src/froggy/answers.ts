/**
 * Answer helpers shared by the controller, the controls and the mock backend: the rules mirror
 * api.save_answer (migrations/…_questionnaire_v2.sql), which stays the source of truth.
 */
import type { AnswerDTO, OptionDTO, QuestionDTO } from '@shared/contract.ts';
import type { AnswerBody } from './backend.ts';

/** An answer as Froggy holds it locally (the server's AnswerDTO without the timestamp). */
export type LocalAnswer = Pick<AnswerDTO, 'options' | 'scale'> & {
  text?: string | null;
  custom?: string[];
  skipped?: boolean;
};

export const isOptional = (q: Pick<QuestionDTO, 'required'>): boolean => q.required === false;

/** Same as private.clean_text: no control characters, single spaces, trimmed; '' → null. */
export function cleanText(s: string | null | undefined): string | null {
  // eslint-disable-next-line no-control-regex
  const t = (s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return t || null;
}

/** Same as private.title_key: lower case, no spaces or punctuation ("3 Idiots!!" = "3idiots"). */
export const titleKey = (s: string): string => s.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');

/** The listed option a typed title stands for (by its name or an alias), if any. */
export function matchOption(options: readonly OptionDTO[], text: string): OptionDTO | undefined {
  const k = titleKey(text);
  if (!k) return undefined;
  return options.find((o) => titleKey(o.label) === k || (o.meta?.aka ?? []).some((a) => titleKey(a) === k));
}

const words = (s: string): string[] => s.toLowerCase().split(/[\s\p{P}\p{S}]+/u).filter(Boolean);

/**
 * Options matching a search, best first: exact name · name starts with it · a word starts with
 * it · contains it. Aliases count as names ("ddlj", "kgf"). Ties keep list order.
 */
export function searchOptions(options: readonly OptionDTO[], query: string, limit = 6): OptionDTO[] {
  const qk = titleKey(query);
  if (!qk) return [];
  const qw = words(query);
  const scored: Array<{ o: OptionDTO; score: number; i: number }> = [];
  options.forEach((o, i) => {
    let best = Infinity;
    for (const name of [o.label, ...(o.meta?.aka ?? [])]) {
      const nk = titleKey(name);
      const nw = words(name);
      const score = nk === qk ? 0
        : nk.startsWith(qk) ? 1
        : qw.every((w) => nw.some((x) => x.startsWith(w))) ? 2
        : nk.includes(qk) ? 3
        : Infinity;
      best = Math.min(best, score);
    }
    if (best < Infinity) scored.push({ o, score: best, i });
  });
  return scored.sort((a, b) => a.score - b.score || a.i - b.i).slice(0, limit).map((x) => x.o);
}

/** "2009 · movie · bollywood" */
export function optionMetaLine(o: OptionDTO): string {
  const m = o.meta;
  if (!m) return '';
  return [m.year, m.type, m.origin].filter((x) => x != null && x !== '').join(' · ');
}

/**
 * A search answer as the server stores it: own entries that match a listed title become picks;
 * picks in list order, own entries cleaned and de-duplicated (first spelling wins).
 */
export function normaliseSearch(q: Pick<QuestionDTO, 'options'>, keys: readonly string[], custom: readonly string[]): { options: string[]; custom: string[] } {
  const picked = new Set(keys);
  const own: string[] = [];
  const seen = new Set<string>();
  for (const raw of custom) {
    const c = cleanText(raw);
    if (!c) continue;
    const hit = matchOption(q.options, c);
    if (hit) {
      picked.add(hit.key);
      continue;
    }
    const k = titleKey(c) || c;
    if (seen.has(k)) continue;
    seen.add(k);
    own.push(c);
  }
  return { options: q.options.filter((o) => picked.has(o.key)).map((o) => o.key), custom: own };
}

/** Why a set of picks breaks the question's rules (as api.save_answer would say), or null. */
export function choiceProblem(q: Pick<QuestionDTO, 'options'>, keys: readonly string[]): 'exclusive_option' | 'option_group_conflict' | null {
  const picked = keys.map((k) => q.options.find((o) => o.key === k)).filter((o): o is OptionDTO => o != null);
  if (picked.length > 1 && picked.some((o) => o.exclusive)) return 'exclusive_option';
  const groups = picked.map((o) => o.group).filter((g): g is string => Boolean(g));
  if (new Set(groups).size !== groups.length) return 'option_group_conflict';
  return null;
}

/** The request body that saves an answer. */
export function bodyOf(a: LocalAnswer): AnswerBody {
  if (a.skipped) return { skip: true };
  if (a.scale != null) return { scale: a.scale };
  if (a.text != null) return { text: a.text };
  return a.custom?.length ? { options: a.options, custom: a.custom } : { options: a.options };
}

/** The local view of an answer from a save body (before the server confirms it). */
export function fromBody(body: AnswerBody): LocalAnswer {
  if (body.skip) return { options: [], scale: null, skipped: true };
  if (body.text !== undefined) return { options: [], scale: null, text: body.text };
  if (body.scale !== undefined) return { options: [], scale: body.scale };
  return { options: body.options ?? [], scale: null, ...(body.custom?.length ? { custom: body.custom } : {}) };
}

/** The local view of a stored answer. */
export function fromDTO(a: AnswerDTO): LocalAnswer {
  const out: LocalAnswer = { options: a.options, scale: a.scale };
  if (a.text != null) out.text = a.text;
  if (a.custom?.length) out.custom = a.custom;
  if (a.skipped) out.skipped = true;
  return out;
}

/** Same answer? (ignores the order nothing depends on) */
export function sameAnswer(a: LocalAnswer | undefined, b: LocalAnswer | undefined): boolean {
  if (!a || !b) return a === b;
  const norm = (x: LocalAnswer) => JSON.stringify([
    [...x.options].sort(), x.scale ?? null, x.text ?? null, [...(x.custom ?? [])].sort(), Boolean(x.skipped),
  ]);
  return norm(a) === norm(b);
}

/** How an answer reads back (chat echo, review list). '' = nothing yet. */
export function answerText(q: QuestionDTO, a: LocalAnswer | undefined, skippedLabel: string): string {
  if (!a) return '';
  if (a.skipped) return skippedLabel;
  if (q.kind === 'scale' && q.scale && a.scale != null) {
    return `🔋 ${Math.round(((a.scale - q.scale.min) / (q.scale.max - q.scale.min)) * 100)}%`;
  }
  if (q.kind === 'text') return a.text ?? '';
  const picked = a.options
    .map((k) => q.options.find((o) => o.key === k))
    .filter((o): o is OptionDTO => o != null)
    .map((o) => `${o.emoji ? `${o.emoji} ` : ''}${o.label}`);
  return [...picked, ...(a.custom ?? [])].join(' · ');
}
