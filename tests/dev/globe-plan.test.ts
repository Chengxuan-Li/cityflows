// Prototype (not for main): the tiles as decisions (dev/globe/tile-plan.ts), driven with workers
// that are only names: what is asked for, drawn and let go of as the camera moves.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WORLD, lonLatToUnit, tileKey, type TileId } from '../../dev/globe/overture';
import type { Source } from '../../dev/globe/queue';
import type { Level } from '../../dev/globe/select';
import {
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
  jobs: { id: number; slot: Slot<string> }[];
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

function world(settings: Partial<PlanSettings> = {}) {
  let made = 0;
  const workers: FakeWorker[] = [1, 2, 3].map((n) => ({ n, jobs: [], cancelled: [] }));
  const log = {
    drawn: new Map() as ReadonlyMap<string, DrawnSlot<string>>,
    discarded: [] as string[],
    failed: [] as [string, string][],
    aborted: [] as string[],
    started: [] as string[],
  };
  const rules = { version: 'a' };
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
    rules: () => rules.version,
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
      worker.jobs.shift();
      plan.heard(worker);
      const slot = plan.finish(worker, job.id);
      if (slot) {
        const bytes = weights[slot.level];
        plan.stage(slot, {
          geometry: Math.min(bytes, 3e6),
          textures: 0,
          join: () => {
            const was = plan.ready(slot, `${slot.name} #${++made}`);
            if (was) log.discarded.push(was);
            plan.complete(slot);
          },
        });
        plan.weigh(slot, bytes);
      }
      plan.pump();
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

  it('has its worker replaced, and is not begun again before the rules change', async () => {
    const { plan, log, workers, rules, settle } = world();
    const first = [...workers];
    plan.see(viewOf(FREIBURG, 900));
    const start = performance.now();
    await settle((slot) => slot.name === stuck);
    expect(performance.now() - start).toBeGreaterThan(STUCK_MS);
    expect(log.failed).toEqual([[stuck, 'stopped: no answer for 60 s']]);
    expect(workers.filter((worker) => !first.includes(worker))).toHaveLength(1);
    expect(plan.running()).toBe(0);
    // Not when the camera comes back, nor when the place is entered again.
    plan.see(viewOf([8.6821, 50.1109], 900));
    await settle();
    plan.clear();
    plan.see(viewOf(FREIBURG, 900));
    await settle();
    expect(log.started.filter((name) => name === stuck)).toHaveLength(1);
    expect(plan.failureOf(plan.slots.get(stuck)!)).toMatch(/stopped/);
    rules.version = 'b';
    plan.setRules();
    await settle();
    expect(log.started.filter((name) => name === stuck)).toHaveLength(2);
    expect(log.drawn.has(stuck)).toBe(true);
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
      expect(L1.held).toBeLessThanOrEqual(400e6);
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
