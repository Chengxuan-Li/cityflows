import { expect, it, vi } from 'vitest';
import type { Blocks } from '../../src/earth/build/blocks';
import type { Camera } from '../../src/earth/contract';
import { BlockStream } from '../../src/earth/page/block-stream';
import {
  coarseInView,
  coarseKey,
  tilesInView,
  type CoarseId,
} from '../../src/earth/page/footprint';

const camera = (more: Partial<Camera> = {}): Camera => ({
  ...{ lon: 7.85, lat: 47.99, zoom: 13.2, bearingDeg: 0, pitchDeg: 0 },
  ...{ widthPx: 1000, heightPx: 800, minZoom: 14.2 },
  ...more,
});
const turn = () => new Promise((resolve) => setTimeout(resolve, 0));

function setUp(answer = (): Promise<Blocks> => Promise.resolve({} as Blocks)) {
  const there = new Set<string>();
  const signals = new Map<string, AbortSignal>();
  const fetch = vi.fn((tile: CoarseId, signal: AbortSignal) => {
    signals.set(coarseKey(tile), signal);
    return answer();
  });
  const stream = new BlockStream({
    fetch,
    add: (tile) => there.add(coarseKey(tile)),
    remove: (tile) => there.delete(coarseKey(tile)),
  });
  return { stream, fetch, there, signals };
}
const settled = async () => {
  for (let i = 0; i < 20; i++) await turn();
};

it('fetches what is in view, nearest first, and nothing from further out', async () => {
  const { stream, fetch, there } = setUp();
  stream.setView(camera({ zoom: 12.4 }));
  expect(fetch).not.toHaveBeenCalled();
  // The view of a moment later asks already.
  stream.setView(camera({ zoom: 12.4 }), camera());
  await settled();
  const wanted = coarseInView(camera(), 13).map(coarseKey);
  expect(wanted.length).toBeGreaterThan(2);
  expect(fetch.mock.calls.map(([tile]) => coarseKey(tile))).toEqual(wanted);
  expect([...there].sort()).toEqual([...wanted].sort());
  stream.setView(camera());
  await settled();
  expect(fetch).toHaveBeenCalledTimes(wanted.length);
});

it('gives up what leaves the view before it came, and keeps what was there', async () => {
  const never = setUp(() => new Promise(() => {}));
  never.stream.setView(camera());
  never.stream.setView(camera({ lon: 20 }));
  const [first] = coarseInView(camera(), 13);
  expect(never.signals.get(coarseKey(first!))!.aborted).toBe(true);

  const { stream, there } = setUp();
  stream.setView(camera());
  await settled();
  const before = [...there];
  stream.setView(camera({ zoom: 5 }));
  await settled();
  expect([...there]).toEqual(before);
});

it('drops the tiles that were seen longest ago', async () => {
  const { stream, there } = setUp();
  stream.setView(camera());
  await settled();
  const [first] = coarseInView(camera(), 13);
  for (let i = 1; i < 20; i++) {
    stream.setView(camera({ lon: 7.85 + i }));
    await settled();
  }
  expect(there.has(coarseKey(first!))).toBe(false);
  for (const tile of coarseInView(camera({ lon: 26.85 }), 13))
    expect(there.has(coarseKey(tile))).toBe(true);
  expect(there.size).toBeLessThan(45);
});

it('fetches the single houses near the ground, but not where buildings stand', async () => {
  const at = camera({ zoom: 14.6 });
  const [first, second] = tilesInView(at);
  const fetch = vi.fn<(tile: CoarseId) => Promise<Blocks>>(() => Promise.resolve({} as Blocks));
  const remove = vi.fn();
  const stands = (tile: CoarseId) => coarseKey(tile) === coarseKey(first!);
  const stream = new BlockStream({ fetch, add: () => {}, remove, stands });
  stream.setView(at);
  await settled();
  const keys = fetch.mock.calls.map(([tile]) => coarseKey(tile));
  expect(keys).toContain(coarseKey(second!));
  expect(keys).not.toContain(coarseKey(first!));
  stream.drop(second!);
  expect(remove).toHaveBeenCalledWith(second);
  // Further out there are none.
  fetch.mockClear();
  stream.setView(camera({ zoom: 13.6, lon: 8.5 }));
  await settled();
  expect(fetch.mock.calls.length).toBeGreaterThan(0);
  expect(fetch.mock.calls.every(([tile]) => tile.z === 13)).toBe(true);
});

it('rests after a failure', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { stream, fetch } = setUp(() => Promise.reject(new Error('503')));
  stream.setView(camera());
  await settled();
  const count = fetch.mock.calls.length;
  stream.setView(camera());
  await settled();
  expect(fetch).toHaveBeenCalledTimes(count);
  warn.mockRestore();
});

it('asks for the coarsest a little before they are seen, alone if told so, and lets go what nobody has', async () => {
  const fetch = vi.fn<(tile: CoarseId) => Promise<Blocks | undefined>>(({ z }) =>
    Promise.resolve(z === 12 ? undefined : ({} as Blocks)),
  );
  const add = vi.fn<(tile: CoarseId) => void>();
  const make = (far: boolean) => new BlockStream({ fetch, add, remove: () => {}, far });
  const asked = () => new Set(fetch.mock.calls.map(([{ z }]) => z));
  make(false).setView(camera({ zoom: 11.8 }));
  expect(fetch).not.toHaveBeenCalled();
  const stream = make(true);
  stream.setView(camera({ zoom: 11.8 }), camera(), true);
  await settled();
  expect(asked()).toEqual(new Set([12]));
  const count = fetch.mock.calls.length;
  stream.setView(camera());
  await settled();
  expect(asked()).toEqual(new Set([12, 13]));
  expect(fetch.mock.calls.filter(([{ z }]) => z === 12)).toHaveLength(count);
  expect(add.mock.calls.every(([{ z }]) => z === 13)).toBe(true);
});
