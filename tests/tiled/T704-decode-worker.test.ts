import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { BufferAttribute, Sphere } from 'three';
import { describe, expect, it } from 'vitest';
import * as coarse from '../../src/tiled/coarse';
import * as farRoofs from '../../src/tiled/far-roofs';
import * as format from '../../src/tiled/format';
import * as geometry3d from '../../src/tiled/geometry3d';
import * as layers from '../../src/tiled/layers/format';
import * as heights from '../../src/tiled/layers/terrain/heights';
import * as packOpen from '../../src/tiled/pack-open';
import * as placeNames from '../../src/tiled/place-names';
import * as pmtiles from '../../src/tiled/pmtiles';
import { toBufferGeometry } from '../../src/tiled/three-adapter';
import {
  createTileDecoder,
  defaultWorkers,
  inlineWorker,
  type WorkerLike,
} from '../../src/tiled/tile-decoder';
import {
  createTileHandler,
  DECODE_KINDS,
  type DecodedTile3d,
  transferables,
  type DecodeKind,
  type FromWorker,
  type ToWorker,
} from '../../src/tiled/tile-protocol';
import { Skipped } from '../../src/tiled/tiles';
import { goldenCases, type GoldenLib } from './golden';

// TASK-704: the tile decode worker. Vitest runs no web workers: the worker's handler runs as a
// function, its messages passed through a structured clone with their buffers transferred (what
// postMessage does), and the pool runs on workers made of that.

const lib: GoldenLib = {
  format,
  geometry3d,
  layers,
  coarse,
  farRoofs,
  placeNames,
  heights,
  pmtiles,
  packOpen,
};
const gzip = (b: Uint8Array) => new Uint8Array(gzipSync(b, { level: 9 }));
const cases = goldenCases(lib, gzip);
const raw = (kind: DecodeKind, name: string) => ({ kind, raw: cases[name]! });

/** Each kind, by the golden case (TASK-703) it decodes, and how the views decode it on the main
 * thread today (Frankfurt's view3d.ts, coarse-view.ts, layers/terrain/view.ts). */
const KINDS = [
  { ...raw('layer', 'layer'), main: (r: Uint8Array) => layers.decodeLayerTile(r) },
  { ...raw('near3d', 'near3d'), main: (r: Uint8Array) => geometry3d.decodeTile3d(r) },
  { ...raw('far3d', 'far3d'), main: (r: Uint8Array) => geometry3d.decodeTile3d(r) },
  ...['coarse', 'coarseMerge', 'coarseSplit', 'coarseThin'].map((name) => ({
    ...raw('coarse', name),
    name,
    main: (r: Uint8Array) => coarse.coarseTile(layers.decodeLayerTile(r)),
  })),
  {
    ...raw('heights', 'terrainHeights'),
    main: (r: Uint8Array) => {
      const tile = layers.decodeLayerTile(r);
      return { ...(tile.extra as object), h: tile.instances.heights!.h!.array };
    },
  },
  { ...raw('tiled', 'container'), main: (r: Uint8Array) => format.decodeTiled(r) },
];

/** A value with each typed array as its type, length and bytes' hash: equal byte for byte. */
function canon(v: unknown): unknown {
  if (ArrayBuffer.isView(v)) {
    const bytes = new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
    const hash = createHash('sha256').update(bytes).digest('hex');
    return `${v.constructor.name}(${(v as unknown as ArrayLike<number>).length}) ${hash}`;
  }
  if (Array.isArray(v)) return v.map(canon);
  if (v && typeof v === 'object')
    return Object.fromEntries(
      Object.entries(v)
        .filter(([, x]) => x !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, x]) => [k, canon(x)]),
    );
  return v;
}

/** What postMessage does to a message: cloned, its transfer list's buffers moved. */
const sent = <T>(message: T, transfer: Transferable[]) =>
  structuredClone(message, { transfer: transfer as Transferable[] }) as T;

/** The handler's answers to `messages`, each as the other side receives it. */
async function run(messages: ToWorker[]) {
  const answers: FromWorker[] = [];
  const handle = createTileHandler((m, t) => answers.push(sent(m, t)));
  await Promise.all(messages.map((m) => handle(m)));
  return answers.sort((a, b) => ('id' in a ? a.id : 0) - ('id' in b ? b.id : 0));
}

const flush = () => new Promise((r) => setTimeout(r, 0));

/** A worker made of the handler, its messages both ways cloned and transferred, its answers a
 * task later (as a worker's are); what it answered, by type, in `answered`. */
function clonedWorker(): WorkerLike & { closed: boolean; answered: string[] } {
  let deliver: (m: FromWorker) => void = () => {};
  const worker = {
    closed: false,
    answered: [] as string[],
    post: (m: ToWorker, t: Transferable[]) => void (!worker.closed && handle(sent(m, t))),
    listen(onMessage: (m: FromWorker) => void) {
      deliver = onMessage;
      setTimeout(() => !worker.closed && deliver({ type: 'ready' }));
    },
    terminate: () => void (worker.closed = true),
  };
  const handle = createTileHandler((m, t) => {
    const copy = sent(m, t);
    worker.answered.push(m.type);
    setTimeout(() => !worker.closed && deliver(copy));
  });
  return worker;
}

/** A worker that answers only when told: what it was sent, and its requests' answers held. */
function manualWorkers() {
  const sentIds: number[] = [];
  const cancels: number[] = [];
  const held = new Map<number, (type?: 'done' | 'error') => void>();
  let made = 0;
  const make = (): WorkerLike => {
    made++;
    let deliver: (m: FromWorker) => void = () => {};
    return {
      post(m) {
        if (m.type === 'cancel') return void cancels.push(m.id);
        sentIds.push(m.id);
        held.set(m.id, (type = 'done') => {
          held.delete(m.id);
          deliver(
            type === 'done'
              ? { type, id: m.id, kind: m.kind, value: { id: m.id } as never, ms: ZERO }
              : { type, id: m.id, name: 'Error', message: `failed ${m.id}` },
          );
        });
      },
      listen: (onMessage) => void (deliver = onMessage),
      terminate: () => {},
    };
  };
  return { make, sentIds, cancels, held, made: () => made };
}
const ZERO = { gunzip: 0, decode: 0 };
const gz = (name: string) => gzip(cases[name]!);

describe('T704: the protocol', () => {
  it('covers each kind of the core formats', () => {
    expect([...DECODE_KINDS].sort()).toEqual(
      ['coarse', 'far3d', 'heights', 'layer', 'near3d', 'tiled'].sort(),
    );
    expect(new Set(KINDS.map((k) => k.kind))).toEqual(new Set(DECODE_KINDS));
  });

  it.each(KINDS.map((k) => [('name' in k && k.name) || k.kind, k] as const))(
    '%s: the answer, cloned and transferred, equals the main-thread decode byte for byte',
    async (_, { kind, raw: file, main }) => {
      const bytes = gzip(file);
      const answers = await run([{ type: 'decode', id: 7, kind, bytes }]);
      expect(answers.length).toBe(1);
      const answer = answers[0]!;
      expect(answer.type).toBe('done');
      if (answer.type !== 'done') return;
      expect(answer.id).toBe(7);
      expect(answer.kind).toBe(kind);
      expect(answer.ms.gunzip).toBeGreaterThanOrEqual(0);
      expect(canon(answer.value)).toEqual(canon(main(file)));
      // The gzipped bytes are not handed back unless asked.
      expect(answer.gz).toBeUndefined();
    },
  );

  it('hands every buffer of a value over once, and gives the bytes back when asked', async () => {
    const bytes = gz('near3d');
    const length = bytes.length;
    const answers: { message: FromWorker; transfer: Transferable[] }[] = [];
    const handle = createTileHandler((message, transfer) => answers.push({ message, transfer }));
    await handle({ type: 'decode', id: 1, kind: 'near3d', bytes, keepGz: true });
    const { message, transfer } = answers[0]!;
    if (message.type !== 'done') throw new Error(message.type);
    // The attributes are views on the file's one buffer; each index its own.
    const tile = message.value as DecodedTile3d;
    const buffers = new Set<ArrayBufferLike>([bytes.buffer, tile.piers.buffer]);
    for (const mesh of Object.values(tile.meshes)) {
      buffers.add(mesh.index.buffer);
      for (const a of Object.values(mesh.attributes)) buffers.add(a.array.buffer);
    }
    expect(new Set(transfer)).toEqual(buffers);
    expect(transfer.length).toBe(buffers.size);
    expect(message.gz).toBe(bytes);
    // Received, the views share their buffer still, and the bytes come back whole.
    const got = sent(message, transfer);
    if (got.type !== 'done') throw new Error(got.type);
    const back = got.value as DecodedTile3d;
    expect(back.meshes.buildings!.attributes.normal!.array.buffer).toBe(
      back.meshes.buildings!.attributes.position!.array.buffer,
    );
    expect(got.gz!.length).toBe(length);
    expect(bytes.byteLength).toBe(0);
  });

  it('transferables walks plain values and skips what cannot move', () => {
    const a = new Float32Array(4);
    const shared = new Int16Array(new SharedArrayBuffer(8));
    expect(
      transferables({ x: [a, a.subarray(1)], y: { z: new Uint8Array(a.buffer) }, shared, n: 1 }),
    ).toEqual([a.buffer]);
  });

  it('drops a request cancelled while it runs, and answers nothing else for it', async () => {
    const answers = await run([
      { type: 'decode', id: 1, kind: 'layer', bytes: gz('layer') },
      { type: 'decode', id: 2, kind: 'far3d', bytes: gz('far3d') },
      { type: 'cancel', id: 1 },
    ]);
    expect(answers.map((a) => [a.type, 'id' in a && a.id])).toEqual([
      ['dropped', 1],
      ['done', 2],
    ]);
    // A cancel for a request done already is ignored.
    expect(await run([{ type: 'cancel', id: 9 }])).toEqual([]);
  });

  it('answers an error for bytes that do not decode, or a file of another kind', async () => {
    const answers = await run([
      { type: 'decode', id: 1, kind: 'layer', bytes: Uint8Array.from([1, 2, 3, 4]) },
      { type: 'decode', id: 2, kind: 'near3d', bytes: gz('far3d') },
      { type: 'decode', id: 3, kind: 'layer', bytes: gz('near3d') },
      { type: 'decode', id: 4, kind: 'heights', bytes: gz('layer') },
      { type: 'decode', id: 5, kind: 'nonsense' as DecodeKind, bytes: gz('layer') },
      { type: 'decode', id: 6, kind: 'layer', bytes: gzip(Uint8Array.from([0, 1, 2, 3, 4, 5])) },
      { type: 'decode', id: 7, kind: 'constructor' as DecodeKind, bytes: gz('layer') },
    ]);
    expect(answers.every((a) => a.type === 'error')).toBe(true);
    const messages = Object.fromEntries(
      answers.map((a) => [(a as { id: number }).id, (a as { message: string }).message]),
    );
    expect(messages[2]).toBe('Not a cityflows-tiled-3d tile: cityflows-tiled-far');
    expect(messages[3]).toBe('Not a layer tile: cityflows-tiled-3d');
    expect(messages[4]).toBe('golden 3_4: no heights');
    expect(messages[5]).toBe('Unknown tile kind nonsense');
    expect(messages[6]).toBe('Not a tiled file');
    expect(messages[7]).toBe('Unknown tile kind constructor');
  });
});

describe('T704: the pool', () => {
  it('decodes each kind through cloning workers and through the fallback alike', async () => {
    const workers: ReturnType<typeof clonedWorker>[] = [];
    const pool = createTileDecoder({
      workers: 3,
      makeWorker: () => {
        const w = clonedWorker();
        workers.push(w);
        return w;
      },
    });
    const fallback = createTileDecoder({ workers: 2, makeWorker: () => null });
    const fromPool = await Promise.all(KINDS.map((k) => pool.decode(k.kind, gzip(k.raw))));
    const fromMain = await Promise.all(KINDS.map((k) => fallback.decode(k.kind, gzip(k.raw))));
    KINDS.forEach((k, i) => {
      const main = canon(k.main(k.raw));
      expect(canon(fromPool[i]!.value)).toEqual(main);
      expect(canon(fromMain[i]!.value)).toEqual(main);
      expect(fromPool[i]!.inline).toBe(false);
      expect(fromMain[i]!.inline).toBe(true);
    });
    expect(workers.length).toBe(3);
    expect(pool.stats()).toMatchObject({
      size: 3,
      workers: 3,
      fallback: false,
      done: KINDS.length,
    });
    expect(fallback.stats()).toMatchObject({ workers: 0, fallback: true, done: KINDS.length });
    pool.dispose();
    expect(workers.every((w) => w.closed)).toBe(true);
  });

  it('hands over bytes that own their buffer, copies a view on part of one or when asked', async () => {
    const pool = createTileDecoder({ workers: 1, makeWorker: clonedWorker });
    const own = gz('layer');
    const file = gz('layer');
    const big = new Uint8Array(file.length + 16);
    big.set(file, 16);
    const part = big.subarray(16);
    const kept = gz('layer');
    const [a, b, c] = await Promise.all([
      pool.decode('layer', own),
      pool.decode('layer', part),
      pool.decode('layer', kept, { copy: true, keepGz: true }),
    ]);
    expect(own.byteLength).toBe(0);
    expect(part.byteLength).toBe(file.length);
    expect(kept.byteLength).toBe(file.length);
    expect(canon(a!.value)).toEqual(canon(b!.value));
    expect(canon(c!.value)).toEqual(canon(a!.value));
    expect(c!.gz).toEqual(file);
    // Without a worker nothing is handed over.
    const fallback = createTileDecoder({ makeWorker: () => null });
    const mine = gz('layer');
    await fallback.decode('layer', mine);
    expect(mine.byteLength).toBe(file.length);
  });

  it('sends waiting requests lowest priority first, the first asked among equals', async () => {
    const m = manualWorkers();
    const pool = createTileDecoder({ workers: 1, makeWorker: m.make });
    let late = 9;
    const all = [5, 3, 1, 1, 3, () => late].map((priority) =>
      pool.decode('layer', new Uint8Array(4), { priority }),
    );
    // The first goes at once: the worker was free.
    expect(m.sentIds).toEqual([1]);
    late = 0; // A priority read when a worker frees.
    for (let k = 0; k < 6; k++) m.held.get(m.sentIds.at(-1)!)!();
    const values = await Promise.all(all);
    expect(m.sentIds).toEqual([1, 6, 3, 4, 2, 5]);
    expect(values.map((v) => (v.value as unknown as { id: number }).id)).toEqual([
      1, 2, 3, 4, 5, 6,
    ]);
  });

  it('runs at most its size at once, a worker made as one is needed', async () => {
    const m = manualWorkers();
    const pool = createTileDecoder({ workers: 2, makeWorker: m.make });
    const first = pool.decode('layer', new Uint8Array(4));
    expect(m.made()).toBe(1);
    m.held.get(1)!();
    await first;
    const rest = [0, 1, 2, 3].map(() => pool.decode('layer', new Uint8Array(4)));
    expect(m.made()).toBe(2);
    expect(m.sentIds).toEqual([1, 2, 3]);
    expect(pool.stats()).toMatchObject({ inFlight: 2, waiting: 2 });
    for (const id of [2, 3, 4, 5]) m.held.get(id)!();
    await Promise.all(rest);
    expect(m.sentIds).toEqual([1, 2, 3, 4, 5]);
    expect(defaultWorkers(16)).toBe(4);
    expect(defaultWorkers(2)).toBe(1);
    expect(defaultWorkers(0)).toBe(3);
  });

  it('drops a waiting request whose signal aborts, never sending it', async () => {
    const m = manualWorkers();
    const pool = createTileDecoder({ workers: 1, makeWorker: m.make });
    const first = pool.decode('layer', new Uint8Array(4));
    const cancel = new AbortController();
    const second = pool.decode('layer', new Uint8Array(4), { signal: cancel.signal });
    const third = pool.decode('layer', new Uint8Array(4));
    cancel.abort();
    await expect(second).rejects.toBeInstanceOf(Skipped);
    m.held.get(1)!();
    await first;
    m.held.get(3)!();
    await third;
    expect(m.sentIds).toEqual([1, 3]);
    expect(m.cancels).toEqual([]);
    // Aborted before it is asked: never queued.
    await expect(
      pool.decode('layer', new Uint8Array(4), { signal: AbortSignal.abort() }),
    ).rejects.toBeInstanceOf(Skipped);
    expect(m.sentIds).toEqual([1, 3]);
  });

  it('cancels a request in flight: its result is never delivered, its worker frees when it answers', async () => {
    const m = manualWorkers();
    const pool = createTileDecoder({ workers: 1, makeWorker: m.make });
    const cancel = new AbortController();
    let delivered = false;
    const first = pool.decode('layer', new Uint8Array(4), { signal: cancel.signal });
    void first.then(() => (delivered = true)).catch(() => {});
    const second = pool.decode('layer', new Uint8Array(4));
    cancel.abort();
    await expect(first).rejects.toBeInstanceOf(Skipped);
    expect(m.cancels).toEqual([1]);
    // Its slot is held until the worker answers, even with the decode it raced to finish.
    await flush();
    expect(m.sentIds).toEqual([1]);
    m.held.get(1)!('done');
    expect(m.sentIds).toEqual([1, 2]);
    m.held.get(2)!();
    await second;
    expect(delivered).toBe(false);
    expect(pool.stats()).toMatchObject({ done: 1, dropped: 1 });
  });

  it('cancels through a real handler: the worker drops it after its gunzip', async () => {
    let worker: ReturnType<typeof clonedWorker> | undefined;
    const pool = createTileDecoder({ workers: 1, makeWorker: () => (worker = clonedWorker()) });
    const cancel = new AbortController();
    const first = pool.decode('near3d', gz('near3d'), { signal: cancel.signal });
    const second = pool.decode('far3d', gz('far3d'));
    // The request went (its gunzip runs in the worker); the cancel follows it.
    cancel.abort();
    await expect(first).rejects.toBeInstanceOf(Skipped);
    const far = await second;
    expect(far.value.kind).toBe(geometry3d.FAR3D_KIND);
    expect(worker!.answered).toEqual(['dropped', 'done']);
    expect(pool.stats()).toMatchObject({ done: 1, dropped: 1, waiting: 0, inFlight: 0 });
  });

  it('rejects a request whose file does not decode, and goes on', async () => {
    const pool = createTileDecoder({ workers: 1, makeWorker: clonedWorker });
    await expect(pool.decode('near3d', gz('far3d'))).rejects.toThrow(
      'Not a cityflows-tiled-3d tile: cityflows-tiled-far',
    );
    await expect(pool.decode('layer', Uint8Array.from([9, 9, 9]))).rejects.toBeInstanceOf(Error);
    expect((await pool.decode('far3d', gz('far3d'))).value.kind).toBe(geometry3d.FAR3D_KIND);
    expect(pool.stats()).toMatchObject({ errors: 2, done: 1, workers: 1 });
  });

  it('falls back to the main thread when a worker fails before it runs', async () => {
    let made = 0;
    const broken = (): WorkerLike => {
      made++;
      let fail: (e: Error) => void = () => {};
      return {
        post: () => {},
        listen: (_, onError) => {
          fail = onError;
          setTimeout(() => fail(new Error('404 tile-worker.js')));
        },
        terminate: () => {},
      };
    };
    const pool = createTileDecoder({ workers: 2, makeWorker: broken });
    const bytes = gz('near3d');
    const values = await Promise.all([
      pool.decode('near3d', bytes),
      pool.decode('far3d', gz('far3d')),
      pool.decode('layer', gz('layer')),
    ]);
    expect(canon(values[0]!.value)).toEqual(canon(geometry3d.decodeTile3d(cases.near3d!)));
    expect(values.map((v) => v.inline)).toEqual([true, true, true]);
    expect(made).toBe(2);
    expect(pool.stats()).toMatchObject({ fallback: true, workers: 0, failedWorkers: 1, done: 3 });
    // No worker made, or none to make: the fallback too.
    const none = createTileDecoder({
      makeWorker: () => {
        throw new Error('blocked');
      },
    });
    expect((await none.decode('layer', gz('layer'))).inline).toBe(true);
  });

  it('rejects the request of a worker that fails once running, and makes another', async () => {
    let made = 0;
    let crash: (e: Error) => void = () => {};
    const pool = createTileDecoder({
      workers: 1,
      makeWorker: () => {
        made++;
        const w = clonedWorker();
        if (made > 1) return w;
        return {
          ...w,
          post: () => {},
          listen(onMessage, onError) {
            w.listen(onMessage, onError);
            crash = onError;
          },
        };
      },
    });
    const first = pool.decode('layer', gz('layer'));
    await flush();
    crash(new Error('out of memory'));
    await expect(first).rejects.toThrow('out of memory');
    expect((await pool.decode('layer', gz('layer'))).inline).toBe(false);
    expect(made).toBe(2);
  });

  it('ends what waits and runs as Skipped when disposed', async () => {
    const m = manualWorkers();
    const pool = createTileDecoder({ workers: 1, makeWorker: m.make });
    const going = [0, 1].map(() => pool.decode('layer', new Uint8Array(4)));
    pool.dispose();
    for (const p of going) await expect(p).rejects.toBeInstanceOf(Skipped);
    await expect(pool.decode('layer', new Uint8Array(4))).rejects.toBeInstanceOf(Skipped);
  });

  it('answers a microtask later on the main thread, never inside post', async () => {
    const worker = inlineWorker();
    const got: FromWorker[] = [];
    worker.listen(
      (m) => got.push(m),
      () => {},
    );
    worker.post({ type: 'decode', id: 1, kind: 'nonsense' as DecodeKind, bytes: gz('layer') }, []);
    expect(got).toEqual([]);
    await flush();
    expect(got.map((m) => m.type)).toEqual(['error']);
  });
});

describe('T704: the adapter', () => {
  it("sets a geometry's bounds from its tile's box and lets its arrays go once uploaded", () => {
    const tile = geometry3d.decodeTile3d(cases.near3d!);
    const { box, origin } = tile.meta;
    const mesh = tile.meshes.buildings!;
    const geometry = toBufferGeometry(mesh, {
      bounds: { box: box!, origin, pad: 30 },
      release: true,
    });
    expect(geometry.boundingBox!.min.toArray()).toEqual([
      box!.min[0] - origin.x,
      box!.min[1],
      box!.min[2] - origin.z,
    ]);
    const plain = toBufferGeometry(mesh);
    expect(geometry.boundingSphere!.radius).toBeCloseTo(
      geometry.boundingBox!.getBoundingSphere(new Sphere()).radius + 30,
    );
    expect(plain.boundingBox).toBeNull();
    const position = geometry.getAttribute('position') as BufferAttribute;
    const count = position.count;
    position.onUploadCallback();
    geometry.index!.onUploadCallback();
    expect(position.array).toBeInstanceOf(Float32Array);
    expect(position.array.length).toBe(0);
    expect(position.count).toBe(count);
    expect(geometry.index!.array.length).toBe(0);
    // Without `release` the arrays stay.
    (plain.getAttribute('position') as BufferAttribute).onUploadCallback();
    expect(plain.getAttribute('position').array.length).toBe(count * 3);
  });
});
