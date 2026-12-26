import { describe, expect, test } from 'vitest';
import { trainsFiles } from '../../src/tiled/layers/trains/build';
import {
  boardKey,
  categoryRuns,
  decodeGeo,
  decodeIndex,
  encodeGeo,
  encodeIndex,
  legDistance,
  STANDING_S,
} from '../../src/tiled/layers/trains/files';
import { boardRow, TrainsModel } from '../../src/tiled/layers/trains/model';
import { joinNetwork } from '../../src/tiled/layers/trains/network';
import { placePattern, stopMatcher } from '../../src/tiled/layers/trains/place';
import { origin, stops, TILE, trip, units } from './t578-fixture';

// TASK-578: the trains' files written and read back, a train's pose by the clock, the boards.
const net = joinNetwork(units, origin, TILE);
const candidates = stopMatcher(net, units);
const stopsOf = (ids: (keyof typeof stops)[]) =>
  ids.map((id, call) => ({ ...stops[id], candidates: candidates(stops[id], 'rail'), call }));
const eastbound = [trip('e1', 8 * 3600), trip('e2', 8 * 3600 + 900), trip('night', 24.5 * 3600)];
const westbound = [trip('w1', 8 * 3600 + 300, false)];
const files = trainsFiles(
  net,
  units,
  [
    {
      trips: eastbound,
      stops: stopsOf(['w', 'e']),
      parts: placePattern(net, 'rail', 'S', stopsOf(['w', 'e'])).parts,
    },
    {
      trips: westbound,
      stops: stopsOf(['e', 'w']),
      parts: placePattern(net, 'rail', 'S', stopsOf(['e', 'w'])).parts,
    },
  ],
  (id) => stops[id as keyof typeof stops].name,
  { date: '20270119', source: 'test', origin, tileM: TILE },
);
const model = new TrainsModel(decodeIndex(encodeIndex(files.index)));
for (const tile of files.tiles) model.addTile(decodeGeo(encodeGeo(tile)));

describe('T578 files and poses', () => {
  test('the index and the geometry tiles read back as written', () => {
    const ix = model.index;
    expect(ix.meta.tiles).toEqual(files.index.meta.tiles);
    expect([...ix.pieceLength].reduce((s, l) => s + l, 0)).toBeCloseTo(6000, 2);
    expect(ix.tripPattern.length).toBe(4);
    // Trips by their first time; the night's past 24:00.
    expect(model.tripStart[0]).toBe(8 * 3600 - STANDING_S);
    expect(model.tripEnd[3]).toBeGreaterThan(24.5 * 3600 + 240);
    expect(ix.meta.lines).toEqual(['S8']);
    expect(ix.meta.places).toContain('Ostend');
    // Each tile's pieces are numbered together, and the geometry keeps its points to 5 cm.
    for (const tile of files.tiles) {
      const back = decodeGeo(encodeGeo(tile));
      expect(back.first).toBe(tile.first);
      const p = tile.pieces[0]!;
      const n = back.pointStart[1]! - back.pointStart[0]!;
      expect(n).toBe(p.xs.length);
      expect(Math.abs(back.x[n - 1]! - p.xs.at(-1)!)).toBeLessThan(0.05);
      expect(Math.abs(back.z[n - 1]! - p.zs.at(-1)!)).toBeLessThan(0.01);
    }
  });

  test('a leg accelerates, runs and brakes to stand at the next call', () => {
    const d = (t: number) => legDistance(2000, 180, 0.9, t);
    expect(d(0)).toBe(0);
    expect(d(180)).toBeCloseTo(2000, 9);
    const v = (t: number) => (d(t + 0.01) - d(t)) / 0.01;
    expect(v(5)).toBeCloseTo(0.9 * 5, 1);
    expect(v(90)).toBeGreaterThan(v(170));
    expect(v(179.9)).toBeLessThan(0.5);
    // Too short a time for the rate: a triangle that still arrives on time.
    expect(legDistance(2000, 60, 0.9, 60)).toBeCloseTo(2000, 9);
  });

  test('a train stands at its first call, runs through the tunnel and brakes into the last', () => {
    const at = (t: number) => model.trainsAt(t).find((x) => model.index.tripPattern[x.trip] === 0)!;
    const first = at(8 * 3600 - 30);
    expect(first.standing).toBe(true);
    const head0 = model.pointAt(first.run, first.headM)!;
    const half = (categoryRuns.S.cars * categoryRuns.S.pitchM) / 2;
    expect(head0.x).toBeCloseTo(-1300 + half, 0);
    expect(head0.y).toBeCloseTo(100, 1);
    // Half way it runs fast; its cars follow it on the eastbound track.
    const mid = at(8 * 3600 + 120);
    expect(mid.standing).toBe(false);
    expect(mid.speedMps).toBeGreaterThan(10);
    const cars = model.carsOf(mid);
    expect(cars).toHaveLength(categoryRuns.S.cars);
    for (const car of cars) {
      expect(car!.middle.z).toBeCloseTo(0, 6);
      expect(car!.front.x).toBeGreaterThan(car!.rear.x);
    }
    // In the tunnel (from the seam to x = 800) its cars are marked so, 7 m down.
    const inTunnel = [...Array(240).keys()]
      .map((s) => at(8 * 3600 + s))
      .flatMap((t) => model.carsOf(t))
      .filter((c) => c && c.middle.x > 50 && c.middle.x < 750);
    expect(inTunnel.length).toBeGreaterThan(0);
    for (const c of inTunnel) {
      expect(c!.middle.tunnel).toBe(true);
      expect(c!.middle.y).toBeCloseTo(93, 1);
    }
    // Braking: slower each second of the last ten before it stands.
    const end = 8 * 3600 + 240;
    const speeds = [10, 6, 3, 1].map((s) => at(end - s).speedMps);
    for (let i = 1; i < speeds.length; i++) expect(speeds[i]!).toBeLessThan(speeds[i - 1]!);
    const last = at(end + 10);
    expect(last.standing).toBe(true);
    expect(model.pointAt(last.run, last.headM)!.x).toBeCloseTo(1300 + half, 0);
    // Gone a minute after its last arrival.
    expect(model.trainsAt(end + STANDING_S + 1).some((x) => x.trip === first.trip)).toBe(false);
  });

  test('the night past midnight shows at 00:31', () => {
    const night = model.trainsAt(0.5 * 3600 + 60);
    expect(night).toHaveLength(1);
    expect(night[0]!.standing).toBe(false);
  });

  test('a board shows the next departures from its platform: time, line, destination', () => {
    const key = boardKey(-1290, 2);
    const rows = model.departures(key, 8 * 3600 - 120)!;
    expect(rows.header).toBe('Platform 1/2');
    expect(rows.rows.map(boardRow)).toEqual([
      '08:00 S8    Ostend',
      '08:15 S8    Ostend',
      '00:30 S8    Ostend',
    ]);
    // After 08:00 has left, the next; the night's after the evening.
    expect(model.departures(key, 8 * 3600 + 60)!.rows.map((r) => boardRow(r))[0]).toBe(
      '08:15 S8    Ostend',
    );
    expect(model.departures(key, 23 * 3600)!.rows.map((r) => boardRow(r))[0]).toBe(
      '00:30 S8    Ostend',
    );
    // Ostend's board has the westbound train (its last call is Westend: no departure there).
    const east = model.departures(boardKey(1310, 2), 8 * 3600)!;
    expect(east.rows.map((r) => boardRow(r))).toEqual(['08:05 S8    Westend']);
  });
});
