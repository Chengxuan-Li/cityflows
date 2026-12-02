import { describe, expect, it } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import { sixArms } from '../../src/fixtures/junctions';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import { town } from '../../src/fixtures/town';
import { compile, type CompiledCity } from '../../src/network';
import { crossingSpan } from '../../src/network/crossings';
import {
  bandTouches,
  DESIGN_CAR,
  otherFields,
  STOP_BACK_M,
  waitingBody,
  waitsClear,
} from '../../src/network/stops';
import type { City } from '../../src/schema';
import { DEFAULT_SIM_PARAMS } from '../../src/sim/params';

function compiled(city: City): CompiledCity {
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  return result.compiled;
}

describe('TASK-471 stop lines where a waiting car is clear', () => {
  it('waits the simulation gap short of its line', () => {
    expect(DESIGN_CAR.gapM).toBe(DEFAULT_SIM_PARAMS.idm.minGapM);
  });

  it('at a capped node of six arms every standing car is clear', () => {
    const net = compiled(sixArms());
    const center = net.nodes[0]!;
    expect(center.setbacks.filter((s) => s >= 10 - 1e-6).length).toBeGreaterThan(0);
    const moved = net.lanes.filter((lane) => lane.stopMoved);
    expect(moved.map((l) => l.id).sort()).toEqual(['r:16#0', 'r:7#0']);
    for (const lane of net.lanes) {
      if (!lane.out.length) continue;
      expect(waitsClear(net, lane), lane.id).toBe(true);
    }
    for (const lane of moved) {
      expect(lane.lengthM - lane.stopM).toBeGreaterThan(0);
      expect(lane.lengthM - lane.stopM).toBeLessThanOrEqual(STOP_BACK_M + 1e-9);
      // The last 0.1 m step forward would touch.
      const forward = waitingBody(lane, lane.stopM + 0.1);
      expect(otherFields(net, lane).some((line) => bandTouches(line, forward))).toBe(true);
    }
  });

  it('mirrored for left-hand traffic, the same stops', () => {
    const right = compiled(sixArms());
    const left = compiled(sixArms({ left: true }));
    const stops = (net: CompiledCity) =>
      net.lanes.map((l) => [l.id, l.stopMoved, Math.round(l.stopM * 1e6) / 1e6]);
    expect(stops(left)).toEqual(stops(right));
  });

  it('a lane without room keeps its stop and is listed', () => {
    const net = compiled(sixArms({ short: 20 }));
    const lane = net.lanes[net.index.lane.get('r:16#0')!]!;
    expect(lane.lengthM).toBeLessThan(DESIGN_CAR.lengthM + DESIGN_CAR.gapM + 6.3);
    expect(lane.stopMoved).toBeUndefined();
    expect(lane.stopM).toBe(lane.lengthM);
    expect(waitsClear(net, lane)).toBe(false);
  });

  it('no body on a crossing or a track', () => {
    // A three-arm node at the far end of the 195 degree street draws a crossing at the start of
    // its inbound lane r:16#0: with it no clear place is left, without it the line moves onto it.
    const crossed = sixArms({ short: 26 });
    const net = compiled(crossed);
    const short = net.lanes[net.index.lane.get('r:16#0')!]!;
    const span = crossingSpan(net, short, false, crossed)!;
    expect(span.farM).toBeGreaterThan(span.nearM);
    expect(short.stopMoved).toBeUndefined();
    crossed.roads['r:16']!.crossings = { start: false };
    const open = compiled(crossed).lanes[short.idx]!;
    expect(open.stopMoved).toBe(true);
    expect(open.stopM - DESIGN_CAR.gapM - DESIGN_CAR.lengthM).toBeLessThan(span.farM);

    // A track across the lane 10 m before its end, clear of the car at the end: the line moves
    // past it or stays.
    const city = sixArms();
    const free = compiled(city).lanes[compiled(city).index.lane.get('r:7#0')!]!;
    const along = free.lengthM - 10;
    const i = free.cumulative.findIndex((c) => c > along) - 1;
    const p = free.polyline[i]!,
      q = free.polyline[i + 1]!;
    const t = (along - free.cumulative[i]!) / (free.cumulative[i + 1]! - free.cumulative[i]!);
    const c = { x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t };
    const len = Math.hypot(q.x - p.x, q.y - p.y);
    const n = { x: (-(q.y - p.y) / len) * 30, y: ((q.x - p.x) / len) * 30 };
    city.rail = {
      nodes: {
        'rn:1': { id: 'rn:1', pos: { x: c.x - n.x, y: c.y - n.y }, kind: 'buffer_stop', layer: 0 },
        'rn:2': { id: 'rn:2', pos: { x: c.x + n.x, y: c.y + n.y }, kind: 'buffer_stop', layer: 0 },
      },
      tracks: {
        'rt:1': {
          id: 'rt:1',
          from: 'rn:1',
          to: 'rn:2',
          line: [
            { x: c.x - n.x, y: c.y - n.y },
            { x: c.x + n.x, y: c.y + n.y },
          ],
          kind: 'tram',
          layer: 0,
        },
      },
      platforms: {},
    };
    const tracked = compiled(city).lanes[free.idx]!;
    expect(tracked.stopMoved).toBe(true);
    expect(free.stopMoved).toBe(true);
    expect(free.lengthM - free.stopM).toBeLessThan(10);
    const track = city.rail.tracks['rt:1']!.line;
    expect(bandTouches(track, waitingBody(free, free.stopM))).toBe(true);
    expect(bandTouches(track, waitingBody(tracked, tracked.stopM))).toBe(false);
  });

  it('a right-angled node keeps its stops', () => {
    const { city, node, street } = buildCity('Cross', 1);
    const center = node(0, 0);
    for (const [x, y] of [
      [120, 0],
      [0, 120],
      [-120, 0],
      [0, -120],
    ])
      street(center, node(x!, y!));
    const net = compiled(city);
    for (const lane of net.lanes) {
      expect(lane.stopMoved).toBeUndefined();
      expect(lane.stopM).toBe(lane.lengthM);
    }
  });

  it('grid and town compile as before', () => {
    for (const city of [grid5x5(), town()]) {
      const net = compiled(city);
      expect(net.lanes.filter((lane) => lane.stopMoved)).toEqual([]);
    }
  });
});
