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
  type Material,
} from 'three';
import { areaD, EndType, FillRule, inflatePathsD, JoinType, unionD } from 'clipper2-ts';
import Flatbush from 'flatbush';
import { pointInPolygon, segmentDistance } from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { ContextFeature, Road } from '../schema';
import type { MapPalette } from '../render/style';
import { triangulate } from './terrain';

/**
 * TASK-488 phase 1 prototype (render only, flat ground): water lies below the land, with a bank
 * inside the water polygon's edge, so roads, buildings and the land around are untouched.
 *
 * The water areas and the waterway ribbons are united (two touching water areas share no bank).
 * Their footprint marks the stencil before the ground plane draws; the ground and the flat context
 * ground skip marked pixels, so the lowered surface and its banks show through. Each edge, cut into
 * pieces of at most `PIECE_M`, is a quay wall where a road or a building is within `URBAN_M` of
 * it, else a grass slope reaching `slope` metres into the water. The drop scales with the
 * water's mean width (2 x area / perimeter), so a 2 m stream drops 0.3 m and a river of 20 m or more 2 m.
 */
const PIECE_M = 8;
const URBAN_M = 14;
const WALL = 0x8e897f;
const STENCIL = 1;

interface Ring {
  points: Vec2[];
  widthM: number;
}

export interface WaterStats {
  rings: number;
  wallM: number;
  slopeM: number;
  triangles: number;
  buildMs: number;
}

/** The water's united rings (outer rings counter-clockwise by `areaD`, holes clockwise), each with
 * the mean width of the polygon it bounds. */
function waterRings(features: readonly ContextFeature[]): Ring[] {
  // Outer rings and ribbons wind positively, holes negatively, so the non-zero union keeps holes
  // and fills where one area overlaps another's hole.
  const wound = (ring: Vec2[], outer: boolean) =>
    areaD(ring) > 0 === outer ? ring : [...ring].reverse();
  const paths: Vec2[][] = [];
  for (const f of features) {
    if (f.kind === 'area' && f.class === 'water')
      paths.push(...f.rings.map((r, i) => wound(r.slice(0, -1), i === 0)));
    else if (f.kind === 'line' && f.class === 'waterway')
      paths.push(
        ...inflatePathsD([f.line], (f.widthM ?? 2) / 2, JoinType.Round, EndType.Butt, 2, 2).map(
          (r) => wound(r, true),
        ),
      );
  }
  if (!paths.length) return [];
  const united = unionD(paths, FillRule.NonZero) as Vec2[][];
  const outers = united.filter((r) => areaD(r) > 0);
  const holes = united.filter((r) => areaD(r) < 0);
  const perimeter = (r: Vec2[]) =>
    r.reduce(
      (s, p, i) => s + Math.hypot(r[(i + 1) % r.length]!.x - p.x, r[(i + 1) % r.length]!.y - p.y),
      0,
    );
  const rings: Ring[] = [];
  for (const outer of outers) {
    const inside = holes.filter((h) => pointInPolygon(h[0]!, outer));
    const area = areaD(outer) + inside.reduce((s, h) => s + areaD(h), 0);
    const length = perimeter(outer) + inside.reduce((s, h) => s + perimeter(h), 0);
    const widthM = (2 * area) / length;
    rings.push({ points: outer, widthM }, ...inside.map((points) => ({ points, widthM })));
  }
  return rings;
}

/** Road centrelines and building outlines, for the wall-or-slope choice. */
function urbanIndex(roads: Record<string, Road>, features: readonly ContextFeature[]) {
  const segments: [Vec2, Vec2][] = [];
  for (const road of Object.values(roads))
    for (let i = 1; i < road.centerline.length; i++)
      segments.push([road.centerline[i - 1]!, road.centerline[i]!]);
  for (const f of features)
    if (f.kind === 'area' && f.class === 'building')
      for (let i = 1; i < f.rings[0]!.length; i++)
        segments.push([f.rings[0]![i - 1]!, f.rings[0]![i]!]);
  const index = new Flatbush(Math.max(1, segments.length));
  for (const [a, b] of segments)
    index.add(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y));
  if (!segments.length) index.add(0, 0, 0, 0);
  index.finish();
  return (p: Vec2) =>
    index
      .search(p.x - URBAN_M, p.y - URBAN_M, p.x + URBAN_M, p.y + URBAN_M)
      .some((i) => segments[i] && segmentDistance(p, segments[i]![0], segments[i]![1]) < URBAN_M);
}

export function buildWater(
  roads: Record<string, Road>,
  features: readonly ContextFeature[],
  palette: MapPalette,
) {
  const start = performance.now();
  const rings = waterRings(features);
  const urban = urbanIndex(roads, features);
  const positions: number[] = [],
    colours: number[] = [];
  const wall = new Color(WALL),
    grass = new Color(palette.context.green);
  const stats: WaterStats = { rings: rings.length, wallM: 0, slopeM: 0, triangles: 0, buildMs: 0 };
  const level = new Map<Ring, number>();
  for (const ring of rings) {
    // The water's surface and the bank's foot, below the ground plane (-0.04 m).
    const waterM = -Math.min(2, Math.max(0.3, 0.1 * ring.widthM));
    const footM = waterM - 0.6;
    const slopeM = Math.min(8, Math.max(0.8, 0.3 * ring.widthM));
    level.set(ring, waterM);
    // Cut each edge into pieces; water lies left of travel (outer rings counter-clockwise by
    // `areaD`, holes clockwise), so the inward normal is (-dy, dx).
    const pieces: { a: Vec2; b: Vec2; n: Vec2; walled: boolean }[] = [];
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
        pieces.push({ a: p, b: q, n, walled: urban(middle) });
      }
    }
    // A slope's foot at each piece start: the mean of the two pieces' normals, mitred (at most
    // twice the slope), or the edge itself where a wall meets it.
    const foot = pieces.map((piece, i) => {
      const before = pieces[(i - 1 + pieces.length) % pieces.length]!;
      if (piece.walled || before.walled) return piece.a;
      const nx = piece.n.x + before.n.x,
        ny = piece.n.y + before.n.y;
      const length = Math.hypot(nx, ny);
      if (length < 1e-6) return piece.a;
      const cos = length / 2;
      const d = slopeM / Math.max(0.5, cos);
      return { x: piece.a.x + (nx / length) * d, y: piece.a.y + (ny / length) * d };
    });
    pieces.forEach((piece, i) => {
      const fa = foot[i]!,
        fb = foot[(i + 1) % pieces.length]!;
      const top = -0.04;
      const quad = [
        [piece.a, top],
        [piece.b, top],
        [fb, footM],
        [piece.a, top],
        [fb, footM],
        [fa, footM],
      ] as const;
      const colour = piece.walled ? wall : grass;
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
  const outers = rings.filter((r) => areaD(r.points) > 0);
  for (const outer of outers) {
    const holes = rings.filter(
      (r) => areaD(r.points) < 0 && pointInPolygon(r.points[0]!, outer.points),
    );
    const y = level.get(outer)!;
    for (const triangle of triangulate([outer.points, ...holes.map((h) => h.points)], false))
      for (const p of triangle) {
        surface.push(p.x, y, p.y);
        mask.push(p.x, 0, p.y);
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
  const footprint = new Mesh(
    maskGeometry,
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
  footprint.name = 'water footprint';
  // Before the ground plane (2) and the flat context ground (3).
  footprint.renderOrder = 1;
  footprint.frustumCulled = false;
  stats.triangles = (positions.length + surface.length) / 9;
  stats.buildMs = performance.now() - start;
  return { body, footprint, stats, empty: !rings.length };
}

/** The ground plane and the flat context ground skip the water's footprint. */
export function skipWater(material: Material) {
  material.stencilWrite = true;
  material.stencilWriteMask = 0;
  material.stencilRef = STENCIL;
  material.stencilFunc = NotEqualStencilFunc;
}
