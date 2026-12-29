// Prototype (not for main): where the page gets a pack (dev/globe/pack-source.ts), from a server that is
// none: each reason to refuse one, a tile that has none, a host that does not answer, and an abort.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tileKey, type TileId } from '../../dev/globe/overture';
import {
  MAX_FILES,
  PackSource,
  QUIET_MS,
  type FileCheck,
  type Opened,
  type PackAnswer,
} from '../../dev/globe/pack-source';
import { retryAfter } from '../../dev/globe/queue';
import { worldSheet } from '../../dev/globe/sheets';
import {
  outlinesHash,
  packFiles,
  packForm,
  packPath,
  sha256,
  worldHash,
  type PackManifest,
  type PageBasis,
} from '../../dev/globe/street-pack';

const here = { z: 14, x: 8549, y: 5695 },
  beside = { z: 14, x: 8550, y: 5695 };
const base = 'https://packs.test/v1';
const page: PageBasis = {
  release: '2026-12-16.0',
  versions: { facts: '4', detail: '9' },
  baker: '2',
  form: packForm,
  options: { unit: 'tile', cells: 160, landCover: false, crowns: 'model' },
  heights: 'mapterhorn',
  sheets: { world: worldSheet },
  world: await worldHash(),
};
const outlines = await outlinesHash([{ ref: 'osm:way/1', rings: [[0, 0, 9, 0, 9, 9]] }]);

const contentOf = (name: string) => new TextEncoder().encode(`the ${name} of a tile`);
async function packOf(tile: TileId, change: object = {}) {
  const box: [number, number, number, number] = [0, 0, 4096, 4096];
  const layers = Object.fromEntries(
    await Promise.all(
      packFiles.map(async (name) => {
        const bytes = contentOf(name);
        return [
          name,
          {
            ...{ file: `${name}.pack`, bytes: bytes.length, sha256: await sha256(bytes) },
            ...{ form: 'packed', sources: { data: [], note: 'a test' } },
          },
        ] as const;
      }),
    ),
  ) as unknown as PackManifest['layers'];
  const manifest: PackManifest = {
    ...{ tile: tileKey(tile), release: page.release, versions: page.versions, baker: '2' },
    world: page.world,
    ...{ form: packForm, heights: 'mapterhorn', options: { ...page.options, unit: 'tile' } },
    ...{ counts: {}, ok: true, errors: [], stages: {}, outlines, readsHeights: [] },
    lanes: [
      {
        ...{ ref: 'osm:way/7', class: 'primary', at: [7.85, 48], oneWay: true },
        ...{ rule: 'lanes.primary.one-way', lanes: 2 },
      },
    ],
    ...{ read: box, region: { own: box, near: box, along: [], read: box } },
    layers: { ...layers, airport: null },
  };
  return { ...manifest, ...change };
}

/** What a server does for an address: gives bytes, or a status; `refuse`: takes no connection; `hang`: never
 * answers; `stall`: begins, and then says no more. */
type Does = Uint8Array<ArrayBuffer> | string | number | 'refuse' | 'hang' | 'stall';

/** A server of packs, whose answers are changed by hand. What it has nothing of is a 404. */
function serverOf(does: Record<string, Does> = {}) {
  const asked: string[] = [];
  const open = new Set<symbol>();
  const server = {
    does,
    /** The files that were asked for, by their names; with their folder those of another tile. */
    asked,
    /** The most files that were under way at once, and the requests that are now. */
    most: 0,
    get under() {
      return open.size;
    },
    async put(tile: TileId, change?: object) {
      server.does[packPath(tile)] = JSON.stringify(await packOf(tile, change));
      for (const name of packFiles)
        if (name !== 'airport') server.does[packPath(tile, `${name}.pack`)] = contentOf(name);
    },
    get: (url: string, { signal }: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        const path = url.slice(base.length + 1);
        asked.push(path.replace(`${tileKey(here)}/`, ''));
        const own = Symbol(path.endsWith('.pack') ? 'file' : 'manifest');
        open.add(own);
        const files = [...open].filter(({ description }) => description === 'file');
        server.most = Math.max(server.most, files.length);
        const ended = () => void open.delete(own);
        const aborted = new Promise<never>((_, stop) =>
          signal!.addEventListener('abort', () => stop(signal!.reason as Error)),
        );
        aborted.catch(ended);
        const answer = server.does[path] ?? 404;
        if (answer === 'hang') return void aborted.catch(reject);
        if (answer === 'refuse') {
          ended();
          return reject(new TypeError('Failed to fetch'));
        }
        if (typeof answer === 'number') {
          ended();
          return resolve(new Response(null, { status: answer }));
        }
        const bytes = typeof answer === 'string' ? new TextEncoder().encode(answer) : answer;
        const body = new ReadableStream({
          start(stream) {
            stream.enqueue(bytes.subarray(0, 4));
            if (answer === 'stall') return void aborted.catch((error) => stream.error(error));
            // A turn later, so that requests are under way together.
            setTimeout(() => {
              if (signal!.aborted) return stream.error(signal!.reason);
              if (bytes.length > 4) stream.enqueue(bytes.subarray(4));
              stream.close();
              ended();
            }, 1);
          },
        });
        resolve(new Response(body));
      }),
  };
  return server;
}
type Server = ReturnType<typeof serverOf>;
const sourceOf = ({ get }: Server, check?: FileCheck) =>
  new PackSource(`${base}/`, { fetch: get as typeof fetch, check });

/** What becomes of a pack in the end. */
async function take(answer: PackAnswer, by: string | Promise<string> = outlines) {
  return answer.state === 'open' ? answer.whole(by) : answer;
}
const opened = (answer: PackAnswer): Opened => {
  if (answer.state !== 'open') throw new Error(`it is ${JSON.stringify(answer)}`);
  return answer;
};
const file = (name: string) => packPath(here, `${name}.pack`);

/** Lets time go on until something is there: digests and streams are not on the false clock. */
async function until<T>(work: Promise<T>, most = 60_000): Promise<T> {
  let done = false;
  const ended = () => void (done = true);
  work.then(ended, ended);
  for (let ms = 0; !done && ms < most; ms += 5) {
    await vi.advanceTimersByTimeAsync(5);
    await new Promise((turn) => setImmediate(turn));
  }
  expect(done).toBe(true);
  return work;
}

beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }));
afterEach(() => void vi.useRealTimers());

describe('a pack that is the page’s', () => {
  it('comes whole: the manifest first, then the files that it names, each checked', async () => {
    const server = serverOf();
    await server.put(here);
    const source = sourceOf(server);
    const pack = opened(await until(source.open(here, page)));
    expect(pack.manifest.tile).toBe('14/8549/5695');
    const got = await until(pack.whole(outlines));
    if (got.state !== 'whole') throw new Error(got.state);
    expect(Object.keys(got.files).sort()).toEqual(
      packFiles.filter((name) => name !== 'airport').sort(),
    );
    for (const [name, bytes] of Object.entries(got.files)) expect(bytes).toEqual(contentOf(name));
    expect(server.asked[0]).toBe('manifest.json');
    expect(server.asked).toHaveLength(packFiles.length);
    expect(server.most).toBe(MAX_FILES);
  });

  it('is fetched while the page still looks for its buildings, and waits for their outlines', async () => {
    const server = serverOf();
    await server.put(here);
    const pack = opened(await until(sourceOf(server).open(here, page)));
    let tell!: (hash: string) => void;
    let state = '';
    const whole = pack.whole(new Promise((resolve) => (tell = resolve)));
    void whole.then((got) => (state = got.state));
    await until(vi.waitFor(() => expect(server.asked).toHaveLength(packFiles.length)));
    await vi.advanceTimersByTimeAsync(1000);
    expect(state).toBe('');
    tell(outlines);
    expect((await until(whole)).state).toBe('whole');
  });

  it('has its files no more than a few at a time, those of other tiles with them', async () => {
    const server = serverOf();
    await server.put(here);
    await server.put(beside);
    const source = sourceOf(server);
    const both = await until(Promise.all([source.open(here, page), source.open(beside, page)]));
    const got = await until(Promise.all(both.map((answer) => take(answer))));
    expect(got.map(({ state }) => state)).toEqual(['whole', 'whole']);
    expect(server.most).toBe(MAX_FILES);
  });
});

describe('a pack that is refused', () => {
  const heights = { heights: 'synthetic' };
  it.each([
    ['release', { release: '2026-11-18.0' }],
    ['version', { versions: { facts: '3', detail: '9' } }],
    ['version', { world: 'd'.repeat(64) }],
    ['option', { options: { ...page.options, cells: 80 } }],
    ['heights', heights],
    ['damaged', { errors: ['rail: it failed'] }],
  ])('for its manifest: %s; no file is asked for', async (reason, change) => {
    const server = serverOf();
    await server.put(here, change);
    const answer = await until(sourceOf(server).open(here, page));
    expect(answer).toMatchObject({ state: 'refused', reason });
    expect(server.asked).toEqual(['manifest.json']);
  });

  it('for the lanes of the page’s sheets, and not any more once they are taken back', async () => {
    const server = serverOf();
    await server.put(here);
    const source = sourceOf(server);
    const sheets = { world: { ...worldSheet, 'lanes.primary.one-way': 3 } };
    const answer = await until(source.open(here, { ...page, sheets }));
    expect(answer).toMatchObject({ state: 'refused', reason: 'lanes' });
    expect((await until(source.open(here, page))).state).toBe('open');
  });

  it('for the outlines, as soon as the page has them: what is still to come is not fetched', async () => {
    const server = serverOf();
    await server.put(here);
    server.does[file('streets')] = 'hang';
    const source = sourceOf(server);
    const answer = await until(source.open(here, page));
    const got = await until(take(answer, 'c'.repeat(64)), 1000);
    expect(got).toMatchObject({ state: 'refused', reason: 'outlines' });
    await vi.advanceTimersByTimeAsync(10);
    expect(server.under).toBe(0);
    // They are the same for the whole visit.
    const asked = server.asked.length;
    expect(await source.open(here, page)).toEqual(got);
    expect(server.asked).toHaveLength(asked);
  });

  it.each<[string, Does]>([
    ['cut', contentOf('ground').slice(0, -3)],
    ['longer', new TextEncoder().encode('the ground of a tile, and more')],
    ['changed in one place', new TextEncoder().encode('the grounD of a tile')],
    ['empty', new Uint8Array(0)],
    ['not there', 404],
    ['taken away', 410],
  ])('for a file that is %s, before the outlines are known, and for the visit', async (_, does) => {
    const server = serverOf();
    await server.put(here);
    await server.put(beside);
    server.does[file('ground')] = does;
    const source = sourceOf(server);
    const answer = await until(source.open(here, page));
    const got = await until(take(answer, new Promise(() => undefined)));
    expect(got).toMatchObject({ state: 'refused', reason: 'damaged' });
    expect((got as { detail: string }).detail).toContain('ground');
    const asked = server.asked.length;
    expect(await source.open(here, page)).toEqual(got);
    expect(server.asked).toHaveLength(asked);
    // It says nothing of the host.
    expect((await until(source.open(beside, page).then(take))).state).toBe('whole');
  });

  it('for a file that is as it was written and still cannot be read', async () => {
    const server = serverOf();
    await server.put(here);
    const source = sourceOf(server, (name: string) => {
      if (name === 'summary') throw new Error('no summary');
    });
    const got = await until(source.open(here, page).then(take));
    expect(got).toMatchObject({ state: 'refused', reason: 'damaged' });
    expect((got as { detail: string }).detail).toContain('no summary');
  });

  it.each(['<!doctype html><title>not here</title>', '{"tile":', ''])(
    'for a manifest that is not JSON: %s',
    async (content) => {
      const server = serverOf({ [packPath(here)]: content });
      const answer = await until(sourceOf(server).open(here, page));
      expect(answer).toMatchObject({ state: 'refused', reason: 'damaged' });
    },
  );

  it('for a page in quarters, without a request: no tile has a pack for it', async () => {
    const server = serverOf({ [packPath(here)]: 404 });
    const quarters = { ...page, options: { ...page.options, unit: 'quarter' as const } };
    const answer = await until(sourceOf(server).open(here, quarters));
    expect(answer).toMatchObject({ state: 'refused', reason: 'option' });
    expect(server.asked).toEqual([]);
  });

  it('where the page may not hash, without a request', async () => {
    const server = serverOf();
    await server.put(here);
    vi.stubGlobal('crypto', {});
    try {
      const answer = await until(sourceOf(server).open(here, page));
      expect(answer).toMatchObject({ state: 'refused', reason: 'damaged' });
      expect(server.asked).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('a tile without a pack', () => {
  it.each([404, 410])('is not asked for again in the visit: %s', async (status) => {
    const server = serverOf({ [packPath(here)]: status });
    await server.put(beside);
    const source = sourceOf(server);
    expect(await until(source.open(here, page))).toEqual({ state: 'none' });
    await vi.advanceTimersByTimeAsync(3_600_000);
    await server.put(here);
    expect(await until(source.open(here, page))).toEqual({ state: 'none' });
    expect(server.asked).toEqual(['manifest.json']);
    // Another tile is.
    expect((await until(source.open(beside, page))).state).toBe('open');
  });
});

describe('a host that is away', () => {
  it.each<[string, Does]>([
    ['refuses the connection', 'refuse'],
    ['answers 503', 503],
    ['answers 429', 429],
    ['does not answer', 'hang'],
    ['falls silent', 'stall'],
  ])('is not a tile without a pack: it %s', async (_, does) => {
    const server = serverOf({ [packPath(here)]: does });
    const source = sourceOf(server);
    const started = performance.now();
    const answer = await until(source.open(here, page));
    expect(answer).toMatchObject({ state: 'away', againMs: retryAfter(1) });
    const silent = does === 'hang' || does === 'stall';
    if (silent) expect(performance.now() - started).toBeGreaterThanOrEqual(QUIET_MS);
    expect(performance.now() - started).toBeLessThan(silent ? QUIET_MS + 100 : 100);
    // It is let alone for a while, whichever tile is asked for, and then asked again.
    await server.put(here);
    await server.put(beside);
    expect(await until(source.open(beside, page))).toMatchObject({ state: 'away' });
    expect(server.asked).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(retryAfter(1));
    expect((await until(source.open(here, page).then(take))).state).toBe('whole');
  });

  it('is asked later and later, and anew from the start once it has answered', async () => {
    const server = serverOf({ [packPath(here)]: 'refuse', [packPath(beside)]: 404 });
    const source = sourceOf(server);
    const pauses: number[] = [];
    const ask = async (tile: TileId) => {
      const answer = await source.open(tile, page);
      if (answer.state === 'away') pauses.push(answer.againMs);
      await vi.advanceTimersByTimeAsync(pauses.at(-1)!);
    };
    for (let i = 0; i < 7; i++) await ask(here);
    expect(pauses).toEqual([4000, 8000, 16000, 32000, 64000, 120000, 120000]);
    await ask(beside);
    await ask(here);
    expect(pauses.at(-1)).toBe(4000);
  });

  it('counts an outage once, however many tiles were asked for in it', async () => {
    const server = serverOf({ [packPath(here)]: 'refuse', [packPath(beside)]: 'refuse' });
    const source = sourceOf(server);
    const both = await Promise.all([source.open(here, page), source.open(beside, page)]);
    expect(both).toMatchObject([{ againMs: 4000 }, { againMs: 4000 }]);
  });

  it('is asked again only after a pause also by a request that was sent before the others failed', async () => {
    const server = serverOf({ [packPath(here)]: 'hang', [packPath(beside)]: 'refuse' });
    const source = sourceOf(server);
    const slow = source.open(here, page);
    expect(await source.open(beside, page)).toMatchObject({ state: 'away', againMs: 4000 });
    await vi.advanceTimersByTimeAsync(QUIET_MS);
    // The pause of the first failure is over. It is one outage, so the next is no longer.
    expect(await slow).toMatchObject({ state: 'away', againMs: 4000 });
    expect(await source.open(beside, page)).toMatchObject({ state: 'away' });
    expect(server.asked).toHaveLength(2);
  });

  it.each([400, 403, 451])(
    'is not one that refuses one address: %s is of that tile alone',
    async (status) => {
      const server = serverOf({ [packPath(here)]: status });
      await server.put(beside);
      const source = sourceOf(server);
      const answer = await until(source.open(here, page));
      expect(answer).toMatchObject({ state: 'away', why: `status ${status}`, againMs: 4000 });
      // The others are asked for as usual, and this one after a pause of its own, later each time.
      expect((await until(source.open(beside, page).then(take))).state).toBe('whole');
      const asked = server.asked.length;
      expect(await source.open(here, page)).toMatchObject({ state: 'away' });
      expect(server.asked).toHaveLength(asked);
      await vi.advanceTimersByTimeAsync(4000);
      expect(await until(source.open(here, page))).toMatchObject({ againMs: 8000 });
      await vi.advanceTimersByTimeAsync(8000);
      await server.put(here);
      expect((await until(source.open(here, page).then(take))).state).toBe('whole');
    },
  );

  it('nor for a file of a good pack', async () => {
    const server = serverOf();
    await server.put(here);
    await server.put(beside);
    server.does[file('rail')] = 403;
    const source = sourceOf(server);
    const got = await until(source.open(here, page).then(take));
    expect(got).toMatchObject({ state: 'away', againMs: 4000 });
    expect((await until(source.open(beside, page).then(take))).state).toBe('whole');
    // Its manifest is good each time, and that does not make the pause short again.
    await vi.advanceTimersByTimeAsync(4000);
    expect(await until(source.open(here, page).then(take))).toMatchObject({ againMs: 8000 });
  });

  it('is told with the longer pause, where a tile has one of its own', async () => {
    const server = serverOf({ [packPath(here)]: 403, [packPath(beside)]: 'refuse' });
    const source = sourceOf(server);
    await until(source.open(here, page));
    await vi.advanceTimersByTimeAsync(4000);
    await until(source.open(here, page));
    await source.open(beside, page);
    expect(await source.open(here, page)).toMatchObject({ why: 'status 403' });
    expect(await source.open(beside, page)).toMatchObject({ why: 'Failed to fetch' });
  });

  it.each<Does>([503, 'refuse', 'stall'])(
    'also after a good manifest, where a file gets: %s',
    async (does) => {
      const server = serverOf();
      await server.put(here);
      server.does[file('rail')] = does;
      const source = sourceOf(server);
      const got = await until(source.open(here, page).then(take));
      expect(got).toMatchObject({ state: 'away', againMs: retryAfter(1) });
      expect(server.under).toBe(0);
      await server.put(here);
      await vi.advanceTimersByTimeAsync(retryAfter(1));
      expect((await until(source.open(here, page).then(take))).state).toBe('whole');
    },
  );

  it('is not a slow one: a file may take long as long as it goes on', async () => {
    const server = serverOf();
    await server.put(here);
    const slow = (async (url: string, init: RequestInit) => {
      if (!url.endsWith('streets.pack')) return server.get(url, init);
      const bytes = contentOf('streets');
      let at = 0;
      const pull = (stream: ReadableStreamDefaultController) =>
        new Promise<void>((done) =>
          setTimeout(() => {
            if (at < bytes.length) stream.enqueue(bytes.subarray(at, ++at));
            else stream.close();
            done();
          }, QUIET_MS / 2),
        );
      return new Response(new ReadableStream({ pull }));
    }) as typeof fetch;
    const source = new PackSource(base, { fetch: slow });
    const got = await until(source.open(here, page).then(take), 200_000);
    expect(got.state).toBe('whole');
  });
});

describe('an abort', () => {
  const reason = new Error('nobody wants it');

  it('ends the question for the manifest, and says nothing of the host', async () => {
    const server = serverOf({ [packPath(here)]: 'hang' });
    const source = sourceOf(server);
    const giveUp = new AbortController();
    const asked = source.open(here, page, giveUp.signal);
    giveUp.abort(reason);
    await expect(asked).rejects.toBe(reason);
    expect(server.under).toBe(0);
    await expect(source.open(here, page, giveUp.signal)).rejects.toBe(reason);
    expect(server.asked).toHaveLength(1);
    await server.put(here);
    expect((await until(source.open(here, page))).state).toBe('open');
  });

  it('ends the files, those that wait for their turn too, and leaves the turns to others', async () => {
    const server = serverOf();
    await server.put(here);
    await server.put(beside);
    for (const name of packFiles) server.does[file(name)] = 'hang';
    const source = sourceOf(server);
    const giveUp = new AbortController();
    const pack = opened(await until(source.open(here, page, giveUp.signal)));
    const whole = pack.whole(outlines);
    await vi.advanceTimersByTimeAsync(10);
    expect(server.under).toBe(MAX_FILES);
    giveUp.abort(reason);
    await expect(whole).rejects.toBe(reason);
    expect(server.under).toBe(0);
    expect(server.asked).toHaveLength(1 + MAX_FILES);
    expect((await until(source.open(beside, page).then(take))).state).toBe('whole');
  });

  /** A pack whose files are all here, while the page still looks for its outlines. */
  const filesHere = async (signal: AbortSignal) => {
    const server = serverOf();
    await server.put(here);
    const pack = opened(await until(sourceOf(server).open(here, page, signal)));
    await until(vi.waitFor(() => expect(server.asked).toHaveLength(packFiles.length)));
    await until(vi.waitFor(() => expect(server.under).toBe(0)));
    for (let i = 0; i < 20; i++) await new Promise((turn) => setImmediate(turn));
    return pack;
  };

  it('ends the wait for the outlines, though the files are here', async () => {
    const giveUp = new AbortController();
    const pack = await filesHere(giveUp.signal);
    const whole = pack.whole(new Promise(() => undefined));
    giveUp.abort(reason);
    await expect(whole).rejects.toBe(reason);
  });

  it('is told, and no pack, whenever the outlines come, fit or fail', async () => {
    const giveUp = new AbortController();
    const pack = await filesHere(giveUp.signal);
    let tell!: (hash: string) => void;
    const late = pack.whole(new Promise((resolve) => (tell = resolve)));
    giveUp.abort(reason);
    tell(outlines);
    await expect(late).rejects.toBe(reason);
    await expect(pack.whole(outlines)).rejects.toBe(reason);
    await expect(pack.whole('c'.repeat(64))).rejects.toBe(reason);
    await expect(pack.whole(Promise.reject(new Error('cancelled')))).rejects.toBe(reason);
  });

  it('while a file is looked at does not make the pack a damaged one', async () => {
    const server = serverOf();
    await server.put(here);
    const giveUp = new AbortController();
    let looked = false;
    const source = sourceOf(server, () => {
      if (looked) return;
      looked = true;
      giveUp.abort(reason);
      throw new Error('its reader was stopped');
    });
    const whole = source.open(here, page, giveUp.signal).then(take);
    await expect(until(whole)).rejects.toBe(reason);
    expect((await until(source.open(here, page).then(take))).state).toBe('whole');
  });

  it('is what a failure of the outlines comes to for the files: it is told, and they end', async () => {
    const server = serverOf();
    await server.put(here);
    for (const name of packFiles) server.does[file(name)] = 'hang';
    const source = sourceOf(server);
    const pack = opened(await until(source.open(here, page)));
    await vi.advanceTimersByTimeAsync(10);
    expect(server.under).toBe(MAX_FILES);
    const failure = new Error('no buildings');
    await expect(pack.whole(Promise.reject(failure))).rejects.toBe(failure);
    await vi.advanceTimersByTimeAsync(10);
    expect(server.under).toBe(0);
    expect(server.asked).toHaveLength(1 + MAX_FILES);
    // It says nothing of the pack or its host.
    await server.put(here);
    expect((await until(source.open(here, page).then(take))).state).toBe('whole');
  });

  it('of a pack that nobody waits for is no error of the page', async () => {
    const unheard = vi.fn();
    process.on('unhandledRejection', unheard);
    try {
      const server = serverOf();
      await server.put(here);
      const giveUp = new AbortController();
      opened(await until(sourceOf(server).open(here, page, giveUp.signal)));
      giveUp.abort(reason);
      for (let i = 0; i < 5; i++) await new Promise((turn) => setImmediate(turn));
      expect(unheard).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unheard);
    }
  });
});
