// Prototype (not for main): the stand-ins of the near detail's trees (dev/globe/clumps.ts).
import {
  BoxGeometry,
  Matrix4,
  Vector3,
  type BufferGeometry,
  type InstancedMesh,
  type Object3D,
} from 'three';
import { describe, expect, it } from 'vitest';
import { CLUMP_M, latticePoint, lowCrown, standInTrees } from '../../dev/globe/clumps';
import { standIns, treeBands } from '../../dev/globe/levels';
import { EXTENT, tileFrame, type TileFrame, type Unit } from '../../dev/globe/overture';
import { Packer } from '../../dev/globe/pack';
import { unpack } from '../../dev/globe/unpack';
import type { Vec2 } from '../../src/geo/vec2';
import { firstVisual, treeKits, type TreeKit } from '../../src/render/lighting';
import type { Tree } from '../../src/render/vegetation';
import { crownTwins } from '../../src/render3d/crowns';
import { buildVegetation, type TreeLook } from '../../src/render3d/vegetation';

const all = Object.fromEntries(treeKits.map(({ kit }) => [kit, 1])) as Record<TreeKit, number>;
const look: TreeLook = {
  weights: all,
  season: 'summer',
  colour: firstVisual.foliageColour,
  variation: firstVisual.colourVariation,
  castShadow: true,
  seasonal: true,
};
const frame = tileFrame({ z: 14, x: 8537, y: 5688 });
const offset = { x: 12.5, y: -7.25 };
const ground = (p: Vec2) => 200 + p.x * 0.05;

/** The trees as the trees stage of detail.ts draws them. */
function vegetation(trees: readonly Tree[]) {
  const made = buildVegetation(trees, ground, look);
  crownTwins(made.group, false).show(true);
  return made.group;
}
const tree = (x: number, y: number, more: Partial<Tree> = {}): Tree => ({
  pos: { x, y },
  heightM: 14 + ((x * 7 + y * 3) % 5),
  crownM: 6,
  leafType: (Math.round(x) + Math.round(y)) % 5 ? 'broadleaved' : 'needleleaved',
  source: 'wood',
  ...more,
});
/** A square wood with a tree every `step` metres, its corner at (x, y) of the detail's frame. */
function wood(x: number, y: number, sideM: number, step = 6, more: Partial<Tree> = {}) {
  const trees: Tree[] = [];
  for (let i = 0; i < sideM / step; i++)
    for (let j = 0; j < sideM / step; j++)
      trees.push(tree(x + i * step + (j % 3) * 0.7, y + j * step + (i % 4) * 0.6, more));
  return trees;
}
/** The unit of a point of the detail's frame. */
const unitOf = (at: TileFrame, p: Vec2, from = offset): Unit => [
  at.cx + (p.x + from.x) / at.mPerUnit,
  at.cy + (p.y + from.y) / at.mPerUnit,
];

interface Drawn {
  name: string;
  x: number;
  y: number;
  z: number;
  matrix: number[];
  colour: number[];
}
const meshesOf = (root: Object3D) => {
  const out: InstancedMesh[] = [];
  root.traverseVisible((o) => {
    if ((o as InstancedMesh).isInstancedMesh && (o as InstancedMesh).count)
      out.push(o as InstancedMesh);
  });
  return out;
};
const drawn = (root: Object3D, prefix = ''): Drawn[] =>
  meshesOf(root)
    .filter((mesh) => mesh.name.startsWith(prefix))
    .flatMap((mesh) =>
      Array.from({ length: mesh.count }, (_, i) => {
        const matrix = [...mesh.instanceMatrix.array.slice(i * 16, i * 16 + 16)];
        return {
          name: mesh.name,
          x: matrix[12]!,
          y: matrix[13]!,
          z: matrix[14]!,
          matrix,
          colour: [...mesh.instanceColor!.array.slice(i * 3, i * 3 + 3)],
        };
      }),
    );
const triangles = (geometry: BufferGeometry) =>
  (geometry.index?.count ?? geometry.getAttribute('position').count) / 3;
const key = ({ x, z }: Drawn) => `${x},${z}`;

describe('the bands of the tree chain', () => {
  it('follow each other from the camera out, without a gap', () => {
    const bands = standIns.tree.flatMap((step) => (step.metres ? [step.metres] : []));
    expect(bands).toEqual([treeBands['model-crown'], treeBands['low-crown'], treeBands.clump]);
    expect(bands[0]!.from).toBe(0);
    expect(bands.at(-1)!.to).toBe(Infinity);
    bands.slice(1).forEach((band, i) => expect(band.from).toBe(bands[i]!.to));
  });
});

describe('the low crown', () => {
  const kits = meshesOf(vegetation(wood(0, 0, 300))).map((mesh) => [mesh.name, mesh] as const);
  it('is made for every kit', () => expect(kits).toHaveLength(treeKits.length));
  it.each(kits)('has at most 40 triangles and the silhouette of %s', (_, mesh) => {
    const low = lowCrown(mesh.geometry);
    expect(triangles(low)).toBeLessThanOrEqual(40);
    low.computeBoundingBox();
    mesh.geometry.computeBoundingBox();
    const a = low.boundingBox!,
      b = mesh.geometry.boundingBox!;
    expect(a.max.y).toBeCloseTo(b.max.y, 5);
    expect(Math.abs(a.min.y)).toBeLessThan(0.01);
    // The width, averaged over the directions round the tree. A conifer's rim is ragged: its widest
    // boughs reach out past the low crown's.
    const width = (geometry: BufferGeometry) => {
      const p = new Vector3(),
        position = geometry.getAttribute('position');
      let sum = 0;
      for (let k = 0; k < 24; k++) {
        const c = Math.cos((k * Math.PI) / 24),
          s = Math.sin((k * Math.PI) / 24);
        let min = Infinity,
          max = -Infinity;
        for (let i = 0; i < position.count; i++) {
          p.fromBufferAttribute(position, i);
          min = Math.min(min, p.x * c + p.z * s);
          max = Math.max(max, p.x * c + p.z * s);
        }
        sum += (max - min) / 24;
      }
      return sum;
    };
    expect(width(low) / width(mesh.geometry)).toBeGreaterThan(0.85);
    expect(width(low) / width(mesh.geometry)).toBeLessThan(1.1);
    // Its faces look outwards. The palm is light enough to stay itself.
    if (low === mesh.geometry) return;
    const position = low.getAttribute('position'),
      normal = low.getAttribute('normal');
    for (let i = 0; i < position.count; i++) {
      const across = position.getX(i) * normal.getX(i) + position.getZ(i) * normal.getZ(i);
      if (Math.hypot(position.getX(i), position.getZ(i)) > 0.01) expect(across).toBeGreaterThan(0);
    }
  });
});

describe('a tree at each level', () => {
  const trees = wood(-200, -200, 400);
  const group = vegetation(trees);
  const model = drawn(group);
  const from = (metres: number) =>
    standInTrees(group, { frame, offset }, unitOf(frame, { x: metres, y: 0 }));

  it('stands in the same place at the same size in the same colour', () => {
    const near = from(0),
      far = from(550);
    expect(near.counts).toEqual({ 'model-crown': trees.length, 'low-crown': 0, clump: 0 });
    expect(far.counts).toEqual({ 'model-crown': 0, 'low-crown': trees.length, clump: 0 });
    // To the bit: the style pass takes a tree's green from a hash of where its instance stands.
    const strip = (list: Drawn[]) =>
      new Map(list.map((one) => [key(one), { matrix: one.matrix, colour: one.colour }]));
    expect(strip(drawn(near.group))).toEqual(strip(model));
    expect(strip(drawn(far.group))).toEqual(strip(model));
    expect(drawn(far.group).every((one) => one.name.startsWith('low-'))).toBe(true);
  });

  it('is in one level only, by its distance from the target', () => {
    const { group: split } = from(300);
    const seen = drawn(split);
    expect(seen.map(key).sort()).toEqual(model.map(key).sort());
    for (const one of seen) {
      const metres = Math.hypot(one.x - 300, one.z);
      expect(one.name.startsWith('low-')).toBe(metres >= treeBands['low-crown'].from);
    }
  });

  it('draws the low crowns with the materials of the model crowns', () => {
    const of = (root: Object3D, prefix: string) =>
      new Set(meshesOf(root).flatMap((m) => (m.name.startsWith(prefix) ? [m.material] : [])));
    const own = of(group, '');
    for (const material of of(from(550).group, '')) expect(own).toContain(material);
    for (const material of of(from(3000).group, '')) expect(own).toContain(material);
  });

  it('leaves the trees it was given as they were', () => {
    from(300);
    expect(drawn(group)).toEqual(model);
  });
});

describe('clumps', () => {
  const side = 420;
  const trees = wood(-side / 2, -side / 2, side);
  const group = vegetation(trees);
  const far = (metres = 5000) =>
    standInTrees(group, { frame, offset }, unitOf(frame, { x: metres, y: 0 }));

  it('stand for a wood, about one to a lattice cell, where its trees stand', () => {
    const { group: made, counts } = far();
    const clumps = drawn(made, 'clumps-');
    expect(clumps).toHaveLength(counts.clump);
    const cells = (side / CLUMP_M) ** 2;
    expect(counts.clump).toBeGreaterThan(cells * 0.8);
    expect(counts.clump).toBeLessThan(cells * 1.4);
    expect(counts['low-crown']).toBeLessThan(trees.length * 0.02);
    for (const mesh of meshesOf(made)) expect(triangles(mesh.geometry)).toBeLessThanOrEqual(40);
    const heights = trees.map((t) => t.heightM);
    for (const { x, y, z, matrix } of clumps) {
      expect(Math.max(Math.abs(x), Math.abs(z))).toBeLessThan(side / 2 + 3);
      expect(y).toBeCloseTo(ground({ x, y: z }), 1);
      expect(matrix[5]).toBeGreaterThanOrEqual(Math.min(...heights));
      expect(matrix[5]).toBeLessThanOrEqual(Math.max(...heights));
    }
    // Together they close the canopy.
    const area = clumps.reduce(
      (sum, { matrix: m }) =>
        sum + Math.PI * Math.hypot(m[0]!, m[1]!, m[2]!) * Math.hypot(m[8]!, m[9]!, m[10]!),
      0,
    );
    expect(area / side ** 2).toBeGreaterThan(0.9);
    expect(area / side ** 2).toBeLessThan(1.8);
  });

  it('are the same from wherever they are seen', () => {
    const one = new Map(drawn(far(1000).group, 'clumps-').map((c) => [key(c), c]));
    const two = new Map(drawn(far(5000).group, 'clumps-').map((c) => [key(c), c]));
    expect(one.size).toBeGreaterThan(20);
    expect(one.size).toBeLessThan(two.size);
    for (const [at, clump] of one) expect(two.get(at)).toEqual(clump);
  });

  it('leave plants under 2.5 m out, only there', () => {
    const vines = vegetation(wood(0, 0, 60, 2, { heightM: 1.6, crownM: 0.9 }));
    const at = (x: number) => standInTrees(vines, { frame, offset }, unitOf(frame, { x, y: 0 }));
    expect(at(5000).counts).toEqual({ 'model-crown': 0, 'low-crown': 0, clump: 0 });
    expect(at(600).counts['low-crown']).toBe(900);
  });

  it('are for stands: a lone tree stays itself', () => {
    const lone = vegetation([tree(0, 0), tree(200, 40), tree(320, 90)]);
    const { counts } = standInTrees(lone, { frame, offset }, unitOf(frame, { x: 5000, y: 0 }));
    expect(counts).toEqual({ 'model-crown': 0, 'low-crown': 3, clump: 0 });
  });
});

describe('the lattice', () => {
  const [ux, uy] = [8538 * EXTENT, 5689 * EXTENT];

  it('is the same whichever tile a point is read from', () => {
    const beside = [
      tileFrame({ z: 14, x: 8537, y: 5688 }),
      tileFrame({ z: 14, x: 8538, y: 5688 }),
      tileFrame({ z: 14, x: 8537, y: 5689 }),
    ];
    for (let i = 0; i < 400; i++) {
      const unit: Unit = [ux + ((i * 37) % 200) - 100, uy + ((i * 91) % 220) - 110];
      const [first, ...rest] = beside.map((at) =>
        latticePoint(
          ...unitOf(at, {
            x: (unit[0] - at.cx) * at.mPerUnit - offset.x,
            y: (unit[1] - at.cy) * at.mPerUnit - offset.y,
          }),
        ),
      );
      for (const other of rest) expect(other).toEqual(first);
    }
  });

  it('gathers a wood across a tile edge at the same points from both sides', () => {
    // One wood over the edge, each tile holding its own part, in its own frame.
    const west = tileFrame({ z: 14, x: 8537, y: 5688 }),
      east = tileFrame({ z: 14, x: 8538, y: 5688 });
    const pointsOf = (at: TileFrame, from: Vec2) => {
      const points = new Map<string, Unit>();
      for (let x = ux - 300; x < ux + 300; x += 13)
        for (let y = west.cy - 300; y < west.cy + 300; y += 13) {
          if (Math.floor(x / EXTENT) !== at.tile.x) continue;
          const local = {
            x: (x - at.cx) * at.mPerUnit - from.x,
            y: (y - at.cy) * at.mPerUnit - from.y,
          };
          const point = latticePoint(...unitOf(at, local, from));
          points.set(point.key, [point.ux, point.uy]);
        }
      return points;
    };
    const a = pointsOf(west, { x: 3, y: 4 }),
      b = pointsOf(east, { x: -20, y: 9 });
    const shared = [...a.keys()].filter((k) => b.has(k));
    // The cells on the edge are gathered from both sides, at one point.
    expect(shared.length).toBeGreaterThan(5);
    for (const k of shared) expect(a.get(k)).toEqual(b.get(k));
    for (const k of shared) expect(Math.abs(a.get(k)![0] - ux)).toBeLessThan(120);
  });

  it('has its points about 28 m apart at any latitude, jittered', () => {
    for (const y of [2000, 5688, 8192, 11000]) {
      const at = tileFrame({ z: 14, x: 8537, y });
      const found = new Set<string>();
      const span = 560 / at.mPerUnit,
        step = span / 200;
      for (let i = 0; i < 200; i++)
        for (let j = 0; j < 200; j++)
          found.add(latticePoint(at.cx + i * step, at.cy + j * step).key);
      expect(Math.sqrt(560 ** 2 / found.size)).toBeGreaterThan(24);
      expect(Math.sqrt(560 ** 2 / found.size)).toBeLessThan(30);
    }
  });
});

describe('packing', () => {
  it('takes the stand-ins as they are, in no new shader', () => {
    const group = vegetation(wood(-300, -300, 600));
    const target = unitOf(frame, { x: 1000, y: 0 });
    const packed = (root: Object3D) => {
      const packer = new Packer();
      packer.add('trees', root, undefined, 'tree');
      return packer.done().layer;
    };
    const before = packed(group),
      after = packed(standInTrees(group, { frame, offset }, target).group);
    const programs = (layer: typeof before) => new Set(layer.materials.map((m) => m.hook?.key));
    for (const program of programs(after)) expect(programs(before)).toContain(program);
    expect(after.sizes.trees!.skipped).toBe(0);
    expect(after.sizes.trees!.triangles).toBeLessThan(before.sizes.trees!.triangles / 15);
  });

  it('comes to the same after the trees were packed and unpacked', () => {
    // So the main thread can do it too, from the trees as the worker sent them.
    const trees = wood(-300, -300, 600);
    const target = unitOf(frame, { x: 1000, y: 0 });
    const packer = new Packer();
    packer.add('trees', vegetation(trees), undefined, 'tree');
    const there = unpack(packer.done().layer).layers.get('trees')!;
    const one = standInTrees(vegetation(trees), { frame, offset }, target),
      two = standInTrees(there, { frame, offset }, target);
    expect(one.counts.clump).toBeGreaterThan(50);
    expect(two.counts).toEqual(one.counts);
    expect(drawn(two.group)).toEqual(drawn(one.group));
  });

  it('knows its trees by name, not by what else is in the group', () => {
    const group = vegetation([tree(0, 0)]);
    const other = meshesOf(group)[0]!.clone();
    other.name = 'other';
    other.geometry = new BoxGeometry();
    other.setMatrixAt(0, new Matrix4());
    group.add(other);
    const { counts } = standInTrees(group, { frame, offset }, unitOf(frame, { x: 0, y: 0 }));
    expect(counts['model-crown']).toBe(1);
  });
});
