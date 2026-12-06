/**
 * Froggy's action registry. The database refers to actions by id (question `leadAction`, option
 * `action`, chapter `action`); unknown ids fall back to `hop`, so content can never break him.
 */
import type { EyeFx, FloatKind, Wearable } from './props.ts';

export type Move =
  | 'hop' | 'doubleHop' | 'spin' | 'backflip' | 'wiggle' | 'shake' | 'tilt' | 'nod' | 'bounce'
  | 'jump' | 'sink' | 'shiver' | 'wobble' | 'peek' | 'enter' | 'gulp';

export type Lids = 'wink' | 'squint' | 'sleepy' | 'sad';

export interface ActionDef {
  move?: Move;
  lids?: Lids;
  eyeFx?: EyeFx;
  wear?: Wearable;
  float?: FloatKind | FloatKind[];
  /** Comic burst words (one picked at random). */
  burst?: string[];
  tongue?: boolean;
  /** How long eye effects / wearables stay (ms). */
  hold?: number;
}

export const ACTIONS = {
  hop: { move: 'hop' },
  double_hop: { move: 'doubleHop', burst: ['BOING!', 'BOING BOING'] },
  spin: { move: 'spin', float: 'sparkle' },
  backflip: { move: 'backflip', float: 'sparkle', burst: ['WHEE!', 'FLIP!'] },
  dance: { move: 'wiggle', float: ['note', 'note2'] },
  laugh: { move: 'shake', lids: 'squint', burst: ['LOL', 'HAHA', 'LMAO'] },
  think: { move: 'tilt', float: 'question' },
  tilt: { move: 'tilt' },
  love: { move: 'bounce', eyeFx: 'hearts', float: 'heart' },
  cool: { move: 'nod', wear: 'sunglasses', burst: ['SLAY', 'COOL'] },
  shock: { move: 'jump', float: 'exclaim', burst: ['WHAT?!', 'OMG'] },
  sleepy: { move: 'sink', lids: 'sleepy', float: 'z' },
  nervous: { move: 'shiver', float: 'sweat' },
  sad: { move: 'sink', lids: 'sad', float: 'sweat' },
  party: { move: 'hop', wear: 'partyHat', float: 'sparkle', burst: ['PARTY!', 'YAY!'] },
  nerd: { move: 'nod', wear: 'nerdGlasses', burst: ['BIG BRAIN', 'NERD'] },
  chai: { move: 'tilt', wear: 'chai', burst: ['SIP SIP'] },
  music: { move: 'wiggle', wear: 'headphones', float: ['note', 'note2'] },
  idea: { move: 'jump', float: 'bulb', burst: ['OOH!', 'IDEA!'] },
  wink: { move: 'nod', lids: 'wink' },
  dizzy: { move: 'wobble', eyeFx: 'dizzy' },
  crown: { move: 'hop', wear: 'crown', float: 'sparkle', burst: ['ICON', 'ROYALTY'] },
  peek: { move: 'peek' },
  tongue: { tongue: true },
  // used by the app itself
  starstruck: { move: 'bounce', eyeFx: 'stars', float: 'sparkle', burst: ['SAME!!', 'YESSS'] },
  enter: { move: 'enter' },
} satisfies Record<string, ActionDef>;

export type ActionId = keyof typeof ACTIONS;

export function resolveAction(id: string | null | undefined): ActionDef {
  return (id && (ACTIONS as Record<string, ActionDef>)[id]) || ACTIONS.hop;
}

/** Transform-only keyframes (pivot: the feet). */
export const MOVES: Record<Move, { frames: Keyframe[]; ms: number; origin?: string; easing?: string }> = {
  hop: {
    ms: 620,
    frames: [
      { transform: 'translateY(0) scale(1,1)' },
      { transform: 'translateY(0) scale(1.06,.92)', offset: 0.15 },
      { transform: 'translateY(-14%) scale(.96,1.05)', offset: 0.45 },
      { transform: 'translateY(0) scale(1.05,.95)', offset: 0.8 },
      { transform: 'translateY(0) scale(1,1)' },
    ],
  },
  doubleHop: {
    ms: 980,
    frames: [
      { transform: 'translateY(0) scale(1,1)' },
      { transform: 'translateY(0) scale(1.06,.92)', offset: 0.08 },
      { transform: 'translateY(-12%) scale(.97,1.04)', offset: 0.24 },
      { transform: 'translateY(0) scale(1.06,.93)', offset: 0.42 },
      { transform: 'translateY(-18%) scale(.96,1.05)', offset: 0.64 },
      { transform: 'translateY(0) scale(1.05,.95)', offset: 0.86 },
      { transform: 'translateY(0) scale(1,1)' },
    ],
  },
  spin: {
    ms: 900,
    frames: [
      { transform: 'translateY(0) rotateY(0deg)' },
      { transform: 'translateY(-10%) rotateY(180deg)', offset: 0.5 },
      { transform: 'translateY(0) rotateY(360deg)' },
    ],
  },
  backflip: {
    ms: 1050,
    origin: '50% 55%',
    easing: 'cubic-bezier(.3,.7,.4,1)',
    frames: [
      { transform: 'translateY(0) rotate(0deg) scale(1,1)' },
      { transform: 'translateY(2%) rotate(0deg) scale(1.06,.9)', offset: 0.12 },
      { transform: 'translateY(-26%) rotate(-200deg) scale(.95,1.04)', offset: 0.55 },
      { transform: 'translateY(-4%) rotate(-350deg) scale(1,1)', offset: 0.85 },
      { transform: 'translateY(0) rotate(-360deg) scale(1,1)' },
    ],
  },
  wiggle: {
    ms: 1200,
    frames: [
      { transform: 'rotate(0) translateX(0)' },
      { transform: 'rotate(-7deg) translateX(-3%)', offset: 0.16 },
      { transform: 'rotate(7deg) translateX(3%)', offset: 0.33 },
      { transform: 'rotate(-7deg) translateX(-3%)', offset: 0.5 },
      { transform: 'rotate(7deg) translateX(3%)', offset: 0.67 },
      { transform: 'rotate(-4deg) translateX(-1%)', offset: 0.84 },
      { transform: 'rotate(0) translateX(0)' },
    ],
  },
  shake: {
    ms: 760,
    frames: [
      { transform: 'translate(0,0) rotate(0)' },
      { transform: 'translate(-2%,-1%) rotate(-2deg)', offset: 0.12 },
      { transform: 'translate(2%,0) rotate(2deg)', offset: 0.25 },
      { transform: 'translate(-2%,-1%) rotate(-2deg)', offset: 0.37 },
      { transform: 'translate(2%,0) rotate(2deg)', offset: 0.5 },
      { transform: 'translate(-1.5%,-1%) rotate(-1deg)', offset: 0.62 },
      { transform: 'translate(1.5%,0) rotate(1deg)', offset: 0.75 },
      { transform: 'translate(0,0) rotate(0)' },
    ],
  },
  tilt: {
    ms: 1300,
    easing: 'cubic-bezier(.34,1.56,.64,1)',
    frames: [
      { transform: 'rotate(0)' },
      { transform: 'rotate(-9deg)', offset: 0.25 },
      { transform: 'rotate(-9deg)', offset: 0.75 },
      { transform: 'rotate(0)' },
    ],
  },
  nod: {
    ms: 700,
    frames: [
      { transform: 'translateY(0) rotate(0)' },
      { transform: 'translateY(2%) rotate(3deg)', offset: 0.3 },
      { transform: 'translateY(-1%) rotate(-1deg)', offset: 0.6 },
      { transform: 'translateY(0) rotate(0)' },
    ],
  },
  bounce: {
    ms: 900,
    frames: [
      { transform: 'translateY(0) scale(1)' },
      { transform: 'translateY(-6%) scale(1.04)', offset: 0.25 },
      { transform: 'translateY(0) scale(.98,1.02)', offset: 0.5 },
      { transform: 'translateY(-3%) scale(1.02)', offset: 0.75 },
      { transform: 'translateY(0) scale(1)' },
    ],
  },
  jump: {
    ms: 480,
    frames: [
      { transform: 'translateY(0) scale(1,1)' },
      { transform: 'translateY(-9%) scale(1.06,1.06)', offset: 0.35 },
      { transform: 'translateY(0) scale(1.03,.97)', offset: 0.75 },
      { transform: 'translateY(0) scale(1,1)' },
    ],
  },
  sink: {
    ms: 1500,
    frames: [
      { transform: 'translateY(0) scale(1,1)' },
      { transform: 'translateY(5%) scale(1.03,.95)', offset: 0.3 },
      { transform: 'translateY(5%) scale(1.03,.95)', offset: 0.7 },
      { transform: 'translateY(0) scale(1,1)' },
    ],
  },
  shiver: {
    ms: 900,
    frames: Array.from({ length: 13 }, (_, i) => ({
      transform: i === 0 || i === 12 ? 'translateX(0)' : `translateX(${i % 2 ? -1.4 : 1.4}%)`,
    })),
  },
  wobble: {
    ms: 1400,
    frames: [
      { transform: 'rotate(0)' },
      { transform: 'rotate(-6deg)', offset: 0.2 },
      { transform: 'rotate(5deg)', offset: 0.45 },
      { transform: 'rotate(-4deg)', offset: 0.7 },
      { transform: 'rotate(0)' },
    ],
  },
  peek: {
    ms: 1100,
    easing: 'cubic-bezier(.34,1.56,.64,1)',
    frames: [
      { transform: 'translateY(0)' },
      { transform: 'translateY(58%)', offset: 0.35 },
      { transform: 'translateY(58%)', offset: 0.55 },
      { transform: 'translateY(0)' },
    ],
  },
  enter: {
    ms: 900,
    easing: 'cubic-bezier(.34,1.56,.64,1)',
    frames: [
      { transform: 'translateY(105%) scale(1,1)', opacity: 0 },
      { transform: 'translateY(60%)', opacity: 1, offset: 0.25 },
      { transform: 'translateY(-6%) scale(.97,1.04)', offset: 0.7 },
      { transform: 'translateY(0) scale(1,1)', opacity: 1 },
    ],
  },
  gulp: {
    ms: 520,
    frames: [
      { transform: 'scale(1,1)' },
      { transform: 'scale(1.06,.93)', offset: 0.4 },
      { transform: 'scale(.98,1.03)', offset: 0.75 },
      { transform: 'scale(1,1)' },
    ],
  },
};
