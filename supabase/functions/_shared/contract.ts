/**
 * The Froggy API contract — request schemas (Zod, used by the Edge Function) and response DTO
 * types (used by both sides). The browser imports only *types* from here, so Zod never lands in
 * the client bundle; runtime checks in the browser use ./rules.ts.
 */
import { z } from 'zod';
import {
  AGE_BRACKETS, CITY_OTHER_MAX, CITY_SLUG_RE, E164_RE, GENDERS, KEY_RE, LANGUAGES,
  MAX_LANGUAGES, NAME_MAX, TABLE_PREFS, type Trait, cleanName, isValidName,
} from './rules.ts';

/* ------------------------------------------------------------------ requests */

export const KeySchema = z.string().regex(KEY_RE, 'invalid_key');
export const UuidSchema = z.uuid();
export const SlugSchema = z.string().regex(/^[a-z0-9-]{2,40}$/, 'invalid_slug');

export const SaveAnswerBody = z.strictObject({
  options: z.array(KeySchema).max(12).optional(),
  scale: z.number().int().min(-1000).max(1000).optional(),
  next: KeySchema.nullable().optional(),
}).refine((b) => (b.options === undefined) !== (b.scale === undefined), {
  message: 'send exactly one of options or scale',
});

export const ProgressBody = z.strictObject({ question: KeySchema });

export const ProfilePatchBody = z.strictObject({
  displayName: z.string().max(NAME_MAX * 2).transform(cleanName).refine(isValidName, 'invalid_name').optional(),
  citySlug: z.string().regex(CITY_SLUG_RE).nullable().optional(),
  cityOther: z.string().trim().min(1).max(CITY_OTHER_MAX).nullable().optional(),
  ageBracket: z.enum(AGE_BRACKETS).optional(),
  gender: z.enum(GENDERS).optional(),
  tablePref: z.enum(TABLE_PREFS).nullable().optional(),
  languages: z.array(z.enum(LANGUAGES)).min(1).max(MAX_LANGUAGES).optional(),
  whatsapp: z.string().regex(E164_RE, 'invalid_phone').optional(),
  acceptRules: z.literal(true).optional(),
}).refine((b) => Object.keys(b).length > 0, { message: 'empty_patch' })
  .refine((b) => !(b.citySlug && b.cityOther), { message: 'city_conflict' });

export const AdminListQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().max(200).optional(),
  city: z.string().regex(CITY_SLUG_RE).optional(),
  status: z.enum(['in_progress', 'submitted']).optional(),
});

export type SaveAnswerInput = z.infer<typeof SaveAnswerBody>;
export type ProfilePatch = z.input<typeof ProfilePatchBody>;

/* ----------------------------------------------------------------- responses */

export type QuestionKind = 'single' | 'multi' | 'this_or_that' | 'scale';

export interface ReactionDTO {
  text: string;
  action: string;
}

export interface OptionDTO {
  key: string;
  label: string;
  emoji: string | null;
  reaction: string | null;
  action: string | null;
}

export interface ScaleDTO {
  min: number;
  max: number;
  step: number;
  initial: number;
  left: string;
  right: string;
  /** Ordered by `upTo` ascending; the first bucket with value <= upTo wins. */
  reactions: Array<ReactionDTO & { upTo: number }>;
}

export interface QuestionDTO {
  key: string;
  chapter: string;
  kind: QuestionKind;
  prompt: string;
  lead: string | null;
  leadAction: string | null;
  minSelect: number;
  maxSelect: number;
  scale: ScaleDTO | null;
  /** Reaction after a multi-select "continue". */
  reaction: ReactionDTO | null;
  options: OptionDTO[];
}

export interface ChapterDTO {
  key: string;
  title: string;
  emoji: string;
  intro: string;
  action: string;
}

export interface CityDTO {
  slug: string;
  name: string;
  status: 'live' | 'next' | 'waitlist';
}

export interface QuestionnaireDTO {
  slug: string;
  version: number;
  title: string;
  estimatedMinutes: number;
  chapters: ChapterDTO[];
  questions: QuestionDTO[];
  cities: CityDTO[];
}

export interface AnswerDTO {
  options: string[];
  scale: number | null;
  updatedAt: string;
}

export interface ProgressDTO {
  answered: number;
  total: number;
}

export interface ArchetypeDTO {
  key: string;
  name: string;
  emoji: string;
  blurb: string;
}

export interface ResultDTO {
  traits: Record<Trait, number>;
  tags: Record<string, string[]>;
  archetype: ArchetypeDTO | null;
}

export type ResponseStatus = 'in_progress' | 'submitted';

export interface ResponseDTO {
  id: string;
  version: number;
  status: ResponseStatus;
  currentQuestionKey: string | null;
  startedAt: string;
  submittedAt: string | null;
  lockedAt: string | null;
  answers: Record<string, AnswerDTO>;
  progress: ProgressDTO;
  result: ResultDTO | null;
}

export interface ProfileDTO {
  displayName: string | null;
  citySlug: string | null;
  cityOther: string | null;
  ageBracket: string | null;
  gender: string | null;
  tablePref: string | null;
  languages: string[];
  whatsapp: string | null;
  rulesVersion: string | null;
  rulesAcceptedAt: string | null;
}

export interface UserDTO {
  id: string;
  isAnonymous: boolean;
  email: string | null;
}

export interface MeDTO {
  user: UserDTO;
  profile: ProfileDTO | null;
  response: ResponseDTO | null;
}

export interface SaveAnswerResultDTO {
  status: ResponseStatus;
  currentQuestionKey: string | null;
  progress: ProgressDTO;
  result: ResultDTO | null;
}

export interface AdminResponseItemDTO {
  responseId: string;
  userId: string;
  email: string | null;
  status: ResponseStatus;
  version: number;
  startedAt: string;
  submittedAt: string | null;
  lastActivityAt: string;
  profile: ProfileDTO | null;
  answers: Record<string, AnswerDTO>;
  result: ResultDTO | null;
}

export interface AdminListDTO {
  items: AdminResponseItemDTO[];
  nextCursor: string | null;
}

/* -------------------------------------------------------------------- errors */

export type ErrorCode =
  | 'bad_request'
  | 'validation_failed'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'locked'
  | 'incomplete'
  | 'payload_too_large'
  | 'rate_limited'
  | 'internal';

export interface ErrorEnvelope {
  error: {
    code: ErrorCode;
    message: string;
    details?: unknown;
    requestId: string;
  };
}
