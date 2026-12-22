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
import { areaD, FillRule, unionD } from 'clipper2-ts';
import {
  distance,
  nearestOnPolyline,
  pointInPolygon,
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
  /** Under the girder over a building whose height is a guess (no `height`, no levels): its
   * roof may be higher than guessed. */
  guessedRoofClearanceM: 4.5,
  /** Where no spot within `pierSlideM` is clear and the last pier is more than this far back, a
   * pier stands anyway: beside the deck under a longer cap, up to `pierSideM` off, else where it
   * blocks least. */
  forceSpanM: 40,
  pierSideM: 12,
  /** A deck's width and its layer are kept to these (a mistagged way). */
  minWidthM: 2,
  maxWidthM: 8,
  maxLayer: 5,
  /** Piers of two decks this close share one column with a cap beam under both. */
  pierMergeM: 6,
  /** An octagonal column's width, a cap beam's depth and a lone pier's cap length. */
  pierM: 1.4,
  capM: 1,
  capLengthM: 2.6,
  /** Decks that lie over each other with running surfaces this close in height are one deck there
   * (a switch, a crossover, a yard's fan, two ways' shared end). */
  junctionM: 0.3,
  /** A later line's guide rail starts where its centre line is this far off the earlier one's. */
  guideJoinM: 0.3,
  /** A later line's girder ends this much higher where it runs under an earlier one's deck. */
  girderLiftM: 0.1,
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
  /** Over another deck at one height: part of a junction's one deck (`markJunctions`). */
  junction: boolean;
  /** Over the deck of a line earlier in rank: that line's piers carry it; and, on its centre
   * line, its guide rail is the earlier one's. */
  later: boolean;
  onEarlier: boolean;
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

/** A line's deck width, kept to `minWidthM`..`maxWidthM`. */
export const deckWidthOf = (line: Line) =>
  Math.min(guideway.maxWidthM, Math.max(guideway.minWidthM, line.widthM ?? guideway.deckWidthM));

/** A line's layer: 0 at grade, else 1..`maxLayer`. */
const layerOf = (line: Line) =>
  line.bridge ? Math.min(guideway.maxLayer, Math.max(1, line.layer ?? 1)) : 0;

/** Whether `ring`'s box meets `box`. */
const meets = (box: readonly [number, number, number, number], ring: readonly Vec2[]) => {
  const [x0, y0, x1, y1] = boxOf(ring);
  return x0 <= box[2] && x1 >= box[0] && y0 <= box[3] && y1 >= box[1];
};

/** The box round all the guideways, `margin` out. */
const linesBox = (lines: readonly Line[], margin: number) =>
  boxOf(
    lines.flatMap((l) => l.line),
    margin,
  );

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
  const all = (source.context?.features ?? []).filter(
    (f): f is Line => f.kind === 'line' && f.class === 'monorail' && f.line.length >= 2,
  );
  // A line of no length has no samples to run on.
  const lines = all.filter((line) => sampleLine(line.line, g.stepM).length >= 2);
  const sampled = lines.map((line) => sampleLine(line.line, g.stepM));
  const box = linesBox(lines, g.deckWidthM + g.groundSpanM);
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
  const buildings = polygonIndex(
    buildingsOf(source).filter((b) => meets(box, b.rings[0]!)),
    (b) => b.rings[0]!,
  );
  /** Whether a building at `p` reaches a deck running `z` over the ground there. */
  const inBuilding = (p: Vec2, z: number) =>
    buildings.at(p).some((f) => buildingHeights(f).topM > z - undersideM + 0.5);
  const roads = city.roads.filter((r) => r.surface.length >= 3 && meets(box, r.surface));
  const roadTests = new Map<number, (p: Vec2) => boolean>();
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
    const reach = deckWidthOf(line);
    // Over a building of guessed height that the deck does not enter, clear the guessed roof.
    const level = g.layerM * layer;
    for (const q of samples)
      for (const b of buildings.at(q.p)) {
        if (b.heightM !== undefined || b.levels !== undefined) continue;
        const { topM } = buildingHeights(b);
        if (topM > level - undersideM + 0.5) continue;
        need(q.s - reach, q.s + reach, topM + g.guessedRoofClearanceM + undersideM);
      }
    const [x0, y0, x1, y1] = boxOf(line.line);
    for (const r of roadIndex.search(x0, y0, x1, y1)) {
      const road = roads[r];
      if (!road || road.grade >= layer) continue;
      // A deck along a road, over its surface, clears it at every sample there.
      const [rx0, ry0, rx1, ry1] = boxOf(road.surface);
      for (const q of samples) {
        if (q.p.x < rx0 || q.p.x > rx1 || q.p.y < ry0 || q.p.y > ry1) continue;
        let inside = roadTests.get(r);
        if (!inside) roadTests.set(r, (inside = preparePolygon(closed(road.surface))));
        // Over the ground there: on terrain a road's surface is the terrain's height and more.
        if (inside(q.p))
          need(
            q.s - reach,
            q.s + reach,
            roadSurfaceAt(road, heights.roads[road.idx]!, q.p) -
              heights.terrain.groundAt(q.p.x, q.p.y) +
              g.clearanceM +
              undersideM,
          );
      }
      const crossings = polylineCrossings(line.line, closed(road.surface));
      if (!crossings.length) continue;
      const along = crossings.map((c) => c.alongA);
      const surface = Math.max(
        ...crossings.map(
          (c) =>
            roadSurfaceAt(road, heights.roads[road.idx]!, c.point) -
            heights.terrain.groundAt(c.point.x, c.point.y),
        ),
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
      widthM: deckWidthOf(line),
      samples: samples.map(({ p, s }, i) => {
        while (b < samples.length && samples[b]!.s <= s + g.groundSpanM) sum += ground[b++]!;
        while (samples[a]!.s < s - g.groundSpanM) sum -= ground[a++]!;
        const h = Math.max(low[offsets[k]! + i]!, -high[offsets[k]! + i]!);
        // From the ground itself at grade to the average where the deck is up on piers.
        const t = Math.min(1, Math.max(0, (h - g.groundM) / (undersideM + g.lowM)));
        const z = ground[i]! + t * (sum / (b - a) - ground[i]!) + h;
        const hidden = inBuilding(p, z - ground[i]!);
        return {
          p,
          s,
          ground: ground[i]!,
          z,
          hidden,
          junction: false,
          later: false,
          onEarlier: false,
        };
      }),
    };
  });
  markJunctions(profiles);
  return profiles;
}

/** Where two lines' decks lie over each other at one height (a switch, a crossover, a yard's fan,
 * two ways' shared end) the samples are `junction`: the deck there is one surface (`buildMonorail`).
 * Running lines rank before lines in service, then the longer first; a line is `later` where it
 * lies over the deck of one earlier in rank. */
function markJunctions(profiles: GuidewayProfile[]) {
  const g = guideway;
  const rank = new Map(
    profiles
      .map((profile, i) => ({ profile, i }))
      .sort(
        (a, b) =>
          Number(!!a.profile.line.sub) - Number(!!b.profile.line.sub) ||
          b.profile.samples.at(-1)!.s - a.profile.samples.at(-1)!.s ||
          a.i - b.i,
      )
      .map(({ profile }, r) => [profile, r]),
  );
  const index = new Flatbush(Math.max(1, profiles.length));
  for (const p of profiles) index.add(...boxOf(p.line.line, g.deckWidthM));
  if (!profiles.length) index.add(0, 0, 0, 0);
  index.finish();
  for (const profile of profiles)
    for (const sample of profile.samples)
      for (const j of index.search(sample.p.x, sample.p.y, sample.p.x, sample.p.y)) {
        const other = profiles[j];
        if (!other || other === profile || other.samples.length < 2) continue;
        const near = nearestOnPolyline(other.line.line, sample.p);
        if (near.away >= (profile.widthM + other.widthM) / 2) continue;
        if (Math.abs(poseAt(other.samples, near.along).z - sample.z) > g.junctionM) continue;
        sample.junction = true;
        if (rank.get(other)! < rank.get(profile)!) {
          sample.later = true;
          if (near.away < g.guideJoinM) sample.onEarlier = true;
        }
      }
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
  const box = linesBox(
    profiles.map((p) => p.line),
    g.pierSideM + g.deckWidthM,
  );
  const surfaces = polygonIndex(
    [
      ...city.roads.filter((r) => r.surface.length >= 3).map((r) => r.surface),
      ...city.nodes.filter((n) => n.outline.length >= 3).map((n) => n.outline),
      ...buildingsOf(source).map((b) => b.rings[0]!),
    ].filter((ring) => meets(box, ring)),
    (ring) => ring,
  );
  const tracks = (city.rail?.tracks ?? []).filter((t) => !t.tunnel && meets(box, t.line));
  const segments = tracks.flatMap((t) => t.line.slice(1).map((b, i) => [t.line[i]!, b] as const));
  const bedM = railGrade.sharedBedM / 2 + 1;
  const segmentIndex = new Flatbush(Math.max(1, segments.length));
  for (const s of segments) segmentIndex.add(...boxOf(s, bedM));
  if (!segments.length) segmentIndex.add(0, 0, 0, 0);
  segmentIndex.finish();
  const r = g.pierM / 2 + 0.3;
  const onBed = (q: Vec2) =>
    segmentIndex
      .search(q.x, q.y, q.x, q.y)
      .some((i) => segments[i] && segmentDistance(q, segments[i][0], segments[i][1]) < bedM);
  /** How much a column at `q` stands on: its centre and four sides on surfaces, a track bed
   * counting as all five. 0 is clear. */
  const blocked = (q: Vec2) =>
    [
      q,
      { x: q.x + r, y: q.y },
      { x: q.x - r, y: q.y },
      { x: q.x, y: q.y + r },
      { x: q.x, y: q.y - r },
    ].filter((c) => surfaces.at(c).length).length + (onBed(q) ? 5 : 0);
  const clear = (q: Vec2) => blocked(q) === 0;

  interface Candidate {
    p: Vec2;
    /** The girder's underside, and the unit direction along the deck. */
    under: number;
    dir: Vec2;
    line: number;
    /** Under a junction's deck. */
    junction: boolean;
    /** Placed where nothing was clear: stands alone, under this cap. */
    forced?: [Vec2, Vec2];
  }
  const across = (c: { p: Vec2; dir: Vec2 }, half: number): [Vec2, Vec2] => [
    { x: c.p.x - c.dir.y * half, y: c.p.y + c.dir.x * half },
    { x: c.p.x + c.dir.y * half, y: c.p.y - c.dir.x * half },
  ];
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
      // The run's ends stand on the ground, a building or a junction.
      let last = from;
      for (let m = 0; m <= n; m++) {
        const target = first + m * g.pierSpacingM;
        let placed = false,
          carried = false;
        let best: { s: number; at: ReturnType<typeof poseAt>; bad: number } | undefined;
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
          // Under a junction an earlier line's piers carry the deck.
          if (samples[at.i - 1]!.later && samples[at.i]!.later) {
            carried = true;
            break;
          }
          const bad = blocked(at.p);
          if (bad) {
            if (!best || bad < best.bad) best = { s, at, bad };
            continue;
          }
          candidates.push({
            p: at.p,
            under: at.z - undersideM,
            dir: at.dir,
            line: k,
            junction: samples[at.i - 1]!.junction || samples[at.i]!.junction,
          });
          placed = true;
          last = s;
          break;
        }
        if (carried) last = target;
        if (placed || carried || !best || target - last <= g.forceSpanM) continue;
        // Nothing clear and the span grows long: beside the deck (a road's edge), under a cap
        // from the column across the deck; else where the column blocks least.
        const { at } = best;
        let side: Vec2 | undefined;
        for (let d = 0.5; !side && d <= g.pierSideM; d += 0.5)
          for (const sign of [1, -1]) {
            const q = { x: at.p.x - at.dir.y * d * sign, y: at.p.y + at.dir.x * d * sign };
            if (clear(q)) {
              side = q;
              break;
            }
          }
        const u = side && {
          x: (at.p.x - side.x) / distance(side, at.p),
          y: (at.p.y - side.y) / distance(side, at.p),
        };
        candidates.push({
          p: side ?? at.p,
          under: at.z - undersideM,
          dir: at.dir,
          line: k,
          junction: false,
          forced:
            side && u
              ? [
                  { x: side.x - (u.x * g.pierM) / 2, y: side.y - (u.y * g.pierM) / 2 },
                  {
                    x: at.p.x + (u.x * g.capLengthM) / 2,
                    y: at.p.y + (u.y * g.capLengthM) / 2,
                  },
                ]
              : across(at, g.capLengthM / 2),
        });
        last = best.s;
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
  /** Under a junction's deck one column within `pierMergeM`: the candidates there round a placed
   * pier are left out. */
  const place = (pier: GuidewayPier) => {
    piers.push(pier);
    const m = g.pierMergeM;
    for (const j of index.search(pier.p.x - m, pier.p.y - m, pier.p.x + m, pier.p.y + m))
      if (candidates[j]?.junction && distance(candidates[j].p, pier.p) < m) used.add(j);
  };
  candidates.forEach((c, i) => {
    if (used.has(i)) return;
    used.add(i);
    if (c.forced) {
      place({
        p: c.p,
        base: heights.foundationAt(c.p.x, c.p.y),
        top: c.under,
        cap: c.forced,
        shared: false,
      });
      return;
    }
    const m = g.pierMergeM;
    const partner = index
      .search(c.p.x - m, c.p.y - m, c.p.x + m, c.p.y + m)
      .filter((j) => {
        const o = candidates[j];
        return (
          o &&
          !used.has(j) &&
          !o.forced &&
          o.line !== c.line &&
          distance(o.p, c.p) <= m &&
          Math.abs(o.under - c.under) < 0.5 &&
          clear({ x: (o.p.x + c.p.x) / 2, y: (o.p.y + c.p.y) / 2 })
        );
      })
      .sort((a, b) => distance(candidates[a]!.p, c.p) - distance(candidates[b]!.p, c.p))[0];
    if (partner === undefined) {
      place({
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
    place({
      p,
      base: heights.foundationAt(p.x, p.y),
      // Up to the higher girder; the lower sits into the cap.
      top: Math.max(o.under, c.under),
      // Two candidates at one spot (decks crossing): a lone pier's cap.
      cap:
        gap < 0.1
          ? across({ p, dir: c.dir }, g.capLengthM / 2)
          : [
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
    i,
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
  /** A triangle wound so that its face looks along `dir` (lighting and shadows take the side
   * from the winding). */
  facing(dir: number[], a: number[], b: number[], c: number[]) {
    const u = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!],
      v = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!];
    const n = [
      u[1]! * v[2]! - u[2]! * v[1]!,
      u[2]! * v[0]! - u[0]! * v[2]!,
      u[0]! * v[1]! - u[1]! * v[0]!,
    ];
    const dot = n[0]! * dir[0]! + n[1]! * dir[1]! + n[2]! * dir[2]!;
    this.positions.push(...a, ...(dot < 0 ? c : b), ...(dot < 0 ? b : c));
  }
  quadFacing(dir: number[], a: number[], b: number[], c: number[], d: number[]) {
    this.facing(dir, a, b, c);
    this.facing(dir, a, c, d);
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
 * The slab's outline at a sample, as (across, up from the running surface) pairs: the upstands
 * and the running surface between them, the slab's sides and its underside. Where there is less
 * than `lowM` under the girder (ramps, at grade) the sides go down into the ground.
 */
function slabSection(sample: GuidewaySample, widthM: number): [number, number][] {
  const g = guideway;
  const w = widthM / 2,
    inner = w - g.wallWidthM;
  const bottom = low(sample) ? sample.ground - 0.3 - sample.z : -g.slabM;
  return [
    [-w, g.wallM],
    [-inner, g.wallM],
    [-inner, 0],
    [inner, 0],
    [inner, g.wallM],
    [w, g.wallM],
    [w, bottom],
    [-w, bottom],
  ];
}

/** The girder's sides and underside under the slab; folded flat into the slab on a low deck, and
 * `girderLiftM` higher where a later line runs under an earlier one's deck. */
function girderSection(sample: GuidewaySample): [number, number][] {
  const g = guideway;
  const half = g.girderWidthM / 2;
  const bottom = low(sample)
    ? -g.slabM
    : -undersideM + (sample.later && sample.junction ? g.girderLiftM : 0);
  return [
    [half, -g.slabM],
    [half, bottom],
    [-half, bottom],
    [-half, -g.slabM],
  ];
}

/** Less than `lowM` under the girder: the deck stands on walls to the ground. */
const low = (q: { z: number; ground: number }) => q.z - undersideM - q.ground < guideway.lowM;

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
  /** Junction decks: one surface where decks meet or lie over each other. */
  junctions: number;
  piers: number;
  sharedPiers: number;
  /** The steepest drawn grade. */
  maxGrade: number;
}

/** A piece of a line's deck in a junction: the segment's plan quad and its centre line. */
interface JunctionPiece {
  quad: Vec2[];
  a: GuidewaySample;
  b: GuidewaySample;
}

/**
 * The guideways (`monorail` context lines): the slab with its upstands, the girder and the guide
 * rail swept along each profile and closed at the ends of each drawn run, and the piers with their
 * caps. Where decks meet (`markJunctions`) the slab is one surface over the union of their plans:
 * its upstands run along the union's outer edges only, and each line's guide rail runs on it. A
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
    junctions: 0,
    piers: piers.length,
    sharedPiers: piers.filter((p) => p.shared).length,
    maxGrade: 0,
  };
  const pieces: JunctionPiece[] = [];
  /** Where a junction's deck meets a swept one: the swept slab's end across the deck. */
  const cuts: [Vec2, Vec2][] = [];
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
    const plan = (i: number, u: number) => {
      const q = samples[i]!.p,
        n = normals[i]!;
      return { x: q.x + n.x * u, y: q.y + n.y * u };
    };
    const w = profile.widthM / 2;
    const slabs = samples.map((q) => slabSection(q, profile.widthM));
    const girders = samples.map(girderSection);
    const sweep = (
      solid: Solid,
      i: number,
      outline: (i: number) => [number, number][],
      close: boolean,
    ) => {
      const [sa, sb] = [outline(i - 1), outline(i)];
      for (let k = 0; k < (close ? sa.length : sa.length - 1); k++) {
        const k2 = (k + 1) % sa.length;
        solid.quad(
          point(i - 1, sa[k]!),
          point(i, sb[k]!),
          point(i, sb[k2]!),
          point(i - 1, sa[k2]!),
        );
      }
    };
    const cap = (i: number, outline: [number, number][]) =>
      concrete.polygon(
        outline.map((c) => point(i, c)),
        outline,
      );
    // A deck runs on to the first sample inside a building, so it meets the facade.
    const drawn = (i: number) =>
      i >= 1 && i < samples.length && !(samples[i - 1]!.hidden && samples[i]!.hidden);
    const joined = (i: number) => drawn(i) && (samples[i - 1]!.junction || samples[i]!.junction);
    for (let i = 1; i < samples.length; i++) {
      const a = samples[i - 1]!,
        b = samples[i]!;
      const length = b.s - a.s;
      if (!drawn(i)) {
        counts.hiddenM += length;
        continue;
      }
      counts.deckM += length;
      if (!low(a)) counts.elevatedM += length;
      if (length > 0.5) counts.maxGrade = Math.max(counts.maxGrade, Math.abs(b.z - a.z) / length);
      sweep(concrete, i, (k) => girders[k]!, false);
      if (!(a.onEarlier && b.onEarlier)) sweep(guide, i, () => guideRail, false);
      // The ends of each drawn run.
      if (!drawn(i - 1)) cap(i - 1, girders[i - 1]!);
      if (!drawn(i + 1)) cap(i, girders[i]!);
      if (joined(i)) {
        pieces.push({ quad: [plan(i - 1, -w), plan(i - 1, w), plan(i, w), plan(i, -w)], a, b });
        if (drawn(i - 1) && !joined(i - 1)) cuts.push([plan(i - 1, -w), plan(i - 1, w)]);
        if (drawn(i + 1) && !joined(i + 1)) cuts.push([plan(i, -w), plan(i, w)]);
        continue;
      }
      sweep(concrete, i, (k) => slabs[k]!, true);
      if (!drawn(i - 1)) cap(i - 1, slabs[i - 1]!);
      if (!drawn(i + 1)) cap(i, slabs[i]!);
    }
  }
  counts.junctions = junctionDecks(pieces, cuts, concrete, heights);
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

/**
 * The junctions' decks: the union of the pieces' plans, its top at the nearest piece's running
 * surface, its underside a slab below; the slab's sides and the upstands along the union's edges,
 * except where it meets a swept deck (`cuts`). Returns the number of junction decks.
 */
function junctionDecks(
  pieces: readonly JunctionPiece[],
  cuts: readonly [Vec2, Vec2][],
  solid: Solid,
  heights: Heights,
) {
  if (!pieces.length) return 0;
  const g = guideway;
  const rings = unionD(
    pieces.map(({ quad }) => (areaD(quad) < 0 ? [...quad].reverse() : quad)),
    FillRule.NonZero,
  ).filter((ring) => ring.length >= 3);
  const index = new Flatbush(pieces.length);
  for (const { quad } of pieces) index.add(...boxOf(quad, 0.05));
  index.finish();
  /** The running surface at `p`: the nearest piece's centre line's. */
  const top = (p: Vec2) => {
    let best = Infinity,
      z = 0;
    for (const i of index.search(p.x, p.y, p.x, p.y)) {
      const { a, b } = pieces[i]!;
      const dx = b.p.x - a.p.x,
        dy = b.p.y - a.p.y;
      const length2 = dx * dx + dy * dy || 1;
      const t = Math.min(1, Math.max(0, ((p.x - a.p.x) * dx + (p.y - a.p.y) * dy) / length2));
      const away = Math.hypot(a.p.x + dx * t - p.x, a.p.y + dy * t - p.y);
      if (away < best) [best, z] = [away, a.z + (b.z - a.z) * t];
    }
    return z;
  };
  const cutIndex = new Flatbush(Math.max(1, cuts.length));
  for (const cut of cuts) cutIndex.add(...boxOf(cut, 0.05));
  if (!cuts.length) cutIndex.add(0, 0, 0, 0);
  cutIndex.finish();
  const onCut = (p: Vec2) =>
    cutIndex
      .search(p.x, p.y, p.x, p.y)
      .some((i) => cuts[i] && segmentDistance(p, cuts[i][0], cuts[i][1]) < 0.05);
  /** Inside the deck: within an odd number of the union's rings. */
  const inDeck = (p: Vec2) =>
    rings.filter((ring) => pointInPolygon(p, closed(ring))).length % 2 === 1;

  // Each outer ring with the holes inside it, triangulated, at the top and a slab below.
  const outers = rings.filter((ring) => areaD(ring) > 0);
  const holes = rings.filter((ring) => areaD(ring) < 0);
  for (const outer of outers) {
    const inner = holes.filter((hole) => pointInPolygon(hole[0]!, closed(outer)));
    const all = [outer, ...inner].flat();
    const z = all.map(top);
    for (const [a, b, c] of ShapeUtils.triangulateShape(
      outer.map((p) => new Vector2(p.x, p.y)),
      inner.map((hole) => hole.map((p) => new Vector2(p.x, p.y))),
    ))
      for (const [drop, dir] of [
        [0, [0, 1, 0]],
        [g.slabM, [0, -1, 0]],
      ] as const) {
        const [pa, pb, pc] = [a!, b!, c!].map((k) => [all[k]!.x, z[k]! - drop, all[k]!.y]);
        solid.facing(dir as unknown as number[], pa!, pb!, pc!);
      }
  }
  // The sides and upstands along every edge but the cuts, in chains of edges.
  for (const ring of rings) {
    const n = ring.length;
    const cut = ring.map((p, k) => onCut(p) && onCut(ring[(k + 1) % n]!));
    const start = cut.indexOf(true);
    const chains: Vec2[][] = [];
    if (start < 0) chains.push([...ring, ring[0]!]);
    else
      for (let k = 1, chain: Vec2[] = []; k <= n; k++) {
        const e = (start + k) % n;
        if (cut[e]) {
          if (chain.length) chains.push([...chain, ring[e]!]);
          chain = [];
        } else chain.push(ring[e]!);
      }
    for (const chain of chains) {
      const z = chain.map(top);
      // The upstand's inner edge: the chain moved `wallWidthM` into the deck, mitred.
      const closedChain = chain.length > 2 && chain[0] === chain.at(-1);
      const normal = (p: Vec2, q: Vec2) => {
        const length = distance(p, q) || 1;
        return { x: -(q.y - p.y) / length, y: (q.x - p.x) / length };
      };
      const first = normal(chain[0]!, chain[1]!);
      const mid = { x: (chain[0]!.x + chain[1]!.x) / 2, y: (chain[0]!.y + chain[1]!.y) / 2 };
      const side = inDeck({ x: mid.x + first.x * 0.05, y: mid.y + first.y * 0.05 }) ? 1 : -1;
      const inner = chain.map((p, k) => {
        const before = k > 0 ? chain[k - 1]! : closedChain ? chain.at(-2)! : undefined;
        const after = k < chain.length - 1 ? chain[k + 1]! : closedChain ? chain[1]! : undefined;
        const n1 = before ? normal(before, p) : normal(p, after!);
        const n2 = after ? normal(p, after) : n1;
        const m = { x: n1.x + n2.x, y: n1.y + n2.y };
        const length = Math.hypot(m.x, m.y) || 1;
        const scale =
          (side * g.wallWidthM) / Math.max(0.5, (m.x * n1.x + m.y * n1.y) / length) / length;
        return { x: p.x + m.x * scale, y: p.y + m.y * scale };
      });
      for (let k = 1; k < chain.length; k++) {
        const [p, q] = [chain[k - 1]!, chain[k]!];
        const [pi, qi] = [inner[k - 1]!, inner[k]!];
        const [zp, zq] = [z[k - 1]!, z[k]!];
        const foot = (r: Vec2, zr: number) => {
          const ground = heights.terrain.groundAt(r.x, r.y);
          return low({ z: zr, ground }) ? ground - 0.3 : zr - g.slabM;
        };
        const at = (r: Vec2, y: number) => [r.x, y, r.y];
        // Out of the deck: from the upstand's inner edge to its outer one.
        const out = [p.x + q.x - pi.x - qi.x, 0, p.y + q.y - pi.y - qi.y];
        const into = out.map((c) => -c);
        solid.quadFacing(
          out,
          at(p, foot(p, zp)),
          at(q, foot(q, zq)),
          at(q, zq + g.wallM),
          at(p, zp + g.wallM),
        );
        solid.quadFacing(
          [0, 1, 0],
          at(p, zp + g.wallM),
          at(q, zq + g.wallM),
          at(qi, zq + g.wallM),
          at(pi, zp + g.wallM),
        );
        solid.quadFacing(into, at(pi, zp + g.wallM), at(qi, zq + g.wallM), at(qi, zq), at(pi, zp));
      }
    }
  }
  return outers.length;
}
