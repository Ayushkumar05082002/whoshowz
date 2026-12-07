#!/usr/bin/env node
/**
 * Default event covers: 16:10 WebP crops of the landing page photos, one per event format, at
 * two widths for srcset. (An event can override its cover with `cover_url`.)
 *
 *   npm run assets:events
 *
 * Output: site/assets/img/events/<format>-480.webp, <format>-800.webp
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const SRC = join(ROOT, 'site/assets/img');
const OUT = join(SRC, 'events');

/** format → source photo (keep in step with site/src/events/covers.ts) */
const COVERS = {
  dinner: 'dinner.jpg',
  drinks: 'patio.jpg',
  cafe: 'crowd-sky.jpg', // placeholder: there's no café photo yet (586 px wide, so the 800 is upscaled)
  activity: 'friends-skyward-1491.jpg',
  after_party: 'dancefloor.jpg',
};
const WIDTHS = [480, 800];

mkdirSync(OUT, { recursive: true });
for (const [format, file] of Object.entries(COVERS)) {
  for (const width of WIDTHS) {
    const name = `${format}-${width}.webp`;
    const info = await sharp(join(SRC, file))
      .resize({ width, height: Math.round((width * 10) / 16), fit: 'cover', position: sharp.strategy.attention })
      .webp({ quality: 70, effort: 6 })
      .toFile(join(OUT, name));
    console.log(`  ${name.padEnd(22)} ${info.width}×${info.height}  ${(info.size / 1024).toFixed(1)} KB`);
  }
}
console.log('✓ done');
