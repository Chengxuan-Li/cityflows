import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  frameOf,
  tileKey,
  type Camera,
  type Detail,
  type Rules,
  type Stream,
  type StreamChange,
  type TileBuilt,
  type TileId,
} from '../../src/earth/contract';
import { Comparison, type Side } from '../../src/earth/page/comparison';
import { tilesInView } from '../../src/earth/page/footprint';
import { named, plain } from '../../src/earth/rules';

const camera: Camera = {
  ...{ lon: 7.8494, lat: 47.9961, zoom: 14.5, bearingDeg: 0, pitchDeg: 0 },
  ...{ widthPx: 1200, heightPx: 800, minZoom: 13.5 },
};
const tiles = tilesInView(camera);
const own = plain;
const changed = named({ ...plain, defaultHeightM: 20 });
const built = (tile: TileId, detail: Detail): TileBuilt => ({
  ...{ tile, detail, frame: frameOf(tile), rules: '', meshes: [], bytes: 0, transfer: [] },
  ...{ ids: [], drawn: new Uint32Array() },
});
const told = (change: Partial<StreamChange>): StreamChange => ({
  ...{ added: [], rebuilt: [], dropped: [], failed: [], buildingsChanged: 0, pending: 0 },
  ...change,
});

function setUp({ ahead = false } = {}) {
  const town = { clipTo: vi.fn<Side['clipTo']>() };
  const sides: { shown: Set<string>; clip?: number[]; open: boolean; rules: Rules }[] = [];
  const streams: (Stream & { disposed: boolean; hold: () => boolean })[] = [];
  const comparison: Comparison = new Comparison({
    town,
    camera: () => camera,
    open() {
      const side = { shown: new Set<string>(), open: true, rules: own } as (typeof sides)[number];
      sides.push(side);
      return {
        add: ({ tile }) => void side.shown.add(tileKey(tile)),
        remove: (tile) => void side.shown.delete(tileKey(tile)),
        clipTo: (...clip) => void (side.clip = clip),
      };
    },
    close: () => void (sides.at(-1)!.open = false),
    stream(rules, hold) {
      sides.at(-1)!.rules = rules;
      const stream = {
        ...{ setView: vi.fn(), setRules: vi.fn(), onChange: null, disposed: false, hold },
        dispose: () => void (stream.disposed = true),
      };
      streams.push(stream);
      return stream;
    },
    ahead: () => ahead,
    onNews: () => {},
  });
  /** The town on screen stands, at `town`; and the second one's loader reports. */
  comparison.heard(told({ added: tiles.map((tile) => built(tile, 'town')) }));
  const report = (change: Partial<StreamChange>) => streams.at(-1)!.onChange!(told(change));
  return { comparison, town, sides, streams, report, weak: () => void (ahead = false) };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('comparing before and after', () => {
  it('is possible only while the rules differ from the place’s own', () => {
    const { comparison, streams } = setUp();
    comparison.toggle();
    comparison.setRules(own);
    comparison.toggle();
    expect([comparison.possible, comparison.state, streams.length]).toEqual([false, 'off', 0]);
    comparison.setRules(own, changed);
    expect([comparison.possible, comparison.state, streams.length]).toEqual([true, 'off', 0]);
  });

  it('shows the town before once all its tiles stand', () => {
    const { comparison, town, sides, streams, report } = setUp();
    comparison.setRules(own, changed);
    comparison.toggle();
    expect(sides[0]!.rules).toBe(own);
    expect(streams[0]!.setView).toHaveBeenCalledWith(camera);
    report({ added: tiles.slice(1).map((tile) => built(tile, 'town')), pending: 1 });
    expect([comparison.state, sides[0]!.clip]).toEqual(['preparing', [0, 0]]);
    expect(town.clipTo).not.toHaveBeenCalled();
    report({ added: [built(tiles[0]!, 'town')] });
    expect([comparison.state, sides[0]!.clip]).toEqual(['on', [0, 0.5]]);
    expect(town.clipTo).toHaveBeenLastCalledWith(0.5, 1);
    expect(sides[0]!.shown.size).toBe(tiles.length);
  });

  it('moves the divider without a word to the loader', () => {
    const { comparison, town, sides, streams, report } = setUp();
    comparison.setRules(own, changed);
    comparison.toggle();
    report({ added: tiles.map((tile) => built(tile, 'town')) });
    const asked = vi.mocked(streams[0]!.setView).mock.calls.length;
    for (const at of [0.2, 0.7]) {
      comparison.divide(at);
      expect([sides[0]!.clip, town.clipTo.mock.lastCall]).toEqual([
        [0, at],
        [at, 1],
      ]);
    }
    expect(streams[0]!.setView).toHaveBeenCalledTimes(asked);
    expect(streams[0]!.setRules).not.toHaveBeenCalled();
  });

  it('does not wait for ever for a tile', () => {
    const { comparison, report } = setUp();
    comparison.setRules(own, changed);
    comparison.toggle();
    report({ added: tiles.slice(1).map((tile) => built(tile, 'town')), pending: 1 });
    expect(comparison.state).toBe('preparing');
    vi.advanceTimersByTime(10_000);
    expect(comparison.state).toBe('on');
  });

  it('is built ahead, unseen, when the town on screen is done and at rest', () => {
    const { comparison, sides, streams, report } = setUp({ ahead: true });
    const drawn = ({ version }: Rules) =>
      comparison.heard(
        told({ rebuilt: tiles.map((tile) => ({ ...built(tile, 'town'), rules: version })) }),
      );
    comparison.setRules(own, changed);
    vi.advanceTimersByTime(5000);
    expect(streams.length).toBe(0);
    drawn(changed);
    vi.advanceTimersByTime(400);
    // Another step of the slider.
    const next = named({ ...changed, roofPitchDeg: 40 });
    comparison.setRules(own, next);
    vi.advanceTimersByTime(5000);
    expect(streams.length).toBe(0);
    drawn(next);
    vi.advanceTimersByTime(500);
    expect(streams.length).toBe(1);
    report({ added: tiles.map((tile) => built(tile, 'town')) });
    expect([comparison.state, sides[0]!.clip]).toEqual(['off', [0, 0]]);
    comparison.toggle();
    expect([comparison.state, sides[0]!.clip, streams.length]).toEqual(['on', [0, 0.5], 1]);
    // Closed, it is given up and not built again by itself.
    comparison.toggle();
    drawn(next);
    vi.advanceTimersByTime(5000);
    expect([streams.length, streams[0]!.disposed]).toEqual([1, true]);
  });

  /** Built ahead, and all of it light. */
  function aheadOf() {
    const all = setUp({ ahead: true });
    all.comparison.setRules(own, changed);
    all.comparison.heard(
      told({ added: tiles.map((tile) => ({ ...built(tile, 'town'), rules: changed.version })) }),
    );
    vi.advanceTimersByTime(500);
    all.report({ added: tiles.map((tile) => built(tile, 'light')) });
    return { ...all, asked: vi.mocked(all.streams[0]!.setView).mock.calls };
  }

  it('is light until it is asked for, and then opens as it is', () => {
    const { comparison, streams, asked } = aheadOf();
    vi.advanceTimersByTime(3000);
    expect([streams[0]!.hold(), asked.length]).toEqual([true, 1]);
    comparison.toggle();
    expect([comparison.state, streams[0]!.hold(), asked.length]).toEqual(['on', false, 2]);
  });

  it('gets its windows ahead only when the visitor rests', () => {
    const { comparison, streams, asked } = aheadOf();
    vi.advanceTimersByTime(4000);
    comparison.setView(camera);
    vi.advanceTimersByTime(4000);
    expect(streams[0]!.hold()).toBe(true);
    vi.advanceTimersByTime(2000);
    expect([comparison.state, streams[0]!.hold(), asked.length]).toEqual(['off', false, 3]);
  });

  it('is given up at the next look where the graphics card proves weak, unless it is shown', () => {
    for (const open of [false, true]) {
      const { comparison, sides, streams, weak } = aheadOf();
      if (open) comparison.toggle();
      weak();
      comparison.setView(camera);
      expect([sides[0]!.open, streams[0]!.disposed]).toEqual([open, !open]);
      if (open) continue;
      vi.advanceTimersByTime(20_000);
      expect(streams.length).toBe(1);
      comparison.toggle();
      expect([comparison.state, streams.length]).toEqual(['preparing', 2]);
    }
  });

  it('gives up what it built ahead when the rules are the place’s own again', () => {
    const { comparison, sides, streams } = setUp({ ahead: true });
    comparison.setRules(own, changed);
    comparison.heard(
      told({ added: tiles.map((tile) => ({ ...built(tile, 'town'), rules: changed.version })) }),
    );
    vi.advanceTimersByTime(500);
    comparison.setRules(own);
    expect([streams[0]!.disposed, sides[0]!.open]).toEqual([true, false]);
  });

  it('goes on under further changes, and ends with the button, a reset or another place', () => {
    const ends = [
      (c: Comparison) => c.toggle(),
      (c: Comparison) => c.setRules(own),
      (c: Comparison) => c.setRules(),
      (c: Comparison) => c.setRules(named({ ...plain, roofPitchDeg: 5 }), changed),
    ];
    for (const end of ends) {
      const { comparison, town, sides, streams, report } = setUp();
      comparison.setRules(own, changed);
      comparison.toggle();
      report({ added: tiles.map((tile) => built(tile, 'town')) });
      comparison.setRules(own, named({ ...changed, roofPitchDeg: 40 }));
      expect([comparison.state, streams.length]).toEqual(['on', 1]);
      end(comparison);
      expect([comparison.state, sides[0]!.open, streams[0]!.disposed]).toEqual([
        'off',
        false,
        true,
      ]);
      expect(town.clipTo).toHaveBeenLastCalledWith(0, 1);
      vi.advanceTimersByTime(20_000);
      expect(comparison.state).toBe('off');
    }
  });
});
