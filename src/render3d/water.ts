import {
  AlwaysStencilFunc,
  BoxGeometry,
  BufferGeometry,
  Color,
  DataTexture,
  DoubleSide,
  EqualStencilFunc,
  Float32BufferAttribute,
  Group,
  InstancedMesh,
  LinearFilter,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  Object3D,
  RedFormat,
  ReplaceStencilOp,
  ShapeUtils,
  UnsignedByteType,
  Vector2,
  Vector4,
  type Material,
} from 'three';
import { Floats } from './buffers';
import { finish } from './steps';
import {
  areaD,
  booleanOpD,
  ClipType,
  EndType,
  FillRule,
  inflatePathsD,
  JoinType,
  unionD,
} from 'clipper2-ts';
import Flatbush from 'flatbush';
import {
  pointInPolygon,
  preparePolygon,
  segmentDistance,
  segmentsIntersect,
} from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { ContextFeature, Road, WalkLink } from '../schema';
import { boundsOf } from '../render/camera';
import {
  areaColour,
  contextRank,
  overWater,
  waterwayWidthM,
  type MapPalette,
} from '../render/style';
import { valueNoise } from './ground-cover';
import { currentMS, patch, waterMaterial } from './water-shader';
import type { Terrain } from './terrain';
import { structureWidth } from '../render/waterworks';
import { buildWaterworks } from './waterworks';
import {
  barriersOf,
  barrierStations,
  signedDistance,
  WINDOW_M,
  woodDam,
  type BarrierStation,
} from './water-barriers';

/**
 * TASK-488: water lies below the land behind a bank inside the water polygon's edge, so roads,
 * bridges, buildings and the land around are untouched (flat ground only; on terrain the water
 * keeps its flat drawing).
 *
 * The water areas and the waterway ribbons are united, so touching areas share no bank. Their
 * footprint marks the stencil before the ground plane draws; the ground, the flat context ground
 * and the basemap tiles skip marked pixels, so the lowered surface and its banks show through.
 * By the water's mean width W (2 × area / perimeter): the surface 0.1 W below the land (0.3 to
 * 2 m), the bank's foot 0.6 m lower; a grassy bank's run scales with its drop (`bankProfile`), a
 * beach's is 0.3 W (0.8 to 8 m), and neither reaches across to the far bank.
 *
 * Smooth banks: the united outline's corners are rounded in plan (`smoothRing`: fillets of radius
 * up to 1.5 W, 6 to 40 m, moving the edge at most 0.1 W, 0.3 to 2.5 m; 0.3 m where a building, a
 * road or a paved walk is at the edge, and not at all at a pier or a beach) before the banks are
 * built on it. What the rounding takes off the water (at its convex corners) is drawn as land
 * at ground level in the land's colour, and the footprint covers it, so the flat water the context
 * ground draws in the OSM outline never shows. Each edge, cut into pieces of at most `PIECE_M`,
 * is a wall or a slope (`bankOf`); every piece end has one profile of `ROWS` points shared by the
 * pieces on either side, so walls and slopes meet without a gap. A wall is a vertical cut under a
 * coping stone; a beach eases down from the land on a cosine (level at the top and the foot),
 * carrying the land's colour into sand, then wet sand from `DAMP_M` above the water. A grassy bank
 * (the owner, 2026-12-18: the even green ribbons were too steep and not organic) is rounded at its
 * top and at its toe, as gentle as its drop and the far shore allow, wider or narrower and leaning
 * one way or the other along the shore by a noise of position (`bankNoise`), and the land's own
 * colour easing into an earthier grass and damp earth at the water.
 */
const PIECE_M = 6;
/** The stencil bit the ground skips: the lowered water, rail cuttings and tunnel trenches. */
export const GROUND_STENCIL = 1;
const GROUND_M = -0.04;
/** TASK-512: the wet line on a quay wall: from the water up this far, this far in front of the wall
 * (dark, as wet stone is; the water's waves wet a band a few centimetres to a decimetre high). */
const CONTACT_M = 0.1;
const CONTACT_OFF_M = 0.02;
/** A quay wall's coping: this deep from the edge, its face this tall, the wall's face set back
 * under it by `COPING_LIP_M`. */
const COPING_M = 0.45;
const COPING_FACE_M = 0.15;
const COPING_LIP_M = 0.06;
/** A beach is sand down to this far above the water, then wet sand to the waterline. */
const DAMP_M = 0.3;
/** Points in each bank profile, top to foot. */
const ROWS = 8;
/** The slope's rows other than the damp line's and the waterline's, as fractions of its width. */
const SLOPE_S = [0, 0.2, 0.4, 0.6, 0.8, 1];
/** Plan rounding: arcs in steps of at most this angle and this chord. */
const ARC_STEP = (10 * Math.PI) / 180;
const ARC_CHORD_M = 4;
/** Built water, walled whatever lies beside it. */
const HARBOUR = new Set(['harbour', 'dock', 'lock', 'basin']);
/** Walks at the water's edge that make it a promenade (a `path` is taken as unpaved). */
const PAVED = new Set(['footway', 'pedestrian', 'living_street', 'steps']);
/** How near the edge a building, a road's edge, a paved walk or green land must come to count. */
const HARD_M = 3;
const WALK_M = 2.5;
/** TASK-488's rule where nothing nearer decides: a wall where a building, a road's edge (`HARD_M`
 * beyond it) or a paved walk is this near. */
const URBAN_M = 14;

/** `open`: along the cut of a place built round the camera (`clippedOutline`), no bank. */
type Bank = 'wall' | 'slope' | 'beach' | 'open';

interface Ring {
  points: Vec2[];
  widthM: number;
  /** How far the rounding may have moved the edge from the OSM outline. */
  deviationM: number;
}

export interface WaterStats {
  rings: number;
  wallM: number;
  slopeM: number;
  /** Slope feet moved toward the edge so as not to cross the far bank. */
  shortened: number;
  /** Land given back where the plan's rounding cut a corner off the water, m². */
  apronM2: number;
  triangles: number;
  buildMs: number;
  /** On terrain: the falls drawn. */
  falls?: number;
  /** The piers drawn as decks on piles, and their piles (`dockDecks`). */
  docks?: number;
  piles?: number;
}

const isPier = (f: ContextFeature) => f.class === 'landuse' && f.sub === 'pier';

const wound = (ring: Vec2[], outer: boolean) =>
  areaD(ring) > 0 === outer ? ring : [...ring].reverse();
const closed = (ring: readonly Vec2[]) => [...ring, ring[0]!];
/** TASK-523: the holes whose first point lies in `outer`, tested in its box (1 m wider than the
 * edge tolerance) first and against one closed copy of it: a copy per hole was gigabytes of
 * garbage in the full square's 3D build. The same holes in the same order. */
function holesIn<T>(outer: readonly Vec2[], holes: readonly T[], first: (hole: T) => Vec2) {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const p of outer) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  let ring: Vec2[] | undefined;
  return holes.filter((h) => {
    const p = first(h);
    if (p.x < minX - 1 || p.x > maxX + 1 || p.y < minY - 1 || p.y > maxY + 1) return false;
    return pointInPolygon(p, (ring ??= closed(outer)));
  });
}
const perimeter = (r: Vec2[]) =>
  r.reduce((s, p, i) => {
    const q = r[(i + 1) % r.length]!;
    return s + Math.hypot(q.x - p.x, q.y - p.y);
  }, 0);

/** United paths as outer rings (counter-clockwise by `areaD`) with the holes inside each. */
function polygons(united: Vec2[][]) {
  const outers = united.filter((r) => areaD(r) > 0);
  const holes = united.filter((r) => areaD(r) < 0);
  return outers.map((outer) => ({
    outer,
    holes: holesIn(outer, holes, (h) => h[0]!),
  }));
}

/** The water's united outline (outer rings counter-clockwise by `areaD`, holes clockwise). Outer
 * rings and ribbons wind one way and holes the other before the union, so a non-zero union keeps
 * holes and fills where one area overlaps another's hole. */
function waterOutline(features: readonly ContextFeature[]): Vec2[][] {
  const paths: Vec2[][] = [];
  // A dam line (not a beaver's) cuts the waterway ribbons it crosses over its crest's width, so a
  // stream does not run through the embankment: the reservoir and the stream below it are two
  // bodies on one course.
  const dams = features.flatMap((f) =>
    f.kind === 'line' && f.class === 'dam' && f.sub !== 'wood'
      ? inflatePathsD([f.line], (structureWidth(f) ?? 4) / 2, JoinType.Miter, EndType.Butt, 2, 2)
      : [],
  );
  for (const f of features) {
    if (f.kind === 'area' && f.class === 'water')
      paths.push(...f.rings.map((r, i) => wound(r.slice(0, -1), i === 0)));
    else if (f.kind === 'line' && f.class === 'waterway') {
      const ribbon = inflatePathsD(
        [f.line],
        waterwayWidthM(f) / 2,
        JoinType.Round,
        EndType.Butt,
        2,
        2,
      ).map((r) => wound(r, true));
      paths.push(
        ...(dams.length
          ? (booleanOpD(ClipType.Difference, ribbon, dams, FillRule.NonZero) as Vec2[][]).map((r) =>
              wound(r, areaD(r) > 0),
            )
          : ribbon),
      );
    }
  }
  if (!paths.length) return [];
  // A beach lies over the water at ground level: cut out of it. A pier stands over the water on
  // piles (`dockDecks`, owner 2026-12-19), which runs on under it.
  const decks = features.flatMap((f) =>
    f.kind === 'area' && overWater(f) && !isPier(f)
      ? f.rings.map((r, i) => wound(r.slice(0, -1), i === 0))
      : [],
  );
  return booleanOpD(
    ClipType.Difference,
    unionD(paths, FillRule.NonZero),
    decks,
    FillRule.NonZero,
  ) as Vec2[][];
}

/** Each polygon of the outline with its mean width. */
function outlineBodies(outline: Vec2[][]) {
  return polygons(outline).map(({ outer, holes }) => {
    const area = areaD(outer) + holes.reduce((s, h) => s + areaD(h), 0);
    const length = perimeter(outer) + holes.reduce((s, h) => s + perimeter(h), 0);
    return { outer, holes, widthM: (2 * area) / length, box: boundsOf(outer) };
  });
}
type Body = ReturnType<typeof outlineBodies>[number];
const bodyRings = (bodies: readonly Pick<Body, 'outer' | 'holes' | 'widthM'>[]) =>
  bodies.flatMap(({ outer, holes, widthM }) =>
    [outer, ...holes].map((points) => ({ points, widthM })),
  );

/** TASK-518: the outline and its rings, united once per feature list, for the water
 * (`buildWater`) and for the bridge heights (`waterLevels`). */
const outlineCache = new WeakMap<
  readonly ContextFeature[],
  { outline: Vec2[][]; rings: Omit<Ring, 'deviationM'>[]; bodies: Body[] }
>();
function outlineOf(features: readonly ContextFeature[]) {
  let cached = outlineCache.get(features);
  if (!cached) {
    const outline = waterOutline(features);
    const bodies = outlineBodies(outline);
    outlineCache.set(features, (cached = { outline, rings: bodyRings(bodies), bodies }));
  }
  return cached;
}

/** A box, x east and y south. */
interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/**
 * TASK-523: the water of the whole place's outline (`features`) within `box`, for a place built
 * round the camera: each water body keeps its whole outline's mean width, so its level is the one
 * the far water (`buildFarWater`) and the bridges (`waterLevels`) give it, and a river runs on past
 * the focus's edge at the same level, without a bank across it where its OSM areas meet. The cut
 * along the box's edges is open (`onCut`): no bank, the far water carries on beyond it.
 */
function* clippedOutline(features: readonly ContextFeature[], box: Box) {
  const rect = [
    { x: box.minX, y: box.minY },
    { x: box.maxX, y: box.minY },
    { x: box.maxX, y: box.maxY },
    { x: box.minX, y: box.maxY },
  ];
  const outline: Vec2[][] = [];
  const bodies: Pick<Body, 'outer' | 'holes' | 'widthM'>[] = [];
  for (const body of outlineOf(features).bodies) {
    const b = body.box;
    if (b.maxX < box.minX || b.minX > box.maxX || b.maxY < box.minY || b.minY > box.maxY) continue;
    if (b.minX >= box.minX && b.maxX <= box.maxX && b.minY >= box.minY && b.maxY <= box.maxY) {
      outline.push(body.outer, ...body.holes);
      bodies.push(body);
      continue;
    }
    // A piece at a time: on a large place's refocus the cuts held a frame (TASK-523).
    yield 'outline';
    const pieces = booleanOpD(
      ClipType.Intersection,
      [body.outer, ...body.holes],
      [rect],
      FillRule.NonZero,
    ) as Vec2[][];
    outline.push(...pieces);
    yield 'outline';
    for (const { outer, holes } of polygons(pieces))
      bodies.push({ outer, holes, widthM: body.widthM });
  }
  return { outline, rings: bodyRings(bodies) };
}

/** The level of water `widthM` wide (its polygon's mean width in the OSM outline), below the land:
 * 0.1 W, 0.3 to 2 m. The one formula for the drawn water and the bridges over it (TASK-518). */
const waterLevelM = (widthM: number) => -Math.min(2, Math.max(0.3, 0.1 * widthM));

/**
 * TASK-518: each water body's level and extent (`WaterLevel`), at the level `buildWater` draws it on
 * flat ground; `waterLevelAt` looks a point up. The extent is the OSM outline's polygon before the
 * plan's rounding (`smoothRing`), which moves the drawn edge by at most `deviationM` (0.3 m at a
 * built edge, at most 2.5 m elsewhere); the level and the mean width are the drawn water's.
 */
export function waterLevels(features: readonly ContextFeature[]): WaterLevel[] {
  const { rings } = outlineOf(features);
  const holes = rings.filter((r) => areaD(r.points) < 0);
  return rings
    .filter((r) => areaD(r.points) > 0)
    .map((outer) => {
      let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
      for (const p of outer.points) {
        minX = Math.min(minX, p.x);
        minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x);
        maxY = Math.max(maxY, p.y);
      }
      const inside = holesIn(outer.points, holes, (h) => h.points[0]!);
      return {
        minX,
        minY,
        maxX,
        maxY,
        y: waterLevelM(outer.widthM),
        widthM: outer.widthM,
        ring: outer.points,
        holes: inside.map((h) => h.points),
      };
    });
}

/**
 * Rounds a closed ring's corners (no repeated last point): each vertex becomes a circular fillet
 * of radius up to `radiusM`, cut back so that it moves the edge at most `deviationM(vertex)` (0
 * keeps the corner) and reaches at most half way along either edge, so fillets never overlap and
 * the curve stays within the corner's triangle. Densely mapped bends come out as one smooth curve;
 * a lone corner between long edges as a rounded corner.
 */
export function smoothRing(
  ring: readonly Vec2[],
  radiusM: number,
  deviationM: (p: Vec2) => number,
): Vec2[] {
  const pts = ring.filter((p, i) => {
    const q = ring[(i + ring.length - 1) % ring.length]!;
    return Math.hypot(p.x - q.x, p.y - q.y) > 0.01;
  });
  const n = pts.length;
  const out: Vec2[] = [];
  const push = (p: Vec2) => {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) > 0.01) out.push(p);
  };
  for (let i = 0; i < n; i++) {
    const a = pts[(i + n - 1) % n]!,
      p = pts[i]!,
      b = pts[(i + 1) % n]!;
    const l1 = Math.hypot(p.x - a.x, p.y - a.y),
      l2 = Math.hypot(b.x - p.x, b.y - p.y);
    const d1 = { x: (p.x - a.x) / l1, y: (p.y - a.y) / l1 },
      d2 = { x: (b.x - p.x) / l2, y: (b.y - p.y) / l2 };
    const cross = d1.x * d2.y - d1.y * d2.x;
    const turn = Math.atan2(Math.abs(cross), d1.x * d2.x + d1.y * d2.y);
    const deviation = turn > 0.005 && turn < Math.PI - 0.05 ? deviationM(p) : 0;
    if (deviation <= 0) {
      push(p);
      continue;
    }
    const half = turn / 2,
      tan = Math.tan(half);
    const r = Math.min(radiusM, Math.min(l1, l2) / 2 / tan, deviation / (1 / Math.cos(half) - 1));
    const t = r * tan,
      side = Math.sign(cross);
    const start = { x: p.x - d1.x * t, y: p.y - d1.y * t };
    const centre = { x: start.x - d1.y * r * side, y: start.y + d1.x * r * side };
    const vx = start.x - centre.x,
      vy = start.y - centre.y;
    const steps = Math.max(1, Math.ceil(turn / ARC_STEP), Math.ceil((r * turn) / ARC_CHORD_M));
    for (let k = 0; k <= steps; k++) {
      const angle = (side * turn * k) / steps,
        cos = Math.cos(angle),
        sin = Math.sin(angle);
      push({ x: centre.x + vx * cos - vy * sin, y: centre.y + vx * sin + vy * cos });
    }
  }
  const first = out[0]!,
    last = out[out.length - 1]!;
  if (out.length > 1 && Math.hypot(first.x - last.x, first.y - last.y) <= 0.01) out.pop();
  return out;
}

/** A spatial index of segments, each with its own reach (a road's half width): whether one lies
 * within `reach` (plus its own) of a point. */
function segmentIndex(segments: [Vec2, Vec2][], reaches: number[] = []) {
  const index = new Flatbush(Math.max(1, segments.length));
  let widest = 0;
  for (const [i, [a, b]] of segments.entries()) {
    index.add(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y));
    widest = Math.max(widest, reaches[i] ?? 0);
  }
  if (!segments.length) index.add(0, 0, 0, 0);
  index.finish();
  return {
    near: (p: Vec2, reach: number) =>
      index
        .search(
          p.x - reach - widest,
          p.y - reach - widest,
          p.x + reach + widest,
          p.y + reach + widest,
        )
        .some(
          (i) =>
            segments[i] &&
            segmentDistance(p, segments[i]![0], segments[i]![1]) < reach + (reaches[i] ?? 0),
        ),
    /** Whether `a`-`b` crosses a segment that does not touch `a`. */
    crosses: (a: Vec2, b: Vec2) =>
      index
        .search(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y))
        .some((i) => {
          const s = segments[i];
          return (
            !!s && segmentDistance(a, s[0], s[1]) > 1e-6 && segmentsIntersect(a, b, s[0], s[1])
          );
        }),
    /** How far from `a` along the unit `dir` the first segment that does not touch `a` lies (at
     * most `maxD`). */
    hit: (a: Vec2, dir: Vec2, maxD: number) => {
      const bx = a.x + dir.x * maxD,
        by = a.y + dir.y * maxD;
      let best = maxD;
      for (const i of index.search(
        Math.min(a.x, bx),
        Math.min(a.y, by),
        Math.max(a.x, bx),
        Math.max(a.y, by),
      )) {
        const s = segments[i];
        if (!s || segmentDistance(a, s[0], s[1]) <= 1e-6) continue;
        const ex = s[1].x - s[0].x,
          ey = s[1].y - s[0].y,
          wx = s[0].x - a.x,
          wy = s[0].y - a.y;
        const den = dir.x * ey - dir.y * ex;
        if (Math.abs(den) < 1e-12) continue;
        const t = (wx * ey - wy * ex) / den,
          u = (wx * dir.y - wy * dir.x) / den;
        if (t >= 0 && t < best && u >= 0 && u <= 1) best = t;
      }
      return best;
    },
  };
}
const ringSegments = (ring: Vec2[], closed: boolean) =>
  ring
    .slice(0, closed ? ring.length : -1)
    .map((p, i): [Vec2, Vec2] => [p, ring[(i + 1) % ring.length]!]);

/** The ground's colour at a point as the flat context ground draws it (the topmost land use,
 * green or parking area there, else the canvas), and whether it is green. */
function landAt(features: readonly ContextFeature[], palette: MapPalette) {
  const rank = contextRank;
  const areas = features.filter(
    (f): f is Extract<ContextFeature, { kind: 'area' }> =>
      f.kind === 'area' &&
      (f.class === 'green' || f.class === 'parking' || f.class === 'landuse') &&
      !overWater(f),
  );
  const index = new Flatbush(Math.max(1, areas.length));
  for (const f of areas) {
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const p of f.rings[0]!) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
    index.add(minX, minY, maxX, maxY);
  }
  if (!areas.length) index.add(0, 0, 0, 0);
  index.finish();
  return (p: Vec2) => {
    let best: (typeof areas)[number] | undefined;
    for (const i of index.search(p.x, p.y, p.x, p.y)) {
      const f = areas[i];
      if (
        f &&
        (!best || rank(f) >= rank(best)) &&
        pointInPolygon(p, f.rings[0]!) &&
        !f.rings.slice(1).some((hole) => pointInPolygon(p, hole))
      )
        best = f;
    }
    const colour = !best ? palette.background : areaColour(best, palette, true);
    return { colour, green: best?.class === 'green' };
  };
}

/** Triangles of polygons given as united paths. */
function triangulate(united: Vec2[][]) {
  const triangles: Vec2[][] = [];
  for (const { outer, holes } of polygons(united)) {
    const all = [outer, ...holes].flat();
    const vectors = [outer, ...holes].map((ring) => ring.map((p) => new Vector2(p.x, p.y)));
    for (const triangle of ShapeUtils.triangulateShape(vectors[0]!, vectors.slice(1)))
      triangles.push(triangle.map((i) => all[i]!));
  }
  return triangles;
}

/** A float array that grows as triples are added (the banks run to a few hundred thousand). */
function triples() {
  let data = new Float32Array(3 << 12),
    length = 0;
  return {
    push(a: number, b: number, c: number) {
      if (length + 3 > data.length) {
        const grown = new Float32Array(data.length * 2);
        grown.set(data);
        data = grown;
      }
      data[length++] = a;
      data[length++] = b;
      data[length++] = c;
    },
    get length() {
      return length;
    },
    get data() {
      return data.subarray(0, length);
    },
  };
}

const ease = (s: number) => (1 - Math.cos(Math.PI * s)) / 2;
/** The fraction of a slope's width at which the cosine has dropped `d` of its depth. */
const easeAt = (d: number) => Math.acos(1 - 2 * Math.min(1, Math.max(0, d))) / Math.PI;

/** A bank's low-frequency variation at a point, about 0 to 1: two octaves (about 40 m and 13 m) of
 * the ground cover's value noise, a different field for each `seed`, the same on every build. */
export const bankNoise = (p: Vec2, seed: number) =>
  0.65 * valueNoise(p.x / 40 + seed * 17.3, p.y / 40 - seed * 9.1) +
  0.35 * valueNoise(p.x / 13 - seed * 5.7, p.y / 13 + seed * 11.9);

/** A grassy bank's run per metre of drop to the water (a mean gradient of 1 in 2.5), its least and
 * greatest run, the share of the way to the far shore (or an island) one bank may take, and how
 * much of its gradient its normals show. */
const BANK_RUN = 2.5;
const BANK_MIN_M = 1.2;
const BANK_MAX_M = 14;
const BANK_ROOM = 0.3;
const BANK_SHADE = 0.6;
/** How much wider a grassy bank may grow per metre along the shore. */
const BANK_SPREAD = 0.5;
/** The natural bank's rows above its foot, as fractions of the way from its top to the water. */
const BANK_T = [0, 0.14, 0.3, 0.47, 0.64, 0.82, 1];

/**
 * A grassy bank's profile (the 'slope' bank): from its top on the land down to the waterline, a
 * cubic that leaves the top at the ground's own fall toward the water (a convex shoulder, no crease)
 * and meets the water at a shallow angle (a concave toe), then on under the water to its foot 0.6 m
 * below it. Its run scales with the drop (`BANK_RUN`, `BANK_MIN_M` to `BANK_MAX_M`), and `noise`
 * (three values in [0, 1), from `bankNoise`) varies the run (0.7 to 1.35 times), how the curve
 * leans toward its shoulder or its toe, and the toe's angle, so the bank changes along the shore.
 * `roomM` caps the whole run, the foot's included (`BANK_ROOM` of the way to the far shore).
 * Rows: `u` across from the top, `y`, and `dy` (the profile's gradient there, for its normals).
 */
export function bankProfile(
  top: number,
  waterM: number,
  groundFall: number,
  noise: readonly number[],
  roomM = Infinity,
) {
  const drop = Math.max(0.05, top - waterM);
  let run = Math.min(BANK_MAX_M, Math.max(BANK_MIN_M, BANK_RUN * drop * (0.7 + 0.65 * noise[0]!)));
  let under = Math.min(0.5 * run, (0.6 * run) / drop);
  const fit = Math.min(1, Math.max(0, roomM) / (run + under));
  run *= fit;
  under *= fit;
  // In t (0 at the top, 1 at the waterline) with g(t) the share of the drop: g' at the top from
  // the ground's fall, at the toe 0.15 to 0.45 of the mean gradient. A lean t + k t (1 - t), k in
  // ±0.45, moves the steepest part up toward the shoulder or down toward the toe; both keep the
  // cubic monotonic (end gradients under three times the mean).
  const mean = drop / Math.max(run, 1e-6);
  const k = 0.9 * (noise[1]! - 0.5);
  const m0 = Math.min(0.9, Math.max(0, groundFall) / mean / (1 + k)),
    m1 = 0.15 + 0.3 * noise[2]!;
  const rows = BANK_T.map((t) => {
    const s = t + k * t * (1 - t),
      ds = 1 + k * (1 - 2 * t);
    const g = (s ** 3 - 2 * s ** 2 + s) * m0 + (3 * s ** 2 - 2 * s ** 3) + (s ** 3 - s ** 2) * m1;
    const dg = (3 * s ** 2 - 4 * s + 1) * m0 + (6 * s - 6 * s ** 2) + (3 * s ** 2 - 2 * s) * m1;
    return { u: t * run, y: top - drop * g, dy: -mean * dg * ds };
  });
  const toe = rows.at(-1)!.dy;
  rows.push({ u: run + under, y: waterM - 0.6, dy: under > 1e-6 ? -0.6 / under : toe });
  return { rows, run, fitted: fit < 1 };
}

export function buildWater(...args: Parameters<typeof buildWaterSteps>) {
  return finish(buildWaterSteps(...args));
}

/** `buildWater` a ring at a time (steps.ts): a place built round the camera builds its next
 * focus's water while the last one draws (TASK-523). */
export function* buildWaterSteps(
  roads: Record<string, Road>,
  features: readonly ContextFeature[],
  palette: MapPalette,
  walks: readonly WalkLink[] = [],
  terrain?: Terrain,
  /** TASK-523: a place built round the camera: the whole place's features, and the focus's box
   * the water is cut to (`clippedOutline`). Flat ground only: the terrain's water model is the
   * whole place's. */
  clip?: { features: readonly ContextFeature[]; box: Box },
) {
  const start = performance.now();
  if (clip && terrain?.grid) throw new Error('buildWater: a focus cut on terrain is not supported');
  const { outline, rings: outlineRings } = clip
    ? yield* clippedOutline(clip.features, clip.box)
    : outlineOf(features);
  // On terrain the water follows the ground (`terrainWater`): the terrain cuts the outline out of
  // its ground, so the rings are not rounded and nothing is given back.
  const model = terrain?.grid ? terrainWater(features, terrain) : undefined;
  const ringBody = polygons(outline).flatMap(({ holes }, b) => [b, ...holes.map(() => b)]);
  // A point on the cut, and an edge along it: kept sharp and left open.
  const cutM = 0.05;
  const onCut = (p: Vec2) =>
    !!clip &&
    (Math.abs(p.x - clip.box.minX) < cutM ||
      Math.abs(p.x - clip.box.maxX) < cutM ||
      Math.abs(p.y - clip.box.minY) < cutM ||
      Math.abs(p.y - clip.box.maxY) < cutM);
  const open = (a: Vec2, b: Vec2) =>
    !!clip &&
    ((Math.abs(a.x - clip.box.minX) < cutM && Math.abs(b.x - clip.box.minX) < cutM) ||
      (Math.abs(a.x - clip.box.maxX) < cutM && Math.abs(b.x - clip.box.maxX) < cutM) ||
      (Math.abs(a.y - clip.box.minY) < cutM && Math.abs(b.y - clip.box.minY) < cutM) ||
      (Math.abs(a.y - clip.box.maxY) < cutM && Math.abs(b.y - clip.box.maxY) < cutM));
  yield 'outline';
  const buildings = features.flatMap((f) =>
    f.kind === 'area' && f.class === 'building' ? ringSegments(f.rings[0]!, false) : [],
  );
  const roadSegments = Object.values(roads).flatMap((road) =>
    ringSegments(road.centerline, false).map((s) => ({
      s,
      half:
        Math.abs(road.lateralOffsetM ?? 0) +
        (road.lanes ?? []).reduce((sum, lane) => sum + lane.widthM, 0) / 2,
    })),
  );
  // What makes an edge built whatever grows beside it: a building, a road's carriageway or a
  // paved walk at the edge.
  const paved = walks.flatMap((w) => (PAVED.has(w.kind) ? ringSegments(w.line, false) : []));
  // TASK-523 (Phase E): an index a step, as the whole focus is built while the view draws.
  yield 'indexes';
  const hard = segmentIndex(
    [...roadSegments.map((r) => r.s), ...buildings, ...paved],
    [
      ...roadSegments.map((r) => r.half + HARD_M),
      ...buildings.map(() => HARD_M),
      ...paved.map(() => WALK_M),
    ],
  );
  const areaEdges = (keep: (f: ContextFeature) => boolean) =>
    segmentIndex(
      features.flatMap((f) =>
        f.kind === 'area' && keep(f) ? f.rings.flatMap((ring) => ringSegments(ring, false)) : [],
      ),
    );
  yield 'indexes';
  const piers = areaEdges((f) => f.class === 'landuse' && f.sub === 'pier'),
    beaches = areaEdges((f) => overWater(f) && f.sub !== 'pier' && f.sub !== 'dam'),
    harbours = areaEdges((f) => f.class === 'water' && HARBOUR.has(f.sub ?? ''));
  yield 'indexes';
  const greens = areaEdges((f) => f.class === 'green');
  yield 'indexes';
  const canalLines = features.flatMap((f) =>
    f.kind === 'line' && f.class === 'waterway' && f.sub === 'canal'
      ? ringSegments(f.line, false).map((s) => ({ s, half: waterwayWidthM(f) / 2 }))
      : [],
  );
  const canalAreas = areaEdges((f) => f.class === 'water' && f.sub === 'canal');
  const canalRibbons = segmentIndex(
    canalLines.map((c) => c.s),
    canalLines.map((c) => c.half),
  );
  yield 'indexes';
  const land = landAt(features, palette);
  yield 'indexes';

  // The plan: every ring rounded, keeping the mean width of the polygon it bounds in the OSM
  // outline. A rounding stays within its corner's triangle, so rings that did not cross do not.
  const rings: { points: Vec2[]; widthM: number; deviationM: number }[] = [];
  for (const { points, widthM } of outlineRings) {
    if (model) {
      rings.push({ points, widthM, deviationM: 0 });
      continue;
    }
    yield 'rounding';
    const deviation = Math.min(2.5, Math.max(0.3, 0.1 * widthM));
    const rounded = smoothRing(points, Math.min(40, Math.max(6, 1.5 * widthM)), (p) =>
      onCut(p) || piers.near(p, 1) || beaches.near(p, 1) ? 0 : hard.near(p, 0) ? 0.3 : deviation,
    );
    rings.push({ points: rounded, widthM, deviationM: deviation });
  }
  const shore = segmentIndex(
    rings.flatMap((ring) => ringSegments(ring.points, true).filter(([a, b]) => !open(a, b))),
  );

  /** A pier's side is a wall and a beach slopes in sand. Then a building, a road or a paved
   * walk at the edge, or a harbour, dock, lock or basin, walls it; green land at the edge slopes
   * it; a canal is walled; else TASK-488's rule: a wall where a road or a building is near. */
  const bankOf = (middle: Vec2, n: Vec2, slack: number, beside: { green: boolean }): Bank => {
    if (piers.near(middle, 1)) return 'wall';
    if (beaches.near(middle, 1)) return 'beach';
    if (hard.near(middle, 0) || harbours.near(middle, 1 + slack)) return 'wall';
    if (
      beside.green ||
      greens.near(middle, HARD_M + slack) ||
      land({ x: middle.x - n.x * HARD_M, y: middle.y - n.y * HARD_M }).green
    )
      return 'slope';
    if (canalAreas.near(middle, 1 + slack) || canalRibbons.near(middle, 1 + slack)) return 'wall';
    return hard.near(middle, URBAN_M - HARD_M) ? 'wall' : 'slope';
  };

  const positions = triples(),
    normals = triples(),
    colours = triples(),
    contact = new Floats();
  const c = (hex: number) => new Color(hex);
  const wall = c(palette.context.waterWall),
    copingTop = c(palette.context.waterCoping),
    copingSide = copingTop.clone().multiplyScalar(0.85),
    grass = c(palette.context.waterBank),
    earth = c(palette.context.waterEarth),
    sand = c(palette.context.landuseSub.beach!);
  const wetEarth = earth.clone().multiplyScalar(0.72),
    mud = earth.clone().multiplyScalar(0.55),
    wetSand = sand.clone().multiplyScalar(0.8),
    sunkSand = sand.clone().multiplyScalar(0.62),
    bankGrass = grass.clone().lerp(earth, 0.3).multiplyScalar(0.92);
  const stats: WaterStats = {
    rings: rings.length,
    wallM: 0,
    slopeM: 0,
    shortened: 0,
    apronM2: 0,
    triangles: 0,
    buildMs: 0,
  };
  /** A triangle facing `facing` (it is wound so, for the double-sided material's normals). */
  const triangle = (
    corners: readonly (readonly [number, number, number])[],
    facing: readonly [number, number, number],
    normalsOf: readonly (readonly [number, number, number])[] | undefined,
    tones: readonly Color[],
  ) => {
    const [a, b, d] = corners as [
      readonly [number, number, number],
      readonly [number, number, number],
      readonly [number, number, number],
    ];
    const ux = b[0] - a[0],
      uy = b[1] - a[1],
      uz = b[2] - a[2],
      vx = d[0] - a[0],
      vy = d[1] - a[1],
      vz = d[2] - a[2];
    const gx = uy * vz - uz * vy,
      gy = uz * vx - ux * vz,
      gz = ux * vy - uy * vx;
    const length = Math.sqrt(gx * gx + gy * gy + gz * gz);
    if (length < 1e-9) return;
    const flip = gx * facing[0] + gy * facing[1] + gz * facing[2] < 0;
    const sign = flip ? -1 / length : 1 / length;
    const flat = [gx * sign, gy * sign, gz * sign] as const;
    for (let j = 0; j < 3; j++) {
      const i = flip && j ? 3 - j : j;
      const p = corners[i]!,
        n = normalsOf?.[i] ?? flat,
        tone = tones[i]!;
      positions.push(p[0], p[1], p[2]);
      normals.push(n[0], n[1], n[2]);
      colours.push(tone.r, tone.g, tone.b);
    }
  };

  const levelOf = new Map<Ring, number>();
  /** The land colour beside each piece, for the land given back at the rounded corners. */
  const sides: { at: Vec2; colour: Color }[] = [];
  /** A bank profile's rows from its top down to its foot, 0.6 m below the water. */
  const profileRows = (top: number, waterM: number) => {
    const footM = waterM - 0.6;
    const depth = (y: number) => (top - y) / (top - footM);
    const dampS = easeAt(depth(waterM + DAMP_M)),
      waterS = easeAt(depth(waterM));
    const slopeS = [...SLOPE_S.slice(0, -1), dampS, waterS, 1].sort((a, b) => a - b);
    const faceM = COPING_M - COPING_LIP_M,
      lipM = top - COPING_FACE_M;
    const wallRows: [number, number][] = [
      [0, top],
      [COPING_M, top],
      [COPING_M, lipM],
      [faceM, lipM],
      ...Array.from({ length: ROWS - 4 }, (_, k): [number, number] => [
        faceM,
        lipM + ((footM - lipM) * (k + 1)) / (ROWS - 4),
      ]),
    ];
    return { top, footM, slopeS, wallRows };
  };
  /** Where an edge is cut into pieces: every `PIECE_M`, and on terrain also where it crosses the
   * ground's grid lines and folds (so the bank's top lies on the ground) and a fall's station. */
  const edgeCuts = (a: Vec2, b: Vec2, count: number, body: number) => {
    const ts = Array.from({ length: count }, (_, k) => k / count);
    if (!model) return ts;
    const grid = terrain!.grid!;
    const cross = (va: number, vb: number, origin: number) => {
      const lo = Math.ceil((Math.min(va, vb) - origin) / grid.cellM),
        hi = Math.floor((Math.max(va, vb) - origin) / grid.cellM);
      for (let k = lo; k <= hi && va !== vb; k++)
        ts.push((origin + k * grid.cellM - va) / (vb - va));
    };
    cross(a.x, b.x, grid.originM.x);
    cross(a.y, b.y, grid.originM.y);
    cross(a.x + a.y, b.x + b.y, grid.originM.x + grid.originM.y);
    const wa = model.at(body, a),
      wb = model.at(body, b);
    if (wa.course !== undefined && wa.course === wb.course && wa.s !== wb.s)
      for (const f of model.courses[wa.course]!.falls) {
        // A barrier's fall where the edge crosses its line, else where it passes its station.
        const da = f.barrier?.side(a),
          db = f.barrier?.side(b);
        ts.push(
          da !== undefined && db !== undefined && da < 0 !== db < 0
            ? da / (da - db)
            : (f.s - wa.s!) / (wb.s! - wa.s!),
        );
      }
    return [...new Set(ts.filter((t) => t >= 0 && t < 1 - 1e-6))].sort((x, y) => x - y);
  };
  for (let r = 0; r < rings.length; r++) {
    yield 'sides';
    const ring = rings[r]!;
    const body = ringBody[r]!;
    const flatM = waterLevelM(ring.widthM);
    const waterAt = (p: Vec2) => (model ? model.at(body, p).level : flatM);
    const topAt = (p: Vec2) => (model ? terrain!.surfaceAt(p.x, p.y) + TERRAIN_TOP_M : GROUND_M);
    const slopeM = Math.min(8, Math.max(0.8, 0.3 * ring.widthM));
    levelOf.set(ring, flatM);
    // Water lies left of travel (outer rings counter-clockwise by `areaD`, holes clockwise), so
    // the inward normal is (-dy, dx).
    const pieces: { a: Vec2; n: Vec2; bank: Bank; land: Color; level: number }[] = [];
    const pts = ring.points;
    for (let i = 0; i < pts.length; i++) {
      if (i % 200 === 199) yield 'banks';
      const a = pts[i]!,
        b = pts[(i + 1) % pts.length]!;
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      if (!length) continue;
      const n = { x: -(b.y - a.y) / length, y: (b.x - a.x) / length };
      if (open(a, b)) {
        pieces.push({ a, n, bank: 'open', land: c(0), level: flatM });
        continue;
      }
      const count = Math.ceil(length / PIECE_M);
      const cuts = edgeCuts(a, b, count, body);
      for (let k = 0; k < cuts.length; k++) {
        const t0 = cuts[k]!,
          t1 = cuts[k + 1] ?? 1;
        const p = model
          ? { x: a.x + (b.x - a.x) * t0, y: a.y + (b.y - a.y) * t0 }
          : { x: a.x + ((b.x - a.x) * k) / count, y: a.y + ((b.y - a.y) * k) / count };
        const middle = model
          ? { x: a.x + ((b.x - a.x) * (t0 + t1)) / 2, y: a.y + ((b.y - a.y) * (t0 + t1)) / 2 }
          : {
              x: a.x + ((b.x - a.x) * (k + 0.5)) / count,
              y: a.y + ((b.y - a.y) * (k + 0.5)) / count,
            };
        // The land 1.5 m beyond the edge: its colour tops the bank.
        const beside = land({ x: middle.x - n.x * 1.5, y: middle.y - n.y * 1.5 });
        const bank = bankOf(middle, n, ring.deviationM, beside);
        const colour = c(beside.colour);
        pieces.push({ a: p, n, bank, land: colour, level: waterAt(middle) });
        sides.push({ at: middle, colour });
        const pieceM = model ? length * (t1 - t0) : length / count;
        if (bank === 'wall') stats.wallM += pieceM;
        else stats.slopeM += pieceM;
      }
    }
    yield 'banks';
    // Each piece start's profile, along the mean of its two pieces' normals (mitred): a wall's
    // where either piece is walled; a beach's where both are beaches, its width halved until its
    // foot crosses no shore; else a grassy bank's (`bankProfile`), its run at most `BANK_ROOM` of
    // the way to the far shore or an island and widening along the shore by at most `BANK_SPREAD`
    // a metre (from a wall's foot too), so a cap or a wall does not step it. On terrain its top is
    // the ground's and its foot lies below the lower of the two pieces' water, so a bank reaches
    // below the pool under a fall.
    const plans = pieces.map((piece, i) => {
      const before = pieces[(i - 1 + pieces.length) % pieces.length]!;
      const top = topAt(piece.a);
      const waterM = Math.min(piece.level, before.level, top - 0.1);
      const nx = piece.n.x + before.n.x,
        ny = piece.n.y + before.n.y;
      const length = Math.hypot(nx, ny);
      // A bank's end at the cut lies along the cut (the open edge's direction, into the water).
      const cut = piece.bank === 'open' ? piece : before.bank === 'open' ? before : undefined;
      const along = cut
        ? {
            x: (cut === piece ? 1 : -1) * cut.n.y,
            y: (cut === piece ? -1 : 1) * cut.n.x,
          }
        : length < 1e-6
          ? piece.n
          : { x: nx / length, y: ny / length };
      const mitre = cut ? 1 : 1 / Math.max(0.5, length / 2);
      const walled = piece.bank === 'wall' || before.bank === 'wall';
      const grassy = !walled && (piece.bank === 'slope' || before.bank === 'slope');
      const noise = [1, 2, 3, 4].map((seed) => bankNoise(piece.a, seed));
      // How far the ground falls toward the water a metre back from the top.
      const groundFall = model
        ? terrain!.surfaceAt(piece.a.x - along.x, piece.a.y - along.y) -
          terrain!.surfaceAt(piece.a.x, piece.a.y)
        : 0;
      let reach = walled ? COPING_M : 0;
      const free = grassy ? bankProfile(top, waterM, groundFall, noise) : undefined;
      if (free) {
        const wanted = free.rows.at(-1)!.u;
        reach = Math.min(
          wanted,
          (BANK_ROOM * shore.hit(piece.a, along, (wanted * mitre) / BANK_ROOM + 1)) / mitre,
        );
      }
      return { piece, top, waterM, along, mitre, walled, grassy, noise, groundFall, reach, free };
    });
    for (const step of [1, -1])
      for (let k = 0; k < 2 * plans.length; k++) {
        const i = step > 0 ? k % plans.length : plans.length - 1 - (k % plans.length);
        const plan = plans[i]!,
          last = plans[(i - step + plans.length) % plans.length]!;
        if (!plan.grassy || (!last.grassy && !last.walled)) continue;
        const gap = Math.hypot(plan.piece.a.x - last.piece.a.x, plan.piece.a.y - last.piece.a.y);
        plan.reach = Math.min(plan.reach, last.reach + BANK_SPREAD * gap);
      }
    const profiles = plans.map((plan) => {
      const { piece, top, waterM, along, mitre, walled, grassy, noise } = plan;
      const { footM, slopeS, wallRows } = profileRows(top, waterM);
      let rows: [number, number][];
      /** Each row's gradient across the bank, where it is known. */
      let gradients: number[] | undefined;
      let ts = slopeS;
      if (walled) rows = wallRows.map(([u, y]) => [u * mitre, y]);
      else if (grassy) {
        const profile =
          plan.reach < plan.free!.rows.at(-1)!.u
            ? bankProfile(top, waterM, plan.groundFall, noise, plan.reach)
            : plan.free!;
        if (profile.fitted) stats.shortened++;
        rows = profile.rows.map((r) => [r.u * mitre, r.y]);
        // Shaded as if a little gentler than built (`BANK_SHADE`): a bank turned to the sun
        // otherwise stands out of the land as a bright band.
        gradients = profile.rows.map((r) => (BANK_SHADE * r.dy) / mitre);
        ts = [...BANK_T, 1];
      } else {
        let d = slopeM * mitre,
          tries = 0;
        while (
          tries < 4 &&
          shore.crosses(piece.a, { x: piece.a.x + along.x * d, y: piece.a.y + along.y * d })
        ) {
          d /= 2;
          tries++;
        }
        if (tries) stats.shortened++;
        if (tries === 4) d = 0;
        rows = slopeS.map((s) => [s * d, top + (footM - top) * ease(s)]);
      }
      const points = rows.map(
        ([u, y]) => [piece.a.x + along.x * u, y, piece.a.y + along.y * u] as const,
      );
      // Smooth normals down the profile: from its gradient, or across it from its neighbouring
      // rows.
      const shading = rows.map((_, r) => {
        let du: number, dy: number;
        if (gradients) [du, dy] = [1, gradients[r]!];
        else {
          const [u0, y0] = rows[Math.max(0, r - 1)]!,
            [u1, y1] = rows[Math.min(rows.length - 1, r + 1)]!;
          [du, dy] = [u1 - u0, y1 - y0];
        }
        const l = Math.sqrt(du * du + dy * dy);
        return l < 1e-9
          ? ([0, 1, 0] as const)
          : ([(along.x * -dy) / l, du / l, (along.y * -dy) / l] as const);
      });
      return { along, points, shading, walled, slopeS: ts, waterM, drop: top - waterM, noise };
    });
    yield 'banks';
    /** A beach: the land's colour into sand, then wet sand from `DAMP_M` above the water. A grassy
     * bank: the land's colour at its top easing into a grass a little earthier and darker than the
     * land's (by `noise`, so it varies along the shore), then damp earth over a band that deepens
     * with the drop. */
    const slopeTone = (
      bank: Bank,
      landColour: Color,
      s: number,
      y: number,
      profile: { waterM: number; drop: number; noise: readonly number[] },
    ) => {
      const { waterM } = profile;
      if (bank === 'beach') {
        const top = landColour.clone().lerp(sand, Math.min(1, s / 0.35));
        if (y >= waterM + DAMP_M - 1e-6) return top;
        if (y >= waterM - 1e-6) return sand.clone().lerp(wetSand, (waterM + DAMP_M - y) / DAMP_M);
        return sunkSand;
      }
      if (y < waterM - 1e-6) return mud;
      const n = profile.noise[3]!;
      const body = landColour
        .clone()
        .lerp(bankGrass, 0.15 + 0.25 * n)
        .multiplyScalar(0.9 - 0.06 * n);
      const blend = Math.min(1, Math.max(0, (s - 0.08) / 0.6));
      const tone = landColour.clone().lerp(body, blend * blend * (3 - 2 * blend));
      const dampM = Math.min(0.9, 0.25 + 0.15 * profile.drop);
      const damp = Math.min(1, Math.max(0, (waterM + dampM - y) / dampM));
      return tone.lerp(wetEarth, 0.9 * damp * damp);
    };
    for (let i = 0; i < pieces.length; i++) {
      const piece = pieces[i]!;
      // TASK-523 (Phase E): a long river's banks, some pieces a step.
      if (i % 200 === 199) yield 'banks';
      if (piece.bank === 'open') continue;
      const from = profiles[i]!,
        to = profiles[(i + 1) % pieces.length]!;
      const facing = [piece.n.x, 0.3, piece.n.y] as const;
      if (piece.bank === 'wall') {
        // The coping's top, face and underside, then the wall's face in one (its rows are there
        // only to meet a slope's).
        for (const [k, next] of [
          [0, 1],
          [1, 2],
          [2, 3],
          [3, ROWS - 1],
        ] as const) {
          const tone = k === 0 ? copingTop : k < 3 ? copingSide : wall;
          const quad = [
            from.points[k]!,
            to.points[k]!,
            to.points[next]!,
            from.points[next]!,
          ] as const;
          const up = k === 0 ? ([0, 1, 0] as const) : facing;
          triangle([quad[0], quad[1], quad[2]], up, undefined, [tone, tone, tone]);
          triangle([quad[0], quad[2], quad[3]], up, undefined, [tone, tone, tone]);
        }
        // TASK-512: the wet line where the water meets the wall, for the reflective look.
        const [ca, cb] = [from, to].map((p) => {
          const at = p.points[ROWS - 1]!;
          return [at[0] + p.along.x * CONTACT_OFF_M, at[2] + p.along.y * CONTACT_OFF_M] as const;
        }) as [readonly [number, number], readonly [number, number]];
        for (const [[x, z], y] of [
          [ca, piece.level],
          [cb, piece.level],
          [cb, piece.level + CONTACT_M],
          [ca, piece.level],
          [cb, piece.level + CONTACT_M],
          [ca, piece.level + CONTACT_M],
        ] as const)
          contact.push(x, y, z);
        continue;
      }
      const tones = (p: typeof from) =>
        p.points.map((point, r) => slopeTone(piece.bank, piece.land, p.slopeS[r]!, point[1], p));
      const fromTones = tones(from),
        toTones = tones(to);
      for (let k = 0; k < ROWS - 1; k++) {
        const quad = [
          from.points[k]!,
          to.points[k]!,
          to.points[k + 1]!,
          from.points[k + 1]!,
        ] as const;
        const shades = [
          from.shading[k]!,
          to.shading[k]!,
          to.shading[k + 1]!,
          from.shading[k + 1]!,
        ] as const;
        const tones = [fromTones[k]!, toTones[k]!, toTones[k + 1]!, fromTones[k + 1]!] as const;
        triangle(
          [quad[0], quad[1], quad[2]],
          [0, 1, 0],
          [shades[0], shades[1], shades[2]],
          [tones[0], tones[1], tones[2]],
        );
        triangle(
          [quad[0], quad[2], quad[3]],
          [0, 1, 0],
          [shades[0], shades[2], shades[3]],
          [tones[0], tones[2], tones[3]],
        );
      }
    }
  }
  // The land the rounding gave back (water in the OSM outline, land beside the rounded edge), at
  // the ground's level in the colour of the land beside the nearest piece.
  const apron =
    rings.length && !model
      ? triangulate(
          booleanOpD(
            ClipType.Difference,
            outline,
            rings.map((r) => r.points),
            FillRule.NonZero,
          ) as Vec2[][],
        )
      : [];
  const nearest = new Flatbush(Math.max(1, sides.length));
  for (const { at } of sides) nearest.add(at.x, at.y, at.x, at.y);
  if (!sides.length) nearest.add(0, 0, 0, 0);
  nearest.finish();
  // TASK-523: typed arrays, outside the JS heap (`Floats`).
  const mask = new Floats();
  let masked = 0;
  for (const t of apron) {
    if (++masked % 500 === 0) yield 'mask';
    const centre = { x: (t[0]!.x + t[1]!.x + t[2]!.x) / 3, y: (t[0]!.y + t[1]!.y + t[2]!.y) / 3 };
    const colour = sides[nearest.neighbors(centre.x, centre.y, 1)[0]!]?.colour ?? c(0);
    triangle(
      t.map((p) => [p.x, GROUND_M, p.y] as const),
      [0, 1, 0],
      undefined,
      [colour, colour, colour],
    );
    stats.apronM2 +=
      Math.abs(
        (t[1]!.x - t[0]!.x) * (t[2]!.y - t[0]!.y) - (t[1]!.y - t[0]!.y) * (t[2]!.x - t[0]!.x),
      ) / 2;
    for (const p of t) mask.push(p.x, GROUND_M, p.y);
  }
  // TASK-512: the reflective surface's current, boil size and fetch at each vertex, and each water
  // body's level and extent, for the mirror plane.
  const surface = new Floats();
  const flow = new Floats(),
    fetch = new Floats();
  const levels: WaterLevel[] = [];
  const water = c(palette.context.water);
  const foam = { positions: new Floats(), normals: new Floats(), colours: new Floats() };
  if (model) terrainSurfaces(model, water, { surface, flow, fetch, levels, foam, stats });
  const wallVertices = positions.length / 3;
  // The surface and the footprint: one triangulation, at the water's level and at the banks' top
  // (the ground plane's level, so the footprint's edge and the banks' meet on screen).
  const currentAt = waterCurrents(features);
  const negative = rings.filter((r) => areaD(r.points) < 0);
  for (const outer of model ? [] : rings.filter((r) => areaD(r.points) > 0)) {
    yield 'levels';
    const holes = holesIn(outer.points, negative, (r) => r.points[0]!);
    const y = levelOf.get(outer)!;
    const box = {
      minX: Infinity,
      minY: Infinity,
      maxX: -Infinity,
      maxY: -Infinity,
      y,
      ring: outer.points,
    };
    for (const p of outer.points) {
      box.minX = Math.min(box.minX, p.x);
      box.minY = Math.min(box.minY, p.y);
      box.maxX = Math.max(box.maxX, p.x);
      box.maxY = Math.max(box.maxY, p.y);
    }
    levels.push(box);
    const currents = new Map<Vec2, readonly [number, number, number]>();
    for (const t of triangulate([outer.points, ...holes.map((h) => h.points)])) {
      // Wound to face up, as the reflective surface's own normals are computed from it.
      const up =
        (t[1]!.x - t[0]!.x) * (t[2]!.y - t[0]!.y) - (t[1]!.y - t[0]!.y) * (t[2]!.x - t[0]!.x) < 0;
      for (const p of up ? t : [t[0]!, t[2]!, t[1]!]) {
        surface.push(p.x, y, p.y);
        mask.push(p.x, GROUND_M, p.y);
        let current = currents.get(p);
        if (!current) currents.set(p, (current = currentAt(p, outer.widthM)));
        flow.push(...current);
        fetch.push(2 * outer.widthM);
      }
    }
  }
  for (let i = 0; i < surface.length; i += 3) {
    colours.push(water.r, water.g, water.b);
    normals.push(0, 1, 0);
  }
  const bodyGeometry = new BufferGeometry();
  const all = new Float32Array(positions.length + surface.length);
  all.set(positions.data);
  all.set(surface.array(), positions.length);
  bodyGeometry.setAttribute('position', new Float32BufferAttribute(all, 3));
  bodyGeometry.setAttribute('normal', new Float32BufferAttribute(normals.data, 3));
  bodyGeometry.setAttribute('color', new Float32BufferAttribute(colours.data, 3));
  const maskGeometry = new BufferGeometry();
  maskGeometry.setAttribute('position', new Float32BufferAttribute(mask.array(), 3));
  const body = new Mesh(
    bodyGeometry,
    new MeshLambertMaterial({ vertexColors: true, side: DoubleSide }),
  );
  body.name = 'water';
  body.receiveShadow = true;
  if (foam.positions.length) {
    // The falls and their foam, over either surface (a child of the body, shown with it), in
    // their own colours (the banks' are the styles' ground, grass and water). The foam thins out
    // by alpha hashing: opaque, so the drawn styles light it, and darken it by night, as the rest.
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(foam.positions.array(), 3));
    geometry.setAttribute('normal', new Float32BufferAttribute(foam.normals.array(), 3));
    geometry.setAttribute('color', new Float32BufferAttribute(foam.colours.array(), 4));
    const falls = new Mesh(
      geometry,
      new MeshLambertMaterial({ vertexColors: true, alphaHash: true }),
    );
    falls.name = 'water falls';
    body.add(falls);
  }
  const footprint = groundFootprint(maskGeometry);
  footprint.name = 'water footprint';
  // TASK-512: the same surface again, for the reflective look; shown instead of the body's own
  // (`setReflective`).
  const surfaceGeometry = new BufferGeometry();
  surfaceGeometry.setAttribute('position', new Float32BufferAttribute(surface.array(), 3));
  surfaceGeometry.setAttribute('flow', new Float32BufferAttribute(flow.array(), 3));
  surfaceGeometry.setAttribute('wave', new Float32BufferAttribute(fetch.length * 2, 2));
  surfaceGeometry.userData.fetch = fetch.array();
  surfaceGeometry.computeVertexNormals();
  surfaceGeometry.computeBoundingBox();
  const reflective = new Mesh(surfaceGeometry, waterMaterial(palette.context.water));
  reflective.material.side = DoubleSide;
  reflective.name = 'water surface';
  reflective.receiveShadow = true;
  reflective.visible = false;
  // The wet line shows with the reflective surface (a child, so it hides with it).
  const contactGeometry = new BufferGeometry();
  contactGeometry.setAttribute('position', new Float32BufferAttribute(contact.array(), 3));
  contactGeometry.computeVertexNormals();
  const wet = new Mesh(
    contactGeometry,
    new MeshLambertMaterial({ color: wall.clone().multiplyScalar(0.35), side: DoubleSide }),
  );
  wet.name = 'water contact line';
  reflective.add(wet);
  // Owner 2026-12-19: the piers, as decks on piles over the water (a child of the body, so it
  // shows and is reflected with it).
  const docks = dockDecks(features, outline, levels, palette, terrain);
  if (docks) {
    body.add(docks.group);
    stats.docks = docks.decks;
    stats.piles = docks.piles;
  }
  // Weirs, dams and lock gates (waterworks.ts), on the drawn water's levels.
  const works = buildWaterworks(features, (p) => waterLevelAt(levels, p.x, p.y), palette, terrain);
  if (works) body.add(works.group);
  stats.triangles = (positions.length + surface.length) / 9;
  stats.buildMs = performance.now() - start;
  return {
    body,
    footprint,
    surface: reflective,
    wallVertices,
    levels,
    /** Every ring of the water's outline, holes included, for `shoreDistance`; cut to the focus's
     * box widened by `SHORE_MAX_M`, so the cut is no bank to it. */
    rings: clip
      ? (yield* clippedOutline(clip.features, {
          minX: clip.box.minX - SHORE_MAX_M,
          minY: clip.box.minY - SHORE_MAX_M,
          maxX: clip.box.maxX + SHORE_MAX_M,
          maxY: clip.box.maxY + SHORE_MAX_M,
        })).rings.map((r) => r.points)
      : rings.map((r) => r.points),
    stats,
    empty: !rings.length,
    onTerrain: !!model,
  };
}

/** How far each point of the water lies from its nearest bank, for the drawn styles' water
 * (style-looks.ts): the rings filled into a grid of `cellM` cells (coarser over a very large city,
 * at most 2048 a side) by even-odd scanlines, then a chamfer distance (steps of 1 and √2 cells)
 * to the nearest cell outside. In the texture, metres over `SHORE_MAX_M`. */
export const SHORE_MAX_M = 48;
export function shoreDistance(rings: readonly (readonly Vec2[])[], cellM = 2) {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const ring of rings)
    for (const p of ring) {
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y);
      maxY = Math.max(maxY, p.y);
    }
  if (!(maxX > minX && maxY > minY)) return undefined;
  const cell = Math.max(cellM, (maxX - minX + 4 * cellM) / 2048, (maxY - minY + 4 * cellM) / 2048);
  minX -= 2 * cell;
  minY -= 2 * cell;
  const w = Math.ceil((maxX - minX) / cell) + 2,
    h = Math.ceil((maxY - minY) / cell) + 2;
  const far = 1e9;
  const d = new Float32Array(w * h);
  // Crossings per row, all rings together: even-odd leaves the islands out.
  const rows: number[][] = Array.from({ length: h }, () => []);
  for (const ring of rings)
    for (let i = 0, k = ring.length - 1; i < ring.length; k = i++) {
      const a = ring[i]!,
        b = ring[k]!;
      const j0 = Math.max(0, Math.ceil((Math.min(a.y, b.y) - minY) / cell - 0.5)),
        j1 = Math.min(h - 1, Math.floor((Math.max(a.y, b.y) - minY) / cell - 0.5));
      for (let j = j0; j <= j1; j++) {
        const y = minY + (j + 0.5) * cell;
        if (a.y > y !== b.y > y) rows[j]!.push(a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x));
      }
    }
  rows.forEach((xs, j) => {
    xs.sort((a, b) => a - b);
    for (let n = 0; n + 1 < xs.length; n += 2) {
      const i0 = Math.max(0, Math.ceil((xs[n]! - minX) / cell - 0.5)),
        i1 = Math.min(w - 1, Math.floor((xs[n + 1]! - minX) / cell - 0.5));
      for (let i = i0; i <= i1; i++) d[j * w + i] = far;
    }
  });
  const diagonal = Math.SQRT2;
  for (let j = 1; j < h; j++)
    for (let i = 1; i < w - 1; i++) {
      const at = j * w + i;
      if (!d[at]) continue;
      d[at] = Math.min(
        d[at]!,
        d[at - 1]! + 1,
        d[at - w]! + 1,
        d[at - w - 1]! + diagonal,
        d[at - w + 1]! + diagonal,
      );
    }
  for (let j = h - 2; j >= 0; j--)
    for (let i = w - 2; i >= 1; i--) {
      const at = j * w + i;
      if (!d[at]) continue;
      d[at] = Math.min(
        d[at]!,
        d[at + 1]! + 1,
        d[at + w]! + 1,
        d[at + w + 1]! + diagonal,
        d[at + w - 1]! + diagonal,
      );
    }
  const bytes = new Uint8Array(w * h);
  for (let i = 0; i < bytes.length; i++)
    bytes[i] = Math.round(Math.min(1, (d[i]! * cell) / SHORE_MAX_M) * 255);
  const texture = new DataTexture(bytes, w, h, RedFormat, UnsignedByteType);
  texture.magFilter = texture.minFilter = LinearFilter;
  texture.unpackAlignment = 1;
  texture.needsUpdate = true;
  return {
    texture,
    /** x and z of the grid's corner, and one over its width and depth. */
    rect: [minX, minY, 1 / (w * cell), 1 / (h * cell)] as [number, number, number, number],
    /** Metres to the bank at a point (for tests). */
    at: (x: number, z: number) => {
      const i = Math.floor((x - minX) / cell),
        j = Math.floor((z - minY) / cell);
      return i < 0 || j < 0 || i >= w || j >= h ? 0 : d[j * w + i]! * cell;
    },
  };
}

export type Water = ReturnType<typeof buildWater>;

/** TASK-523: the stencil bit the far water's footprint marks (`buildFarWater`); the ground skips
 * it as it skips `GROUND_STENCIL` (`skipWater`). */
export const FAR_WATER_STENCIL = 4;

/**
 * TASK-523: the open water of a place built round the camera, beyond its focus: the whole place's
 * water outline (`outlineOf`, as the focus's own water and the bridges have it), each body at its
 * level, in the focus water's look (the same body colour and reflective surface, so the drawn styles
 * colour it as theirs). Banks are a plain grass slope as wide as the focus's, without its quay
 * walls, beaches and rounded corners, which two kilometres out are a pixel or two; its footprint
 * makes the ground skip it as the focus's does. Inside the focus's box it gives way to the focus's
 * water (`cutFocus`), cut from the same outline at the same levels, so the two meet at the box's
 * edge without a seam. Built once a city.
 */
export function buildFarWater(...args: Parameters<typeof buildFarWaterSteps>) {
  return finish(buildFarWaterSteps(...args));
}

/** `buildFarWater` a piece at a time (steps.ts, TASK-523). */
export function* buildFarWaterSteps(features: readonly ContextFeature[], palette: MapPalette) {
  let done = 0;
  const start = performance.now();
  const { bodies } = outlineOf(features);
  yield;
  const currentAt = waterCurrents(features);
  yield;
  const positions = new Floats(),
    normals = new Floats(),
    colours = new Floats();
  const bank = new Color(palette.context.waterBank),
    earth = new Color(palette.context.waterEarth).multiplyScalar(0.72),
    water = new Color(palette.context.water);
  const vertex = (x: number, y: number, z: number, n: readonly number[], colour: Color) => {
    positions.push(x, y, z);
    normals.push(n[0]!, n[1]!, n[2]!);
    colours.push(colour.r, colour.g, colour.b);
  };
  // The banks: a slope from the ground at the edge down to the water as wide as the focus's
  // (`buildWaterSteps`), grass at the top and wet earth at the foot, so a river is as wide on
  // either side of the focus's edge. Each corner's foot steps in along its mitred normal.
  for (const body of bodies) {
    if (++done % 32 === 0) yield;
    const y = waterLevelM(body.widthM);
    const slopeM = Math.min(8, Math.max(0.8, 0.3 * body.widthM), 0.4 * body.widthM);
    const rise = GROUND_M - y;
    for (const ring of [body.outer, ...body.holes]) {
      const count = ring.length;
      // Water lies left of travel: each edge's inward normal is (-dy, dx).
      const normals = ring.map((a, i) => {
        const b = ring[(i + 1) % count]!;
        const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
        return { x: -(b.y - a.y) / length, y: (b.x - a.x) / length };
      });
      const feet = ring.map((p, i) => {
        const before = normals[(i - 1 + count) % count]!,
          after = normals[i]!;
        const mx = before.x + after.x,
          my = before.y + after.y;
        const length = Math.hypot(mx, my);
        if (length < 1e-6) return { x: p.x + after.x * slopeM, y: p.y + after.y * slopeM };
        // The mitre, at most twice the slope's width at a sharp corner.
        const reach = slopeM / Math.max(0.5, length / 2);
        return { x: p.x + (mx / length) * reach, y: p.y + (my / length) * reach };
      });
      for (let i = 0; i < count; i++) {
        const j = (i + 1) % count;
        const a = ring[i]!,
          b = ring[j]!,
          n = normals[i]!;
        if (a.x === b.x && a.y === b.y) continue;
        const length = Math.hypot(rise, slopeM);
        const normal = [(n.x * rise) / length, slopeM / length, (n.y * rise) / length];
        for (const [p, h, colour] of [
          [a, GROUND_M, bank],
          [feet[j]!, y, earth],
          [b, GROUND_M, bank],
          [a, GROUND_M, bank],
          [feet[i]!, y, earth],
          [feet[j]!, y, earth],
        ] as const)
          vertex(p.x, h, p.y, normal, colour);
      }
    }
  }
  const wallVertices = positions.length / 3;
  const surface = new Floats(),
    mask = new Floats(),
    flow = new Floats(),
    fetch = new Floats();
  const levels: WaterLevel[] = [];
  for (const body of bodies) {
    if (++done % 32 === 0) yield;
    const y = waterLevelM(body.widthM);
    levels.push({ ...body.box, y, ring: body.outer });
    const currents = new Map<Vec2, readonly [number, number, number]>();
    for (const t of triangulate([body.outer, ...body.holes])) {
      const up =
        (t[1]!.x - t[0]!.x) * (t[2]!.y - t[0]!.y) - (t[1]!.y - t[0]!.y) * (t[2]!.x - t[0]!.x) < 0;
      for (const p of up ? t : [t[0]!, t[2]!, t[1]!]) {
        surface.push(p.x, y, p.y);
        mask.push(p.x, GROUND_M, p.y);
        vertex(p.x, y, p.y, [0, 1, 0], water);
        let current = currents.get(p);
        if (!current) currents.set(p, (current = currentAt(p, body.widthM)));
        flow.push(...current);
        fetch.push(2 * body.widthM);
      }
    }
  }
  const bodyGeometry = new BufferGeometry();
  bodyGeometry.setAttribute('position', new Float32BufferAttribute(positions.array(), 3));
  bodyGeometry.setAttribute('normal', new Float32BufferAttribute(normals.array(), 3));
  bodyGeometry.setAttribute('color', new Float32BufferAttribute(colours.array(), 3));
  const body = new Mesh(
    bodyGeometry,
    new MeshLambertMaterial({ vertexColors: true, side: DoubleSide }),
  );
  body.name = 'far water';
  body.receiveShadow = true;
  const maskGeometry = new BufferGeometry();
  maskGeometry.setAttribute('position', new Float32BufferAttribute(mask.array(), 3));
  const footprint = groundFootprint(maskGeometry);
  // Its own bit only, so the focus's water's and the trenches' marks stay.
  footprint.material.stencilRef = footprint.material.stencilWriteMask = FAR_WATER_STENCIL;
  footprint.name = 'far water footprint';
  const surfaceGeometry = new BufferGeometry();
  surfaceGeometry.setAttribute('position', new Float32BufferAttribute(surface.array(), 3));
  surfaceGeometry.setAttribute('flow', new Float32BufferAttribute(flow.array(), 3));
  surfaceGeometry.setAttribute('wave', new Float32BufferAttribute(fetch.length * 2, 2));
  surfaceGeometry.userData.fetch = fetch.array();
  surfaceGeometry.computeVertexNormals();
  surfaceGeometry.computeBoundingBox();
  const reflective = new Mesh(surfaceGeometry, waterMaterial(palette.context.water));
  reflective.material.side = DoubleSide;
  reflective.name = 'far water surface';
  reflective.receiveShadow = true;
  reflective.visible = false;
  for (const mesh of [body, reflective, footprint]) {
    if (++done % 32 === 0) yield;
    // The whole place: never culled.
    mesh.frustumCulled = false;
    cutFocus(mesh.material);
  }
  return {
    body,
    footprint,
    surface: reflective,
    wallVertices,
    levels,
    rings: [],
    stats: {
      rings: bodies.length,
      wallM: 0,
      slopeM: 0,
      shortened: 0,
      apronM2: 0,
      triangles: positions.length / 9,
      buildMs: performance.now() - start,
    },
    empty: !bodies.length,
    onTerrain: false,
  } satisfies Water;
}

/** The focus's box (min x, min z, max x, max z), inside which the far water gives way to the
 * focus's own (`setFarWaterFocus`). */
const farWaterFocus = { value: new Vector4() };
export function setFarWaterFocus(box: Box) {
  farWaterFocus.value.set(box.minX, box.minY, box.maxX, box.maxY);
}

/** The far water is cut away inside the focus's box, where the focus's water (cut to the same box,
 * `clippedOutline`) lies at the same levels with its banks. */
function cutFocus(material: Material) {
  const base = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    base.call(material, shader, renderer);
    shader.uniforms.farWaterFocus = farWaterFocus;
    shader.vertexShader =
      'varying vec2 vFarWater;\n' +
      patch(
        shader.vertexShader,
        '#include <project_vertex>',
        '#include <project_vertex>\nvFarWater = (modelMatrix * vec4(transformed, 1.0)).xz;',
      );
    shader.fragmentShader =
      'uniform vec4 farWaterFocus; varying vec2 vFarWater;\n' +
      patch(
        shader.fragmentShader,
        '#include <clipping_planes_fragment>',
        `#include <clipping_planes_fragment>
        if (all(greaterThan(vFarWater, farWaterFocus.xy)) && all(lessThan(vFarWater, farWaterFocus.zw)))
          discard;`,
      );
  };
  const key = material.customProgramCacheKey();
  material.customProgramCacheKey = () => `${key}-far`;
}

/** A water body's level and its outer ring's extent (x east, y south). */
export interface WaterLevel {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  y: number;
  /** TASK-519: the water's mean width (2 × area / perimeter), which sets its level (`waterLevels`
   * only). */
  widthM?: number;
  /** The outer ring (x east, y south). */
  ring: readonly Vec2[];
  /** TASK-518: its islands (`waterLevels` only). */
  holes?: readonly (readonly Vec2[])[];
  /** On terrain: the level at a point of a flowing body (`terrainWater`). */
  levelAt?: (x: number, y: number) => number;
}

/** TASK-512: the level of the water at `x`, `y`, or undefined on land. */
export function waterLevelAt(levels: readonly WaterLevel[], x: number, y: number) {
  for (const l of levels)
    if (
      x >= l.minX &&
      x <= l.maxX &&
      y >= l.minY &&
      y <= l.maxY &&
      pointInPolygon({ x, y }, closedRing(l.ring))
    )
      return l.levelAt ? l.levelAt(x, y) : l.y;
  return undefined;
}

/** TASK-523: each ring closed once, not for every point looked up. */
const closedRings = new WeakMap<readonly Vec2[], Vec2[]>();
const closedRing = (ring: readonly Vec2[]) =>
  closedRings.get(ring) ?? closedRings.set(ring, closed(ring)).get(ring)!;

/** TASK-512: the flat look draws the body whole, as TASK-488 did; the reflective look draws its
 * banks and the reflective surface in place of its own. */
export function setReflective(water: Water, reflective: boolean) {
  water.body.geometry.setDrawRange(0, reflective ? water.wallVertices : Infinity);
  water.surface.visible = reflective && water.body.visible;
}

/** The level of the water body nearest to `x`, `y`: the mirror plane for the view centred there. */
export function nearestLevel(levels: readonly WaterLevel[], x: number, y: number) {
  let best = levels[0]?.y ?? 0,
    nearest = Infinity;
  for (const l of levels) {
    const d = Math.hypot(Math.max(l.minX - x, 0, x - l.maxX), Math.max(l.minY - y, 0, y - l.maxY));
    if (d < nearest) [nearest, best] = [d, l.levelAt ? l.levelAt(x, y) : l.y];
  }
  return best;
}

/** Still water by its `water=*` kind: no current, whatever waterway runs through it. */
const STILL = new Set([
  'lake',
  'pond',
  'reservoir',
  'basin',
  'harbour',
  'dock',
  'lock',
  'wastewater',
  'reflecting_pool',
  'fountain',
  'sea',
  'lagoon',
  'bay',
  'oxbow',
]);

/** A point's current (x and z, m/s) and boil size (m, 0 when still), for water `widthM` wide: along
 * the nearest waterway within reach (OSM draws waterways downstream), at its class's speed, unless
 * the point is in or on still water. */
function waterCurrents(features: readonly ContextFeature[]) {
  const ways: { a: Vec2; b: Vec2; speed: number }[] = [];
  for (const f of features)
    if (f.kind === 'line' && f.class === 'waterway' && currentMS[f.sub ?? ''])
      for (let i = 1; i < f.line.length; i++)
        ways.push({ a: f.line[i - 1]!, b: f.line[i]!, speed: currentMS[f.sub!]! });
  const index = new Flatbush(Math.max(1, ways.length));
  for (const { a, b } of ways)
    index.add(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y));
  if (!ways.length) index.add(0, 0, 0, 0);
  index.finish();
  const stillRings = features.flatMap((f) =>
    f.kind === 'area' && f.class === 'water' && STILL.has(f.sub ?? '') ? [f.rings[0]!] : [],
  );
  const stillEdges = segmentIndex(stillRings.flatMap((ring) => ringSegments(ring, false)));
  // TASK-523: only the rings whose box holds the point (a point within 1 m of an edge is still by
  // `stillEdges`, so the test's tolerance never reaches past a box): Lübeck's region tested its
  // 1,000-odd ponds and lakes for every point of its water, 12.7 s of the 3D build.
  const stillBoxes = new Flatbush(Math.max(1, stillRings.length));
  for (const ring of stillRings) {
    const { minX, minY, maxX, maxY } = boundsOf(ring);
    stillBoxes.add(minX, minY, maxX, maxY);
  }
  if (!stillRings.length) stillBoxes.add(0, 0, 0, 0);
  stillBoxes.finish();
  const still = (p: Vec2) =>
    stillEdges.near(p, 1) ||
    stillBoxes
      .search(p.x, p.y, p.x, p.y)
      .some((i) => !!stillRings[i] && pointInPolygon(p, stillRings[i]!));
  return (p: Vec2, widthM: number): readonly [number, number, number] => {
    const reach = Math.max(10, widthM);
    let best: (typeof ways)[number] | undefined,
      nearest = reach;
    for (const i of index.search(p.x - reach, p.y - reach, p.x + reach, p.y + reach)) {
      const way = ways[i];
      if (!way) continue;
      const d = segmentDistance(p, way.a, way.b);
      if (d < nearest) [nearest, best] = [d, way];
    }
    if (!best || still(p)) return [0, 0, 0];
    const length = Math.hypot(best.b.x - best.a.x, best.b.y - best.a.y) || 1;
    return [
      ((best.b.x - best.a.x) / length) * best.speed,
      ((best.b.y - best.a.y) / length) * best.speed,
      Math.min(10, Math.max(1, widthM / 10)),
    ];
  };
}

/** A footprint the ground skips (TASK-509: also a rail cutting's), marked in the stencil before
 * the ground plane (render order 2) and the flat context ground (3) draw. */
export function groundFootprint(geometry: BufferGeometry) {
  const footprint = new Mesh(
    geometry,
    new MeshBasicMaterial({
      colorWrite: false,
      side: DoubleSide,
      depthWrite: false,
      depthTest: false,
      stencilWrite: true,
      stencilRef: GROUND_STENCIL,
      stencilFunc: AlwaysStencilFunc,
      stencilZPass: ReplaceStencilOp,
      stencilFail: ReplaceStencilOp,
      stencilZFail: ReplaceStencilOp,
    }),
  );
  footprint.renderOrder = 1;
  footprint.frustumCulled = false;
  return footprint;
}

/** Whether a ground material skips the water's footprint (the ground plane, the flat context
 * ground, basemap tiles), and the far water's (`FAR_WATER_STENCIL`). */
export function skipWater(material: Material, skip = true) {
  if (material.stencilWrite === skip) return;
  material.stencilWrite = skip;
  material.stencilWriteMask = 0;
  material.stencilRef = 0;
  material.stencilFuncMask = GROUND_STENCIL | FAR_WATER_STENCIL;
  material.stencilFunc = EqualStencilFunc;
  material.needsUpdate = true;
}

/**
 * Water on terrain. The water bodies are the flat view's (`outlineOf`: areas and waterway ribbons
 * united, piers and beaches cut out); the terrain cuts them out of its ground (terrain.ts) and
 * `buildWater` draws their banks and surfaces in the hole.
 *
 * A body no waterway runs through is still: one level, `depthM` below the lowest ground on its
 * shore. A body with waterways flows: each waterway is a course, turned to run downhill if OSM drew
 * it uphill, sampled every `SAMPLE_M`. Each sample's cap is the lowest ground at it and at the shore
 * points nearest it, less `depthM`; the course's level is the running minimum of the caps from its
 * source, starting no higher than the end of every course that flows into it, so the water never
 * climbs and stays below both banks. Still water inside a flowing body (an OSM lake, pond,
 * reservoir or basin) is one level: the lowest its courses reach in it. Then each steep stretch
 * (`FALL_M` or more down within `POOL_M`) becomes a pool at its downstream level behind a fall at
 * its upstream end, so a gorge descends in falls and pools rather than as a ramp. A point of a
 * flowing body takes the level of its nearest course at the station it projects to.
 */
const SAMPLE_M = 2;
const POOL_M = 20;
const FALL_M = 1.5;
/** A barrier (water-barriers.ts) is a fall wherever the water steps down this much at it. */
const BARRIER_FALL_M = 0.1;
/** A triangle within this of a barrier's line on both sides is cut along it. */
const STEP_REACH_M = 12;
/** Foam below a fall reaches this far downstream. */
const FOAM_M = 8;
/** Bank tops lie on the draped ground (the ground mesh 4 cm down, the context ground 1.5 cm
 * above it). */
const TERRAIN_TOP_M = -0.025;
/** White water at a fall's foot (a little blue, so the weather takes it for water). */
const FOAM = 0xeaf4f6;
/** The foam lies this far over the water (clear of the reflective surface's ripples). */
const FOAM_ABOVE_M = 0.1;
/** A fall's sheet is drawn in streaks about this wide. */
const STREAK_M = 0.7;

interface Course {
  /** Downstream. */
  line: Vec2[];
  cum: number[];
  sub: string;
  bodies: Set<number>;
  /** The sampled stations, the smooth (monotonic) level at each, and the drawn profile: knots of
   * station and level, a fall being two knots at one station. */
  s: number[];
  points: Vec2[];
  smooth: number[];
  knots: { s: number; y: number }[];
  /** A fall at a barrier carries it (water-barriers.ts). */
  falls: { s: number; top: number; foot: number; barrier?: BarrierStation }[];
  /** The weirs, dams and lock gates across the course, in order. */
  barriers: BarrierStation[];
}

interface TerrainBody {
  outer: Vec2[];
  holes: Vec2[][];
  widthM: number;
  depthM: number;
  inside: (p: Vec2) => boolean;
  box: { minX: number; minY: number; maxX: number; maxY: number };
  still: boolean;
  /** A still body's level, or a flowing body's lowest. */
  level: number;
  /** Still water inside a flowing body. */
  pools: { inside: (p: Vec2) => boolean; level: number }[];
}

export interface WaterPoint {
  level: number;
  course?: number;
  s?: number;
}

/** The water bodies, outer rings counter-clockwise by `areaD`, holes clockwise, each with its
 * mean width: terrain.ts cuts these from the ground. */
export function waterBodies(features: readonly ContextFeature[]) {
  const { outline } = outlineOf(features);
  return polygons(outline).map(({ outer, holes }) => {
    const area = areaD(outer) + holes.reduce((s, h) => s + areaD(h), 0);
    const length = perimeter(outer) + holes.reduce((s, h) => s + perimeter(h), 0);
    return { outer, holes, widthM: (2 * area) / length };
  });
}

const boxOf = (ring: readonly Vec2[]) => {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const p of ring) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return { minX, minY, maxX, maxY };
};
const insideOf = (outer: readonly Vec2[], holes: readonly (readonly Vec2[])[]) => {
  const tests = [outer, ...holes].map((r) => preparePolygon(closed(r)));
  return (p: Vec2) => tests[0]!(p) && !tests.slice(1).some((t) => t(p));
};
/** Points along a closed ring at most `stepM` apart. */
function densify(ring: readonly Vec2[], stepM: number) {
  const out: Vec2[] = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!,
      b = ring[(i + 1) % ring.length]!;
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / stepM));
    for (let k = 0; k < n; k++)
      out.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n });
  }
  return out;
}

/** The first of the evenly spaced stations `s` at or past `at`. */
function indexAt(s: readonly number[], at: number) {
  const step = s.at(-1)! / Math.max(1, s.length - 1);
  if (!step) return at <= 0 ? 0 : s.length;
  return Math.max(0, Math.min(s.length, Math.ceil(at / step - 1e-9)));
}

/** The level of a course's drawn profile at station `s` (at a fall, the pool below it). */
function knotLevel(knots: readonly { s: number; y: number }[], s: number) {
  let lo = 0,
    hi = knots.length - 1;
  if (s <= knots[0]!.s) return knots[0]!.y;
  if (s >= knots[hi]!.s) return knots[hi]!.y;
  // The last knot at or before s.
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (knots[mid]!.s <= s) lo = mid;
    else hi = mid;
  }
  const a = knots[lo]!,
    b = knots[lo + 1]!;
  return b.s > a.s ? a.y + ((b.y - a.y) * (s - a.s)) / (b.s - a.s) : b.y;
}

const terrainWaters = new WeakMap<
  Terrain,
  { features: readonly ContextFeature[]; water: ReturnType<typeof modelWater> }
>();
/** The water on `terrain` (built once per terrain and feature list). */
export function terrainWater(features: readonly ContextFeature[], terrain: Terrain) {
  let cached = terrainWaters.get(terrain);
  if (cached?.features !== features)
    terrainWaters.set(terrain, (cached = { features, water: modelWater(features, terrain) }));
  return cached.water;
}

function modelWater(features: readonly ContextFeature[], terrain: Terrain) {
  const ground = (p: Vec2) => terrain.surfaceAt(p.x, p.y);
  const bodies: TerrainBody[] = waterBodies(features).map(({ outer, holes, widthM }) => ({
    outer,
    holes,
    widthM,
    depthM: -waterLevelM(widthM),
    inside: insideOf(outer, holes),
    box: boxOf(outer),
    still: true,
    level: Infinity,
    pools: [],
  }));
  const bodyIndex = new Flatbush(Math.max(1, bodies.length));
  for (const { box } of bodies) bodyIndex.add(box.minX, box.minY, box.maxX, box.maxY);
  if (!bodies.length) bodyIndex.add(0, 0, 0, 0);
  bodyIndex.finish();
  const bodyAt = (p: Vec2) => {
    for (const i of bodyIndex.search(p.x, p.y, p.x, p.y)) if (bodies[i]?.inside(p)) return i;
    return -1;
  };

  // The courses, sampled and turned downhill; the caps from each sample's own ground and from the
  // shore, apart until the barriers have been placed.
  // A beaver dam steps no water (water-barriers.ts `woodDam`).
  const barriers = barriersOf(features).filter((b) => !woodDam(b));
  const courses: Course[] = [];
  const caps: number[][] = [];
  const shores: number[][] = [];
  for (const f of features) {
    if (f.kind !== 'line' || f.class !== 'waterway' || f.line.length < 2) continue;
    const sample = (line: Vec2[]) => {
      const cum = [0];
      for (let i = 1; i < line.length; i++)
        cum.push(
          cum[i - 1]! + Math.hypot(line[i]!.x - line[i - 1]!.x, line[i]!.y - line[i - 1]!.y),
        );
      const length = cum.at(-1)!;
      const n = Math.max(1, Math.ceil(length / SAMPLE_M));
      const s: number[] = [],
        points: Vec2[] = [];
      for (let k = 0, i = 0; k <= n; k++) {
        const at = (length * k) / n;
        while (i < line.length - 2 && cum[i + 1]! < at) i++;
        const t = cum[i + 1]! > cum[i]! ? (at - cum[i]!) / (cum[i + 1]! - cum[i]!) : 0;
        s.push(at);
        points.push({
          x: line[i]!.x + (line[i + 1]!.x - line[i]!.x) * t,
          y: line[i]!.y + (line[i + 1]!.y - line[i]!.y) * t,
        });
      }
      return { line, cum, s, points };
    };
    let sampled = sample([...f.line]);
    const heights = sampled.points.map(ground);
    const third = Math.max(1, Math.floor(heights.length / 3));
    const mean = (h: number[]) => h.reduce((a, b) => a + b, 0) / h.length;
    if (mean(heights.slice(-third)) > mean(heights.slice(0, third)) + 0.5)
      sampled = sample([...f.line].reverse());
    const at = sampled.points.map(bodyAt);
    const inBodies = new Set(at.filter((b) => b >= 0));
    if (!inBodies.size) continue;
    for (const b of inBodies) bodies[b]!.still = false;
    caps.push(
      sampled.points.map(
        (p, i) => ground(p) - bodies[at[i]! >= 0 ? at[i]! : [...inBodies][0]!]!.depthM,
      ),
    );
    shores.push(sampled.points.map(() => Infinity));
    courses.push({
      line: sampled.line,
      cum: sampled.cum,
      sub: f.sub ?? '',
      bodies: inBodies,
      s: sampled.s,
      points: sampled.points,
      smooth: [],
      knots: [],
      falls: [],
      barriers: barrierStations(sampled.line, sampled.cum, barriers),
    });
  }

  // The courses' segments, for the nearest course of a body to a point.
  const segments: { course: number; i: number }[] = [];
  courses.forEach((c, course) => {
    for (let i = 0; i + 1 < c.line.length; i++) segments.push({ course, i });
  });
  const segmentIndex = new Flatbush(Math.max(1, segments.length));
  for (const { course, i } of segments) {
    const a = courses[course]!.line[i]!,
      b = courses[course]!.line[i + 1]!;
    segmentIndex.add(
      Math.min(a.x, b.x),
      Math.min(a.y, b.y),
      Math.max(a.x, b.x),
      Math.max(a.y, b.y),
    );
  }
  if (!segments.length) segmentIndex.add(0, 0, 0, 0);
  segmentIndex.finish();
  // Each weir's and dam's courses (those crossing it), and how far its line reaches.
  const governing = barriers.flatMap((barrier) => {
    if (barrier.kind === 'lock_gate') return [];
    const crossing = new Set<number>();
    courses.forEach((c, k) => {
      if (c.barriers.some((st) => st.barrier === barrier)) crossing.add(k);
    });
    if (!crossing.size) return [];
    const line = barrier.pieces.flat();
    const box = boxOf(line);
    return [{ line, crossing, box }];
  });
  /** The courses a point near a weir or dam may take its level from: a point within `WINDOW_M`
   * either side of its line takes it from a course crossing it, not from a nearer one beside it
   * (Griesheim's boat lock, between its weir's southern bay and the bank). Undefined: any. */
  const allowedAt = (p: Vec2) => {
    let allowed: Set<number> | undefined;
    for (const g of governing) {
      if (
        p.x < g.box.minX - WINDOW_M ||
        p.x > g.box.maxX + WINDOW_M ||
        p.y < g.box.minY - WINDOW_M ||
        p.y > g.box.maxY + WINDOW_M
      )
        continue;
      const d = signedDistance(g.line, p);
      if (d === undefined || Math.abs(d) > WINDOW_M) continue;
      allowed ??= new Set();
      for (const k of g.crossing) allowed.add(k);
    }
    return allowed;
  };
  /** The nearest course of body `b` to `p` and the station `p` projects to there; `governed`, among
   * the courses crossing a weir or dam near `p` (`allowedAt`): the drawn water, not the shores
   * that set the courses' levels. */
  const nearest = (b: number, p: Vec2, governed = false) => {
    let best: { course: number; s: number } | undefined,
      distance = Infinity;
    const allowed = governed && governing.length ? allowedAt(p) : undefined;
    const inBody = (k: number) => !!segments[k] && courses[segments[k].course]!.bodies.has(b);
    const own =
      allowed &&
      segmentIndex.neighbors(
        p.x,
        p.y,
        1,
        Infinity,
        (k) => inBody(k) && allowed.has(segments[k]!.course),
      ).length > 0;
    for (const k of segmentIndex.neighbors(
      p.x,
      p.y,
      12,
      Infinity,
      (k) => inBody(k) && (!own || allowed!.has(segments[k]!.course)),
    )) {
      const { course, i } = segments[k]!;
      const c = courses[course]!;
      const a = c.line[i]!,
        q = c.line[i + 1]!;
      const dx = q.x - a.x,
        dy = q.y - a.y;
      const l2 = dx * dx + dy * dy;
      const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
      const d = Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
      if (d < distance) {
        distance = d;
        best = { course, s: c.cum[i]! + t * (c.cum[i + 1]! - c.cum[i]!) };
      }
    }
    return best;
  };
  /** Near a barrier, a point's station on its own side of the barrier's line, whatever station it
   * projects to (a skewed weir). */
  const sided = (c: number, s: number, p: Vec2) => {
    for (const b of courses[c]!.barriers) {
      if (s < b.s - b.up || s > b.s + b.down) continue;
      // A barrier at the course's end (a lock's gate) has no water below it on this course: what
      // lies past the end is beside it, and takes the water above it; at its start, below it.
      if (b.down <= 0 && s >= b.s) return b.s - 1e-6;
      if (b.up <= 0 && s < b.s) return b.s;
      const d = b.side(p);
      if (d === undefined || Math.abs(d) > Math.max(b.up, b.down)) continue;
      if (d < 0 && s >= b.s) return b.s - 1e-6;
      if (d >= 0 && s < b.s) return b.s;
    }
    return s;
  };
  const sampleOf = (c: number, s: number) =>
    Math.max(
      0,
      Math.min(
        courses[c]!.s.length - 1,
        Math.round((s / courses[c]!.s.at(-1)!) * (courses[c]!.s.length - 1) || 0),
      ),
    );

  // Each body's shore: a still body's level, a flowing body's caps.
  bodies.forEach((body, b) => {
    for (const ring of [body.outer, ...body.holes])
      for (const q of densify(ring, SAMPLE_M)) {
        const cap = ground(q) - body.depthM;
        if (body.still) body.level = Math.min(body.level, cap);
        else {
          const near = nearest(b, q);
          if (!near) continue;
          const i = sampleOf(near.course, sided(near.course, near.s, q));
          shores[near.course]![i] = Math.min(shores[near.course]![i]!, cap);
        }
      }
  });

  // The running minimum from each source, each course starting no higher than the ends of the
  // courses that flow into it.
  const upstream = courses.map((c) =>
    courses.flatMap((d, j) =>
      d !== c && Math.hypot(d.line.at(-1)!.x - c.line[0]!.x, d.line.at(-1)!.y - c.line[0]!.y) < 1
        ? [j]
        : [],
    ),
  );
  const flow = (limits: number[][]) => {
    const levels: (number[] | undefined)[] = [];
    const visiting = new Set<number>();
    const run = (c: number): number[] => {
      if (levels[c]) return levels[c];
      visiting.add(c);
      let level = Infinity;
      for (const u of upstream[c]!) if (!visiting.has(u)) level = Math.min(level, run(u).at(-1)!);
      const out = limits[c]!.map((cap) => (level = Math.min(level, cap)));
      visiting.delete(c);
      return (levels[c] = out);
    };
    return courses.map((_, c) => run(c));
  };
  // Each sample's cap is the lower of its own ground's and its shore's, but at a barrier: in the
  // window above it the shore's alone (the DEM smears the step over the water upstream), a sample
  // with no shore point taking the window's first cap; in the window below it the window's lowest.
  // So the running minimum steps at the barrier.
  courses.forEach((course, c) => {
    const own = caps[c]!,
      shore = shores[c]!;
    for (let i = 0; i < own.length; i++) own[i] = Math.min(own[i]!, shore[i]!);
    for (const b of course.barriers) {
      const i0 = indexAt(course.s, b.s - b.up),
        ib = indexAt(course.s, b.s),
        i1 = indexAt(course.s, b.s + b.down + 1e-6) - 1;
      const first = own[i0]!;
      for (let i = i0; i < ib; i++) own[i] = Number.isFinite(shore[i]!) ? shore[i]! : first;
      let low = Infinity;
      for (let i = ib; i <= i1; i++) low = Math.min(low, own[i]!);
      for (let i = ib; i <= i1; i++) own[i] = low;
    }
  });
  let smooth = flow(caps);
  // Each barrier's least drop (a weir's height, else 0.4 m): where the water steps less, the
  // window below it is lowered, never the water above it raised.
  for (let pass = 0; pass < 3; pass++) {
    let lowered = false;
    courses.forEach((course, k) => {
      for (const b of course.barriers) {
        const ib = indexAt(course.s, b.s);
        if (!b.leastDrop || ib === 0 || ib >= course.s.length) continue;
        // No more than the body is deep.
        const body = bodies[bodyAt(course.points[ib]!)];
        const least = Math.min(b.leastDrop, body ? body.depthM : b.leastDrop);
        const top = smooth[k]![ib - 1]!;
        if (top - smooth[k]![ib]! >= least - 1e-6) continue;
        const i1 = Math.max(ib, indexAt(course.s, b.s + b.down + 1e-6) - 1);
        for (let i = ib; i <= i1; i++)
          if (caps[k]![i]! > top - least) {
            caps[k]![i] = top - least;
            lowered = true;
          }
      }
    });
    if (!lowered) break;
    smooth = flow(caps);
  }

  // Still water in a flowing body: the lowest level its courses reach in it, flattened.
  const stillAreas = features.filter(
    (f): f is Extract<ContextFeature, { kind: 'area' }> =>
      f.kind === 'area' && f.class === 'water' && STILL.has(f.sub ?? ''),
  );
  const pools: { pool: TerrainBody['pools'][number]; hits: [number, number][] }[] = [];
  for (const area of stillAreas) {
    const b = bodyAt(area.rings[0]![0]!);
    if (b < 0 || bodies[b]!.still) continue;
    const inside = insideOf(area.rings[0]!, area.rings.slice(1));
    let level = Infinity;
    for (const q of densify(area.rings[0]!, SAMPLE_M))
      level = Math.min(level, ground(q) - bodies[b]!.depthM);
    const hits: [number, number][] = [];
    courses.forEach((c, k) => {
      if (!c.bodies.has(b)) return;
      c.points.forEach((p, i) => {
        if (inside(p)) {
          hits.push([k, i]);
          level = Math.min(level, smooth[k]![i]!);
        }
      });
    });
    for (const [k, i] of hits) caps[k]![i] = Math.min(caps[k]![i]!, level);
    pools.push({ pool: { inside, level }, hits });
    bodies[b]!.pools.push(pools.at(-1)!.pool);
  }
  if (pools.length) {
    smooth = flow(caps);
    // A course reaching the still water lower than its shore lowers it.
    for (const { pool, hits } of pools)
      for (const [k, i] of hits) pool.level = Math.min(pool.level, smooth[k]![i]!);
  }

  // Falls and pools: a fall at every barrier the water steps down at (`BARRIER_FALL_M` or more),
  // and between them, each steep stretch.
  courses.forEach((c, k) => {
    const level = (c.smooth = smooth[k]!);
    const knots = [{ s: c.s[0]!, y: level[0]! }];
    const stops = c.barriers
      .map((b) => ({ b, i: indexAt(c.s, b.s) }))
      .filter(({ i }) => i > 0 && i < c.s.length);
    let next = 0;
    for (let i = 0; i < c.s.length - 1;) {
      while (stops[next] && stops[next]!.i <= i) next++;
      const stop = stops[next];
      if (stop && stop.i === i + 1) {
        const top = level[i]!,
          foot = level[i + 1]!;
        knots.push({ s: stop.b.s, y: top }, { s: stop.b.s, y: foot }, { s: c.s[i + 1]!, y: foot });
        if (top - foot >= BARRIER_FALL_M) c.falls.push({ s: stop.b.s, top, foot, barrier: stop.b });
        i++;
        continue;
      }
      // A generic fall's pool does not reach over a barrier.
      const limit = stop ? stop.i - 1 : c.s.length - 1;
      let j = i + 1;
      while (j < limit && c.s[j]! - c.s[i]! < POOL_M) j++;
      if (level[i]! - level[j]! >= FALL_M) {
        knots.push({ s: c.s[i]!, y: level[j]! }, { s: c.s[j]!, y: level[j]! });
        c.falls.push({ s: c.s[i]!, top: level[i]!, foot: level[j]! });
        i = j;
      } else knots.push({ s: c.s[++i]!, y: level[i]! });
    }
    c.knots = knots;
    for (const b of c.bodies) bodies[b]!.level = Math.min(bodies[b]!.level, level.at(-1)!);
  });

  /** The water at a point of body `b`. */
  const at = (b: number, p: Vec2): WaterPoint => {
    const body = bodies[b]!;
    if (body.still) return { level: body.level };
    const pool = body.pools.find((pool) => pool.inside(p));
    if (pool) return { level: pool.level };
    const near = nearest(b, p, true);
    if (!near) return { level: body.level };
    const s = sided(near.course, near.s, p);
    return { level: knotLevel(courses[near.course]!.knots, s), course: near.course, s };
  };
  return {
    bodies,
    courses,
    bodyAt,
    at,
    /** The weirs, dams and lock gates, each as one line. */
    barriers: barriers.map((b) => ({ kind: b.kind, line: b.pieces.flat() })),
    /** The water's level at a point, or undefined on land. */
    levelAt: (p: Vec2) => {
      const b = bodyAt(p);
      return b < 0 ? undefined : at(b, p).level;
    },
  };
}
export type TerrainWater = ReturnType<typeof terrainWater>;

type Corner = readonly [number, number, number];
interface SurfacePoint {
  p: Vec2;
  level: number;
  course?: number;
  s?: number;
}

/** Sutherland-Hodgman: a ring cut to a box. Within the box it covers what the ring covers (its
 * slivers lie on the box's edges), so a boolean operation with a shape inside the box is exact. */
function cropToBox(ring: readonly Vec2[], x0: number, y0: number, x1: number, y1: number) {
  let out: Vec2[] = [...ring];
  for (const [axis, bound, keep] of [
    ['x', x0, 1],
    ['x', x1, -1],
    ['y', y0, 1],
    ['y', y1, -1],
  ] as const) {
    const input = out;
    out = [];
    for (let i = 0; i < input.length; i++) {
      const a = input[i]!,
        b = input[(i + 1) % input.length]!;
      const da = (a[axis] - bound) * keep,
        db = (b[axis] - bound) * keep;
      if (da >= 0) out.push(a);
      if (da >= 0 !== db >= 0) {
        const t = da / (da - db);
        out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      }
    }
  }
  return out;
}

/** `ring` without repeated points and without points on a straight line between their
 * neighbours: `cropToBox` leaves runs along the box's sides that double back on themselves where
 * a ring leaves and re-enters it, and clipper2-ts's intersection never returned on such a run
 * (a cell by the Griesheim weir on the Main, 2026-12-21). The polygon is the same. */
function cleanRing(ring: readonly Vec2[]) {
  const out = ring.filter((p, i) => {
    const q = ring[(i + ring.length - 1) % ring.length]!;
    return p.x !== q.x || p.y !== q.y;
  });
  for (let changed = true; changed && out.length >= 3;) {
    changed = false;
    for (let i = 0; i < out.length && out.length >= 3; i++) {
      const a = out[(i + out.length - 1) % out.length]!,
        b = out[i]!,
        c = out[(i + 1) % out.length]!;
      if (Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) < 1e-9) {
        out.splice(i--, 1);
        changed = true;
      }
    }
  }
  return out;
}

/** A flowing body's plan cut into a grid of `cellM` cells (whole cells inside, clipped ones at the
 * edge), as triangles, so its surface can follow the courses' levels. */
function gridTriangles(body: TerrainBody, cellM: number) {
  const rings = [body.outer, ...body.holes];
  const edges = new Flatbush(rings.reduce((n, r) => n + r.length, 0));
  for (const ring of rings)
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]!,
        b = ring[(i + 1) % ring.length]!;
      edges.add(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y));
    }
  edges.finish();
  const triangles: Vec2[][] = [];
  const { minX, minY, maxX, maxY } = body.box;
  // The rings are cut to tiles of 16 by 16 cells first, then to each edge cell from its tile's.
  const tile = 16 * cellM;
  for (let tj = Math.floor(minY / tile); tj * tile < maxY; tj++)
    for (let ti = Math.floor(minX / tile); ti * tile < maxX; ti++) {
      const tx = ti * tile,
        ty = tj * tile;
      const near = edges.search(tx, ty, tx + tile, ty + tile).length
        ? rings
            .map((r) => cleanRing(cropToBox(r, tx - 1, ty - 1, tx + tile + 1, ty + tile + 1)))
            .filter((r) => r.length >= 3)
        : [];
      for (let j = 0; j < 16; j++)
        for (let i = 0; i < 16; i++) {
          const x = tx + i * cellM,
            y = ty + j * cellM,
            x1 = x + cellM,
            y1 = y + cellM;
          if (x >= maxX || y >= maxY || x1 <= minX || y1 <= minY) continue;
          const cell = [
            { x, y },
            { x: x1, y },
            { x: x1, y: y1 },
            { x, y: y1 },
          ];
          if (!edges.search(x, y, x1, y1).length) {
            if (body.inside({ x: x + cellM / 2, y: y + cellM / 2 }))
              triangles.push([cell[0]!, cell[1]!, cell[2]!], [cell[0]!, cell[2]!, cell[3]!]);
            continue;
          }
          const cropped = near
            .map((r) => cleanRing(cropToBox(r, x - 1, y - 1, x1 + 1, y1 + 1)))
            .filter((r) => r.length >= 3);
          if (cropped.length)
            triangles.push(
              ...triangulate(
                booleanOpD(ClipType.Intersection, cropped, [cell], FillRule.NonZero, 5) as Vec2[][],
              ),
            );
        }
    }
  return triangles;
}

/**
 * The water surfaces on terrain: a still body flat at its level; a flowing body on a grid (cells of
 * 2 to 6 m), each point at its course's level, the triangles a fall crosses split along its
 * station with a vertical sheet between the pools, white at its foot, and foam spreading
 * `FOAM_M` downstream on the pool below. Where the level still steps between two points (where one
 * course meets another lower down), the triangle is drawn as falling water too. The current runs
 * down the course at its class's speed, faster where the course is steep (up to 4 times on a
 * gradient of 20% or more).
 */
function terrainSurfaces(
  model: TerrainWater,
  water: Color,
  out: {
    surface: Floats;
    flow: Floats;
    fetch: Floats;
    levels: WaterLevel[];
    foam: { positions: Floats; normals: Floats; colours: Floats };
    stats: WaterStats;
  },
) {
  const white = new Color(FOAM),
    lip = water.clone().lerp(white, 0.4),
    streak = water.clone().lerp(white, 0.88);
  /** A triangle of the falls' mesh, its corners' colours and opacities, lit from above (falling
   * water scatters the light whichever way it faces): foam as wound, to face up; a fall both ways,
   * so its normal is never turned down on its back. */
  const triangle = (
    corners: readonly Corner[],
    tones: readonly Color[],
    alphas = [1, 1, 1],
    bothWays = false,
  ) => {
    for (const order of bothWays
      ? [
          [0, 1, 2],
          [0, 2, 1],
        ]
      : [[0, 1, 2]])
      for (const i of order) {
        const [x, y, z] = corners[i]!;
        out.foam.positions.push(x, y, z);
        out.foam.normals.push(0, 1, 0);
        out.foam.colours.push(tones[i]!.r, tones[i]!.g, tones[i]!.b, alphas[i]!);
      }
  };
  let falls = 0;
  model.bodies.forEach((body, b) => {
    out.levels.push({
      ...body.box,
      y: body.level,
      widthM: body.widthM,
      ring: body.outer,
      holes: body.holes,
      levelAt: (x, y) => model.at(b, { x, y }).level,
    });
    const boil = Math.min(10, Math.max(1, body.widthM / 10));
    const flowOf = (point: SurfacePoint): Corner => {
      if (point.course === undefined) return [0, 0, 0];
      const course = model.courses[point.course]!;
      const speed = currentMS[course.sub] ?? 0;
      if (!speed) return [0, 0, 0];
      let i = 0;
      while (i < course.line.length - 2 && course.cum[i + 1]! < point.s!) i++;
      const a = course.line[i]!,
        q = course.line[i + 1]!;
      const length = Math.hypot(q.x - a.x, q.y - a.y) || 1;
      const step = course.s.at(-1)! / Math.max(1, course.s.length - 1) || 1;
      const k = (at: number) => Math.max(0, Math.min(course.s.length - 1, Math.round(at / step)));
      const across = Math.max(SAMPLE_M, course.s[k(point.s! + 5)]! - course.s[k(point.s! - 5)]!);
      const gradient = (course.smooth[k(point.s! - 5)]! - course.smooth[k(point.s! + 5)]!) / across;
      const v = speed * (1 + Math.min(3, gradient * 15));
      return [((q.x - a.x) / length) * v, ((q.y - a.y) / length) * v, boil];
    };
    const foamOf = (point: SurfacePoint) => {
      if (point.course === undefined) return 0;
      let w = 0;
      for (const f of model.courses[point.course]!.falls) {
        if (f.barrier && f.barrier.barrier.kind !== 'weir') continue;
        const d = point.s! - f.s;
        if (d >= 0 && d < FOAM_M)
          w = Math.max(w, (1 - d / FOAM_M) * Math.min(1, (f.top - f.foot) / 2));
      }
      return w;
    };
    const lay = (points: readonly SurfacePoint[]) => {
      const [a, q, r] = points as [SurfacePoint, SurfacePoint, SurfacePoint];
      const up = (q.p.x - a.p.x) * (r.p.y - a.p.y) - (q.p.y - a.p.y) * (r.p.x - a.p.x) < 0;
      const wound = up ? [a, q, r] : [a, r, q];
      const weights = wound.map(foamOf);
      for (const point of wound) {
        out.surface.push(point.p.x, point.level, point.p.y);
        out.flow.push(...flowOf(point));
        out.fetch.push(2 * body.widthM);
      }
      if (weights.some((w) => w > 0))
        triangle(
          wound.map((point) => [point.p.x, point.level + FOAM_ABOVE_M, point.p.y] as const),
          [white, white, white],
          weights.map((w) => 0.95 * w),
        );
    };
    if (body.still) {
      for (const t of triangulate([body.outer, ...body.holes]))
        lay(t.map((p) => ({ p, level: body.level })));
      return;
    }
    const area = areaD(body.outer) + body.holes.reduce((s, h) => s + areaD(h), 0);
    const cellM = Math.min(6, Math.max(2, Math.sqrt(area / 20000)));
    const known = new Map<string, SurfacePoint>();
    const pointAt = (p: Vec2) => {
      const key = `${Math.round(p.x * 1000)},${Math.round(p.y * 1000)}`;
      let point = known.get(key);
      if (!point) known.set(key, (point = { p, ...model.at(b, p) }));
      return point;
    };
    /** A barrier's line a triangle's points lie either side of, where their levels differ, with
     * the points' signed distances from it. */
    const barrierAcross = (points: readonly SurfacePoint[]) => {
      const heights = points.map((q) => q.level);
      if (Math.max(...heights) - Math.min(...heights) < BARRIER_FALL_M) return undefined;
      for (const barrier of model.barriers) {
        const d = points.map((q) => signedDistance(barrier.line, q.p));
        if (d.some((v) => v === undefined || Math.abs(v) > STEP_REACH_M)) continue;
        if (d.every((v) => v! < 0) || d.every((v) => v! >= 0)) continue;
        return { kind: barrier.kind, d: d as number[] };
      }
      return undefined;
    };
    /** Falling water between `e0` and `e1`, from `top` to `foot` at each, in streaks across the
     * stream, darker and lighter, all white at the foot. */
    const sheet = (
      e0: Vec2,
      e1: Vec2,
      top: [number, number],
      foot: [number, number],
      seed: number,
    ) => {
      const columns = Math.max(1, Math.round(Math.hypot(e1.x - e0.x, e1.y - e0.y) / STREAK_M));
      for (let k = 0; k < columns; k++) {
        const at = (u: number) => ({
          x: e0.x + ((e1.x - e0.x) * u) / columns,
          y: e0.y + ((e1.y - e0.y) * u) / columns,
          top: top[0] + ((top[1] - top[0]) * u) / columns,
          foot: foot[0] + ((foot[1] - foot[0]) * u) / columns,
        });
        const a = at(k),
          q = at(k + 1);
        const tone = (k + seed) % 2 ? lip : streak;
        const corners: Corner[] = [
          [a.x, a.top, a.y],
          [q.x, q.top, q.y],
          [q.x, q.foot, q.y],
          [a.x, a.foot, a.y],
        ];
        triangle([corners[0]!, corners[1]!, corners[2]!], [tone, tone, white], undefined, true);
        triangle([corners[0]!, corners[2]!, corners[3]!], [tone, white, white], undefined, true);
      }
    };
    /** The fall a triangle's points straddle on one course, if any. */
    const fallIn = (points: readonly SurfacePoint[]) => {
      const course = points[0]!.course;
      if (course === undefined || points.some((q) => q.course !== course)) return undefined;
      const ss = points.map((q) => q.s!);
      const lo = Math.min(...ss),
        hi = Math.max(...ss);
      return model.courses[course]!.falls.find((f) => f.s > lo && f.s <= hi);
    };
    for (const t of gridTriangles(body, cellM)) {
      const points = t.map(pointAt);
      const fall = fallIn(points);
      if (fall) {
        // Cut along the fall's station: the pool above, the pool below, the sheet between.
        const course = points[0]!.course!;
        const knots = model.courses[course]!.knots;
        const above: SurfacePoint[] = [],
          below: SurfacePoint[] = [],
          edge: Vec2[] = [];
        points.forEach((a, i) => {
          const q = points[(i + 1) % 3]!;
          (a.s! < fall.s ? above : below).push(a);
          if (a.s! < fall.s !== q.s! < fall.s) {
            // Along a barrier's line where both ends tell its sides apart, else at the station.
            const da = fall.barrier?.side(a.p),
              dq = fall.barrier?.side(q.p);
            const k =
              da !== undefined && dq !== undefined && da < 0 !== dq < 0
                ? da / (da - dq)
                : (fall.s - a.s!) / (q.s! - a.s!);
            const p = { x: a.p.x + (q.p.x - a.p.x) * k, y: a.p.y + (q.p.y - a.p.y) * k };
            edge.push(p);
            above.push({ p, level: knotLevel(knots, fall.s - 1e-6), course, s: fall.s - 1e-6 });
            below.push({ p, level: knotLevel(knots, fall.s), course, s: fall.s });
          }
        });
        for (const part of [above, below])
          for (let k = 1; k + 1 < part.length; k++) lay([part[0]!, part[k]!, part[k + 1]!]);
        falls++;
        // A dam or a lock gate fills the step itself (waterworks.ts): no falling water.
        if (fall.barrier && fall.barrier.barrier.kind !== 'weir') continue;
        const [e0, e1] = edge as [Vec2, Vec2];
        const top = knotLevel(knots, fall.s - 1e-6),
          foot = knotLevel(knots, fall.s);
        sheet(e0, e1, [top, top], [foot, foot], Math.round(fall.s));
        continue;
      }
      // Where a triangle's points lie on two courses either side of a barrier (a weir's bay by a
      // lock's canal), it is cut along the barrier's line too, each side at its own points' levels.
      const across = barrierAcross(points);
      if (across) {
        const sides = [[], []] as [SurfacePoint[], SurfacePoint[]];
        const edge: { p: Vec2; levels: [number, number] }[] = [];
        points.forEach((a, i) => {
          const q = points[(i + 1) % 3]!;
          const da = across.d[i]!,
            dq = across.d[(i + 1) % 3]!;
          sides[da < 0 ? 0 : 1].push(a);
          if (da < 0 !== dq < 0) {
            const k = da / (da - dq);
            const p = { x: a.p.x + (q.p.x - a.p.x) * k, y: a.p.y + (q.p.y - a.p.y) * k };
            const [one, other] = da < 0 ? [a, q] : [q, a];
            sides[0].push({ ...one, p });
            sides[1].push({ ...other, p });
            edge.push({ p, levels: [one.level, other.level] });
          }
        });
        for (const part of sides)
          for (let k = 1; k + 1 < part.length; k++) lay([part[0]!, part[k]!, part[k + 1]!]);
        if (across.kind === 'weir') {
          const [e0, e1] = edge as [(typeof edge)[number], (typeof edge)[number]];
          const tops = [e0, e1].map((e) => Math.max(...e.levels)) as [number, number],
            feet = [e0, e1].map((e) => Math.min(...e.levels)) as [number, number];
          if (Math.max(tops[0] - feet[0], tops[1] - feet[1]) > 0.05)
            sheet(e0.p, e1.p, tops, feet, Math.round(e0.p.x + e0.p.y));
        }
        continue;
      }
      const heights = points.map((q) => q.level);
      const drop = Math.max(...heights) - Math.min(...heights);
      const span = Math.max(
        ...points.map((q, i) => {
          const r = points[(i + 1) % 3]!;
          return Math.hypot(r.p.x - q.p.x, r.p.y - q.p.y);
        }),
      );
      if (drop > 0.5 && drop > span) {
        // A step between courses: falling water, white toward its foot.
        const low = Math.min(...heights);
        triangle(
          points.map((q) => [q.p.x, q.level, q.p.y] as const),
          heights.map((h) => white.clone().lerp(lip, (h - low) / drop)),
          undefined,
          true,
        );
        continue;
      }
      lay(points);
    }
  });
  out.stats.falls = falls;
}

/** Owner 2026-12-19: a pier's deck and its piles (`dockDecks`). */
export const dockSize = {
  /** The deck's depth under its walking surface. */
  deckM: 0.3,
  /** The piles' side, how far apart along the deck's edge, and how far in from it. */
  pileM: 0.28,
  pileSpacingM: 3,
  pileInsetM: 0.25,
  /** How far a pile goes on below the water's surface. */
  pileEmbedM: 0.6,
  /** A pier wholly over the water stands this far above it. */
  freeboardM: 0.8,
};

/**
 * Owner 2026-12-19: every mapped pier (`man_made=pier`) as a deck on piles, one rule for all: a
 * slab at the bank's level, its walking surface just under the ground plane's so the ground and
 * the walks drawn on it show where it reaches the shore, with a fascia round it and an underside the
 * water reflects; and a square pile every `pileSpacingM` along its edges, `pileInsetM` in, from
 * the slab into the water wherever the water runs under it. On terrain the bank is the highest
 * ground at its corners on land; a pier wholly over the water stands `freeboardM` above it.
 */
export function dockDecks(
  features: readonly ContextFeature[],
  outline: Vec2[][],
  levels: readonly WaterLevel[],
  palette: MapPalette,
  terrain?: Terrain,
) {
  const size = dockSize;
  const piers = features.filter(
    (f): f is Extract<ContextFeature, { kind: 'area' }> => f.kind === 'area' && isPier(f),
  );
  if (!piers.length || !levels.length) return undefined;
  const positions = new Floats(),
    colours = new Floats();
  const top = new Color(palette.context.landuseSub.pier ?? palette.context.landuse);
  const side = top.clone().multiplyScalar(0.72),
    under = top.clone().multiplyScalar(0.45);
  const put = (colour: Color, ...points: [number, number, number][]) => {
    for (const p of points) {
      positions.push(...p);
      colours.push(colour.r, colour.g, colour.b);
    }
  };
  const piles: { x: number; y: number; top: number; bottom: number }[] = [];
  let decks = 0;
  // The water's outline and 1 m beyond, so that a deck meets the bank: a pier's part on land is
  // the ground's.
  const reach = inflatePathsD(outline, 1, JoinType.Miter, EndType.Polygon, 2, 2);
  for (const pier of piers) {
    const rings = pier.rings
      .map((r) =>
        r.length > 1 && r[0]!.x === r.at(-1)!.x && r[0]!.y === r.at(-1)!.y ? r.slice(0, -1) : r,
      )
      .filter((r) => r.length >= 3);
    if (!rings.length) continue;
    const united = booleanOpD(
      ClipType.Intersection,
      rings.map((r, i) => wound(r, i === 0)),
      reach,
      FillRule.NonZero,
    ) as Vec2[][];
    const parts = polygons(united);
    if (!parts.length) continue;
    const inside = (p: Vec2) =>
      parts.some(
        ({ outer, holes }) =>
          pointInPolygon(p, closed(outer)) && !holes.some((h) => pointInPolygon(p, closed(h))),
      );
    const all = united.flat();
    const wet = all.map((p) => waterLevelAt(levels, p.x, p.y));
    const level = wet.find((l) => l !== undefined);
    if (level === undefined) continue;
    const dry = all.filter((_, i) => wet[i] === undefined);
    const bank = !terrain?.grid
      ? 0
      : dry.length
        ? Math.max(...dry.map((p) => terrain.groundAt(p.x, p.y)))
        : level + size.freeboardM;
    const z = bank - 0.01,
      bottom = z - size.deckM;
    decks++;
    for (const t of triangulate(united)) {
      // Face up on top and down underneath (y up, x east, z south: a clockwise plan faces up).
      const cw =
        (t[1]!.x - t[0]!.x) * (t[2]!.y - t[0]!.y) - (t[1]!.y - t[0]!.y) * (t[2]!.x - t[0]!.x) < 0;
      const [a, b, c] = cw ? t : [t[0]!, t[2]!, t[1]!];
      put(top, [a!.x, z, a!.y], [b!.x, z, b!.y], [c!.x, z, c!.y]);
      put(under, [a!.x, bottom, a!.y], [c!.x, bottom, c!.y], [b!.x, bottom, b!.y]);
    }
    for (const ring of united)
      for (let i = 0; i < ring.length; i++) {
        const p = ring[i]!,
          q = ring[(i + 1) % ring.length]!;
        put(side, [p.x, z, p.y], [p.x, bottom, p.y], [q.x, bottom, q.y]);
        put(side, [p.x, z, p.y], [q.x, bottom, q.y], [q.x, z, q.y]);
        // The piles along this edge, a little in from it.
        const length = Math.hypot(q.x - p.x, q.y - p.y);
        if (length < 1e-6) continue;
        const ux = (q.x - p.x) / length,
          uy = (q.y - p.y) / length;
        const n = Math.max(1, Math.round(length / size.pileSpacingM));
        for (let k = 0; k < n; k++) {
          const s = (k * length) / n;
          const base = { x: p.x + ux * s, y: p.y + uy * s };
          // In from the edge: whichever side of it lies in the deck.
          const across = [
            { x: base.x - uy * size.pileInsetM, y: base.y + ux * size.pileInsetM },
            { x: base.x + uy * size.pileInsetM, y: base.y - ux * size.pileInsetM },
          ];
          const at = across.find(inside);
          if (!at) continue;
          const water = waterLevelAt(levels, at.x, at.y);
          if (water === undefined || water >= bottom) continue;
          piles.push({ x: at.x, y: at.y, top: bottom, bottom: water - size.pileEmbedM });
        }
      }
  }
  if (!decks) return undefined;
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions.array(), 3));
  geometry.setAttribute('color', new Float32BufferAttribute(colours.array(), 3));
  geometry.computeVertexNormals();
  const deck = new Mesh(
    geometry,
    new MeshLambertMaterial({ vertexColors: true, side: DoubleSide }),
  );
  deck.name = 'dock decks';
  deck.castShadow = deck.receiveShadow = true;
  const group = new Group();
  group.name = 'docks';
  group.add(deck);
  if (piles.length) {
    const mesh = new InstancedMesh(
      new BoxGeometry(size.pileM, 1, size.pileM),
      new MeshLambertMaterial({ color: under }),
      piles.length,
    );
    const transform = new Object3D();
    piles.forEach((pile, i) => {
      transform.position.set(pile.x, (pile.top + pile.bottom) / 2, pile.y);
      transform.scale.set(1, pile.top - pile.bottom, 1);
      transform.updateMatrix();
      mesh.setMatrixAt(i, transform.matrix);
    });
    mesh.name = 'dock piles';
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
  }
  return { group, decks, piles: piles.length };
}
