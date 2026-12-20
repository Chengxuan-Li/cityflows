import {
  BoxGeometry,
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  MeshLambertMaterial,
  Quaternion,
  Vector3,
} from 'three';
import type { AllotmentLayout } from '../render/allotments';
import type { Vec2 } from '../geo/vec2';

// Allotment sheds and hedges in 3D (src/render/allotments.ts lays them out): a shed is a box under
// a low gable roof, a hedge a clipped box; each kind one instanced mesh for the whole place, coloured
// per instance. A shed stands on the lowest ground under it, its floor sunk a little on a slope.

export interface AllotmentMeshes {
  group: Group;
  sheds: InstancedMesh;
  roofs: InstancedMesh;
  hedges: InstancedMesh;
  counts: { plots: number; sheds: number; hedges: number };
  dispose(): void;
}

/** A unit gable roof: 1 m wide (x), 1 m deep (z), its ridge 1 m up along x, from y = 0. */
function gableGeometry(): BufferGeometry {
  const h = 0.5;
  // Two slopes and two gable ends, as triangles.
  const p = [
    // Slope toward -z.
    [-h, 0, -h],
    [h, 0, -h],
    [h, 1, 0],
    [-h, 0, -h],
    [h, 1, 0],
    [-h, 1, 0],
    // Slope toward +z.
    [h, 0, h],
    [-h, 0, h],
    [-h, 1, 0],
    [h, 0, h],
    [-h, 1, 0],
    [h, 1, 0],
    // Gable ends.
    [-h, 0, h],
    [-h, 0, -h],
    [-h, 1, 0],
    [h, 0, -h],
    [h, 0, h],
    [h, 1, 0],
  ];
  // Wound anticlockwise seen from outside, so the faces and their normals face out.
  for (let i = 0; i < p.length; i += 3) [p[i + 1], p[i + 2]] = [p[i + 2]!, p[i + 1]!];
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(p.flat(), 3));
  g.computeVertexNormals();
  return g;
}

const unitBox = () => new BoxGeometry(1, 1, 1).translate(0, 0.5, 0);

/** The sheds, their roofs and the hedges of every site in `layouts`, on `groundAt`; a shed or a
 * hedge `clear` rejects (a road, a track bed) is left out. */
export function buildAllotments(
  layouts: Iterable<AllotmentLayout>,
  groundAt: (x: number, y: number) => number,
  clear: (p: Vec2, radius: number) => boolean = () => true,
): AllotmentMeshes {
  type Shed = AllotmentLayout['plots'][number]['sheds'][number];
  type Hedge = AllotmentLayout['plots'][number]['hedges'][number];
  const sheds: Shed[] = [],
    hedges: Hedge[] = [];
  let plots = 0;
  for (const layout of layouts)
    for (const plot of layout.plots) {
      plots++;
      for (const shed of plot.sheds)
        if (clear(shed.pos, Math.hypot(shed.widthM, shed.depthM) / 2)) sheds.push(shed);
      for (const hedge of plot.hedges)
        if (clear({ x: (hedge.from.x + hedge.to.x) / 2, y: (hedge.from.y + hedge.to.y) / 2 }, 0.3))
          hedges.push(hedge);
    }
  const group = new Group();
  group.name = 'allotments';
  const material = () => new MeshLambertMaterial({ color: 0xffffff });
  const shedMesh = new InstancedMesh(unitBox(), material(), Math.max(1, sheds.length));
  const roofMesh = new InstancedMesh(gableGeometry(), material(), Math.max(1, sheds.length));
  const hedgeMesh = new InstancedMesh(unitBox(), material(), Math.max(1, hedges.length));
  shedMesh.name = 'allotment sheds';
  roofMesh.name = 'allotment roofs';
  hedgeMesh.name = 'allotment hedges';
  shedMesh.count = roofMesh.count = sheds.length;
  hedgeMesh.count = hedges.length;
  const m = new Matrix4(),
    q = new Quaternion(),
    up = new Vector3(0, 1, 0),
    at = new Vector3(),
    scale = new Vector3(),
    colour = new Color();
  const colours = (n: number) =>
    new InstancedBufferAttribute(new Float32Array(Math.max(1, n) * 3), 3);
  shedMesh.instanceColor = colours(sheds.length);
  roofMesh.instanceColor = colours(sheds.length);
  hedgeMesh.instanceColor = colours(hedges.length);
  sheds.forEach((shed, i) => {
    // The lowest ground under its corners, so no corner floats on a slope.
    const c = Math.cos(shed.angle),
      s = Math.sin(shed.angle);
    let base = Infinity;
    for (const [a, b] of [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ] as const)
      base = Math.min(
        base,
        groundAt(
          shed.pos.x + (c * a * shed.widthM - s * b * shed.depthM) / 2,
          shed.pos.y + (s * a * shed.widthM + c * b * shed.depthM) / 2,
        ),
      );
    // The site's u axis is the shed's width; three.js turns about y the other way round.
    q.setFromAxisAngle(up, -shed.angle);
    m.compose(
      at.set(shed.pos.x, base - 0.05, shed.pos.y),
      q,
      scale.set(shed.widthM, shed.wallM + 0.05, shed.depthM),
    );
    shedMesh.setMatrixAt(i, m);
    shedMesh.setColorAt(i, colour.setHex(shed.walls));
    // The roof over the eaves by a hand's breadth and over its porch, its ridge along the longer
    // side.
    const deep = shed.depthM + shed.porchM;
    const along = shed.widthM >= deep;
    q.setFromAxisAngle(up, along ? -shed.angle : -shed.angle + Math.PI / 2);
    const fx = shed.facing.x * (shed.porchM / 2),
      fy = shed.facing.y * (shed.porchM / 2);
    m.compose(
      at.set(shed.pos.x + fx, base + shed.wallM, shed.pos.y + fy),
      q,
      scale.set((along ? shed.widthM : deep) + 0.3, shed.roofM, (along ? deep : shed.widthM) + 0.3),
    );
    roofMesh.setMatrixAt(i, m);
    roofMesh.setColorAt(i, colour.setHex(shed.roof));
  });
  hedges.forEach((hedge, i) => {
    const dx = hedge.to.x - hedge.from.x,
      dy = hedge.to.y - hedge.from.y;
    const length = Math.hypot(dx, dy);
    const x = (hedge.from.x + hedge.to.x) / 2,
      y = (hedge.from.y + hedge.to.y) / 2;
    q.setFromAxisAngle(up, -Math.atan2(dy, dx));
    m.compose(
      at.set(
        x,
        Math.min(groundAt(hedge.from.x, hedge.from.y), groundAt(hedge.to.x, hedge.to.y)) - 0.05,
        y,
      ),
      q,
      scale.set(length, hedge.heightM + 0.05, 0.6),
    );
    hedgeMesh.setMatrixAt(i, m);
    // Clipped privet and beech, a little lighter or darker plot by plot.
    const hash = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
    const shade = 0.88 + 0.24 * (hash - Math.floor(hash));
    hedgeMesh.setColorAt(i, colour.setHex(0x4e6b39).multiplyScalar(shade));
  });
  for (const mesh of [shedMesh, roofMesh, hedgeMesh]) {
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.computeBoundingSphere();
    group.add(mesh);
  }
  return {
    group,
    sheds: shedMesh,
    roofs: roofMesh,
    hedges: hedgeMesh,
    counts: { plots, sheds: sheds.length, hedges: hedges.length },
    dispose() {
      group.removeFromParent();
      for (const mesh of [shedMesh, roofMesh, hedgeMesh]) {
        mesh.geometry.dispose();
        (mesh.material as MeshLambertMaterial).dispose();
        mesh.dispose();
      }
    },
  };
}
