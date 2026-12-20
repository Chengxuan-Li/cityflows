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
import type {
  AllotmentFence,
  AllotmentHedge,
  AllotmentLayout,
  AllotmentShed,
} from '../render/allotments';
import type { Vec2 } from '../geo/vec2';

// Allotment sheds, fences and hedges in 3D (src/render/allotments.ts lays them out). A shed is a
// box under a gable roof, or under a lean-to or felt roof (a wedge of wall under a sloping slab),
// with its door, windows and porch posts; fences are posts and rails, boards or pickets; raised
// beds are wooden frames; hedges are clipped boxes. Each kind is one instanced mesh for the whole
// place, coloured per instance; the small parts all share one box mesh. A shed stands on the
// lowest ground under it, its floor sunk a little on a slope.

export interface AllotmentMeshes {
  group: Group;
  sheds: InstancedMesh;
  roofs: InstancedMesh;
  /** The walls' wedges under lean-to and felt roofs. */
  wedges: InstancedMesh;
  /** Doors, windows, porch posts, sloping roofs, fences and bed frames: unit boxes. */
  details: InstancedMesh;
  hedges: InstancedMesh;
  counts: { plots: number; sheds: number; hedges: number; fences: number; details: number };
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
  return fromTriangles(p);
}

/** A unit wedge: 1 m wide (x), 1 m deep (z), rising from y = 0 at its back (z = -0.5) to 1 m at
 * its front, with its front face. */
function wedgeGeometry(): BufferGeometry {
  const h = 0.5;
  const p = [
    // Left and right ends.
    [-h, 0, -h],
    [-h, 0, h],
    [-h, 1, h],
    [h, 0, h],
    [h, 0, -h],
    [h, 1, h],
    // Front.
    [-h, 0, h],
    [h, 0, h],
    [h, 1, h],
    [-h, 0, h],
    [h, 1, h],
    [-h, 1, h],
  ];
  return fromTriangles(p);
}

/** A geometry from triangles listed clockwise seen from outside, wound the other way round so the
 * faces and their normals face out. */
function fromTriangles(p: number[][]): BufferGeometry {
  for (let i = 0; i < p.length; i += 3) [p[i + 1], p[i + 2]] = [p[i + 2]!, p[i + 1]!];
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(p.flat(), 3));
  g.computeVertexNormals();
  return g;
}

const unitBox = () => new BoxGeometry(1, 1, 1).translate(0, 0.5, 0);

/** A box: its base's middle, size, turn and colour. */
interface Box {
  at: Vector3;
  size: Vector3;
  turn: Quaternion;
  colour: number;
}

const up = new Vector3(0, 1, 0);
const sideways = new Vector3(1, 0, 0);
const hash = (x: number, y: number) => {
  const h = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
  return h - Math.floor(h);
};
const shade = (hex: number, by: number) => new Color(hex).multiplyScalar(by).getHex();

/** The sheds, fences, hedges and bed frames of every site in `layouts`, on `groundAt`; a part
 * `clear` rejects (a road, a track bed) is left out. */
export function buildAllotments(
  layouts: Iterable<AllotmentLayout>,
  groundAt: (x: number, y: number) => number,
  clear: (p: Vec2, radius: number) => boolean = () => true,
): AllotmentMeshes {
  const sheds: AllotmentShed[] = [],
    hedges: AllotmentHedge[] = [],
    fences: AllotmentFence[] = [],
    frames: Vec2[][] = [];
  const mid = (a: Vec2, b: Vec2) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  let plots = 0;
  for (const layout of layouts) {
    for (const plot of layout.plots) {
      plots++;
      for (const shed of plot.sheds)
        if (clear(shed.pos, Math.hypot(shed.widthM, shed.depthM) / 2)) sheds.push(shed);
      for (const hedge of plot.hedges)
        if (clear(mid(hedge.from, hedge.to), 0.3)) hedges.push(hedge);
      for (const fence of plot.fences)
        if (clear(mid(fence.from, fence.to), 0.1)) fences.push(fence);
      frames.push(...plot.raised);
    }
    for (const hedge of layout.hedges)
      if (clear(mid(hedge.from, hedge.to), 0.5)) hedges.push(hedge);
    for (const fence of layout.fences)
      if (clear(mid(fence.from, fence.to), 0.1)) fences.push(fence);
  }
  const boxes: Box[] = [];
  const box = (at: Vector3, size: Vector3, turn: Quaternion, colour: number) =>
    boxes.push({ at, size, turn, colour });
  const gables: { shed: AllotmentShed; base: number }[] = [];
  const wedges: { at: Vector3; size: Vector3; turn: Quaternion; colour: number }[] = [];
  const shedBases: number[] = [];

  for (const shed of sheds) {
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
    shedBases.push(base);
    // The shed's own frame: x along its width, +z toward its front (its path). The site's u axis
    // is x; three.js turns about y the other way round, and the site's v is +z.
    const front = shed.facing.x * -s + shed.facing.y * c >= 0 ? 1 : -1;
    const turn = new Quaternion().setFromAxisAngle(up, -shed.angle + (front < 0 ? Math.PI : 0));
    const local = (x: number, y: number, z: number) =>
      new Vector3(x, y, z).applyQuaternion(turn).add(new Vector3(shed.pos.x, base, shed.pos.y));
    const w = shed.widthM,
      d = shed.depthM,
      porch = shed.porchM;
    // The roof: a gable over the walls and the porch, or a slab sloping up toward the front over
    // a wedge of wall.
    let eavesFront = shed.wallM;
    if (shed.roofKind === 'gable') gables.push({ shed, base });
    else {
      const rise = Math.tan(shed.pitch);
      wedges.push({
        at: local(0, shed.wallM, 0),
        size: new Vector3(w, d * rise, d),
        turn,
        colour: shed.walls,
      });
      const length = (d + porch) / Math.cos(shed.pitch) + 0.3;
      const centre = porch / 2;
      const slab = turn.clone().multiply(new Quaternion().setFromAxisAngle(sideways, -shed.pitch));
      box(
        local(0, shed.wallM + (centre + d / 2) * rise - 0.04, centre),
        new Vector3(w + 0.3, 0.1, length),
        slab,
        shed.roof,
      );
      eavesFront = shed.wallM + (d + porch) * rise;
    }
    // Porch posts at its front corners.
    if (porch > 0)
      for (const x of [-1, 1])
        box(
          local(x * (w / 2 - 0.12), 0, d / 2 + porch - 0.12),
          new Vector3(0.1, eavesFront, 0.1),
          turn,
          shed.trim,
        );
    // The door and the windows, standing a little proud of the wall; a window in its frame.
    for (const o of shed.openings) {
      const out = o.kind === 'door' ? 0.04 : 0.05;
      const place = (proud: number) => {
        switch (o.side) {
          case 'front':
            return local(o.alongM, o.sillM, d / 2 + proud / 2);
          case 'back':
            return local(-o.alongM, o.sillM, -d / 2 - proud / 2);
          case 'left':
            return local(-w / 2 - proud / 2, o.sillM, o.alongM);
          case 'right':
            return local(w / 2 + proud / 2, o.sillM, -o.alongM);
        }
      };
      const across = o.side === 'front' || o.side === 'back';
      const size = (width: number, height: number, proud: number) =>
        across ? new Vector3(width, height, proud) : new Vector3(proud, height, width);
      if (o.kind === 'door') {
        box(place(out), size(o.widthM, o.heightM, out), turn, shed.door);
        continue;
      }
      const frame = place(out);
      frame.y -= 0.06;
      box(frame, size(o.widthM + 0.12, o.heightM + 0.12, out), turn, shed.trim);
      box(place(out + 0.02), size(o.widthM, o.heightM, out + 0.02), turn, 0x2c3439);
    }
  }

  // Fences: posts, and between them rails, boards or pickets.
  let fenceParts = 0;
  for (const fence of fences) {
    const dx = fence.to.x - fence.from.x,
      dy = fence.to.y - fence.from.y;
    const length = Math.hypot(dx, dy);
    if (length < 0.3) continue;
    const turn = new Quaternion().setFromAxisAngle(up, -Math.atan2(dy, dx));
    const along = (t: number) => ({ x: fence.from.x + dx * t, y: fence.from.y + dy * t });
    const ground = (p: Vec2) => groundAt(p.x, p.y);
    const tone = 0.9 + 0.2 * hash(fence.from.x, fence.from.y);
    const spacing = fence.kind === 'wood' ? 2 : 2.5;
    const posts = Math.max(1, Math.round(length / spacing));
    const post = (colour: number, width: number, height: number) => {
      for (let i = 0; i <= posts; i++) {
        const p = along(i / posts);
        box(
          new Vector3(p.x, ground(p) - 0.05, p.y),
          new Vector3(width, height + 0.05, width),
          turn,
          colour,
        );
      }
    };
    const run = (y: number, height: number, thick: number, colour: number) => {
      const p = along(0.5);
      const low = Math.min(ground(fence.from), ground(fence.to), ground(p));
      box(new Vector3(p.x, low + y, p.y), new Vector3(length, height, thick), turn, colour);
    };
    const before = boxes.length;
    switch (fence.kind) {
      case 'perimeter': {
        // A green mesh fence: posts, a top rail and the mesh as fine wires.
        const green = shade(0x34463a, tone);
        post(green, 0.06, fence.heightM);
        run(fence.heightM - 0.04, 0.04, 0.04, green);
        for (const y of [0.15, 0.55, 0.95, 1.3])
          if (y < fence.heightM - 0.1) run(y, 0.015, 0.015, green);
        break;
      }
      case 'wire': {
        const grey = shade(0x7c8378, tone);
        post(grey, 0.05, fence.heightM);
        for (const y of [0.3, fence.heightM - 0.08]) run(y, 0.015, 0.015, grey);
        break;
      }
      case 'wood': {
        // Close boards between stout posts, weathered brown or grey.
        const wood = shade(hash(fence.to.x, fence.to.y) < 0.6 ? 0x7f6246 : 0x8f8676, tone);
        post(shade(wood, 0.8), 0.1, fence.heightM + 0.1);
        run(0.05, fence.heightM - 0.05, 0.04, wood);
        break;
      }
      case 'picket': {
        const paint = hash(fence.to.x, fence.to.y) < 0.5 ? 0xe7e3d8 : shade(0x9c7a55, tone);
        post(paint, 0.07, fence.heightM);
        run(0.25, 0.06, 0.03, paint);
        run(fence.heightM - 0.3, 0.06, 0.03, paint);
        const pickets = Math.floor(length / 0.22);
        for (let i = 1; i < pickets; i++) {
          const p = along(i / pickets);
          box(
            new Vector3(p.x, ground(p) - 0.03, p.y),
            new Vector3(0.07, fence.heightM - 0.02, 0.025),
            turn,
            paint,
          );
        }
        break;
      }
    }
    fenceParts += boxes.length - before;
  }

  // Raised beds: boards round each bed's edge.
  for (const ring of frames) {
    const wood = shade(0x8d7457, 0.85 + 0.3 * hash(ring[0]!.x, ring[0]!.y));
    for (let k = 1; k < ring.length; k++) {
      const a = ring[k - 1]!,
        b = ring[k]!;
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      if (length < 0.2) continue;
      const p = mid(a, b);
      box(
        new Vector3(p.x, Math.min(groundAt(a.x, a.y), groundAt(b.x, b.y)) - 0.05, p.y),
        new Vector3(length + 0.05, 0.3, 0.05),
        new Quaternion().setFromAxisAngle(up, -Math.atan2(b.y - a.y, b.x - a.x)),
        wood,
      );
    }
  }

  const group = new Group();
  group.name = 'allotments';
  const material = () => new MeshLambertMaterial({ color: 0xffffff });
  const mesh = (geometry: BufferGeometry, n: number, name: string) => {
    const m = new InstancedMesh(geometry, material(), Math.max(1, n));
    m.name = name;
    m.count = n;
    m.instanceColor = new InstancedBufferAttribute(new Float32Array(Math.max(1, n) * 3), 3);
    return m;
  };
  const shedMesh = mesh(unitBox(), sheds.length, 'allotment sheds');
  const roofMesh = mesh(gableGeometry(), gables.length, 'allotment roofs');
  const wedgeMesh = mesh(wedgeGeometry(), wedges.length, 'allotment wedges');
  const detailMesh = mesh(unitBox(), boxes.length, 'allotment details');
  const hedgeMesh = mesh(unitBox(), hedges.length, 'allotment hedges');
  const m = new Matrix4(),
    q = new Quaternion(),
    at = new Vector3(),
    scale = new Vector3(),
    colour = new Color();
  sheds.forEach((shed, i) => {
    q.setFromAxisAngle(up, -shed.angle);
    m.compose(
      at.set(shed.pos.x, shedBases[i]! - 0.05, shed.pos.y),
      q,
      scale.set(shed.widthM, shed.wallM + 0.05, shed.depthM),
    );
    shedMesh.setMatrixAt(i, m);
    shedMesh.setColorAt(i, colour.setHex(shed.walls));
  });
  gables.forEach(({ shed, base }, i) => {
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
  wedges.forEach((wedge, i) => {
    wedgeMesh.setMatrixAt(i, m.compose(wedge.at, wedge.turn, wedge.size));
    wedgeMesh.setColorAt(i, colour.setHex(wedge.colour));
  });
  boxes.forEach((b, i) => {
    detailMesh.setMatrixAt(i, m.compose(b.at, b.turn, b.size));
    detailMesh.setColorAt(i, colour.setHex(b.colour));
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
      scale.set(length, hedge.heightM + 0.05, hedge.widthM),
    );
    hedgeMesh.setMatrixAt(i, m);
    // Clipped privet and beech, a little lighter or darker plot by plot; the site's own hedge of
    // mixed shrubs, more so.
    const wide = hedge.widthM > 0.75;
    const tone = wide ? 0.8 + 0.4 * hash(x, y) : 0.88 + 0.24 * hash(x, y);
    hedgeMesh.setColorAt(i, colour.setHex(wide ? 0x48663a : 0x4e6b39).multiplyScalar(tone));
  });
  const meshes = [shedMesh, roofMesh, wedgeMesh, detailMesh, hedgeMesh];
  for (const part of meshes) {
    part.instanceMatrix.needsUpdate = true;
    if (part.instanceColor) part.instanceColor.needsUpdate = true;
    part.castShadow = true;
    part.receiveShadow = true;
    part.computeBoundingSphere();
    group.add(part);
  }
  return {
    group,
    sheds: shedMesh,
    roofs: roofMesh,
    wedges: wedgeMesh,
    details: detailMesh,
    hedges: hedgeMesh,
    counts: {
      plots,
      sheds: sheds.length,
      hedges: hedges.length,
      fences: fences.length,
      details: boxes.length - fenceParts,
    },
    dispose() {
      group.removeFromParent();
      for (const part of meshes) {
        part.geometry.dispose();
        (part.material as MeshLambertMaterial).dispose();
        part.dispose();
      }
    },
  };
}
