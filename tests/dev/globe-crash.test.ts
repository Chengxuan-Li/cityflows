// Prototype (not for main): how a bench tells that the page's process is gone (bench/globe-crash.ts).
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PageProcess, crashIn, endBench, inTime } from '../../bench/globe-crash';
import {
  exitCode,
  listenTo,
  nearCounts,
  nearText,
  pageProblems,
  problemOf,
  problemsIn,
  saysNoTile,
} from '../../bench/globe-problems';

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

describe('a step of a bench', () => {
  it('ends with an error where the browser does not answer, else with its answer', async () => {
    await expect(inTime(5, new Promise(() => {}), 'a new page')).rejects.toThrow(
      'a new page: no answer in 5 ms',
    );
    await expect(inTime(1000, Promise.resolve(7), 'a new page')).resolves.toBe(7);
    await expect(inTime(1000, Promise.reject(new Error('gone')), 'x')).rejects.toThrow('gone');
  });
});

const near = [
  { tile: '14/1/1', state: 'done' },
  { tile: '14/1/2', state: 'done', reason: 'rail: no such ring' },
  { tile: '14/1/3', state: 'failed', reason: 'no answer' },
  { tile: '14/1/4', state: 'no room' },
];
/** The importer always leaves out its car parks. */
const parked = {
  tile: '14/1/5',
  state: 'done',
  reason: 'import: car parks left out',
  lasting: true,
};

describe('what a bench says of the near detail', () => {
  it('counts one that lacks something apart from those that are whole', () => {
    expect(nearCounts([...near, parked])).toEqual({
      ...{ done: 1, lacking: 1, queued: 0, building: 0, failed: 1, 'no room': 1 },
      'without car parks': 1,
    });
  });

  it('names each that is not whole, and why', () => {
    expect(nearText(near)).toBe(
      '1 of 4, 14/1/2 done, lacks rail: no such ring, 14/1/3 failed (no answer), 14/1/4 no room',
    );
    expect(nearText(undefined)).toBe('unknown');
  });
});

/** A line in the page's console. */
const said = (text: string, url = '', type = 'error') => ({
  ...{ type: () => type, text: () => text, location: () => ({ url }) },
});

describe('what a bench takes for a failure', () => {
  const missing = 'Failed to load resource: the server responded with a status of 404 (Not Found)';
  const heights = 'https://tiles.mapterhorn.com/12/2137/1423.webp';

  it('is a file that does not come, but not a height tile that there is not', () => {
    expect(problemOf(said(missing, heights))).toBeUndefined();
    for (const url of [
      'https://tiles.overturemaps.org/2026-12-16.0/buildings.pmtiles',
      'https://tiles.mapterhorn.com/planet.pmtiles',
      'http://localhost:5173/favicon.ico',
      'http://localhost:5173/dev/globe/worker.ts',
    ]) {
      expect(saysNoTile(url)).toBe(false);
      expect(problemOf(said(missing, url))).toContain(url);
    }
    const busy = missing.replace('404', '503');
    expect(problemOf(said(busy, heights))).toContain('503');
    // The page's own words, whatever number is in them.
    expect(problemOf(said('tile 404 failed with a status of 404', heights))).toContain('tile 404');
  });

  it('is an error of the page or its console; a warning is told, and is none', () => {
    const heard = new Map<string, (of: never) => void>();
    const page = { on: (event: string, hear: (of: never) => void) => heard.set(event, hear) };
    const problems: string[] = [];
    listenTo(page as never, problems, ['error', 'warning']);
    const hear = (event: string, of: unknown) => heard.get(event)!(of as never);
    hear('console', said('just so', '', 'log'));
    expect(problems).toEqual([]);
    hear('console', said('slow', '', 'warning'));
    const lines: string[] = [];
    const say = (line: string) => lines.push(line);
    expect(exitCode(problems, say)).toBe(0);
    hear('pageerror', new Error('no such thing'));
    hear('pageerror', new Error('no such thing'));
    expect(exitCode(problems, say)).toBe(1);
    expect(lines).toEqual([
      'problem: console warning: slow',
      'problem: console warning: slow',
      'problem: page error: Error: no such thing',
    ]);
    expect(exitCode([], say)).toBe(0);
  });

  it('is a tile that failed, and near detail that is not there', () => {
    const tiles = [
      { tile: '14/1/1', state: 'complete' },
      { tile: '14/1/2', state: 'failed', error: 'no answer' },
      // Something of them did not come; the near detail of the second hides it.
      { tile: '13/1/1', state: 'complete', short: 4, level: 'L2' },
      { tile: '14/1/3', state: 'complete', short: 1, level: 'N' },
    ];
    expect(problemsIn({ tiles, near })).toEqual([
      'tile 14/1/2 failed (no answer)',
      'tile 13/1/1 lacks what did not come (tried: 4)',
      'near detail 14/1/2 done, lacks rail: no such ring',
      'near detail 14/1/3 failed (no answer)',
    ]);
    // Not waited for: it may still come.
    expect(problemsIn({ tiles: [], near }, false)).toHaveLength(2);
    expect(problemsIn({ tiles: [] })).toEqual(['near detail unknown']);
    expect(problemsIn({ tiles: [], near: [] })).toEqual([]);
  });
});

describe('a page that will try a tile again', () => {
  const failing = [{ tile: '14/1/2', state: 'failed', error: 'no answer' }];
  /** `reports`: what the page says at each question, the last one from then on. */
  const visit = async (reports: object[], isSettled: () => boolean, atRest = true) => {
    vi.useFakeTimers();
    let n = 0;
    const report = () => ({ near: [], ...reports[Math.min(n++, reports.length - 1)] });
    vi.stubGlobal('window', { globe: { report, settled: isSettled } });
    const began = Date.now();
    const page = { evaluate: <T>(work: () => T) => Promise.resolve(work()) };
    const asked = pageProblems(page, atRest).then((problems) => {
      return { problems, seconds: (Date.now() - began) / 1000 };
    });
    await vi.runAllTimersAsync();
    return asked;
  };
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('is asked again until the tile came', async () => {
    const waits = { tiles: failing, trying: 1 };
    // Its next try is under way, and then it is there.
    let left = 3;
    const isSettled = () => left-- <= 0;
    const { problems, seconds } = await visit([waits, waits, { tiles: [], trying: 0 }], isSettled);
    expect(problems).toEqual([]);
    expect(seconds).toBeGreaterThan(1);
    expect(seconds).toBeLessThan(8);
  });

  it('is told of as it is after 40 s, and at once where nothing is tried again', async () => {
    const said = ['tile 14/1/2 failed (no answer)'];
    const waits = await visit([{ tiles: failing, trying: 1 }], () => true);
    expect(waits.problems).toEqual(said);
    expect(waits.seconds).toBeGreaterThanOrEqual(39);
    expect(waits.seconds).toBeLessThanOrEqual(41);
    const over = await visit([{ tiles: failing, trying: 0 }], () => true);
    expect(over).toEqual({ problems: said, seconds: 0 });
  });

  /** A page with one tile, each try of which takes so many seconds and fails, or not. */
  const tries = async (seconds: number[], comes = false, atRest = true) => {
    vi.useFakeTimers();
    const began = Date.now();
    /** The tile: how often it failed, and whether it is on its way. The first try has failed as it is asked. */
    const now = () => {
      let s = (Date.now() - began) / 1000 + seconds[0]!;
      for (let n = 0; n < seconds.length; n++) {
        if (s < seconds[n]!) return { n, state: 'queued' };
        s -= seconds[n]!;
        if (comes && n === seconds.length - 1) return { n, state: 'complete' };
        const pause = [4, 8, 16, 120][n]!;
        if (s < pause || n === 3) return { n: n + 1, state: 'failed' };
        s -= pause;
      }
      throw new Error('no such try');
    };
    const isStill = () => now().state !== 'queued';
    vi.stubGlobal('window', {
      globe: {
        settled: isStill,
        idle: isStill,
        report: () => {
          const { n, state } = now();
          const tile = { tile: '14/1/2', state, wanted: true, level: 'L1' };
          return { near: [], tiles: [tile], trying: Number(state === 'failed' && n < 4) };
        },
      },
    });
    const page = { evaluate: <T>(work: () => T) => Promise.resolve(work()) };
    const asked = pageProblems(page, atRest);
    await vi.runAllTimersAsync();
    return asked;
  };

  it('is not passed while a tile is tried as the time runs out', async () => {
    expect(await tries([5, 16, 20, 25])).toEqual([
      'not at rest after 40 s: tile 14/1/2 is still queued',
    ]);
    // It is not taken for one that came, either, by a bench that does not wait for the near detail.
    expect(await tries([5, 16, 20, 25], false, false)).toHaveLength(1);
    expect(await tries([1, 3, 4, 4])).toEqual(['tile 14/1/2 failed']);
    expect(await tries([5, 6, 3], true)).toEqual([]);
  });

  it('need not come to rest where the bench does not wait for that', async () => {
    const { seconds } = await visit([{ tiles: [], trying: 0 }], () => false, false);
    expect(seconds).toBe(0);
  });
});

describe('what a bench only notes', () => {
  /** Runs `work`, and gives the lines on the standard error. */
  const saidIn = async (work: () => unknown) => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await work();
    const lines = errors.mock.calls.map(([line]) => String(line));
    errors.mockRestore();
    return lines;
  };

  it('is a near detail that the budget has no room for, or without its car parks', async () => {
    const globe = { report: () => ({ tiles: [], near: [near[3]!, parked] }) };
    vi.stubGlobal('window', { globe });
    const page = { evaluate: <T>(work: () => T) => Promise.resolve(work()) };
    const problems: string[] = [];
    const lines = await saidIn(async () => problems.push(...(await pageProblems(page))));
    vi.unstubAllGlobals();
    expect(problems).toEqual([]);
    expect(lines).toEqual([
      'note: near detail 14/1/4 no room',
      'note: near detail 14/1/5 done, lacks import: car parks left out',
    ]);
  });

  it('is a try that failed: what did not come in the end is told by the page', async () => {
    let hear: (line: unknown) => void = () => {};
    const problems: string[] = [];
    listenTo(
      {
        on: (event: string, heard: never) => void (event === 'console' && (hear = heard)),
      } as never,
      problems,
    );
    const missing = 'Failed to load resource: the server responded with a status of 503 ()';
    const archive = 'https://tiles.overturemaps.org/2026-12-16.0/base.pmtiles';
    const lines = await saidIn(() => {
      hear(said('tile L1 14/8549/5695 Error: no answer in 30 s', ''));
      hear(said('detail N 14/8549/5695 stopped: no answer (it is tried once more)', ''));
      hear(said(missing, archive));
      hear(said('Failed to load resource: net::ERR_CONNECTION_RESET', archive));
    });
    expect(problems).toEqual([]);
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe('note: tile L1 14/8549/5695 Error: no answer in 30 s');
    // These are no try: the page's own files, an archive that is not there, and other words.
    hear(said(missing, 'http://localhost:5173/dev/globe/worker.ts'));
    hear(said(missing.replace('503', '404'), archive));
    hear(said(missing.replace('503', '410'), archive));
    hear(said('near detail 14/8549/5695 is nowhere in trees', ''));
    expect(problems).toHaveLength(4);
  });
});

describe('the end of a bench', () => {
  /** Ends one, and gives what was done, in order. */
  const end = async (more: Partial<Parameters<typeof endBench>[0]> = {}) => {
    const done: string[] = [];
    const folder = mkdtempSync(join(tmpdir(), 'globe-end-test-'));
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await endBench({
      ...{ save: () => void done.push('saved'), isGood: () => true, folders: [folder] },
      close: () => Promise.resolve(void done.push('closed')),
      exit: (code) => void done.push(`exit ${code}`),
      closeMs: 20,
      ...more,
    });
    errors.mockRestore();
    expect(existsSync(folder)).toBe(false);
    return done;
  };

  it('saves, closes the browser, takes its folders away and ends', async () => {
    expect(await end()).toEqual(['saved', 'closed', 'exit 0']);
    expect(await end({ isGood: () => false })).toEqual(['saved', 'closed', 'exit 1']);
  });

  it('comes also where the browser does not close, or cannot', async () => {
    expect(await end({ close: () => new Promise(() => {}) })).toEqual(['saved', 'exit 0']);
    expect(await end({ close: () => Promise.reject(new Error('gone')) })).toContain('exit 0');
    const thrown = () => {
      throw new Error('gone');
    };
    expect(await end({ close: thrown })).toContain('exit 0');
    expect(await end({ save: thrown })).toEqual(['closed', 'exit 1']);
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
