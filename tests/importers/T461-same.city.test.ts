import { execFileSync } from 'node:child_process';
import process from 'node:process';
import { expect, test } from 'vitest';
import { defaultLocale, readGenerated } from '../../bench/gc-probe';
import { limit } from '../timeouts';

// TASK-461: the same options give the same XML and the same `City`, in one process and in two,
// whatever the default locale. Repeatability is promised on V8 (Node and Chromium) only.

const options = { pattern: 'organic' as const, seed: 2, blocks: 7 };

function inAnotherProcess(...args: string[]): { xmlSha: string; citySha: string } {
  const out = execFileSync(
    process.execPath,
    [
      '--experimental-strip-types',
      '--import',
      './bench/register.ts',
      'bench/gc-probe.ts',
      '--seed',
      String(options.seed),
      '--blocks',
      String(options.blocks),
      '--json',
      ...args,
    ],
    { encoding: 'utf8' },
  );
  return JSON.parse(out) as { xmlSha: string; citySha: string };
}

test(
  'T461 same seed, same City, twice in one process and in two',
  () => {
    const first = readGenerated(options);
    const second = readGenerated(options);
    expect(second.xmlSha).toBe(first.xmlSha);
    expect(second.citySha).toBe(first.citySha);
    expect(second.city).toEqual(first.city);
    const other = inAnotherProcess();
    expect(other.xmlSha).toBe(first.xmlSha);
    expect(other.citySha).toBe(first.citySha);
  },
  limit(60_000),
);

test(
  'T461 two locales, same hash',
  () => {
    const english = readGenerated(options);
    const restore = defaultLocale('da-DK');
    let danish;
    try {
      // Danish sorts "aa" after "z": a default-locale sort over such text would move.
      expect(['aa', 'z'].sort((a, b) => a.localeCompare(b))).toEqual(['z', 'aa']);
      danish = readGenerated(options);
    } finally {
      restore();
    }
    expect(danish.xmlSha).toBe(english.xmlSha);
    expect(danish.citySha).toBe(english.citySha);
    const other = inAnotherProcess('--locale', 'da-DK');
    expect(other.citySha).toBe(english.citySha);
  },
  limit(60_000),
);
