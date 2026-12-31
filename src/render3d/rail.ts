import { latticeUnit } from '../geo/seed';
import Flatbush from 'flatbush';
import {
  areaD,
  booleanOpD,
  Clipper64,
  ClipType,
  EndType,
  FillRule,
  inflatePathsD,
  JoinType,
  scalePath64,
} from 'clipper2-ts';
import { earcut } from 'pixi.js';
import {
  BufferGeometry,
  Color,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
} from 'three';
import type { CompiledCity, CRoad } from '../network';
import { railHeightAt, railHeights, type RailGraph, type RailHeights } from '../network/rail';
import { cityGrades } from '../render/grades';
import { bedWidthM, railGeometry, type RailShape } from '../render/rail-geometry';
import {
  cachedWalkGeometry,
  walkShapesOfSteps,
  WALK_PAVING_REACH_M,
} from '../render/walk-geometry';
import type { CityGeometry, Pick } from '../render/types';
import { style, waterwayWidthM } from '../render/style';
import { tramStopSize } from '../render/tram-stops';
import { Floats } from './buffers';
import { asMapped } from './mapped-source';
import { surfaceTexture } from './vegetation';
import type { Vec2 } from '../geo/vec2';
import {
  fitCuttingsToTerrain,
  once,
  railEnvelope,
  railPortalGroups,
  railSheetReachM,
  raiseRailProfiles,
  roadSurfaceAt,
  type cityHeights,
  type RailClearanceFloor,
} from './heights';
import { platformLevel, type Platforms3D } from './platforms';
import { RailPaintCache } from './rail-paint-cache';
import {
  boxOf,
  boxesMeet,
  distance,
  headingAtDistance,
  nearestOnPolyline,
  pointAtDistance,
  pointInPolygon,
  polylineNearest,
  preparePolygon,
  prepareRing,
  segmentIntersection,
} from '../geo/polyline';
import { walkHeight } from './walk';
import { gridCrossings } from './terrain';
import { tunnel } from './tunnels';
import { flatOrder } from './ground-depth';
import { groundFootprint } from './water';
import { finish } from './steps';

type Track = RailGraph['tracks'][number];

/** TASK-135: top and foot of each tram part above its grade; railway paint stays at 0.06 m. The
 * bed stays below the 0.14 m kerbs so median islands cover it, as in 2D. */
const tramHeights: Record<NonNullable<RailShape['tram']>, [number, number]> = {
  bed: [0.12, 0],
  sleepers: [0.13, 0.13],
  rail: [0.17, 0.12],
  street: [0.06, 0],
  // TASK-220: the road surfaces' own lift, so the asphalt meets them flush.
  paving: [0.02, 0.02],
};
/** TASK-220: embedded track in a pedestrian street sits on its footways (0.14 m, `walk.ts`). */
const onWalkM = 0.145;
// A deterministic mottle in [-1, 1] from the position, the procedural grass tone.
const mottle = (x: number, y: number) => latticeUnit(x, y, 1) * 2 - 1;

/** TASK-132: structure sizes in metres and colours. A tunnel tube's walls stand `tubeM` from the
 * bed's edge and its roof over the rail clears `railEnvelope` (heights.ts); decks reach `deckM`
 * beyond the bed with parapets `parapetM` high; piers every `pierSpacingM`; cutting walls end
 * `parapetM` above ground. */
const structure = {
  tubeM: 1,
  deckM: 1,
  deckDepthM: 1,
  parapetM: 0.9,
  /** TASK-260: gaps up to twice this between the decks or embankments of neighbouring tracks close. */
  closeM: 1.5,
  /** TASK-260: an embankment's end walls (abutments and wing walls) reach this far along it. */
  wingM: 4,
  pierSpacingM: 20,
  pierM: 1.4,
  /** TASK-509: earthwork slopes, cutting and embankment, at 1:1.5 (DB Ril 836's regular
   * inclination; see `slopeRoom`). */
  slope: 1.5,
  /** Earthwork sides (owner, 2026-12-21): up to this high, a slope drawn as the ground it borders
   * (`earthworks`, coloured and grained by the land cover there); higher, a vertical retaining
   * wall. At 1:1.5 such a slope reaches at most 3 m out, a bank of the ground; a deeper one is a
   * green band of its own between the beds. */
  wallFromM: 2,
  /** Gaps up to twice this between the cuttings of neighbouring tracks close, so a wide cutting
   * has one floor and no ridge of ground between its beds. */
  cutCloseM: 4,
  /** Owner, 2026-12-21: two tracks closer than this, bed to bed, and within `pairAngleDeg` of
   * parallel share the ground between them at their level (`pairBridges`): two cuttings one
   * floor, two embankments one fill top, never a ridge or trough between. Beyond `pairNearM`
   * apart only if the ground between slopes no steeper than 1:`pairSlope` across. */
  pairGapM: 25,
  pairAngleDeg: 15,
  pairNearM: 15,
  pairSlope: 5,
  colors: {
    concrete: 0xc8c5bb,
    deck: 0xb9b8b0,
    pier: 0x95a29c,
    bank: 0xbcb69e,
    tube: 0x98a09a,
  },
};

const trackStations = new WeakMap<Track, ReturnType<typeof polylineNearest>>();
const trackAt = (track: Track, p: Vec2) => {
  let find = trackStations.get(track);
  if (!find) trackStations.set(track, (find = polylineNearest(track.line)));
  return find(p).along;
};

/** The rail top above the terrain at `p` on `track`, in the 3D frame. */
export function railElevation(
  heights: ReturnType<typeof cityHeights>,
  rail: RailHeights,
  track: Track,
  s: number,
  p: Vec2,
) {
  return heights.terrain.groundAt(p.x, p.y) + railHeightAt(rail, track, s);
}

/** Vertex-colour triangles with face normals, for the structures' meshes. */
class Builder {
  readonly positions: number[] = [];
  readonly colors: number[] = [];
  private readonly color = new Color();
  triangle(a: number[], b: number[], c: number[], hex: number) {
    this.color.setHex(hex);
    for (const v of [a, b, c]) {
      this.positions.push(v[0]!, v[1]!, v[2]!);
      this.colors.push(this.color.r, this.color.g, this.color.b);
    }
  }
  quad(a: number[], b: number[], c: number[], d: number[], hex: number) {
    this.triangle(a, b, c, hex);
    this.triangle(a, c, d, hex);
  }
  /** A vertical wall along `a`-`b` between the heights given at each end. */
  wall(a: Vec2, b: Vec2, a0: number, a1: number, b0: number, b1: number, hex: number) {
    this.quad([a.x, a0, a.y], [b.x, b0, b.y], [b.x, b1, b.y], [a.x, a1, a.y], hex);
  }
  /** An oriented box: centre, along-axis unit `u`, half sizes along `u` and across, bottom, top. */
  box(c: Vec2, u: Vec2, along: number, across: number, z0: number, z1: number, hex: number) {
    const v = { x: -u.y, y: u.x };
    const corner = (i: number, j: number) => ({
      x: c.x + u.x * along * i + v.x * across * j,
      y: c.y + u.y * along * i + v.y * across * j,
    });
    const ring = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
    for (let k = 0; k < 4; k++) this.wall(ring[k]!, ring[(k + 1) % 4]!, z0, z1, z0, z1, hex);
    this.quad(
      [ring[0]!.x, z1, ring[0]!.y],
      [ring[1]!.x, z1, ring[1]!.y],
      [ring[2]!.x, z1, ring[2]!.y],
      [ring[3]!.x, z1, ring[3]!.y],
      hex,
    );
  }
  mesh(material: MeshLambertMaterial) {
    const geometry = new BufferGeometry()
      .setAttribute('position', new Float32BufferAttribute(this.positions, 3))
      .setAttribute('color', new Float32BufferAttribute(this.colors, 3));
    geometry.computeVertexNormals();
    return new Mesh(geometry, material);
  }
}

type Sample = { p: Vec2; h: number; half: number; track: Track; s: number; heading: number };
/** Samples of the tracks where `keep` holds, every 2 m, for the union outlines of a structure. */
function samples(
  rail: RailGraph,
  heights: RailHeights,
  keep: (t: Track, h: number) => boolean,
): Sample[] {
  const out: Sample[] = [];
  for (const t of rail.tracks) {
    const n = Math.max(1, Math.ceil(t.lengthM / 2));
    for (let i = 0; i <= n; i++) {
      const s = (i * t.lengthM) / n,
        h = railHeightAt(heights, t, s);
      if (keep(t, h))
        out.push({
          p: pointAtDistance(t.line, t.cumulative, s),
          h,
          half: bedWidthM(t) / 2,
          track: t,
          s,
          heading: headingAtDistance(t.line, t.cumulative, s),
        });
    }
  }
  return out;
}

/**
 * The union outline of `margin` metres beyond the bed around consecutive samples, with each
 * ring vertex's nearest sample, edges split to 2 m. An edge whose midpoint lies on a track
 * (`cap`) closes the band across the track's end. TASK-260: `close` fills gaps narrower than
 * twice it between neighbouring tracks (a morphological closing), so parallel tracks share one
 * outline; `extra` polygons join it (`pairBridges`), and `minus` is cut out.
 */
function band(
  points: Sample[],
  margin: number,
  close = 0,
  minus: Vec2[][] = [],
  extra: Vec2[][] = [],
) {
  // Runs of consecutive samples along one track, each inflated whole so its outline stays smooth.
  const pieces: Vec2[][] = [];
  const fromEnd = new Map<Sample, number>();
  let run: typeof points = [];
  for (const q of [...points, undefined]) {
    const last = run.at(-1);
    if (q && last && q.track === last.track && distance(q.p, last.p) < 2.5) run.push(q);
    else {
      for (const r of run)
        fromEnd.set(r, Math.min(Math.abs(r.s - run[0]!.s), Math.abs(run.at(-1)!.s - r.s)));
      if (run.length > 1)
        pieces.push(
          ...inflatePathsD(
            [run.map((r) => r.p)],
            run[0]!.half + margin,
            JoinType.Round,
            EndType.Butt,
            2,
            3,
          ),
        );
      run = q ? [q] : [];
    }
  }
  if (!pieces.length) return { rings: [], nearest: () => points[0]!, fromEnd };
  // Wound as the pieces are, so none cancels one it overlaps.
  const sign = Math.sign(areaD(pieces[0]!));
  for (const ring of extra)
    pieces.push(Math.sign(areaD(ring)) === sign ? ring : [...ring].reverse());
  let union = booleanOpD(ClipType.Union, pieces, [], FillRule.NonZero, 3);
  if (close)
    union = inflatePathsD(
      inflatePathsD(union, close, JoinType.Round, EndType.Polygon, 2, 3),
      -close,
      JoinType.Round,
      EndType.Polygon,
      2,
      3,
    );
  if (minus.length) union = booleanOpD(ClipType.Difference, union, minus, FillRule.NonZero, 3);
  const rings = union.map((ring) => {
    const out: Vec2[] = [];
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]!,
        b = ring[(i + 1) % ring.length]!,
        n = Math.max(1, Math.ceil(distance(a, b) / 2));
      for (let k = 0; k < n; k++)
        out.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n });
    }
    return out;
  });
  const spatial = new Flatbush(points.length);
  for (const { p } of points) spatial.add(p.x, p.y, p.x, p.y);
  spatial.finish();
  const nearest = (p: Vec2) => points[spatial.neighbors(p.x, p.y, 1)[0]!]!;
  return { rings, nearest, fromEnd };
}
/** TASK-260: an edge that runs across its nearest track rather than along it, or lies within
 * `endM` of where the track leaves the structure: the end of a structure, gaps between tracks
 * ending side by side or at staggered stations included. */
const isAcross = (a: Vec2, b: Vec2, outline: ReturnType<typeof band>, endM = 0) => {
  const q = outline.nearest({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const d = distance(a, b) || 1;
  return (
    outline.fromEnd.get(q)! < endM ||
    Math.abs(((b.x - a.x) * Math.cos(q.heading) + (b.y - a.y) * Math.sin(q.heading)) / d) < 0.7
  );
};
const isCap = (a: Vec2, b: Vec2, nearest: (p: Vec2) => { p: Vec2; half: number }) => {
  const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
    s = nearest(m);
  return distance(m, s.p) < s.half * 0.6;
};
/**
 * Owner, 2026-12-21: where two tracks run close (under `structure.pairGapM` between their beds)
 * and within `structure.pairAngleDeg` of parallel, the ground between them lies at their level,
 * whatever their depths within `structure.pairNearM`, further apart at most 1:`pairSlope` across
 * (tracks far apart at very different depths stay apart): a quad from each two consecutive
 * samples of one to the samples abreast on the other joins their outlines (`band`'s `extra`), and
 * `partners` lets the height field reach across the whole gap (`heightField`), so a cutting's
 * floor or an embankment's top runs straight from one bed to the other. Not across a third track
 * (`others`) or anywhere `blocked` between them (a building, a road, water, a bed at grade).
 */
function pairBridges(points: Sample[], others: Sample[], blocked: (p: Vec2) => boolean) {
  const quads: Vec2[][] = [];
  const partners = new Map<Sample, Sample[]>();
  if (points.length < 2) return { quads, partners };
  const index = (list: Sample[]) => {
    const tree = new Flatbush(Math.max(1, list.length));
    for (const { p } of list) tree.add(p.x, p.y, p.x, p.y);
    if (!list.length) tree.add(0, 0, 0, 0);
    tree.finish();
    return tree;
  };
  const spatial = index(points),
    third = index(others);
  const widest = [...points, ...others].reduce((m, q) => Math.max(m, q.half), 0);
  const parallel = Math.cos((structure.pairAngleDeg * Math.PI) / 180);
  // A third track's bed, or a blocked point, between `a` and `b`.
  const crossed = (a: Sample, b: Sample) => {
    const dx = b.p.x - a.p.x,
      dy = b.p.y - a.p.y,
      len = Math.hypot(dx, dy) || 1;
    const r = widest + 1;
    for (const i of third.search(
      Math.min(a.p.x, b.p.x) - r,
      Math.min(a.p.y, b.p.y) - r,
      Math.max(a.p.x, b.p.x) + r,
      Math.max(a.p.y, b.p.y) + r,
    )) {
      const c = others[i];
      if (!c || c.track === a.track || c.track === b.track) continue;
      const t = ((c.p.x - a.p.x) * dx + (c.p.y - a.p.y) * dy) / (len * len);
      if (t <= 0 || t >= 1) continue;
      if (Math.abs((c.p.x - a.p.x) * dy - (c.p.y - a.p.y) * dx) / len < c.half) return true;
    }
    // Every 2 m between the beds, from 1.5 m beyond them (a bed beside one is not between).
    const from = (a.half + 1.5) / len,
      to = 1 - (b.half + 1.5) / len,
      n = Math.max(1, Math.ceil(((to - from) * len) / 2));
    for (let k = 0; k <= n; k++) {
      const t = from + ((to - from) * k) / n;
      if (blocked({ x: a.p.x + dx * t, y: a.p.y + dy * t })) return true;
    }
    return false;
  };
  // Each sample's partner abreast on every other track in reach.
  const abreast = points.map((a) => {
    const best = new Map<Track, { b: Sample; d: number }>();
    const r = a.half + widest + structure.pairGapM;
    for (const i of spatial.search(a.p.x - r, a.p.y - r, a.p.x + r, a.p.y + r)) {
      const b = points[i]!;
      if (b.track === a.track) continue;
      const d = distance(a.p, b.p),
        known = best.get(b.track);
      if (!known || d < known.d) best.set(b.track, { b, d });
    }
    const out = new Map<Track, Sample>();
    for (const [track, { b, d }] of best) {
      const along = (a.p.x - b.p.x) * Math.cos(b.heading) + (a.p.y - b.p.y) * Math.sin(b.heading),
        gap = d - a.half - b.half;
      if (
        gap < structure.pairGapM &&
        (gap <= structure.pairNearM || Math.abs(a.h - b.h) * structure.pairSlope <= gap) &&
        Math.abs(Math.cos(a.heading - b.heading)) >= parallel &&
        Math.abs(along) <= 1.5 &&
        !crossed(a, b)
      )
        out.set(track, b);
    }
    return out;
  });
  const pair = (q: Sample, other: Sample) => {
    const list = partners.get(q);
    if (!list) partners.set(q, [other]);
    else if (!list.includes(other)) list.push(other);
  };
  for (let i = 0; i + 1 < points.length; i++) {
    const a0 = points[i]!,
      a1 = points[i + 1]!;
    if (a1.track !== a0.track || distance(a0.p, a1.p) > 2.5) continue;
    for (const [track, b0] of abreast[i]!) {
      const b1 = abreast[i + 1]!.get(track);
      if (!b1) continue;
      // Not twisted: the two sides run the same way.
      const dot = (a1.p.x - a0.p.x) * (b1.p.x - b0.p.x) + (a1.p.y - a0.p.y) * (b1.p.y - b0.p.y);
      if (dot < 0) continue;
      quads.push(b0 === b1 ? [a0.p, a1.p, b0.p] : [a0.p, a1.p, b1.p, b0.p]);
      for (const [a, b] of [
        [a0, b0],
        [a1, b1],
      ] as const) {
        pair(a, b);
        pair(b, a);
      }
    }
  }
  return { quads, partners };
}
const signedArea = (r: Vec2[]) =>
  r.reduce((sum, p, i) => sum + p.x * r[(i + 1) % r.length]!.y - r[(i + 1) % r.length]!.x * p.y, 0);
const largest = (rings: Vec2[][]) =>
  rings.reduce((a, b) => (Math.abs(signedArea(b)) > Math.abs(signedArea(a)) ? b : a), rings[0]!);
/** TASK-260: whether segment `a`-`b` lies along one of `rings`' edges. */
function alongRings(rings: Vec2[][]) {
  const segments = rings.flatMap((ring) => ring.map((a, i) => [a, ring[(i + 1) % ring.length]!]));
  if (!segments.length) return () => false;
  const spatial = new Flatbush(segments.length);
  for (const [a, b] of segments)
    spatial.add(
      Math.min(a!.x, b!.x),
      Math.min(a!.y, b!.y),
      Math.max(a!.x, b!.x),
      Math.max(a!.y, b!.y),
    );
  spatial.finish();
  return (a: Vec2, b: Vec2) => {
    const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    return spatial
      .search(m.x - 0.01, m.y - 0.01, m.x + 0.01, m.y + 0.01)
      .some((i) => nearestOnPolyline(segments[i]!, m).away < 0.01);
  };
}
/** Triangles covering the outline rings, holes included. */
function fill(rings: Vec2[][]) {
  if (!rings.length) return [];
  const sign = Math.sign(signedArea(largest(rings)));
  const outers = rings.filter((r) => Math.sign(signedArea(r)) === sign);
  const holes = rings.filter((r) => Math.sign(signedArea(r)) !== sign);
  return outers.flatMap((outer) => {
    const inner = holes.filter((h) => inside(h[0]!, outer));
    const points = [...outer, ...inner.flat()];
    let end = outer.length;
    const indices = earcut(
      points.flatMap((p) => [p.x, p.y]),
      inner.map((h) => {
        const at = end;
        end += h.length;
        return at;
      }),
      2,
    );
    return Array.from({ length: indices.length / 3 }, (_, i) =>
      [0, 1, 2].map((k) => points[indices[i * 3 + k]!]!),
    );
  });
}
function inside(p: Vec2, ring: Vec2[]) {
  let contains = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!,
      b = ring[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < a.x + ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y))
      contains = !contains;
  }
  return contains;
}

/** The sheet's tracks fade out over this distance, ending 0.25 m inside the reach: a sample
 * lies within 1 m along of any point, so a track that far inside the reach is always found. */
const fadeM = 1.5,
  fadeEndM = railSheetReachM - 0.25;
/**
 * TASK-260: the rail height across a structure's outline, one continuous sheet through every
 * track on it: each track near `p` gives its height at the station abreast, weighted by the
 * inverse of the distance beyond its bed, so the sheet meets each bed at that track's height and
 * blends between tracks that the profiles leave at different heights; on a bed it is that track's
 * height. A track's weight fades out with its centerline's distance over the last `fadeM` of
 * the reach, and a nearer track the same way from `p` hides it: across a gap only the two beds
 * facing each other count.
 *
 * So between two beds that a structure joins the sheet is linear interpolation across the gap:
 * a plane, which the cells cut without creases at any angle to the tracks. An S-curve across the
 * gap (the inverse square, or the far tracks of two pairs taking part), or a weight that comes
 * and goes with the samples 2 m apart (a cut-off at the nearest sample's distance), drew a
 * sawtooth of tilted triangles between beds at different heights (Munich's viaduct over
 * Landsberger Straße).
 *
 * A track paired with one in reach (`pairBridges`' `partners`, its samples abreast) reaches
 * `structure.pairGapM` further, across the whole gap the pair shares.
 */
function heightField(
  rail: RailHeights,
  points: Sample[],
  partners: Map<Sample, Sample[]> = new Map(),
) {
  if (!points.length) return () => 0;
  const spatial = new Flatbush(points.length);
  for (const { p } of points) spatial.add(p.x, p.y, p.x, p.y);
  spatial.finish();
  const nearest = new Map<Track, { q: Sample; d: number }>();
  const near: { h: number; w: number; center: number; x: number; y: number }[] = [];
  const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
  const wide = railSheetReachM + structure.pairGapM;
  const paired = new Set<Track>();
  return (p: Vec2) => {
    // Each track's nearest sample within reach.
    nearest.clear();
    const reach = railSheetReachM;
    for (const i of spatial.search(p.x - reach, p.y - reach, p.x + reach, p.y + reach)) {
      const q = points[i]!,
        d = (q.p.x - p.x) ** 2 + (q.p.y - p.y) ** 2,
        best = nearest.get(q.track);
      if (d <= reach * reach && (!best || d < best.d)) nearest.set(q.track, { q, d });
    }
    // And the tracks paired with them, abreast, however far within the pair's gap.
    paired.clear();
    if (partners.size)
      for (const { q } of [...nearest.values()])
        for (const b of partners.get(q) ?? []) {
          paired.add(b.track);
          paired.add(q.track);
          const d = (b.p.x - p.x) ** 2 + (b.p.y - p.y) ** 2;
          if (!nearest.has(b.track) && d <= wide * wide) nearest.set(b.track, { q: b, d });
        }
    let onBed = Infinity;
    near.length = 0;
    for (const { q } of nearest.values()) {
      const ux = Math.cos(q.heading),
        uy = Math.sin(q.heading),
        dx = p.x - q.p.x,
        dy = p.y - q.p.y;
      const along = q.s + dx * ux + dy * uy,
        s = Math.max(0, Math.min(q.track.lengthM, along)),
        past = Math.abs(along - s),
        across = Math.abs(dx * uy - dy * ux),
        aside = across - q.half,
        h = railHeightAt(rail, q.track, s);
      if (aside < 1e-3 && past < 1e-3) onBed = Math.min(onBed, h);
      // The direction to the track's nearest point.
      const center = Math.hypot(across, past),
        x = (q.p.x + ux * (s - q.s) - p.x) / center,
        y = (q.p.y + uy * (s - q.s) - p.y) / center;
      // Off the beds (`onBed` returns first), at least 1 mm beyond this one.
      const end = paired.has(q.track) ? wide - 0.25 : fadeEndM;
      const w = smooth((end - center) / fadeM) / Math.hypot(Math.max(0, aside), past);
      near.push({ h, w, center, x, y });
    }
    // On overlapping beds the lowest bed's height, so the sheet never covers a bed (TASK-280: the
    // network gives tracks that share a bed one profile, so their heights agree to a few cm).
    if (onBed < Infinity) return onBed;
    let sum = 0,
      weights = 0;
    for (const a of near) {
      // A track 1 m or more nearer within 20 degrees of its direction hides it, fading to none at
      // 0 m nearer or 45 degrees.
      let seen = 1;
      for (const b of near)
        seen *=
          1 - smooth(a.center - b.center) * smooth((a.x * b.x + a.y * b.y - 0.71) / (0.94 - 0.71));
      sum += a.w * seen * a.h;
      weights += a.w * seen;
    }
    if (weights) return sum / weights;
    const q = points[spatial.neighbors(p.x, p.y, 1)[0]!]!;
    return railHeightAt(rail, q.track, q.s);
  };
}

/** TASK-260: the triangles of `fill`, cut on a `cellM` grid and along the tracks' beds so a
 * surface lifted by a height field follows it; the outline alone gave triangles across whole
 * decks, whose straight faces cut through the tracks between their corners. Cells of one parity
 * never share an edge, so each clipped piece lies within one cell. */
function cellTriangles(
  rings: Vec2[][],
  beds: Vec2[][],
  points: Sample[],
  margin: number | ((q: Sample) => number),
  cellM = 2,
) {
  const keys = new Set<number>();
  const key = (i: number, j: number) => (i + 32768) * 65536 + (j + 32768);
  for (const q of points) {
    const { p, half } = q;
    const r = half + (typeof margin === 'number' ? margin : margin(q)) + cellM;
    for (let i = Math.floor((p.x - r) / cellM); i <= Math.floor((p.x + r) / cellM); i++)
      for (let j = Math.floor((p.y - r) / cellM); j <= Math.floor((p.y + r) / cellM); j++)
        keys.add(key(i, j));
  }
  const parity: Vec2[][][] = [[], []];
  for (const k of keys) {
    const i = Math.floor(k / 65536) - 32768,
      j = (k % 65536) - 32768;
    const [x0, y0, x1, y1] = [i * cellM, j * cellM, (i + 1) * cellM, (j + 1) * cellM];
    parity[(i + j) & 1]!.push([
      { x: x0, y: y0 },
      { x: x1, y: y0 },
      { x: x1, y: y1 },
      { x: x0, y: y1 },
    ]);
  }
  // Beds apart from the rest, so the sheet's corners lie on their edges: a triangle across a bed's
  // edge would cut through the bed where the sheet steps between tracks at different heights.
  const parts = [
    booleanOpD(ClipType.Intersection, rings, beds, FillRule.NonZero, 3),
    booleanOpD(ClipType.Difference, rings, beds, FillRule.NonZero, 3),
  ];
  return parts.flatMap((part) =>
    parity.flatMap((cells) =>
      cells.length && part.length
        ? fill(booleanOpD(ClipType.Intersection, part, cells, FillRule.NonZero, 3))
        : [],
    ),
  );
}

/** TASK-509: landuse of other owners, whose edge a railway's slope does not cross. */
const ownedLanduse = new Set(['residential', 'commercial', 'retail', 'industrial']);

/**
 * TASK-509: whether an earthwork slope fits beside a cutting or an embankment. A slope's footprint
 * runs `reach` metres out from the structure's edge; it is free when it covers no building, road or
 * junction surface, water (an area or a waterway's ribbon), track at grade, nor land of another
 * use (a residential, commercial, retail or industrial area the track itself is not in), and stays
 * inside the railway land (`landuse=railway`) the track lies in. Otherwise a retaining wall stands.
 */
function slopeRoom(city: CompiledCity, source: CityGeometry, flat: Sample[]) {
  const areas: {
    ring: Vec2[];
    inside?: (p: Vec2) => boolean;
    kind: 'block' | 'road' | 'owned' | 'railway';
  }[] = [];
  const add = (ring: Vec2[], kind: (typeof areas)[number]['kind']) => {
    if (ring.length < 3) return;
    areas.push({
      ring: distance(ring[0]!, ring.at(-1)!) < 1e-9 ? ring : [...ring, ring[0]!],
      kind,
    });
  };
  for (const f of source.context?.features ?? []) {
    if (f.kind === 'area') {
      const outer = f.rings[0]!;
      if (f.class === 'building' || f.class === 'water') add(outer, 'block');
      else if (f.class === 'landuse' && f.sub === 'railway') add(outer, 'railway');
      else if (f.class === 'landuse' && ownedLanduse.has(f.sub ?? '')) add(outer, 'owned');
    } else if (f.kind === 'line' && f.class === 'waterway')
      for (const ring of inflatePathsD(
        [f.line],
        waterwayWidthM(f) / 2,
        JoinType.Round,
        EndType.Butt,
        2,
        2,
      ))
        add(ring, 'block');
  }
  for (const r of city.roads) add(r.surface, 'road');
  for (const n of city.nodes) add(n.outline, 'road');
  const index = new Flatbush(Math.max(1, areas.length));
  for (const { ring } of areas) index.add(...bounds(ring));
  if (!areas.length) index.add(0, 0, 0, 0);
  index.finish();
  const flatIndex = new Flatbush(Math.max(1, flat.length));
  for (const { p } of flat) flatIndex.add(p.x, p.y, p.x, p.y);
  if (!flat.length) flatIndex.add(0, 0, 0, 0);
  flatIndex.finish();
  // Polygons are prepared when a footprint first reaches their box.
  const at = (p: Vec2) =>
    index.search(p.x, p.y, p.x, p.y).filter((i) => {
      const area = areas[i];
      return !!area && (area.inside ??= preparePolygon(area.ring))(p);
    });
  const onFlatBed = (p: Vec2) =>
    flatIndex.search(p.x - 2, p.y - 2, p.x + 2, p.y + 2).some((i) => {
      const q = flat[i];
      return !!q && distance(p, q.p) < q.half + 0.5;
    });
  /** Edge `a`-`b` with outward unit `u`, its slope reaching `reach` out; `track` a point on the
   * track beside it. */
  const room = (a: Vec2, b: Vec2, u: Vec2, reach: number, track: Vec2) => {
    const own = at(track);
    const railway = own.filter((i) => areas[i]!.kind === 'railway');
    for (const t of [0, 0.5, 1])
      for (const k of [0.25, 0.5, 0.75, 1]) {
        const d = k * reach + 0.3;
        const p = { x: a.x + (b.x - a.x) * t + u.x * d, y: a.y + (b.y - a.y) * t + u.y * d };
        const hits = at(p);
        if (
          hits.some((i) => areas[i]!.kind === 'block' || areas[i]!.kind === 'road') ||
          hits.some((i) => areas[i]!.kind === 'owned' && !own.includes(i)) ||
          (railway.length && !railway.some((i) => hits.includes(i))) ||
          onFlatBed(p)
        )
          return false;
      }
    return true;
  };
  /** Whether a building, a road, water or a bed at grade stands at `p`: the ground between two
   * tracks there stays (`pairBridges`). */
  const blocked = (p: Vec2) =>
    at(p).some((i) => areas[i]!.kind !== 'owned' && areas[i]!.kind !== 'railway') || onFlatBed(p);
  return Object.assign(room, { blocked });
}

/** TASK-509: no slope and no retaining wall shorter than this between the other kind. A sliver of
 * bank between walls, or a stub of wall in a bank, reads as a fault. */
const minRunM = 10;
/** Runs of edges whose `flags` equal `value` along a ring, wrapping: edge indices and length. */
function runsOf(ring: Vec2[], flags: boolean[], value: boolean) {
  const n = ring.length;
  const start = flags.findIndex((f) => f !== value);
  if (start < 0) return [];
  const runs: { edges: number[]; length: number }[] = [];
  let run: (typeof runs)[number] = { edges: [], length: 0 };
  for (let k = 1; k <= n; k++) {
    const i = (start + k) % n;
    if (flags[i] === value) {
      run.edges.push(i);
      run.length += distance(ring[i]!, ring[(i + 1) % n]!);
    } else if (run.edges.length) {
      runs.push(run);
      run = { edges: [], length: 0 };
    }
  }
  return runs;
}
/** Smooths the walls along a ring: a short wall grows into the slopes on either side to
 * `minRunM`, then every slope run still shorter than `minRunM` is walled. Walls only grow, so no
 * slope enters a footprint without room. */
function closeSlivers(ring: Vec2[], wall: boolean[]) {
  const n = ring.length;
  const out = wall.slice();
  for (const { edges, length } of runsOf(ring, wall, true)) {
    let missing = (minRunM - length) / 2;
    for (let step = 1; missing > 0 && step < n; step++) {
      const before = (edges[0]! - step + n) % n,
        after = (edges.at(-1)! + step) % n;
      out[before] = out[after] = true;
      missing -= distance(ring[after]!, ring[(after + 1) % n]!);
    }
  }
  for (const { edges, length } of runsOf(ring, out, false))
    if (length < minRunM) for (const i of edges) out[i] = true;
  return out;
}

/** Each slope foot lies out along its vertex's normal, from the slope edges beside it only, at
 * the vertex's `reach`; a vertex between two walls keeps its foot on the wall. */
function slopeFeet(
  ring: Vec2[],
  wall: boolean[],
  normal: (a: Vec2, b: Vec2) => Vec2,
  reach: (p: Vec2) => number,
  ground: (p: Vec2) => number,
) {
  const n = ring.length;
  return ring.map((p, i) => {
    const h = (n + i - 1) % n,
      e0 = wall[h] ? { x: 0, y: 0 } : normal(ring[h]!, p),
      e1 = wall[i] ? { x: 0, y: 0 } : normal(p, ring[(i + 1) % n]!);
    const r = reach(p) / (Math.hypot(e0.x + e1.x, e0.y + e1.y) || 1);
    const q = { x: p.x + (e0.x + e1.x) * r, y: p.y + (e0.y + e1.y) * r };
    return [q.x, ground(q), q.y];
  });
}

function bridgeDeck(graph: RailGraph, rail: RailHeights) {
  const bridges = samples(graph, rail, (t) => rail.grades[t.idx] === 'bridge');
  const outline = band(bridges, structure.deckM, structure.closeM);
  const triangles = cellTriangles(
    outline.rings,
    band(bridges, 0).rings,
    bridges,
    structure.deckM + structure.closeM,
  );
  return { bridges, outline, triangles };
}

const bounds = (ring: Vec2[]) => {
  const { minX, minY, maxX, maxY } = boxOf(ring);
  return [minX, minY, maxX, maxY] as const;
};

const passageScale = 1000;
function preparePassage(ring: Vec2[]) {
  const path = scalePath64(ring, passageScale);
  const outline = prepareRing([...path, path[0]!]);
  return (subject: Vec2[], box: ReturnType<typeof boxOf>) => {
    if (!outline.runs.some((run) => boxesMeet(run.box, box))) {
      // Without a boundary in the subject's box, the whole subject has one winding number.
      const { x, y } = subject[0]!;
      let winding = 0;
      for (const run of outline.runs) {
        if (run.box.maxX < x || run.box.minY > y || run.box.maxY < y) continue;
        for (let i = run.from; i < run.to; i++) {
          const a = outline.ring[i - 1]!,
            b = outline.ring[i]!;
          if (a.y > y !== b.y > y && x < a.x + ((b.x - a.x) * (y - a.y)) / (b.y - a.y))
            winding += b.y > a.y ? 1 : -1;
        }
      }
      return winding ? [subject] : [];
    }
    // Replace runs outside one side of the box with their chord. No edge entering the
    // subject changes, and the chord preserves the winding inside the box.
    const local = [path[0]!];
    const outcode = (p: Vec2) =>
      (p.x < box.minX ? 1 : p.x > box.maxX ? 2 : 0) | (p.y < box.minY ? 4 : p.y > box.maxY ? 8 : 0);
    let previous = 0,
      last = outcode(path[0]!);
    const append = (p: Vec2) => {
      const outside = outcode(p);
      if (previous & last & outside) local[local.length - 1] = p;
      else {
        local.push(p);
        previous = last;
      }
      last = outside;
    };
    for (const run of outline.runs) {
      const b = run.box;
      if (boxesMeet(b, box)) for (let i = run.from; i < run.to; i++) append(outline.ring[i]!);
      else append(outline.ring[run.to - 1]!);
    }
    const clipper = new Clipper64();
    clipper.addSubject([subject]);
    clipper.addClip([local]);
    const clipped: Vec2[][] = [];
    clipper.execute(ClipType.Intersection, FillRule.NonZero, clipped);
    return clipped;
  };
}

/** TASK-523: the walk links whose paving may meet a passage query (`railPassagesSteps`): those
 * within a track's reach. The queries are at track samples, on deck cells (a bed's half width,
 * the deck and the closing of neighbouring decks out from a track: closing stays within its
 * radius of the band it closes), at pier feet and across embedded tram beds; a link's paving
 * stays within `WALK_PAVING_REACH_M` of its line. */
function* trackWalkLinksSteps(city: CompiledCity) {
  const tracks = city.rail?.tracks ?? [];
  let n = 0;
  for (const t of tracks) n += Math.max(0, t.line.length - 1);
  if (!n) return [];
  const index = new Flatbush(n);
  for (const t of tracks) {
    const m = bedWidthM(t) / 2 + structure.deckM + structure.closeM + 2;
    for (let i = 1; i < t.line.length; i++) {
      const a = t.line[i - 1]!,
        b = t.line[i]!;
      index.add(
        Math.min(a.x, b.x) - m,
        Math.min(a.y, b.y) - m,
        Math.max(a.x, b.x) + m,
        Math.max(a.y, b.y) + m,
      );
    }
  }
  index.finish();
  yield;
  const reach = WALK_PAVING_REACH_M;
  const links: CompiledCity['walk']['links'] = [];
  let done = 0;
  for (const link of city.walk.links) {
    if (++done % 2048 === 0) yield;
    const box = boxOf(link.line);
    if (index.search(box.minX - reach, box.minY - reach, box.maxX + reach, box.maxY + reach).length)
      links.push(link);
  }
  return links;
}

/** Paved footprints and surface heights, indexed once for the deck cells and pier feet. */
export function railPassages(...args: Parameters<typeof railPassagesSteps>) {
  return finish(railPassagesSteps(...args));
}

/** `railPassages` a piece at a time (steps.ts, TASK-523). */
export function* railPassagesSteps(
  city: CompiledCity,
  source: CityGeometry,
  heights: ReturnType<typeof cityHeights>,
) {
  let done = 0;
  const surfaces: {
    id: string;
    layer: number;
    clearance: number;
    ring: Vec2[];
    height: (p: Vec2) => number;
    road?: CRoad;
    inside?: (p: Vec2) => boolean;
    clip?: ReturnType<typeof preparePassage>;
  }[] = [];
  for (const r of city.roads)
    if (r.surface.length >= 3)
      surfaces.push({
        id: r.id,
        layer: r.grade,
        clearance: 4.5,
        ring: r.surface,
        road: r,
        height: (p) => roadSurfaceAt(r, heights.roads[r.idx]!, p),
      });
  for (const n of city.nodes)
    if (n.outline.length >= 3)
      surfaces.push({
        id: n.id,
        layer: n.grade,
        clearance: 4.5,
        ring: n.outline,
        height: (p) =>
          heights.nodes[n.idx]! +
          (n.grade === 0
            ? heights.terrain.surfaceAt(p.x, p.y) - heights.terrain.groundAt(n.pos.x, n.pos.y)
            : 0),
      });
  // TASK-523: every query below lies within a track's deck reach, so only the walk near the
  // tracks counts; the whole walk's shapes come after the first frame.
  const walkSource = asMapped(source);
  const shapes =
    cachedWalkGeometry(city, walkSource) ??
    (yield* walkShapesOfSteps(city, walkSource, yield* trackWalkLinksSteps(city)));
  yield;
  for (const { link, layer, polygons } of shapes) {
    if (++done % 32 === 0) yield;
    const pitch = walkHeight(city, heights, link);
    const rise =
      link.kind === 'steps' ? Math.abs(pitch(link.line[0]!) - pitch(link.line.at(-1)!)) : 0;
    // A tread can stand a full riser above the pitch line returned by walkHeight.
    const riser = rise >= 0.3 ? rise / Math.max(2, Math.round(rise / 0.17)) : 0;
    const height = riser ? (p: Vec2) => pitch(p) + riser : pitch;
    for (const ring of polygons)
      surfaces.push({
        id: link.id,
        layer,
        clearance: 2.5,
        ring,
        height,
      });
  }
  yield;
  const index = new Flatbush(Math.max(1, surfaces.length));
  for (const { ring } of surfaces) index.add(...bounds(ring));
  yield;
  if (!surfaces.length) index.add(0, 0, 0, 0);
  index.finish();
  const contains = (s: (typeof surfaces)[number], p: Vec2) =>
    (s.inside ??= preparePolygon([...s.ring, s.ring[0]!]))(p);
  const shared = new Map<number, boolean>();
  const sharedRoadDeck = (t: Track) => {
    if (t.kind !== 'tram' || (t.form ?? 'embedded') !== 'embedded') return false;
    let carriesRoad = shared.get(t.idx);
    if (carriesRoad !== undefined) return carriesRoad;
    const s = t.lengthM / 2;
    const p = pointAtDistance(t.line, t.cumulative, s);
    const heading = headingAtDistance(t.line, t.cumulative, s);
    const half = bedWidthM(t) / 2 + structure.deckM;
    const x = Math.sin(heading) * half,
      y = Math.cos(heading) * half;
    const a = { x: p.x - x, y: p.y + y },
      b = { x: p.x + x, y: p.y - y };
    // The street and its embedded tram are on one deck if they run abreast on the same layer.
    // Lifting just the track would split the two surfaces and break the street-running tram.
    carriesRoad = index.search(...bounds([a, b])).some((i) => {
      const surface = surfaces[i];
      if (!surface?.road || surface.layer !== t.layer) return false;
      const q = nearestOnPolyline(surface.road.reference, p);
      return (
        Math.abs(q.direction.x * Math.cos(heading) + q.direction.y * Math.sin(heading)) >
          Math.cos(Math.PI / 6) &&
        (contains(surface, p) ||
          surface.ring.some((v, k) =>
            segmentIntersection(a, b, v, surface.ring[(k + 1) % surface.ring.length]!),
          ))
      );
    });
    shared.set(t.idx, carriesRoad);
    return carriesRoad;
  };
  const candidates = (ring: Vec2[]) => index.search(...bounds(ring));
  const overlaps = (ring: Vec2[], track: Track, nearby = candidates(ring)) => {
    let subject: Vec2[] | undefined;
    let box: ReturnType<typeof boxOf>;
    const unscale = 1 / passageScale;
    return nearby.flatMap((i) => {
      const s = surfaces[i];
      if (!s || s.layer >= Math.max(1, track.layer)) return [];
      if (!subject) {
        subject = scalePath64(ring, passageScale);
        box = boxOf(subject);
      }
      return (s.clip ??= preparePassage(s.ring))(subject, box)
        .map((path) => path.map(({ x, y }) => ({ x: x * unscale, y: y * unscale })))
        .filter((overlap) => Math.abs(areaD(overlap)) > 1e-6)
        .map((points) => ({ surface: s, points }));
    });
  };
  const atPavement = (t: Track, p: Vec2, h: number) => {
    const z = heights.terrain.groundAt(p.x, p.y) + h;
    return index.search(p.x, p.y, p.x, p.y).some((i) => {
      const s = surfaces[i];
      return !!s && s.layer === t.layer && contains(s, p) && Math.abs(s.height(p) - z) < 0.2;
    });
  };
  return { sharedRoadDeck, candidates, overlaps, atPavement };
}

function clearanceFloors(
  rail: RailHeights,
  heights: ReturnType<typeof cityHeights>,
  deck: ReturnType<typeof bridgeDeck>,
  passages: ReturnType<typeof railPassages>,
  raised: Sample[],
) {
  const field = heightField(rail, [...deck.bridges, ...raised]);
  const ground = (p: Vec2) => heights.terrain.groundAt(p.x, p.y);
  const floors: RailClearanceFloor[] = [];
  const known = new Map<Vec2, number>();
  for (const triangle of deck.triangles) {
    const nearby = passages.candidates(triangle);
    if (!nearby.length) continue;
    const middle = {
      x: (triangle[0]!.x + triangle[1]!.x + triangle[2]!.x) / 3,
      y: (triangle[0]!.y + triangle[1]!.y + triangle[2]!.y) / 3,
    };
    const track = deck.outline.nearest(middle).track;
    if (passages.sharedRoadDeck(track)) continue;
    const hits = passages.overlaps(triangle, track, nearby);
    if (!hits.length) continue;
    // Bound the whole cell by its highest pavement point. Allow for mesh coordinates rounded
    // to millimetres and for the chord used to draw the pavement between height samples.
    const required = Math.max(
      ...hits.flatMap(({ surface, points }) =>
        points.map((p) => surface.height(p) + surface.clearance + structure.deckDepthM + 0.03),
      ),
    );
    for (const p of triangle) {
      const height = required - ground(p);
      let base = known.get(p);
      if (base === undefined) known.set(p, (base = field(p)));
      if (height > base) floors.push({ p, layer: track.layer, height });
    }
  }
  return floors;
}

/** Whether a point lies in the open footprint, where nothing stands on the ground (trees). Made
 * apart from `buildStructures` (TASK-523): a closure made there would keep every array its
 * closures share alive with the scene. */
function cuttingTest(open: boolean, mask: Float64Array) {
  const openTriangles = mask.length / 9;
  const openIndex = new Flatbush(Math.max(1, openTriangles));
  const corner = (t: number, k: number) => ({
    x: mask[t * 9 + k * 3]!,
    y: mask[t * 9 + k * 3 + 2]!,
  });
  for (let t = 0; t < openTriangles; t++)
    openIndex.add(...bounds([0, 1, 2].map((k) => corner(t, k))));
  if (!openTriangles) openIndex.add(0, 0, 0, 0);
  openIndex.finish();
  return (p: Vec2) =>
    open &&
    openIndex.search(p.x, p.y, p.x, p.y).some(
      (t) =>
        t < openTriangles &&
        inside(
          p,
          [0, 1, 2].map((k) => corner(t, k)),
        ),
    );
}

/**
 * TASK-132: tunnel tubes, portals and cutting walls, bridge decks with parapets and piers, and
 * embankments under raised ground track. The translucent tube shows, with the tunnel's track and
 * trains, only when "See below ground" is on; the portals and cutting walls always do. A piece
 * at a time (steps.ts, TASK-523).
 */
function* buildStructuresSteps(
  city: CompiledCity,
  source: CityGeometry,
  rail: RailHeights,
  heights: ReturnType<typeof cityHeights>,
  bridge: ReturnType<typeof bridgeDeck>,
  passages: ReturnType<typeof railPassages> | undefined,
  deckRaised: Sample[],
  lifted: boolean,
) {
  let done = 0;
  const graph = city.rail!;
  const ground = (p: Vec2) => heights.terrain.groundAt(p.x, p.y);
  const solid = new Builder(),
    tube = new Builder(),
    // Earthwork slopes, drawn as the ground they border (scene.ts colours them by its cover).
    earth = new Builder();
  const { concrete, deck, pier, bank, tube: tubeColor } = structure.colors;
  // Tunnel tubes, their roof clear of the envelope but under the ground.
  const tunnels = samples(graph, rail, (t) => rail.grades[t.idx] === 'tunnel');
  yield 'tunnel samples';
  const tubes = band(tunnels, structure.tubeM);
  const roof = (p: Vec2, z: number) =>
    Math.max(z + 2, Math.min(z + railEnvelope.topM, ground(p) - railEnvelope.coverM));
  yield 'tubes band';
  for (const ring of tubes.rings)
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]!,
        b = ring[(i + 1) % ring.length]!;
      if (isCap(a, b, tubes.nearest)) continue;
      const za = ground(a) + tubes.nearest(a).h,
        zb = ground(b) + tubes.nearest(b).h;
      tube.wall(a, b, za - 0.3, roof(a, za), zb - 0.3, roof(b, zb), tubeColor);
    }
  for (const triangle of fill(tubes.rings)) {
    if (++done % 16 === 0) yield;
    const [a, b, c] = triangle.map((p) => [p.x, roof(p, ground(p) + tubes.nearest(p).h), p.y]);
    tube.triangle(a!, b!, c!, tubeColor);
  }
  // TASK-280: track at grade beside an embankment, which its slope would bury.
  yield 'tubes';
  const flat = samples(graph, rail, (t, h) => rail.grades[t.idx] !== 'tunnel' && h <= 0.2);
  let roomOf: ReturnType<typeof slopeRoom> | undefined;
  const room = (...edge: Parameters<ReturnType<typeof slopeRoom>>) =>
    (roomOf ??= slopeRoom(city, source, flat))(...edge);
  // TASK-509: the sides of a cutting beside ground track below grade: an earthwork slope where it
  // is shallow (`structure.wallFromM`) and has room (`slopeRoom`), else a retaining wall ending
  // above the ground as a parapet.
  const cuttings = samples(graph, rail, (t, h) => rail.grades[t.idx] === 'ground' && h < -0.2);
  yield 'cutting samples';
  const raised = samples(graph, rail, (t, h) => rail.grades[t.idx] === 'ground' && h > 0.2);
  // Close, nearly parallel tracks share the ground between them (`pairBridges`).
  const others = [...flat, ...cuttings, ...raised, ...bridge.bridges];
  const blocked = (p: Vec2) => (roomOf ??= slopeRoom(city, source, flat)).blocked(p);
  const cutPairs = pairBridges(cuttings, others, blocked);
  const cutting = band(cuttings, 1.5, structure.cutCloseM, [], cutPairs.quads);
  // One floor through every track in it, straight across between beds at different depths.
  const cutField = heightField(rail, cuttings, cutPairs.partners);
  const floorMemo = new Map<Vec2, number>();
  const floor = (p: Vec2) => {
    let h = floorMemo.get(p);
    if (h === undefined) floorMemo.set(p, (h = cutField(p)));
    return h;
  };
  yield 'cutting band';
  const cutSign = cutting.rings.length ? Math.sign(signedArea(largest(cutting.rings))) : 1;
  // On terrain the ground is cut open over the cutting (`openGround`), and its sides rise to the
  // cut ground's edge: the terrain's surface, not the smoother `groundAt` the tracks follow.
  const grid = heights.terrain.grid;
  const surface = (p: Vec2) => heights.terrain.surfaceAt(p.x, p.y);
  // The cutting's floor, just under the paint at the rail top, and the slope's reach out from it.
  const formation = (p: Vec2) => ground(p) + floor(p) - 0.02;
  const cutReach = grid
    ? (p: Vec2) => structure.slope * Math.max(0, surface(p) - formation(p))
    : (p: Vec2) => structure.slope * Math.max(0, 0.02 - floor(p));
  const mouths = railPortalGroups(graph, rail, tunnel.mouthM);
  let cuttingWalls = 0,
    cuttingSlopes = 0;
  // The floor between the walls or slopes, and the footprint the ground leaves open over it all.
  const mask: number[] = [];
  const open = (...points: number[][]) => {
    for (const [x, , y] of points) mask.push(x!, 0, y!);
  };
  const cuttingInner = band(cuttings, 0).rings;
  yield 'cutting inner';
  const cuttingCells = cellTriangles(
    cutting.rings,
    cuttingInner,
    cuttings,
    (q) => 1.5 + (cutPairs.partners.has(q) ? structure.pairGapM / 2 : structure.cutCloseM),
    4,
  );
  yield 'cutting cells';
  for (const [a, b, c] of cuttingCells) {
    if (++done % 16 === 0) yield;
    const [pa, pb, pc] = [a!, b!, c!].map((p) => [p.x, formation(p), p.y]);
    solid.triangle(pa!, pb!, pc!, bank);
    open(pa!, pb!, pc!);
  }
  /** On terrain: from the floor's edge `a`-`b` up to the cut ground's edge `edge` (a point
   * `t` along it), in pieces between the grid's crossings of `from`-`to` (`a`-`b` if none),
   * each open to the sky, into `target`. */
  const strip = (
    a: Vec2,
    b: Vec2,
    za: number,
    zb: number,
    edge: (p: Vec2, t: number) => number[],
    color: number,
    from = a,
    to = b,
    target = solid,
  ) => {
    const cuts = gridCrossings(from, to, grid!);
    const low = (t: number) => [a.x + (b.x - a.x) * t, za + (zb - za) * t, a.y + (b.y - a.y) * t];
    const high = (t: number) =>
      edge({ x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t }, t);
    for (let k = 1; k < cuts.length; k++) {
      const [l0, l1, h1, h0] = [
        low(cuts[k - 1]!),
        low(cuts[k]!),
        high(cuts[k]!),
        high(cuts[k - 1]!),
      ];
      target.quad(l0!, l1!, h1!, h0!, color);
      open(l0!, l1!, h1!, l0!, h1!, h0!);
    }
  };
  for (const ring of cutting.rings) {
    if (++done % 16 === 0) yield;
    const n = ring.length;
    const normal = (a: Vec2, b: Vec2) => {
      const d = distance(a, b) || 1;
      return { x: (cutSign * (b.y - a.y)) / d, y: (-cutSign * (b.x - a.x)) / d };
    };
    // The cutting's ends, and across a mouth between the tracks into it (the closed outline's
    // edge there), where no wall stands in front of the bore.
    const atMouth = (a: Vec2, b: Vec2) => {
      const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      return mouths.some(({ c, u, half }) => {
        const dx = m.x - c.x,
          dy = m.y - c.y;
        return Math.abs(dx * u.x + dy * u.y) < 3 && Math.abs(dx * u.y - dy * u.x) < half + 0.5;
      });
    };
    const cap = ring.map((a, i) => {
      const b = ring[(i + 1) % n]!;
      return isCap(a, b, cutting.nearest) || atMouth(a, b);
    });
    const wall = closeSlivers(
      ring,
      ring.map((a, i) => {
        const b = ring[(i + 1) % n]!;
        if (cap[i] || isAcross(a, b, cutting, structure.wingM)) return true;
        const reach = Math.max(cutReach(a), cutReach(b));
        if (reach > structure.slope * structure.wallFromM) return true;
        const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        return !room(a, b, normal(a, b), reach, cutting.nearest(m).p);
      }),
    );
    const top = grid ? surface : ground;
    const foot = slopeFeet(ring, wall, normal, cutReach, top);
    for (let i = 0; i < n; i++) {
      const a = ring[i]!,
        j = (i + 1) % n,
        b = ring[j]!;
      if (cap[i]) {
        // On terrain, the cut ground's edge across the cutting's end, but a tunnel's mouth.
        const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        if (grid && !atMouth(a, b) && !mouths.some((q) => distance(q.c, m) < q.half + 2.5))
          strip(a, b, formation(a), formation(b), (p) => [p.x, surface(p), p.y], bank);
        continue;
      }
      if (wall[i]) {
        solid.wall(
          a,
          b,
          formation(a) - 0.3,
          top(a) + structure.parapetM,
          formation(b) - 0.3,
          top(b) + structure.parapetM,
          concrete,
        );
        cuttingWalls++;
      } else if (grid) {
        // Split where the ground's edge bends, so the slope's top follows it.
        const [fa, fb] = [foot[i]!, foot[j]!].map(([x, , y]) => ({ x: x!, y: y! }));
        strip(
          a,
          b,
          formation(a),
          formation(b),
          (_, t) => {
            const q = { x: fa!.x + (fb!.x - fa!.x) * t, y: fa!.y + (fb!.y - fa!.y) * t };
            return [q.x, surface(q), q.y];
          },
          0,
          fa,
          fb,
          earth,
        );
        cuttingSlopes++;
      } else {
        const pa = [a.x, formation(a), a.y],
          pb = [b.x, formation(b), b.y];
        earth.quad(pa, pb, foot[j]!, foot[i]!, 0);
        open(pa, pb, foot[j]!, pa, foot[j]!, foot[i]!);
        cuttingSlopes++;
      }
      // Where a slope meets a wall, the wall's wing returns along the slope's end.
      if (!cap[j] && wall[i] !== wall[j])
        solid.triangle([b.x, formation(b), b.y], foot[j]!, [b.x, top(b), b.y], concrete);
    }
  }
  // Portals: two jambs and a lintel at the tunnel's mouth, up to a headwall above the ground; one
  // across the tracks side by side into one bore (`railPortalGroups`), clear of their envelope.
  for (const { c, u, half, members } of mouths) {
    const v = { x: -u.y, y: u.x },
      g = ground(c);
    const rails = members.map((m) => ground(m.p) + railHeightAt(rail, m.track, m.s0));
    const low = Math.min(...rails),
      lintel = Math.max(
        Math.max(...rails) + 2,
        Math.min(Math.max(...rails) + railEnvelope.topM, g - railEnvelope.coverM),
      ),
      top = Math.max(lintel + 1, g + structure.parapetM);
    if (++done % 16 === 0) yield;
    for (const side of [-1, 1])
      solid.box(
        { x: c.x + v.x * side * (half + 0.45), y: c.y + v.y * side * (half + 0.45) },
        u,
        0.5,
        0.45,
        low - 0.5,
        top,
        concrete,
      );
    solid.box(c, u, 0.5, half, lintel, top, concrete);
  }
  // TASK-260: bridge decks and the embankments under raised ground track as one structure: the
  // decks' outline, and the embankments' outline less the decks, with gaps between neighbouring
  // tracks closed; one height sheet through every track on either, so the deck surface, the
  // embankment top and the walls between them meet. Parapets and slopes stand on outer edges
  // only; where an embankment meets a deck or ends, a wall stands from the ground to its top.
  yield 'cuttings';
  const { triangles: deckTriangles, outline: decks } = bridge;
  const { bridges } = bridge;
  const bankPairs = pairBridges(raised, others, blocked);
  yield 'raised samples';
  const banks = band(raised, structure.deckM, structure.closeM, decks.rings, bankPairs.quads);
  yield 'banks band';
  const field = heightField(rail, [...bridges, ...raised], bankPairs.partners);
  // Ground track that joins an embankment after the lift can be lower than the neighbouring
  // deck. Keep the deck's original contributors so raising a profile cannot lower its sheet.
  yield 'field';
  const deckField = lifted ? heightField(rail, [...bridges, ...deckRaised]) : field;
  // Triangles share their corner objects: each corner's height once.
  const memo = new Map<Vec2, number>();
  const sheet = (p: Vec2) => {
    let h = memo.get(p);
    if (h === undefined) memo.set(p, (h = field(p)));
    return h;
  };
  const top = (p: Vec2) => ground(p) + sheet(p);
  const deckMemo = new Map<Vec2, number>();
  const deckTop = (p: Vec2) => {
    let z = deckMemo.get(p);
    if (z === undefined) deckMemo.set(p, (z = ground(p) + deckField(p)));
    return z;
  };
  const onDeck = alongRings(decks.rings),
    onBank = alongRings(banks.rings);
  for (const [a, b, c] of deckTriangles) {
    if (++done % 16 === 0) yield;
    const [za, zb, zc] = [deckTop(a!), deckTop(b!), deckTop(c!)],
      depth = structure.deckDepthM;
    solid.triangle([a!.x, za, a!.y], [b!.x, zb, b!.y], [c!.x, zc, c!.y], deck);
    solid.triangle(
      [a!.x, za - depth, a!.y],
      [c!.x, zc - depth, c!.y],
      [b!.x, zb - depth, b!.y],
      deck,
    );
  }
  yield 'decks';
  let parapets = 0;
  for (const ring of decks.rings)
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]!,
        b = ring[(i + 1) % ring.length]!;
      // The embankment's wall closes the deck's side where the two meet.
      if (onBank(a, b)) continue;
      const za = deckTop(a),
        zb = deckTop(b);
      solid.wall(a, b, za - structure.deckDepthM, za, zb - structure.deckDepthM, zb, concrete);
      if (!isAcross(a, b, decks)) {
        solid.wall(a, b, za, za + structure.parapetM, zb, zb + structure.parapetM, concrete);
        parapets++;
      }
    }
  for (const t of graph.tracks.filter((t) => rail.grades[t.idx] === 'bridge'))
    for (let s = structure.pierSpacingM / 2; s < t.lengthM; s += structure.pierSpacingM) {
      const p = pointAtDistance(t.line, t.cumulative, s),
        h = railHeightAt(rail, t, s) - structure.deckDepthM;
      const heading = headingAtDistance(t.line, t.cumulative, s);
      const u = { x: Math.cos(heading), y: Math.sin(heading) },
        half = structure.pierM / 2;
      const foot = [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ].map(([x, y]) => ({
        x: p.x + half * (x! * u.x - y! * u.y),
        y: p.y + half * (x! * u.y + y! * u.x),
      }));
      const base = ground(p);
      const obstructs = passages?.overlaps(foot, t).some(({ surface, points }) =>
        points.some((q) => {
          const z = surface.height(q);
          return z <= base + h && z + surface.clearance >= base;
        }),
      );
      // Into the water where it stands in it (owner 2026-12-19).
      if (h > 0.5 && !obstructs)
        solid.box(p, u, half, half, heights.foundationAt(p.x, p.y), base + h, pier);
    }
  yield 'parapets';
  const bankTriangles = cellTriangles(
    banks.rings,
    band(raised, 0).rings,
    raised,
    (q) =>
      structure.deckM + (bankPairs.partners.has(q) ? structure.pairGapM / 2 : structure.closeM),
    // The corrected ramps meet both an existing slope and a clearance floor. Sample their
    // embankment tops at the deck's resolution so a chord does not cut across a rail bed.
    lifted ? 2 : 4,
  );
  yield 'bank cells';
  for (const [i, [a, b, c]] of bankTriangles.entries()) {
    if (i % 2048 === 2047) yield 'banks';
    solid.triangle([a!.x, top(a!), a!.y], [b!.x, top(b!), b!.y], [c!.x, top(c!), c!.y], bank);
  }
  yield 'banks';
  let walls = 0;
  // Outward normals: the band lies on one side of every ring's direction (holes run the other
  // way round), the side the outer rings' signed area gives.
  const sign = banks.rings.length ? Math.sign(signedArea(largest(banks.rings))) : 1;
  const flatIndex = new Flatbush(Math.max(1, flat.length));
  for (const { p } of flat) flatIndex.add(p.x, p.y, p.x, p.y);
  if (!flat.length) flatIndex.add(0, 0, 0, 0);
  flatIndex.finish();
  const bankReach = (p: Vec2) => structure.slope * Math.max(0, sheet(p));
  for (const ring of banks.rings) {
    if (++done % 16 === 0) yield;
    const n = ring.length;
    const normal = (a: Vec2, b: Vec2) => {
      const d = distance(a, b) || 1;
      return { x: (sign * (b.y - a.y)) / d, y: (-sign * (b.x - a.x)) / d };
    };
    // A slope from `a`-`b` that would reach a bed at grade: a retaining wall stands instead.
    const besideFlat = (a: Vec2, b: Vec2) => {
      const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        u = normal(a, b),
        half = distance(a, b) / 2,
        reach = Math.max(bankReach(a), bankReach(b)),
        r = reach + half + 2;
      return flatIndex.search(m.x - r, m.y - r, m.x + r, m.y + r).some((i) => {
        const q = flat[i];
        if (!q) return false;
        const dx = q.p.x - m.x,
          dy = q.p.y - m.y,
          out = dx * u.x + dy * u.y;
        return (
          out > -q.half && out < reach + q.half && Math.abs(dx * u.y - dy * u.x) < half + q.half
        );
      });
    };
    // TASK-509: and one whose footprint has no room (`slopeRoom`), or higher than
    // `structure.wallFromM`, then no sliver of slope.
    const wall = closeSlivers(
      ring,
      ring.map((a, i) => {
        const b = ring[(i + 1) % n]!;
        if (onDeck(a, b) || isAcross(a, b, banks, structure.wingM) || besideFlat(a, b)) return true;
        const reach = Math.max(bankReach(a), bankReach(b));
        if (reach > structure.slope * structure.wallFromM) return true;
        const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        return !room(a, b, normal(a, b), reach, banks.nearest(m).p);
      }),
    );
    const foot = slopeFeet(ring, wall, normal, bankReach, ground);
    for (let i = 0; i < n; i++) {
      const a = ring[i]!,
        j = (i + 1) % n,
        b = ring[j]!;
      if (wall[i]) {
        solid.wall(a, b, ground(a), top(a), ground(b), top(b), concrete);
        walls++;
      } else earth.quad([a.x, top(a), a.y], [b.x, top(b), b.y], foot[j]!, foot[i]!, 0);
      // Where a slope meets a wall, the wall's wing closes the slope's end.
      if (wall[i] !== wall[j])
        solid.triangle([b.x, top(b), b.y], foot[j]!, [b.x, ground(b), b.y], concrete);
    }
  }
  yield 'bank walls';
  const solidMesh = solid.mesh(new MeshLambertMaterial({ vertexColors: true, side: DoubleSide }));
  const tubeMesh = tube.mesh(new MeshLambertMaterial({ vertexColors: true, side: DoubleSide }));
  solidMesh.name = 'rail-structures';
  tubeMesh.name = 'rail-tubes';
  // Face normals, for the ground's light; no colour: the ground's cover colours it (scene.ts).
  const earthworks = earth.positions.length
    ? new BufferGeometry().setAttribute('position', new Float32BufferAttribute(earth.positions, 3))
    : undefined;
  earthworks?.computeVertexNormals();
  // The flat ground skips the footprint by a stencil (TASK-488); terrain is cut open over it, as
  // around a building, by `openGround` (terrain.ts).
  const footprint =
    mask.length && !grid
      ? groundFootprint(
          new BufferGeometry().setAttribute('position', new Float32BufferAttribute(mask, 3)),
        )
      : undefined;
  if (footprint) footprint.name = 'rail cutting footprint';
  const opened =
    mask.length && grid
      ? booleanOpD(
          ClipType.Union,
          // Each wound alike, so no two overlapping cancel out.
          Array.from({ length: mask.length / 9 }, (_, t) => {
            const triangle = [0, 1, 2].map((k) => ({
              x: mask[t * 9 + k * 3]!,
              y: mask[t * 9 + k * 3 + 2]!,
            }));
            return areaD(triangle) < 0 ? triangle.reverse() : triangle;
          }),
          [],
          FillRule.NonZero,
          3,
        )
      : [];
  const inCutting = cuttingTest(mask.length > 0, Float64Array.from(mask));
  return {
    solidMesh,
    tubeMesh,
    footprint,
    opened,
    earthworks,
    inCutting,
    counts: {
      tunnels: tunnels.length,
      cuttings: cuttings.length,
      cuttingWalls,
      cuttingSlopes,
      bridges: bridges.length,
      decks: decks.rings.length,
      deckTriangles: deckTriangles.length,
      parapets,
      embankments: banks.rings.length,
      embankmentWalls: walls,
    },
  };
}

/** Normals pointing up, for `count` vertices. */
function upNormals(count: number) {
  const normals = new Float32Array(count * 3);
  for (let i = 1; i < normals.length; i += 3) normals[i] = 1;
  return normals;
}

export function buildRail(...args: Parameters<typeof buildRailSteps>) {
  return finish(buildRailSteps(...args));
}

/** `buildRail` a part at a time (steps.ts): 1.6 s of the 3D build in one task on a large place
 * (TASK-523). */
export function* buildRailSteps(
  city: CompiledCity,
  source: CityGeometry,
  heights: ReturnType<typeof cityHeights>,
) {
  const group = new Group();
  const { roadGrades, nodeGrades } = cityGrades(city);
  // TASK-509: on terrain, cuttings the terrain model already holds are not cut again.
  const base =
    city.rail &&
    fitCuttingsToTerrain(city.rail, railHeights(city, roadGrades, nodeGrades), heights.terrain);
  yield 'rail heights';
  let rail = base;
  const bridge = rail && bridgeDeck(city.rail!, rail);
  yield 'bridge deck';
  const passages = bridge?.triangles.length
    ? yield* railPassagesSteps(city, source, heights)
    : undefined;
  yield 'passages';
  const deckRaised =
    base && passages
      ? samples(city.rail!, base, (t, h) => base.grades[t.idx] === 'ground' && h > 0.2)
      : [];
  if (rail && bridge && passages) {
    yield;
    const sharedRoadDecks = new Set(
      city
        .rail!.tracks.filter((t) => rail!.grades[t.idx] === 'bridge' && passages.sharedRoadDeck(t))
        .map((t) => t.idx),
    );
    yield;
    const floors = clearanceFloors(rail, heights, bridge, passages, deckRaised);
    yield;
    rail = raiseRailProfiles(city.rail!, rail, floors, sharedRoadDecks, passages.atPavement);
  }
  yield 'raised';
  // Tracks above ground in one batch; tunnel track in another shown with "See below ground";
  // tram grass beds above ground in a third, lit, that a style can recolor on its own.
  // TASK-523: typed arrays, outside the JS heap (`Floats`).
  const batches = [0, 1, 2].map(() => ({
    positions: new Floats(),
    colors: new Floats(),
    /** Per vertex: 1 where the 3D track replaces the paint near the camera (`track-detail.ts`). */
    replaced: new Floats(),
    spans: [] as { pick: Pick | undefined; from: number; to: number }[],
  }));
  // TASK-220: embedded track's street paving, lit and grained as the road asphalt it continues.
  const paving = { positions: new Floats(), colors: new Floats(), uvs: new Floats() };
  const color = new Color();
  const side = new Color();
  let done = 0;
  for (const shape of railGeometry(city, source)) {
    if (++done % 32 === 0) yield 'paint';
    if (shape.only2d) continue;
    if (shape.pick?.kind === 'platform') {
      const p = city.rail!.platforms[shape.pick.platform]!;
      if (p.mode === 'rail' && p.shape.kind !== 'point') continue;
    }
    const track = shape.pick?.kind === 'track' ? city.rail!.tracks[shape.pick.track] : undefined;
    const batch = batches[track && rail!.grades[track.idx] === 'tunnel' ? 1 : shape.grass ? 2 : 0]!;
    const { positions, colors } = shape.tram === 'paving' ? paving : batch;
    const from = colors.length;
    color.setHex(shape.color);
    side.copy(color).multiplyScalar(0.72);
    const [top, foot] = (
      shape.tram ? tramHeights[shape.tram] : shape.crossing ? [0.085, 0.085] : [0.06, 0.06]
    ).map((h) => (shape.onWalk ? h + onWalkM : h)) as [number, number];
    // TASK-260: on ramps and bridges triangles split to 4 m, so the paint follows the profile (and
    // the terrain) as closely as the structures' sheet under it.
    const profile = track ? rail!.profiles[track.idx]! : undefined;
    const ramp = track && (profile!.length > 1 || rail!.grades[track.idx] === 'bridge');
    const node = shape.node === undefined ? undefined : city.rail!.nodes[shape.node]!;
    const nodeTrack = node && city.rail!.tracks[node.tracks[0]!]!;
    // TASK-357: each corner's height once; a ramp's split triangles share most corners.
    const ground = once((p: Vec2) =>
      shape.crossing
        ? heights.terrain.surfaceAt(p.x, p.y)
        : track
          ? railElevation(heights, rail!, track, profile!.length === 1 ? 0 : trackAt(track, p), p)
          : nodeTrack
            ? railElevation(
                heights,
                rail!,
                nodeTrack,
                nodeTrack.fromNode === node.idx ? 0 : nodeTrack.lengthM,
                p,
              )
            : heights.terrain.groundAt(p.x, p.y) + shape.layer * 5,
    );
    const z = (p: Vec2, offset: number) => ground(p) + offset;
    const emit = (a: Vec2, b: Vec2, c: Vec2) => {
      if (ramp) {
        const ab = distance(a, b),
          bc = distance(b, c),
          ca = distance(c, a);
        if (Math.max(ab, bc, ca) > 4) {
          if (bc > ab && bc >= ca) [a, b, c] = [b, c, a];
          else if (ca > ab && ca > bc) [a, b, c] = [c, a, b];
          const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
          emit(a, mid, c);
          emit(mid, b, c);
          return;
        }
      }
      for (const p of [c, b, a]) {
        positions.push(p.x, z(p, top), p.y);
        if (shape.tram === 'paving') paving.uvs.push(p.x / 2.56, p.y / 2.56);
        if (shape.grass) {
          const k = 1 + 0.07 * mottle(p.x, p.y);
          colors.push(color.r * k, color.g * k, color.b * k);
        } else colors.push(color.r, color.g, color.b);
      }
    };
    for (const [a, b, c, d] of shape.polygons) {
      emit(a!, b!, c!);
      if (d) emit(a!, c!, d);
    }
    // Sides of raised tram parts, a shade darker than their tops.
    if (top > foot)
      for (const ring of shape.outline ?? [])
        for (let i = 0; i < ring.length; i++) {
          const a = ring[i]!,
            b = ring[(i + 1) % ring.length]!;
          positions.push(
            ...[a.x, z(a, top), a.y, b.x, z(b, top), b.y, b.x, z(b, foot), b.y],
            ...[a.x, z(a, top), a.y, b.x, z(b, foot), b.y, a.x, z(a, foot), a.y],
          );
          for (let k = 0; k < 6; k++) colors.push(side.r, side.g, side.b);
        }
    if (shape.tram !== 'paving') {
      batch.spans.push({ pick: shape.pick, from, to: colors.length });
      const replaced =
        !shape.onWalk &&
        (shape.crossing ||
          shape.tram === 'rail' ||
          shape.tram === 'sleepers' ||
          shape.tram === 'street');
      while (batch.replaced.length < colors.length / 3) batch.replaced.push(replaced ? 1 : 0);
    }
  }
  const meshes = batches.map(({ positions, colors, replaced }, i) => {
    const geometry = new BufferGeometry()
      .setAttribute('position', new Float32BufferAttribute(positions.array(), 3))
      .setAttribute('color', new Float32BufferAttribute(colors.array(), 3))
      .setAttribute('replaced', new Float32BufferAttribute(replaced.array(), 1));
    if (i === 2) geometry.computeVertexNormals();
    const mesh = new Mesh(
      geometry,
      i === 2
        ? new MeshLambertMaterial({ vertexColors: true, side: DoubleSide })
        : new MeshBasicMaterial({ vertexColors: true, side: DoubleSide }),
    );
    // TASK-523: the paint over the road paint where they meet at one depth (ground-depth.ts).
    mesh.renderOrder = i === 2 ? flatOrder.grassBed : flatOrder.railPaint;
    group.add(mesh);
    return mesh;
  });
  const grassBed = meshes[2]!;
  grassBed.name = 'tram-grass-bed';
  grassBed.receiveShadow = true;
  if (!batches[2]!.positions.length) group.remove(grassBed);
  const below = meshes[1]!;
  below.name = 'rail-below';
  below.visible = false;
  yield 'meshes';
  const structures =
    rail &&
    bridge &&
    (yield* buildStructuresSteps(
      city,
      source,
      rail,
      heights,
      bridge,
      passages,
      deckRaised,
      rail !== base,
    ));
  yield 'structures';
  if (structures) group.add(structures.solidMesh, structures.tubeMesh);
  if (structures?.footprint) group.add(structures.footprint);
  const paintCache = new RailPaintCache(meshes[0] as Mesh<BufferGeometry, MeshBasicMaterial>);
  group.add(paintCache.mesh);
  if (paving.positions.length) {
    const mesh = new Mesh(
      new BufferGeometry()
        .setAttribute('position', new Float32BufferAttribute(paving.positions.array(), 3))
        .setAttribute('color', new Float32BufferAttribute(paving.colors.array(), 3))
        .setAttribute('uv', new Float32BufferAttribute(paving.uvs.array(), 2))
        .setAttribute(
          'normal',
          new Float32BufferAttribute(upNormals(paving.positions.length / 3), 3),
        ),
      new MeshLambertMaterial({
        vertexColors: true,
        side: DoubleSide,
        map: surfaceTexture('asphalt'),
      }),
    );
    mesh.name = 'tram-paving';
    mesh.renderOrder = flatOrder.tramPaving;
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  if (structures) {
    const material = structures.tubeMesh.material as MeshLambertMaterial;
    material.transparent = true;
    material.opacity = 0.35;
    material.depthWrite = false;
    structures.tubeMesh.renderOrder = 4;
  }
  const setBelowGround = belowGroundToggle(below, structures?.tubeMesh);
  setBelowGround(false);
  const select = railSelect(
    meshes,
    batches.map(({ colors, spans }) => ({ colors: colors.array(), spans })),
  );
  const inCutting = structures?.inCutting;
  return {
    group,
    select,
    setBelowGround,
    paintCache,
    /** The paint above ground, whose replaced parts give way to the 3D track near the camera. */
    paint: meshes[0] as Mesh<BufferGeometry, MeshBasicMaterial>,
    /** TASK-135: the tram's grass beds, one lit mesh of their own (empty when there are none). */
    grassBed,
    heights: rail,
    structures: structures?.counts,
    /** TASK-509: the ground leaves the cuttings open, where nothing stands on it. */
    opensGround: !!structures?.footprint,
    /** On terrain, the ground to cut open over the cuttings (terrain.ts `openGround`). */
    openedGround: structures?.opened ?? [],
    /** Earthwork slopes, to draw as the ground they border (scene.ts, `buildTerrainGround`). */
    earthworks: structures?.earthworks,
    inCutting: cuttingOrNone(inCutting),
  };
}

// TASK-523: what `buildRail` returns holds no closure made in it, which would keep its working
// arrays (the batches' plain arrays, the passages) alive with the scene: these are made here.
/** TASK-523: made out here, the test keeps none of the build's scope; made in `buildRailSteps`, it
 * kept the passages (55 MB on the full Lübeck square) alive with the scene. */
function cuttingOrNone(inCutting: ((p: Vec2) => boolean) | undefined) {
  return (p: Vec2) => !!inCutting?.(p);
}

function belowGroundToggle(below: Mesh, tubes: Mesh | undefined) {
  return (enabled: boolean) => {
    below.visible = enabled;
    if (tubes) tubes.visible = enabled;
  };
}

function railSelect(
  meshes: readonly Mesh[],
  batches: readonly {
    colors: Float32Array;
    spans: readonly { pick: Pick | undefined; from: number; to: number }[];
  }[],
) {
  return (pick: Pick | null) => {
    const accent = new Color(style.selection);
    batches.forEach(({ colors, spans }, i) => {
      const attribute = meshes[i]!.geometry.getAttribute('color');
      (attribute.array as Float32Array).set(colors);
      for (const span of spans)
        if (pick && JSON.stringify(span.pick) === JSON.stringify(pick))
          for (let k = span.from; k < span.to; k += 3)
            attribute.setXYZ(k / 3, accent.r, accent.g, accent.b);
      attribute.needsUpdate = true;
    });
  };
}

/** Screen-space picking follows elevated rail geometry rather than projecting to the ground. */
export function pickRail3D(
  city: CompiledCity,
  rail: RailHeights | undefined,
  screen: Vec2,
  project: (p: Vec2, heightM: number) => Vec2,
  belowGround = false,
  platforms?: Platforms3D,
): Pick | null {
  if (!city.rail || !rail) return null;
  for (const p of city.places)
    if (city.rail.platforms.some((s) => s.station === p.id)) {
      const slab = platforms?.at(p.centroid);
      const v = project(p.centroid, slab ? platformLevel(slab, p.centroid) - 0.06 : 0);
      if (Math.hypot(v.x - screen.x, v.y - screen.y) < 9) return { kind: 'place', place: p.idx };
    }
  for (const [platform, p] of city.rail.platforms.entries()) {
    const slab = platforms?.byId.get(p.id);
    if (slab) {
      if (slab.tunnel && !belowGround) continue;
      let hit = false;
      for (const ring of platforms!.outlines.get(p.id) ?? []) {
        const line = ring.map((v) => project(v, platformLevel(slab, v) - 0.06));
        if (nearestOnPolyline(line, screen).away < 4) return { kind: 'platform', platform };
        if (pointInPolygon(screen, line)) hit = !hit;
      }
      if (hit) return { kind: 'platform', platform };
      continue;
    }
    const line = (
      p.shape.kind === 'polygon'
        ? p.shape.ring
        : p.shape.kind === 'line'
          ? p.shape.line
          : [p.shape.pos]
    ).map((v) => project(v, p.layer * 5 + (p.mode === 'tram' ? tramStopSize.islandM - 0.06 : 0)));
    const { away } = nearestOnPolyline(line, screen);
    // Platforms are narrow: their centre and outline remain selectable at overview zoom.
    const centre = {
      x: line.reduce((s, p) => s + p.x, 0) / line.length,
      y: line.reduce((s, p) => s + p.y, 0) / line.length,
    };
    if (away < 4 || Math.hypot(centre.x - screen.x, centre.y - screen.y) < 5)
      return { kind: 'platform', platform };
  }
  let hit: Pick | null = null,
    best = 5;
  for (const t of city.rail.tracks) {
    if (!belowGround && rail.grades[t.idx] === 'tunnel') continue;
    const ramp = rail.profiles[t.idx]!.length > 1;
    const line = [t.line[0]!];
    for (let i = 1; i < t.line.length; i++) {
      const a = t.line[i - 1]!,
        b = t.line[i]!,
        steps = ramp ? Math.max(1, Math.ceil(distance(a, b) / 5)) : 1;
      for (let j = 1; j <= steps; j++)
        line.push({ x: a.x + ((b.x - a.x) * j) / steps, y: a.y + ((b.y - a.y) * j) / steps });
    }
    const d = nearestOnPolyline(
      line.map((p) => project(p, railHeightAt(rail, t, trackAt(t, p)))),
      screen,
    ).away;
    if (d < best) {
      best = d;
      hit = { kind: 'track', track: t.idx };
    }
  }
  return hit;
}
