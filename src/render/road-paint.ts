import { EndType, inflatePathsD, JoinType } from 'clipper2-ts';
import Flatbush from 'flatbush';
import { boxesMeet, boxOf, cumulativeLengths } from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { CLane, CompiledCity, CRoad } from '../network';
import { corridorSurfaces } from '../network/corridor';
import { endDirection, nodeRoads } from '../network/crossings';
import { laneEdges, smoothstep } from '../network/lanes';
import { laneNormals } from '../network/walk-lines';
import { lotMouths, mouthLane, mouthNode, mouthRoad, shareMouths } from './lot-mouths';

/** A road beside a mapped transition (TASK-264): the transition road, and the distance from their
 * node to where it has opened 90% of the width the gain adds (or the drop takes away). */
export interface Transition {
  road: CRoad;
  atM: number;
}

const transitions = new WeakMap<
  CompiledCity,
  Map<number, { start?: Transition; end?: Transition }>
>();

/**
 * TASK-264 (TASK-216 D7): the road at `road`'s start (or end) node that is the taper of its lane
 * gain (or drop): a mapped transition, whose surface widens into `road`'s lane block at their
 * plain node (`widenM`, `continuity.ts`); null elsewhere. The gain's lanes are drawn at full width
 * from the node (`transitionLanes`) and its arrows stand on the widening (`approachMarkings`).
 */
export function transitionAt(city: CompiledCity, road: CRoad, atEnd: boolean): Transition | null {
  let byRoad = transitions.get(city);
  if (!byRoad) {
    byRoad = new Map();
    transitions.set(city, byRoad);
    const widths = (r: CRoad) => r.lanes.reduce((sum, i) => sum + city.lanes[i]!.widthM, 0);
    // The roads ending at (and starting from) each node, found once rather than per road.
    const into = new Map<number, CRoad[]>();
    const outOf = new Map<number, CRoad[]>();
    for (const r of city.roads) {
      if (!into.has(r.to)) into.set(r.to, []);
      if (!outOf.has(r.from)) outOf.set(r.from, []);
      into.get(r.to)!.push(r);
      outOf.get(r.from)!.push(r);
    }
    for (const narrow of city.roads) {
      const half = narrow.surface.length / 2;
      if (half !== narrow.stations.length) continue;
      const own = widths(narrow);
      // The surface is the left edge at the stations, then the right edge back.
      const opened = (i: number) =>
        Math.hypot(
          narrow.surface[i]!.x - narrow.surface[2 * half - 1 - i]!.x,
          narrow.surface[i]!.y - narrow.surface[2 * half - 1 - i]!.y,
        ) - own;
      for (const atStart of [false, true]) {
        const node = atStart ? narrow.from : narrow.to;
        if (city.nodes[node]!.setbacks.some((s) => s > 0)) continue;
        const wide = ((atStart ? into : outOf).get(node) ?? []).filter((r) =>
          atStart ? r.from !== narrow.to : r.to !== narrow.from,
        );
        if (wide.length !== 1) continue;
        // TASK-497: a lane the wider road opens to only further on (`opensAt`) is not taken on
        // by the transition road.
        const late = wide[0]!.lanes
          .map((i) => city.lanes[i]!)
          .filter((l) => atStart === false && l.opensAt)
          .reduce((sum, l) => sum + l.widthM, 0);
        const added = widths(wide[0]!) - own - late;
        const at = atStart ? 0 : half - 1;
        if (added < 1 || opened(at) < 0.9 * added) continue;
        let i = at;
        const step = atStart ? 1 : -1;
        while (i + step >= 0 && i + step < half && opened(i + step) >= 0.9 * added) i += step;
        const entry = byRoad.get(wide[0]!.idx) ?? {};
        entry[atStart ? 'end' : 'start'] = {
          road: narrow,
          atM: Math.abs(narrow.stations[at]! - narrow.stations[i]!),
        };
        byRoad.set(wide[0]!.idx, entry);
      }
    }
  }
  return byRoad.get(road.idx)?.[atEnd ? 'end' : 'start'] ?? null;
}

/**
 * TASK-497: the kerbs of `road` where it carries the widening of a lane gain or drop on the next
 * road (`gainWidenings`: it is the transition road there, `transitionAt`, and that road's lanes
 * still part from or close onto their neighbours in `compiled`, unlike at a mapped transition):
 * where a kerb runs outside its lanes, the road's edge line follows the kerb, as an edge line
 * follows a lane-addition taper, instead of ending at the node and starting again on the wider
 * road's kerb (Philadelphia P35, a 7 m jump past an unmarked wedge). One point per station of the
 * lanes of the paint's view `city`; null elsewhere.
 */
export function transitionKerbs(
  city: CompiledCity,
  road: CRoad,
  compiled: CompiledCity,
): { left: Vec2[]; right: Vec2[] } | null {
  const half = road.surface.length / 2;
  const of = (node: number, atEnd: boolean) =>
    nodeRoads(city, city.nodes[node]!).some(
      (other) =>
        other !== road &&
        transitionAt(city, other, atEnd)?.road.idx === road.idx &&
        compiled.roads[other.idx]!.lanes.some((i) =>
          atEnd ? compiled.lanes[i]!.taperEndM > 0 : compiled.lanes[i]!.taperStartM > 0,
        ),
    );
  if (!of(road.to, false) && !of(road.from, true)) return null;
  if (road.lanes.some((i) => city.lanes[i]!.polyline.length !== half)) return null;
  return { left: road.surface.slice(0, half), right: road.surface.slice(half).reverse() };
}

const fullViews = new WeakMap<CompiledCity, CompiledCity>();

/**
 * TASK-264: a view for the road markings in which the lanes a gain adds (or a drop takes away)
 * beside a mapped transition run at their full width and place up to the node: the transition
 * road's surface has taken the taper. The compiled lanes keep parting from the lane that feeds
 * them, so cars do not jump across the node; only the paint changes.
 */
export function transitionLanes(city: CompiledCity): CompiledCity {
  const cached = fullViews.get(city);
  if (cached) return cached;
  let lanes: CLane[] | null = null;
  for (const road of city.roads) {
    const start = transitionAt(city, road, false) !== null,
      end = transitionAt(city, road, true) !== null;
    if (!start && !end) continue;
    const roadLanes = road.lanes.map((i) => city.lanes[i]!);
    const tapered = (l: CLane) => (start && l.taperStartM > 0) || (end && l.taperEndM > 0);
    const kept = roadLanes.filter((l) => !tapered(l));
    if (!kept.length || kept.length === roadLanes.length) continue;
    lanes ??= [...city.lanes];
    for (const lane of roadLanes.filter(tapered)) {
      const base = kept.reduce((a, b) =>
        Math.abs(a.lane - lane.lane) <= Math.abs(b.lane - lane.lane) ? a : b,
      );
      const inner = kept.find((l) => Math.abs(l.lane - base.lane) === 1);
      const side = Math.sign(lane.lane - base.lane);
      const lateral =
        side *
        (roadLanes
          .filter((l) => (l.lane - base.lane) * side > 0 && (lane.lane - l.lane) * side > 0)
          .reduce((sum, l) => sum + l.widthM, 0) +
          (base.widthM + lane.widthM) / 2);
      // Across the block: from the next kept lane to the base where there is one (the side-by-side
      // block near the node lies across the node's heading), else the road's normals.
      const normals = laneNormals(city, lane.idx);
      const polyline = base.polyline.map((p, i) => {
        let n = normals[i]!;
        if (inner) {
          const q = inner.polyline[i]!;
          const d = Math.hypot(p.x - q.x, p.y - q.y);
          n = {
            x: ((p.x - q.x) / d) * Math.sign(base.lane - inner.lane),
            y: ((p.y - q.y) / d) * Math.sign(base.lane - inner.lane),
          };
        }
        // TASK-497: a late lane parts from the lane beside it at `opensAt.holdM`, as a lane
        // added at the road's start parts from its neighbour (`layoutRoad`).
        const at = start ? lane.opensAt : undefined;
        if (!at) return { x: p.x + n.x * lateral, y: p.y + n.y * lateral };
        const from = lateral - (side * lane.widthM) / 2;
        const g = smoothstep((base.cumulative[i]! - at.holdM) / at.overM);
        const offset = from + (lateral - from) * g;
        return { x: p.x + n.x * offset, y: p.y + n.y * offset };
      });
      const cumulative = cumulativeLengths(polyline);
      const lengthM = cumulative.at(-1)!;
      lanes[lane.idx] = {
        ...lane,
        polyline,
        cumulative,
        lengthM,
        stopM: lengthM - (lane.lengthM - lane.stopM),
        taperStartM: start
          ? lane.opensAt
            ? lane.opensAt.holdM + lane.opensAt.overM
            : 0
          : lane.taperStartM,
        ...(start && lane.opensAt && { taperHoldM: lane.opensAt.holdM }),
        taperEndM: end ? 0 : lane.taperEndM,
      };
    }
  }
  const view = lanes ? { ...city, lanes } : city;
  fullViews.set(city, view);
  fullViews.set(view, view);
  return view;
}

const mouthViews = new WeakMap<CompiledCity, CompiledCity>();

/** TASK-432: the view an aisle drawn up to a kerb paints its lines in: its lanes end there too.
 * `painted` is the `paintedCity` the view `city` was made of; other roads keep `city`. */
export function mouthLanes(city: CompiledCity, painted: CompiledCity, road: CRoad): CompiledCity {
  const mouths = lotMouths(painted);
  if (!mouths.cuts.has(road.idx)) return city;
  let view = mouthViews.get(city);
  if (!view) {
    const lanes = city.lanes.map((lane) => mouthLane(lane, mouths, city));
    mouthViews.set(city, (view = { ...city, lanes }));
  }
  return view;
}

export const paintedLaneEdges = (lane: CLane, roadLanes: CLane[]) =>
  laneEdges(lane, roadLanes, true);

/** The two arms of a fork (or merge) at a node both leave (or both enter), on one level and of
 * different streets and corridors. */
export const forkArms = (a: CRoad, b: CRoad): boolean =>
  a !== b &&
  (a.from === b.from || a.to === b.to) &&
  a.grade === b.grade &&
  (a.streetGroupId === null || a.streetGroupId !== b.streetGroupId) &&
  (a.corridorId === null || a.corridorId !== b.corridorId);

const armRings = new WeakMap<CompiledCity, Map<string, Vec2[][]>>();

/**
 * TASK-436: where the other arms of `road`'s forks and merges (`forkArms`) have their lanes, as
 * closed rings `insetM` inside the lane blocks, which run on 1 m toward the shared node. An edge
 * line painted `insetM` inside its lane bounds its road's own traffic outside these rings only:
 * inside one, the other arm's cars drive on both sides of it (Philadelphia `n:10`). Where the two
 * blocks' outline is the road's own edge, its line is not inside.
 */
export function forkLanes(city: CompiledCity, road: CRoad, insetM: number): Vec2[][] {
  let rings = armRings.get(city);
  if (!rings) armRings.set(city, (rings = new Map()));
  const box = boxOf(road.surface);
  return [false, true].flatMap((atEnd) =>
    nodeRoads(city, city.nodes[atEnd ? road.to : road.from]!)
      .filter(
        (other) =>
          forkArms(road, other) &&
          (atEnd ? road.to === other.to : road.from === other.from) &&
          boxesMeet(box, boxOf(other.surface)),
      )
      .flatMap((other) => {
        const key = `${other.idx} ${atEnd} ${insetM}`;
        let ring = rings.get(key);
        if (!ring) rings.set(key, (ring = laneBlock(city, other, atEnd, insetM)));
        return ring;
      }),
  );
}

const roadIndexes = new WeakMap<CompiledCity, Flatbush>();

/** The roads whose surface's box meets `box`, by idx. */
function roadsNear(city: CompiledCity, box: ReturnType<typeof boxOf>): number[] {
  let index = roadIndexes.get(city);
  if (!index) {
    index = new Flatbush(city.roads.length);
    for (const road of city.roads) {
      const b = boxOf(road.surface);
      index.add(b.minX, b.minY, b.maxX, b.maxY);
    }
    index.finish();
    roadIndexes.set(city, index);
  }
  return index.search(box.minX, box.minY, box.maxX, box.maxY);
}

/** `b` carries on `a`'s traffic at their node: it starts where `a` ends, turning less than 90
 * degrees (endDirection points away from the node). */
const continues = (a: CRoad, b: CRoad) => {
  if (a.to !== b.from) return false;
  const p = endDirection(a, true),
    q = endDirection(b, false);
  return p.x * q.x + p.y * q.y < 0;
};

/** TASK-494: two carriageways of one level that bound their own traffic apart: not one street or
 * corridor, and neither carries on the other's traffic at a node. */
export const separateCarriageways = (a: CRoad, b: CRoad): boolean =>
  a !== b &&
  a.grade === b.grade &&
  (a.streetGroupId === null || a.streetGroupId !== b.streetGroupId) &&
  (a.corridorId === null || a.corridorId !== b.corridorId) &&
  !continues(a, b) &&
  !continues(b, a);

/**
 * TASK-494: where the other carriageways of `road`'s level have their lanes (`separateCarriageways`),
 * as closed rings `insetM` inside their lane blocks. TASK-436's `forkLanes` took the arms of a
 * fork only; a carriageway further along an arm (Philadelphia `n:814`, `r:1697` on `r:1751` and
 * `r:1056`), one meeting it at a node from the side (Boston `n:541`) or crossing it without a
 * node lies on its lanes as well. `apart`: only those that share no node with `road`.
 */
export function otherLanes(
  city: CompiledCity,
  road: CRoad,
  insetM: number,
  apart = false,
): Vec2[][] {
  let rings = armRings.get(city);
  if (!rings) armRings.set(city, (rings = new Map()));
  const ends = [road.from, road.to];
  return roadsNear(city, boxOf(road.surface))
    .map((i) => city.roads[i]!)
    .filter(
      (other) =>
        separateCarriageways(road, other) &&
        !(apart && (ends.includes(other.from) || ends.includes(other.to))),
    )
    .sort((a, b) => a.idx - b.idx)
    .flatMap((other) => {
      const key = `${other.idx} block ${insetM}`;
      let ring = rings.get(key);
      if (!ring) rings.set(key, (ring = laneBlock(city, other, null, insetM)));
      return ring;
    });
}

function laneBlock(
  city: CompiledCity,
  road: CRoad,
  atEnd: boolean | null,
  insetM: number,
): Vec2[][] {
  const lanes = road.lanes.map((i) => city.lanes[i]!);
  const left = paintedLaneEdges(lanes[0]!, lanes).left,
    right = paintedLaneEdges(lanes.at(-1)!, lanes).right;
  const onward = ([p, q]: Vec2[]) => {
    const l = Math.hypot(p!.x - q!.x, p!.y - q!.y) || 1;
    return { x: p!.x + (p!.x - q!.x) / l, y: p!.y + (p!.y - q!.y) / l };
  };
  for (const edge of [left, right])
    if (atEnd === true) edge.push(onward([edge.at(-1)!, edge.at(-2)!]));
    else if (atEnd === false) edge.unshift(onward(edge));
  return inflatePathsD(
    [[...left, ...right.reverse()]],
    -insetM,
    JoinType.Miter,
    EndType.Polygon,
    2,
    3,
  ).map((ring) => [...ring, ring[0]!]);
}

const cities = new WeakMap<CompiledCity, CompiledCity>();

/** A cached drawing view: simulation/walk geometry and the input remain untouched. */
export function paintedCity(city: CompiledCity): CompiledCity {
  const cached = cities.get(city);
  if (cached) return cached;
  const additions = city.roads.filter(
    (road) =>
      road.lanes.some(
        (i, j) =>
          city.lanes[i]!.taperStartM && j > 0 && city.lanes[road.lanes[j - 1]!]!.taperStartM,
      ) ||
      transitionAt(city, road, false) !== null ||
      transitionAt(city, road, true) !== null,
  );
  const mouths = lotMouths(city);
  if (!additions.length && !mouths.outlines.size) {
    cities.set(city, city);
    return city;
  }
  const changed = new Set(additions.map((road) => road.idx));
  const full = transitionLanes(city);
  const corridor = (road: CompiledCity['roads'][number]) => road.corridorId ?? `#${road.idx}`;
  const corridors = new Set(additions.map(corridor));
  const roads = city.roads.map((source) => {
    const road = mouthRoad(source, mouths);
    if (!corridors.has(corridor(road))) return road;
    if (!changed.has(road.idx)) return { ...road };
    const lanes = road.lanes.map((i) => full.lanes[i]!);
    const first = paintedLaneEdges(lanes[0]!, lanes);
    const last = paintedLaneEdges(lanes.at(-1)!, lanes);
    return { ...road, surface: [...first.left, ...last.right.reverse()] };
  });
  corridorSurfaces(roads.filter((road) => corridors.has(corridor(road))));
  const nodes = mouths.outlines.size
    ? city.nodes.map((node) => mouthNode(node, mouths))
    : city.nodes;
  const painted = { ...city, roads, nodes };
  shareMouths(city, painted);
  cities.set(city, painted);
  cities.set(painted, painted);
  return painted;
}
