import {
  BoxGeometry,
  DoubleSide,
  Group,
  InstancedMesh,
  Matrix4,
  MeshLambertMaterial,
  Vector3,
} from 'three';
import type { YardBox, YardPart } from '../render/power-layout';

// Substation yards in 3D (power-layout.ts lays them out): every part a box, one instanced mesh a
// part for every yard of the place. The fence's mesh is see-through.

const looks: Record<YardPart, { color: number; opacity?: number }> = {
  fence: { color: 0x8a9095 },
  mesh: { color: 0x8a9095, opacity: 0.3 },
  steel: { color: 0x9aa3a6 },
  plinth: { color: 0xb5b2aa },
  transformer: { color: 0x6f7b78 },
  kiosk: { color: 0xc9c4b8 },
};

export function buildYards(boxes: readonly YardBox[]): Group | undefined {
  if (!boxes.length) return;
  const group = new Group();
  group.name = 'power yards';
  const unit = new BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  const matrix = new Matrix4(),
    x = new Vector3(),
    y = new Vector3(0, 1, 0),
    z = new Vector3();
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
    mine.forEach((b, i) => {
      // Map (x, y) is three's (x, z); the box's x runs along `u`.
      x.set(b.u.x * b.w, 0, b.u.y * b.w);
      z.set(-b.u.y * b.d, 0, b.u.x * b.d);
      matrix.makeBasis(x, y.set(0, b.h, 0), z).setPosition(b.x, b.z0, b.y);
      mesh.setMatrixAt(i, matrix);
    });
    mesh.computeBoundingSphere();
    mesh.castShadow = opacity === undefined;
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  return group;
}
