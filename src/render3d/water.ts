import {
  AlwaysStencilFunc,
  BufferGeometry,
  Color,
  DoubleSide,
  Float32BufferAttribute,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  NotEqualStencilFunc,
  ReplaceStencilOp,
  ShapeUtils,
  Vector2,
  type Material,
} from 'three';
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
import type { ContextFeature, Road } from '../schema';
import { boundsOf } from '../render/camera';
import { overWater, waterwayWidthM, type MapPalette } from '../render/style';
import { currentMS, waterMaterial } from './water-shader';

/**
 * TASK-488: water lies below the land behind a bank inside the water polygon's edge, so roads,
 * bridges, buildings and the land around are untouched (flat ground only; on terrain the water
 * keeps its flat drawing).
 *
 * The water areas and the waterway ribbons are united, so touching areas share no bank. Their
 * footprint marks the stencil before the ground plane draws; the ground, the flat context ground
 * and the basemap tiles skip marked pixels, so the lowered surface and its banks show through.
 * Each edge, cut into pieces of at most `PIECE_M`, is a quay wall where a road or a building is
 * within `URBAN_M` of it or the water is mapped as a canal, harbour, dock, lock or basin, else a
 * grass slope reaching into the water; a pier's side is a wall and a beach slopes in sand (piers
 * and beaches are cut out of the water: they lie over it at ground level). By the water's mean
 * width W (2 × area / perimeter): the surface 0.1 W below the land (0.3 to 2 m), the bank's foot
 * 0.6 m lower, a slope 0.3 W wide (0.8 to 8 m), shortened where it would cross the far bank.
 */
const PIECE_M = 8;
const URBAN_M = 14;
const STENCIL = 1;
const GROUND_M = -0.04;
/** TASK-512: the wet line on a quay wall: from the water up this far, this far in front of the wall
 * (dark, as wet stone is; the water's waves wet a band a few centimetres to a decimetre high). */
const CONTACT_M = 0.1;
const CONTACT_OFF_M = 0.02;
/** `sub` values of water mapped as built: walled whatever lies beside them. */
const WALLED = new Set(['canal', 'harbour', 'dock', 'lock', 'basin']);

interface Ring {
  points: Vec2[];
  widthM: number;
}

export interface WaterStats {
  rings: number;
  wallM: number;
  slopeM: number;
  /** Slope feet moved toward the edge so as not to cross the far bank. */
  shortened: number;
  triangles: number;
  buildMs: number;
}

const wound = (ring: Vec2[], outer: boolean) =>
  areaD(ring) > 0 === outer ? ring : [...ring].reverse();

/** The water's united rings (outer rings counter-clockwise by `areaD`, holes clockwise), each with
 * the mean width of the polygon it bounds. Outer rings and ribbons wind one way and holes the
 * other before the union, so a non-zero union keeps holes and fills where one area overlaps
 * another's hole. */
function waterRings(features: readonly ContextFeature[]): Ring[] {
  let rings = ringCache.get(features);
  if (!rings) ringCache.set(features, (rings = unitedRings(features)));
  return rings;
}
/** TASK-518: the union is built once per feature list, for the water and for the bridge heights. */
const ringCache = new WeakMap<readonly ContextFeature[], Ring[]>();

/** The level of water `widthM` wide (its mean width), below the land: 0.1 W, 0.3 to 2 m. */
const levelOf = (widthM: number) => -Math.min(2, Math.max(0.3, 0.1 * widthM));

/** TASK-518: each water body's level and extent (`WaterLevel`), as `buildWater` lowers it on flat
 * ground; `waterLevelAt` looks a point up. */
export function waterLevels(features: readonly ContextFeature[]): WaterLevel[] {
  const rings = waterRings(features);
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
      const inside = holes.filter((h) =>
        pointInPolygon(h.points[0]!, [...outer.points, outer.points[0]!]),
      );
      return {
        minX,
        minY,
        maxX,
        maxY,
        y: levelOf(outer.widthM),
        widthM: outer.widthM,
        ring: outer.points,
        holes: inside.map((h) => h.points),
      };
    });
}

function unitedRings(features: readonly ContextFeature[]): Ring[] {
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
  const united = booleanOpD(
    ClipType.Difference,
    unionD(paths, FillRule.NonZero),
    decks,
    FillRule.NonZero,
  ) as Vec2[][];
  const outers = united.filter((r) => areaD(r) > 0);
  const holes = united.filter((r) => areaD(r) < 0);
  const perimeter = (r: Vec2[]) =>
    r.reduce((s, p, i) => {
      const q = r[(i + 1) % r.length]!;
      return s + Math.hypot(q.x - p.x, q.y - p.y);
    }, 0);
  const rings: Ring[] = [];
  for (const outer of outers) {
    const inside = holes.filter((h) => pointInPolygon(h[0]!, [...outer, outer[0]!]));
    const area = areaD(outer) + inside.reduce((s, h) => s + areaD(h), 0);
    const length = perimeter(outer) + inside.reduce((s, h) => s + perimeter(h), 0);
    const widthM = (2 * area) / length;
    rings.push({ points: outer, widthM }, ...inside.map((points) => ({ points, widthM })));
  }
  return rings;
}

/** A spatial index of segments: whether one lies within `reach` of a point. */
function segmentIndex(segments: [Vec2, Vec2][]) {
  const index = new Flatbush(Math.max(1, segments.length));
  for (const [a, b] of segments)
    index.add(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y));
  if (!segments.length) index.add(0, 0, 0, 0);
  index.finish();
  return {
    near: (p: Vec2, reach: number) =>
      index
        .search(p.x - reach, p.y - reach, p.x + reach, p.y + reach)
        .some((i) => segments[i] && segmentDistance(p, segments[i]![0], segments[i]![1]) < reach),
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

export function buildWater(
  roads: Record<string, Road>,
  features: readonly ContextFeature[],
  palette: MapPalette,
) {
  const start = performance.now();
  const rings = waterRings(features);
  const urban = segmentIndex([
    ...Object.values(roads).flatMap((road) => ringSegments(road.centerline, false)),
    ...features.flatMap((f) =>
      f.kind === 'area' && f.class === 'building' ? ringSegments(f.rings[0]!, false) : [],
    ),
  ]);
  const edges = (sub: string) =>
    segmentIndex(
      features.flatMap((f) =>
        f.kind === 'area' && f.class === 'landuse' && f.sub === sub
          ? f.rings.flatMap((ring) => ringSegments(ring, false))
          : [],
      ),
    );
  const piers = edges('pier'),
    beaches = edges('beach');
  const built = segmentIndex(
    features.flatMap((f) =>
      f.kind === 'area' && f.class === 'water' && WALLED.has(f.sub ?? '')
        ? f.rings.flatMap((ring) => ringSegments(ring, false))
        : [],
    ),
  );
  const shore = segmentIndex(rings.flatMap((ring) => ringSegments(ring.points, true)));
  const positions: number[] = [],
    colours: number[] = [],
    contact: number[] = [];
  const wall = new Color(palette.context.waterWall),
    bank = new Color(palette.context.waterBank),
    sand = new Color(palette.context.landuseSub.beach);
  const stats: WaterStats = {
    rings: rings.length,
    wallM: 0,
    slopeM: 0,
    shortened: 0,
    triangles: 0,
    buildMs: 0,
  };
  /** A pier's side is a wall; a beach slopes in sand; else a wall in town or by built water. */
  const bankOf = (middle: Vec2) => {
    if (piers.near(middle, 1)) return { walled: true, beach: false };
    if (beaches.near(middle, 1)) return { walled: false, beach: true };
    return { walled: urban.near(middle, URBAN_M) || built.near(middle, 1), beach: false };
  };
  for (const ring of rings) {
    const waterM = levelOf(ring.widthM);
    const footM = waterM - 0.6;
    const slopeM = Math.min(8, Math.max(0.8, 0.3 * ring.widthM));
    // Water lies left of travel (outer rings counter-clockwise by `areaD`, holes clockwise), so
    // the inward normal is (-dy, dx).
    const pieces: { a: Vec2; b: Vec2; n: Vec2; walled: boolean; beach: boolean }[] = [];
    const pts = ring.points;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i]!,
        b = pts[(i + 1) % pts.length]!;
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      if (!length) continue;
      const n = { x: -(b.y - a.y) / length, y: (b.x - a.x) / length };
      const count = Math.ceil(length / PIECE_M);
      for (let k = 0; k < count; k++) {
        const p = { x: a.x + ((b.x - a.x) * k) / count, y: a.y + ((b.y - a.y) * k) / count };
        const q = {
          x: a.x + ((b.x - a.x) * (k + 1)) / count,
          y: a.y + ((b.y - a.y) * (k + 1)) / count,
        };
        const middle = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
        pieces.push({
          a: p,
          b: q,
          n,
          ...bankOf(middle),
        });
      }
    }
    // A slope's foot at each piece start: along the mean of the two pieces' normals, mitred (at
    // most twice the slope), halved until it crosses no shore; the edge itself where a wall meets.
    const foot = pieces.map((piece, i) => {
      const before = pieces[(i - 1 + pieces.length) % pieces.length]!;
      if (piece.walled || before.walled) return piece.a;
      const nx = piece.n.x + before.n.x,
        ny = piece.n.y + before.n.y;
      const length = Math.hypot(nx, ny);
      if (length < 1e-6) return piece.a;
      let d = slopeM / Math.max(0.5, length / 2);
      for (let tries = 0; tries < 4; tries++, d /= 2) {
        const p = { x: piece.a.x + (nx / length) * d, y: piece.a.y + (ny / length) * d };
        if (!shore.crosses(piece.a, p)) {
          if (tries) stats.shortened++;
          return p;
        }
      }
      stats.shortened++;
      return piece.a;
    });
    pieces.forEach((piece, i) => {
      const fa = foot[i]!,
        fb = foot[(i + 1) % pieces.length]!;
      const quad = [
        [piece.a, GROUND_M],
        [piece.b, GROUND_M],
        [fb, footM],
        [piece.a, GROUND_M],
        [fb, footM],
        [fa, footM],
      ] as const;
      const colour = piece.walled ? wall : piece.beach ? sand : bank;
      // TASK-512: the wet line where the water meets a wall, for the reflective look.
      if (piece.walled) {
        const off = (p: Vec2) => ({
          x: p.x + piece.n.x * CONTACT_OFF_M,
          y: p.y + piece.n.y * CONTACT_OFF_M,
        });
        const [ca, cb] = [off(piece.a), off(piece.b)];
        for (const [p, y] of [
          [ca, waterM],
          [cb, waterM],
          [cb, waterM + CONTACT_M],
          [ca, waterM],
          [cb, waterM + CONTACT_M],
          [ca, waterM + CONTACT_M],
        ] as const)
          contact.push(p.x, y, p.y);
      }
      for (const [p, y] of quad) {
        positions.push(p.x, y, p.y);
        colours.push(colour.r, colour.g, colour.b);
      }
      const length = Math.hypot(piece.b.x - piece.a.x, piece.b.y - piece.a.y);
      if (piece.walled) stats.wallM += length;
      else stats.slopeM += length;
    });
  }
  // The surface and the footprint: one triangulation, at the water's level and at ground level.
  const surface: number[] = [],
    mask: number[] = [];
  // TASK-512: the reflective surface's current, boil size and fetch at each vertex, and each water
  // body's level and extent, for the mirror plane.
  const currentAt = waterCurrents(features);
  const flow: number[] = [],
    fetch: number[] = [];
  const levels = waterLevels(features);
  for (const [k, outer] of rings.filter((r) => areaD(r.points) > 0).entries()) {
    const holes = rings.filter(
      (r) =>
        areaD(r.points) < 0 && pointInPolygon(r.points[0]!, [...outer.points, outer.points[0]!]),
    );
    const y = levels[k]!.y;
    const points = [outer.points, ...holes.map((h) => h.points)];
    const all = points.flat();
    const vectors = points.map((ring) => ring.map((p) => new Vector2(p.x, p.y)));
    const currents = new Map<Vec2, readonly [number, number, number]>();
    for (const triangle of ShapeUtils.triangulateShape(vectors[0]!, vectors.slice(1)))
      for (const p of triangle.map((i) => all[i]!)) {
        surface.push(p.x, y, p.y);
        mask.push(p.x, 0, p.y);
        let current = currents.get(p);
        if (!current) currents.set(p, (current = currentAt(p, outer.widthM)));
        flow.push(...current);
        fetch.push(2 * outer.widthM);
      }
  }
  const water = new Color(palette.context.water);
  for (let i = 0; i < surface.length; i += 3) colours.push(water.r, water.g, water.b);
  const bodyGeometry = new BufferGeometry();
  bodyGeometry.setAttribute('position', new Float32BufferAttribute([...positions, ...surface], 3));
  bodyGeometry.setAttribute('color', new Float32BufferAttribute(colours, 3));
  bodyGeometry.computeVertexNormals();
  const maskGeometry = new BufferGeometry();
  maskGeometry.setAttribute('position', new Float32BufferAttribute(mask, 3));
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
  surfaceGeometry.setAttribute('position', new Float32BufferAttribute(surface, 3));
  surfaceGeometry.setAttribute('flow', new Float32BufferAttribute(flow, 3));
  surfaceGeometry.setAttribute('wave', new Float32BufferAttribute(fetch.length * 2, 2));
  surfaceGeometry.userData.fetch = new Float32Array(fetch);
  surfaceGeometry.computeVertexNormals();
  surfaceGeometry.computeBoundingBox();
  const reflective = new Mesh(surfaceGeometry, waterMaterial(palette.context.water));
  reflective.material.side = DoubleSide;
  reflective.name = 'water surface';
  reflective.receiveShadow = true;
  reflective.visible = false;
  // The wet line shows with the reflective surface (a child, so it hides with it).
  const contactGeometry = new BufferGeometry();
  contactGeometry.setAttribute('position', new Float32BufferAttribute(contact, 3));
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
    wallVertices: positions.length / 3,
    levels,
    stats,
    empty: !rings.length,
  };
}

export type Water = ReturnType<typeof buildWater>;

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
      pointInPolygon({ x, y }, [...l.ring, l.ring[0]!])
    )
      return l.y;
  return undefined;
}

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
      stencilRef: STENCIL,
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
 * ground, basemap tiles). */
export function skipWater(material: Material, skip = true) {
  if (material.stencilWrite === skip) return;
  material.stencilWrite = skip;
  material.stencilWriteMask = 0;
  material.stencilRef = STENCIL;
  material.stencilFunc = NotEqualStencilFunc;
  material.needsUpdate = true;
}
