import { describe, expect, it } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import { fan, sixArms } from '../../src/fixtures/junctions';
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

  // Review 2026-12-02: the rule's three limits, each pinned by a fixture its mutant fails.
  it('TASK-447 A: a signalised arm moves back from its signal stop until its waiting car is clear', () => {
    const city = sixArms({ signal: true });
    const net = compiled(city);
    const center = net.nodes[0]!;
    expect(center.signal).not.toBeNull();
    // The lanes that move at the same node without a signal move back from where the signal puts
    // them (it left the waiting car in another road's movement); the other lanes keep it.
    const signalStop = (lane: CompiledCity['lanes'][number]) => {
      const span = crossingSpan(net, lane, true, city);
      return span ? span.farM - 0.5 : lane.lengthM - 3;
    };
    const moved = net.lanes.filter((lane) => lane.stopMoved);
    expect(moved.map((l) => l.id).sort()).toEqual(['r:16#0', 'r:7#0']);
    for (const lane of moved) {
      expect(lane.stopM, lane.id).toBeLessThan(signalStop(lane));
      expect(signalStop(lane) - lane.stopM, lane.id).toBeLessThanOrEqual(STOP_BACK_M + 1e-9);
    }
    for (const lane of net.lanes) {
      if (!lane.out.length || net.roads[lane.road]!.to !== center.idx) continue;
      if (!lane.stopMoved) expect(lane.stopM, lane.id).toBe(signalStop(lane));
      expect(waitsClear(net, lane), lane.id).toBe(true);
    }
  });

  it('the inner roads of a junction group keep their ends; its approaches clear every member', () => {
    // The 195 degree street ends 40 m out at a node of three arms; its inbound lane r:16#0 moves
    // while the two nodes stand apart, and keeps its end once they form a group. The approach
    // r:19#0 to the outer node keeps its end apart and moves once the group's movements kept at
    // the centre node count.
    const city = sixArms({ short: 40 });
    const inner = ['r:15', 'r:16'];
    const apart = compiled(city);
    expect(apart.lanes.find((l) => l.id === 'r:16#0')!.stopMoved).toBe(true);
    expect(apart.lanes.find((l) => l.id === 'r:19#0')!.stopMoved).toBeUndefined();
    const [from, to] = [city.roads['r:16']!.from, city.roads['r:16']!.to];
    city.junctionGroups = {
      'jg:100': {
        id: 'jg:100',
        nodes: [to, from],
        innerRoads: inner,
        signal: null,
        provenance: { source: 'generated' },
      },
    };
    const net = compiled(city);
    expect(net.groups).toHaveLength(1);
    for (const lane of net.lanes.filter((l) => inner.includes(net.roads[l.road]!.id))) {
      expect(lane.stopMoved, lane.id).toBeUndefined();
      expect(lane.stopM, lane.id).toBe(lane.lengthM);
    }
    const approach = net.lanes.find((l) => l.id === 'r:19#0')!;
    expect(approach.stopMoved).toBe(true);
    expect(waitsClear(net, approach)).toBe(true);
  });

  it('a lane clear of every other lane but in a movement moves', () => {
    // Three streets of three lanes at 160, 170 and 255 degrees: the car waiting at the end of the
    // 160 degree street's inner inbound lane stands in no other road's lane, only in the turn from
    // the 170 degree street into the 255 degree one.
    const net = compiled(fan([160, 170, 255], [3, 3, 3]));
    const lane = net.lanes[net.index.lane.get('r:4#2')!]!;
    const atEnd = waitingBody(lane, lane.lengthM);
    const fields = otherFields(net, lane);
    const lanes = new Set<readonly unknown[]>(
      net.lanes.filter((l) => l.road !== lane.road).map((l) => l.polyline),
    );
    expect(fields.some((line) => lanes.has(line) && bandTouches(line, atEnd))).toBe(false);
    expect(fields.some((line) => bandTouches(line, atEnd))).toBe(true);
    expect(lane.stopMoved).toBe(true);
    expect(lane.lengthM - lane.stopM).toBeGreaterThan(1);
    expect(waitsClear(net, lane)).toBe(true);
  });

  it('grid and town compile as before', () => {
    for (const city of [grid5x5(), town()]) {
      const net = compiled(city);
      expect(net.lanes.filter((lane) => lane.stopMoved)).toEqual([]);
    }
  });

  // TASK-471 leftovers (sprint 2026-12-05).
  it('a moved line keeps off a crossing it stood on', () => {
    // Arms 20 degrees apart: the car at the end of r:7#0 stands on its own end crossing; the
    // first place clear of the other arm is still on it, the line goes on behind it.
    const city = sixArms({ apart: 20 });
    const net = compiled(city);
    const lane = net.lanes[net.index.lane.get('r:7#0')!]!;
    const span = crossingSpan(net, lane, true, city)!;
    const [near, far] = [Math.min(span.nearM, span.farM), Math.max(span.nearM, span.farM)];
    const on = (stopM: number) =>
      near < stopM - DESIGN_CAR.gapM && far > stopM - DESIGN_CAR.gapM - DESIGN_CAR.lengthM;
    expect(on(lane.lengthM)).toBe(true);
    expect(lane.stopMoved).toBe(true);
    expect(on(lane.stopM)).toBe(false);
    expect(waitsClear(net, lane)).toBe(true);
  });

  it('the lanes of an approach stop at one line', () => {
    // Two lanes a way, arms 12 degrees apart: only the inner lane of r:4 reaches into the other
    // arm, and both stop as far back from the end (a line parallel to the cut).
    const net = compiled(sixArms({ apart: 12, lanes: 2 }));
    for (const id of ['r:4', 'r:13']) {
      const lanes = net.roads[net.index.road.get(id)!]!.lanes.map((i) => net.lanes[i]!);
      const back = lanes.map((lane) => lane.lengthM - lane.stopM);
      expect(back[0], id).toBeGreaterThan(0);
      for (const b of back) expect(b, id).toBeCloseTo(back[0]!, 9);
      for (const lane of lanes) expect(waitsClear(net, lane), lane.id).toBe(true);
    }
  });
});
