import Flatbush from 'flatbush';
import {
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  Group,
  InstancedMesh,
  Matrix4,
  MeshLambertMaterial,
  Vector3,
  type Mesh,
  type Object3D,
} from 'three';
import { surfaceUniforms } from './wet-snow';

// TASK-516: snow piled beside what is cleared. Ploughs and shovels throw the snow off the
// carriageway and the walks onto the ground beside them, where it lies in a lumpy bank. The bank
// is drawn as piles, like the vegetation: each a soft mound, many in a row along the edge so they
// overlap into one bank that follows it.
//
// - Where: along the outer edges of the walks' and the carriageway's meshes (an edge is outer when
//   the ground just beyond it is not the same paving; a carriageway's edge on a walk is the walk's
//   kerb, and the walk's other side takes the snow). Not along a bridge deck's edge, which has no
//   ground beside it.
// - Sampled: every pile's place along an edge is jittered by a hash of where it is, so the rows
//   are irregular but the same every time.
// - Only on free ground: a pile is tried on the ground beyond the edge and rejected wherever it
//   would reach the carriageway (its junctions too), a walk, a crossing, a track bed, water, a
//   building or anything else the vegetation keeps off (`clear`). It is shrunk until it fits, so a bank tapers out where
//   the free ground narrows, at a junction or at a wall, and is not drawn where there is none.
// - Its size: the free ground's width beside the edge (half of it at most, a metre across at most)
//   and the cleared width it is ploughed from (a wide road throws more than a walk) set its height,
//   never over `pileShape.capM`.
// - Built tile by tile round the view, nearest first, once the snow lies: a tile's edges are
//   found and sampled a few milliseconds a frame, and drawn instanced, rising with the snow. The piles are the snow's colour, and lit as the ground's snow.

/** Pile sizes and the sampling's, in metres. */
export const pileShape = {
  /** Between piles along an edge, before the jitter. */
  spacingM: 0.9,
  /** How far beyond an edge free ground is measured, and in what steps. */
  reachM: 2.4,
  stepM: 0.3,
  /** Free ground narrower than this takes no pile. */
  minFreeM: 0.45,
  /** The gap between an edge and a pile's foot. */
  gapM: 0.08,
  /** A pile's largest radius across its edge, and its highest. */
  radiusM: 1,
  capM: 0.75,
  /** The cleared width counted, and the tiles the piles are built and drawn in. */
  clearedM: 12,
  tileM: 128,
  rangeM: 250,
};

/** One pile: its foot's centre (x, y, z), the unit vector along its edge (x, z) and away from the
 * cleared paving (x, z), its radii along and across, and its height when the snow lies fully. */
export interface Pile {
  x: number;
  y: number;
  z: number;
  along: [number, number];
  out: [number, number];
  rAlong: number;
  rAcross: number;
  h: number;
}

/** An edge piles may lie along: from a to b (x, y, z), the side away from the paving, and whether
 * it is the carriageway's (or a walk's). */
export interface PileEdge {
  a: [number, number, number];
  b: [number, number, number];
  out: [number, number];
  road: boolean;
}

interface Triangles {
  /** x, y, z of each triangle's three corners, nine numbers a triangle. */
  corners: Float32Array;
  index: Flatbush;
}

const identity = new Matrix4();

/** The triangles of `roots`' meshes, in world space, with a 2D index. */
function triangles(roots: Object3D[]): Triangles {
  const meshes: Mesh<BufferGeometry>[] = [];
  let total = 0;
  for (const root of roots)
    root.traverse((o) => {
      const mesh = o as Mesh<BufferGeometry>;
      const p = mesh.isMesh && mesh.geometry.getAttribute('position');
      if (!p) return;
      meshes.push(mesh);
      total += mesh.geometry.index ? mesh.geometry.index.count : p.count;
    });
  const corners = new Float32Array(total * 3);
  const v = new Vector3();
  let at = 0;
  for (const mesh of meshes) {
    const p = mesh.geometry.getAttribute('position');
    const index = mesh.geometry.index;
    const count = index ? index.count : p.count;
    mesh.updateWorldMatrix(true, false);
    const moved = !mesh.matrixWorld.equals(identity);
    for (let i = 0; i < count; i++) {
      v.fromBufferAttribute(p, index ? index.getX(i) : i);
      if (moved) v.applyMatrix4(mesh.matrixWorld);
      corners[at++] = v.x;
      corners[at++] = v.y;
      corners[at++] = v.z;
    }
  }
  const n = Math.floor(corners.length / 9);
  const index = new Flatbush(Math.max(1, n));
  for (let t = 0; t < n; t++) {
    const c = t * 9;
    index.add(
      Math.min(corners[c]!, corners[c + 3]!, corners[c + 6]!),
      Math.min(corners[c + 2]!, corners[c + 5]!, corners[c + 8]!),
      Math.max(corners[c]!, corners[c + 3]!, corners[c + 6]!),
      Math.max(corners[c + 2]!, corners[c + 5]!, corners[c + 8]!),
    );
  }
  if (!n) index.add(0, 0, 0, 0);
  index.finish();
  return { corners, index };
}

/** Whether (x, z) lies on one of `t`'s triangles. */
function covered(t: Triangles, x: number, z: number) {
  const c = t.corners;
  for (const i of t.index.search(x, z, x, z)) {
    const k = i * 9;
    if (k + 8 >= c.length) continue;
    const ax = c[k]!,
      az = c[k + 2]!,
      bx = c[k + 3]!,
      bz = c[k + 5]!,
      cx = c[k + 6]!,
      cz = c[k + 8]!;
    const d1 = (x - bx) * (az - bz) - (ax - bx) * (z - bz);
    const d2 = (x - cx) * (bz - cz) - (bx - cx) * (z - cz);
    const d3 = (x - ax) * (cz - az) - (cx - ax) * (z - az);
    const negative = d1 < 0 || d2 < 0 || d3 < 0,
      positive = d1 > 0 || d2 > 0 || d3 > 0;
    if (!(negative && positive)) return true;
  }
  return false;
}

/** The edges of `t`'s triangles (of those numbered `only`, if given) that no other of them shares
 * (to the centimetre), each with the unit vector away from its own triangle. */
function outerEdges(t: Triangles, only?: readonly number[]) {
  const c = t.corners;
  const list = only ?? Array.from({ length: c.length / 9 }, (_, i) => i);
  // Each corner's place in centimetres, offset to positive within 40 km (under 2^22 each); an
  // edge is its two places.
  const place = (i: number) =>
    (Math.round(c[i]! * 100) + 2097152) * 4194304 + Math.round(c[i + 2]! * 100) + 2097152;
  const edgeKey = (i: number, j: number) => {
    const a = place(i),
      b = place(j);
    return a < b ? `${a}|${b}` : `${b}|${a}`;
  };
  const seen = new Map<string, number>();
  for (const tri of list) {
    const k = tri * 9;
    for (const [i, j] of [
      [k, k + 3],
      [k + 3, k + 6],
      [k + 6, k],
    ] as const) {
      const e = edgeKey(i, j);
      seen.set(e, (seen.get(e) ?? 0) + 1);
    }
  }
  const edges: { a: number; b: number; out: [number, number] }[] = [];
  for (const tri of list) {
    const k = tri * 9;
    for (const [i, j, o] of [
      [k, k + 3, k + 6],
      [k + 3, k + 6, k],
      [k + 6, k, k + 3],
    ] as const) {
      if (seen.get(edgeKey(i, j)) !== 1) continue;
      const dx = c[j]! - c[i]!,
        dz = c[j + 2]! - c[i + 2]!;
      const length = Math.hypot(dx, dz);
      if (length < 0.05) continue;
      let ox = dz / length,
        oz = -dx / length;
      // Away from the triangle's third corner.
      if (ox * (c[o]! - c[i]!) + oz * (c[o + 2]! - c[i + 2]!) > 0) {
        ox = -ox;
        oz = -oz;
      }
      edges.push({ a: i, b: j, out: [ox, oz] });
    }
  }
  return { corners: c, edges };
}

/** A hash of a place to the centimetre, 0 to 1: the same piles every time. */
export function pileHash(x: number, z: number, salt = 0) {
  let h =
    Math.imul(Math.round(x * 100) | 0, 0x27d4eb2d) ^ Math.imul(Math.round(z * 100) | 0, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15) ^ salt, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Where piles may not lie: the walks and the carriageway (their meshes) and whatever `clear`
 * keeps off ((x, z) to whether a point is free). */
export interface PileGround {
  walk: Triangles;
  road: Triangles;
  clear: (x: number, z: number) => boolean;
  /** The ground's height. */
  groundAt: (x: number, z: number) => number;
}

/** The ground piles are placed on, from the walks' and the carriageway's meshes. */
export function pileGround(
  walks: Object3D[],
  roads: Object3D[],
  clear: (x: number, z: number) => boolean,
  groundAt: (x: number, z: number) => number,
): PileGround {
  return { walk: triangles(walks), road: triangles(roads), clear, groundAt };
}

/** Whether (x, z) is free for a pile; `memo` keeps the answers to the decimetre. */
export function freeForPile(g: PileGround, x: number, z: number, memo?: Map<number, boolean>) {
  const key = memo && Math.round(x * 10) * 1048576 + Math.round(z * 10);
  const known = key !== undefined ? memo!.get(key) : undefined;
  if (known !== undefined) return known;
  const free = !covered(g.walk, x, z) && !covered(g.road, x, z) && g.clear(x, z);
  if (key !== undefined) memo!.set(key, free);
  return free;
}

/** The width of paving cleared onto an edge: across it from its middle, to its far side. */
function clearedWidth(g: PileGround, e: PileEdge) {
  const t = e.road ? g.road : g.walk;
  const mx = (e.a[0] + e.b[0]) / 2,
    mz = (e.a[2] + e.b[2]) / 2;
  let clearedM = 0;
  while (
    clearedM < pileShape.clearedM &&
    covered(t, mx - e.out[0] * (clearedM + 0.25), mz - e.out[1] * (clearedM + 0.25))
  )
    clearedM += 0.5;
  return clearedM;
}

/** The edges piles may lie along (see above): all, or those whose middle lies in `box` (x0, z0,
 * x1, z1), found among the triangles reaching into it. */
export function pileEdges(g: PileGround, box?: [number, number, number, number]): PileEdge[] {
  const result: PileEdge[] = [];
  // Whether one is outer (free ground beyond it), and not a deck's, is left to the sampling.
  const add = (t: Triangles, road: boolean) => {
    const only = box && t.index.search(box[0] - 0.01, box[1] - 0.01, box[2] + 0.01, box[3] + 0.01);
    const { corners: c, edges } = outerEdges(t, only);
    for (const { a, b, out } of edges) {
      if (box) {
        const mx = (c[a]! + c[b]!) / 2,
          mz = (c[a + 2]! + c[b + 2]!) / 2;
        if (mx < box[0] || mx >= box[2] || mz < box[1] || mz >= box[3]) continue;
      }
      // In pieces of 6 m at most, so a frame's sampling stops between them.
      const length = Math.hypot(c[b]! - c[a]!, c[b + 2]! - c[a + 2]!);
      const n = Math.ceil(length / 6);
      const at = (f: number): [number, number, number] => [
        c[a]! + (c[b]! - c[a]!) * f,
        c[a + 1]! + (c[b + 1]! - c[a + 1]!) * f,
        c[a + 2]! + (c[b + 2]! - c[a + 2]!) * f,
      ];
      for (let k = 0; k < n; k++) result.push({ a: at(k / n), b: at((k + 1) / n), out, road });
    }
  };
  add(g.walk, false);
  add(g.road, true);
  return result;
}

/** How high a pile is, at most, by the free ground's width beside its edge and the paving's width
 * cleared onto it: a third of a pile's width, and 0.12 m plus a tenth of the half the plough
 * throws this way; never over `pileShape.capM`. */
export function pileHeight(freeM: number, clearedM: number) {
  const across = Math.min(pileShape.radiusM, (freeM - pileShape.gapM) / 2);
  if (freeM < pileShape.minFreeM || across <= 0) return 0;
  const thrown = Math.min(clearedM, pileShape.clearedM) / 2;
  return Math.min(pileShape.capM, 0.7 * across, 0.12 + 0.1 * thrown);
}

/** The piles along `edges` (see above), added to `piles`; `memo` is shared by neighbouring
 * edges' calls. */
export function samplePiles(
  g: PileGround,
  edges: readonly PileEdge[],
  piles: Pile[] = [],
  memo = new Map<number, boolean>(),
): Pile[] {
  const { spacingM, reachM, stepM, gapM, radiusM, capM } = pileShape;
  const free = (x: number, z: number) => freeForPile(g, x, z, memo);
  for (const e of edges) {
    const dx = e.b[0] - e.a[0],
      dz = e.b[2] - e.a[2];
    const length = Math.hypot(dx, dz);
    const [ox, oz] = e.out;
    // Along, up and out right-handed, as the mound's winding needs (along × up = out).
    const sign = -dz * ox + dx * oz >= 0 ? 1 : -1;
    const along: [number, number] = [(sign * dx) / length, (sign * dz) / length];
    const mx = (e.a[0] + e.b[0]) / 2,
      mz = (e.a[2] + e.b[2]) / 2;
    // Outer: free ground just beyond it (a walk's edge on more walk, or the carriageway's on a
    // walk, is not); and not a deck's, which has no ground beside it.
    if (!free(mx + ox * 0.3, mz + oz * 0.3)) continue;
    if ((e.a[1] + e.b[1]) / 2 - g.groundAt(mx, mz) > 0.5) continue;
    const n = Math.max(1, Math.round(length / spacingM));
    let cleared: number | undefined;
    for (let i = 0; i < n; i++) {
      const at = (i + 0.5 + 0.7 * (pileHash(e.a[0] + i, e.a[2], 1) - 0.5)) / n;
      const ex = e.a[0] + dx * at,
        ez = e.a[2] + dz * at;
      const jitter = pileHash(ex, ez, 2);
      // The free ground's width beyond the edge here.
      let width = 0;
      while (
        width + stepM <= reachM &&
        free(ex + ox * (width + stepM / 2 + 0.05), ez + oz * (width + stepM / 2 + 0.05))
      )
        width += stepM;
      if (width < pileShape.minFreeM) continue;
      cleared ??= clearedWidth(g, e);
      let h = pileHeight(width, cleared) * (0.8 + 0.35 * jitter);
      let across = Math.min(radiusM, (width - gapM) / 2);
      if (h <= 0 || across <= 0) continue;
      // Long along the edge, so neighbours overlap into one bank.
      let alongR = Math.max(across * 1.5, spacingM * 1.1) * (0.85 + 0.3 * pileHash(ex, ez, 3));
      // Shrunk until it fits: its rim along the edge and its far corners on free ground.
      let fits = false;
      for (let tries = 0; tries < 4 && !fits; tries++) {
        const cx = ex + ox * (gapM + across),
          cz = ez + oz * (gapM + across);
        fits = [
          [0, 0],
          [0.9, 0],
          [-0.9, 0],
          [0.6, 0.6],
          [-0.6, 0.6],
          [0, 0.9],
        ].every(([u, v]) =>
          free(
            cx + along[0] * u! * alongR + ox * v! * across,
            cz + along[1] * u! * alongR + oz * v! * across,
          ),
        );
        if (!fits) {
          across *= 0.65;
          alongR *= 0.65;
          h *= 0.65;
        }
      }
      if (!fits || h < 0.04) continue;
      const cx = ex + ox * (gapM + across),
        cz = ez + oz * (gapM + across);
      piles.push({
        x: cx,
        y: g.groundAt(cx, cz),
        z: cz,
        along,
        out: e.out,
        rAlong: alongR,
        rAcross: across,
        h: Math.min(capM, h),
      });
    }
  }
  return piles;
}

/** The unit mound: radius 1, height 1, its height (1 - r²)² so it meets the ground level, with
 * the normals of that shape; x along, z across. */
function mound() {
  const rings = [0, 0.3, 0.55, 0.75, 0.9, 1];
  const segments = 10;
  const position: number[] = [],
    normal: number[] = [],
    index: number[] = [];
  position.push(0, 1, 0);
  normal.push(0, 1, 0);
  for (const r of rings.slice(1))
    for (let s = 0; s < segments; s++) {
      const a = (s / segments) * Math.PI * 2;
      const y = (1 - r * r) ** 2,
        slope = 4 * r * (1 - r * r);
      const l = Math.hypot(slope, 1);
      position.push(Math.cos(a) * r, y, Math.sin(a) * r);
      normal.push((Math.cos(a) * slope) / l, 1 / l, (Math.sin(a) * slope) / l);
    }
  // Counter-clockwise seen from above.
  for (let s = 0; s < segments; s++) index.push(0, 1 + ((s + 1) % segments), 1 + s);
  for (let ring = 0; ring + 2 < rings.length; ring++)
    for (let s = 0; s < segments; s++) {
      const i = 1 + ring * segments,
        j = i + segments;
      const s1 = (s + 1) % segments;
      index.push(i + s, i + s1, j + s1, i + s, j + s1, j + s);
    }
  return new BufferGeometry()
    .setAttribute('position', new Float32BufferAttribute(position, 3))
    .setAttribute('normal', new Float32BufferAttribute(normal, 3))
    .setIndex(index);
}

/** The fresh snow's albedo, as wet-snow.ts's. */
export const snowColour = new Color().setRGB(0.83, 0.86, 0.9);

/** The piles' mesh for one tile, instanced; their height scales with the snow. */
function pileMesh(piles: readonly Pile[], shape: BufferGeometry, material: MeshLambertMaterial) {
  const mesh = new InstancedMesh(shape, material, piles.length);
  const m = new Matrix4();
  piles.forEach((p, i) => {
    m.set(
      p.along[0] * p.rAlong,
      0,
      p.out[0] * p.rAcross,
      p.x,
      0,
      p.h,
      0,
      // Its foot a little under the ground, so its rim meets the snow without a seam.
      p.y - 0.03,
      p.along[1] * p.rAlong,
      0,
      p.out[1] * p.rAcross,
      p.z,
      0,
      0,
      0,
      1,
    );
    mesh.setMatrixAt(i, m);
  });
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  mesh.receiveShadow = true;
  mesh.name = 'snow-pile tile';
  return mesh;
}

/** A tile of piles: its edges, its middle, its mesh once built; while sampled, the next edge, the
 * piles so far and the free ground's answers. */
interface Tile {
  box: [number, number, number, number];
  edges?: PileEdge[];
  centre: Vector3;
  mesh?: InstancedMesh;
  built: boolean;
  next: number;
  piles?: Pile[];
  memo?: Map<number, boolean>;
}

/** The piles round the view: edges found once, piles sampled tile by tile as the view comes near. */
export class SnowPiles {
  readonly group = new Group();
  private readonly tiles = new Map<string, Tile>();
  private readonly shape = mound();
  private readonly material = new MeshLambertMaterial({ color: snowColour });
  /** Edges, piles and tiles built; times in ms: the edges', the longest frame's sampling, and all
   * the sampling's. */
  readonly stats = {
    edges: 0,
    piles: 0,
    tiles: 0,
    /** All the time the first frame took (the clearance, the meshes' triangles, the edges). */
    startMs: 0,
    clearanceMs: 0,
    edgesMs: 0,
    frameMs: 0,
    buildMs: 0,
  };

  constructor(private readonly ground: PileGround) {
    const start = performance.now();
    this.group.name = 'snow-banks';
    this.group.visible = false;
    this.material.onBeforeCompile = (shader) => {
      shader.uniforms.surfSnow = surfaceUniforms.surfSnow;
      shader.vertexShader = `uniform float surfSnow;\n${shader.vertexShader}`
        .replace(
          '#include <beginnormal_vertex>',
          'vec3 objectNormal = normalize(vec3(normal.x, normal.y / max(surfSnow, 0.05), normal.z));',
        )
        .replace(
          '#include <begin_vertex>',
          'vec3 transformed = vec3(position.x, position.y * surfSnow, position.z);',
        );
    };
    this.material.customProgramCacheKey = () => 'snow-piles';
    // A tile wherever the walks or the carriageway reach; their edges are found as it is sampled.
    const t = pileShape.tileM;
    for (const tri of [ground.walk, ground.road]) {
      const { minX, minY, maxX, maxY } = tri.index;
      if (!(maxX > minX)) continue;
      for (let i = Math.floor(minX / t); i <= Math.floor(maxX / t); i++)
        for (let j = Math.floor(minY / t); j <= Math.floor(maxY / t); j++) {
          const key = `${i},${j}`;
          if (
            this.tiles.has(key) ||
            !tri.index.search(i * t, j * t, (i + 1) * t, (j + 1) * t).length
          )
            continue;
          const x = (i + 0.5) * t,
            z = (j + 0.5) * t;
          this.tiles.set(key, {
            box: [i * t, j * t, (i + 1) * t, (j + 1) * t],
            centre: new Vector3(x, ground.groundAt(x, z), z),
            built: false,
            next: 0,
          });
        }
    }
    this.stats.edgesMs = performance.now() - start;
    this.stats.buildMs = this.stats.edgesMs;
  }

  /** Shows the tiles within range of `camera` and samples those not yet built, nearest first,
   * edge by edge for up to `budgetMs`. Returns whether it finished any tile, and whether any in
   * range are still to sample. */
  update(camera: Vector3, budgetMs = 4) {
    const start = performance.now();
    const reach = pileShape.rangeM + pileShape.tileM * 0.71;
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
      if (!tile.edges) {
        tile.edges = pileEdges(this.ground, tile.box);
        this.stats.edges += tile.edges.length;
      }
      const edges = tile.edges;
      tile.piles ??= [];
      tile.memo ??= new Map();
      while (tile.next < edges.length && performance.now() - start < budgetMs)
        samplePiles(this.ground, [edges[tile.next++]!], tile.piles, tile.memo);
      if (tile.next < edges.length) break;
      tile.built = true;
      built = true;
      if (tile.piles.length) {
        tile.mesh = pileMesh(tile.piles, this.shape, this.material);
        this.group.add(tile.mesh);
      }
      this.stats.piles += tile.piles.length;
      this.stats.tiles++;
      tile.piles = undefined;
      tile.memo = undefined;
      tile.edges = undefined;
    }
    const ms = performance.now() - start;
    this.stats.buildMs += ms;
    this.stats.frameMs = Math.max(this.stats.frameMs, ms);
    return { built, pending: waiting.some((t) => !t.built) };
  }

  dispose() {
    for (const tile of this.tiles.values()) tile.mesh?.dispose();
    this.shape.dispose();
    this.material.dispose();
  }
}
