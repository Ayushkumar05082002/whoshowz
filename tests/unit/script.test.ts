import { describe, expect, it } from 'vitest';
import { LINES, fill, pick } from '../../site/src/froggy/script.ts';

describe('fill', () => {
  it('fills variables', () => {
    expect(fill('hi {name}, {n} of {total}', { name: 'Riya', n: 3, total: 14 })).toBe('hi Riya, 3 of 14');
  });
  it('a missing name becomes "friend"; other gaps disappear', () => {
    expect(fill('hey {name}!', {})).toBe('hey friend!');
    expect(fill('hey {name}!', { name: '' })).toBe('hey friend!');
    expect(fill('[{city}]', {})).toBe('[]');
  });
});

describe('pick', () => {
  it('never says the same line twice in a row', () => {
    const pool = ['a', 'b', 'c'];
    const always0 = () => 0;
    const said = Array.from({ length: 6 }, () => pick(pool, {}, always0));
    for (let i = 1; i < said.length; i++) expect(said[i]).not.toBe(said[i - 1]);
  });
  it('handles one-line and empty pools', () => {
    expect(pick(['only'])).toBe('only');
    expect(pick(['only'])).toBe('only');
    expect(pick([])).toBe('');
  });
  it('fills variables', () => {
    expect(pick(['hi {name}'], { name: 'Riya' })).toBe('hi Riya');
  });
});

describe('LINES', () => {
  it('the completion line is the one from the brief', () => {
    expect(fill(LINES.done, { name: 'Riya' })).toBe(
      "you're awesome, Riya! i've got everything i need. now let me find your kind of people! 💛",
    );
  });

  it('greets in gen-z', () => {
    expect(LINES.greeting).toEqual(["heyyy! i'm froggy 🐸 how you doin'?", "let's get to know you!"]);
  });

  it('every line is lowercase-first (house style) and has balanced *accent* markers', () => {
    const walk = (v: unknown, path: string): Array<[string, string]> =>
      typeof v === 'string' ? [[path, v]] : v && typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => walk(x, `${path}.${k}`)) : [];
    for (const [path, line] of walk(LINES, 'LINES')) {
      const stars = line.replace(/\*\*/g, '').match(/\*/g)?.length ?? 0;
      expect(stars % 2, `${path}: ${line}`).toBe(0);
      const first = line.replace(/^[^\p{L}]+/u, '')[0] ?? '';
      expect(first === first.toLowerCase() || /^\{/.test(line), `${path} starts uppercase: ${line}`).toBe(true);
    }
  });
});
