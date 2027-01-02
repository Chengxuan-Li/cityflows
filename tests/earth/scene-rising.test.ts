import { describe, expect, it } from 'vitest';
import { tileAt, tileKey, type TileId } from '../../src/earth/contract';
import { coarseKey } from '../../src/earth/page/footprint';
import { Handover, parentOf } from '../../src/earth/page/handover';
import type { Standing } from '../../src/earth/scene/outskirts';
import { Rising } from '../../src/earth/scene/rising';
import { cellOf, CELLS, columnsTo, gridOf } from '../../src/earth/scene/veil';
import { likeTheMap } from '../../src/earth/scene/light';
import { firstVisual } from '../../src/render/lighting';

const here: TileId = { z: 14, x: 8549, y: 5695 };
const beside: TileId = { ...here, x: 8550 };
const { parent, quarter } = parentOf(here);

/** The town of the app's scene and the page's blocks under it, frame by frame as the page has them. */
function town({ together = false } = {}) {
  const rising = new Rising();
  const blocks = new Handover();
  blocks.has(parent);
  blocks.has(parentOf(beside).parent);
  const state = { ready: true, complete: true };
  const frame = (zoom: number) => {
    const setUp = (key: string, up: boolean) => rising.setUp(key, up);
    const more = blocks.step(zoom, 50, rising.standing(), setUp);
    return rising.step({ zoom, ms: 50, together, ...state }) || more;
  };
  const add = (tile: TileId) => rising.add(tileKey(tile), { made: { tile } } as Standing);
  const is = (tile: TileId) => [...rising.cells()].find((one) => one.tile === tile)!.is;
  const cover = () => blocks.covers(coarseKey(parent))[quarter]!;
  /** The ground of `here` is never bare: the blocks are there, or the town. */
  const frames = (zoom: number, n = 40) => {
    for (let i = 0; i < n; i++) {
      frame(zoom);
      expect(Math.max(cover(), is(here), rising.whole)).toBe(1);
    }
  };
  for (let i = 0; i < 10; i++) frame(13.5);
  return { rising, state, add, is, cover, frame, frames };
}

describe('the plain town in the place of the blocks', () => {
  it('comes tile by tile from the zoom of the page’s own buildings, then hides the map whole', () => {
    const { rising, state, add, is, cover, frame, frames } = town();
    state.complete = false;
    add(here);
    frames(14.1);
    expect([is(here), cover(), rising.seen]).toEqual([0, 1, false]);
    frames(14.3);
    // The one that stands, alone: the others are still blocks.
    expect([is(here), cover(), rising.whole]).toEqual([1, 0, 0]);
    add(beside);
    state.complete = true;
    frame(14.3);
    expect(is(beside)).toBeGreaterThan(0);
    expect(rising.whole).toBe(0);
    frames(14.3);
    expect([is(beside), rising.whole]).toEqual([1, 1]);
    expect(frame(14.3)).toBe(false);
  });

  it('gives way to the blocks on the way out, once they are there', () => {
    const { rising, add, is, cover, frames } = town();
    add(here);
    frames(15);
    expect(rising.whole).toBe(1);
    // Between the two limits nothing is done to and fro.
    frames(14.05);
    expect([rising.whole, cover()]).toEqual([1, 0]);
    frames(13.9);
    expect([rising.whole, is(here), cover(), rising.seen]).toEqual([0, 0, 1, false]);
  });

  it('stays whole as the visitor goes about the town, whose next tiles nobody sees come', () => {
    const { rising, state, add, is, frame, frames } = town();
    add(here);
    frames(15);
    state.complete = false;
    add(beside);
    frame(15);
    expect([rising.whole, is(beside)]).toEqual([1, 1]);
  });

  it('is not seen before it can be drawn, nor after the visitor went elsewhere', () => {
    const { rising, state, add, frame } = town();
    state.ready = false;
    add(here);
    for (let i = 0; i < 20; i++) frame(15);
    expect(rising.seen).toBe(false);
    state.ready = true;
    for (let i = 0; i < 40; i++) frame(15);
    expect(rising.whole).toBe(1);
    rising.reset();
    expect(rising.seen).toBe(false);
  });

  it('comes in one picture in another light than that of the blocks', () => {
    const { rising, state, add, is, frame, frames } = town({ together: true });
    state.complete = false;
    add(here);
    frames(15);
    expect(rising.seen).toBe(false);
    state.complete = true;
    frame(15);
    expect(is(here)).toBe(0);
    expect(rising.whole).toBeGreaterThan(0);
    frames(15);
    expect(rising.whole).toBe(1);
    expect(firstVisual).toMatchObject({ weather: 'clear', clouds: true });
    expect(likeTheMap(firstVisual)).toBe(true);
    expect(likeTheMap({ ...firstVisual, mode: 'night' })).toBe(false);
    expect(likeTheMap({ ...firstVisual, weather: 'snow' })).toBe(false);
    // The map's sky has no clouds: of Clear's few it may be seen first, of more not.
    const fair = { ...firstVisual, weather: 'partlyCloudy' } as const;
    expect(likeTheMap({ ...fair, clouds: true })).toBe(false);
    expect(likeTheMap({ ...fair, clouds: false })).toBe(true);
  });

  it('finds its tiles in the grid of the pass, also where the world begins anew', () => {
    const middle = (CELLS / 2) * CELLS + CELLS / 2;
    for (const lon of [7.852, 179.999, -179.999]) {
      const { first, at } = gridOf({ lon, lat: 48 });
      const tile = tileAt(lon, 48);
      expect(cellOf(tile, first)).toBe(middle);
      expect(at.map(Math.floor)).toEqual([CELLS / 2, CELLS / 2]);
      const east = { ...tile, x: (tile.x + 1) % 2 ** 14 };
      expect(cellOf(east, first)).toBe(middle + 1);
      expect(cellOf({ ...tile, x: (tile.x + 5000) % 2 ** 14 }, first)).toBeUndefined();
      // The land far off begins some tiles west of the place, by a number that may be below zero.
      expect(columnsTo(tile.x - 9, first.x)).toBe(CELLS / 2 - 9);
    }
  });
});
