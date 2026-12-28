import { latticeUnit } from '../geo/seed';
import {
  BoxGeometry,
  BufferGeometry,
  CylinderGeometry,
  Color,
  Float32BufferAttribute,
  Group,
  IcosahedronGeometry,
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
  AllotmentProp,
  AllotmentShed,
} from '../render/allotments';
import type { Vec2 } from '../geo/vec2';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

// Allotment sheds, fences and hedges in 3D (src/render/allotments.ts lays them out). A shed is a
// box under a gable roof, or under a lean-to or felt roof (a wedge of wall under a sloping slab),
// with its door, windows and porch posts; fences are posts and rails, boards or pickets; raised
// beds are wooden frames; hedges are rows of leafy clumps, lumpy and darker underneath, as the
// trees' crowns are (crowns.ts). Each kind is one instanced mesh for the whole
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
  /** Water butts and trampolines: unit cylinders; polytunnels: half cylinders. */
  rounds: InstancedMesh;
  tunnels: InstancedMesh;
  counts: {
    plots: number;
    sheds: number;
    hedges: number;
    fences: number;
    details: number;
    props: number;
  };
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

/** A smooth pseudo-random field over space, for a clump's lumps. */
const lumps = (x: number, y: number, z: number, seed: number) => {
  const s = (v: number) => Math.sin(v * 1.7 + seed) * 0.5 + 0.5;
  return s(x * 3.1 + y * 1.3) * s(y * 2.7 - z * 1.9 + 2.1) * 0.6 + s(z * 4.3 + x * 2.2 + 4.7) * 0.4;
};

/** A unit run of hedge: 1 m long (x), 1 m high from y = 0, 1 m thick (z), of four leafy clumps
 * along it and two smaller on top, lumpy, with a vertex colour darker underneath and inside. Runs
 * of it overlap end to end, so a hedge reads as one mass of foliage. */
function hedgeGeometry(): BufferGeometry {
  const clumps: [number, number, number, number, number][] = [
    // x, y, z, radius along, radius up.
    [-0.38, 0.5, 0.02, 0.3, 0.52],
    [-0.12, 0.52, -0.04, 0.3, 0.5],
    [0.14, 0.5, 0.03, 0.3, 0.52],
    [0.4, 0.5, -0.02, 0.3, 0.5],
    [-0.22, 0.86, 0.0, 0.24, 0.2],
    [0.2, 0.88, 0.02, 0.24, 0.2],
  ];
  const parts = clumps.map(([cx, cy, cz, r, h], k) => {
    let g: BufferGeometry = new IcosahedronGeometry(1, 1);
    g.deleteAttribute('normal');
    g.deleteAttribute('uv');
    g = mergeVertices(g);
    const pos = g.getAttribute('position');
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i),
        y = pos.getY(i),
        z = pos.getZ(i);
      const out = 0.86 + 0.26 * lumps(x, y, z, k * 2.3 + 1);
      pos.setXYZ(i, cx + x * r * out, Math.max(0, cy + y * h * out), cz + z * 0.5 * out);
    }
    g.computeVertexNormals();
    const colors = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      const top = Math.min(1, Math.max(0, pos.getY(i) / 0.95));
      const lump = lumps(pos.getX(i) * 3, pos.getY(i) * 3, pos.getZ(i) * 3, 5);
      const v = (0.55 + 0.5 * top) * (0.9 + 0.2 * lump);
      colors.set([v, v * (0.98 + 0.04 * lump), v], i * 3);
    }
    g.setAttribute('color', new Float32BufferAttribute(colors, 3));
    return g;
  });
  const geometry = mergeGeometries(parts, false)!;
  for (const g of parts) g.dispose();
  geometry.computeBoundingSphere();
  return geometry;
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
// Keyed on a fence's or hedge's position in the project's frame, as before TASK-593.
const hash = (x: number, y: number) => latticeUnit(x, y, 2);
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
    frames: Vec2[][] = [],
    props: AllotmentProp[] = [];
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
      for (const prop of plot.props)
        if (clear(prop.pos, Math.max(prop.widthM, prop.depthM) / 2)) props.push(prop);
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
  const rounds: Box[] = [];
  const tunnels: Box[] = [];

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

  // Things in the plots.
  for (const prop of props) {
    const turn = new Quaternion().setFromAxisAngle(up, -prop.angle);
    const ground = groundAt(prop.pos.x, prop.pos.y);
    const local = (x: number, y: number, z: number) =>
      new Vector3(x, y, z).applyQuaternion(turn).add(new Vector3(prop.pos.x, ground, prop.pos.y));
    const w = prop.widthM,
      d = prop.depthM;
    const legs = (height: number, colour: number, inset: number) => {
      for (const [x, z] of [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ] as const)
        box(
          local(x * (w / 2 - inset), -0.05, z * (d / 2 - inset)),
          new Vector3(0.05, height + 0.05, 0.05),
          turn,
          colour,
        );
    };
    switch (prop.kind) {
      case 'compost':
        box(local(0, -0.05, 0), new Vector3(w, 0.95, d), turn, prop.colour);
        box(
          local(0, 0.9, 0),
          new Vector3(w + 0.06, 0.05, d + 0.06),
          turn,
          shade(prop.colour, 0.75),
        );
        break;
      case 'butt':
        rounds.push({
          at: local(0, -0.05, 0),
          size: new Vector3(w, 1.05, w),
          turn,
          colour: prop.colour,
        });
        rounds.push({
          at: local(0, 1, 0),
          size: new Vector3(w + 0.04, 0.04, w + 0.04),
          turn,
          colour: shade(prop.colour, 0.7),
        });
        break;
      case 'bench':
        box(local(0, 0.42, 0), new Vector3(w, 0.05, d), turn, prop.colour);
        box(local(0, 0.47, -d / 2 + 0.03), new Vector3(w, 0.42, 0.05), turn, prop.colour);
        legs(0.42, shade(prop.colour, 0.7), 0.08);
        break;
      case 'table':
        box(local(0, 0.72, 0), new Vector3(w, 0.05, d), turn, prop.colour);
        legs(0.72, shade(prop.colour, 0.8), 0.1);
        break;
      case 'trampoline':
        // A black mat in a padded rim on legs.
        rounds.push({
          at: local(0, 0.78, 0),
          size: new Vector3(w + 0.3, 0.08, w + 0.3),
          turn,
          colour: prop.colour,
        });
        rounds.push({
          at: local(0, 0.8, 0),
          size: new Vector3(w, 0.07, w),
          turn,
          colour: 0x1c1e20,
        });
        legs(0.78, 0x5a5e60, w * 0.15);
        break;
      case 'tunnel':
        tunnels.push({
          at: local(0, -0.02, 0),
          size: new Vector3(w, w, d),
          turn,
          colour: prop.colour,
        });
        break;
      case 'coldframe':
        box(local(0, -0.05, 0), new Vector3(w, 0.4, d), turn, prop.colour);
        box(local(0, 0.35, 0), new Vector3(w - 0.08, 0.03, d - 0.08), turn, 0xbcd3d6);
        break;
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
  // Each hedge in runs of one and a half to two and a half metres, overlapping a little, each its
  // own height and shade within the hedge.
  const runs: { from: Vec2; to: Vec2; heightM: number; widthM: number; tone: number }[] = [];
  for (const hedge of hedges) {
    const dx = hedge.to.x - hedge.from.x,
      dy = hedge.to.y - hedge.from.y;
    const length = Math.hypot(dx, dy);
    const n = Math.max(1, Math.round(length / 2));
    const wide = hedge.widthM > 0.75;
    const base = wide
      ? 0.8 + 0.4 * hash(hedge.from.x, hedge.from.y)
      : 0.9 + 0.2 * hash(hedge.from.x, hedge.from.y);
    for (let k = 0; k < n; k++) {
      const a = k / n,
        b = (k + 1) / n;
      const h = hash(hedge.from.x + k * 1.7, hedge.from.y - k * 0.9);
      runs.push({
        from: { x: hedge.from.x + dx * a, y: hedge.from.y + dy * a },
        to: { x: hedge.from.x + dx * b, y: hedge.from.y + dy * b },
        heightM: hedge.heightM * (0.92 + 0.16 * h),
        widthM: hedge.widthM,
        tone: base * (0.93 + 0.14 * h) * (wide ? 1 : 1.04),
      });
    }
  }
  const hedgeMesh = mesh(hedgeGeometry(), runs.length, 'allotment hedges');
  (hedgeMesh.material as MeshLambertMaterial).vertexColors = true;
  const roundMesh = mesh(
    new CylinderGeometry(0.5, 0.5, 1, 16).translate(0, 0.5, 0),
    rounds.length,
    'allotment butts and trampolines',
  );
  // A half cylinder, its flat side down and its length along z.
  const tunnelMesh = mesh(
    new CylinderGeometry(0.5, 0.5, 1, 12, 1, false, -Math.PI / 2, Math.PI).rotateX(-Math.PI / 2),
    tunnels.length,
    'allotment polytunnels',
  );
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
  for (const [list, target] of [
    [boxes, detailMesh],
    [rounds, roundMesh],
    [tunnels, tunnelMesh],
  ] as const)
    list.forEach((b, i) => {
      target.setMatrixAt(i, m.compose(b.at, b.turn, b.size));
      target.setColorAt(i, colour.setHex(b.colour));
    });
  runs.forEach((run, i) => {
    const dx = run.to.x - run.from.x,
      dy = run.to.y - run.from.y;
    const length = Math.hypot(dx, dy);
    const x = (run.from.x + run.to.x) / 2,
      y = (run.from.y + run.to.y) / 2;
    q.setFromAxisAngle(up, -Math.atan2(dy, dx));
    m.compose(
      at.set(x, Math.min(groundAt(run.from.x, run.from.y), groundAt(run.to.x, run.to.y)) - 0.05, y),
      q,
      // A little longer than its run and wider than the hedge's line, so the clumps meet.
      scale.set(length * 1.18 + 0.2, run.heightM + 0.05, run.widthM * 1.15),
    );
    hedgeMesh.setMatrixAt(i, m);
    // Privet, beech and hawthorn, a little lighter or darker run by run.
    hedgeMesh.setColorAt(i, colour.setHex(0x55763f).multiplyScalar(run.tone));
  });
  const meshes = [shedMesh, roofMesh, wedgeMesh, detailMesh, hedgeMesh, roundMesh, tunnelMesh];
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
    rounds: roundMesh,
    tunnels: tunnelMesh,
    counts: {
      plots,
      sheds: sheds.length,
      hedges: hedges.length,
      fences: fences.length,
      details: boxes.length - fenceParts,
      props: props.length,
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
