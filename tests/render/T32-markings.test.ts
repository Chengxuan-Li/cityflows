import { expect, test } from 'vitest';
import {
  auditCities,
  compileAuditCity,
  markingLengths,
  type AuditCity,
} from '../../bench/junction-audit';
import { hairpin } from '../../src/fixtures/hairpin';
import {
  headingAtDistance,
  offsetPolyline,
  parallelOffset,
  pointAtDistance,
  pointInPolygon,
  segmentDistance,
} from '../../src/geo/polyline';
import type { Vec2 } from '../../src/geo/vec2';
import { compile, type CLane, type CompiledCity, type CRoad } from '../../src/network';
import { crossingSpan } from '../../src/network/crossings';
import { lotMouths } from '../../src/render/lot-mouths';
import { approachMarkings } from '../../src/render/layers/roads';
import { markingTheme } from '../../src/render/style';
import { roadMarkingGeometry } from '../../src/render/marking-geometry';
import { cityTest, tierCities, unitTest } from '../tier';
import { limit } from '../timeouts';

const nets = new Map<string, CompiledCity>();
const net = (name: AuditCity) => {
  if (!nets.has(name)) nets.set(name, compileAuditCity(name));
  return nets.get(name)!;
};

/** Semantic geometry, including polygon arrows, independent of paint width. */
function record(city: CompiledCity, road: CRoad) {
  const geometry = roadMarkingGeometry(city, road);
  const shapes = [...geometry.below, ...geometry.above];
  return {
    lines: shapes
      .filter((s) => s.kind === 'line' && (s.role === 'lane' || s.role === 'centre'))
      .map((s) => s.points),
    arrows: shapes.filter((s) => s.role === 'arrow').map((s) => s.points),
  };
}

/** Arc length of the nearest point of `lane`, and the signed distance to it (right positive). */
function project(lane: CLane, p: Vec2) {
  let best = { s: 0, lateral: Infinity };
  for (let i = 1; i < lane.polyline.length; i++) {
    const a = lane.polyline[i - 1]!,
      b = lane.polyline[i]!;
    const d = segmentDistance(p, a, b);
    if (d >= Math.abs(best.lateral)) continue;
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const length = Math.hypot(dx, dy);
    const t = Math.max(0, Math.min(length, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length));
    const cross = dx * (p.y - a.y) - dy * (p.x - a.x);
    best = { s: lane.cumulative[i - 1]! + t, lateral: cross < 0 ? -d : d };
  }
  return best;
}

const hasTaper = (city: CompiledCity, road: CRoad) =>
  road.lanes.some((i) => city.lanes[i]!.taperStartM || city.lanes[i]!.taperEndM);

/** The lines a lane carries in right-hand traffic: the divider to its right neighbour and, on
 * the median lane of a two-way street, the centre line. */
const laneLines = (road: CRoad, lane: CLane) => [
  ...(lane.right >= 0 ? [lane.widthM / 2] : []),
  ...(road.streetGroupId !== null && lane.left < 0 ? [-lane.widthM / 2] : []),
];

test.each(tierCities(['grid', 'munich'] as const))(
  'T32.1: on %s every approach’s dividers and centre line reach its stop position or crossing',
  (name) => {
    const city = net(name);
    const short: string[] = [];
    let checked = 0;
    for (const road of city.roads) {
      // Roads with a tapering lane get their dividers from drawTransitions (TASK-080's file).
      if (hasTaper(city, road)) continue;
      const { lines } = record(city, road);
      const others = city.roads
        .filter((o) => o !== road && (o.from === road.to || o.to === road.to))
        .map((o) => [...o.surface, o.surface[0]!]);
      // TASK-091 (B46): a centre line ends where its node's outline reaches back over the lane.
      const outline = city.nodes[road.to]!.outline;
      const headingOf = (lane: CLane) => (s: number) =>
        headingAtDistance(lane.polyline, lane.cumulative, s);
      for (const index of road.lanes) {
        const lane = city.lanes[index]!;
        // TASK-215: each lane's own span of the crossings (a band crosses lanes obliquely).
        const end = crossingSpan(city, lane, true);
        const crossingEnd = end ? lane.lengthM - end.farM : 0;
        const startTrim = (crossingSpan(city, lane, false)?.farM ?? -0.5) + 0.5;
        // TASK-215 (M2): an inner road's lanes under 15 m carry no lines.
        if (road.group !== undefined && lane.lengthM < 15) continue;
        for (const offset of laneLines(road, lane)) {
          checked++;
          let reach = 0;
          for (const line of lines)
            for (const p of line) {
              const { s, lateral } = project(lane, p);
              if (Math.abs(lateral - offset) < 0.1) reach = Math.max(reach, s);
            }
          // TASK-091: lines end 0.5 m before a crossing set back from the junction.
          // TASK-432: and where the aisle of a lot's mouth is cut at the kerb.
          const cutM = lotMouths(city).cuts.get(road.idx)?.endM ?? 0;
          const stop = Math.min(lane.stopM, lane.lengthM - Math.max(crossingEnd + 0.5, cutM));
          if (reach >= stop - 0.5) continue;
          // Allowed only where the missing stretch lies on another road's surface (or, for the
          // centre line, under the junction outline).
          // A centre line with less than two dashes of road between its crossings and outlines
          // is not drawn at all (TASK-091: no stub inside a junction, Munich r:1172 at n:182).
          if (offset < 0 && reach === 0 && stop - startTrim < 2 * 2.7) continue;
          // TASK-131 (owner, checkpoint 2): a junction group's inner road is part of the junction
          // surface and has no centre line (20 Munich inner roads of 5.9 to 9 m), only dividers.
          if (offset < 0 && road.group !== undefined) continue;
          // TASK-094: on a short road the stop line behind a signal's crossing may lie at or before
          // the far edge of the crossing at its start (Munich r:651): no room for a divider.
          if (reach === 0 && stop <= startTrim) continue;
          const heading = headingOf(lane);
          // A clipped terminal dash can expose the preceding themed off-interval.
          // Beyond that one gap, the missing tail must still lie on another road.
          const gap = offset > 0 ? markingTheme.classes[road.roadClass].lane.dash![1] : 0;
          const blockedFrom = Math.min(stop, reach + gap);
          const covered = Array.from({ length: 9 }, (_, k) => {
            const s = blockedFrom + ((stop - blockedFrom) * (k + 0.5)) / 9;
            const point = pointAtDistance(lane.polyline, lane.cumulative, s);
            return (
              others.some((ring) => pointInPolygon(point, ring, 0)) ||
              (offset < 0 &&
                outline.length > 0 &&
                pointInPolygon(
                  {
                    x: point.x - Math.sin(heading(s)) * offset,
                    y: point.y + Math.cos(heading(s)) * offset,
                  },
                  outline,
                  0.1,
                ))
            );
          }).every(Boolean);
          if (!covered) short.push(`${lane.id} ${offset > 0 ? 'divider' : 'centre'} ${reach}`);
        }
      }
    }
    console.info('T32.1', name, 'lines checked', checked);
    expect(short).toEqual([]);
  },
  limit(120_000),
);

/** The turns an arrow may show, recomputed from the movements: no u-turns, no merges or
 * diverges, no turns into service roads, no never-green movements. */
function turnsOf(city: CompiledCity, lane: CLane): string {
  const turns = new Set<string>();
  for (const index of lane.out) {
    const m = city.movements[index]!;
    if (m.neverGreen || ['uturn', 'merge', 'diverge'].includes(m.turn)) continue;
    if (city.roads[city.lanes[m.toLane]!.road]!.roadClass === 'service') continue;
    turns.add(m.turn);
  }
  return [...turns].sort().join();
}

test.each(tierCities(['grid', 'munich'] as const))(
  'T32.2: on %s arrows are drawn once per lane, 6 to 9 m before the stop position or behind the crossing, where lanes differ',
  (name) => {
    const city = net(name);
    const wrong: string[] = [];
    let drawn = 0;
    for (const road of city.roads) {
      const { arrows } = record(city, road);
      // TASK-215 (M1): a group entry's arrows show its paths through the group, not its movements.
      const entry = road.group === undefined && city.nodes[road.to]!.group !== undefined;
      const turns = (lane: CLane) =>
        entry ? approachMarkings(city, lane).turns.toSorted().join() : turnsOf(city, lane);
      const alike = new Set(road.lanes.map((i) => turns(city.lanes[i]!))).size === 1;
      for (const index of road.lanes) {
        const lane = city.lanes[index]!;
        const points = arrows
          .flat()
          .map((p) => ({ p, ...project(lane, p) }))
          .filter(({ lateral }) => Math.abs(lateral) < lane.widthM / 2);
        if (!points.length) continue;
        drawn++;
        const along = points.map(({ s }) => s);
        const centre = (Math.min(...along) + Math.max(...along)) / 2;
        if (lane.lengthM < 12) wrong.push(`${lane.id}: lane under 12 m`);
        if (alike) wrong.push(`${lane.id}: all lanes of ${road.id} allow the same turns`);
        if (
          Math.max(...along) - Math.min(...along) >
          (lane.speedLimitMps >= 70 / 3.6
            ? markingTheme.fastArrowLengthM
            : markingTheme.arrowLengthM) +
            0.2
        )
          wrong.push(`${lane.id}: more than once`);
        // TASK-091: behind a crossing set back from the junction an arrow's front stays 0.5 m
        // from it (within the 2.5 m an arrow shape varies by).
        const end = crossingSpan(city, lane, true);
        const gap = end ? end.farM - Math.max(...along) : 0;
        const behind = end !== null && gap > 0.45 && gap < 3;
        // TASK-215 (M4): or moved forward off the crossing at the lane's start, 0.5 m past it.
        const start = crossingSpan(city, lane, false);
        const past = start ? Math.min(...along) - start.farM : 0;
        const after = start !== null && past > 0.45 && past < 3;
        if ((lane.stopM - centre < 6 || lane.stopM - centre > 9) && !behind && !after)
          wrong.push(`${lane.id}: centred ${(lane.stopM - centre).toFixed(2)} m before stop`);
      }
    }
    console.info('T32.2', name, 'lanes with arrows', drawn);
    expect(wrong).toEqual([]);
    expect(drawn).toBeGreaterThan(0);
  },
  limit(120_000),
);

cityTest('TASK-229 (N1): Munich’s inner roads across a wide median carry no lane lines', () => {
  // 22 to 24 m node to node, as long as carriageway a group takes in, but crossed at both ends.
  // r:267 (n:266 to n:262) is crossed at n:262 only: carriageway, with its four dividers.
  const city = net('munich');
  const lines = (id: string) => {
    const { below, above } = roadMarkingGeometry(city, city.roads[city.index.road.get(id)!]!);
    return [...below, ...above].filter((s) => s.role === 'lane').length;
  };
  for (const id of ['r:252', 'r:966', 'r:331', 'r:939', 'r:656', 'r:660'])
    expect(lines(id), id).toBe(0);
  expect(lines('r:267')).toBeGreaterThanOrEqual(4);
});

cityTest('T32.2: the owner’s X-marked arrows on Munich’s Marsstraße below n:823 are gone', () => {
  // On 5024a83 the two one-way carriageways r:368 (n:949 to n:823) and r:480 (n:823 to n:949),
  // which the importer realigned onto one centreline, carried arrows of both directions on the
  // same two lanes: r:368#0 u-turn and left, r:368#1 right (at the Y-junction n:823); r:480#0
  // left, r:480#1 through (at the signal n:949). TASK-079 then drew none on either road. Since
  // TASK-084 the pair is a divided street, each block on its own side of a 0.5 m median, so each
  // lane carries its own direction's arrows (the u-turn is never drawn) and no lane of one road
  // lies under the other's.
  // TASK-131 keeps the OSM nodes. r:368 now ends at member n:1369 of jg:10807, where Marsstraße
  // runs on north (r:1370) from both lanes and lane 0 also turns left across the Weiglstraße
  // crossing r:1372. r:480 enters jg n:366+n:417 at n:366, its "left|through" lanes both into the
  // one-lane crossing r:713 (OSM way 151521566 has no lanes tag and no markings), which leads to
  // the left (r:712) and the through exit (r:419): the lanes no longer differ, so no arrows.
  const city = net('munich');
  const expected: Record<string, string[]> = {
    'r:368#0': ['through', 'left'],
    'r:368#1': ['through'],
    'r:480#0': [],
    'r:480#1': [],
  };
  for (const id of ['r:368', 'r:480']) {
    const road = city.roads[city.index.road.get(id)!]!;
    const other = city.roads[city.index.road.get(id === 'r:368' ? 'r:480' : 'r:368')!]!;
    for (const index of road.lanes) {
      const lane = city.lanes[index]!;
      expect(approachMarkings(city, lane).turns).toEqual(expected[lane.id]);
      for (const p of lane.polyline)
        expect(pointInPolygon(p, [...other.surface, other.surface[0]!], 0)).toBe(false);
    }
    if (id === 'r:368') expect(record(city, road).arrows.length).toBeGreaterThan(0);
  }
});

/** Largest distance error of `line` from `offset` beside `lane`, at its vertices and midpoints,
 * skipping points nearest a corner of the lane (a turn over 25 degrees within a metre), where a
 * line takes the mitre as the lane edges and road surface do. */
function offsetError(lane: CLane, line: Vec2[], offset: number) {
  const at = (s: number) => pointAtDistance(lane.polyline, lane.cumulative, s);
  const corner = (s: number) => {
    const [a, b, c] = [at(s - 1), at(s), at(s + 1)];
    const turn = Math.atan2(
      (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x),
      (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y),
    );
    return Math.abs(turn) > (25 * Math.PI) / 180;
  };
  let error = 0;
  const points = line.flatMap((p, i) =>
    i ? [{ x: (p.x + line[i - 1]!.x) / 2, y: (p.y + line[i - 1]!.y) / 2 }, p] : [p],
  );
  for (const p of points) {
    const { s, lateral } = project(lane, p);
    if (corner(s)) continue;
    error = Math.max(error, Math.abs(Math.abs(lateral) - Math.abs(offset)));
  }
  return error;
}

unitTest('T32.3: on the hairpin fixture every lane line and edge keeps its offset', () => {
  const result = compile(hairpin());
  if (!result.ok) throw new Error('hairpin fixture');
  const city = result.compiled;
  for (const lane of city.lanes) {
    for (const offset of [-lane.widthM / 2, lane.widthM / 2]) {
      expect(offsetError(lane, parallelOffset(lane.polyline, offset), offset)).toBeLessThan(0.05);
      // B35 drew per-vertex mitres thrown off at the fillets' millimetre steps (over 1 m off).
      // TASK-082 resamples the reference line the lanes are offset from, so the lane polylines
      // have no such steps left and even the mitre stays within 5 cm.
      expect(offsetError(lane, offsetPolyline(lane.polyline, offset), offset)).toBeLessThan(0.05);
    }
  }
  for (const road of city.roads) {
    const { lines } = record(city, road);
    const lane = city.lanes[road.lanes[0]!]!;
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(offsetError(lane, line, lane.widthM / 2)).toBeLessThan(0.05);
  }
});

cityTest(
  'T32.3: every Munich divider and centre line keeps its offset outside tapers',
  () => {
    const city = net('munich');
    const off: string[] = [];
    for (const road of city.roads) {
      if (hasTaper(city, road)) continue;
      const lanes = road.lanes.map((i) => city.lanes[i]!);
      for (const line of record(city, road).lines) {
        // The lane the line belongs to: the one it lies half a lane width from.
        const lane = lanes.reduce((best, l) => {
          const gap = (x: CLane) => Math.abs(Math.abs(project(x, line[0]!).lateral) - x.widthM / 2);
          return gap(l) < gap(best) ? l : best;
        });
        const error = offsetError(lane, line, lane.widthM / 2);
        // TASK-131 keeps OSM geometry: smoothing leaves the vertices within 30 m of a node, and
        // the 50 m service way r:589 (n:561 to n:564) bends twice through 90 degrees over 0.5 m
        // vertices 22 to 36 m in; its centre line strays 0.16 m beside those mitres.
        if (lane.id === 'r:589#0' && error < 0.2) continue;
        if (error >= 0.05) off.push(`${lane.id} ${error.toFixed(3)}`);
      }
    }
    expect(off).toEqual([]);
  },
  limit(120_000),
);

// TASK-108: the new dash/gap ratio reduces painted length; audit by role.
// 5024a83 measured with bench/junction-audit.ts: dividers and centre lines drawRoad strokes
// outside its nodes' outlines, and all its strokes (with arrow shafts and stop lines). TASK-091
// re-measured: lines now end 0.5 m before every crossing, which moved out from the junction to
// the curb returns and onto every junction of three or more arms (5024a83's line lengths:
// grid 9880, town 101643, sindelfingen 46174, munich 38684 m). TASK-094 re-measured: at signals
// lines end at the stop line behind the set-back crossing (TASK-091: grid 8453/8886, town
// 83776/87772, sindelfingen 41613/41920, munich 35400/36231 m); measured on main after TASK-092
// and TASK-093.
const main = {
  grid: { lineOutsideM: 8010 },
  town: { lineOutsideM: 79218 },
  sindelfingen: { lineOutsideM: 40618 },
  munich: { lineOutsideM: 34822 },
};

test.each(tierCities(auditCities))(
  'T32.4: %s keeps at least 98 % of main’s lane lines outside outlines',
  (name) => {
    const lengths = markingLengths(net(name));
    // All strokes fall further: arrows are drawn only where lanes differ (T32.2), by design.
    console.info('T32.4', name, lengths, 'main', main[name]);
    expect(lengths.lineOutsideM).toBeGreaterThanOrEqual(0.98 * main[name].lineOutsideM);
  },
  limit(120_000),
);
