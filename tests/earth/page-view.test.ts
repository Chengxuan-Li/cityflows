import type { Map as GlMap } from 'maplibre-gl';
import { levelInFlight, levelOnWayOut, nearOnly, sparing } from '../../src/earth/page/tile-levels';
import { Matrix4, PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { frameOf, tileAt, tileKey, type Camera } from '../../src/earth/contract';
import {
  arrivalAt,
  flightEase,
  flightMs,
  tilesOnTheWay,
  townNear,
} from '../../src/earth/page/arrival';
import { middleOf, tilesInView } from '../../src/earth/page/footprint';
import { cameraOf, placeOf } from '../../src/earth/page/town-layer';

const camera = (more: Partial<Camera> = {}): Camera => ({
  lon: 7.8522,
  lat: 47.9959,
  zoom: 15.7,
  bearingDeg: 0,
  pitchDeg: 60,
  widthPx: 1600,
  heightPx: 900,
  minZoom: 13.5,
  ...more,
});

describe('the tiles in view', () => {
  it('starts with the tile in the middle and goes outwards', () => {
    const view = camera();
    const tiles = tilesInView(view);
    expect(tiles[0]).toEqual(tileAt(view.lon, view.lat));
    const middle = middleOf(view);
    const far = tiles.map(({ x, y }) => Math.hypot(x + 0.5 - middle.x, y + 0.5 - middle.y));
    expect(far).toEqual([...far].sort((a, b) => a - b));
    expect(new Set(tiles.map(tileKey)).size).toBe(tiles.length);
  });

  it('looks ahead, not behind', () => {
    const { y } = tileAt(7.8522, 47.9959);
    const north = tilesInView(camera({ pitchDeg: 75 })).map((tile) => tile.y - y);
    const south = tilesInView(camera({ pitchDeg: 75, bearingDeg: 180 })).map((tile) => tile.y - y);
    expect(Math.min(...north)).toBeLessThan(-1);
    expect(Math.max(...north)).toBeLessThan(2);
    expect(Math.max(...south)).toBeGreaterThan(1);
  });

  it('is empty far out, and bounded at the horizon', () => {
    expect(tilesInView(camera({ zoom: 13 }))).toEqual([]);
    expect(tilesInView(camera({ widthPx: 0 }))).toEqual([]);
    expect(tilesInView(camera({ pitchDeg: 80 })).length).toBeLessThan(40);
  });

  it('goes on over the date line and stops at the edge of the map', () => {
    const over = tilesInView(camera({ lon: 179.999, lat: -16.8, pitchDeg: 0, zoom: 14 }));
    expect(over.some(({ x }) => x === 0)).toBe(true);
    expect(over.some(({ x }) => x === 2 ** 14 - 1)).toBe(true);
    for (const { y } of tilesInView(camera({ lat: 85.05 }))) expect(y).toBeGreaterThanOrEqual(0);
  });
});

describe('the place of a tile in the scene', () => {
  it('joins neighbours without a gap', () => {
    const origin = tileAt(7.8522, 47.9959);
    const south = { ...origin, y: origin.y + 1 };
    const { z, scale } = placeOf(south, origin);
    const half = (frameOf(south).sideM / 2) * scale;
    expect(z - half).toBeCloseTo(frameOf(origin).sideM / 2, 6);
  });

  it('goes the short way over the date line', () => {
    const [west, east] = [tileAt(179.999, 0), tileAt(-179.999, 0)];
    expect(placeOf(east, west).x).toBeCloseTo(frameOf(west).sideM, 6);
  });
});

it('takes the camera out of the map’s matrix', () => {
  for (const at of [new Vector3(300, 500, 700), new Vector3(0, 900, 0)]) {
    const made = new PerspectiveCamera(36.87, 16 / 9, 10, 9000);
    made.up.set(0, at.x ? 1 : 0, at.x ? 0 : -1);
    made.position.copy(at);
    made.lookAt(0, 0, 0);
    made.updateMatrixWorld();
    const whole = new Matrix4().multiplyMatrices(made.projectionMatrix, made.matrixWorldInverse);
    const { world, projection } = cameraOf(whole, new Vector3());
    expect(new Vector3().setFromMatrixPosition(world).distanceTo(at)).toBeLessThan(1e-6);
    projection.elements.forEach((n, i) =>
      expect(n).toBeCloseTo(made.projectionMatrix.elements[i]!, 6),
    );
  }
});

describe('going to a place', () => {
  it('takes longer from further away, never long', () => {
    const [globe, town] = [{ lon: 12, lat: 28, zoom: 2 }, arrivalAt({ lon: 8, lat: 48 })];
    const near = flightMs({ lon: 8.01, lat: 48, zoom: 15 }, town);
    expect(near).toBeLessThan(flightMs(globe, town));
    expect(flightMs(globe, arrivalAt({ lon: -170, lat: -40 }))).toBeLessThanOrEqual(6500);
  });

  it('reads the tiles of the way ahead, those under the first buildings first', () => {
    const to = { lon: 7.8522, lat: 47.9959 };
    const { under, round, above } = tilesOnTheWay(to, 1.9);
    expect(under.map(({ z }) => z)).toEqual([12, 13, 14]);
    expect(under).toContainEqual(tileAt(to.lon, to.lat));
    expect(round).toHaveLength(9);
    expect(above.map(({ z }) => z)).toEqual([4, 7, 10].flatMap((z) => [z, z, z, z]));
    expect(tilesOnTheWay(to, 15)).toEqual({ under: [], round: [], above: [] });
  });

  it('means the town near the click, a large one before a small one as near', () => {
    const town = (name: string, rank: number, x: number) => ({
      name,
      rank,
      x,
      y: 0,
      lon: 0,
      lat: 0,
    });
    const towns = [town('hamlet', 15, 10), town('city', 1, 14), town('far', 1, 90)];
    expect(townNear(towns, 0, 0)?.name).toBe('city');
    expect(townNear(towns, 88, 0)?.name).toBe('far');
    expect(townNear(towns, 0, 200)).toBeUndefined();
  });
});

describe('the speed of a flight', () => {
  it('begins and ends at rest and is even between', () => {
    const at = Array.from({ length: 101 }, (_, i) => flightEase(i / 100));
    const steps = at.slice(1).map((far, i) => far - at[i]!);
    expect(at[0]).toBe(0);
    expect(at[100]).toBe(1);
    expect(Math.min(...steps)).toBeGreaterThan(0);
    expect(steps[0]).toBeLessThan(0.002);
    expect(steps[99]).toBeLessThan(0.001);
    expect(steps[60]).toBeCloseTo(steps[20]!, 9);
    expect(Math.max(...steps)).toBeLessThan(0.0125);
  });
});

describe('the ground cover in a flight', () => {
  it('comes for the middle of the view only, and for all of it at rest', () => {
    const source = { calculateTileZoom: () => 11 as number };
    const map = { setSourceTileLodParams: () => {}, getSource: () => source };
    let flight = true;
    nearOnly(map as unknown as GlMap, 'cover', () => flight);
    const asked = source.calculateTileZoom as (...view: number[]) => number;
    // The zoom of the middle, the distance on the ground, the height, and the distance to the middle.
    expect(asked(12, 1, 5, 10, 60)).toBe(11);
    expect(asked(12, 8, 5, 10, 60)).toBe(0);
    flight = false;
    expect(asked(12, 8, 5, 10, 60)).toBe(11);
  });
});

describe("the map's tiles in a flight", () => {
  it('stays with a few levels until there are streets', () => {
    expect([4.6, 5.5, 6.5, 6.6, 9, 9.8, 9.9, 11.9].map((zoom) => levelInFlight(zoom))).toEqual([
      4, 4, 4, 7, 7, 7, 10, 10,
    ]);
    const slow = [5, 7, 9.5, 9.6, 10.9, 11].map((zoom) => levelInFlight(zoom, true));
    expect(slow).toEqual([0, 0, 0, 10, 10, 12]);
    expect([12, 13.4, 15.7].map((zoom) => levelInFlight(zoom))).toEqual([12, 13.4, 15.7]);
  });

  it('has the tiles of the view of a moment later for who zooms out fast, and else the own zoom’s', () => {
    expect([11.9, 11, 9, 8.9, 5].map((zoom) => levelOnWayOut(zoom, 1.9))).toEqual([10, 7, 7, 7, 4]);
    const source = { calculateTileZoom: (zoom: number) => zoom };
    const map = { setSourceTileLodParams() {}, getSource: () => source } as unknown as GlMap;
    let now: { slow: boolean } | { wider: number } | undefined;
    sparing(map, 'flat', () => now);
    expect(source.calculateTileZoom(11.5)).toBe(11.5);
    now = { wider: 2 };
    expect(source.calculateTileZoom(11.5)).toBe(7);
    now = { slow: true };
    expect(source.calculateTileZoom(11.5)).toBe(12);
  });
});
