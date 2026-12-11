import Flatbush from 'flatbush';
import {
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  MeshLambertMaterial,
  Sphere,
  Vector3,
  type Object3D,
} from 'three';
import { relief, snowDepthM, surfaceUniforms } from './wet-snow';

// TASK-516: snow-banks, the snow's volume beside what is cleared. Ploughs and shovels throw the
// snow off the carriageway and the walks; it lies in a low bank along their edges: along the kerb
// (the walks' edge on the carriageway), along a footway's edges on the grass, against the wall a
// walk runs along, and along a carriageway's edge where no walk is. A bank is a mound 1.2 m wide
// and up to 0.45 m high, its height varying along it by the paving's relief noise, on every
// outer edge of the walks' and the carriageway's meshes: an edge is outer when the ground just
// beyond it is not the same kind of paving (a walk's edge on the carriageway is still a kerb; the
// carriageway's edge on a walk is the walk's kerb, banked once). Built once the snow first lies,
// in tiles of 256 m so the view's frustum leaves most out; drawn instanced, rising with the snow.

/** A bank's shape: its width, its height when the snow lies fully, how far its middle lies
 * beyond the edge, its pieces' longest, and the tiles it is drawn in. */
export const bankShape = { widthM: 1.2, heightM: 0.45, offsetM: 0.15, pieceM: 4, tileM: 256 };

/** One piece of bank: from a to b (x, y, z), its heights' shares at each end, and the side it lies
 * on (x, z: a unit vector away from the cleared paving). */
export interface BankPiece {
  a: [number, number, number];
  b: [number, number, number];
  ha: number;
  hb: number;
  out: [number, number];
}

interface Triangles {
  /** x, y, z of each triangle's three corners, nine numbers a triangle. */
  corners: Float32Array;
  index: Flatbush;
}

/** The triangles of `roots`' meshes, in world space, with a 2D index. */
function triangles(roots: Object3D[]): Triangles {
  const corners: number[] = [];
  const v = new Vector3();
  for (const root of roots)
    root.traverse((o) => {
      const mesh = o as Mesh<BufferGeometry>;
      if (!mesh.isMesh) return;
      const p = mesh.geometry.getAttribute('position');
      if (!p) return;
      const index = mesh.geometry.index;
      const count = index ? index.count : p.count;
      mesh.updateWorldMatrix(true, false);
      for (let i = 0; i < count; i++) {
        v.fromBufferAttribute(p, index ? index.getX(i) : i).applyMatrix4(mesh.matrixWorld);
        corners.push(v.x, v.y, v.z);
      }
    });
  const n = corners.length / 9;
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
  return { corners: Float32Array.from(corners), index };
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

/** The edges of `t`'s triangles that no other triangle shares (to the centimetre), each with the
 * unit vector away from its own triangle. */
function outerEdges(t: Triangles) {
  const c = t.corners;
  const key = (i: number) => `${Math.round(c[i]! * 100)},${Math.round(c[i + 2]! * 100)}`;
  const seen = new Map<string, number>();
  const edgeKey = (i: number, j: number) => {
    const a = key(i),
      b = key(j);
    return a < b ? `${a}|${b}` : `${b}|${a}`;
  };
  for (let k = 0; k < c.length; k += 9)
    for (const [i, j] of [
      [k, k + 3],
      [k + 3, k + 6],
      [k + 6, k],
    ] as const) {
      const e = edgeKey(i, j);
      seen.set(e, (seen.get(e) ?? 0) + 1);
    }
  const edges: { a: number; b: number; out: [number, number] }[] = [];
  for (let k = 0; k < c.length; k += 9)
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
  return { corners: c, edges };
}

/** How high the bank is at (x, z), as a share of its full height: the relief noise, 0.45 to 1. */
export const bankHeight = (x: number, z: number) =>
  Math.min(1, Math.max(0.45, 0.45 + 1.4 * (relief(x / 1.7, z / 1.7) - 0.3)));

/** The bank pieces along the walks' and the carriageway's outer edges (see above). */
export function bankPieces(walks: Object3D[], roads: Object3D[]): BankPiece[] {
  const walk = triangles(walks),
    road = triangles(roads);
  const pieces: BankPiece[] = [];
  const probe = bankShape.widthM / 2;
  const add = (t: Triangles, keep: (x: number, z: number) => boolean) => {
    const { corners: c, edges } = outerEdges(t);
    for (const { a, b, out } of edges) {
      const mx = (c[a]! + c[b]!) / 2,
        mz = (c[a + 2]! + c[b + 2]!) / 2;
      if (!keep(mx + out[0] * probe, mz + out[1] * probe)) continue;
      const length = Math.hypot(c[b]! - c[a]!, c[b + 2]! - c[a + 2]!);
      const n = Math.max(1, Math.ceil(length / bankShape.pieceM));
      for (let s = 0; s < n; s++) {
        const at = (f: number): [number, number, number] => [
          c[a]! + (c[b]! - c[a]!) * f,
          c[a + 1]! + (c[b + 1]! - c[a + 1]!) * f,
          c[a + 2]! + (c[b + 2]! - c[a + 2]!) * f,
        ];
        // Ordered so across, up and along make a right-handed frame, as the mesh's winding is.
        const forward = -out[1] * (c[b]! - c[a]!) + out[0] * (c[b + 2]! - c[a + 2]!) >= 0;
        const pa = at((forward ? s : s + 1) / n),
          pb = at((forward ? s + 1 : s) / n);
        pieces.push({
          a: pa,
          b: pb,
          ha: bankHeight(pa[0], pa[2]),
          hb: bankHeight(pb[0], pb[2]),
          out,
        });
      }
    }
  };
  // A walk's edge is outer unless more walk lies beyond it; the carriageway's unless more
  // carriageway or a walk (whose own edge banks the kerb) does.
  add(walk, (x, z) => !covered(walk, x, z));
  add(road, (x, z) => !covered(road, x, z) && !covered(walk, x, z));
  return pieces;
}

// A bank's cross-section, across (-1 to 1) with its height's share there.
const profile = [
  [-1, 0],
  [-0.4, 0.85],
  [0.4, 0.85],
  [1, 0],
] as const;

/** One bank piece's mesh, indexed: the cross-section at each end (x across, -1 to 1; y the
 * height's share; z along, 0 or 1) with the height's slope across there for its normal, and a cap
 * at each end on the same corners. Eight corners and ten triangles. */
function bankPiece() {
  const position: number[] = [],
    slope: number[] = [],
    index: number[] = [];
  const n = profile.length;
  for (const s of [0, 1])
    for (let i = 0; i < n; i++) {
      const [x, y] = profile[i]!;
      const prev = profile[Math.max(0, i - 1)]!,
        next = profile[Math.min(n - 1, i + 1)]!;
      position.push(x, y, s);
      slope.push((next[1] - prev[1]) / (next[0] - prev[0]));
    }
  // Counter-clockwise seen from outside, across, up and along being right-handed.
  for (let i = 0; i + 1 < n; i++) index.push(i, i + n, i + 1 + n, i, i + 1 + n, i + 1);
  for (let i = 1; i + 1 < n; i++) index.push(0, i, i + 1, n, n + i + 1, n + i);
  return { position, slope, index };
}

const vertexHead = `
attribute vec4 bankA, bankB;
attribute vec2 bankOut;
attribute float bankSlope;
uniform float surfSnow;
`;
// The piece placed: along from a to b, across its side, raised by its height's share at each end.
const vertexBegin = `
vec3 bankAlong = bankB.xyz - bankA.xyz;
vec3 bankAcross = vec3(bankOut.x, 0.0, bankOut.y);
float bankH = ${bankShape.heightM.toFixed(2)} * surfSnow * mix(bankA.w, bankB.w, position.z);
vec3 transformed = mix(bankA.xyz, bankB.xyz, position.z)
  + bankAcross * (position.x * ${(bankShape.widthM / 2).toFixed(2)} + ${bankShape.offsetM.toFixed(2)})
  + vec3(0.0, position.y * bankH - 0.03, 0.0);`;
const normalBegin = `
vec3 objectNormal = normalize(vec3(bankOut.x, 0.0, bankOut.y) * (-bankSlope * ${bankShape.heightM.toFixed(2)} * surfSnow / ${(bankShape.widthM / 2).toFixed(2)}) + vec3(0.0, 1.0, 0.0));`;

/** The fresh snow's albedo, as wet-snow.ts's. */
export const snowColour = new Color().setRGB(0.83, 0.86, 0.9);

/** The banks' meshes, one a tile, drawn instanced; hidden until shown. */
export function buildSnowBanks(pieces: readonly BankPiece[]) {
  const group = new Group();
  group.name = 'snow-banks';
  group.visible = false;
  const material = new MeshLambertMaterial({ color: snowColour });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.surfSnow = surfaceUniforms.surfSnow;
    shader.vertexShader = (vertexHead + shader.vertexShader)
      .replace('#include <beginnormal_vertex>', normalBegin)
      .replace('#include <begin_vertex>', vertexBegin);
  };
  material.customProgramCacheKey = () => 'snow-banks';
  const shape = bankPiece();
  const tiles = new Map<string, BankPiece[]>();
  for (const p of pieces) {
    const key = `${Math.floor(p.a[0] / bankShape.tileM)},${Math.floor(p.a[2] / bankShape.tileM)}`;
    let list = tiles.get(key);
    if (!list) tiles.set(key, (list = []));
    list.push(p);
  }
  for (const list of tiles.values()) {
    const geometry = new InstancedBufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(shape.position, 3));
    geometry.setAttribute('bankSlope', new Float32BufferAttribute(shape.slope, 1));
    geometry.setIndex(shape.index);
    const a = new Float32Array(list.length * 4),
      b = new Float32Array(list.length * 4),
      out = new Float32Array(list.length * 2);
    const box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
    list.forEach((p, i) => {
      a.set([...p.a, p.ha], i * 4);
      b.set([...p.b, p.hb], i * 4);
      out.set(p.out, i * 2);
      for (const q of [p.a, p.b])
        for (let k = 0; k < 3; k++) {
          box.min[k] = Math.min(box.min[k]!, q[k]!);
          box.max[k] = Math.max(box.max[k]!, q[k]!);
        }
    });
    geometry.setAttribute('bankA', new InstancedBufferAttribute(a, 4));
    geometry.setAttribute('bankB', new InstancedBufferAttribute(b, 4));
    geometry.setAttribute('bankOut', new InstancedBufferAttribute(out, 2));
    geometry.instanceCount = list.length;
    const centre = new Vector3(
      (box.min[0]! + box.max[0]!) / 2,
      (box.min[1]! + box.max[1]!) / 2,
      (box.min[2]! + box.max[2]!) / 2,
    );
    const radius =
      Math.hypot(box.max[0]! - box.min[0]!, box.max[1]! - box.min[1]!, box.max[2]! - box.min[2]!) /
        2 +
      bankShape.widthM +
      snowDepthM +
      bankShape.heightM;
    geometry.boundingSphere = new Sphere(centre, radius);
    const mesh = new Mesh(geometry, material);
    mesh.receiveShadow = true;
    mesh.name = 'snow-bank tile';
    group.add(mesh);
  }
  return group;
}

/** Shows the banks' tiles within `rangeM` of `camera` (a bank is under two pixels farther off). */
export function showSnowBanks(group: Group, camera: Vector3, rangeM = 320) {
  for (const tile of group.children) {
    const sphere = (tile as Mesh).geometry.boundingSphere!;
    tile.visible = sphere.center.distanceTo(camera) - sphere.radius < rangeM;
  }
}
