import {
  AlwaysStencilFunc,
  BufferGeometry,
  Color,
  DataTexture,
  DoubleSide,
  EqualStencilFunc,
  Float32BufferAttribute,
  LinearFilter,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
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
import { pointInPolygon, segmentDistance, segmentsIntersect } from '../geo/polyline';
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
import { currentMS, patch, waterMaterial } from './water-shader';

/**
 * TASK-488: water lies below the land behind a bank inside the water polygon's edge, so roads,
 * bridges, buildings and the land around are untouched (flat ground only; on terrain the water
 * keeps its flat drawing).
 *
 * The water areas and the waterway ribbons are united, so touching areas share no bank. Their
 * footprint marks the stencil before the ground plane draws; the ground, the flat context ground
 * and the basemap tiles skip marked pixels, so the lowered surface and its banks show through.
 * By the water's mean width W (2 × area / perimeter): the surface 0.1 W below the land (0.3 to
 * 2 m), the bank's foot 0.6 m lower, a slope 0.3 W wide (0.8 to 8 m), shortened where it would
 * cross the far bank.
 *
 * Smooth banks: the united outline's corners are rounded in plan (`smoothRing`: fillets of radius
 * up to 1.5 W, 6 to 40 m, moving the edge at most 0.1 W, 0.3 to 2.5 m; 0.3 m where a building, a
 * road or a paved walk is at the edge, and not at all at a pier or a beach) before the banks are
 * built on it. What the rounding takes off the water (at its convex corners) is drawn as land
 * at ground level in the land's colour, and the footprint covers it, so the flat water the context
 * ground draws in the OSM outline never shows. Each edge, cut into pieces of at most `PIECE_M`,
 * is a wall or a slope (`bankOf`); every piece end has one profile of `ROWS` points shared by the
 * pieces on either side, so walls and slopes meet without a gap. A wall is a vertical cut under a
 * coping stone; a slope eases down from the land on a cosine (level at the top and the foot),
 * carrying the land's colour into the bank's grass, then damp earth from `DAMP_M` above the water.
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
/** A slope is grass down to this far above the water, then damp earth to the waterline. */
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
}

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
  for (const f of features) {
    if (f.kind === 'area' && f.class === 'water')
      paths.push(...f.rings.map((r, i) => wound(r.slice(0, -1), i === 0)));
    else if (f.kind === 'line' && f.class === 'waterway')
      paths.push(
        ...inflatePathsD([f.line], waterwayWidthM(f) / 2, JoinType.Round, EndType.Butt, 2, 2).map(
          (r) => wound(r, true),
        ),
      );
  }
  if (!paths.length) return [];
  // Piers and beaches lie over the water at ground level: cut out of it.
  const decks = features.flatMap((f) =>
    f.kind === 'area' && overWater(f) ? f.rings.map((r, i) => wound(r.slice(0, -1), i === 0)) : [],
  );
  return booleanOpD(
    ClipType.Difference,
    unionD(paths, FillRule.NonZero),
    decks,
    FillRule.NonZero,
  ) as Vec2[][];
}

/** Each polygon of the outline with its mean width. */
function waterBodies(outline: Vec2[][]) {
  return polygons(outline).map(({ outer, holes }) => {
    const area = areaD(outer) + holes.reduce((s, h) => s + areaD(h), 0);
    const length = perimeter(outer) + holes.reduce((s, h) => s + perimeter(h), 0);
    return { outer, holes, widthM: (2 * area) / length, box: boundsOf(outer) };
  });
}
type Body = ReturnType<typeof waterBodies>[number];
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
    const bodies = waterBodies(outline);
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
  /** TASK-523: a place built round the camera: the whole place's features, and the focus's box
   * the water is cut to (`clippedOutline`). */
  clip?: { features: readonly ContextFeature[]; box: Box },
) {
  const start = performance.now();
  const { outline, rings: outlineRings } = clip
    ? yield* clippedOutline(clip.features, clip.box)
    : outlineOf(features);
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
    beaches = areaEdges((f) => overWater(f) && f.sub !== 'pier'),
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
    sunkSand = sand.clone().multiplyScalar(0.62);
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
  for (const ring of rings) {
    yield 'sides';
    const waterM = waterLevelM(ring.widthM);
    const footM = waterM - 0.6;
    const slopeM = Math.min(8, Math.max(0.8, 0.3 * ring.widthM));
    levelOf.set(ring, waterM);
    const depth = (y: number) => (GROUND_M - y) / (GROUND_M - footM);
    const dampS = easeAt(depth(waterM + DAMP_M)),
      waterS = easeAt(depth(waterM));
    const slopeS = [...SLOPE_S.slice(0, -1), dampS, waterS, 1].sort((a, b) => a - b);
    const faceM = COPING_M - COPING_LIP_M,
      lipM = GROUND_M - COPING_FACE_M;
    const wallRows: [number, number][] = [
      [0, GROUND_M],
      [COPING_M, GROUND_M],
      [COPING_M, lipM],
      [faceM, lipM],
      ...Array.from({ length: ROWS - 4 }, (_, k): [number, number] => [
        faceM,
        lipM + ((footM - lipM) * (k + 1)) / (ROWS - 4),
      ]),
    ];
    // Water lies left of travel (outer rings counter-clockwise by `areaD`, holes clockwise), so
    // the inward normal is (-dy, dx).
    const pieces: { a: Vec2; n: Vec2; bank: Bank; land: Color }[] = [];
    const pts = ring.points;
    for (let i = 0; i < pts.length; i++) {
      if (i % 200 === 199) yield 'banks';
      const a = pts[i]!,
        b = pts[(i + 1) % pts.length]!;
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      if (!length) continue;
      const n = { x: -(b.y - a.y) / length, y: (b.x - a.x) / length };
      if (open(a, b)) {
        pieces.push({ a, n, bank: 'open', land: c(0) });
        continue;
      }
      const count = Math.ceil(length / PIECE_M);
      for (let k = 0; k < count; k++) {
        const p = { x: a.x + ((b.x - a.x) * k) / count, y: a.y + ((b.y - a.y) * k) / count };
        const middle = {
          x: a.x + ((b.x - a.x) * (k + 0.5)) / count,
          y: a.y + ((b.y - a.y) * (k + 0.5)) / count,
        };
        // The land 1.5 m beyond the edge: its colour tops the bank.
        const beside = land({ x: middle.x - n.x * 1.5, y: middle.y - n.y * 1.5 });
        const bank = bankOf(middle, n, ring.deviationM, beside);
        const colour = c(beside.colour);
        pieces.push({ a: p, n, bank, land: colour });
        sides.push({ at: middle, colour });
        if (bank === 'wall') stats.wallM += length / count;
        else stats.slopeM += length / count;
      }
    }
    yield 'banks';
    // Each piece start's profile, along the mean of its two pieces' normals (mitred): a wall's
    // where either piece is walled, else the slope's, its width halved until its foot crosses no
    // shore.
    const profiles = pieces.map((piece, i) => {
      const before = pieces[(i - 1 + pieces.length) % pieces.length]!;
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
      let rows: [number, number][];
      if (walled) rows = wallRows.map(([u, y]) => [u * mitre, y]);
      else {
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
        rows = slopeS.map((s) => [s * d, GROUND_M + (footM - GROUND_M) * ease(s)]);
      }
      const points = rows.map(
        ([u, y]) => [piece.a.x + along.x * u, y, piece.a.y + along.y * u] as const,
      );
      // Smooth normals down the profile: across it from its neighbouring rows.
      const shading = rows.map((_, r) => {
        const [u0, y0] = rows[Math.max(0, r - 1)]!,
          [u1, y1] = rows[Math.min(rows.length - 1, r + 1)]!;
        const du = u1 - u0,
          dy = y1 - y0;
        const l = Math.sqrt(du * du + dy * dy);
        return l < 1e-9
          ? ([0, 1, 0] as const)
          : ([(along.x * -dy) / l, du / l, (along.y * -dy) / l] as const);
      });
      return { along, points, shading, walled };
    });
    yield 'banks';
    const slopeTone = (bank: Bank, landColour: Color, s: number, y: number) => {
      const top = landColour.clone().lerp(bank === 'beach' ? sand : grass, Math.min(1, s / 0.35));
      if (y >= waterM + DAMP_M - 1e-6) return top;
      if (y >= waterM - 1e-6)
        return (bank === 'beach' ? sand : grass)
          .clone()
          .lerp(bank === 'beach' ? wetSand : wetEarth, (waterM + DAMP_M - y) / DAMP_M);
      return bank === 'beach' ? sunkSand : mud;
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
          [ca, waterM],
          [cb, waterM],
          [cb, waterM + CONTACT_M],
          [ca, waterM],
          [cb, waterM + CONTACT_M],
          [ca, waterM + CONTACT_M],
        ] as const)
          contact.push(x, y, z);
        continue;
      }
      const tones = (p: typeof from) =>
        p.points.map((point, r) => slopeTone(piece.bank, piece.land, slopeS[r]!, point[1]));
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
  const apron = rings.length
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
  const wallVertices = positions.length / 3;
  // The surface and the footprint: one triangulation, at the water's level and at the banks' top
  // (the ground plane's level, so the footprint's edge and the banks' meet on screen).
  const surface = new Floats();
  // TASK-512: the reflective surface's current, boil size and fetch at each vertex, and each water
  // body's level and extent, for the mirror plane.
  const currentAt = waterCurrents(features);
  const flow = new Floats(),
    fetch = new Floats();
  const levels: WaterLevel[] = [];
  const negative = rings.filter((r) => areaD(r.points) < 0);
  for (const outer of rings.filter((r) => areaD(r.points) > 0)) {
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
  const water = c(palette.context.water);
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
      return l.y;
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
    if (d < nearest) [nearest, best] = [d, l.y];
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
