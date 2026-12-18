import {
  booleanOpD,
  booleanOpDWithPolyTree,
  ClipType,
  EndType,
  FillRule,
  inflatePathsD,
  JoinType,
  PolyTreeD,
  type PathD,
  type PathsD,
  type PolyPathD,
} from 'clipper2-ts';
import Flatbush from 'flatbush';
import { createGeoReference, lonLatToLocal } from '../../geo/projection';
import type { Vec2 } from '../../geo/vec2';
import { polygonSources } from '../osm/buildings';
import { parseOsm, type OsmData, type OsmTags } from '../osm/parse';
import { tessellate } from './tessellation';

/**
 * TASK-562: the morphology fingerprint of an OSM extract (a reference area or a generated town):
 * the same measures from any OSM XML over a study rectangle, as quantiles and scalars. Every
 * measure is documented in docs/tasks/TASK-562.md. Pure and deterministic: elements are read in
 * file order and every result is rounded.
 */

/** West, south, east, north in degrees. */
export type Bbox = [number, number, number, number];

export interface Distribution {
  n: number;
  mean: number;
  /** The 10th, 25th, 50th, 75th and 90th percentiles. */
  q: [number, number, number, number, number];
}

/** Numbers only: the judge (TASK-563) reads it blind, so no place, bbox or source. */
export interface Fingerprint {
  version: 3;
  areaKm2: number;
  scalars: Record<string, number>;
  distributions: Record<string, Distribution>;
  /** Mapping quality: what share of the features carry the tags the measures read. */
  quality: Record<string, number>;
}

/**
 * 2: `secondary` is an arterial (TASK-565). 3: junction nodes of one crossing are one junction
 * (TASK-569, `junctionMix`).
 */
export const FINGERPRINT_VERSION = 3;
const PRECISION = 2;

/** Streets that bound blocks: the public network, not service roads, alleys or paths. */
export const BLOCK_STREETS = new Set([
  'motorway',
  'trunk',
  'primary',
  'secondary',
  'tertiary',
  'motorway_link',
  'trunk_link',
  'primary_link',
  'secondary_link',
  'tertiary_link',
  'unclassified',
  'residential',
  'living_street',
  'pedestrian',
  'road',
]);

export const STREET_CLASSES = [
  'arterial',
  'collector',
  'local',
  'shared',
  'service',
  'alley',
  'path',
] as const;
export type StreetClass = (typeof STREET_CLASSES)[number];

/**
 * A street's class. Arterials are the main roads, `secondary` among them (TASK-565): OSM's
 * functional reading tags a principal arterial `primary` and a minor arterial `secondary`, and a
 * collector `tertiary` (OSM wiki, United States roads tagging; Germany's Landesstraße and
 * Kreisstraße the same way), and the references tag their main roads `primary` and `secondary`
 * interchangeably (Punggol's avenues and Plano's arterials `secondary`, Sengkang's and Tokyo's
 * `primary`). The generator writes its arterial `secondary` and its collector `tertiary`
 * (`network.ts`), so both read alike.
 */
export function streetClass(tag: OsmTags): StreetClass | null {
  const h = (tag.highway ?? '').replace(/_link$/, '');
  if (['motorway', 'trunk', 'primary', 'secondary'].includes(h)) return 'arterial';
  if (h === 'tertiary') return 'collector';
  if (['unclassified', 'residential', 'road'].includes(h)) return 'local';
  if (['living_street', 'pedestrian'].includes(h)) return 'shared';
  if (h === 'service') return tag.service === 'alley' ? 'alley' : 'service';
  if (['footway', 'path', 'steps', 'cycleway', 'bridleway'].includes(h))
    return tag.footway === 'sidewalk' || tag.footway === 'crossing' ? null : 'path';
  return null;
}

/** Not buildings with walls: roofs over petrol pumps and carports. */
const NOT_WALLED = new Set(['roof', 'carport', 'canopy', 'no']);
/** Outbuildings: no plot of their own (`tessellate`). */
const OUTBUILDINGS = new Set(['garage', 'garages', 'shed', 'hut', 'kiosk', 'service', 'toilets']);
/** Footprints under this are left out (mapping noise, bins, meters). */
const MIN_BUILDING_M2 = 10;
/** Faces under this are islands and slivers between carriageways, not blocks (TASK-556's MIN_BLOCK_M2). */
const MIN_BLOCK_M2 = 400;
/** Footprints under this have no plot of their own: sheds, garages, kiosks. */
const MIN_PLOT_SEED_M2 = 30;
/** Holes in a block's built union at least this large are courtyards. */
const MIN_COURTYARD_M2 = 20;
/** Buildings sharing at least this length of wall are attached. */
const PARTY_WALL_M = 2;
/** A plot edge within this of the block's street edge is frontage. */
const FRONT_TOLERANCE_M = 1;
const FRONT_SEARCH_M = 60;

const GREEN: [string, RegExp][] = [
  ['leisure', /^(park|garden|playground)$/],
  ['landuse', /^(grass|meadow|forest|recreation_ground|village_green|allotments)$/],
  ['natural', /^(wood|scrub|grassland)$/],
];

const round = (v: number, digits = 4) => {
  if (!Number.isFinite(v)) return 0;
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};

export function distribution(values: readonly number[]): Distribution {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p: number) => {
    if (!sorted.length) return 0;
    const i = p * (sorted.length - 1);
    const lo = Math.floor(i);
    const hi = Math.min(sorted.length - 1, lo + 1);
    return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (i - lo);
  };
  const mean = sorted.length ? sorted.reduce((s, v) => s + v, 0) / sorted.length : 0;
  return {
    n: sorted.length,
    mean: round(mean, 3),
    q: [at(0.1), at(0.25), at(0.5), at(0.75), at(0.9)].map((v) => round(v, 3)) as Distribution['q'],
  };
}

export const ringArea = (ring: readonly Vec2[]) => {
  let s = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!,
      b = ring[(i + 1) % ring.length]!;
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
};
/** The area of even-odd rings: outers less holes, whatever their winding. */
const pathsArea = (paths: PathsD) => {
  const areas = paths.map((r) => Math.abs(ringArea(r)));
  // Clipper returns outers and holes with opposite windings.
  return Math.abs(paths.reduce((s, r) => s + ringArea(r), 0)) || areas.reduce((s, a) => s + a, 0);
};
const perimeter = (ring: readonly Vec2[]) => {
  let s = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!,
      b = ring[(i + 1) % ring.length]!;
    s += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return s;
};

function convexHull(points: readonly Vec2[]): Vec2[] {
  const p = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (p.length < 3) return p;
  const cross = (o: Vec2, a: Vec2, b: Vec2) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Vec2[] = [],
    upper: Vec2[] = [];
  for (const v of p) {
    while (lower.length >= 2 && cross(lower.at(-2)!, lower.at(-1)!, v) <= 0) lower.pop();
    lower.push(v);
  }
  for (const v of [...p].reverse()) {
    while (upper.length >= 2 && cross(upper.at(-2)!, upper.at(-1)!, v) <= 0) upper.pop();
    upper.push(v);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** The sides of the smallest rectangle round the points, the shorter first (rotating calipers). */
export function minRectangle(points: readonly Vec2[]): [number, number] {
  const hull = convexHull(points);
  let best: [number, number] = [0, 0];
  let bestArea = Infinity;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i]!,
      b = hull[(i + 1) % hull.length]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 1e-9) continue;
    const ux = (b.x - a.x) / len,
      uy = (b.y - a.y) / len;
    let minU = Infinity,
      maxU = -Infinity,
      minV = Infinity,
      maxV = -Infinity;
    for (const p of hull) {
      const u = (p.x - a.x) * ux + (p.y - a.y) * uy,
        v = -(p.x - a.x) * uy + (p.y - a.y) * ux;
      minU = Math.min(minU, u);
      maxU = Math.max(maxU, u);
      minV = Math.min(minV, v);
      maxV = Math.max(maxV, v);
    }
    const w = maxU - minU,
      h = maxV - minV;
    if (w * h < bestArea) {
      bestArea = w * h;
      best = w < h ? [w, h] : [h, w];
    }
  }
  return best;
}

function segmentDistance(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x,
    dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
  return Math.hypot(p.x - a.x - dx * t, p.y - a.y - dy * t);
}

interface Rect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** The part of segment ab inside the rectangle (Liang–Barsky), or null. */
function clipSegment(a: Vec2, b: Vec2, r: Rect): [Vec2, Vec2] | null {
  let t0 = 0,
    t1 = 1;
  const dx = b.x - a.x,
    dy = b.y - a.y;
  for (const [p, q] of [
    [-dx, a.x - r.minX],
    [dx, r.maxX - a.x],
    [-dy, a.y - r.minY],
    [dy, r.maxY - a.y],
  ] as const) {
    if (p === 0) {
      if (q < 0) return null;
    } else {
      const t = q / p;
      if (p < 0) t0 = Math.max(t0, t);
      else t1 = Math.min(t1, t);
    }
  }
  if (t0 > t1) return null;
  return [
    { x: a.x + dx * t0, y: a.y + dy * t0 },
    { x: a.x + dx * t1, y: a.y + dy * t1 },
  ];
}

const inside = (p: Vec2, r: Rect) =>
  p.x >= r.minX && p.x <= r.maxX && p.y >= r.minY && p.y <= r.maxY;

/** A tag's number in metres or storeys ("12", "12 m", "12.5"); null when absent or not metric. */
export function tagNumber(value: string | undefined): number | null {
  if (!value) return null;
  const m = /^\s*(\d+(?:\.\d+)?)\s*(m)?\s*$/.exec(value.replace(',', '.'));
  return m ? Number(m[1]) : null;
}

interface Building {
  tag: OsmTags;
  /** Outer and inner rings, even-odd. */
  paths: PathsD;
  outers: PathsD;
  area: number;
  centroid: Vec2;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  storeys: number | null;
  height: number | null;
}

interface Street {
  tag: OsmTags;
  cls: StreetClass;
  points: Vec2[];
  nodes: number[];
}

/** Walks a clipper tree: each outer polygon with its holes. */
function polygonsOf(tree: PolyPathD, out: PathsD[] = []): PathsD[] {
  for (let i = 0; i < tree.count; i++) {
    const outer = tree.child(i);
    const rings: PathsD = [outer.poly!];
    for (let j = 0; j < outer.count; j++) {
      const hole = outer.child(j);
      rings.push(hole.poly!);
      polygonsOf(hole, out);
    }
    out.push(rings);
  }
  return out;
}

const centroidOf = (ring: PathD): Vec2 => {
  let a = 0,
    x = 0,
    y = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i]!,
      q = ring[(i + 1) % ring.length]!;
    const c = p.x * q.y - q.x * p.y;
    a += c;
    x += (p.x + q.x) * c;
    y += (p.y + q.y) * c;
  }
  if (Math.abs(a) < 1e-9) return ring[0]!;
  return { x: x / (3 * a), y: y / (3 * a) };
};

/**
 * TASK-569: OSM maps one crossing as several junction nodes where a street is drawn as two
 * carriageways (a dual carriageway, a rambla, a boulevard's side roads) or crosses at an offset;
 * nodes on the same streets within this distance of each other are one junction. Chosen from the
 * references: 15 m leaves most of the Gran Via's side roads (20-30 m apart) apart, 40 m adds
 * little. A generated town draws each crossing as one node, unless it draws a dual carriageway.
 */
export const JUNCTION_MERGE_M = 30;
/** Legs of a merged junction on one street this close in bearing are one arm. */
const SAME_STREET_ARM_DEG = 60;
/** Legs of a merged junction this close in bearing are one arm, whatever their streets. */
const ARM_MERGE_DEG = 20;

/**
 * Dead ends and junctions of the block streets in the area, by degree (1, 3, 4, 5 or more),
 * counting the junction nodes of one crossing as one junction (TASK-569). The same rules read the
 * references and the generated towns.
 *
 * - A link (`*_link`, a slip road or ramp) is a turning lane of a junction and is left out: OSM
 *   maps a crossing's slip roads as ways of their own, with two junction nodes each.
 * - A street is a way's name (or ref) less a bracketed part ('Gran Via (lateral mar)'); an
 *   unnamed way is a street of its own.
 * - Two junction nodes (degree 3 or more) within `mergeM` of each other are one junction when
 *   both have two streets or more and the streets at one are among the streets at the other: the
 *   carriageways of a street crossed by another, or the two sides of an offset crossing.
 *   Junctions of different streets a few metres apart (a medieval or Japanese town's) stay apart.
 * - A junction node of one street only (a dual carriageway parting, a square's ways meeting)
 *   within `mergeM` of a junction node of that street and others is part of that junction and
 *   not counted. Elsewhere it is a junction of its own degree.
 * - Nodes so joined, chained, are one junction, counted where their centre lies. Its degree is
 *   the number of arms that leave it: each leg that leaves the group is followed through plain
 *   nodes to `mergeM` from the centre (one that comes back into the group is inside it), and legs
 *   of one street within `SAME_STREET_ARM_DEG`, or of any streets within `ARM_MERGE_DEG`, are one
 *   arm. A group of fewer than three arms (a median opening between two carriageways) is no
 *   junction. A lone node keeps its own degree.
 */
export function junctionMix(
  streets: readonly { nodes: number[]; tag?: OsmTags }[],
  position: ReadonlyMap<number, Vec2>,
  rect: Rect,
  mergeM = JUNCTION_MERGE_M,
): { 1: number; 3: number; 4: number; 5: number } {
  const mix = { 1: 0, 3: 0, 4: 0, 5: 0 };
  for (const j of junctionsOf(streets, position, mergeM))
    if (j.degree !== 2 && inside(j.at, rect)) mix[j.degree >= 5 ? 5 : (j.degree as 1 | 3 | 4)]++;
  return mix;
}

/** The dead ends and junctions of `junctionMix`, each with its nodes, place and degree. */
export function junctionsOf(
  streets: readonly { nodes: number[]; tag?: OsmTags }[],
  position: ReadonlyMap<number, Vec2>,
  mergeM = JUNCTION_MERGE_M,
): { nodes: number[]; at: Vec2; degree: number }[] {
  const next = new Map<number, number[]>();
  const streetsAt = new Map<number, Set<string>>();
  const streetOf = new Map<string, string>();
  for (const [k, s] of streets.entries()) {
    // A link (`*_link`, a slip road or ramp) is a turning lane of a junction, not a street.
    if (s.tag?.highway?.endsWith('_link')) continue;
    // A name's bracketed part tells the ways of one street apart: 'Gran Via (lateral mar)'.
    const name = (s.tag?.name ?? s.tag?.ref)?.replace(/\s*\([^)]*\)$/, '');
    const street = name || `#${k}`;
    for (let i = 0; i < s.nodes.length; i++) {
      const id = s.nodes[i]!;
      if (!streetsAt.has(id)) streetsAt.set(id, new Set());
      streetsAt.get(id)!.add(street);
      if (i === 0) continue;
      const prev = s.nodes[i - 1]!;
      for (const [from, to] of [
        [prev, id],
        [id, prev],
      ] as const) {
        if (!next.has(from)) next.set(from, []);
        next.get(from)!.push(to);
        streetOf.set(`${from},${to}`, street);
      }
    }
  }
  const degree = (id: number) => next.get(id)?.length ?? 0;
  const out: { nodes: number[]; at: Vec2; degree: number }[] = [];
  for (const id of next.keys())
    if (degree(id) === 1) out.push({ nodes: [id], at: position.get(id)!, degree: 1 });
  const junctions = [...next.keys()].filter((id) => degree(id) >= 3);
  const parent = new Map(junctions.map((id) => [id, id]));
  const find = (id: number): number => {
    let r = id;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(id, r);
    return r;
  };
  const within = (a: Set<string>, b: Set<string>) => [...a].every((x) => b.has(x));
  const absorbed = new Set<number>();
  if (mergeM > 0) {
    const cell = (p: Vec2) => [Math.floor(p.x / mergeM), Math.floor(p.y / mergeM)] as const;
    const grid = new Map<string, number[]>();
    for (const id of junctions) {
      const [cx, cy] = cell(position.get(id)!);
      const key = `${cx},${cy}`;
      if (!grid.has(key)) grid.set(key, []);
      grid.get(key)!.push(id);
    }
    for (const id of junctions) {
      const p = position.get(id)!;
      const [cx, cy] = cell(p);
      for (let dx = -1; dx <= 1; dx++)
        for (let dy = -1; dy <= 1; dy++)
          for (const other of grid.get(`${cx + dx},${cy + dy}`) ?? []) {
            if (other <= id) continue;
            const q = position.get(other)!;
            if (Math.hypot(p.x - q.x, p.y - q.y) >= mergeM) continue;
            const a = streetsAt.get(id)!,
              b = streetsAt.get(other)!;
            if ((a.size >= 2 && within(a, b)) || (b.size >= 2 && within(b, a)))
              parent.set(find(id), find(other));
            else if (a.size === 1 && b.size >= 2 && within(a, b)) absorbed.add(id);
            else if (b.size === 1 && a.size >= 2 && within(b, a)) absorbed.add(other);
          }
    }
  }
  const groups = new Map<number, number[]>();
  for (const id of junctions) {
    if (absorbed.has(id)) continue;
    const r = find(id);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r)!.push(id);
  }
  for (const group of groups.values()) {
    if (group.length === 1) {
      out.push({ nodes: group, at: position.get(group[0]!)!, degree: degree(group[0]!) });
      continue;
    }
    const members = new Set(group);
    const centre = {
      x: group.reduce((s, id) => s + position.get(id)!.x, 0) / group.length,
      y: group.reduce((s, id) => s + position.get(id)!.y, 0) / group.length,
    };
    const legs: { bearing: number; street: string }[] = [];
    for (const id of group)
      for (const first of next.get(id)!) {
        const street = streetOf.get(`${id},${first}`)!;
        let prev = id,
          cur = first;
        for (let guard = 0; guard < 1000 && !members.has(cur); guard++) {
          const p = position.get(cur)!;
          if (degree(cur) !== 2 || Math.hypot(p.x - centre.x, p.y - centre.y) >= mergeM) break;
          const [a, b] = next.get(cur)!;
          [prev, cur] = [cur, a === prev ? b! : a!];
        }
        if (members.has(cur)) continue;
        const p = position.get(cur)!;
        legs.push({ bearing: Math.atan2(p.y - centre.y, p.x - centre.x), street });
      }
    // Arms: legs joined to their neighbours round the circle.
    legs.sort((a, b) => a.bearing - b.bearing);
    const deg = Math.PI / 180;
    const joins = (a: (typeof legs)[number], b: (typeof legs)[number], turn: number) =>
      turn < ARM_MERGE_DEG * deg || (a.street === b.street && turn < SAME_STREET_ARM_DEG * deg);
    let arms = 0;
    for (let i = 0; i < legs.length; i++) {
      const before = legs[i === 0 ? legs.length - 1 : i - 1]!;
      const turn = legs[i]!.bearing - before.bearing + (i === 0 ? 2 * Math.PI : 0);
      if (legs.length === 1 || !joins(before, legs[i]!, turn)) arms++;
    }
    // Legs all joined round the circle: one arm.
    if (legs.length > 1 && arms === 0) arms = 1;
    if (arms >= 3) out.push({ nodes: group, at: centre, degree: arms });
  }
  return out;
}

export function fingerprintXml(xml: string, bbox: Bbox): Fingerprint {
  const data = parseOsm(xml);
  if (typeof data === 'string') throw new Error(`Not OSM XML: ${data}`);
  return fingerprint(data, bbox);
}

export function fingerprint(data: OsmData, bbox: Bbox): Fingerprint {
  const [west, south, east, north] = bbox;
  const geo = createGeoReference({ lon: (west + east) / 2, lat: (south + north) / 2 });
  const nw = lonLatToLocal(geo, { lon: west, lat: north });
  const se = lonLatToLocal(geo, { lon: east, lat: south });
  const rect: Rect = { minX: nw.x, minY: nw.y, maxX: se.x, maxY: se.y };
  const rectPath: PathD = [
    { x: rect.minX, y: rect.minY },
    { x: rect.maxX, y: rect.minY },
    { x: rect.maxX, y: rect.maxY },
    { x: rect.minX, y: rect.maxY },
  ];
  const areaM2 = (rect.maxX - rect.minX) * (rect.maxY - rect.minY);
  const km2 = areaM2 / 1e6;
  const position = new Map(data.node.map((n) => [n.id, lonLatToLocal(geo, n)]));
  const ringOf = (ids: number[]): PathD | null => {
    const ring: PathD = [];
    for (const id of ids.slice(0, -1)) {
      const p = position.get(id);
      if (!p) return null;
      ring.push(p);
    }
    return ring.length >= 3 ? ring : null;
  };
  const scalars: Record<string, number> = {};
  const distributions: Record<string, Distribution> = {};
  const quality: Record<string, number> = {};

  // Streets.
  const streets: Street[] = [];
  for (const way of data.way) {
    const cls = streetClass(way.tag);
    if (!cls || way.tag.area === 'yes') continue;
    const points: Vec2[] = [];
    const nodes: number[] = [];
    for (const id of way.nd) {
      const p = position.get(id);
      if (!p) continue;
      points.push(p);
      nodes.push(id);
    }
    if (points.length >= 2) streets.push({ tag: way.tag, cls, points, nodes });
  }
  const blockStreets = streets.filter((s) => BLOCK_STREETS.has(s.tag.highway ?? ''));
  const lengthBy = new Map<StreetClass, number>(STREET_CLASSES.map((c) => [c, 0]));
  const widths = new Map<StreetClass, number[]>(STREET_CLASSES.map((c) => [c, []]));
  const lanes: number[] = [];
  let lanesKnownM = 0,
    widthKnownM = 0,
    sidewalkKnownM = 0,
    streetParkingKnownM = 0,
    streetParkingM = 0,
    blockStreetM = 0;
  const bearings: number[] = [],
    bearingLengths: number[] = [];
  for (const s of streets) {
    let length = 0;
    for (let i = 1; i < s.points.length; i++) {
      const part = clipSegment(s.points[i - 1]!, s.points[i]!, rect);
      if (!part) continue;
      const dx = part[1].x - part[0].x,
        dy = part[1].y - part[0].y;
      const l = Math.hypot(dx, dy);
      length += l;
      if (l > 0 && BLOCK_STREETS.has(s.tag.highway ?? '')) {
        // Compass bearing (north up; local y grows south), both ways (Boeing 2019).
        const bearing = ((Math.atan2(dx, -dy) * 180) / Math.PI + 360) % 360;
        bearings.push(bearing, (bearing + 180) % 360);
        bearingLengths.push(l, l);
      }
    }
    if (length === 0) continue;
    lengthBy.set(s.cls, lengthBy.get(s.cls)! + length);
    const width = tagNumber(s.tag.width) ?? tagNumber(s.tag['width:carriageway']);
    if (width !== null) {
      widths.get(s.cls)!.push(width);
    }
    if (!BLOCK_STREETS.has(s.tag.highway ?? '')) continue;
    blockStreetM += length;
    if (width !== null) widthKnownM += length;
    const laneCount = tagNumber(s.tag.lanes);
    if (laneCount !== null) {
      lanesKnownM += length;
      lanes.push(laneCount);
    }
    if (Object.keys(s.tag).some((k) => k === 'sidewalk' || k.startsWith('sidewalk:')))
      sidewalkKnownM += length;
    const parkingKeys = Object.keys(s.tag).filter(
      (k) => k.startsWith('parking:lane') || /^parking:(both|left|right)$/.test(k),
    );
    if (parkingKeys.length) {
      streetParkingKnownM += length;
      if (parkingKeys.some((k) => !/^(no|none|no_parking|no_stopping|separate)$/.test(s.tag[k]!)))
        streetParkingM += length;
    }
  }
  const totalStreetM = [...lengthBy.values()].reduce((a, b) => a + b, 0);
  scalars['street.blockLengthKmPerKm2'] = round(blockStreetM / 1000 / km2, 3);
  for (const c of STREET_CLASSES) {
    scalars[`street.${c}.kmPerKm2`] = round(lengthBy.get(c)! / 1000 / km2, 3);
    scalars[`street.${c}.share`] = round(totalStreetM ? lengthBy.get(c)! / totalStreetM : 0);
    if (widths.get(c)!.length) distributions[`street.${c}.widthM`] = distribution(widths.get(c)!);
  }
  if (lanes.length) distributions['street.lanes'] = distribution(lanes);
  // Shannon entropy of the length-weighted bearings in 36 bins of 10°, at the bins' turn (0° to
  // 9°) that gives the least: a grid a few degrees off north is as ordered as one on it.
  const binTotal = bearingLengths.reduce((a, b) => a + b, 0);
  let entropy = Infinity;
  for (let turn = 0; turn < 10; turn++) {
    const bins = new Float64Array(36);
    for (const [i, b] of bearings.entries())
      bins[Math.round((b + turn) / 10) % 36]! += bearingLengths[i]!;
    const h = -[...bins].reduce(
      (h, b) => (b > 0 ? h + (b / binTotal) * Math.log(b / binTotal) : h),
      0,
    );
    entropy = Math.min(entropy, h);
  }
  if (!binTotal) entropy = 0;
  const hMax = Math.log(36),
    hGrid = Math.log(4);
  scalars['street.orientationEntropy'] = round(entropy);
  scalars['street.orientationOrder'] = binTotal
    ? round(1 - ((entropy - hGrid) / (hMax - hGrid)) ** 2)
    : 0;
  scalars['street.parkingShare'] = round(blockStreetM ? streetParkingM / blockStreetM : 0);
  quality.streetWidthKnownShare = round(blockStreetM ? widthKnownM / blockStreetM : 0);
  quality.streetLanesKnownShare = round(blockStreetM ? lanesKnownM / blockStreetM : 0);
  quality.sidewalkTaggedShare = round(blockStreetM ? sidewalkKnownM / blockStreetM : 0);
  quality.streetParkingTaggedShare = round(blockStreetM ? streetParkingKnownM / blockStreetM : 0);
  let sidewalkWayM = 0;
  for (const way of data.way) {
    if (way.tag.footway !== 'sidewalk') continue;
    for (let i = 1; i < way.nd.length; i++) {
      const a = position.get(way.nd[i - 1]!),
        b = position.get(way.nd[i]!);
      const part = a && b && clipSegment(a, b, rect);
      if (part) sidewalkWayM += Math.hypot(part[1].x - part[0].x, part[1].y - part[0].y);
    }
  }
  quality.sidewalkWaysPerStreetKm = round(blockStreetM ? sidewalkWayM / blockStreetM : 0, 3);

  // Junctions: the degree of each node of the block streets; junction nodes close together are
  // one junction (`junctionMix`, TASK-569).
  const mix = junctionMix(blockStreets, position, rect);
  const ends = mix[1] + mix[3] + mix[4] + mix[5];
  const junctions = mix[3] + mix[4] + mix[5];
  scalars['junction.perKm2'] = round(junctions / km2, 2);
  scalars['junction.deadEndsPerKm2'] = round(mix[1] / km2, 2);
  scalars['junction.deadEndShare'] = round(ends ? mix[1] / ends : 0);
  scalars['junction.threeWayShare'] = round(junctions ? mix[3] / junctions : 0);
  scalars['junction.fourWayShare'] = round(junctions ? mix[4] / junctions : 0);
  scalars['junction.fivePlusShare'] = round(junctions ? mix[5] / junctions : 0);

  // Blocks: the area less the block streets, each street a 1 m wide line.
  const streetPaths = blockStreets.map((s) => s.points);
  const streetCover = streetPaths.length
    ? inflatePathsD(streetPaths, 0.5, JoinType.Round, EndType.Round, 2, PRECISION)
    : [];
  const tree = new PolyTreeD();
  booleanOpDWithPolyTree(
    ClipType.Difference,
    [rectPath],
    streetCover,
    tree,
    FillRule.NonZero,
    PRECISION,
  );
  const touchesEdge = (rings: PathsD) =>
    rings
      .flat()
      .some(
        (p) =>
          p.x - rect.minX < 1 || rect.maxX - p.x < 1 || p.y - rect.minY < 1 || rect.maxY - p.y < 1,
      );
  const blocks = polygonsOf(tree)
    .map((rings) => ({ rings, area: pathsArea(rings), interior: !touchesEdge(rings) }))
    .filter((b) => b.area >= MIN_BLOCK_M2);
  const interior = blocks.filter((b) => b.interior);
  distributions['block.areaM2'] = distribution(interior.map((b) => b.area));
  distributions['block.perimeterM'] = distribution(interior.map((b) => perimeter(b.rings[0]!)));
  distributions['block.compactness'] = distribution(
    interior.map((b) => (4 * Math.PI * b.area) / perimeter(b.rings[0]!) ** 2),
  );
  scalars['block.interiorPerKm2'] = round(interior.length / km2, 2);

  // Buildings: walled ones over 10 m² whose centroid lies in the area.
  const buildings: Building[] = [];
  let levelsKnown = 0,
    heightKnown = 0,
    roofKnown = 0;
  for (const source of polygonSources(data, (t) => !!t.building && !NOT_WALLED.has(t.building))) {
    const outers: PathsD = [],
      inners: PathsD = [];
    for (const ring of source.rings) {
      const r = ringOf(ring.ids);
      if (r) (ring.role === 'outer' ? outers : inners).push(r);
    }
    if (!outers.length) continue;
    const paths = [...outers, ...inners];
    const area =
      outers.reduce((s, r) => s + Math.abs(ringArea(r)), 0) -
      inners.reduce((s, r) => s + Math.abs(ringArea(r)), 0);
    const centroid = centroidOf(
      outers.reduce((a, b) => (Math.abs(ringArea(a)) >= Math.abs(ringArea(b)) ? a : b)),
    );
    if (area < MIN_BUILDING_M2 || !inside(centroid, rect)) continue;
    const xs = outers.flat().map((p) => p.x),
      ys = outers.flat().map((p) => p.y);
    const levels = tagNumber(source.tag['building:levels']);
    const height = tagNumber(source.tag.height);
    if (levels !== null) levelsKnown++;
    if (height !== null) heightKnown++;
    if (source.tag['roof:shape']) roofKnown++;
    buildings.push({
      tag: source.tag,
      paths,
      outers,
      area,
      centroid,
      minX: Math.min(...xs),
      minY: Math.min(...ys),
      maxX: Math.max(...xs),
      maxY: Math.max(...ys),
      storeys: levels ?? (height !== null ? Math.max(1, Math.round(height / 3)) : null),
      height: height ?? (levels !== null ? levels * 3 : null),
    });
  }
  quality.buildings = buildings.length;
  quality.levelsKnownShare = round(buildings.length ? levelsKnown / buildings.length : 0);
  quality.heightKnownShare = round(buildings.length ? heightKnown / buildings.length : 0);
  quality.roofShapeKnownShare = round(buildings.length ? roofKnown / buildings.length : 0);
  distributions['building.footprintM2'] = distribution(buildings.map((b) => b.area));
  distributions['building.shortSideM'] = distribution(
    buildings.map((b) => minRectangle(b.outers.flat())[0]),
  );
  const storeys = buildings.flatMap((b) => (b.storeys !== null ? [b.storeys] : []));
  distributions['building.storeys'] = distribution(storeys);
  scalars['building.perKm2'] = round(buildings.length / km2, 1);
  const knownArea = buildings.reduce((s, b) => s + (b.storeys !== null ? b.area : 0), 0);
  const meanStoreys = knownArea
    ? buildings.reduce((s, b) => s + (b.storeys !== null ? b.area * b.storeys : 0), 0) / knownArea
    : 0;
  scalars['building.meanStoreysByArea'] = round(meanStoreys, 2);
  const built = buildings.length
    ? booleanOpD(
        ClipType.Intersection,
        booleanOpD(
          ClipType.Union,
          buildings.flatMap((b) => b.paths),
          null,
          FillRule.EvenOdd,
          PRECISION,
        ),
        [rectPath],
        FillRule.NonZero,
        PRECISION,
      )
    : [];
  const coverage = pathsArea(built) / areaM2;
  scalars['building.groundCoverage'] = round(coverage);
  scalars['building.floorAreaRatio'] = round(coverage * meanStoreys, 3);
  scalars['building.ownCourtyardShare'] = round(
    buildings.length
      ? buildings.filter((b) => b.paths.length > b.outers.length).length / buildings.length
      : 0,
  );

  // Party walls: the length two buildings share, from the overlap of 0.3 m bands round each.
  const index = new Flatbush(Math.max(1, buildings.length));
  for (const b of buildings) index.add(b.minX - 0.5, b.minY - 0.5, b.maxX + 0.5, b.maxY + 0.5);
  if (!buildings.length) index.add(0, 0, 0, 0);
  index.finish();
  const band = buildings.map((b) =>
    inflatePathsD(b.outers, 0.3, JoinType.Miter, EndType.Polygon, 2, PRECISION),
  );
  const shared = new Float64Array(buildings.length);
  for (const [i, b] of buildings.entries())
    for (const j of index.search(b.minX - 0.5, b.minY - 0.5, b.maxX + 0.5, b.maxY + 0.5)) {
      if (j <= i || j >= buildings.length) continue;
      const overlap = booleanOpD(
        ClipType.Intersection,
        band[i]!,
        band[j]!,
        FillRule.NonZero,
        PRECISION,
      );
      if (!overlap.length) continue;
      const length = pathsArea(overlap) / 0.6;
      shared[i]! += length;
      shared[j]! += length;
    }
  scalars['building.attachedShare'] = round(
    buildings.length ? [...shared].filter((l) => l >= PARTY_WALL_M).length / buildings.length : 0,
  );
  distributions['building.partyWallShare'] = distribution(
    buildings.map((b, i) => Math.min(1, shared[i]! / perimeter(b.outers[0]!))),
  );

  // Distance from each footprint to the nearest block street's centreline.
  const segments: [Vec2, Vec2][] = [];
  for (const s of blockStreets)
    for (let i = 1; i < s.points.length; i++) segments.push([s.points[i - 1]!, s.points[i]!]);
  const segIndex = new Flatbush(Math.max(1, segments.length));
  for (const [a, b] of segments)
    segIndex.add(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y));
  if (!segments.length) segIndex.add(0, 0, 0, 0);
  segIndex.finish();
  const front: number[] = [];
  for (const b of buildings) {
    let best = Infinity;
    const near = segIndex.search(
      b.minX - FRONT_SEARCH_M,
      b.minY - FRONT_SEARCH_M,
      b.maxX + FRONT_SEARCH_M,
      b.maxY + FRONT_SEARCH_M,
    );
    for (const k of near) {
      if (k >= segments.length) continue;
      const [a, c] = segments[k]!;
      for (const ring of b.outers)
        for (let i = 0; i < ring.length; i++) {
          const p = ring[i]!,
            q = ring[(i + 1) % ring.length]!;
          best = Math.min(
            best,
            segmentDistance(p, a, c),
            segmentDistance(q, a, c),
            segmentDistance(a, p, q),
            segmentDistance(c, p, q),
          );
        }
    }
    if (best <= FRONT_SEARCH_M) front.push(best);
  }
  distributions['building.streetDistanceM'] = distribution(front);
  scalars['building.within60mShare'] = round(
    buildings.length ? front.length / buildings.length : 0,
  );

  // Per block: coverage, courtyards and plots.
  const blockIndex = new Flatbush(Math.max(1, blocks.length));
  for (const b of blocks) {
    const xs = b.rings[0]!.map((p) => p.x),
      ys = b.rings[0]!.map((p) => p.y);
    blockIndex.add(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys));
  }
  if (!blocks.length) blockIndex.add(0, 0, 0, 0);
  blockIndex.finish();
  const inBlock: number[][] = blocks.map(() => []);
  for (const [i, b] of buildings.entries()) {
    for (const k of blockIndex.search(b.centroid.x, b.centroid.y, b.centroid.x, b.centroid.y)) {
      if (k >= blocks.length) continue;
      if (pointInRings(b.centroid, blocks[k]!.rings)) {
        inBlock[k]!.push(i);
        break;
      }
    }
  }
  const blockCoverage: number[] = [];
  let courtyardBlocks = 0,
    builtBlocks = 0;
  const courtyardShares: number[] = [];
  const plotArea: number[] = [],
    plotFrontage: number[] = [],
    plotDepth: number[] = [],
    plotCoverage: number[] = [];
  let plots = 0,
    interiorPlots = 0;
  // The block's street edge: its rings less the area's own edge.
  const streetEdge = (p: Vec2, q: Vec2) => {
    const m = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
    return !(
      m.x - rect.minX < FRONT_TOLERANCE_M ||
      rect.maxX - m.x < FRONT_TOLERANCE_M ||
      m.y - rect.minY < FRONT_TOLERANCE_M ||
      rect.maxY - m.y < FRONT_TOLERANCE_M
    );
  };
  for (const [k, block] of blocks.entries()) {
    const members = inBlock[k]!;
    if (block.interior) blockMeasures(block, members);
    plotMeasures(block, members);
  }
  function blockMeasures(block: (typeof blocks)[number], members: number[]) {
    const union = members.length
      ? booleanOpD(
          ClipType.Intersection,
          booleanOpD(
            ClipType.Union,
            members.flatMap((i) => buildings[i]!.paths),
            null,
            FillRule.EvenOdd,
            PRECISION,
          ),
          block.rings,
          FillRule.EvenOdd,
          PRECISION,
        )
      : [];
    blockCoverage.push(pathsArea(union) / block.area);
    if (!members.length) return;
    builtBlocks++;
    // Courtyards: holes in the union of the block's buildings.
    const tree = new PolyTreeD();
    booleanOpDWithPolyTree(
      ClipType.Union,
      members.flatMap((i) => buildings[i]!.outers),
      null,
      tree,
      FillRule.NonZero,
      PRECISION,
    );
    let courtyard = 0;
    for (const rings of polygonsOf(tree))
      for (const hole of rings.slice(1)) {
        const a = Math.abs(ringArea(hole));
        if (a >= MIN_COURTYARD_M2) courtyard += a;
      }
    if (courtyard > 0) courtyardBlocks++;
    courtyardShares.push(courtyard / block.area);
  }
  // Plots in every block, interior or not, but none cut by the area's edge: a large-grain area
  // (a superblock, an estate) may have no interior block at all.
  function plotMeasures(block: (typeof blocks)[number], members: number[]) {
    if (!members.length) return;
    const seeds = members.filter(
      (i) =>
        buildings[i]!.area >= MIN_PLOT_SEED_M2 && !OUTBUILDINGS.has(buildings[i]!.tag.building!),
    );
    const cells = tessellate(
      block.rings,
      seeds.map((i) => buildings[i]!.outers),
    );
    const edges: [Vec2, Vec2][] = [];
    for (const ring of block.rings)
      for (let i = 0; i < ring.length; i++) {
        const p = ring[i]!,
          q = ring[(i + 1) % ring.length]!;
        if (streetEdge(p, q)) edges.push([p, q]);
      }
    for (const [n, cell] of cells.entries()) {
      const area = pathsArea(cell);
      if (area < 1 || touchesEdge(cell)) continue;
      plots++;
      let frontage = 0;
      for (const ring of cell)
        for (let i = 0; i < ring.length; i++) {
          const p = ring[i]!,
            q = ring[(i + 1) % ring.length]!;
          const on = (v: Vec2) =>
            edges.some(([a, b]) => segmentDistance(v, a, b) <= FRONT_TOLERANCE_M);
          if (on(p) && on(q) && on({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }))
            frontage += Math.hypot(q.x - p.x, q.y - p.y);
        }
      plotArea.push(area);
      plotCoverage.push(Math.min(1, buildings[seeds[n]!]!.area / area));
      if (frontage >= 3) {
        plotFrontage.push(frontage);
        plotDepth.push(area / frontage);
      } else interiorPlots++;
    }
  }
  distributions['block.coverage'] = distribution(blockCoverage);
  distributions['block.courtyardShare'] = distribution(courtyardShares);
  scalars['block.courtyardBlockShare'] = round(builtBlocks ? courtyardBlocks / builtBlocks : 0);
  scalars['block.emptyShare'] = round(
    interior.length ? (interior.length - builtBlocks) / interior.length : 0,
  );
  distributions['plot.areaM2'] = distribution(plotArea);
  distributions['plot.frontageM'] = distribution(plotFrontage);
  distributions['plot.depthM'] = distribution(plotDepth);
  distributions['plot.coverage'] = distribution(plotCoverage);
  scalars['plot.perKm2'] = round(plots / km2, 1);
  scalars['plot.noFrontageShare'] = round(plots ? interiorPlots / plots : 0);

  // Parking: lots by form (area share of the study area), and garages.
  const parkingForms = {
    surface: [] as PathsD,
    multiStorey: [] as PathsD,
    underground: [] as PathsD,
    garages: [] as PathsD,
    streetSide: [] as PathsD,
  };
  for (const source of polygonSources(
    data,
    (t) =>
      t.amenity === 'parking' ||
      t.building === 'garage' ||
      t.building === 'garages' ||
      t.building === 'parking',
  )) {
    const rings = source.rings.flatMap((r) => {
      const ring = ringOf(r.ids);
      return ring ? [ring] : [];
    });
    if (!rings.length) continue;
    const t = source.tag;
    const form =
      t.building === 'garage' || t.building === 'garages' || t.parking === 'garage_boxes'
        ? 'garages'
        : t.building === 'parking' || t.parking === 'multi-storey' || t.parking === 'rooftop'
          ? 'multiStorey'
          : t.parking === 'underground'
            ? 'underground'
            : /^(street_side|lane|layby|on_kerb|half_on_kerb)$/.test(t.parking ?? '')
              ? 'streetSide'
              : 'surface';
    parkingForms[form].push(...rings);
  }
  let parkingTotal = 0;
  const parkingArea: Record<string, number> = {};
  for (const [form, rings] of Object.entries(parkingForms)) {
    const a = rings.length
      ? pathsArea(
          booleanOpD(
            ClipType.Intersection,
            booleanOpD(ClipType.Union, rings, null, FillRule.NonZero, PRECISION),
            [rectPath],
            FillRule.NonZero,
            PRECISION,
          ),
        )
      : 0;
    parkingArea[form] = a;
    parkingTotal += a;
  }
  scalars['parking.areaShare'] = round(parkingTotal / areaM2);
  for (const [form, a] of Object.entries(parkingArea))
    scalars[`parking.${form}.share`] = round(parkingTotal ? a / parkingTotal : 0);
  scalars['parking.surfaceAreaShare'] = round(parkingArea.surface! / areaM2);

  // Trees and green.
  let trees = 0;
  for (const n of data.node)
    if (n.tag.natural === 'tree' && inside(position.get(n.id)!, rect)) trees++;
  let treeRowM = 0;
  for (const way of data.way) {
    if (way.tag.natural !== 'tree_row') continue;
    for (let i = 1; i < way.nd.length; i++) {
      const a = position.get(way.nd[i - 1]!),
        b = position.get(way.nd[i]!);
      const part = a && b && clipSegment(a, b, rect);
      if (part) treeRowM += Math.hypot(part[1].x - part[0].x, part[1].y - part[0].y);
    }
  }
  scalars['tree.perKm2'] = round(trees / km2, 1);
  scalars['tree.perStreetKm'] = round(blockStreetM ? trees / (blockStreetM / 1000) : 0, 1);
  scalars['tree.rowKmPerKm2'] = round(treeRowM / 1000 / km2, 3);
  const greenRings: PathsD = [];
  for (const source of polygonSources(data, (t) => GREEN.some(([k, re]) => re.test(t[k] ?? ''))))
    for (const r of source.rings) {
      const ring = ringOf(r.ids);
      if (ring && r.role === 'outer') greenRings.push(ring);
    }
  const green = greenRings.length
    ? pathsArea(
        booleanOpD(
          ClipType.Intersection,
          booleanOpD(ClipType.Union, greenRings, null, FillRule.NonZero, PRECISION),
          [rectPath],
          FillRule.NonZero,
          PRECISION,
        ),
      )
    : 0;
  scalars['green.areaShare'] = round(green / areaM2);
  quality.trees = trees;
  quality.parkingAreas = Object.values(parkingForms).reduce((s, r) => s + r.length, 0);

  return {
    version: FINGERPRINT_VERSION,
    areaKm2: round(km2, 4),
    scalars,
    distributions,
    quality,
  };
}

function pointInRings(p: Vec2, rings: PathsD): boolean {
  let inside = false;
  for (const ring of rings)
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[i]!,
        b = ring[j]!;
      if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x)
        inside = !inside;
    }
  return inside;
}
