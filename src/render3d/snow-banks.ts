import Flatbush from 'flatbush';
import {
  AdditiveBlending,
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  Group,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  Vector3,
  type Object3D,
} from 'three';
import type { LightPoint } from './lights';
import { surfaceUniforms } from './wet-snow';

// TASK-524: snow piled beside what is cleared. Ploughs and shovels throw the snow off the
// carriageway and the walks onto the ground beside them, where it lies in a lumpy bank. The bank
// is sampled as piles, like the vegetation: each a soft mound, many in a row along the edge, and
// drawn as one smooth surface over them all (round 5: separate mounds showed their seams).
//
// - Where: along the outer edges of the walks' and the carriageway's meshes (an edge is outer when
//   the ground just beyond it is not the same paving; a carriageway's edge on a walk is the walk's
//   kerb, and the walk's other side takes the snow). Not along a bridge deck's edge, which has no
//   ground beside it.
// - Sampled: every pile's place along an edge is jittered by a hash of where it is, so the rows
//   are irregular but the same every time.
// - Only on free ground: a pile is tried on the ground beyond the edge and rejected wherever it
//   would reach the carriageway (its junctions too), a walk, a crossing, a track bed, water, a
//   building or anything else the vegetation keeps off (`clear`). It is shrunk until it fits, so
//   a bank tapers out where the free ground narrows, at a junction or at a wall, and is not drawn
//   where there is none. Beside the carriageway it may spill a little onto it at the kerb
//   (`spillM`), where the kerb runs straight on with free ground behind it and paving in front:
//   never onto a walk, and not at a junction or a crossing.
// - Its size: the free ground's width beside the edge (half of it at most, 1.3 m across at most)
//   and the cleared width it is ploughed from (a wide road throws more than a walk) set its height:
//   a little over a metre beside a main road with a wide verge, never over `pileShape.capM`.
// - Drawn as a height field: on a grid of `cellM`, the piles' heights (each a dome, 1 - r² over
//   its ellipse) are blended (the cube root of the sum of cubes, so a row of mounds fills into a
//   ridge with gentle lumps, and two meeting rows join without a crease), and its normals are the
//   field's slope. Beyond the piles' feet the field goes on below the ground, so the bank meets
//   the ground cleanly along its rim, not along the grid's cells nor at a grazing angle that would
//   flicker against paving a few centimetres up. One mesh a tile, so there are no seams.
// - Lit: the snow's colour, shaded as the ground's snow. The street lamps' pools, which lie on the
//   ground under a bank and would be hidden by it, are drawn over it as well (`bankPools`), so a
//   lamp's light carries on over the snow; in the model city the night's light grid lights it as
//   it lights the ground (style-looks.ts).
// - Built tile by tile round the view, nearest first, once the snow lies: a tile's edges are
//   found and sampled a few milliseconds a frame, and rising with the snow.

/** Pile sizes and the sampling's, in metres. */
export const pileShape = {
  /** Between piles along an edge, before the jitter. */
  spacingM: 0.9,
  /** How far beyond an edge free ground is measured, and in what steps. */
  reachM: 3,
  stepM: 0.3,
  /** Free ground narrower than this takes no pile. */
  minFreeM: 0.45,
  /** The gap between an edge and a pile's foot. */
  gapM: 0.08,
  /** A pile's largest radius across its edge, and its highest. */
  radiusM: 1.3,
  capM: 1.2,
  /** How far a bank may spill onto the carriageway at its kerb. */
  spillM: 0.3,
  /** The height field's grid. */
  cellM: 0.25,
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
  /** How far it reaches onto the carriageway at the kerb (0: not at all). */
  spillM: number;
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
  /** Where the ground is opened (a rail cutting, a tunnel's mouth, a bank path's cut): no bank is
   * drawn over it. */
  opened?: (x: number, z: number) => boolean;
}

/** The ground piles are placed on, from the walks' and the carriageway's meshes. */
export function pileGround(
  walks: Object3D[],
  roads: Object3D[],
  clear: (x: number, z: number) => boolean,
  groundAt: (x: number, z: number) => number,
  opened?: (x: number, z: number) => boolean,
): PileGround {
  return { walk: triangles(walks), road: triangles(roads), clear, groundAt, opened };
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
 * cleared onto it: under half a pile's width, and 0.1 m plus a sixth of the half the plough throws
 * this way; never over `pileShape.capM`. */
export function pileHeight(freeM: number, clearedM: number) {
  const across = Math.min(pileShape.radiusM, (freeM - pileShape.gapM) / 2);
  if (freeM < pileShape.minFreeM || across <= 0) return 0;
  const thrown = Math.min(clearedM, pileShape.clearedM) / 2;
  return Math.min(pileShape.capM, 0.9 * across, 0.1 + 0.17 * thrown);
}

/** Points round a pile's foot, along its edge and away from it, just inside its rim. */
const ring = Array.from({ length: 16 }, (_, k): [number, number] => [
  0.97 * Math.cos((k / 16) * Math.PI * 2),
  0.97 * Math.sin((k / 16) * Math.PI * 2),
]);

/** Whether a bank may spill onto the carriageway at (x, z) on its edge, running `along` and away
 * from the paving `out`: the kerb runs straight on `reachM` each way, carriageway (no walk on it,
 * so no crossing) just inside it and free ground just outside it. At a junction the kerb turns
 * away, and at a crossing a walk lies on the carriageway. */
function kerbRuns(
  g: PileGround,
  x: number,
  z: number,
  along: readonly [number, number],
  out: readonly [number, number],
  reachM: number,
  free: (x: number, z: number) => boolean,
) {
  const inside = pileShape.spillM + 0.25;
  for (const f of [-1, -0.5, 0, 0.5, 1]) {
    const px = x + along[0] * f * reachM,
      pz = z + along[1] * f * reachM;
    const ix = px - out[0] * inside,
      iz = pz - out[1] * inside;
    if (!covered(g.road, ix, iz) || covered(g.walk, ix, iz)) return false;
    if (!free(px + out[0] * 0.3, pz + out[1] * 0.3)) return false;
  }
  return true;
}

/** The piles along `edges` (see above), added to `piles`; `memo` is shared by neighbouring
 * edges' calls. */
export function samplePiles(
  g: PileGround,
  edges: readonly PileEdge[],
  piles: Pile[] = [],
  memo = new Map<number, boolean>(),
): Pile[] {
  const { spacingM, reachM, stepM, gapM, radiusM, capM, spillM } = pileShape;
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
      let alongR = Math.max(across * 1.8, spacingM * 1.5) * (0.85 + 0.3 * pileHash(ex, ez, 3));
      // Beside the carriageway, where the kerb runs straight on, its foot reaches over the kerb.
      const spills = e.road && kerbRuns(g, ex, ez, along, e.out, alongR + 1.5, free);
      // How far over the kerb, and its centre from the edge.
      const spill = () => (spills ? Math.min(spillM, 0.35 * across) : 0);
      const off = () => (spills ? across - spill() : gapM + across);
      // Shrunk until it fits.
      let fits = false;
      for (let tries = 0; tries < 4 && !fits; tries++) {
        const cx = ex + ox * off(),
          cz = ez + oz * off();
        const at = (u: number, v: number): [number, number] => [
          cx + along[0] * u * alongR + ox * v * across,
          cz + along[1] * u * alongR + oz * v * across,
        ];
        // Its centre and a ring round its foot: the outer half on free ground, the inner half
        // too, or where it spills, on the carriageway and not a walk.
        fits =
          free(cx, cz) &&
          ring.every(([u, v]) => {
            const [x, z] = at(u, v);
            // Exactly, not to the memo's decimetre: the rim is close to the edge.
            return (
              freeForPile(g, x, z) ||
              (spills && v < 0 && covered(g.road, x, z) && !covered(g.walk, x, z))
            );
          });
        if (!fits) {
          across *= 0.65;
          alongR *= 0.65;
          h *= 0.65;
        }
      }
      if (!fits || h < 0.04) continue;
      const cx = ex + ox * off(),
        cz = ez + oz * off();
      piles.push({
        x: cx,
        y: g.groundAt(cx, cz),
        z: cz,
        along,
        out: e.out,
        rAlong: alongR,
        rAcross: across,
        h: Math.min(capM, h),
        spillM: spill(),
      });
    }
  }
  return piles;
}

/** How far below the ground a bank's field goes beyond its feet. */
const belowM = 0.25;

/** The bank over `piles` as one height field (see above), on the grid of `pileShape.cellM`: the
 * points where snow lies and their neighbours, at the ground (`groundAt`, 3 cm under it, so the
 * bank's rim meets the ground's snow without a seam), each with the bank's height over that when
 * the snow lies fully (`pileH`, below 0 beyond the feet) and the field's normal. No cell is drawn
 * with a corner where the ground is `opened`: there the field's skirt below the ground would show
 * over what lies under it (a bank path's paving in its cut, TASK-519). Undefined when there is no
 * pile. */
export function bankGeometry(
  piles: readonly Pile[],
  groundAt: (x: number, z: number) => number,
  opened?: (x: number, z: number) => boolean,
): BufferGeometry | undefined {
  if (!piles.length) return undefined;
  const { cellM: c, capM } = pileShape;
  let x0 = Infinity,
    z0 = Infinity,
    x1 = -Infinity,
    z1 = -Infinity;
  // A pile's reach: its foot and half a metre round it, where its field goes on below the ground.
  const reach = (p: Pile) => Math.max(p.rAlong, p.rAcross) + 0.5;
  for (const p of piles) {
    const r = reach(p);
    x0 = Math.min(x0, p.x - r);
    z0 = Math.min(z0, p.z - r);
    x1 = Math.max(x1, p.x + r);
    z1 = Math.max(z1, p.z + r);
  }
  // A point's place: (i0 + i, j0 + j) cells; a margin of one round it.
  const i0 = Math.floor(x0 / c) - 1,
    j0 = Math.floor(z0 / c) - 1;
  const w = Math.ceil(x1 / c) + 2 - i0,
    d = Math.ceil(z1 / c) + 2 - j0;
  const height = new Float32Array(w * d);
  // Beyond the feet: the highest pile's field there, below 0, so the bank meets the ground along
  // its piles' rims and not along the grid.
  const below = new Float32Array(w * d).fill(-belowM);
  for (const p of piles) {
    const r = reach(p);
    const a0 = Math.max(0, Math.floor((p.x - r) / c) - i0),
      a1 = Math.min(w - 1, Math.ceil((p.x + r) / c) - i0),
      b0 = Math.max(0, Math.floor((p.z - r) / c) - j0),
      b1 = Math.min(d - 1, Math.ceil((p.z + r) / c) - j0);
    for (let j = b0; j <= b1; j++)
      for (let i = a0; i <= a1; i++) {
        const dx = (i0 + i) * c - p.x,
          dz = (j0 + j) * c - p.z;
        const u = (dx * p.along[0] + dz * p.along[1]) / p.rAlong,
          v = (dx * p.out[0] + dz * p.out[1]) / p.rAcross;
        const q = p.h * (1 - u * u - v * v);
        const k = j * w + i;
        if (q > 0) height[k] = height[k]! + q * q * q;
        else below[k] = Math.max(below[k]!, q);
      }
  }
  // The cube root of the sum of cubes: a ridge where mounds overlap, smooth where they meet;
  // then held softly under the cap.
  for (let k = 0; k < height.length; k++) {
    const h = Math.cbrt(height[k]!);
    height[k] = h > 0 ? h / (1 + (h / capM) ** 8) ** 0.125 : below[k]!;
  }
  const H = (i: number, j: number) =>
    height[Math.min(d - 1, Math.max(0, j)) * w + Math.min(w - 1, Math.max(0, i))]!;
  const vertex = new Int32Array(w * d).fill(-1);
  // Whether a point lies where the ground is opened: 0 not known yet, 1 no, 2 yes.
  const open = new Uint8Array(opened ? w * d : 0);
  const isOpen = (i: number, j: number) => {
    if (!opened) return false;
    const k = j * w + i;
    if (!open[k]) open[k] = opened((i0 + i) * c, (j0 + j) * c) ? 2 : 1;
    return open[k] === 2;
  };
  const position: number[] = [],
    normal: number[] = [],
    pileH: number[] = [],
    index: number[] = [];
  const point = (i: number, j: number) => {
    const k = j * w + i;
    if (vertex[k]! >= 0) return vertex[k]!;
    const x = (i0 + i) * c,
      z = (j0 + j) * c;
    const gx = (H(i + 1, j) - H(i - 1, j)) / (2 * c),
      gz = (H(i, j + 1) - H(i, j - 1)) / (2 * c);
    const l = Math.hypot(gx, 1, gz);
    vertex[k] = pileH.length;
    position.push(x, groundAt(x, z) - 0.03, z);
    normal.push(-gx / l, 1 / l, -gz / l);
    pileH.push(height[k]!);
    return vertex[k]!;
  };
  for (let j = 0; j + 1 < d; j++)
    for (let i = 0; i + 1 < w; i++) {
      if (!(H(i, j) > 0 || H(i + 1, j) > 0 || H(i, j + 1) > 0 || H(i + 1, j + 1) > 0)) continue;
      if (isOpen(i, j) || isOpen(i + 1, j) || isOpen(i, j + 1) || isOpen(i + 1, j + 1)) continue;
      const a = point(i, j),
        b = point(i, j + 1),
        e = point(i + 1, j),
        f = point(i + 1, j + 1);
      // Counter-clockwise seen from above.
      index.push(a, b, e, e, b, f);
    }
  const geometry = new BufferGeometry()
    .setAttribute('position', new Float32BufferAttribute(position, 3))
    .setAttribute('normal', new Float32BufferAttribute(normal, 3))
    .setAttribute('pileH', new Float32BufferAttribute(pileH, 1))
    .setIndex(index);
  geometry.computeBoundingSphere();
  geometry.boundingSphere!.radius += capM;
  return geometry;
}

/** The street lamps' pools (lights.ts `buildPools`), found by place: each in the cells of 16 m it
 * reaches, at `scale` times its radius as the pools are drawn. */
export interface BankLamps {
  points: readonly LightPoint[];
  scale: number;
  cells: Map<number, LightPoint[]>;
}

const lampCellM = 16;
const lampKey = (i: number, j: number) => (i + 32768) * 65536 + j + 32768;

export function bankLamps(points: readonly LightPoint[], scale: number): BankLamps {
  const cells = new Map<number, LightPoint[]>();
  for (const p of points) {
    const r = p.radiusM * scale;
    for (let i = Math.floor((p.x - r) / lampCellM); i <= Math.floor((p.x + r) / lampCellM); i++)
      for (let j = Math.floor((p.y - r) / lampCellM); j <= Math.floor((p.y + r) / lampCellM); j++) {
        const key = lampKey(i, j);
        const list = cells.get(key);
        if (list) list.push(p);
        else cells.set(key, [p]);
      }
  }
  return { points, scale, cells };
}

/** The pools' light at each of `geometry`'s points, as their quads draw it on the ground (the
 * same falloff, `radialTexture`, and colour): rgb a point; undefined where none reaches. */
export function bankPools(geometry: BufferGeometry, lamps: BankLamps) {
  const p = geometry.getAttribute('position');
  const light = new Float32Array(p.count * 3);
  const colour = new Color();
  let any = false;
  for (let k = 0; k < p.count; k++) {
    const x = p.getX(k),
      z = p.getZ(k);
    const list = lamps.cells.get(lampKey(Math.floor(x / lampCellM), Math.floor(z / lampCellM)));
    if (!list) continue;
    for (const lamp of list) {
      const s = 1 - Math.hypot(x - lamp.x, z - lamp.y) / (lamp.radiusM * lamps.scale);
      if (s <= 0) continue;
      const a = s * s * (3 - 2 * s);
      colour.setHex(lamp.color);
      light[k * 3] = light[k * 3]! + colour.r * a;
      light[k * 3 + 1] = light[k * 3 + 1]! + colour.g * a;
      light[k * 3 + 2] = light[k * 3 + 2]! + colour.b * a;
      any = true;
    }
  }
  return any ? light : undefined;
}

/** The fresh snow's albedo, as wet-snow.ts's. */
export const snowColour = new Color().setRGB(0.83, 0.86, 0.9);

/** The bank's vertex code: it rises with the snow (`surfSnow`), its normals with it. */
function risesWithSnow(shader: { uniforms: Record<string, unknown>; vertexShader: string }) {
  shader.uniforms.surfSnow = surfaceUniforms.surfSnow;
  shader.vertexShader = `uniform float surfSnow;\nattribute float pileH;\n${shader.vertexShader}`
    .replace(
      '#include <beginnormal_vertex>',
      'vec3 objectNormal = normalize(vec3(normal.x, normal.y / max(surfSnow, 0.05), normal.z));',
    )
    .replace(
      '#include <begin_vertex>',
      'vec3 transformed = vec3(position.x, position.y + pileH * surfSnow, position.z);',
    );
}

/** A tile of piles: its edges, its middle, its mesh once built; while sampled, the next edge, the
 * piles so far and the free ground's answers. */
interface Tile {
  box: [number, number, number, number];
  edges?: PileEdge[];
  centre: Vector3;
  mesh?: Mesh;
  /** The lamps' pools over its bank, when any reach it. */
  pools?: Mesh;
  built: boolean;
  next: number;
  piles?: Pile[];
  memo?: Map<number, boolean>;
}

/** The piles round the view: edges found once, piles sampled tile by tile as the view comes near. */
export class SnowPiles {
  readonly group = new Group();
  private readonly tiles = new Map<string, Tile>();
  private readonly material = new MeshLambertMaterial({ color: snowColour });
  /** The pools over the banks: added over the snow as the pools' quads are over the ground. */
  private readonly poolMaterial = new MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  private lamps: BankLamps | undefined;
  private lampSource: readonly { pool: LightPoint }[] | undefined;
  private lampScale = 1;
  /** Whether the pools show (the lamps are on and the street lights shown). */
  private poolsShown = false;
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
    this.material.onBeforeCompile = risesWithSnow;
    this.material.customProgramCacheKey = () => 'snow-bank';
    // Only over the snow above the ground, fading in over its first 10 cm: at the rim the ground's
    // own pool, drawn a little nearer than it lies, still shows over the snow.
    this.poolMaterial.onBeforeCompile = (shader) => {
      risesWithSnow(shader);
      shader.vertexShader = shader.vertexShader.replace(
        'void main() {',
        'varying float vAbove;\nvoid main() {\n  vAbove = pileH * surfSnow - 0.03;',
      );
      shader.fragmentShader = `varying float vAbove;\n${shader.fragmentShader}`.replace(
        '#include <color_fragment>',
        '#include <color_fragment>\n  diffuseColor.a *= smoothstep(0.0, 0.1, vAbove);',
      );
    };
    this.poolMaterial.customProgramCacheKey = () => 'snow-bank-pools';
    this.poolMaterial.userData.lit = true;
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
      if (tile.pools) tile.pools.visible = near && this.poolsShown;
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
      const geometry = bankGeometry(tile.piles, this.ground.groundAt, this.ground.opened);
      if (geometry) {
        tile.mesh = new Mesh(geometry, this.material);
        tile.mesh.receiveShadow = true;
        tile.mesh.name = 'snow-bank tile';
        this.group.add(tile.mesh);
        this.bakePools(tile);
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

  /** The street lamps (their pools, drawn `scale` times their radius) and the pools' mesh
   * (lights.ts `buildPools`: its material's colour and opacity are the lamps' level), to draw over
   * the banks; called every frame, it re-lights the built banks only when the lamps or the scale
   * have changed. */
  setPools(
    lamps: readonly { pool: LightPoint }[] | undefined,
    scale: number,
    pools: Mesh | undefined,
  ) {
    if (lamps !== this.lampSource || scale !== this.lampScale) {
      this.lampSource = lamps;
      this.lampScale = scale;
      this.lamps = lamps?.length
        ? bankLamps(
            lamps.map((l) => l.pool),
            scale,
          )
        : undefined;
      for (const tile of this.tiles.values()) if (tile.mesh) this.bakePools(tile);
    }
    const material = pools?.material as MeshBasicMaterial | undefined;
    this.poolsShown = !!pools?.visible && !!material && material.opacity > 0;
    if (material) {
      this.poolMaterial.color.copy(material.color);
      this.poolMaterial.opacity = material.opacity;
    }
  }

  /** The pools' light over a tile's bank, as an additive layer drawn on it. */
  private bakePools(tile: Tile) {
    const light = this.lamps && tile.mesh && bankPools(tile.mesh.geometry, this.lamps);
    if (!light) {
      if (tile.pools) {
        this.group.remove(tile.pools);
        tile.pools.geometry.deleteAttribute('color');
        tile.pools = undefined;
      }
      return;
    }
    const geometry = tile.mesh!.geometry;
    geometry.setAttribute('color', new Float32BufferAttribute(light, 3));
    if (!tile.pools) {
      // The bank's own geometry: the Lambert material ignores the colours.
      tile.pools = new Mesh(geometry, this.poolMaterial);
      tile.pools.renderOrder = 5;
      tile.pools.name = 'snow-bank pools';
      this.group.add(tile.pools);
    }
    tile.pools.visible = tile.mesh!.visible && this.poolsShown;
  }

  dispose() {
    for (const tile of this.tiles.values()) tile.mesh?.geometry.dispose();
    this.material.dispose();
    this.poolMaterial.dispose();
  }
}
