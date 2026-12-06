/**
 * Measured on "WhoShowz Frog Mascot in Yellow Hoodie.png" (1024×1536). Percentages of the
 * image box, so they hold at every rendered size (the generated WebP/PNG keep the full canvas).
 */
export const FROG_ASPECT = 1024 / 1536;

export const EYE_L = { x: 31.9, y: 10.8 };
export const EYE_R = { x: 69.4, y: 11.0 };
/** Eyeball diameter as % of image width. */
export const EYE_D = 15.6;
export const MOUTH = { x: 50, y: 23.4 };
/** Right-hand corner of the smile: the tongue flicks out from here, away from his face. */
export const MOUTH_CORNER = { x: 77, y: 23.2 };
/** Where the fly hovers for the catch: up and to the right, clear of his head. */
export const FLY_SPOT = { x: 101, y: 7 };
/** Midpoint between the eyes (glasses anchor). */
export const EYES_MID = { x: (EYE_L.x + EYE_R.x) / 2, y: (EYE_L.y + EYE_R.y) / 2 };
/** Eye-to-eye distance as % of width — glasses are sized from this. */
export const EYE_GAP = EYE_R.x - EYE_L.x;
/** Skin tone around the eyes (eyelids are painted in this). */
export const SKIN = '#9EC226';
export const SKIN_SHADE = '#7FA01A';
