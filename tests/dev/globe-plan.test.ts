// Prototype (not for main): the tiles as decisions (dev/globe/tile-plan.ts), driven with workers
// that are only names: what is asked for, drawn and let go of as the camera moves.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WORLD, lonLatToUnit, tileKey, type TileId } from '../../dev/globe/overture';
import { FETCH_MS, type Source } from '../../dev/globe/queue';
import type { Level } from '../../dev/globe/select';
import {
  HUNG_MOST,
  STUCK_MS,
  TilePlan,
  type DrawnSlot,
  type PlanHost,
  type PlanSettings,
  type Slot,
} from '../../dev/globe/tile-plan';
import { nameOf, type PlanView } from '../../dev/globe/tile-rule';

interface FakeWorker {
  n: number;
  /** What it was given and has not answered. */
  jobs: { id: number; slot: Slot<string>; began?: boolean }[];
  cancelled: number[];
}

/** Bytes a tile comes to, by level. */
const weights: Record<Level, number> = {
  N: 150e6,
  L1: 50e6,
  'L1-plain': 20e6,
  L2: 1.2e6,
  L3: 0.9e6,
  L4: 0.9e6,
  L5: 0.9e6,
};

function world(
  settings: Partial<PlanSettings> = {},
  bytes: Partial<Record<Level, number>> = {},
  facts: Partial<Pick<PlanHost<string, FakeWorker>, 'fetch' | 'sources'>> = {},
) {
  const weighs = { ...weights, ...bytes };
  let made = 0;
  const workers: FakeWorker[] = [1, 2, 3].map((n) => ({ n, jobs: [], cancelled: [] }));
  const log = {
    drawn: new Map() as ReadonlyMap<string, DrawnSlot<string>>,
    discarded: [] as string[],
    failed: [] as [string, string][],
    aborted: [] as string[],
    started: [] as string[],
  };
  const rules: { version: string; of: Partial<Record<Level, string>> } = { version: 'a', of: {} };
  const better = new Set<string>();
  const host: PlanHost<string, FakeWorker> = {
    workers,
    fetch: ({ theme, tile }, signal) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve({ data: new ArrayBuffer(8), bytes: 8 }), 80);
        signal.addEventListener('abort', () => {
          clearTimeout(timer);
          log.aborted.push(`${theme}/${tileKey(tile)}`);
          reject(new Error('aborted'));
        });
      }),
    cached: () => false,
    sources: ({ tile }): Source[] => [{ theme: 'base', tile }],
    rules: (_, level) => rules.of[level] ?? rules.version,
    start: (worker, id, slot) => {
      worker.jobs.push({ id, slot });
      log.started.push(slot.name);
    },
    cancel: (worker, id) => worker.cancelled.push(id),
    better: (slot) => better.has(slot.name) && better.delete(slot.name),
    renew: (worker) => ({ n: worker.n + 10, jobs: [], cancelled: [] }),
    discard: (_, made) => log.discarded.push(made),
    draw: (drawn) => (log.drawn = drawn),
    failed: (name, reason) => log.failed.push([name, reason]),
    dropped: () => {},
    bytesOf: ({ level }) => weighs[level],
    ...facts,
  };
  const plan = new TilePlan<string, FakeWorker>(
    { select: 'rings', near: 1, far: 2, detail: 1, ...settings },
    host,
  );
  /** Every worker answers what it is on; those that hang do not. */
  const answer = (hangs: (slot: Slot<string>) => boolean = () => false) => {
    for (const worker of [...workers]) {
      const job = worker.jobs[0];
      if (!job || hangs(job.slot)) continue;
      plan.heard(worker);
      // A tile of zoom 14 comes in two steps, as job-build.ts sends it: what can be drawn, then
      // the rest. The others come at once.
      const twice = job.slot.level === 'L1' || job.slot.level === 'L1-plain';
      const last = !twice || job.began;
      if (last) worker.jobs.shift();
      const slot = last ? plan.finish(worker, job.id) : plan.current(job.id);
      if (slot) {
        const { rules } = slot;
        const now = slot.level;
        const starts = !job.began;
        plan.stage(slot, {
          geometry: Math.min(weighs[now], 3e6),
          textures: 0,
          join: () => {
            if (starts) {
              const was = plan.ready(slot, `${slot.name} #${++made} by ${rules}`, rules);
              if (was) log.discarded.push(was);
            }
            if (last) plan.complete(slot, rules);
          },
        });
        plan.weigh(slot, weighs[now]);
      }
      job.began = true;
      if (last) plan.pump();
    }
  };
  const step = async (hangs?: (slot: Slot<string>) => boolean) => {
    await vi.advanceTimersByTimeAsync(25);
    plan.tick(performance.now());
    answer(hangs);
  };
  const settle = async (
    hangs?: (slot: Slot<string>) => boolean,
    each?: () => void,
    most = 4000,
  ) => {
    for (let i = 0; i < most; i++) {
      await step(hangs);
      each?.();
      const { complete, near } = plan.pending();
      if (complete + near === 0 && plan.running() === 0) return i;
    }
    throw new Error(`not settled: ${JSON.stringify({ ...plan.pending(), ...plan.stats() })}`);
  };
  return { plan, workers, log, rules, better, step, settle, answer };
}

const FREIBURG = [7.8522, 47.9959] as const;
/** A view of a place from the south, `distance` metres away. */
function viewOf([lon, lat]: readonly [number, number], distance: number, pitch = 38): PlanView {
  const [ux, uy] = lonLatToUnit(lon, lat);
  const rad = Math.PI / 180;
  const mPerUnit = ((2 * Math.PI * 6378137) / 2 ** 26) * Math.cos(lat * rad);
  return {
    camera: {
      ux,
      uy: uy + (Math.cos(pitch * rad) * distance) / mPerUnit,
      heightM: Math.sin(pitch * rad) * distance,
    },
    target: { ux, uy, heightM: 0 },
    fovDeg: 42,
    aspect: 1.4,
    heightPx: 900,
    farM: Math.max(90_000, distance * 10),
    clearM: 24_000 * Math.max(1, distance / 1600),
  };
}
const at = (dx: number, dy = 0): TileId => ({ z: 14, x: 8549 + dx, y: 5695 + dy });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('the first rule', () => {
  it('holds the rings, full ones first, then near detail over the tile it belongs to', async () => {
    const { plan, log, settle } = world();
    plan.see(viewOf(FREIBURG, 900));
    await settle();
    expect(log.drawn.size).toBe(26);
    expect([...log.drawn.keys()].filter((name) => name.startsWith('L1 '))).toHaveLength(9);
    expect(log.drawn.has('N 14/8549/5695')).toBe(true);
    expect(log.started.at(-1)).toBe('N 14/8549/5695');
    expect(log.started.slice(0, 9).every((name) => name.startsWith('L1 '))).toBe(true);
  });

  it('cancels and aborts what falls behind, and lets go of what is past the rings', async () => {
    const { plan, log, workers, step, settle } = world();
    plan.see(viewOf(FREIBURG, 900));
    for (let i = 0; i < 5; i++) await step(() => true);
    expect(workers.some((worker) => worker.jobs.length)).toBe(true);
    plan.see(viewOf([8.6821, 50.1109], 900));
    await vi.advanceTimersByTimeAsync(110);
    plan.tick(performance.now());
    expect(workers.flatMap((worker) => worker.cancelled).length).toBeGreaterThan(0);
    expect(log.aborted.length).toBeGreaterThan(0);
    await settle();
    expect([...plan.slots.values()].every(({ tile }) => tile.x > 8570)).toBe(true);
  });

  it('gives a plain tile its full view though it came near while it was being built', async () => {
    const { plan, log, step, settle } = world({ detail: 0 });
    const plain = nameOf({ tile: at(2), level: 'L1-plain' });
    plan.see(viewOf(FREIBURG, 900));
    // Until the plain tile is with a worker.
    while (plan.slots.get(plain)?.state !== 'building') await step((slot) => slot.name === plain);
    plan.see(viewOf([7.8522 + 360 / 2 ** 14, 47.9959], 900));
    await settle();
    expect(log.drawn.has(nameOf({ tile: at(2), level: 'L1' }))).toBe(true);
    expect(plan.slots.has(plain)).toBe(false);
  });

  it('builds near detail once for a camera that goes to and fro', async () => {
    const { plan, log, settle } = world();
    const steps = [0, 1, 2, 1, 0, 2, 0];
    for (const dx of steps) {
      plan.see(viewOf([7.8522 + (dx * 360) / 2 ** 14, 47.9959], 900));
      await settle();
    }
    const near = log.started.filter((name) => name.startsWith('N '));
    expect(near).toHaveLength(new Set(near).size);
    expect(near).toHaveLength(3);
  });
});

describe('a job that does not end', () => {
  const stuck = 'N 14/8549/5695';

  it('has its worker replaced and is begun once more, then not before the rules change', async () => {
    const { plan, log, workers, rules, settle } = world();
    const first = [...workers];
    plan.see(viewOf(FREIBURG, 900));
    const start = performance.now();
    await settle((slot) => slot.name === stuck, undefined, 8000);
    expect(performance.now() - start).toBeGreaterThan(2 * STUCK_MS);
    expect(log.failed).toEqual([
      [stuck, 'stopped: no answer for 60 s (it is tried once more)'],
      [stuck, 'stopped: no answer for 60 s'],
    ]);
    // The second try may be with the worker that took the place of the first.
    expect(workers.some((worker) => !first.includes(worker))).toBe(true);
    expect(plan.running()).toBe(0);
    expect(plan.nearDetail()).toEqual([
      { tile: '14/8549/5695', state: 'failed', reason: 'stopped: no answer for 60 s' },
    ]);
    // Not when the camera comes back, nor when the place is entered again.
    plan.see(viewOf([8.6821, 50.1109], 900));
    await settle();
    plan.clear();
    plan.see(viewOf(FREIBURG, 900));
    await settle();
    expect(log.started.filter((name) => name === stuck)).toHaveLength(2);
    expect(plan.failureOf(plan.slots.get(stuck)!)).toMatch(/stopped/);
    rules.version = 'b';
    plan.setRules();
    await settle();
    expect(log.started.filter((name) => name === stuck)).toHaveLength(3);
    expect(log.drawn.has(stuck)).toBe(true);
    expect(plan.nearDetail()).toEqual([{ tile: '14/8549/5695', state: 'done' }]);
  });

  it('is there where only the first try hung', async () => {
    const { plan, log, settle } = world();
    plan.see(viewOf(FREIBURG, 900));
    let tries = 0;
    const hangs = ({ name }: Slot<string>) => {
      tries = log.started.filter((started) => started === stuck).length;
      return name === stuck && tries < 2;
    };
    // The page never counts it as settled in between.
    await settle(hangs, () => tries < 1 || expect(plan.pending().near + tries).toBeGreaterThan(1));
    expect(log.drawn.has(stuck)).toBe(true);
    expect(log.failed).toHaveLength(1);
    expect(plan.nearDetail()).toEqual([{ tile: '14/8549/5695', state: 'done' }]);
  });

  it('is not one whose worker still says something', async () => {
    const { plan, log, workers, step } = world();
    const first = [...workers];
    plan.see(viewOf(FREIBURG, 900));
    for (let i = 0; i < (5 * STUCK_MS) / 25; i++) {
      await step(({ name }) => name === stuck);
      const at = workers.find((worker) => worker.jobs[0]?.slot.name === stuck);
      if (at && i % 400 === 0) plan.heard(at);
    }
    expect(workers).toEqual(first);
    expect(log.failed).toEqual([]);
    expect(plan.nearDetail()).toEqual([{ tile: '14/8549/5695', state: 'building' }]);
  });

  it('frees a worker whose job was cancelled and never said so', async () => {
    const { plan, settle } = world({ detail: 0 });
    const hung = nameOf({ tile: at(0), level: 'L1' });
    plan.see(viewOf(FREIBURG, 900));
    await vi.advanceTimersByTimeAsync(25);
    plan.tick(performance.now());
    await vi.advanceTimersByTimeAsync(25);
    plan.see(viewOf([8.6821, 50.1109], 900));
    await settle((slot) => slot.name === hung);
    expect(plan.running()).toBe(0);
  });
});

describe('what is kept of the jobs that hung', () => {
  const of = (plan: TilePlan<string, FakeWorker>) =>
    plan as unknown as { hung: Map<string, number>; failures: Map<string, { stuck?: boolean }> };

  it('is the failure alone once a job is given up', async () => {
    const { plan, settle } = world();
    plan.see(viewOf(FREIBURG, 900));
    await settle(({ level }) => level === 'N', undefined, 8000);
    expect([...of(plan).failures.values()].filter(({ stuck }) => stuck)).toHaveLength(1);
    expect(of(plan).hung.size).toBe(0);
  });

  it('does not grow without end', async () => {
    const { plan } = world({ detail: 0 });
    for (let place = 0; place < 14; place++) {
      plan.clear();
      plan.see(viewOf([7.8522 + place / 4, 47.9959], 900));
      for (let i = 0; i < 160; i++) {
        await vi.advanceTimersByTimeAsync(4000);
        plan.tick(performance.now());
      }
    }
    expect([...of(plan).failures.values()].filter(({ stuck }) => stuck).length).toBe(HUNG_MOST);
  });
});

describe('a near detail that is let go of as it joins', () => {
  it('is not left behind for the next move of the camera', async () => {
    const { plan, workers, step } = world({ near: 1, far: 1 });
    const name = 'N 14/8549/5695';
    plan.see(viewOf(FREIBURG, 900));
    const onIt = () => workers.find((worker) => worker.jobs[0]?.slot.name === name);
    while (!onIt()) await step(({ level }) => level === 'N');
    // Its job ends, and the camera leaves for the next tile before its last piece has joined, which
    // finds that all of it is to be built again.
    const worker = onIt()!;
    const slot = plan.finish(worker, worker.jobs.shift()!.id)!;
    let left = false;
    const join = () => (left ? plan.redo(slot, true) : plan.stage(slot, piece));
    const piece = { geometry: 0, textures: 0, join, discard: () => {} };
    plan.stage(slot, piece);
    plan.pump();
    plan.see(viewOf([7.8522 + 360 / 2 ** 14, 47.9959], 900));
    for (let i = 0; i < 200; i++) await step(({ level }) => level === 'N');
    expect(plan.wanted().has(name)).toBe(false);
    expect(plan.slots.get(name)).toBe(slot);
    left = true;
    for (let i = 0; i < 40; i++) await step(({ level }) => level === 'N');
    expect(plan.slots.has(name)).toBe(false);
  });
});

describe('what goes wrong on the page', () => {
  const name = 'L1 14/8549/5695';

  it('as a piece joins fails that tile, and no other piece of the frame is lost', async () => {
    const { plan, log, workers, step } = world({ detail: 0, near: 0, far: 1 });
    plan.see(viewOf(FREIBURG, 900));
    let discarded = 0,
      more = 0;
    for (let i = 0; i < 6000; i++) {
      await step((slot) => slot.name === name);
      for (const worker of workers) {
        const job = worker.jobs[0];
        if (job?.slot.name !== name) continue;
        worker.jobs.shift();
        const slot = plan.finish(worker, job.id)!;
        const piece = { geometry: 0, textures: 0, discard: () => void discarded++ };
        plan.stage(slot, {
          ...piece,
          join: () => {
            throw new TypeError('no such mesh');
          },
        });
        // Of the same frame, and after what it was to join.
        plan.stage(slot, { ...piece, join: () => void more++ });
        plan.pump();
      }
    }
    expect(more).toBe(0);
    expect(discarded).toBe(8);
    expect(log.failed).toEqual(Array(4).fill([name, 'TypeError: no such mesh']));
    expect(log.drawn.size).toBe(8);
    expect(plan.pending()).toEqual({ first: 0, complete: 0, near: 0 });
  });

  it('is not that a piece joins of a tile that went in the same frame', async () => {
    const { plan, settle } = world({ detail: 0, near: 0, far: 1 });
    plan.see(viewOf(FREIBURG, 900));
    await settle();
    const [one, two] = ['L1 14/8549/5695', 'L1-plain 14/8550/5695'].map((of) =>
      plan.slots.get(of)!,
    );
    const done: string[] = [];
    const piece = { geometry: 0, textures: 0 };
    // As where the first is too much for the memory set aside.
    plan.stage(one!, { ...piece, join: () => plan.drop(two!.name) });
    const [join, discard] = ['joined', 'discarded'].map((what) => () => void done.push(what));
    plan.stage(two!, { ...piece, join: join!, discard });
    await vi.advanceTimersByTimeAsync(25);
    plan.tick(performance.now());
    expect(done).toEqual(['discarded']);
  });

  it('as the page looks for what a tile is made of fails it too', async () => {
    let broken = true;
    const { plan, log, settle } = world(
      { detail: 0, near: 0, far: 0 },
      {},
      {
        sources: async () => {
          await Promise.resolve();
          if (broken) throw new Error('no such key');
          return [];
        },
      },
    );
    plan.see(viewOf(FREIBURG, 900));
    for (let i = 0; i < 40; i++) {
      await vi.advanceTimersByTimeAsync(25);
      plan.tick(performance.now());
    }
    expect(log.failed).toEqual([[name, 'Error: no such key']]);
    broken = false;
    await vi.advanceTimersByTimeAsync(4000);
    await settle();
    expect(log.drawn.has(name)).toBe(true);
  });
});

describe('a worker that breaks', () => {
  const run = async (level: Level, breaks: (tries: number) => boolean) => {
    const made = world({ near: 0, far: 0 });
    const { plan, workers, step } = made;
    const first = [...workers];
    plan.see(viewOf(FREIBURG, 900));
    let tries = 0;
    for (let i = 0; i < 4000; i++) {
      await step((slot) => slot.level === level && breaks(tries + 1));
      for (const worker of [...workers])
        if (worker.jobs[0]?.slot.level === level) {
          tries++;
          plan.broke(worker, 'the worker broke: out of memory');
          expect(workers).not.toContain(worker);
        }
    }
    return { ...made, tries, first };
  };

  it('ends its job at once, with the reason, and has another take its place', async () => {
    const { log, plan, tries } = await run('L1', () => true);
    expect(tries).toBe(4);
    expect(log.failed[0]).toEqual(['L1 14/8549/5695', 'the worker broke: out of memory']);
    expect(plan.running()).toBe(0);
  });

  it('is forgiven a near detail once', async () => {
    expect((await run('N', () => true)).tries).toBe(2);
    const { log, tries } = await run('N', (n) => n === 1);
    expect(tries).toBe(1);
    expect(log.drawn.has('N 14/8549/5695')).toBe(true);
  });

  it('is replaced where it had no job', async () => {
    const { plan, workers, settle } = world({ near: 0, far: 0 });
    const [idle] = workers;
    plan.broke(idle!, 'the worker broke');
    expect(workers).not.toContain(idle);
    expect(workers).toHaveLength(3);
    // One that is gone says nothing any more.
    plan.broke(idle!, 'the worker broke');
    expect(workers).toHaveLength(3);
    plan.see(viewOf(FREIBURG, 900));
    await settle();
  });
});

describe('a tile that fails', () => {
  it('is asked for again after a pause, four times at most', async () => {
    const { plan, workers, log } = world({ detail: 0, near: 0, far: 0 });
    plan.see(viewOf(FREIBURG, 900));
    for (let i = 0; i < 6000; i++) {
      await vi.advanceTimersByTimeAsync(25);
      plan.tick(performance.now());
      for (const worker of workers) {
        const job = worker.jobs.shift();
        if (!job) continue;
        const slot = plan.finish(worker, job.id);
        if (slot) plan.fail(slot, 'height tile: 503');
        plan.pump();
      }
    }
    expect(log.failed).toHaveLength(4);
    expect(plan.pending()).toEqual({ first: 0, complete: 0, near: 0 });
  });
});

describe('a network that is away for longer than a tile has tries', () => {
  it.each<Level>(['L1', 'N'])('leaves no tile out once it is back (%s)', async (level) => {
    const { plan, workers, log, step, settle } = world({ near: 0, far: 0 });
    const rests = () => {
      const { first, complete, near } = plan.pending();
      return first + complete + near + plan.running() === 0;
    };
    plan.see(viewOf(FREIBURG, 900));
    const tries: number[] = [];
    let atRest = 0;
    for (let i = 0; i < (10 * 60_000) / 25; i++) {
      await step((slot) => slot.level === level);
      for (const worker of workers) {
        if (worker.jobs[0]?.slot.level !== level) continue;
        tries.push(performance.now());
        const { id } = worker.jobs.shift()!;
        plan.fail(plan.finish(worker, id)!, 'height tile: 503', { late: true });
        plan.pump();
      }
      if (rests()) atRest++;
    }
    // Four tries in half a minute, then one in two minutes.
    expect(tries.length).toBeGreaterThan(6);
    expect(tries.length).toBeLessThan(10);
    // Between them the page is at rest: nothing is said to be on its way.
    expect(atRest * 25).toBeGreaterThan(8 * 60_000);
    expect(plan.failureOf(plan.slots.get(`${level} 14/8549/5695`)!)).toBe('height tile: 503');
    // The network is back, and nobody touches the page.
    for (let i = 0; i < 130_000 / 25; i++) await step();
    await settle();
    expect(log.drawn.has(`${level} 14/8549/5695`)).toBe(true);
    expect(plan.pending()).toEqual({ first: 0, complete: 0, near: 0 });
  });
});

describe('a tile that was never drawn', () => {
  /** How many tries it had after an hour, each of which fails: `late`, or for another cause. */
  const triesOf = async (late: (n: number) => boolean) => {
    const { plan, workers, step } = world({ near: 0, far: 0, detail: 0 });
    plan.see(viewOf(FREIBURG, 900));
    let n = 0;
    for (let i = 0; i < 3600; i++) {
      await step(() => true);
      for (const worker of workers) {
        const job = worker.jobs.shift();
        const slot = job && plan.finish(worker, job.id);
        if (slot) plan.fail(slot, 'cut off', { late: late(++n) });
        plan.pump();
      }
      await vi.advanceTimersByTimeAsync(975);
    }
    return n;
  };

  it('is asked for still where but one of its tries failed for another cause', async () => {
    expect(await triesOf((n) => n !== 4)).toBeGreaterThan(20);
    expect(await triesOf((n) => ![1, 4, 9].includes(n))).toBeGreaterThan(20);
  });

  it('is given up after four that did, whatever came between', async () => {
    expect(await triesOf(() => false)).toBe(4);
    expect(await triesOf((n) => n % 2 === 0)).toBe(7);
  });
});

describe('the tiles that have a try left', () => {
  const failing = async (late: boolean, settings: Partial<PlanSettings> = {}) => {
    const { plan, step } = world({ near: 0, far: 0, detail: 0, ...settings });
    plan.see(viewOf(FREIBURG, 900));
    for (let i = 0; i < 20; i++) await step(() => true);
    const slot = plan.slots.get('L1 14/8549/5695')!;
    const seen = [plan.trying()];
    for (let n = 0; n < 4; n++) {
      plan.fail(slot, 'cut off', { late });
      seen.push(plan.trying());
    }
    return { plan, slot, seen };
  };

  it('are counted until it had its four, whatever the cause', async () => {
    expect((await failing(true)).seen).toEqual([0, 1, 1, 1, 0]);
    expect((await failing(false)).seen).toEqual([0, 1, 1, 1, 0]);
  });

  it('are none of an archive that is gone', async () => {
    const { plan, step } = world(
      { detail: 0 },
      {},
      {
        fetch: () => Promise.reject(Object.assign(new Error('it is gone'), { permanent: true })),
      },
    );
    plan.see(viewOf(FREIBURG, 900));
    for (let i = 0; i < 20; i++) await step();
    expect([...plan.slots.values()].some(({ state }) => state === 'failed')).toBe(true);
    expect(plan.trying()).toBe(0);
  });
});

describe('a tile that is drawn without something that did not come', () => {
  const L1 = 'L1 14/8549/5695';
  /** The tile comes short; then `answers` settles each job that is to mend it. */
  const short = async (
    settings: Partial<PlanSettings>,
    mends: (slot: Slot<string>, n: number) => 'fails' | 'hangs' | 'whole',
  ) => {
    const made = world({ near: 0, far: 0, ...settings });
    const { plan, workers, step, log } = made;
    const tries: number[] = [];
    const run = async (ms: number, each?: () => void) => {
      for (let i = 0; i < ms / 25; i++) {
        await step((slot) => slot.name === L1);
        for (const worker of workers) {
          const job = worker.jobs[0];
          if (job?.slot.name !== L1) continue;
          const { slot } = job;
          const first = slot.madeWith !== slot.rules;
          if (!job.began) tries.push(performance.now());
          job.began = true;
          const what = first ? 'short' : mends(slot, tries.length);
          if (what === 'hangs') continue;
          worker.jobs.shift();
          plan.finish(worker, job.id);
          const { rules } = slot;
          if (what === 'fails') plan.fail(slot, 'cut off', { late: true });
          else
            plan.stage(slot, {
              geometry: 0,
              textures: 0,
              join: () => {
                const was = plan.ready(slot, `${what} ${tries.length}`, rules);
                if (was) log.discarded.push(was);
                plan.complete(slot, rules, undefined, what === 'short');
              },
            });
          plan.pump();
        }
        each?.();
      }
    };
    plan.see(viewOf(FREIBURG, 900));
    return { ...made, tries, run };
  };
  const madeOf = (plan: TilePlan<string, FakeWorker>) => plan.slots.get(L1)?.made;

  it('is asked for again after a pause, and drawn whole once all of it comes', async () => {
    const { plan, log, tries, run } = await short({ detail: 0 }, (_, n) =>
      n < 3 ? 'fails' : 'whole',
    );
    const shown: (string | undefined)[] = [];
    await run(60_000, () => {
      const made = madeOf(plan);
      if (made !== shown.at(-1)) shown.push(made);
    });
    // Never without a view, and the one that lacks something goes for a whole one alone.
    expect(shown).toEqual(['short 1', 'whole 3']);
    expect(tries.slice(1).map((at, i) => Math.round((at - tries[i]!) / 1000))).toEqual([4, 8]);
    expect(log.failed).toEqual([]);
    expect(plan.slots.get(L1)).toMatchObject({ state: 'complete', short: undefined });
  });

  it('is asked for every two minutes after four tries, and is whole once the source is back', async () => {
    let isAway = true;
    const { plan, log, tries, run } = await short({ detail: 0 }, () =>
      isAway ? 'fails' : 'whole',
    );
    let atRest = 0;
    await run(10 * 60_000, () => {
      const { first, complete, near } = plan.pending();
      if (first + complete + near + plan.running() === 0) atRest++;
      expect(madeOf(plan) ?? 'short 1').toBe('short 1');
    });
    const pauses = tries.slice(1).map((at, i) => Math.round((at - tries[i]!) / 1000));
    expect(pauses.slice(0, 3)).toEqual([4, 8, 16]);
    expect(pauses.slice(3)).toEqual([120, 120, 120, 120]);
    // Only the first four are worth waiting for: between the others the page is at rest.
    expect(plan.trying()).toBe(0);
    expect(atRest * 25).toBeGreaterThan(9 * 60_000);
    expect(log.drawn.has(L1)).toBe(true);
    isAway = false;
    await run(130_000);
    expect(madeOf(plan)).toBe(`whole ${tries.length}`);
    expect(plan.slots.get(L1)!.short).toBeUndefined();
  });

  it('is asked for still where but one of its tries failed for another reason', async () => {
    const { plan, tries, run } = await short({ detail: 0 }, (_, n) =>
      n < 6 ? 'fails' : n === 6 ? 'hangs' : 'whole',
    );
    await run(16 * 60_000);
    expect(tries).toHaveLength(7);
    expect(madeOf(plan)).toBe('whole 7');
  });

  it('is made again for what is of an archive that is gone once that is back', async () => {
    const { plan, tries, run } = await short({ detail: 0 }, () => 'whole');
    await run(1000);
    const slot = plan.slots.get(L1)!;
    plan.complete(slot, slot.rules, undefined, 'gone');
    expect(plan.trying()).toBe(0);
    await run(10 * 60_000);
    expect(tries).toHaveLength(1);
    plan.returned('transportation');
    await run(1000);
    expect(madeOf(plan)).toBe('whole 2');
    expect(slot.short).toBeUndefined();
  });

  it('stays as it is after four tries where not the network is at fault', async () => {
    const { plan, log, tries, run } = await short({ detail: 0 }, () => 'hangs');
    await run(15 * 60_000);
    expect(tries).toHaveLength(4);
    expect(plan.slots.get(L1)!.short!.at).toBe(Infinity);
    expect(madeOf(plan)).toBe('short 1');
    expect(log.drawn.has(L1)).toBe(true);
    expect(plan.slots.get(L1)!.state).toBe('complete');
    expect(plan.pending()).toEqual({ first: 0, complete: 0, near: 0 });
  });

  it('is left alone while its near detail is drawn over it, or is being built', async () => {
    const { plan, log, tries, run } = await short({}, () => 'whole');
    await run(60_000);
    expect(log.drawn.has('N 14/8549/5695')).toBe(true);
    expect(tries).toHaveLength(1);
    // Nor does the page look for it without end.
    expect(plan.pending()).toEqual({ first: 0, complete: 0, near: 0 });
    plan.settings.detail = 0;
    plan.drop('N 14/8549/5695');
    plan.reconsider();
    await run(10_000);
    expect(madeOf(plan)).toBe('whole 2');
  });

  it('has its tries anew by other rules', async () => {
    const { plan, tries, rules, run } = await short({ detail: 0 }, () => 'fails');
    await run(120_000);
    expect(tries).toHaveLength(4);
    rules.version = 'b';
    plan.setRules();
    await run(120_000);
    expect(tries).toHaveLength(8);
    expect(madeOf(plan)).toBe('short 5');
  });
});

describe('an archive that is back', () => {
  it('has the tiles that failed for it made, near detail and all', async () => {
    let isGone = true;
    const { plan, step, settle } = world(
      { select: 'levels', detail: 1 },
      {},
      {
        fetch: () =>
          isGone
            ? Promise.reject(Object.assign(new Error('it is gone'), { permanent: true }))
            : Promise.resolve({ data: new ArrayBuffer(8), bytes: 8 }),
      },
    );
    plan.see(viewOf(FREIBURG, 900));
    for (let i = 0; i < 40; i++) await step();
    const states = () => new Set([...plan.slots.values()].map(({ state }) => state));
    expect([...states()]).toEqual(['failed']);
    isGone = false;
    plan.returned('base');
    await settle();
    expect([...states()]).toEqual(['complete']);
  });
});

describe('a tile of an archive that is gone', () => {
  it.each([1, 0])(
    'fails, and so does every other of the view (near detail: %i)',
    async (detail) => {
      const { plan, log, step } = world(
        { select: 'levels', detail },
        {},
        {
          fetch: () => Promise.reject(Object.assign(new Error('it is gone'), { permanent: true })),
        },
      );
      plan.see(viewOf(FREIBURG, 900));
      for (let i = 0; i < 40; i++) await step();
      const states = [...plan.slots.values()].map(({ state }) => state);
      expect(states.length).toBeGreaterThan(20);
      expect(states.filter((state) => state !== 'failed')).toEqual([]);
      expect(log.failed).toHaveLength(states.length);
      expect(plan.pending()).toEqual({ first: 0, complete: 0, near: 0 });
    },
  );

  it('fails for good and at once, and no worker is given it', async () => {
    const { plan, log, settle } = world(
      {},
      {},
      {
        fetch: () => Promise.reject(Object.assign(new Error('it is gone'), { permanent: true })),
      },
    );
    plan.see(viewOf(FREIBURG, 900));
    await settle();
    expect(log.started).toEqual([]);
    // The tiles of the rings, and the near detail of one.
    expect(log.failed).toHaveLength(26);
    expect(log.failed.every(([, reason]) => reason === 'it is gone')).toBe(true);
    for (let i = 0; i < 300; i++) {
      await vi.advanceTimersByTimeAsync(2000);
      plan.tick(performance.now());
    }
    expect(log.failed).toHaveLength(26);
    expect(plan.pending()).toEqual({ first: 0, complete: 0, near: 0 });
  });
});

describe('a change of the rules', () => {
  it('draws the old view of a tile until the new one is there', async () => {
    const { plan, log, rules, settle } = world({ detail: 0 });
    plan.see(viewOf(FREIBURG, 900));
    await settle();
    rules.version = 'b';
    expect(plan.setRules().changed).toHaveLength(25);
    await settle(undefined, () => expect(log.drawn.size).toBe(25));
    expect([...log.drawn.values()].every(({ slot }) => slot.madeWith === 'b')).toBe(true);
  });
});

const M_PER_UNIT = (2 * Math.PI * 6378137) / 2 ** 26;
/** Points of the ground (units) all over the picture. */
function groundIn({ camera, target, fovDeg, aspect, farM }: PlanView) {
  const mPerUnit = M_PER_UNIT * Math.cos((FREIBURG[1] * Math.PI) / 180);
  const south = (camera.uy - target.uy) * mPerUnit;
  const pitch = Math.atan2(camera.heightM, south);
  const v = Math.tan((fovDeg * Math.PI) / 360);
  const points: { ux: number; uy: number }[] = [];
  for (let i = -10; i <= 10; i++)
    for (let j = -10; j <= 10; j++) {
      const right = (i / 10) * v * aspect,
        up = (j / 10) * v;
      // Looking north and down.
      const north = Math.cos(pitch) + up * Math.sin(pitch),
        rise = -Math.sin(pitch) + up * Math.cos(pitch);
      const t = -camera.heightM / rise;
      if (rise >= 0 || t * Math.hypot(1, right, up) > farM * 0.98) continue;
      points.push({
        ux: camera.ux + (right * t) / mPerUnit,
        uy: camera.uy - (north * t) / mPerUnit,
      });
    }
  return points;
}
/** How many drawn tiles cover a point, each without the cells it leaves out. */
function coversAt(
  drawn: ReadonlyMap<string, DrawnSlot<string>>,
  { ux, uy }: { ux: number; uy: number },
) {
  let n = 0;
  for (const { slot, mask } of drawn.values()) {
    if (slot.level === 'N') continue;
    const side = WORLD / 2 ** slot.tile.z;
    const x = ux / side - slot.tile.x,
      y = uy / side - slot.tile.y;
    if (x < 0 || y < 0 || x >= 1 || y >= 1) continue;
    if (!((mask >> (4 * Math.floor(y * 4) + Math.floor(x * 4))) & 1)) n++;
  }
  return n;
}

describe('the levels', () => {
  const zoom = [900, 1500, 3000, 6000, 12_000, 25_000, 50_000, 100_000, 150_000];

  it('cover the ground once at every moment of a zoom out and back', async () => {
    const { plan, log, step, settle } = world({ select: 'levels' });
    plan.see(viewOf(FREIBURG, zoom[0]!));
    await settle();
    const levels = new Set<Level>();
    for (const distance of [...zoom, ...[...zoom].reverse()]) {
      const view = viewOf(FREIBURG, distance);
      plan.see(view);
      const points = groundIn(view);
      expect(points.length).toBeGreaterThan(300);
      const check = () => {
        for (const { slot } of log.drawn.values()) levels.add(slot.level);
        const counts = points.map((point) => coversAt(log.drawn, point));
        expect([distance, Math.min(...counts), Math.max(...counts)]).toEqual([distance, 1, 1]);
      };
      // The camera moved this frame: the next one draws what is there for it.
      await step();
      for (let i = 0; i < 12; i++) {
        await step();
        check();
      }
      await settle(undefined, check);
      expect(plan.pending()).toEqual({ first: 0, complete: 0, near: 0 });
    }
    expect([...levels].sort()).toEqual(['L1', 'L1-plain', 'L2', 'L3', 'L4', 'L5', 'N']);
    // Back in the street, drawn as at first.
    expect(log.drawn.has('N 14/8549/5695')).toBe(true);
  });

  it('stay within the budget, near detail included, along a flight', async () => {
    const { plan, settle } = world({ select: 'levels' });
    for (let i = 0; i <= 12; i++) {
      plan.see(viewOf([7.8522 - i * 0.03, 47.9959 - i * 0.03], 900));
      await settle();
      const { N, L1, coarse } = plan.budget.report();
      expect(N.held).toBeLessThanOrEqual(300e6);
      expect(L1.wanted).toBeLessThanOrEqual(300e6);
      expect(L1.held).toBeLessThanOrEqual(300e6);
      expect(coarse.held).toBeLessThanOrEqual(120e6);
    }
    expect(plan.slots.size).toBeLessThan(200);
  });

  it('ask for what covers the view first and for the near detail before what is out of view', async () => {
    const { plan, log, settle } = world({ select: 'levels' });
    plan.see(viewOf(FREIBURG, 900));
    await settle();
    const over = nameOf({ tile: { z: 12, x: 2137, y: 1423 }, level: 'L2' });
    expect(log.started.indexOf(over)).toBeLessThan(3);
    const near = log.started.indexOf('N 14/8549/5695');
    const last = log.started.indexOf(nameOf({ tile: { z: 6, x: 33, y: 22 }, level: 'L5' }));
    expect(near).toBeGreaterThan(0);
    expect(last).toBeGreaterThan(near);
  });

  it('make the tile under a near detail out of view before the rest that is', async () => {
    const { plan, log, settle } = world({ select: 'levels', detail: 2 }, { N: 40e6 });
    // Close to the ground and looking up the street: the second nearest tile lies behind.
    plan.see(viewOf([7.8522, 47.992], 300, 60));
    await settle();
    const nears = log.started.filter((name) => name.startsWith('N '));
    expect(nears).toHaveLength(2);
    const under = nears.map((name) => log.started.indexOf(name.replace('N ', 'L1 ')));
    expect(Math.min(...under)).toBeGreaterThanOrEqual(0);
    // Nothing is left waiting, and those tiles and the first near detail still come before what only
    // stands in.
    expect([...plan.slots.values()].filter(({ state }) => state === 'queued')).toEqual([]);
    const over = log.started.findIndex((name) => name.startsWith('L5 '));
    expect(over).toBeGreaterThan(Math.max(...under, log.started.indexOf(nears[0]!)));
  });

  it('make a tile again, once and when all else is done, that would come out better', async () => {
    const { plan, log, better, settle } = world({ select: 'levels' });
    plan.see(viewOf(FREIBURG, 900));
    await settle();
    const name = [...plan.slots.keys()].find((key) => key.startsWith('L2 '))!;
    better.add(name);
    plan.reconsider();
    await settle(undefined, () => expect(plan.slots.get(name)?.made).toBeDefined());
    expect(log.started.filter((started) => started === name)).toHaveLength(2);
    expect(log.started.at(-1)).toBe(name);
  });
});

describe('what is held', () => {
  it('counts a tile from its first view on, and drops one that was stopped half way', async () => {
    const { plan, step, settle } = world({ select: 'levels', detail: 0 });
    // Fast enough that many tiles are left between their two steps.
    for (let i = 0; i <= 300; i++) {
      plan.see(viewOf([7.8522 + i * 0.05, 47.9959], 900));
      await step();
      for (const slot of plan.slots.values())
        if (slot.made) expect([slot.name, plan.budget.held(slot.name)]).not.toContain(0);
    }
    await settle();
    expect([...plan.slots.values()].filter(({ state }) => state === 'first')).toEqual([]);
  });

  it('lets go of tiles stopped after their first view once they are not drawn', async () => {
    const { plan, step, settle } = world(
      { select: 'levels', detail: 0 },
      // So light that the budget lets go of none.
      { L1: 2e6, 'L1-plain': 1e6 },
    );
    plan.see(viewOf(FREIBURG, 900));
    for (let i = 0; i < 60; i++) await step(({ made }) => made !== undefined);
    const stopped = [...plan.slots.values()].filter(({ state }) => state === 'first');
    expect(stopped.length).toBeGreaterThan(0);
    plan.see(viewOf([FREIBURG[0] + 2, FREIBURG[1]], 900));
    await settle();
    for (const { name } of stopped) expect(plan.slots.get(name)).toBeUndefined();
  });

  it('is drawn as finely as fits, whichever way the camera came', async () => {
    const heavy = { L1: 75e6, 'L1-plain': 30e6 };
    const near = world({ select: 'levels', detail: 0 }, heavy);
    near.plan.see(viewOf(FREIBURG, 900));
    await near.settle();
    const far = world({ select: 'levels', detail: 0 }, heavy);
    for (const distance of [50_000, 40_000, 25_000, 12_000, 6000, 3000, 1500, 900]) {
      far.plan.see(viewOf(FREIBURG, distance));
      for (let i = 0; i < 20; i++) await far.step();
    }
    await far.settle();
    expect(far.plan.budget.factor).toBeLessThanOrEqual(2);
    expect(far.plan.budget.factor).toBe(near.plan.budget.factor);
    expect([...far.log.drawn.keys()].sort()).toEqual([...near.log.drawn.keys()].sort());
  });
});

describe('a nudge of the camera', () => {
  it.each([5000, 7000, 9000, 12_000, 16_000, 20_000])(
    'of a few metres leaves the view from %s m as it is',
    async (distance) => {
      for (const plain of [12e6, 20e6, 30e6]) {
        const { plan, log, settle } = world({ select: 'levels' }, { 'L1-plain': plain });
        plan.see(viewOf(FREIBURG, distance));
        await settle();
        const factor = plan.budget.factor,
          drawn = [...log.drawn.keys()].sort(),
          started = log.started.length,
          built = new Set(log.started);
        for (let i = 1; i <= 10; i++) {
          plan.see(viewOf([FREIBURG[0] + (i % 2) * 1e-4, FREIBURG[1]], distance));
          await settle();
          expect([plain, i, plan.budget.factor]).toEqual([plain, i, factor]);
        }
        // A coarse tile at the edge may be wanted for the first time; none is made again.
        const again = log.started.slice(started).filter((name) => built.has(name));
        expect(again).toEqual([]);
        expect([...log.drawn.keys()].sort()).toEqual(drawn);
      }
    },
  );
});

const nears = ({ started }: { started: string[] }) =>
  started.filter((name) => name.startsWith('N '));

describe('near detail, one at a time', () => {
  const near = ({ name }: { name: string }) => name.startsWith('N ');
  /** The coarsest tile stands in for what is out of view: the last there is to do. */
  const last = nameOf({ tile: { z: 6, x: 33, y: 22 }, level: 'L5' });

  it('holds back nothing of a later turn once the first is being built', async () => {
    const { plan, log, step, settle } = world({ select: 'levels', detail: 2 }, { N: 40e6 });
    plan.see(viewOf(FREIBURG, 900));
    for (let i = 0; i < 400; i++) await step(near);
    expect(nears(log)).toHaveLength(1);
    expect(log.started).toContain(last);
    expect(plan.nearDetail().map(({ state }) => state)).toEqual(['building', 'queued']);
    await settle();
    expect(nears(log)).toHaveLength(2);
    expect(plan.nearDetail().map(({ state }) => state)).toEqual(['done', 'done']);
  });

  it('waits for one that was cancelled till its worker has stopped, and holds back nothing meanwhile', async () => {
    const { plan, log, step, settle } = world({ select: 'levels' });
    plan.see(viewOf(FREIBURG, 900));
    const { started } = log;
    for (let i = 0; i < 400; i++) await step(near);
    expect(nears(log)).toEqual(['N 14/8549/5695']);
    const before = started.length;
    // Far enough for another tile, near enough for the same coarse ones.
    plan.see(viewOf([8.6821, 50.1109], 900));
    for (let i = 0; i < 400; i++) await step(near);
    expect(nears(log)).toHaveLength(1);
    expect(started.slice(before).some((name) => name.startsWith('L5 '))).toBe(true);
    await settle();
    expect(nears(log)).toHaveLength(2);
  });

  it('gives the next its turn where the first waits for a fetch that never ends', async () => {
    const lost: Source = { theme: 'lost', tile: at(1) };
    const made = world(
      { select: 'levels', detail: 2 },
      { N: 40e6 },
      {
        fetch: ({ theme }) =>
          theme === lost.theme
            ? new Promise(() => {})
            : Promise.resolve({ data: new ArrayBuffer(8), bytes: 8 }),
      },
    );
    const { plan, log, workers, step } = made;
    plan.see(viewOf(FREIBURG, 900));
    let first: string | undefined;
    for (let i = 0; i < (2 * FETCH_MS) / 25; i++) {
      await step(({ name }) => name === (first ??= nears(log)[0]));
      for (const worker of workers) {
        const job = worker.jobs[0];
        if (!job || job.slot.name !== first || job.began) continue;
        job.began = true;
        void plan.need(worker, job.id, lost).catch((error: Error) => {
          worker.jobs.shift();
          plan.fail(plan.finish(worker, job.id)!, error.message, { late: true });
          plan.pump();
        });
      }
    }
    expect(log.failed[0]).toEqual([first, 'no answer for 90 s']);
    expect(plan.nearDetail().map(({ state }) => state)).toContain('done');
  });

  /** A source of one tile that never comes: refused at once, or never answered. All else comes. */
  const lacking = (refused: boolean, detail: number, level: Level, lost: TileId) =>
    world(
      { select: 'levels', detail },
      { N: 40e6 },
      {
        sources: (slot) => [
          { theme: slot.level === level ? 'own' : 'base', tile: slot.tile } satisfies Source,
        ],
        fetch: ({ theme, tile }) =>
          theme !== 'own' || tileKey(tile) !== tileKey(lost)
            ? Promise.resolve({ data: new ArrayBuffer(8), bytes: 8 })
            : refused
              ? Promise.reject(new Error('connection reset'))
              : new Promise(() => {}),
      },
    );
  const faults = [
    ['refused', true, 10_000],
    ['never answered', false, FETCH_MS + 10_000],
  ] as const;

  it.each(faults)(
    'holds back nothing while a source of its own is %s',
    async (_, refused, withinMs) => {
      const { plan, log, step } = lacking(refused, 1, 'N', at(0));
      plan.see(viewOf(FREIBURG, 900));
      for (let i = 0; i < withinMs / 25; i++) await step();
      expect(log.started).toContain(last);
      expect(nears(log)).toEqual([]);
      expect(plan.pending()).toMatchObject({ complete: 0, near: 1 });
    },
  );

  it.each(faults)(
    'holds back nothing once the first is done, where a source of the second is %s',
    async (_, refused) => {
      const found = world({ select: 'levels', detail: 2 }, { N: 40e6 });
      found.plan.see(viewOf(FREIBURG, 900));
      await found.settle();
      const [z, x, y] = found.plan.nearDetail()[1]!.tile.split('/').map(Number);
      const { plan, log, step } = lacking(refused, 2, 'N', { z: z!, x: x!, y: y! });
      plan.see(viewOf(FREIBURG, 900));
      // Long before the time limit of a fetch.
      for (let i = 0; i < 400; i++) await step();
      expect(plan.nearDetail().map(({ state }) => state)).toEqual(['done', 'queued']);
      expect(log.started).toContain(last);
      expect(plan.pending()).toMatchObject({ complete: 0, near: 1 });
    },
  );

  it('holds back nothing while a source of the view under it is refused', async () => {
    const { plan, log, step } = lacking(true, 1, 'L1', at(0));
    plan.see(viewOf(FREIBURG, 900));
    for (let i = 0; i < 400; i++) await step();
    expect(log.started).toContain(last);
    expect(nears(log)).toEqual([]);
  });
});

describe('what is said of the near detail', () => {
  it('does not count what one that failed would have held', async () => {
    const { plan, workers, log, step } = world({ select: 'levels', detail: 2 }, { N: 200e6 });
    const run = async (steps: number) => {
      for (let i = 0; i < steps; i++) {
        const isFirst = ({ name }: { name: string }) => name === nears(log)[0];
        await step(isFirst);
        for (const worker of workers) {
          const job = worker.jobs[0];
          if (!job || !isFirst(job.slot)) continue;
          worker.jobs.shift();
          plan.weigh(job.slot, 200e6, 200e6);
          const slot = plan.finish(worker, job.id);
          if (slot) plan.fail(slot, 'no such ring');
          plan.pump();
        }
      }
    };
    plan.see(viewOf(FREIBURG, 900));
    await run(400);
    const states = () => plan.nearDetail().map(({ state }) => state);
    expect(states().toSorted()).toEqual(['done', 'failed']);
    // Also after the camera was elsewhere: its size is still known.
    plan.see(viewOf([8.6821, 50.1109], 900));
    await run(400);
    plan.see(viewOf(FREIBURG, 900));
    await run(400);
    expect(states().toSorted()).toEqual(['done', 'failed']);
  });

  it('says what one that is done lacks', async () => {
    const { plan, log, rules, step, settle } = world({ select: 'levels' });
    const { complete } = plan;
    const lacks = vi
      .spyOn(plan, 'complete')
      .mockImplementation((slot, made) =>
        complete.call(plan, slot, made, slot.level === 'N' ? 'rail: no such ring' : undefined),
      );
    plan.see(viewOf(FREIBURG, 900));
    await settle();
    const tile = '14/8549/5695';
    expect(plan.nearDetail()).toEqual([{ tile, state: 'done', reason: 'rail: no such ring' }]);
    // Made again, and whole.
    lacks.mockRestore();
    rules.of = { N: 'b' };
    plan.setRules();
    for (let i = 0; i < 10; i++) await step();
    await settle();
    expect(log.started.filter((name) => name === `N ${tile}`)).toHaveLength(2);
    expect(plan.nearDetail()).toEqual([{ tile, state: 'done' }]);
  });

  it('says so too if other rules came before it was done, and leave it as it is', async () => {
    const { plan, settle } = world({ select: 'levels' });
    plan.see(viewOf(FREIBURG, 900));
    await settle();
    const slot = plan.slots.get('N 14/8549/5695')!;
    plan.complete(slot, 'of before', 'rail: no such ring');
    plan.keep(slot, slot.rules);
    expect(plan.nearDetail()).toMatchObject([{ state: 'done', reason: 'rail: no such ring' }]);
  });

  it('names a tile that is wanted and has no room', async () => {
    const { plan, settle } = world({ select: 'levels', detail: 2 }, { N: 331e6 });
    plan.see(viewOf(FREIBURG, 900));
    await settle();
    const [first, second] = plan.nearDetail();
    expect(first).toEqual({ tile: '14/8549/5695', state: 'done' });
    expect(second).toMatchObject({ state: 'no room' });
    expect(plan.slots.has(`N ${second!.tile}`)).toBe(false);
  });

  it('does not build one for which the first left no room', async () => {
    for (const [bytes, built] of [
      [331e6, 1],
      [160e6, 1],
      [140e6, 2],
    ] as const) {
      const { plan, log, settle } = world({ select: 'levels', detail: 2 }, { N: bytes });
      plan.see(viewOf(FREIBURG, 900));
      await settle();
      expect(log.started.filter((name) => name.startsWith('N '))).toHaveLength(built);
      expect(plan.nearDetail().map(({ state }) => state)).toEqual(
        built === 2 ? ['done', 'done'] : ['done', 'no room'],
      );
    }
  });

  it('lets go of one of older rules for which there is no room any more', async () => {
    const { plan, log, rules, step, settle } = world({ select: 'levels', detail: 2 }, { N: 130e6 });
    plan.see(viewOf(FREIBURG, 900));
    await settle();
    const [first, second] = plan.nearDetail().map(({ tile }) => `N ${tile}`) as [string, string];
    rules.of = { N: 'b' };
    plan.setRules();
    expect([...log.drawn.keys()]).toEqual(expect.arrayContaining([first, second]));
    await settle(({ name }) => name === second, undefined, 40).catch(() => undefined);
    expect(plan.slots.get(first)!.madeWith).toBe('b');
    expect(plan.slots.get(second)).toMatchObject({ rules: 'b', madeWith: 'a' });
    // The first came out larger; of the second a part is here: all is held, but it would be too much.
    plan.weigh(plan.slots.get(first)!, 170e6);
    plan.weigh(plan.slots.get(second)!, 120e6, 140e6);
    plan.reconsider();
    for (let i = 0; i < 20; i++) await step(({ name }) => name === second);
    expect(plan.nearDetail().map(({ state }) => state)).toEqual(['done', 'no room']);
    expect(log.drawn.has(first)).toBe(true);
    expect(log.drawn.has(second)).toBe(false);
    expect(log.drawn.has(second.replace('N', 'L1'))).toBe(true);
    // Its bytes are given back, and what it came to is remembered.
    expect([plan.budget.held(first), plan.budget.held(second)]).toEqual([170e6, 0]);
    expect(plan.budget.report().N.held).toBe(170e6);
    expect(plan.budget.bytesOf(second, 'N')).toBe(140e6);
    expect(log.discarded.filter((made) => made.startsWith(second))).toHaveLength(1);
  });

  it('gives the reason of one that failed though there is no room for it now', async () => {
    const { plan, log, settle, step } = world({ select: 'levels', detail: 2 }, { N: 331e6 });
    plan.see(viewOf(FREIBURG, 900));
    // The first to be built hangs both times; the other then takes all the room.
    let hung: string | undefined;
    const hangs = ({ name }: Slot<string>) => {
      hung ??= log.started.find((started) => started.startsWith('N '));
      return name === hung;
    };
    await settle(hangs, undefined, 8000);
    for (let i = 0; i < 40; i++) await step(hangs);
    const said = plan.nearDetail().find(({ tile }) => `N ${tile}` === hung);
    expect(said).toMatchObject({ state: 'failed', reason: 'stopped: no answer for 60 s' });
  });

  it('says that the tile under it failed', async () => {
    const { plan, workers, answer } = world({ near: 0, far: 0 });
    plan.see(viewOf(FREIBURG, 900));
    for (let i = 0; i < 6000; i++) {
      await vi.advanceTimersByTimeAsync(25);
      plan.tick(performance.now());
      for (const worker of workers) {
        const job = worker.jobs.shift();
        const slot = job && plan.finish(worker, job.id);
        if (slot) plan.fail(slot, 'height tile: 503');
        if (job) plan.pump();
      }
      answer();
    }
    expect(plan.nearDetail()).toEqual([
      { tile: '14/8549/5695', state: 'failed', reason: 'its tile failed: height tile: 503' },
    ]);
  });
});

describe('near detail whose tile fails', () => {
  const under = nameOf({ tile: at(0), level: 'L1' });
  /** Runs until all is settled, while the tile under the near detail fails or hangs. */
  const run = async (hangs: boolean) => {
    const made = world({ select: 'levels' });
    const { plan, workers, answer } = made;
    plan.see(viewOf(FREIBURG, 900));
    for (let i = 0; i < 8000; i++) {
      await vi.advanceTimersByTimeAsync(25);
      plan.tick(performance.now());
      for (const worker of workers) {
        const job = worker.jobs[0];
        if (hangs || job?.slot.name !== under) continue;
        worker.jobs.shift();
        const slot = plan.finish(worker, job.id);
        if (slot) plan.fail(slot, 'no');
        plan.pump();
      }
      answer(({ name }) => name === under);
      const { first, complete, near } = plan.pending();
      if (first + complete + near + plan.running() === 0) return made;
    }
    throw new Error(`not settled: ${JSON.stringify(plan.pending())}`);
  };

  it.each([true, false])('holds nothing else back (hangs: %s)', async (hangs) => {
    const { plan, log } = await run(hangs);
    expect(log.started).not.toContain('N 14/8549/5695');
    expect(plan.failureOf(plan.slots.get(under)!)).toBeDefined();
    const never = [...plan.slots.values()].filter(({ state }) => state === 'queued');
    expect(never.map(({ name }) => name)).toEqual(['N 14/8549/5695']);
    expect(log.started.some((name) => name.startsWith('L5 '))).toBe(true);
  });
});

describe('a job that fails after its first view', () => {
  it('is tried again after a pause, four times at most', async () => {
    const { plan, workers, log } = world({ detail: 0, near: 0, far: 0 });
    plan.see(viewOf(FREIBURG, 900));
    const tries: number[] = [];
    for (let i = 0; i < 6000; i++) {
      await vi.advanceTimersByTimeAsync(25);
      plan.tick(performance.now());
      for (const worker of workers) {
        const job = worker.jobs.shift();
        if (!job) continue;
        tries.push(performance.now());
        // The error comes before the first view has joined the scene.
        const slot = plan.current(job.id)!;
        plan.stage(slot, { geometry: 1, textures: 0, join: () => plan.ready(slot, 'half') });
        plan.fail(plan.finish(worker, job.id)!, 'no');
        plan.pump();
      }
    }
    expect(tries).toHaveLength(4);
    expect(tries[1]! - tries[0]!).toBeGreaterThan(500);
    expect(log.failed).toHaveLength(4);
    // What it had shows.
    expect(log.drawn.size).toBe(1);
  });
});

describe('near detail that fails', () => {
  it.each([
    ['for want of an answer in time is tried four times', true, 4],
    ['for its facts is not tried again', false, 1],
  ])('%s', async (_, late, times) => {
    const { plan, workers, log, step } = world({ near: 0, far: 0 });
    plan.see(viewOf(FREIBURG, 900));
    for (let i = 0; i < 4000; i++) {
      await step(({ level }) => level === 'N');
      for (const worker of workers) {
        if (worker.jobs[0]?.slot.level !== 'N') continue;
        plan.fail(plan.finish(worker, worker.jobs.shift()!.id)!, 'no', { late });
        plan.pump();
      }
    }
    expect(log.started.filter((name) => name.startsWith('N '))).toHaveLength(times);
    expect(plan.pending()).toMatchObject({ complete: 0, near: 0 });
  });
});

describe('the memory of a near detail whose job failed before any of it joined', () => {
  const name = 'N 14/8549/5695';
  /** Its job sends a part of 90 MB and then fails late; `holds` is what the tile has then. */
  const failing = async (made: ReturnType<typeof world>) => {
    const { plan, workers, step } = made;
    const onIt = () => workers.find((worker) => worker.jobs[0]?.slot.name === name);
    while (!onIt()) await step(({ level }) => level === 'N');
    const worker = onIt()!;
    const { id, slot } = worker.jobs.shift()!;
    const holds = plan.budget.held(name);
    plan.stage(slot, { geometry: 0, textures: 0, join: () => {} });
    plan.weigh(slot, holds + 90e6, 90e6);
    expect(plan.budget.held(name)).toBe(holds + 90e6);
    plan.fail(plan.finish(worker, id)!, 'cut off', { late: true });
    return plan.budget.held(name);
  };

  it('is given back', async () => {
    const made = world({ near: 0, far: 0 });
    made.plan.see(viewOf(FREIBURG, 900));
    expect(await failing(made)).toBe(0);
  });

  it('is that of the older one where that still stands', async () => {
    const made = world({ near: 0, far: 0 }, { N: 120e6 });
    const { plan, rules, settle, log } = made;
    plan.see(viewOf(FREIBURG, 900));
    await settle();
    rules.of = { N: 'b' };
    plan.setRules();
    expect(await failing(made)).toBe(120e6);
    expect(plan.budget.bytesOf(name, 'N')).toBe(120e6);
    expect(log.drawn.has(name)).toBe(true);
  });
});

describe('near detail that reads the tiles beside it', () => {
  const near = 'N 14/8549/5695';
  const beside = { theme: 'beside', tile: at(1) };
  /** The facts beside the tile never come: refused at once, or never answered. */
  const without = (refused: boolean) =>
    world(
      { select: 'levels' },
      {},
      {
        sources: ({ tile, level }) => [
          { theme: 'base', tile },
          ...(level === 'N' ? [{ ...beside, ahead: true as const }] : []),
        ],
        fetch: ({ theme }) =>
          theme !== beside.theme
            ? Promise.resolve({ data: new ArrayBuffer(8), bytes: 8 })
            : refused
              ? Promise.reject(new Error('connection reset'))
              : new Promise(() => {}),
      },
    );
  /** As job-detail.ts: it asks for them, and fails late without them. */
  const run = async ({ plan, workers, step }: ReturnType<typeof world>, steps: number) => {
    for (let i = 0; i < steps; i++) {
      await step(({ level }) => level === 'N');
      for (const worker of workers) {
        const job = worker.jobs[0];
        if (job?.slot.level !== 'N' || job.began) continue;
        job.began = true;
        void plan.need(worker, job.id, beside).catch((error: Error) => {
          worker.jobs.shift();
          plan.fail(plan.finish(worker, job.id)!, error.message, { late: true });
          plan.pump();
        });
      }
    }
  };
  /** The coarsest tile stands in for what is out of view, which comes after the near detail. */
  const last = nameOf({ tile: { z: 6, x: 33, y: 22 }, level: 'L5' });

  it('fails with a reason where one of them does not come, after four tries', async () => {
    const made = without(true);
    const { plan, log } = made;
    plan.see(viewOf(FREIBURG, 900));
    await run(made, 4000);
    expect(log.failed).toEqual(Array(4).fill([near, 'connection reset']));
    expect(plan.failureOf(plan.slots.get(near)!)).toBe('connection reset');
    expect(plan.pending()).toMatchObject({ complete: 0, near: 0 });
  });

  it('holds back nothing of the view while it waits for them', async () => {
    const made = without(false);
    const { plan, log } = made;
    plan.see(viewOf(FREIBURG, 900));
    await run(made, 400);
    expect(log.started).toContain(last);
    expect(log.started).not.toContain(near);
    expect(plan.pending()).toMatchObject({ complete: 0, near: 1 });
  });
});

describe('a page that slept', () => {
  it('does not take the gap for a job that hangs', async () => {
    const { plan, log, workers, step } = world({ detail: 0 });
    const before = [...workers];
    plan.see(viewOf(FREIBURG, 900));
    for (let i = 0; i < 10; i++) await step(() => true);
    expect(plan.running()).toBeGreaterThan(0);
    await vi.advanceTimersByTimeAsync(10 * STUCK_MS);
    plan.tick(performance.now());
    expect(workers).toEqual(before);
    expect(log.failed).toEqual([]);
  });
});

describe('a change of some levels only', () => {
  const near = 'N 14/8549/5695';

  it('makes near detail again when the tile under it is', async () => {
    const { plan, log, rules, settle } = world();
    plan.see(viewOf(FREIBURG, 900));
    await settle();
    rules.of.L1 = 'b';
    plan.setRules();
    await settle();
    expect(log.started.filter((name) => name === near)).toHaveLength(2);
    expect(plan.slots.get(near)!.made).toBeDefined();
    expect(log.drawn.has(near)).toBe(true);
  });

  it('makes the near detail alone again when only its rules change', async () => {
    const { plan, log, rules, settle } = world();
    plan.see(viewOf(FREIBURG, 900));
    await settle();
    const before = log.started.length;
    rules.of.N = 'b';
    plan.setRules();
    await settle();
    expect(log.started.slice(before)).toEqual([near]);
    expect(plan.slots.get(near)!.madeWith).toBe('b');
  });

  it('takes nothing made by the old rules for the new', async () => {
    const { plan, log, rules, workers, settle } = world({ detail: 0, near: 0, far: 0 });
    plan.see(viewOf(FREIBURG, 900));
    while (!workers.some(({ jobs }) => jobs.length)) {
      await vi.advanceTimersByTimeAsync(25);
      plan.tick(performance.now());
    }
    const worker = workers.find(({ jobs }) => jobs.length)!;
    const job = worker.jobs.shift()!;
    const slot = plan.finish(worker, job.id)!;
    plan.stage(slot, {
      geometry: 1,
      textures: 0,
      join: () => {
        plan.ready(slot, 'old', 'a');
        plan.complete(slot, 'a');
      },
    });
    rules.version = 'b';
    plan.setRules();
    plan.tick(performance.now());
    expect(slot.madeWith).toBe('a');
    expect(slot.state).not.toBe('complete');
    await settle();
    expect([...log.drawn.values()].map(({ slot }) => slot.madeWith)).toEqual(['b']);
  });
});

describe('the order in which jobs come back', () => {
  it('does not change what a path of the camera ends with', async () => {
    const ends: string[][] = [];
    for (const order of [0, 1, 2, 3]) {
      const { plan, log, step, settle } = world({ select: 'levels' });
      let n = 0;
      // Some workers pause now and then, others in other rounds.
      const slow = ({ tile }: Slot<string>) => (tile.x * 7 + tile.y * 3 + n++ * order) % 5 < order;
      for (const distance of [900, 3000, 12_000, 50_000, 12_000, 3000, 900]) {
        plan.see(viewOf(FREIBURG, distance));
        for (let i = 0; i < 25; i++) await step(slow);
      }
      await settle(slow);
      ends.push([...log.drawn].map(([name, { mask }]) => `${name} ${mask}`).sort());
    }
    expect(ends[0]!.length).toBeGreaterThan(5);
    for (const end of ends) expect(end).toEqual(ends[0]);
  });
});
