import { cumulativeLengths, preparePolygon } from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { CLane, CNode, CompiledCity, CRoad } from '../network';
import { nodeRoads } from '../network/crossings';
import { laneNormals } from '../network/walk-lines';

// TASK-432 (drawing only; the compiled lanes, entries and surfaces stay as the simulation reads
// them). A lot aisle with a mapped portal (TASK-149) ends on the centre line of a street it is not
// joined to. It is drawn up to that street's kerb: its pavement and lines are cut square where
// both its edges have left the carriageway, and the node is the strip from there to the kerb.

/** The farthest a street is looked for along an aisle (a mapped mouth lies on its street). */
const REACH_M = 20;
const STEP_M = 0.05;
/** What is left of an aisle that does not leave the street. */
const LEAST_M = 0.25;

export interface LotMouths {
  /** The drawn outline (closed, or empty) of each mouth's node. */
  outlines: Map<number, Vec2[]>;
  /** The metres each aisle is drawn short at its ends, along its reference. */
  cuts: Map<number, { startM: number; endM: number }>;
}

const mix = (a: Vec2, b: Vec2, t: number): Vec2 => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
});

/** The points of `line`, one per station, from `fromS` to `toS`. */
function between<T>(
  stations: Float64Array,
  line: readonly T[],
  fromS: number,
  toS: number,
  blend: (a: T, b: T, t: number) => T,
): T[] {
  const at = (s: number) => {
    let i = 1;
    while (i < stations.length - 1 && stations[i]! < s) i++;
    const span = stations[i]! - stations[i - 1]!;
    return blend(line[i - 1]!, line[i]!, span ? (s - stations[i - 1]!) / span : 0);
  };
  const inner = line.filter((_, i) => stations[i]! > fromS + 1e-6 && stations[i]! < toS - 1e-6);
  return [at(fromS), ...inner, at(toS)];
}

/** A road's edges, left and right in travel direction, or null where they do not follow its
 * stations. */
function edges(road: CRoad): [Vec2[], Vec2[]] | null {
  const half = road.stations.length;
  if (half < 2 || road.surface.length !== 2 * half) return null;
  return [road.surface.slice(0, half), road.surface.slice(half).reverse()];
}

const mouths = new WeakMap<CompiledCity, LotMouths>();

export function lotMouths(city: CompiledCity): LotMouths {
  let found = mouths.get(city);
  if (!found) mouths.set(city, (found = build(city)));
  return found;
}

function build(city: CompiledCity): LotMouths {
  const result: LotMouths = { outlines: new Map(), cuts: new Map() };
  // Each street group's roads in index order, found once rather than per portal.
  let groups: Map<string, CRoad[]> | undefined;
  const group = (id: string) => {
    if (!groups) {
      groups = new Map();
      for (const r of city.roads)
        if (r.streetGroupId !== null) {
          if (!groups.has(r.streetGroupId)) groups.set(r.streetGroupId, []);
          groups.get(r.streetGroupId)!.push(r);
        }
    }
    return groups.get(id)!;
  };
  for (const { source } of city.parking)
    for (const portal of source.mappedPortals ?? []) {
      const at = city.index.node.get(portal.nodeId);
      const connector = city.index.connector.get(portal.connectorId);
      if (at === undefined || connector === undefined || result.outlines.has(at)) continue;
      const street = city.roads[city.lanes[city.connectors[connector]!.lane]!.road]!;
      const arms = [...nodeRoads(city, city.nodes[at]!)];
      const far = new Set(arms.map((r) => (r.from === at ? r.to : r.from)));
      if (far.size !== 1 || far.has(at) || arms.includes(street)) continue;
      const streets = street.streetGroupId === null ? [street] : [...group(street.streetGroupId)];
      addMouth(result, city, at, arms, streets);
    }
  return result;
}

function addMouth(
  result: LotMouths,
  city: CompiledCity,
  at: number,
  arms: CRoad[],
  streets: CRoad[],
): void {
  const rings = [
    ...streets.map((r) => r.surface),
    ...new Set(streets.flatMap((r) => [r.from, r.to]).map((n) => city.nodes[n]!.outline)),
  ].filter((ring) => ring.length > 2);
  const tests = rings.map((ring) => preparePolygon([...ring, ring[0]!], 0));
  const onStreet = (p: Vec2) => tests.some((inside) => inside(p));
  const sides = arms.map((road) => ({ road, incoming: road.to === at, pair: edges(road) }));
  if (sides.some(({ pair }) => !pair)) return;
  // Both directions are cut alike, where the last edge leaves the street.
  let cut = 0;
  for (const { road, incoming, pair } of sides) {
    const first = road.stations[0]!,
      last = road.stations.at(-1)!;
    const limit = Math.min(REACH_M, last - first - LEAST_M);
    for (const edge of pair!) {
      let s = 0;
      while (s < limit) {
        const station = incoming ? last - s : first + s;
        const [p] = between(road.stations, edge, station, station, mix);
        if (!onStreet(p!)) break;
        s += STEP_M;
      }
      cut = Math.max(cut, Math.min(s, Math.max(0, limit)));
    }
  }
  const corners: { p: Vec2; outward: Vec2 }[] = [];
  for (const { road, incoming, pair } of sides) {
    const own = result.cuts.get(road.idx) ?? { startM: 0, endM: 0 };
    const total = road.stations.at(-1)! - road.stations[0]!;
    const room = total - LEAST_M - own.startM - own.endM;
    own[incoming ? 'endM' : 'startM'] = Math.max(0, Math.min(cut, room));
    result.cuts.set(road.idx, own);
    const station = incoming ? road.stations.at(-1)! - own.endM : road.stations[0]! + own.startM;
    for (const edge of pair!) {
      const [p] = between(road.stations, edge, station, station, mix);
      const ahead = incoming
        ? Math.max(road.stations[0]!, station - 0.5)
        : Math.min(road.stations.at(-1)!, station + 0.5);
      const [q] = between(road.stations, edge, ahead, ahead, mix);
      const length = Math.hypot(q!.x - p!.x, q!.y - p!.y) || 1;
      corners.push({ p: p!, outward: { x: (q!.x - p!.x) / length, y: (q!.y - p!.y) / length } });
    }
  }
  const { outward } = corners[0]!;
  const across = ({ p }: { p: Vec2 }) => p.x * -outward.y + p.y * outward.x;
  corners.sort((a, b) => across(a) - across(b));
  const ends = [corners[0]!.p, corners.at(-1)!.p];
  const kerb = ends.map((p) => {
    for (let s = 0; s < REACH_M; s += STEP_M) {
      const q = { x: p.x - outward.x * s, y: p.y - outward.y * s };
      if (onStreet(q)) return q;
    }
    return null;
  });
  const [a, b] = ends as [Vec2, Vec2];
  result.outlines.set(at, kerb[0] && kerb[1] ? [a, kerb[0], kerb[1], b, a] : []);
}

/** `road` as drawn: its surface without what its mouths cut off. */
export function mouthRoad(road: CRoad, { cuts }: LotMouths): CRoad {
  const cut = cuts.get(road.idx);
  const pair = cut && edges(road);
  if (!pair || (!cut.startM && !cut.endM)) return road;
  const from = road.stations[0]! + cut.startM,
    to = road.stations.at(-1)! - cut.endM;
  const [left, right] = pair.map((edge) => between(road.stations, edge, from, to, mix));
  return {
    ...road,
    stations: Float64Array.from(
      between(road.stations, [...road.stations], from, to, (a, b, t) => a + (b - a) * t),
    ),
    surface: [...left!, ...right!.reverse()],
  };
}

export function mouthNode(node: CNode, { outlines }: LotMouths): CNode {
  const outline = outlines.get(node.idx);
  return outline ? { ...node, outline } : node;
}

/** `lane` of the undrawn `road` as the paint reads it, cut with the road's surface. */
export function mouthLane(lane: CLane, { cuts }: LotMouths, city: CompiledCity): CLane {
  const cut = cuts.get(lane.road);
  if (!cut || (!cut.startM && !cut.endM)) return lane;
  const from = cut.startM,
    to = lane.lengthM - cut.endM;
  if (to - from < LEAST_M / 2) return lane;
  const polyline = between(lane.cumulative, lane.polyline, from, to, mix);
  const own = laneNormals(city, lane.idx);
  const normals =
    own.length === lane.polyline.length ? between(lane.cumulative, own, from, to, mix) : own;
  const cumulative = cumulativeLengths(polyline);
  const lengthM = cumulative.at(-1)!;
  return {
    ...lane,
    polyline,
    normals,
    cumulative,
    lengthM,
    stopM: Math.min(lengthM, lane.stopM - from),
  };
}

/** A view made of `city` draws the same mouths. */
export function shareMouths(city: CompiledCity, view: CompiledCity): void {
  mouths.set(view, lotMouths(city));
}
