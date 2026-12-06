#!/usr/bin/env node
/**
 * Builds the web-ready Froggy + sky images from the full-size sources in the repo root.
 *
 *   npm run assets
 *
 * Sources (kept out of git, ~2 MB each):
 *   "WhoShowz Frog Mascot in Yellow Hoodie.png"   1024×1536 RGBA cut-out
 *   "Serene Blue Sky with Fluffy Clouds.png"       2048×768
 *
 * Froggy keeps the full 2:3 canvas so the overlay coordinates in mascot/geometry.ts (eyes, mouth)
 * stay valid at every size.
 */
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const OUT = join(ROOT, 'site/assets/img/froggy');
const FROG = join(ROOT, 'WhoShowz Frog Mascot in Yellow Hoodie.png');
const SKY = join(ROOT, 'Serene Blue Sky with Fluffy Clouds.png');

for (const src of [FROG, SKY]) {
  if (!existsSync(src)) {
    console.error(`missing source image: ${src}`);
    process.exit(1);
  }
}
mkdirSync(OUT, { recursive: true });

const report = async (file, pipeline) => {
  const info = await pipeline.toFile(join(OUT, file));
  console.log(`  ${file.padEnd(26)} ${info.width}×${info.height}  ${(info.size / 1024).toFixed(1)} KB`);
};

// --- Froggy: drop the faint glow left over from the cut-out (alpha < 24) so edges stay crisp on
// the sky and the files compress better.
const { data, info } = await sharp(FROG).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
for (let i = 3; i < data.length; i += 4) if (data[i] < 24) data[i] = 0;
const frog = () => sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } });

console.log('froggy');
await report('froggy-480.webp', frog().resize({ width: 480 }).webp({ quality: 84, alphaQuality: 90, effort: 6 }));
await report('froggy-768.webp', frog().resize({ width: 768 }).webp({ quality: 82, alphaQuality: 90, effort: 6 }));
await report('froggy-480.png', frog().resize({ width: 480 }).png({ palette: true, quality: 90, compressionLevel: 9 }));
// round avatar (head) for the progress bar + header
await report(
  'froggy-head-128.webp',
  frog().extract({ left: 212, top: 30, width: 600, height: 600 }).resize(128, 128).webp({ quality: 85, alphaQuality: 90 }),
);

// --- Sky
console.log('sky');
await report('sky-2048.webp', sharp(SKY).webp({ quality: 74, effort: 6 }));
await report('sky-1280.webp', sharp(SKY).resize({ width: 1280 }).webp({ quality: 76, effort: 6 }));
await report('sky-1280.jpg', sharp(SKY).resize({ width: 1280 }).jpeg({ quality: 78, mozjpeg: true }));
// phones (portrait): the left cloud bank, so clouds still frame the bottom of a tall screen
await report(
  'sky-portrait-900.webp',
  sharp(SKY).extract({ left: 0, top: 0, width: 760, height: 768 }).resize({ width: 900 }).webp({ quality: 76, effort: 6 }),
);
console.log('✓ done');
