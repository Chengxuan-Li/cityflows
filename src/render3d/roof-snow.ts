import {
  ClipType,
  EndType,
  FillRule,
  JoinType,
  PolyTreeD,
  booleanOpD,
  booleanOpDWithPolyTree,
  inflatePathsD,
  type PathsD,
  type PolyPathD,
} from 'clipper2-ts';
import {
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  Group,
  Mesh,
  MeshLambertMaterial,
  ShapeUtils,
  Uint32BufferAttribute,
  Vector2,
  Vector3,
} from 'three';
import type { Vec2 } from '../geo/vec2';
import type { RoofSource } from './context';
import { guessRoof } from './guessed-roofs';
import { buildRoof } from './roofs';
import { roofPlanKey, type RoofPlan } from './rooftops';
import { surfaceUniforms } from './wet-snow';

// TASK-516: the snow lying on the roofs as a layer with depth, over the roof as it is drawn in
// each style (Standard's mapped roofs, the model city's guessed ones, plain blocks).
//
// - Depth by pitch: Eurocode 1 (EN 1991-1-3, the roof shape coefficient mu1) keeps the snow load
//   whole on roofs up to 30 degrees and lets it fall linearly to nothing at 60, where it slides
//   off. A face holds `snowDepth(pitch)`: 0.3 m to 30 degrees, none from 60. Onions, the steep
//   sides of a barrel or dome and a mansard's lower slopes stay bare; the roof's own whitening
//   (wet-snow.ts) still dusts them.
// - The layer follows the roof: each snowy face of the roof's triangles, lifted by its depth
//   (straight up, as snow falls, so the depth over a pitch is the snowfall's), welded so ridges,
//   hips and valleys join. Where the snow ends, at the eaves, the verges, a flat roof's edge or
//   the break onto a face too steep to hold it, it rounds over in a cornice that reaches past the
//   edge by half its depth and droops a third of it below.
// - A flat roof with a parapet and plant (the drawn styles' roof props, rooftops.ts) holds its
//   snow inside the parapet, drifted up against it and against stair housings, and kept clear of
//   the warm plant and the posts, its edge rounding down to the roof there. The roof is tessellated
//   in bands inset from those edges so the drift and the rounding have corners to lie on.
// - Built tile by tile round the camera, nearest first, a roof at a time within a few
//   milliseconds a frame; it grows and melts with the snow (`surfSnow`) by scaling each corner's
//   offset from the roof under it.

/** The layer's sizes, in metres and degrees. */
export const roofSnowShape = {
  /** Its depth up to `holdDeg`, falling to none at `slideDeg`. */
  depthM: 0.3,
  holdDeg: 30,
  slideDeg: 60,
  /** The cornice at an open edge: how far past it, and how far below it, over the depth there. */
  overhang: 0.5,
  droop: 0.35,
  /** Steps in the cornice's quarter round. */
  steps: 4,
  /** A drift against a parapet or a stair housing: how much higher, and how far it reaches. */
  driftM: 0.25,
  driftReachM: 1.5,
  /** Where the snow keeps clear of a prop, its edge rounds down over this width. */
  roundM: 0.3,
  /** The tiles the layer is built in, and how far from the camera they are built and drawn. */
  tileM: 128,
  rangeM: 400,
};

/** The snow's depth on a face of `pitchDeg` degrees, in metres. */
export function snowDepth(pitchDeg: number) {
  const { depthM, holdDeg, slideDeg } = roofSnowShape;
  return depthM * Math.min(1, Math.max(0, (slideDeg - pitchDeg) / (slideDeg - holdDeg)));
}

/** The fresh snow's albedo, as the ground's (wet-snow.ts's cfwSurface). */
const snowColour = new Color().setRGB(0.83, 0.86, 0.9);

/** A layer under construction: corners at their full depth, each with its rise (its offset from
 * the roof it lies on, which the vertex code scales by the snow), and triangles. */
export class SnowMesh {
  readonly position: number[] = [];
  readonly rise: number[] = [];
  /** A corner's own normal, or NaN to smooth it over its triangles. */
  readonly normal: number[] = [];
  readonly index: number[] = [];
  private welds = new Map<string, number>();

  /** A new roof: corners are welded within one roof only. */
  roof() {
    this.welds.clear();
  }

  corner(
    x: number,
    y: number,
    z: number,
    rx: number,
    ry: number,
    rz: number,
    weld = false,
    normal?: readonly [number, number, number],
  ) {
    const key = weld
      ? `${Math.round(x * 1000)},${Math.round(y * 1000)},${Math.round(z * 1000)}`
      : '';
    if (weld) {
      const known = this.welds.get(key);
      if (known !== undefined) return known;
    }
    const i = this.position.length / 3;
    this.position.push(x, y, z);
    this.rise.push(rx, ry, rz);
    this.normal.push(...(normal ?? [NaN, NaN, NaN]));
    if (weld) this.welds.set(key, i);
    return i;
  }

  /** A triangle, wound to face `toward`. */
  triangle(a: number, b: number, c: number, toward: readonly [number, number, number]) {
    const p = this.position;
    const ux = p[b * 3]! - p[a * 3]!,
      uy = p[b * 3 + 1]! - p[a * 3 + 1]!,
      uz = p[b * 3 + 2]! - p[a * 3 + 2]!;
    const vx = p[c * 3]! - p[a * 3]!,
      vy = p[c * 3 + 1]! - p[a * 3 + 1]!,
      vz = p[c * 3 + 2]! - p[a * 3 + 2]!;
    const nx = uy * vz - uz * vy,
      ny = uz * vx - ux * vz,
      nz = ux * vy - uy * vx;
    if (nx * toward[0] + ny * toward[1] + nz * toward[2] < 0) this.index.push(a, c, b);
    else this.index.push(a, b, c);
  }

  get triangles() {
    return this.index.length / 3;
  }

  /** The geometry, with normals smoothed over the welded corners where they have none of their
   * own. */
  geometry() {
    const p = this.position;
    const normal = new Float32Array(p.length);
    for (let t = 0; t < this.index.length; t += 3) {
      const [a, b, c] = [this.index[t]!, this.index[t + 1]!, this.index[t + 2]!];
      const ux = p[b * 3]! - p[a * 3]!,
        uy = p[b * 3 + 1]! - p[a * 3 + 1]!,
        uz = p[b * 3 + 2]! - p[a * 3 + 2]!;
      const vx = p[c * 3]! - p[a * 3]!,
        vy = p[c * 3 + 1]! - p[a * 3 + 1]!,
        vz = p[c * 3 + 2]! - p[a * 3 + 2]!;
      const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
      for (const i of [a, b, c]) for (let k = 0; k < 3; k++) normal[i * 3 + k]! += n[k]!;
    }
    for (let i = 0; i < normal.length; i += 3) {
      if (!Number.isNaN(this.normal[i]!))
        for (let k = 0; k < 3; k++) normal[i + k] = this.normal[i + k]!;
      const l = Math.hypot(normal[i]!, normal[i + 1]!, normal[i + 2]!) || 1;
      normal[i]! /= l;
      normal[i + 1]! /= l;
      normal[i + 2]! /= l;
    }
    return new BufferGeometry()
      .setAttribute('position', new Float32BufferAttribute(p, 3))
      .setAttribute('normal', new Float32BufferAttribute(normal, 3))
      .setAttribute('rise', new Float32BufferAttribute(this.rise, 3))
      .setIndex(new Uint32BufferAttribute(this.index, 1));
  }
}

const UP = [0, 1, 0] as const;

/** Lays the snow on a roof given as triangles (x, y, z, nine numbers a triangle, wound to face
 * out of the roof): each face by its pitch, rounded over where the snow ends. */
export function layOn(roof: ArrayLike<number>, out: SnowMesh) {
  const { overhang, droop, steps } = roofSnowShape;
  out.roof();
  // The roof's corners, welded to the millimetre.
  const ids = new Map<string, number>();
  const at: number[] = [];
  const id = (i: number) => {
    const x = roof[i]!,
      y = roof[i + 1]!,
      z = roof[i + 2]!;
    const key = `${Math.round(x * 1000)},${Math.round(y * 1000)},${Math.round(z * 1000)}`;
    let k = ids.get(key);
    if (k === undefined) {
      k = at.length / 3;
      ids.set(key, k);
      at.push(x, y, z);
    }
    return k;
  };
  const faces: { v: [number, number, number]; n: [number, number, number]; depth: number }[] = [];
  for (let i = 0; i + 8 < roof.length; i += 9) {
    const v: [number, number, number] = [id(i), id(i + 3), id(i + 6)];
    if (v[0] === v[1] || v[1] === v[2] || v[0] === v[2]) continue;
    const ux = roof[i + 3]! - roof[i]!,
      uy = roof[i + 4]! - roof[i + 1]!,
      uz = roof[i + 5]! - roof[i + 2]!;
    const vx = roof[i + 6]! - roof[i]!,
      vy = roof[i + 7]! - roof[i + 1]!,
      vz = roof[i + 8]! - roof[i + 2]!;
    const nx = uy * vz - uz * vy,
      ny = uz * vx - ux * vz,
      nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    if (l < 1e-9 || ny / l < 0.01) continue;
    const depth = snowDepth((Math.acos(Math.min(1, ny / l)) * 180) / Math.PI);
    if (depth > 0) faces.push({ v, n: [nx / l, ny / l, nz / l], depth });
  }
  if (!faces.length) return;
  // Each corner's depth (the mean of its snowy faces') and normal.
  const count = at.length / 3;
  const depth = new Float64Array(count),
    faceCount = new Uint16Array(count),
    normal = new Float64Array(count * 3);
  const edges = new Map<number, number>();
  for (const [f, face] of faces.entries())
    for (let k = 0; k < 3; k++) {
      const a = face.v[k]!,
        b = face.v[(k + 1) % 3]!;
      depth[a]! += face.depth;
      faceCount[a]!++;
      for (let j = 0; j < 3; j++) normal[a * 3 + j]! += face.n[j]!;
      const key = Math.min(a, b) * count + Math.max(a, b);
      edges.set(key, edges.has(key) ? -1 : f);
    }
  for (let i = 0; i < count; i++) depth[i]! /= faceCount[i] || 1;
  // The top: every corner of a snowy face raised by its depth.
  const top = new Map<number, number>();
  const raised = (v: number) => {
    let i = top.get(v);
    if (i === undefined) {
      i = out.corner(at[v * 3]!, at[v * 3 + 1]! + depth[v]!, at[v * 3 + 2]!, 0, depth[v]!, 0);
      top.set(v, i);
    }
    return i;
  };
  for (const face of faces)
    out.triangle(raised(face.v[0]), raised(face.v[1]), raised(face.v[2]), UP);
  // Where the snow ends: an edge of one snowy face, unless another snowy face lies just beyond it
  // (a corner of one face on the middle of another's edge).
  const covered = (x: number, z: number, y: number, self: number) =>
    faces.some((face, f) => {
      if (f === self) return false;
      const [a, b, c] = face.v.map((v) => [at[v * 3]!, at[v * 3 + 1]!, at[v * 3 + 2]!]) as [
        number[],
        number[],
        number[],
      ];
      const d = (b[0]! - a[0]!) * (c[2]! - a[2]!) - (c[0]! - a[0]!) * (b[2]! - a[2]!);
      if (Math.abs(d) < 1e-12) return false;
      const s = ((x - a[0]!) * (c[2]! - a[2]!) - (c[0]! - a[0]!) * (z - a[2]!)) / d;
      const t = ((b[0]! - a[0]!) * (z - a[2]!) - (x - a[0]!) * (b[2]! - a[2]!)) / d;
      if (s < -1e-6 || t < -1e-6 || s + t > 1 + 1e-6) return false;
      return Math.abs(a[1]! + s * (b[1]! - a[1]!) + t * (c[1]! - a[1]!) - y) < 0.3;
    });
  const open: { a: number; b: number; out: [number, number] }[] = [];
  const outward = new Map<number, { x: number; z: number; first?: [number, number] }>();
  for (const [key, f] of edges) {
    if (f < 0) continue;
    const a = Math.floor(key / count),
      b = key % count;
    const face = faces[f]!;
    const c = face.v.find((v) => v !== a && v !== b)!;
    const ex = at[b * 3]! - at[a * 3]!,
      ez = at[b * 3 + 2]! - at[a * 3 + 2]!;
    const l = Math.hypot(ex, ez);
    if (l < 1e-6) continue;
    let ox = ez / l,
      oz = -ex / l;
    if (ox * (at[c * 3]! - at[a * 3]!) + oz * (at[c * 3 + 2]! - at[a * 3 + 2]!) > 0) {
      ox = -ox;
      oz = -oz;
    }
    const mx = (at[a * 3]! + at[b * 3]!) / 2 + ox * 0.05,
      mz = (at[a * 3 + 2]! + at[b * 3 + 2]!) / 2 + oz * 0.05;
    if (covered(mx, mz, (at[a * 3 + 1]! + at[b * 3 + 1]!) / 2, f)) continue;
    open.push({ a, b, out: [ox, oz] });
    for (const v of [a, b]) {
      const o = outward.get(v) ?? { x: 0, z: 0 };
      o.x += ox;
      o.z += oz;
      o.first ??= [ox, oz];
      outward.set(v, o);
    }
  }
  // Each open corner's cornice: a quarter round from the top, out along the face (the mitre of its
  // open edges' outward directions, laid in the face's plane) and down, then back under to the
  // roof's edge. Rows 0 to `steps`, then the underside.
  const rows = new Map<number, number[]>();
  for (const [v, o] of outward) {
    let l = Math.hypot(o.x, o.z);
    let [mx, mz] = l > 1e-3 ? [o.x / l, o.z / l] : o.first!;
    // The mitre: as long as it must be to stand off both edges by the same, at most twice.
    const cos = mx * o.first![0] + mz * o.first![1];
    const mitre = Math.min(2, 1 / Math.max(0.5, cos));
    mx *= mitre;
    mz *= mitre;
    const n = [normal[v * 3]!, normal[v * 3 + 1]!, normal[v * 3 + 2]!];
    l = Math.hypot(n[0]!, n[1]!, n[2]!);
    const nx = n[0]! / l,
      ny = n[1]! / l,
      nz = n[2]! / l;
    const along = mx * nx + mz * nz;
    let ax = mx - nx * along,
      ay = -ny * along,
      az = mz - nz * along;
    const al = Math.hypot(ax, ay, az) || 1;
    const scale = Math.hypot(mx, mz) / al;
    ax *= scale;
    ay *= scale;
    az *= scale;
    const d = depth[v]!,
      reach = overhang * d,
      sag = droop * d;
    const ex = at[v * 3]!,
      ey = at[v * 3 + 1]!,
      ez = at[v * 3 + 2]!;
    const row = [raised(v)];
    for (let k = 1; k <= steps; k++) {
      const phi = (k / steps) * (Math.PI / 2);
      const s = Math.sin(phi),
        c = Math.cos(phi);
      const rx = ax * reach * s,
        ry = ay * reach * s + d * c - sag * s,
        rz = az * reach * s;
      row.push(out.corner(ex + rx, ey + ry, ez + rz, rx, ry, rz));
    }
    row.push(
      out.corner(
        ex - nx * 0.02,
        ey - ny * 0.02,
        ez - nz * 0.02,
        -nx * 0.02,
        -ny * 0.02,
        -nz * 0.02,
      ),
    );
    rows.set(v, row);
  }
  for (const { a, b, out: o } of open) {
    const ra = rows.get(a)!,
      rb = rows.get(b)!;
    for (let k = 0; k <= steps; k++) {
      const phi = ((k + 0.5) / steps) * (Math.PI / 2);
      const toward: [number, number, number] =
        k < steps ? [o[0] * Math.sin(phi), Math.cos(phi), o[1] * Math.sin(phi)] : [0, -1, 0];
      out.triangle(ra[k]!, rb[k]!, rb[k + 1]!, toward);
      out.triangle(ra[k]!, rb[k + 1]!, ra[k + 1]!, toward);
    }
  }
}

const openRing = <T extends Vec2>(ring: readonly T[]) => {
  const a = ring[0]!,
    b = ring[ring.length - 1]!;
  return ring.length > 1 && a.x === b.x && a.y === b.y ? ring.slice(0, -1) : ring.slice();
};
const signedArea = (ring: readonly Vec2[]) =>
  ring.reduce((sum, p, i) => {
    const q = ring[(i + 1) % ring.length]!;
    return sum + p.x * q.y - q.x * p.y;
  }, 0) / 2;

/** The distance from p to the segment ab. */
function segmentDistance(p: Vec2, a: Vec2, b: Vec2) {
  const dx = b.x - a.x,
    dy = b.y - a.y,
    l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l)) : 0;
  const x = p.x - a.x - t * dx,
    y = p.y - a.y - t * dy;
  return Math.sqrt(x * x + y * y);
}

/** The signed distance from p to a prop's box (negative inside), its angle's cosine and sine `c`, `s`. */
function boxDistance(p: Vec2, item: RoofPlan['items'][number], c: number, s: number) {
  // The box's own x runs along (cos, -sin) in plan (rooftops.ts's turn about the up axis).
  const dx = p.x - item.x,
    dy = p.y - item.y;
  const u = Math.abs(dx * c - dy * s) - item.w / 2,
    v = Math.abs(dx * s + dy * c) - item.d / 2;
  const x = Math.max(u, 0),
    y = Math.max(v, 0);
  return Math.sqrt(x * x + y * y) + Math.min(Math.max(u, v), 0);
}

function boxPath(item: RoofPlan['items'][number]): PathsD[number] {
  const c = Math.cos(item.angle),
    s = Math.sin(item.angle);
  return [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].map(([i, j]) => {
    const u = (i! * item.w) / 2,
      v = (j! * item.d) / 2;
    return { x: item.x + u * c + v * s, y: item.y - u * s + v * c };
  });
}

/** Outer rings with their holes, as a polygon tree gives them. */
function regions(tree: PolyTreeD) {
  const out: { outer: Vec2[]; holes: Vec2[][] }[] = [];
  const walk = (node: PolyPathD) => {
    for (let i = 0; i < node.count; i++) {
      const outer = node.child(i);
      const holes = Array.from({ length: outer.count }, (_, j) => outer.child(j));
      out.push({ outer: [...outer.poly!], holes: holes.map((h) => [...h.poly!]) });
      holes.forEach(walk);
    }
  };
  walk(tree);
  return out;
}

/** Lays the snow on a flat roof with a parapet and props, at `roofY`: inside the parapet, drifted
 * against it and the stair housings, clear of the warm plant and the posts. */
export function layWithProps(plan: RoofPlan, roofY: number, out: SnowMesh) {
  const { depthM, driftM, driftReachM, roundM } = roofSnowShape;
  out.roof();
  const rings = [plan.ring, ...plan.holes].map((ring, i) => {
    const open = openRing(ring);
    return signedArea(open) > 0 === (i === 0) ? open : open.reverse();
  });
  const inside = inflatePathsD(rings, -plan.parapetM, JoinType.Miter, EndType.Polygon, 2, 3);
  const props = plan.items.flatMap((item) =>
    item.gapM > 0
      ? inflatePathsD([boxPath(item)], item.gapM, JoinType.Round, EndType.Polygon, 2, 3, 0.05)
      : [boxPath(item)],
  );
  const region = props.length
    ? booleanOpD(ClipType.Difference, inside, props, FillRule.NonZero, 3)
    : inside;
  if (!region.length) return;
  const edges = rings.flatMap((ring) => ring.map((a, i) => [a, ring[(i + 1) % ring.length]!]));
  // Each prop's turn, and how far off it still shapes the snow (squared, from its middle).
  const turns = plan.items.map((item) => [Math.cos(item.angle), Math.sin(item.angle)] as const);
  const reach = plan.items.map(
    (item) =>
      (Math.hypot(item.w, item.d) / 2 + (item.gapM > 0 ? item.gapM + roundM : driftReachM)) ** 2,
  );
  const height = (p: Vec2) => {
    let wall = Infinity;
    for (const [a, b] of edges) wall = Math.min(wall, segmentDistance(p, a!, b!));
    let drift = wall - plan.parapetM,
      gap = Infinity;
    for (const [i, item] of plan.items.entries()) {
      if ((p.x - item.x) ** 2 + (p.y - item.y) ** 2 > reach[i]!) continue;
      const d = boxDistance(p, item, turns[i]![0], turns[i]![1]);
      if (item.gapM > 0) gap = Math.min(gap, d - item.gapM);
      else drift = Math.min(drift, d);
    }
    const g = Math.max(0, gap) / roundM;
    const round = g >= 1 ? 1 : Math.sqrt(1 - (1 - g) * (1 - g));
    const f = Math.max(0, drift) / driftReachM;
    return round * (depthM + (f >= 1 ? 0 : driftM * (1 - f) * (1 - f)));
  };
  // Bands inset from the snow's edges, then the middle.
  const insets = [0.15, 0.5, driftReachM];
  const levels: PathsD[] = [
    region,
    ...insets.map((d) => inflatePathsD(region, -d, JoinType.Miter, EndType.Polygon, 2, 3)),
  ];
  const pieces: { outer: Vec2[]; holes: Vec2[][] }[] = [];
  for (let k = 0; k < levels.length; k++) {
    if (!levels[k]!.length) break;
    const tree = new PolyTreeD();
    const next = levels[k + 1];
    if (next?.length)
      booleanOpDWithPolyTree(ClipType.Difference, levels[k]!, next, tree, FillRule.NonZero, 3);
    else booleanOpDWithPolyTree(ClipType.Union, levels[k]!, null, tree, FillRule.NonZero, 3);
    pieces.push(...regions(tree));
  }
  const shared = new Map<string, number>();
  for (const { outer, holes } of pieces) {
    const points = [outer, ...holes].flat();
    // A ring is shared by the bands either side of it: its corners once.
    const corners = points.map((p) => {
      const key = `${Math.round(p.x * 1000)},${Math.round(p.y * 1000)}`;
      let i = shared.get(key);
      if (i === undefined) {
        // The normal from the height's slope, so long thin triangles shade as the drift does.
        const h = height(p);
        const e = 0.02;
        const nx = (h - height({ x: p.x + e, y: p.y })) / e,
          nz = (h - height({ x: p.x, y: p.y + e })) / e;
        shared.set(key, (i = out.corner(p.x, roofY + h, p.y, 0, h, 0, false, [nx, 1, nz])));
      }
      return i;
    });
    const triangles = ShapeUtils.triangulateShape(
      outer.map((p) => new Vector2(p.x, p.y)),
      holes.map((hole) => hole.map((p) => new Vector2(p.x, p.y))),
    );
    for (const [a, b, c] of triangles) out.triangle(corners[a!]!, corners[b!]!, corners[c!]!, UP);
  }
}

/** What the roofs are drawn as: plain blocks (building details off) or their mapped shapes; the
 * model city's guessed roofs on the buildings within `radiusM` of `centre`; the roofs with props,
 * by `roofPlanKey`; and the ground, for the guessed roofs' footing. */
export interface RoofLook {
  blocks: boolean;
  guessed?: { centre: Vec2; radiusM: number };
  plans?: ReadonlyMap<string, RoofPlan>;
  groundAt: (x: number, z: number) => number;
}

/** Lays the snow on one building piece's roof as `look` draws it. */
export function roofSnow(source: RoofSource, look: RoofLook, out: SnowMesh) {
  const { outline, piece, roof, base, topM } = source;
  const corner = outline.rings[0]![0]!;
  if (
    look.guessed &&
    Math.hypot(corner.x - look.guessed.centre.x, corner.y - look.guessed.centre.y) <=
      look.guessed.radiusM
  ) {
    // As guessed-roofs.ts builds it, on the outline's lowest corner.
    const guess = guessRoof(piece);
    if (guess) {
      const built = buildRoof({
        ...piece,
        heightM: guess.heightM + guess.roofM,
        roof: { ...piece.roof, shape: guess.shape, heightM: guess.roofM },
      });
      built.infill.dispose();
      const drawn = built.shape !== 'flat' && !built.fallbackReason;
      if (drawn) {
        let low = Infinity;
        for (const p of outline.rings[0]!) low = Math.min(low, look.groundAt(p.x, p.y));
        layOn(
          built.roof.translate(0, Number.isFinite(low) ? low : 0, 0).getAttribute('position').array,
          out,
        );
      }
      built.roof.dispose();
      if (drawn) return;
    }
  }
  const plan = look.plans?.get(roofPlanKey(piece.rings[0]!, topM));
  if (plan) return layWithProps(plan, base + topM, out);
  if (look.blocks) {
    const rings = piece.rings.map((ring) => openRing(ring).map((p) => new Vector2(p.x, p.y)));
    const triangles = ShapeUtils.triangulateShape(rings[0]!, rings.slice(1));
    const points = rings.flat();
    const y = base + topM;
    const flat: number[] = [];
    for (const t of triangles) {
      // Wound to face up: x east, z south.
      const [a, b, c] = t.map((i) => points[i]!) as [Vector2, Vector2, Vector2];
      const up = (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y) < 0;
      for (const p of up ? [a, b, c] : [a, c, b]) flat.push(p.x, y, p.y);
    }
    return layOn(flat, out);
  }
  const built = buildRoof(roof);
  built.infill.dispose();
  layOn(built.roof.translate(0, base, 0).getAttribute('position').array, out);
  built.roof.dispose();
}

interface Tile {
  centre: Vector3;
  roofs: RoofSource[];
  mesh?: Mesh;
  /** Built for the current look; while building, the next roof and the layer so far. */
  built: boolean;
  next: number;
  layer?: SnowMesh;
}

/** The roofs' snow round the view, built tile by tile as the view comes near. */
export class RoofSnow {
  readonly group = new Group();
  private readonly tiles = new Map<string, Tile>();
  private readonly material = new MeshLambertMaterial({ color: snowColour });
  private look: RoofLook | undefined;
  private lookKey = '';
  /** Roofs and tiles built, triangles drawn; times in ms: the tile index, the longest frame's
   * building, the slowest roof, and all the building. */
  readonly stats = {
    roofs: 0,
    tiles: 0,
    triangles: 0,
    indexMs: 0,
    frameMs: 0,
    roofMs: 0,
    buildMs: 0,
  };

  constructor(readonly roofs: readonly RoofSource[]) {
    const start = performance.now();
    this.group.name = 'roof-snow';
    this.group.visible = false;
    this.material.polygonOffset = true;
    this.material.polygonOffsetFactor = -1;
    this.material.polygonOffsetUnits = -1;
    this.material.onBeforeCompile = (shader) => {
      shader.uniforms.surfSnow = surfaceUniforms.surfSnow;
      shader.vertexShader =
        `attribute vec3 rise;\nuniform float surfSnow;\n${shader.vertexShader}`.replace(
          '#include <begin_vertex>',
          'vec3 transformed = position - rise * (1.0 - surfSnow);',
        );
    };
    this.material.customProgramCacheKey = () => 'roof-snow';
    const t = roofSnowShape.tileM;
    for (const roof of roofs) {
      const p = roof.outline.rings[0]![0]!;
      const key = `${Math.floor(p.x / t)},${Math.floor(p.y / t)}`;
      let tile = this.tiles.get(key);
      if (!tile) {
        tile = {
          centre: new Vector3((Math.floor(p.x / t) + 0.5) * t, 0, (Math.floor(p.y / t) + 0.5) * t),
          roofs: [],
          built: false,
          next: 0,
        };
        this.tiles.set(key, tile);
      }
      tile.roofs.push(roof);
      tile.centre.y += (roof.base + roof.topM - tile.centre.y) / tile.roofs.length;
    }
    this.stats.indexMs = performance.now() - start;
  }

  /** Draws the roofs as `look` does; tiles built for another look are built again, keeping their
   * old layer until then. */
  setLook(look: RoofLook) {
    const g = look.guessed;
    const key = `${look.blocks}|${g ? `${g.centre.x},${g.centre.y},${g.radiusM}` : ''}|${look.plans?.size ?? -1}`;
    if (key === this.lookKey && look.plans === this.look?.plans) return;
    this.lookKey = key;
    this.look = look;
    for (const tile of this.tiles.values()) {
      tile.built = false;
      tile.next = 0;
      tile.layer = undefined;
    }
  }

  /** Shows the tiles within range of `camera` and builds those not yet built, nearest first, a
   * roof at a time for up to `budgetMs`. Returns whether it finished any tile, and whether any in
   * range are still to build. */
  update(camera: Vector3, budgetMs = 4) {
    const start = performance.now();
    const look = this.look!;
    const reach = roofSnowShape.rangeM + roofSnowShape.tileM * 0.71;
    let built = false;
    const waiting: Tile[] = [];
    for (const tile of this.tiles.values()) {
      const near = tile.centre.distanceTo(camera) < reach;
      if (near && !tile.built) waiting.push(tile);
      if (tile.mesh) tile.mesh.visible = near;
    }
    waiting.sort((a, b) => a.centre.distanceTo(camera) - b.centre.distanceTo(camera));
    for (const tile of waiting) {
      if (performance.now() - start >= budgetMs) break;
      const layer = (tile.layer ??= new SnowMesh());
      while (tile.next < tile.roofs.length && performance.now() - start < budgetMs) {
        const roofStart = performance.now();
        roofSnow(tile.roofs[tile.next++]!, look, layer);
        this.stats.roofMs = Math.max(this.stats.roofMs, performance.now() - roofStart);
      }
      if (tile.next < tile.roofs.length) break;
      tile.built = true;
      built = true;
      if (tile.mesh) {
        this.stats.triangles -= (tile.mesh.geometry.index?.count ?? 0) / 3;
        tile.mesh.geometry.dispose();
        tile.mesh.removeFromParent();
        tile.mesh = undefined;
      } else this.stats.tiles++;
      if (layer.triangles) {
        const mesh = new Mesh(layer.geometry(), this.material);
        mesh.name = 'roof-snow tile';
        mesh.receiveShadow = true;
        mesh.geometry.computeBoundingSphere();
        tile.mesh = mesh;
        this.group.add(mesh);
        this.stats.triangles += layer.triangles;
      }
      this.stats.roofs += tile.roofs.length;
      tile.layer = undefined;
    }
    const ms = performance.now() - start;
    this.stats.buildMs += ms;
    this.stats.frameMs = Math.max(this.stats.frameMs, ms);
    return { built, pending: waiting.some((t) => !t.built) };
  }

  dispose() {
    for (const tile of this.tiles.values()) tile.mesh?.geometry.dispose();
    this.group.removeFromParent();
    this.material.dispose();
  }
}
