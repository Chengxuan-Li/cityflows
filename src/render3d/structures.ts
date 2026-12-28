import Flatbush from 'flatbush';
import {
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  Group,
  InstancedMesh,
  LineBasicMaterial,
  LineSegments,
  Matrix4,
  MeshLambertMaterial,
  Quaternion,
  Vector3,
} from 'three';
import { pointInPolygon } from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { ContextAreaFeature, ContextFeature } from '../schema';
import {
  guyAnchors,
  isStructure,
  structureOutlines,
  structureSize,
  structureTurn,
  type Structure,
} from '../render/structures';
import { buildingBase } from './footing';
import { buildingHeights, tagTopM } from './roofs';
import { colours, latticeLegs, shapeGeometry, type Legs, type ShapeName } from './structure-shapes';
import type { Terrain } from './terrain';

// Structures in 3D (importers/osm/structures.ts maps them; render/structures.ts sizes them):
// chimneys, masts, towers, water towers, silos, tanks, cooling towers and cranes, each kind a
// parametric unit shape (structure-shapes.ts), one instanced mesh per shape for the whole place;
// a lattice's braces and a guyed mast's guys are 1 px lines, so they read at any distance. A
// structure stands on the lowest ground under its foot, its shaft a metre into it; a mast, a
// communication or lighting tower or a crane inside a building taller than itself stands on
// that building's roof. A function of the features in an area and the ground, so a tile of the
// large-region view can call it for its own.

export interface StructureInstance {
  shape: ShapeName;
  structure: Structure;
  pos: Vec2;
  /** TASK-593: the point's map object, for its seed. */
  ref?: string;
  /** The ground (or roof) its foot stands on. */
  base: number;
  turn: number;
  /** Stood on a building's roof. */
  lifted: boolean;
}

export interface StructureMeshes {
  group: Group;
  /** Instances by shape, `guys` and `braces` by line, and `lifted` (on a roof). */
  counts: Record<string, number>;
  instances: StructureInstance[];
  dispose(): void;
}

/** How far the shaft goes into the ground. */
const sinkM = 1;
/** Steps of brace up a lattice's face, at most, so a tall thin one draws no more than this. */
const maxBraceSteps = 60;

/** The shape a structure is drawn with. */
export function shapeOf(s: Structure): ShapeName {
  const lattice = s.build === 'lattice' || s.build === 'guyed_lattice';
  switch (s.kind) {
    case 'chimney':
      return s.heightM >= 100 ? 'chimneyMarked' : 'chimney';
    case 'mast':
      if (lattice) return 'latticeMast';
      return s.type === 'communication'
        ? 'mastAntennas'
        : s.type === 'lighting'
          ? 'floodlight'
          : 'mast';
    case 'tower':
      if (s.type === 'observation') return 'lookout';
      if (s.type === 'diving') return 'divingTower';
      if (s.type === 'lighting') return lattice ? 'latticeTower' : 'floodlight';
      if (lattice) return 'latticeTower';
      if (s.type === 'communication') return s.build === 'concrete' ? 'tvTower' : 'mastAntennas';
      return s.build === 'tube' ? 'mast' : 'stoneTower';
    case 'water_tower':
      return 'waterTower';
    case 'silo':
      // A round store wider than it is tall (a coal store) is domed, as a tank.
      return s.diameterM > s.heightM ? 'tank' : 'silo';
    case 'storage_tank':
      return 'tank';
    case 'cooling_tower':
      return 'coolingTower';
    case 'crane':
      return s.type === 'portal'
        ? 'cranePortal'
        : s.type === 'gantry'
          ? 'craneGantry'
          : s.type === 'floor'
            ? 'craneFloor'
            : 'craneTower';
  }
}

const crane = (shape: ShapeName) => shape.startsWith('crane');
/** Whether a structure of this kind inside a taller building stands on its roof. */
const onRoofs = (s: Structure) =>
  s.kind === 'mast' ||
  s.kind === 'crane' ||
  (s.kind === 'tower' && (s.type === 'communication' || s.type === 'lighting'));

/** Each structure's shape, place and foot. */
export function structureInstances(
  features: readonly ContextFeature[],
  terrain: Pick<Terrain, 'grid' | 'groundAt'> & Partial<Terrain>,
): StructureInstance[] {
  const points = features.filter(isStructure);
  if (!points.length) return [];
  // The roofs a mast, crane or antenna tower may stand on: not the outlines structures stand for.
  const roofed = points.some((p) => {
    const s = structureSize(p);
    return !!s && onRoofs(s);
  });
  const outlines = structureOutlines(features);
  const buildings = roofed
    ? features.filter(
        (f): f is ContextAreaFeature =>
          f.kind === 'area' && f.class === 'building' && !outlines.has(f),
      )
    : [];
  const inBuilding = ringIndex(buildings.map((b) => b.rings[0]!));
  const instances: StructureInstance[] = [];
  for (const point of points) {
    const structure = structureSize(point);
    if (!structure) continue;
    const shape = shapeOf(structure);
    const { pos } = point;
    const H = structure.heightM;
    // The foot's half-width: a crane's legs, else the base's radius.
    const reach = crane(shape)
      ? shape === 'craneGantry'
        ? 0.6 * H
        : shape === 'cranePortal'
          ? 0.2 * H
          : 0.06 * H
      : structure.diameterM / 2;
    let base = terrain.groundAt(pos.x, pos.y);
    for (const [dx, dy] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const)
      base = Math.min(base, terrain.groundAt(pos.x + dx * reach, pos.y + dy * reach));
    let lifted = false;
    if (onRoofs(structure)) {
      const roof = inBuilding(pos)
        .map((i) => buildings[i]!)
        .find((b) => tagTopM(b) >= H);
      if (roof) {
        base =
          (terrain.grid && terrain.surfaceAt
            ? buildingBase(roof.rings, terrain as Terrain)
            : Math.min(...roof.rings[0]!.map((p) => terrain.groundAt(p.x, p.y)))) +
          // On the eaves: a pitched roof's ridge is no footing.
          buildingHeights(roof).wallM;
        lifted = true;
      }
    }
    instances.push({
      shape,
      structure,
      pos,
      ...(point.ref && { ref: point.ref }),
      base,
      turn: structureTurn(point),
      lifted,
    });
  }
  return instances;
}

const up = new Vector3(0, 1, 0);
/** The instance's matrix: the unit shape scaled to the structure, turned and stood on its base
 * (a crane scaled by its height alone; the rest sunk `sinkM` into the ground). */
export function instanceMatrix(i: StructureInstance, m = new Matrix4()) {
  const { heightM: H, diameterM: D } = i.structure;
  const sunk = crane(i.shape) || i.lifted ? 0 : sinkM;
  return m.compose(
    new Vector3(i.pos.x, i.base - sunk, i.pos.y),
    new Quaternion().setFromAxisAngle(up, -i.turn),
    crane(i.shape) ? new Vector3(H, H, H) : new Vector3(D, H + sunk, D),
  );
}

/** The structures among `features` as instanced meshes and lines, or nothing where there are
 * none; or those of `instances` (a tile's share of a place's, the tiled region's). */
export function buildStructures(
  features: readonly ContextFeature[],
  terrain: Pick<Terrain, 'grid' | 'groundAt'> & Partial<Terrain>,
  instances = structureInstances(features, terrain),
): StructureMeshes | undefined {
  if (!instances.length) return;
  const group = new Group();
  group.name = 'structures';
  const counts: Record<string, number> = {};
  const byShape = new Map<ShapeName, StructureInstance[]>();
  for (const i of instances) {
    const list = byShape.get(i.shape);
    if (list) list.push(i);
    else byShape.set(i.shape, [i]);
    counts[i.shape] = (counts[i.shape] ?? 0) + 1;
  }
  const m = new Matrix4();
  for (const [shape, list] of [...byShape].sort(([a], [b]) => a.localeCompare(b))) {
    const material = new MeshLambertMaterial({ vertexColors: true });
    const mesh = new InstancedMesh(shapeGeometry(shape), material, list.length);
    mesh.name = `structures ${shape}`;
    list.forEach((i, k) => mesh.setMatrixAt(k, instanceMatrix(i, m)));
    mesh.instanceMatrix.needsUpdate = true;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.computeBoundingSphere();
    group.add(mesh);
  }
  // The lines: guys to their anchors on the ground, and the lattices' braces.
  const guys: number[] = [];
  const braces: number[] = [],
    braceColours: number[] = [];
  const colour = new Color();
  const v = new Vector3();
  for (const i of instances) {
    const s = i.structure;
    for (const a of guyAnchors(i, s)) {
      // On a roof, anchored on the roof.
      const ground = i.lifted ? i.base : terrain.groundAt(a.x, a.y);
      for (const f of [1 / 3, 2 / 3, 0.95])
        guys.push(i.pos.x, i.base + f * s.heightM, i.pos.y, a.x, ground, a.y);
    }
    const legs = latticeLegs[i.shape];
    if (!legs || (i.shape === 'lookout' && s.build !== 'lattice')) continue;
    instanceMatrix(i, m);
    colour.setHex(i.shape === 'lookout' ? colours.wood : colours.lattice);
    const n = legs.foot.length;
    /** The corner `k` of the section at height `y` (unit), in the world. */
    const corner = (k: number, y: number) => {
      const t = y / legs.heightY,
        f = legs.foot[k % n]!,
        top = legs.top[k % n]!;
      return v
        .set(f.x + (top.x - f.x) * t, y, f.y + (top.y - f.y) * t)
        .applyMatrix4(m)
        .toArray();
    };
    const scaleY = s.heightM + (i.lifted ? 0 : sinkM);
    for (let k = 0; k < n; k++) {
      const width = (ends: Legs['foot']) => ends[(k + 1) % n]!.distanceTo(ends[k]!);
      const foot = width(legs.foot),
        top = width(legs.top);
      // A zig-zag up the face, each step about the face's width at its height.
      let y = 0,
        side = 0;
      for (let step = 0; step < maxBraceSteps && y < legs.heightY; step++) {
        const faceM = s.diameterM * (foot + ((top - foot) * y) / legs.heightY);
        const next = Math.min(
          legs.heightY,
          y + Math.max(faceM, (legs.heightY * scaleY) / maxBraceSteps) / scaleY,
        );
        braces.push(...corner(k + side, y), ...corner(k + 1 - side, next));
        braceColours.push(colour.r, colour.g, colour.b, colour.r, colour.g, colour.b);
        side = 1 - side;
        y = next;
      }
    }
  }
  counts.guys = guys.length / 6;
  counts.braces = braces.length / 6;
  counts.lifted = instances.filter((i) => i.lifted).length;
  if (guys.length) {
    const lines = new LineSegments(
      new BufferGeometry().setAttribute('position', new Float32BufferAttribute(guys, 3)),
      new LineBasicMaterial({ color: colours.guy }),
    );
    lines.name = 'structures guys';
    group.add(lines);
  }
  if (braces.length) {
    const lines = new LineSegments(
      new BufferGeometry()
        .setAttribute('position', new Float32BufferAttribute(braces, 3))
        .setAttribute('color', new Float32BufferAttribute(braceColours, 3)),
      new LineBasicMaterial({ vertexColors: true }),
    );
    lines.name = 'structures braces';
    group.add(lines);
  }
  return {
    group,
    counts,
    instances,
    dispose() {
      group.removeFromParent();
      group.traverse((o) => {
        const object = o as InstancedMesh | LineSegments;
        if (!object.geometry) return;
        object.geometry.dispose();
        (object.material as MeshLambertMaterial | LineBasicMaterial).dispose();
        if (object instanceof InstancedMesh) object.dispose();
      });
    },
  };
}

/** The indices of the closed rings that hold `p`, smallest index first. */
function ringIndex(rings: readonly (readonly Vec2[])[]) {
  if (!rings.length) return (): number[] => [];
  const index = new Flatbush(rings.length);
  for (const ring of rings) {
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const p of ring) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
    index.add(minX, minY, maxX, maxY);
  }
  index.finish();
  return (p: Vec2) =>
    index
      .search(p.x, p.y, p.x, p.y)
      .filter((i) => pointInPolygon(p, rings[i]!))
      .sort((a, b) => a - b);
}
