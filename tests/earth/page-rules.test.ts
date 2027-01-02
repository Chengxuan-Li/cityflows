import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  frameOf,
  tileKey,
  type BuildRequest,
  type Rules,
  type StreamChange,
  type TileBuilt,
  type TileFeatures,
  type TileId,
} from '../../src/earth/contract';
import { readAddress, writeAddress, type Place } from '../../src/earth/page/address';
import { ChangeCount } from '../../src/earth/page/change-count';
import { PlaceRules } from '../../src/earth/page/place-rules';
import { RingStream } from '../../src/earth/page/ring-stream';
import { decodeRules, encodeRules, named, plain } from '../../src/earth/rules';
import { rulesFor } from '../../src/earth/rules/regional';

const at = { lat: 48.2, lon: -2.9 };
const view = { ...at, zoom: 15.7, bearing: -20, pitch: 60 };
const brittany = rulesFor('FR', 'FR-BRE');
const place: Place = { name: 'Pontivy', country: 'FR', region: 'Bretagne' };
const coded: Place = { ...place, subdivision: 'FR-BRE' };
const higher = (rules: Rules) =>
  named({ ...rules, name: `${rules.name} (changed)`, defaultHeightM: 20 });
const settled = () => vi.advanceTimersByTimeAsync(0);

/** The rules of a place whose country is looked up in `lookupMs`. */
function setUp({
  lookupMs = 0,
  codes = { country: 'FR', subdivision: 'FR-BRE' } as Partial<Place>,
} = {}) {
  const setRules = vi.fn<(rules: Rules) => void>();
  const rules = new PlaceRules({
    setRules,
    countryAt: () => new Promise((done) => setTimeout(done, lookupMs, codes)),
    regional: () => Promise.resolve({ rulesFor }),
    onNews: () => {},
  });
  return { rules, setRules, names: () => setRules.mock.calls.map(([{ name }]) => name) };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("the place's rules", () => {
  /** A stream over the place that says which rules its tiles were built with, `lookupMs` after the
   * choice of a place at the latest. */
  async function builtWith(chosen: Place, lookupMs: number) {
    const builds: string[] = [];
    const { rules, setRules } = setUp({ lookupMs });
    const stream = new RingStream({
      fetchTile: rules.first((z, x, y) => {
        const tile = { z, x, y };
        const features: TileFeatures = {
          ...{ tile, frame: frameOf(tile), features: [] },
          ...{ source: 'overture', release: 'test' },
        };
        return Promise.resolve(features);
      }),
      newWorker: () =>
        ({
          postMessage: (request: BuildRequest) =>
            void (request.type === 'build' && builds.push(request.rules.name)),
          terminate: () => {},
        }) as unknown as Worker,
      rules: plain,
      maxBytes: 1e9,
    });
    setRules.mockImplementation((next) => stream.setRules(next));
    stream.setView({
      ...{ ...at, zoom: 15.7, bearingDeg: 0, pitchDeg: 0 },
      ...{ widthPx: 800, heightPx: 600, minZoom: 13.5 },
    });
    rules.choose(at, chosen);
    await vi.advanceTimersByTimeAsync(5000);
    stream.dispose();
    return new Set(builds);
  }

  it('are set before the first tile is built', async () => {
    expect(await builtWith(coded, 4000)).toEqual(new Set([brittany.name]));
    // The search names no code: the tiles wait a little for it.
    expect(await builtWith(place, 300)).toEqual(new Set([brittany.name]));
  });

  it("start with the country's when the region's code is late", async () => {
    expect([...(await builtWith(place, 3000))][0]).toBe('France');
    const { rules, names } = setUp({ lookupMs: 3000 });
    rules.choose(at, place);
    await vi.advanceTimersByTimeAsync(2900);
    expect([names(), rules.own]).toEqual([['France'], undefined]);
    await vi.advanceTimersByTimeAsync(200);
    expect(names()).toEqual(['France', brittany.name]);
    expect(rules.own).toBe(brittany);
  });

  it('tell the country that was found, of a view that no one named too', async () => {
    const { rules } = setUp({ lookupMs: 100 });
    rules.choose(at);
    expect(rules.codes).toBeUndefined();
    await vi.advanceTimersByTimeAsync(200);
    expect(rules.codes).toEqual({ country: 'FR', subdivision: 'FR-BRE' });
    // Another place: not the one before's, until its own is found.
    rules.choose({ lon: -30, lat: 40 });
    expect(rules.codes).toBeUndefined();
    const nowhere = setUp({ codes: {} });
    nowhere.rules.choose({ lon: -30, lat: 40 });
    await vi.advanceTimersByTimeAsync(200);
    expect(nowhere.rules.codes).toBeUndefined();
  });

  it('are those of the last choice, and plain where nothing is known', async () => {
    const { rules, names } = setUp({ lookupMs: 100, codes: {} });
    rules.choose(at, coded);
    rules.choose({ lon: -30, lat: 40 });
    await vi.advanceTimersByTimeAsync(200);
    expect(names()).toEqual(['plain']);
  });

  it('are plain when the regional sets cannot be loaded', async () => {
    const setRules = vi.fn<(rules: Rules) => void>();
    const rules = new PlaceRules({
      setRules,
      countryAt: () => Promise.reject(new Error('no answer')),
      regional: () => Promise.reject(new Error('no file')),
      onNews: () => {},
    });
    rules.choose(at, place);
    await settled();
    expect(rules.own).toBe(plain);
    expect(setRules).toHaveBeenCalledExactlyOnceWith(plain);
  });

  it('give way to a change, which sets the rules once with a new version', async () => {
    const { rules, setRules } = setUp();
    rules.choose(at, coded);
    await settled();
    setRules.mockClear();
    const next = higher(brittany);
    rules.change(next);
    // As they are drawn: with what was changed of the place's own, in the version too.
    expect(setRules).toHaveBeenCalledExactlyOnceWith(rules.drawn);
    expect(rules.drawn).toMatchObject({
      ...next,
      changed: ['defaultHeightM'],
      version: /^.+\..+$/,
    });
    expect(rules.drawn!.version.startsWith(next.version)).toBe(true);
    expect(next.version).not.toBe(brittany.version);
    rules.change({ ...brittany });
    expect(rules.changed).toBeUndefined();
  });
});

describe('the rules in the address', () => {
  /** What an address written with these rules opens with. */
  async function opened(r?: string) {
    const address = readAddress(writeAddress({ view, place: coded, rules: r }))!;
    const { rules, setRules, names } = setUp();
    rules.choose(address.view, address.place, address.rules);
    const atOnce = setRules.mock.lastCall?.[0];
    await settled();
    return { rules, atOnce, names };
  }

  it('come back the same when they were changed', async () => {
    const { rules } = await opened();
    const next = higher(brittany);
    rules.change(next);
    const again = await opened(rules.inAddress);
    // All but the credit line, which no link can give itself (rules/origin.ts).
    expect(again.atOnce).toEqual({ ...next, credit: undefined });
    expect(again.rules.changed).toEqual({ ...next, credit: undefined });
    expect(again.rules.own).toBe(brittany);
    // At once as the link has them; then with what they changed of the place's own.
    expect(again.names()).toEqual([next.name, next.name]);
    expect(again.rules.drawn!.changed).toEqual(['defaultHeightM']);
  });

  it("are left out while they are the place's own", async () => {
    const { rules } = await opened();
    expect(rules.inAddress).toBeUndefined();
    expect(writeAddress({ view, place: coded })).not.toContain('&r=');
    expect((await opened(encodeRules(brittany))).rules.inAddress).toBeUndefined();
  });

  it('are dropped when they cannot be read', async () => {
    for (const bad of ['p~9999', '%', '<script>', 'x'.repeat(5000)]) {
      expect(decodeRules(bad)).toBeNull();
      const { rules, names } = await opened(bad);
      expect(names()).toEqual([brittany.name]);
      expect(rules.inAddress).toBeUndefined();
    }
  });
});

describe('the count of buildings changed', () => {
  const [one, two, aside] = [1, 2, 3].map((x): TileId => ({ z: 14, x, y: 1 })) as [
    TileId,
    TileId,
    TileId,
  ];
  const built = (tile: TileId, rules: string, drawn: number[], more: Partial<TileBuilt> = {}) =>
    ({
      ...{ tile, rules, frame: frameOf(tile), meshes: [], bytes: 0, transfer: [] },
      ...{ ids: drawn.map((_, i) => `${tileKey(tile)}#${i}`), drawn: new Uint32Array(drawn) },
      ...more,
    }) satisfies TileBuilt;
  const told = (change: Partial<StreamChange>): StreamChange => ({
    ...{ added: [], rebuilt: [], dropped: [], failed: [], buildingsChanged: 0, pending: 0 },
    ...change,
  });
  const inView = [one, two];
  /** Three tiles stand, one of them out of view, and a change begins. */
  function begun() {
    const count = new ChangeCount();
    count.heard(told({ added: inView.map((tile) => built(tile, 'a', [1, 2, 3])), pending: 1 }));
    count.heard(told({ added: [built(aside, 'a', [1, 2, 3])] }));
    expect(count.in(inView)).toBeUndefined();
    count.begin();
    count.want('b');
    return count;
  }

  it('sums over the tiles in view until all are built again', () => {
    const count = begun();
    expect(count.in(inView)).toEqual({ changed: 0, counting: true });
    count.heard(told({ rebuilt: [built(one, 'b', [1, 9, 9])] }));
    count.heard(told({ rebuilt: [built(aside, 'b', [9, 9, 9])] }));
    expect(count.in(inView)).toEqual({ changed: 2, counting: true });
    count.heard(told({ rebuilt: [built(two, 'b', [1, 2, 9])] }));
    expect(count.in(inView)).toEqual({ changed: 3, counting: false });
  });

  it('leaves out what is not seen of a tile', () => {
    const count = begun();
    count.heard(told({ rebuilt: inView.map((tile) => built(tile, 'b', [1, 9, 9])) }));
    const seen = (tile: TileId, id: string) => tile === one && id.endsWith('#2');
    expect(count.in(inView, seen)).toEqual({ changed: 1, counting: false });
  });

  it('counts a building once however many steps a slider took', () => {
    const count = begun();
    count.heard(told({ rebuilt: inView.map((tile) => built(tile, 'b', [1, 8, 8])) }));
    count.want('c');
    expect(count.in(inView)).toEqual({ changed: 4, counting: true });
    count.heard(told({ rebuilt: inView.map((tile) => built(tile, 'c', [1, 9, 3])) }));
    expect(count.in(inView)).toEqual({ changed: 2, counting: false });
    // The next change is compared with what stands now.
    count.begin();
    count.want('d');
    count.heard(told({ rebuilt: inView.map((tile) => built(tile, 'd', [1, 9, 4])) }));
    expect(count.in(inView)).toEqual({ changed: 2, counting: false });
  });

  it('leaves out other levels and tiles that are gone', () => {
    const count = begun();
    count.heard(told({ rebuilt: [built(one, 'a', [5, 5, 5], { detail: 'light' })] }));
    count.heard(told({ rebuilt: [built(one, 'b', [5, 5, 6], { detail: 'light' })] }));
    count.heard(told({ rebuilt: [built(one, 'b', [1, 2, 9])] }));
    count.heard(told({ dropped: [two] }));
    expect(count.in(inView)).toEqual({ changed: 1, counting: false });
  });

  it('says that there may be more where the level changed with the rules', () => {
    const count = begun();
    count.heard(told({ rebuilt: [built(one, 'b', [5, 5, 5], { detail: 'light' })] }));
    count.heard(told({ rebuilt: [built(two, 'b', [1, 2, 9])] }));
    expect(count.in(inView)).toEqual({ changed: 1, counting: false, atLeast: true });
    count.begin();
    count.want('c');
    count.heard(told({ rebuilt: [built(one, 'c', [5, 5, 6], { detail: 'light' })] }));
    count.heard(told({ rebuilt: [built(two, 'c', [1, 2, 9])] }));
    expect(count.in(inView)).toEqual({ changed: 1, counting: false });
  });

  it('says so where buildings or a tile came after the change', () => {
    const more = begun();
    more.heard(told({ rebuilt: [built(one, 'b', [1, 2, 9]), built(two, 'b', [1, 2, 3])] }));
    more.heard(told({ rebuilt: [built(one, 'b', [1, 2, 9, 4])] }));
    expect(more.in(inView)).toEqual({ changed: 1, counting: false, atLeast: true });
    const later = begun();
    later.heard(told({ rebuilt: [built(one, 'b', [1, 2, 9])], dropped: [two] }));
    later.heard(told({ added: [built(two, 'b', [1, 2, 3])] }));
    expect(later.in(inView)).toEqual({ changed: 1, counting: false, atLeast: true });
  });

  it('loses no building where a tile changes its level between two steps of a slider', () => {
    const count = begun();
    count.heard(told({ rebuilt: inView.map((tile) => built(tile, 'b', [1, 8, 8])) }));
    count.heard(told({ rebuilt: [built(one, 'b', [5, 5, 5], { detail: 'light' })] }));
    count.want('c');
    count.heard(told({ rebuilt: [built(one, 'c', [5, 5, 6], { detail: 'light' })] }));
    count.heard(told({ rebuilt: [built(two, 'c', [1, 9, 9])] }));
    expect(count.in(inView)).toEqual({ changed: 4, counting: false, atLeast: true });
    // Back where the slider began.
    count.want('a');
    count.heard(told({ rebuilt: [built(one, 'a', [5, 5, 4], { detail: 'light' })] }));
    count.heard(told({ rebuilt: [built(two, 'a', [1, 2, 3])] }));
    expect(count.in(inView)).toEqual({ changed: 0, counting: false });
  });

  it('does not wait for a tile that cannot be built', () => {
    const count = begun();
    count.heard(told({ rebuilt: [built(one, 'b', [1, 2, 9])] }));
    count.heard(told({ failed: [{ tile: two, error: 'no' }] }));
    expect(count.in(inView)).toEqual({ changed: 1, counting: false });
  });
});
