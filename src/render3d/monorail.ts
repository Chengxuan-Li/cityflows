import Flatbush from 'flatbush';
import {
  BufferGeometry,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  Mesh,
  MeshLambertMaterial,
  ShapeUtils,
  Vector2,
} from 'three';
import {
  distance,
  nearestOnPolyline,
  polylineCrossings,
  preparePolygon,
  segmentDistance,
} from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { CompiledCity } from '../network';
import { railGrade, railHeightAt, type RailHeights } from '../network/rail';
import { monorailDeckM } from '../render/monorail';
import type { CityGeometry } from '../render/types';
import type { ContextFeature } from '../schema';
import { Floats } from './buffers';
import { roadSurfaceAt, type cityHeights } from './heights';
import { buildingHeights } from './roofs';

type Heights = ReturnType<typeof cityHeights>;
type Line = Extract<ContextFeature, { kind: 'line' }>;
type Area = Extract<ContextFeature, { kind: 'area' }>;

/** A rubber-tyred people mover's guideway (the Frankfurt Airport SkyLine): a flat concrete deck
 * with a centre guide rail and side upstands, on a box girder and piers. Metres. */
export const guideway = {
  deckWidthM: monorailDeckM,
  slabM: 0.35,
  girderWidthM: 2.4,
  girderM: 1.3,
  /** Side upstands: height over the running surface, and width. */
  wallM: 0.6,
  wallWidthM: 0.2,
  guideWidthM: 0.2,
  guideM: 0.25,
  /** A bridge's running surface over the ground per `layer` (at least one): 12 m for the
   * SkyLine's layer 2, its stations' floor in the terminals. */
  layerM: 6,
  /** At grade: the running surface over the ground. */
  groundM: 0.5,
  maxGrade: 0.06,
  /** Headroom over a road (rail's) and over a track with its overhead line. */
  clearanceM: railGrade.roadClearanceM,
  trackClearanceM: railGrade.trackClearanceM,
  stepM: 5,
  /** Line ends this close to another line join it. */
  joinM: 0.3,
  /** Under this much room beneath the girder the deck stands on walls to the ground, not piers. */
  lowM: 2.5,
  /** The ground under an elevated deck is averaged this far each way along it. */
  groundSpanM: 25,
  pierSpacingM: 25,
  /** A pier moves at most this far along the deck to clear a road, a track bed or a building. */
  pierSlideM: 8,
  /** Piers of two decks this close share one column with a cap beam under both. */
  pierMergeM: 6,
  /** An octagonal column's width, a cap beam's depth and a lone pier's cap length. */
  pierM: 1.4,
  capM: 1,
  capLengthM: 2.6,
  /** Two decks whose running surfaces are this close in height meet at a switch: the later is
   * dropped a little under the first and loses its upstands there. */
  switchM: 1.5,
  switchDropM: 0.05,
  colours: { concrete: 0xc8c5bb, pier: 0x95a29c, guide: 0x6b6f6c },
};

export interface GuidewaySample {
  p: Vec2;
  /** Distance along the line. */
  s: number;
  /** The ground at the sample. */
  ground: number;
  /** The running surface (3D height). */
  z: number;
  /** Inside a building that reaches the deck: not drawn, no pier. */
  hidden: boolean;
  /** Over another deck at a switch: no upstands. */
  merged: boolean;
}

export interface GuidewayProfile {
  line: Line;
  widthM: number;
  samples: GuidewaySample[];
}

/** Points every `stepM` along `line` and at each vertex. */
function sampleLine(line: readonly Vec2[], step: number) {
  const out: { p: Vec2; s: number }[] = [];
  let s = 0;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1]!,
      b = line[i]!;
    const length = distance(a, b);
    if (length === 0) continue;
    const n = Math.max(1, Math.ceil(length / step));
    for (let k = 0; k < n; k++)
      out.push({
        p: { x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n },
        s: s + (length * k) / n,
      });
    s += length;
  }
  if (out.length) out.push({ p: line.at(-1)!, s });
  return out;
}

/** Multi-source shortest paths from `init` (Infinity: no source): the lowest of every source's
 * value plus the path's cost. */
function lowest(init: Float64Array, adjacency: readonly (readonly [number, number])[][]) {
  const h = Float64Array.from(init);
  const heap: [number, number][] = [];
  const push = (key: number, node: number) => {
    let i = heap.push([key, node]) - 1;
    while (i > 0 && heap[(i - 1) >> 1]![0] > key) {
      heap[i] = heap[(i - 1) >> 1]!;
      i = (i - 1) >> 1;
    }
    heap[i] = [key, node];
  };
  const pop = () => {
    const top = heap[0]!,
      last = heap.pop()!;
    if (heap.length) {
      let i = 0;
      for (;;) {
        const l = 2 * i + 1,
          r = l + 1;
        let m = i;
        const key = (j: number) => (j === i ? last[0] : heap[j]![0]);
        if (l < heap.length && heap[l]![0] < key(m)) m = l;
        if (r < heap.length && heap[r]![0] < key(m)) m = r;
        if (m === i) break;
        heap[i] = heap[m]!;
        i = m;
      }
      heap[i] = last;
    }
    return top;
  };
  h.forEach((v, i) => Number.isFinite(v) && push(v, i));
  while (heap.length) {
    const [key, node] = pop();
    if (key > h[node]!) continue;
    for (const [to, cost] of adjacency[node]!) {
      const v = key + cost;
      if (v < h[to]!) {
        h[to] = v;
        push(v, to);
      }
    }
  }
  return h;
}

const closed = (ring: readonly Vec2[]) =>
  ring.length && (ring[0]!.x !== ring.at(-1)!.x || ring[0]!.y !== ring.at(-1)!.y)
    ? [...ring, ring[0]!]
    : ring;

function boxOf(points: readonly Vec2[], margin = 0) {
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (const p of points) {
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x);
    y1 = Math.max(y1, p.y);
  }
  return [x0 - margin, y0 - margin, x1 + margin, y1 + margin] as const;
}

/** Polygons in a box index, each with a point test prepared on first use. */
function polygonIndex<T>(items: readonly T[], ring: (item: T) => readonly Vec2[]) {
  const rings = items.map((item) => closed(ring(item)));
  const tests: ((p: Vec2) => boolean)[] = [];
  const index = new Flatbush(Math.max(1, rings.length));
  for (const r of rings) index.add(...boxOf(r));
  if (!rings.length) index.add(0, 0, 0, 0);
  index.finish();
  return {
    rings,
    index,
    /** The items whose polygon holds `p`. */
    at(p: Vec2): T[] {
      return index.search(p.x, p.y, p.x, p.y).flatMap((i) => {
        if (!rings[i]) return [];
        return (tests[i] ??= preparePolygon(rings[i]))(p) ? [items[i]!] : [];
      });
    },
  };
}

const buildingsOf = (source: CityGeometry) =>
  (source.context?.features ?? []).filter(
    (f): f is Area => f.kind === 'area' && f.class === 'building' && f.sub !== 'roof',
  );

/** The bottom of the girder under the running surface. */
const undersideM = guideway.slabM + guideway.girderM;

/**
 * Each monorail line's running surface, sampled every `stepM` and at its vertices. A line's level
 * is `groundM` at grade, else `layerM` a layer (at least one); a bridge rises to clear each road at
 * a lower layer it crosses by `clearanceM` and each track by `trackClearanceM` under its girder.
 * Over the joined lines the heights then keep to `maxGrade`: the lowest level reached at that
 * grade (a bridge descends to meet a line at grade; one that ends in a facade or at the map's edge
 * keeps its level), and at least the highest clearance reached at it. The deck is measured from
 * the ground averaged over `groundSpanM` each way, so it does not follow the ground's bumps.
 */
export function monorailProfiles(
  city: CompiledCity,
  source: CityGeometry,
  heights: Heights,
  rail?: RailHeights,
): GuidewayProfile[] {
  const g = guideway;
  const lines = (source.context?.features ?? []).filter(
    (f): f is Line => f.kind === 'line' && f.class === 'monorail' && f.line.length >= 2,
  );
  const sampled = lines.map((line) => sampleLine(line.line, g.stepM));
  const offsets: number[] = [];
  let count = 0;
  for (const samples of sampled) {
    offsets.push(count);
    count += samples.length;
  }
  const adjacency: [number, number][][] = Array.from({ length: count }, () => []);
  const link = (a: number, b: number, length: number) => {
    adjacency[a]!.push([b, length * g.maxGrade]);
    adjacency[b]!.push([a, length * g.maxGrade]);
  };
  sampled.forEach((samples, k) => {
    for (let i = 1; i < samples.length; i++)
      link(offsets[k]! + i - 1, offsets[k]! + i, samples[i]!.s - samples[i - 1]!.s);
  });
  // An end on another line (a shared node, an end or a switch) joins it at its nearest samples.
  const lineIndex = new Flatbush(Math.max(1, lines.length));
  for (const line of lines) lineIndex.add(...boxOf(line.line, g.joinM));
  if (!lines.length) lineIndex.add(0, 0, 0, 0);
  lineIndex.finish();
  sampled.forEach((samples, k) => {
    for (const end of [0, samples.length - 1]) {
      const p = samples[end]!.p;
      for (const j of lineIndex.search(p.x, p.y, p.x, p.y)) {
        if (j === k || !lines[j]) continue;
        const near = nearestOnPolyline(lines[j].line, p);
        if (near.away > g.joinM) continue;
        const other = sampled[j]!;
        let i = other.findIndex((q) => q.s >= near.along);
        if (i < 0) i = other.length - 1;
        for (const n of new Set([Math.max(0, i - 1), i]))
          link(offsets[k]! + end, offsets[j]! + n, Math.abs(other[n]!.s - near.along));
      }
    }
  });

  const levels = new Float64Array(count),
    own = new Float64Array(count),
    needs = new Float64Array(count).fill(Infinity);
  const buildings = polygonIndex(buildingsOf(source), (b) => b.rings[0]!);
  /** Whether a building at `p` reaches a deck running `z` over the ground there. */
  const inBuilding = (p: Vec2, z: number) =>
    buildings.at(p).some((f) => buildingHeights(f).topM > z - undersideM + 0.5);
  const layerOf = (line: Line) => (line.bridge ? Math.max(1, line.layer ?? 1) : 0);
  const roads = city.roads.filter((r) => r.surface.length >= 3);
  const roadIndex = new Flatbush(Math.max(1, roads.length));
  for (const road of roads) roadIndex.add(...boxOf(road.surface));
  if (!roads.length) roadIndex.add(0, 0, 0, 0);
  roadIndex.finish();
  const tracks = (city.rail?.tracks ?? []).filter((t) => !t.tunnel && !t.covered);
  const trackIndex = new Flatbush(Math.max(1, tracks.length));
  for (const t of tracks) trackIndex.add(...boxOf(t.line));
  if (!tracks.length) trackIndex.add(0, 0, 0, 0);
  trackIndex.finish();
  lines.forEach((line, k) => {
    const layer = layerOf(line);
    const samples = sampled[k]!;
    const base = offsets[k]!;
    // A deck inside a building (a station hall, a piece at its floor between two passages) sets
    // no level: it takes its neighbours'.
    for (let i = 0; i < samples.length; i++) {
      const level = layer ? g.layerM * layer : g.groundM;
      own[base + i] = level;
      levels[base + i] = inBuilding(samples[i]!.p, level) ? Infinity : level;
    }
    if (!layer) return;
    /** The running surface `top` at least, from `from` to `to` along the line. */
    const need = (from: number, to: number, top: number) => {
      for (let i = 0; i < samples.length; i++)
        if (samples[i]!.s >= from && samples[i]!.s <= to)
          needs[base + i] = -Math.max(-needs[base + i]!, top);
    };
    const reach = line.widthM ?? g.deckWidthM;
    const [x0, y0, x1, y1] = boxOf(line.line);
    for (const r of roadIndex.search(x0, y0, x1, y1)) {
      const road = roads[r];
      if (!road || road.grade >= layer) continue;
      const crossings = polylineCrossings(line.line, closed(road.surface));
      if (!crossings.length) continue;
      const along = crossings.map((c) => c.alongA);
      const surface = Math.max(
        ...crossings.map((c) => roadSurfaceAt(road, heights.roads[road.idx]!, c.point)),
      );
      need(
        Math.min(...along) - reach,
        Math.max(...along) + reach,
        surface + g.clearanceM + undersideM,
      );
    }
    if (rail)
      for (const t of trackIndex.search(x0, y0, x1, y1)) {
        const track = tracks[t];
        if (!track || track.layer >= layer) continue;
        for (const c of polylineCrossings(line.line, track.line))
          need(
            c.alongA - reach - railGrade.sharedBedM,
            c.alongA + reach + railGrade.sharedBedM,
            railHeightAt(rail, track, c.alongB) + g.trackClearanceM + undersideM,
          );
      }
  });
  // Lines wholly inside buildings with no other line joined keep their own level.
  const low = lowest(levels, adjacency).map((h, i) => (h === Infinity ? own[i]! : h));
  const high = lowest(needs, adjacency);

  // The ground under each sample, and under an elevated deck its average along the line.
  const profiles = lines.map((line, k): GuidewayProfile => {
    const samples = sampled[k]!;
    const ground = samples.map(({ p }) => heights.terrain.groundAt(p.x, p.y));
    let a = 0,
      b = 0,
      sum = 0;
    return {
      line,
      widthM: line.widthM ?? g.deckWidthM,
      samples: samples.map(({ p, s }, i) => {
        while (b < samples.length && samples[b]!.s <= s + g.groundSpanM) sum += ground[b++]!;
        while (samples[a]!.s < s - g.groundSpanM) sum -= ground[a++]!;
        const h = Math.max(low[offsets[k]! + i]!, -high[offsets[k]! + i]!);
        // From the ground itself at grade to the average where the deck is up on piers.
        const t = Math.min(1, Math.max(0, (h - g.groundM) / (undersideM + g.lowM)));
        const z = ground[i]! + t * (sum / (b - a) - ground[i]!) + h;
        const hidden = inBuilding(p, z - ground[i]!);
        return { p, s, ground: ground[i]!, z, hidden, merged: false };
      }),
    };
  });
  markSwitches(profiles);
  return profiles;
}

/** Where a later line's deck lies over an earlier one's (a crossover leaving a track, a yard's
 * fan), it is the switch: the later line drops `switchDropM` under the first and has no upstands
 * there. Lines in service (yard, crossover, siding) are later than running lines. */
function markSwitches(profiles: GuidewayProfile[]) {
  const g = guideway;
  const order = profiles
    .map((profile, i) => ({ profile, i }))
    .sort((a, b) => Number(!!a.profile.line.sub) - Number(!!b.profile.line.sub) || a.i - b.i)
    .map(({ profile }) => profile);
  const index = new Flatbush(Math.max(1, order.length));
  for (const p of order) index.add(...boxOf(p.line.line, g.deckWidthM));
  if (!order.length) index.add(0, 0, 0, 0);
  index.finish();
  order.forEach((profile, k) => {
    let merged = false;
    for (const sample of profile.samples) {
      for (const j of index.search(sample.p.x, sample.p.y, sample.p.x, sample.p.y)) {
        if (j >= k) continue;
        const other = order[j]!;
        const near = nearestOnPolyline(other.line.line, sample.p);
        const length = other.samples.at(-1)!.s;
        if (near.away >= (profile.widthM + other.widthM) / 2 || near.along < 1) continue;
        if (near.along > length - 1) continue;
        const i = Math.min(
          other.samples.length - 1,
          other.samples.findIndex((q) => q.s >= near.along),
        );
        if (Math.abs(other.samples[i]!.z - sample.z) > g.switchM) continue;
        sample.merged = merged = true;
      }
    }
    if (merged) for (const sample of profile.samples) sample.z -= g.switchDropM;
  });
}

export interface GuidewayPier {
  p: Vec2;
  /** The foot (`foundationAt`) and the top of the cap beam, under the girder. */
  base: number;
  top: number;
  /** The cap beam's axis, across the deck or decks it carries. */
  cap: [Vec2, Vec2];
  /** Carries two decks. */
  shared: boolean;
}

/**
 * Piers under the elevated decks: every `pierSpacingM` along each run with `lowM` or more under
 * the girder, each moved up to `pierSlideM` along the deck to clear road and junction surfaces,
 * track beds and buildings, and left out where no spot is clear. Piers of two decks within
 * `pierMergeM` of each other share one column between them, under a cap beam across both.
 */
export function monorailPiers(
  profiles: readonly GuidewayProfile[],
  city: CompiledCity,
  source: CityGeometry,
  heights: Heights,
): GuidewayPier[] {
  const g = guideway;
  const surfaces = polygonIndex(
    [
      ...city.roads.filter((r) => r.surface.length >= 3).map((r) => r.surface),
      ...city.nodes.filter((n) => n.outline.length >= 3).map((n) => n.outline),
      ...buildingsOf(source).map((b) => b.rings[0]!),
    ],
    (ring) => ring,
  );
  const tracks = (city.rail?.tracks ?? []).filter((t) => !t.tunnel);
  const segments = tracks.flatMap((t) => t.line.slice(1).map((b, i) => [t.line[i]!, b] as const));
  const bedM = railGrade.sharedBedM / 2 + 1;
  const segmentIndex = new Flatbush(Math.max(1, segments.length));
  for (const s of segments) segmentIndex.add(...boxOf(s, bedM));
  if (!segments.length) segmentIndex.add(0, 0, 0, 0);
  segmentIndex.finish();
  const r = g.pierM / 2 + 0.3;
  const clear = (q: Vec2) =>
    [
      q,
      { x: q.x + r, y: q.y },
      { x: q.x - r, y: q.y },
      { x: q.x, y: q.y + r },
      { x: q.x, y: q.y - r },
    ].every((c) => !surfaces.at(c).length) &&
    !segmentIndex
      .search(q.x, q.y, q.x, q.y)
      .some((i) => segments[i] && segmentDistance(q, segments[i][0], segments[i][1]) < bedM);

  interface Candidate {
    p: Vec2;
    /** The girder's underside, and the unit direction along the deck. */
    under: number;
    dir: Vec2;
    line: number;
  }
  const candidates: Candidate[] = [];
  profiles.forEach((profile, k) => {
    const samples = profile.samples;
    const up = samples.map((q) => !q.hidden && q.z - undersideM - q.ground >= g.lowM);
    for (let i = 0; i < samples.length;) {
      if (!up[i]) {
        i++;
        continue;
      }
      let j = i;
      while (j + 1 < samples.length && up[j + 1]) j++;
      const from = samples[i]!.s,
        to = samples[j]!.s;
      const n = Math.floor((to - from) / g.pierSpacingM);
      const first = from + (to - from - n * g.pierSpacingM) / 2;
      for (let m = 0; m <= n; m++) {
        const target = first + m * g.pierSpacingM;
        for (const slide of [
          0,
          ...Array.from(
            { length: 2 * g.pierSlideM },
            (_, t) => (t % 2 ? -1 : 1) * Math.ceil((t + 1) / 2),
          ),
        ]) {
          const s = target + slide;
          if (s < from || s > to) continue;
          const at = poseAt(samples, s);
          if (!clear(at.p)) continue;
          candidates.push({ p: at.p, under: at.z - undersideM, dir: at.dir, line: k });
          break;
        }
      }
      i = j + 1;
    }
  });
  const index = new Flatbush(Math.max(1, candidates.length));
  for (const c of candidates) index.add(c.p.x, c.p.y, c.p.x, c.p.y);
  if (!candidates.length) index.add(0, 0, 0, 0);
  index.finish();
  const used = new Set<number>();
  const piers: GuidewayPier[] = [];
  const across = (c: Candidate, half: number): [Vec2, Vec2] => [
    { x: c.p.x - c.dir.y * half, y: c.p.y + c.dir.x * half },
    { x: c.p.x + c.dir.y * half, y: c.p.y - c.dir.x * half },
  ];
  candidates.forEach((c, i) => {
    if (used.has(i)) return;
    used.add(i);
    const m = g.pierMergeM;
    const partner = index
      .search(c.p.x - m, c.p.y - m, c.p.x + m, c.p.y + m)
      .filter((j) => {
        const o = candidates[j];
        return (
          o &&
          !used.has(j) &&
          o.line !== c.line &&
          distance(o.p, c.p) <= m &&
          Math.abs(o.under - c.under) < 0.5 &&
          clear({ x: (o.p.x + c.p.x) / 2, y: (o.p.y + c.p.y) / 2 })
        );
      })
      .sort((a, b) => distance(candidates[a]!.p, c.p) - distance(candidates[b]!.p, c.p))[0];
    if (partner === undefined) {
      piers.push({
        p: c.p,
        base: heights.foundationAt(c.p.x, c.p.y),
        top: c.under,
        cap: across(c, g.capLengthM / 2),
        shared: false,
      });
      return;
    }
    used.add(partner);
    const o = candidates[partner]!;
    const p = { x: (o.p.x + c.p.x) / 2, y: (o.p.y + c.p.y) / 2 };
    const gap = distance(o.p, c.p);
    const u = { x: (o.p.x - c.p.x) / gap, y: (o.p.y - c.p.y) / gap };
    const half = gap / 2 + g.capLengthM / 2;
    piers.push({
      p,
      base: heights.foundationAt(p.x, p.y),
      top: Math.min(o.under, c.under),
      cap: [
        { x: p.x - u.x * half, y: p.y - u.y * half },
        { x: p.x + u.x * half, y: p.y + u.y * half },
      ],
      shared: true,
    });
  });
  return piers;
}

/** The point, running surface and direction at `s` along a profile's samples. */
function poseAt(samples: readonly GuidewaySample[], s: number) {
  let i = samples.findIndex((q) => q.s >= s);
  if (i <= 0) i = 1;
  const a = samples[i - 1]!,
    b = samples[i]!;
  const t = b.s > a.s ? Math.min(1, Math.max(0, (s - a.s) / (b.s - a.s))) : 0;
  const length = distance(a.p, b.p) || 1;
  return {
    p: { x: a.p.x + (b.p.x - a.p.x) * t, y: a.p.y + (b.p.y - a.p.y) * t },
    z: a.z + (b.z - a.z) * t,
    dir: { x: (b.p.x - a.p.x) / length, y: (b.p.y - a.p.y) / length },
  };
}

/** Triangles with flat normals, added as quads and polygons. */
class Solid {
  readonly positions = new Floats();
  quad(a: number[], b: number[], c: number[], d: number[]) {
    this.positions.push(...a, ...b, ...c, ...a, ...c, ...d);
  }
  /** A flat polygon, its corners in 3D and in its own plane. */
  polygon(points: number[][], plane: [number, number][]) {
    const contour = plane.map(([u, v]) => new Vector2(u, v));
    for (const [a, b, c] of ShapeUtils.triangulateShape(contour, []))
      this.positions.push(...points[a!]!, ...points[b!]!, ...points[c!]!);
  }
  mesh(color: number) {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(this.positions.array(), 3));
    geometry.computeVertexNormals();
    const mesh = new Mesh(geometry, new MeshLambertMaterial({ color, side: DoubleSide }));
    mesh.castShadow = mesh.receiveShadow = true;
    return mesh;
  }
}

/**
 * The cross-section at a sample, as (across, up from the running surface) pairs around the
 * outline: the upstands and the running surface between them, the slab and the girder under it.
 * Where there is less than `lowM` under the girder (ramps, at grade) the slab's sides go down into
 * the ground and the girder folds into them; the outline keeps its 12 corners so that the two
 * shapes join.
 */
function section(sample: GuidewaySample, widthM: number): [number, number][] {
  const g = guideway;
  const w = widthM / 2,
    inner = w - g.wallWidthM,
    girder = g.girderWidthM / 2;
  const wall = sample.merged ? 0 : g.wallM;
  const bottom = sample.ground - 0.3 - sample.z;
  const low = sample.z - undersideM - sample.ground < g.lowM;
  const top: [number, number][] = [
    [-w, wall],
    [-inner, wall],
    [-inner, 0],
    [inner, 0],
    [inner, wall],
    [w, wall],
  ];
  return low
    ? [...top, [w, bottom], [w, bottom], [w, bottom], [-w, bottom], [-w, bottom], [-w, bottom]]
    : [
        ...top,
        [w, -g.slabM],
        [girder, -g.slabM],
        [girder, -undersideM],
        [-girder, -undersideM],
        [-girder, -g.slabM],
        [-w, -g.slabM],
      ];
}

/** The guide rail's section: its sides and top. */
const guideRail: [number, number][] = [
  [-guideway.guideWidthM / 2, 0],
  [-guideway.guideWidthM / 2, guideway.guideM],
  [guideway.guideWidthM / 2, guideway.guideM],
  [guideway.guideWidthM / 2, 0],
];

export interface MonorailCounts {
  lines: number;
  /** Drawn deck length, and of it up on piers (`lowM` or more under the girder). */
  deckM: number;
  elevatedM: number;
  /** Deck length left out inside buildings. */
  hiddenM: number;
  piers: number;
  sharedPiers: number;
  /** The steepest drawn grade. */
  maxGrade: number;
}

/**
 * The guideways (`monorail` context lines): the deck's cross-section swept along each profile,
 * a guide rail on it, closed at the ends of each drawn run, and the piers with their caps. A
 * function of the city in a box, its heights and the rail's, so a tile can build its own.
 * Undefined where the city has no monorail line.
 */
export function buildMonorail(
  city: CompiledCity,
  source: CityGeometry,
  heights: Heights,
  rail?: RailHeights,
) {
  if (!source.context?.features.some((f) => f.kind === 'line' && f.class === 'monorail'))
    return undefined;
  const g = guideway;
  const profiles = monorailProfiles(city, source, heights, rail);
  const piers = monorailPiers(profiles, city, source, heights);
  const concrete = new Solid(),
    guide = new Solid(),
    supports = new Solid();
  const counts: MonorailCounts = {
    lines: profiles.length,
    deckM: 0,
    elevatedM: 0,
    hiddenM: 0,
    piers: piers.length,
    sharedPiers: piers.filter((p) => p.shared).length,
    maxGrade: 0,
  };
  for (const profile of profiles) {
    const samples = profile.samples;
    // The left of the deck at each sample: the mitre of its two segments' normals.
    const normals = samples.map((_, i) => {
      const a = samples[Math.max(0, i - 1)]!.p,
        b = samples[i]!.p,
        c = samples[Math.min(samples.length - 1, i + 1)]!.p;
      const n = (p: Vec2, q: Vec2) => {
        const length = distance(p, q);
        return length ? { x: (q.y - p.y) / length, y: -(q.x - p.x) / length } : undefined;
      };
      const n1 = n(a, b) ?? n(b, c) ?? { x: 0, y: 1 },
        n2 = n(b, c) ?? n1;
      const m = { x: n1.x + n2.x, y: n1.y + n2.y };
      const length = Math.hypot(m.x, m.y) || 1;
      // Scaled so that the deck keeps its width round a bend, at most twice.
      const scale = 1 / Math.max(0.5, (m.x * n1.x + m.y * n1.y) / length) / length;
      return { x: m.x * scale, y: m.y * scale };
    });
    const point = (i: number, [u, v]: [number, number]) => {
      const q = samples[i]!,
        n = normals[i]!;
      return [q.p.x + n.x * u, q.z + v, q.p.y + n.y * u];
    };
    const sections = samples.map((q) => section(q, profile.widthM));
    const cap = (i: number, outline: [number, number][]) =>
      concrete.polygon(
        outline.map((c) => point(i, c)),
        outline,
      );
    for (let i = 1; i < samples.length; i++) {
      const a = samples[i - 1]!,
        b = samples[i]!;
      const length = b.s - a.s;
      // A deck runs on to the first sample inside a building, so it meets the facade.
      if (a.hidden && b.hidden) {
        counts.hiddenM += length;
        continue;
      }
      counts.deckM += length;
      if (a.z - undersideM - a.ground >= g.lowM) counts.elevatedM += length;
      if (length > 0.5) counts.maxGrade = Math.max(counts.maxGrade, Math.abs(b.z - a.z) / length);
      const [sa, sb] = [sections[i - 1]!, sections[i]!];
      for (let k = 0; k < sa.length; k++) {
        const k2 = (k + 1) % sa.length;
        concrete.quad(
          point(i - 1, sa[k]!),
          point(i, sb[k]!),
          point(i, sb[k2]!),
          point(i - 1, sa[k2]!),
        );
      }
      for (let k = 0; k < guideRail.length - 1; k++)
        guide.quad(
          point(i - 1, guideRail[k]!),
          point(i, guideRail[k]!),
          point(i, guideRail[k + 1]!),
          point(i - 1, guideRail[k + 1]!),
        );
      // The ends of each drawn run.
      if (i === 1 || (a.hidden && samples[i - 2]!.hidden)) cap(i - 1, sa);
      if (i === samples.length - 1 || (b.hidden && samples[i + 1]!.hidden)) cap(i, sb);
    }
  }
  for (const pier of piers) {
    const capTop = pier.top,
      capBottom = pier.top - g.capM;
    // An octagonal column.
    const corners = Array.from({ length: 8 }, (_, k) => {
      const angle = ((k + 0.5) * Math.PI) / 4;
      const radius = g.pierM / 2 / Math.cos(Math.PI / 8);
      return { x: pier.p.x + Math.cos(angle) * radius, y: pier.p.y + Math.sin(angle) * radius };
    });
    for (let k = 0; k < 8; k++) {
      const p = corners[k]!,
        q = corners[(k + 1) % 8]!;
      supports.quad(
        [p.x, pier.base, p.y],
        [q.x, pier.base, q.y],
        [q.x, capBottom, q.y],
        [p.x, capBottom, p.y],
      );
    }
    // The cap beam: a box along its axis, `pierM` wide.
    const [a, b] = pier.cap;
    const length = distance(a, b) || 1;
    const side = {
      x: (-(b.y - a.y) / length) * (g.pierM / 2),
      y: ((b.x - a.x) / length) * (g.pierM / 2),
    };
    const box = [
      { x: a.x - side.x, y: a.y - side.y },
      { x: b.x - side.x, y: b.y - side.y },
      { x: b.x + side.x, y: b.y + side.y },
      { x: a.x + side.x, y: a.y + side.y },
    ];
    for (let k = 0; k < 4; k++) {
      const p = box[k]!,
        q = box[(k + 1) % 4]!;
      supports.quad(
        [p.x, capBottom, p.y],
        [q.x, capBottom, q.y],
        [q.x, capTop, q.y],
        [p.x, capTop, p.y],
      );
    }
    for (const y of [capBottom, capTop])
      supports.quad(...(box.map((p) => [p.x, y, p.y]) as [number[], number[], number[], number[]]));
  }
  const group = new Group();
  group.name = 'monorail';
  group.add(
    concrete.mesh(g.colours.concrete),
    guide.mesh(g.colours.guide),
    supports.mesh(g.colours.pier),
  );
  for (const key of ['deckM', 'elevatedM', 'hiddenM', 'maxGrade'] as const)
    counts[key] = Math.round(counts[key] * 1000) / 1000;
  return { group, counts, profiles, piers };
}
