/**
 * Comic props in the brand palette (ink outlines, neon/sky/white fills). Static SVG strings —
 * never built from user or database input.
 */
import { EYE_GAP, EYES_MID } from './geometry.ts';

const INK = '#0B0B0C';
const NEON = '#FFE903';
const NEON2 = '#EEDB04';
const SKY = '#1B9FF5';
const PINK = '#FF5C8A';

const txt = (ch: string, fill: string, size = 64) =>
  `<svg viewBox="0 0 60 72" aria-hidden="true"><text x="30" y="58" text-anchor="middle" font-family="Inter Tight, system-ui, sans-serif" font-weight="900" font-style="italic" font-size="${size}" fill="${fill}" stroke="${INK}" stroke-width="4" paint-order="stroke" stroke-linejoin="round">${ch}</text></svg>`;

/** Things Froggy wears. `box` positions them on the image (% of width/height). */
export const WEARABLES = {
  partyHat: {
    svg: `<svg viewBox="0 0 60 72" aria-hidden="true"><path d="M30 9 53 62Q30 70 7 62Z" fill="${NEON}" stroke="${INK}" stroke-width="3.5" stroke-linejoin="round"/><path d="M20 36q10 4 20 0M13 50q17 6 34 0" fill="none" stroke="${SKY}" stroke-width="5" stroke-linecap="round"/><circle cx="30" cy="9" r="7" fill="${PINK}" stroke="${INK}" stroke-width="3"/></svg>`,
    box: { x: 56, y: 4.6, w: 25, rot: 12, ax: -50, ay: -92 },
  },
  crown: {
    svg: `<svg viewBox="0 0 80 52" aria-hidden="true"><path d="M6 44 10 12l16 16L40 6l14 22 16-16 4 32Z" fill="${NEON}" stroke="${INK}" stroke-width="3.5" stroke-linejoin="round"/><rect x="6" y="40" width="68" height="9" rx="3" fill="${NEON2}" stroke="${INK}" stroke-width="3.5"/><circle cx="40" cy="29" r="5" fill="${SKY}" stroke="${INK}" stroke-width="2.5"/><circle cx="22" cy="33" r="3.5" fill="${PINK}" stroke="${INK}" stroke-width="2"/><circle cx="58" cy="33" r="3.5" fill="${PINK}" stroke="${INK}" stroke-width="2"/></svg>`,
    box: { x: 50, y: 5, w: 34, rot: -6, ax: -50, ay: -88 },
  },
  sunglasses: {
    svg: `<svg viewBox="0 0 120 42" aria-hidden="true"><path d="M4 9h112" stroke="${INK}" stroke-width="6" stroke-linecap="round"/><path d="M8 9h44v9c0 12-9 20-22 20S8 30 8 18Zm60 0h44v9c0 12-9 20-22 20s-22-8-22-20Z" fill="${INK}"/><path d="M16 15h11M76 15h11" stroke="#fff" stroke-width="3.5" stroke-linecap="round" opacity=".85"/></svg>`,
    // lens centres sit at 25% / 75% of the svg width → width = 2 × eye gap
    box: { x: EYES_MID.x, y: EYES_MID.y + 0.6, w: EYE_GAP * 2, rot: 0, ax: -50, ay: -42 },
  },
  nerdGlasses: {
    svg: `<svg viewBox="0 0 120 46" aria-hidden="true"><circle cx="30" cy="23" r="19" fill="rgba(255,255,255,.28)" stroke="${INK}" stroke-width="6"/><circle cx="90" cy="23" r="19" fill="rgba(255,255,255,.28)" stroke="${INK}" stroke-width="6"/><path d="M49 21q11-8 22 0" fill="none" stroke="${INK}" stroke-width="6" stroke-linecap="round"/><path d="M19 15q5-5 11-5M79 15q5-5 11-5" stroke="#fff" stroke-width="3" fill="none" stroke-linecap="round"/></svg>`,
    box: { x: EYES_MID.x, y: EYES_MID.y, w: EYE_GAP * 2, rot: 0, ax: -50, ay: -50 },
  },
  headphones: {
    svg: `<svg viewBox="0 0 140 92" aria-hidden="true"><path d="M20 66C14 30 40 8 70 8s56 22 50 58" fill="none" stroke="${INK}" stroke-width="10" stroke-linecap="round"/><path d="M20 66C14 30 40 8 70 8s56 22 50 58" fill="none" stroke="${SKY}" stroke-width="4" stroke-linecap="round"/><rect x="4" y="50" width="26" height="38" rx="10" fill="${NEON}" stroke="${INK}" stroke-width="4"/><rect x="110" y="50" width="26" height="38" rx="10" fill="${NEON}" stroke="${INK}" stroke-width="4"/></svg>`,
    box: { x: 50.5, y: -11, w: 84, rot: 0, ax: -50, ay: 0 },
  },
  chai: {
    svg: `<svg viewBox="0 0 64 72" aria-hidden="true"><g class="fm-steam" fill="none" stroke="#fff" stroke-width="3.5" stroke-linecap="round" opacity=".9"><path d="M22 20c-4-5 4-8 0-14"/><path d="M33 20c-4-5 4-8 0-14"/><path d="M44 20c-4-5 4-8 0-14"/></g><path d="M12 28h42l-4 30c-1 6-5 9-11 9H27c-6 0-10-3-11-9Z" fill="#fff" stroke="${INK}" stroke-width="3.5" stroke-linejoin="round"/><path d="M13.5 36h39" stroke="${SKY}" stroke-width="5"/><path d="M53 34c8 0 9 13 0 14" fill="none" stroke="${INK}" stroke-width="3.5" stroke-linecap="round"/><ellipse cx="33" cy="28" rx="21" ry="4" fill="#C98A4B" stroke="${INK}" stroke-width="3"/></svg>`,
    box: { x: 88, y: 40, w: 20, rot: -8, ax: -50, ay: -50 },
  },
} as const;
export type Wearable = keyof typeof WEARABLES;

/** Things that float up and fade. */
export const FLOATS = {
  heart: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.3s-7.6-4.5-7.6-10.2A4.4 4.4 0 0 1 12 7.4a4.4 4.4 0 0 1 7.6 2.7c0 5.7-7.6 10.2-7.6 10.2Z" fill="${PINK}" stroke="${INK}" stroke-width="1.8" stroke-linejoin="round"/></svg>`,
  sparkle: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2c.8 5.8 3 9 10 10-7 .9-9.2 3.2-10 10-.8-6.8-3-9.1-10-10 7-1 9.2-4.2 10-10Z" fill="${NEON}" stroke="${INK}" stroke-width="1.6" stroke-linejoin="round"/></svg>`,
  note: txt('♪', SKY, 58),
  note2: txt('♫', NEON, 56),
  question: txt('?', SKY),
  exclaim: txt('!', NEON),
  z: txt('z', '#fff', 52),
  bulb: `<svg viewBox="0 0 50 70" aria-hidden="true"><g stroke="${INK}" stroke-width="3.5" stroke-linecap="round"><path d="M6 10 12 15M44 10l-6 5M25 2v7M2 28h7M48 28h-7" fill="none"/><path d="M25 12a15 15 0 0 0-9 27c2 2 3 4 3 7h12c0-3 1-5 3-7a15 15 0 0 0-9-27Z" fill="${NEON}" stroke-linejoin="round"/><path d="M18 52h14M19 58h12" fill="none"/></g><path d="M21 22a7 7 0 0 1 6-4" stroke="#fff" stroke-width="3" fill="none" stroke-linecap="round"/></svg>`,
  sweat: `<svg viewBox="0 0 24 32" aria-hidden="true"><path d="M12 2C8 10 4 15 4 21a8 8 0 0 0 16 0c0-6-4-11-8-19Z" fill="#8FD3FF" stroke="${INK}" stroke-width="2.2"/><path d="M8 21a4 4 0 0 0 3 4" stroke="#fff" stroke-width="2" fill="none" stroke-linecap="round"/></svg>`,
} as const;
export type FloatKind = keyof typeof FLOATS;

/** Overlays drawn on top of each eye. */
export const EYE_FX = {
  hearts: FLOATS.heart,
  stars: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.5 14.8 8.6l6.6.7-5 4.5 1.4 6.5L12 17l-5.8 3.3 1.4-6.5-5-4.5 6.6-.7Z" fill="${NEON}" stroke="${INK}" stroke-width="1.8" stroke-linejoin="round"/></svg>`,
  dizzy: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="#fff" stroke="${INK}" stroke-width="1.6"/><path d="M12 12c0-1 1.5-1.3 2-.5.8 1.3-.6 3-2.3 3-2.4 0-3.6-2.6-2.6-4.6 1.4-2.7 5.4-2.9 7-.4 1.9 3-.4 7-3.9 7.2-4.4.3-7.4-3.6-6.7-7.6" fill="none" stroke="${INK}" stroke-width="1.8" stroke-linecap="round"/></svg>`,
} as const;
export type EyeFx = keyof typeof EYE_FX;

export const FLY = `<svg viewBox="0 0 40 30" aria-hidden="true"><g class="fm-wings"><ellipse cx="15" cy="8" rx="9" ry="6" fill="rgba(255,255,255,.85)" stroke="${INK}" stroke-width="1.8" transform="rotate(-25 15 8)"/><ellipse cx="25" cy="8" rx="9" ry="6" fill="rgba(255,255,255,.85)" stroke="${INK}" stroke-width="1.8" transform="rotate(25 25 8)"/></g><ellipse cx="20" cy="18" rx="9" ry="7" fill="${INK}"/><circle cx="27" cy="15" r="3" fill="#E33"/></svg>`;

/** Comic starburst behind a word ("BOING!"). */
export const BURST = `<svg viewBox="0 0 200 120" preserveAspectRatio="none" aria-hidden="true"><path d="M100 4 116 26 145 9 146 36 182 30 166 52 197 64 166 76 182 99 146 90 140 116 114 100 100 117 85 100 58 115 55 90 18 99 33 76 3 63 34 52 17 29 54 36 56 9 84 26Z" fill="${NEON}" stroke="${INK}" stroke-width="5" stroke-linejoin="round"/></svg>`;
