// Prototype (not for main): how a bench tells that the page's process is gone (bench/globe-crash.ts).
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PageProcess, crashIn } from '../../bench/globe-crash';

const page = { id: 7, weight: 500 },
  spare = { id: 8, weight: 20 };

describe('the page a bench watches', () => {
  it('has crashed once its process is gone and it says nothing more', () => {
    const watch = new PageProcess();
    expect(watch.see(1000, [page, spare], 900)).toBe(false);
    expect(watch.see(2000, [spare], 1900)).toBe(false);
    expect(watch.see(3400, [spare], 1900)).toBe(false);
    expect(watch.see(3600, [spare], 1900)).toBe(true);
  });

  it('has not crashed before its first answer, however long the start takes', () => {
    const watch = new PageProcess();
    // The blank page's process, then the page's own, slow to begin.
    expect(watch.see(0, [{ id: 1, weight: 50 }], undefined)).toBe(false);
    expect(watch.see(500, [{ id: 2, weight: 10 }], undefined)).toBe(false);
    expect(watch.see(6000, [page], undefined)).toBe(false);
    expect(watch.see(6500, [page], 6400)).toBe(false);
  });

  it('has not crashed where it answers from another process', () => {
    const watch = new PageProcess();
    watch.see(1000, [page], 900);
    expect(watch.see(2000, [{ id: 9, weight: 60 }], 1900)).toBe(false);
    expect(watch.see(9000, [{ id: 9, weight: 60 }], 8900)).toBe(false);
    expect(watch.see(10000, [], 8900)).toBe(false);
    expect(watch.see(12000, [], 8900)).toBe(true);
  });
});

describe('the report of a crash', () => {
  const folder = mkdtempSync(join(tmpdir(), 'globe-crash-test-'));
  const reports = join(folder, 'Crashpad', 'reports');
  afterEach(() => rmSync(folder, { recursive: true, force: true }));
  const write = (name: string, words: string, atMs: number) => {
    mkdirSync(reports, { recursive: true });
    const head = Buffer.alloc(16);
    head.writeUInt32LE(16, 12);
    writeFileSync(join(reports, name), Buffer.concat([head, Buffer.from(words, 'latin1')]));
    utimesSync(join(reports, name), atMs / 1000, atMs / 1000);
  };

  it('is that of this visit, not of one before it', () => {
    write('a.dmp', 'V8 javascript OOM (first)', 1_000_000);
    expect(crashIn(folder, 2_000_000)).toBeUndefined();
    write('b.dmp', 'V8 javascript OOM (second)', 3_000_000);
    expect(crashIn(folder, 2_000_000)?.v8).toBe('V8 javascript OOM (second)');
  });
});
