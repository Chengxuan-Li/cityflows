import {
  BufferGeometry,
  Color,
  CylinderGeometry,
  IcosahedronGeometry,
  InstancedMesh,
  Matrix4,
  Quaternion,
  Vector3,
  type Material,
} from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { mix32 } from '../render/lighting';

// Shrubs in a handful of low-poly shapes, so a bed of them reads as different plants rather than
// one blob in several sizes. Each shape is one unit across (the instance scales it by its radius)
// and stands on y = 0, sunk a little into the ground. The shape, turn and stretch of each shrub
// come from a hash of where it stands, so a rebuild keeps every shrub as it was.

/** The leafy shapes, picked by position. */
export type LeafyShape = 'mound' | 'cluster' | 'columnar' | 'spreading' | 'hedge';
/** A leafy shape, or a bare winter shrub's twigs (only when asked for). */
export type ShrubShape = LeafyShape | 'twigs';
export const shrubShapes: readonly LeafyShape[] = [
  'mound',
  'cluster',
  'columnar',
  'spreading',
  'hedge',
];
export type ShrubWeights = Record<LeafyShape, number>;
export const shrubWeights: ShrubWeights = {
  mound: 0.3,
  cluster: 0.25,
  columnar: 0.12,
  spreading: 0.2,
  hedge: 0.13,
};

export interface Shrub {
  at: Vector3;
  /** Radius in metres. */
  r: number;
  colour: Color | number;
  /** Picked by position from `shrubWeights` when unset. */
  shape?: ShrubShape;
  /** Turn about the vertical, radians; random by position when unset. */
  yaw?: number;
}

/** Four independent uniform values in [0, 1) from a position, to the decimetre. */
function seeds(x: number, z: number) {
  let h = mix32((Math.imul(Math.round(x * 10), 0x9e3779b1) ^ Math.round(z * 10)) >>> 0);
  const out: number[] = [];
  for (let i = 0; i < 4; i++) {
    out.push(h / 4294967296);
    h = mix32(h + 0x6d2b79f5);
  }
  return out as [number, number, number, number];
}

/** The shape a shrub at (x, z) takes: a weighted pick by a hash of its position. */
export function shrubShape(x: number, z: number, weights: ShrubWeights = shrubWeights) {
  const total = shrubShapes.reduce((sum, s) => sum + weights[s], 0);
  let u = seeds(x, z)[0] * total;
  for (const s of shrubShapes) if ((u -= weights[s]) < 0) return s;
  return shrubShapes[shrubShapes.length - 1]!;
}

/** Bumps a vertex in or out along its direction from `centre`, by a hash of its position, so the
 * copies of one vertex in the faces around it move together. */
function lumpy(geometry: BufferGeometry, amount: number, salt: number) {
  const p = geometry.getAttribute('position');
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i),
      y = p.getY(i),
      z = p.getZ(i);
    const h =
      mix32(
        (Math.imul(Math.round(x * 1000) + salt, 0x9e3779b1) ^
          Math.imul(Math.round(y * 1000), 0x85ebca6b) ^
          Math.round(z * 1000)) >>>
          0,
      ) / 4294967296;
    const k = 1 + amount * (h - 0.5) * 2;
    p.setXYZ(i, x * k, y * k, z * k);
  }
  return geometry;
}

/** One rounded lobe of foliage: a jittered icosahedron with smooth normals. */
function lobe(
  detail: number,
  [cx, cy, cz]: [number, number, number],
  [sx, sy, sz]: [number, number, number],
  salt: number,
) {
  const g = new IcosahedronGeometry(1, detail);
  g.deleteAttribute('uv');
  g.deleteAttribute('normal');
  const merged = mergeVertices(g);
  g.dispose();
  lumpy(merged, detail ? 0.1 : 0.14, salt);
  merged.scale(sx, sy, sz).translate(cx, cy, cz);
  merged.computeVertexNormals();
  return merged;
}

function merged(parts: BufferGeometry[]) {
  const g = mergeGeometries(parts)!;
  parts.forEach((p) => p.dispose());
  return g;
}

/** A shape's geometry, about one unit in radius, standing on y = 0. */
export function shrubGeometry(shape: ShrubShape): BufferGeometry {
  switch (shape) {
    // The round bush the map always had, a little lumpy.
    case 'mound':
      return lobe(1, [0, 0.45, 0], [1, 0.62, 1], 1);
    // A main crown with three smaller lobes around it.
    case 'cluster': {
      const parts = [lobe(1, [0, 0.5, 0], [0.72, 0.6, 0.72], 2)];
      for (let i = 0; i < 3; i++) {
        const a = (i / 3) * Math.PI * 2 + 0.4;
        const r = 0.46 + 0.06 * i;
        parts.push(
          lobe(0, [Math.cos(a) * 0.55, 0.3 + 0.05 * i, Math.sin(a) * 0.55], [r, r * 0.8, r], 3 + i),
        );
      }
      return merged(parts);
    }
    // Upright: a tall narrow crown with a smaller top.
    case 'columnar':
      return merged([
        lobe(1, [0, 0.75, 0], [0.55, 0.85, 0.55], 7),
        lobe(0, [0.05, 1.5, -0.03], [0.32, 0.34, 0.32], 8),
      ]);
    // Low and wide: three flat lobes in a row, the middle one highest.
    case 'spreading':
      return merged([
        lobe(0, [0, 0.28, 0], [0.75, 0.38, 0.7], 9),
        lobe(0, [0.72, 0.18, 0.12], [0.55, 0.28, 0.5], 10),
        lobe(0, [-0.68, 0.2, -0.1], [0.58, 0.3, 0.52], 11),
      ]);
    // A clipped hedge: a block with rounded edges (a superellipsoid), longer than wide and a
    // little narrower at the top.
    // Bare winter twigs: thin stems fanning up and out from the root, a few forked.
    case 'twigs': {
      const parts: BufferGeometry[] = [];
      for (let i = 0; i < 9; i++) {
        const a = (i / 9) * Math.PI * 2 + 0.4 * (i % 2);
        const lean = 0.25 + 0.06 * ((i * 5) % 7);
        const h = 0.75 + 0.05 * ((i * 3) % 7);
        const stem = new CylinderGeometry(0.022, 0.05, h, 3, 1, true);
        stem.deleteAttribute('uv');
        stem
          .translate(0, h / 2, 0)
          .rotateZ(lean)
          .rotateY(a);
        parts.push(stem);
        if (i % 3 === 0) {
          const fork = new CylinderGeometry(0.015, 0.025, h * 0.45, 3, 1, true);
          fork.deleteAttribute('uv');
          fork
            .translate(0, h * 0.225, 0)
            .rotateZ(lean + 0.5)
            .translate(Math.sin(lean) * -h * 0.55, Math.cos(lean) * h * 0.55, 0)
            .rotateY(a);
          parts.push(fork);
        }
      }
      return merged(parts);
    }
    case 'hedge': {
      const g = new IcosahedronGeometry(1, 1);
      g.deleteAttribute('uv');
      g.deleteAttribute('normal');
      const block = mergeVertices(g);
      g.dispose();
      const p = block.getAttribute('position');
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i),
          y = p.getY(i),
          z = p.getZ(i);
        const k = (x ** 4 + y ** 4 + z ** 4) ** -0.25;
        const taper = 1 - 0.1 * Math.max(0, y * k);
        p.setXYZ(i, x * k * 0.95 * taper, y * k * 0.5 + 0.42, z * k * 0.47 * taper);
      }
      lumpy(block, 0.04, 12);
      block.computeVertexNormals();
      return block;
    }
  }
}

/** Instanced meshes for `list`, one per shape in use, in `material` (instance colour on). The
 * caller owns the material; `dispose` frees the meshes and geometries. */
export function shrubMeshes(list: readonly Shrub[], material: Material, castShadow = true) {
  const byShape = new Map<ShrubShape, { shrub: Shrub; u: [number, number, number, number] }[]>();
  for (const shrub of list) {
    const u = seeds(shrub.at.x, shrub.at.z);
    const shape = shrub.shape ?? shrubShape(shrub.at.x, shrub.at.z);
    if (!byShape.has(shape)) byShape.set(shape, []);
    byShape.get(shape)!.push({ shrub, u });
  }
  const meshes: InstancedMesh[] = [];
  const matrix = new Matrix4(),
    turn = new Quaternion(),
    up = new Vector3(0, 1, 0),
    scale = new Vector3(),
    colour = new Color();
  for (const shape of [...shrubShapes, 'twigs'] as const) {
    const items = byShape.get(shape);
    if (!items) continue;
    const mesh = new InstancedMesh(shrubGeometry(shape), material, items.length);
    mesh.name = `shrub-${shape}`;
    items.forEach(({ shrub, u }, i) => {
      turn.setFromAxisAngle(up, shrub.yaw ?? u[1] * Math.PI * 2);
      // A mild stretch: wider or narrower each way, a little taller or flatter.
      scale.set(
        shrub.r * (0.85 + 0.3 * u[2]),
        shrub.r * (0.85 + 0.35 * u[3]),
        shrub.r * (1.15 - 0.3 * u[2] * u[3]),
      );
      mesh.setMatrixAt(i, matrix.compose(shrub.at, turn, scale));
      mesh.setColorAt(i, colour.set(shrub.colour));
    });
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    meshes.push(mesh);
  }
  return {
    meshes,
    dispose() {
      for (const m of meshes) {
        m.removeFromParent();
        m.geometry.dispose();
        m.dispose();
      }
    },
  };
}
