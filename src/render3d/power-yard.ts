import {
  BoxGeometry,
  DoubleSide,
  Group,
  InstancedMesh,
  Matrix4,
  MeshLambertMaterial,
  Vector3,
} from 'three';
import type { Vec2 } from '../geo/vec2';
import type { YardBox, YardPart } from '../render/power-layout';

// Substation yards in 3D (power-layout.ts lays them out): every part a box, one instanced mesh a
// part for every yard of the place. The fence's mesh is see-through. A yard's small parts (fence
// posts, phase posts and their plinths) are drawn only while the camera is within `smallM` of the
// yard's middle: from farther they only make the yard look busy, and the fence's rail and mesh,
// the gantries and the transformers still draw it.

const looks: Record<YardPart, { color: number; opacity?: number }> = {
  fence: { color: 0x8a9095 },
  mesh: { color: 0x8a9095, opacity: 0.3 },
  steel: { color: 0x9aa3a6 },
  plinth: { color: 0xb5b2aa },
  transformer: { color: 0x6f7b78 },
  kiosk: { color: 0xc9c4b8 },
};

/** A yard's small parts show while the camera is this near its middle (m). */
export const smallM = 400;

export interface PowerYards {
  group: Group;
  /** Shows the small parts of the yards near the camera (map x, y; height z). */
  setCamera(camera: { x: number; y: number; z: number }): void;
}

export function buildYards(boxes: readonly YardBox[]): PowerYards | undefined {
  if (!boxes.length) return;
  const group = new Group();
  group.name = 'power yards';
  const unit = new BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  const x = new Vector3(),
    y = new Vector3(0, 1, 0),
    z = new Vector3();
  const matrixOf = (b: YardBox) => {
    // Map (x, y) is three's (x, z); the box's x runs along `u`.
    x.set(b.u.x * b.w, 0, b.u.y * b.w);
    z.set(-b.u.y * b.d, 0, b.u.x * b.d);
    return new Matrix4().makeBasis(x, y.set(0, b.h, 0), z).setPosition(b.x, b.z0, b.y);
  };
  /** Each part's mesh, its count of boxes always drawn, and its small boxes by yard. */
  const small: { mesh: InstancedMesh; fixed: number; yards: Map<Vec2, Matrix4[]> }[] = [];
  /** Each yard's middle, with its ground height. */
  const middles = new Map<Vec2, number>();
  for (const part of Object.keys(looks) as YardPart[]) {
    const mine = boxes.filter((b) => b.part === part);
    if (!mine.length) continue;
    const { color, opacity } = looks[part];
    const material = new MeshLambertMaterial({
      color,
      ...(opacity !== undefined && {
        transparent: true,
        opacity,
        depthWrite: false,
        side: DoubleSide,
      }),
    });
    const mesh = new InstancedMesh(part === 'fence' ? unit : unit.clone(), material, mine.length);
    mesh.name = `power yard ${part}`;
    // The parts always drawn first; the small ones after them, yard by yard, while near.
    const always = mine.filter((b) => !b.small);
    always.forEach((b, i) => mesh.setMatrixAt(i, matrixOf(b)));
    const yards = new Map<Vec2, Matrix4[]>();
    for (const b of mine) {
      if (!b.small) continue;
      if (!middles.has(b.small)) middles.set(b.small, b.z0);
      const list = yards.get(b.small);
      if (list) list.push(matrixOf(b));
      else yards.set(b.small, [matrixOf(b)]);
    }
    mesh.count = always.length;
    if (yards.size) small.push({ mesh, fixed: always.length, yards });
    mesh.computeBoundingSphere();
    mesh.castShadow = opacity === undefined;
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  let shown = '';
  return {
    group,
    setCamera(camera) {
      const near = new Set<Vec2>();
      let key = '';
      for (const [middle, ground] of middles) {
        const close =
          Math.hypot(middle.x - camera.x, middle.y - camera.y, camera.z - ground) <= smallM;
        if (close) near.add(middle);
        key += close ? '1' : '0';
      }
      if (key === shown) return;
      shown = key;
      for (const { mesh, fixed, yards } of small) {
        let n = fixed;
        for (const [middle, matrices] of yards)
          if (near.has(middle)) for (const m of matrices) mesh.setMatrixAt(n++, m);
        mesh.count = n;
        mesh.instanceMatrix.needsUpdate = true;
      }
    },
  };
}
