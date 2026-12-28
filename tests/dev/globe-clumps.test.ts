// Prototype (not for main): the stand-ins of the near detail's trees (dev/globe/clumps.ts).
import {
  BoxGeometry,
  Matrix4,
  Vector3,
  type BufferAttribute,
  type BufferGeometry,
  type InstancedMesh,
  type Material,
  type Object3D,
} from 'three';
import { describe, expect, it } from 'vitest';
import {
  CLUMP_M,
  latticePoint,
  lowCrown,
  standInTrees,
  type TreeChoice,
  type TreeStandIns,
} from '../../dev/globe/clumps';
import { TREE_MARGIN_M, standIns, treeBands } from '../../dev/globe/levels';
import { EXTENT, tileFrame, type TileFrame, type Unit } from '../../dev/globe/overture';
import { Packer } from '../../dev/globe/pack';
import { unpack } from '../../dev/globe/unpack';
import type { Vec2 } from '../../src/geo/vec2';
import { firstVisual, speciesMixes, treeKits, type TreeKit } from '../../src/render/lighting';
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
function vegetation(trees: readonly Tree[], weights = all, on = ground) {
  const made = buildVegetation(trees, on, { ...look, weights });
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

  it('counts from the camera too, where it is nearer than its target', () => {
    const target = unitOf(frame, { x: 2000, y: 0 });
    const [ux, uy] = unitOf(frame, { x: 0, y: 0 });
    const at = (heightM: number) =>
      standInTrees(group, { frame, offset }, target, undefined, { ux, uy, heightM }).counts;
    expect(standInTrees(group, { frame, offset }, target).counts['model-crown']).toBe(0);
    expect(at(0)['model-crown']).toBe(trees.length);
    // Its height counts: from high above nothing is near.
    expect(at(600)).toMatchObject({ 'model-crown': 0, 'low-crown': trees.length });
  });

  it('draws the low crowns with the materials of the model crowns', () => {
    const of = (root: Object3D, prefix: string) =>
      new Set(meshesOf(root).flatMap((m) => (m.name.startsWith(prefix) ? [m.material] : [])));
    const own = of(group, '');
    for (const material of of(from(550).group, '')) expect(own).toContain(material);
    for (const material of of(from(3000).group, '')) expect(own).toContain(material);
  });

  it('leaves the trees it was given as they were', () => {
    from(300).dispose();
    expect(drawn(group)).toEqual(model);
  });

  it('lets go of what it made, and of nothing it was given', () => {
    const { group: split, dispose } = from(300);
    const given = new Set<object>(
      meshesOf(group).flatMap((mesh) => [mesh, mesh.geometry, mesh.material as Material]),
    );
    const gone = new Set<object>();
    for (const mesh of [...meshesOf(group), ...meshesOf(split)])
      for (const thing of [mesh, mesh.geometry, mesh.material as Material])
        (thing as BufferGeometry).addEventListener('dispose', () => gone.add(thing));
    const made = meshesOf(split);
    dispose();
    for (const thing of gone) expect(given).not.toContain(thing);
    for (const mesh of made) {
      expect(gone).toContain(mesh);
      if (mesh.name.startsWith('low-') && !given.has(mesh.geometry))
        expect(gone).toContain(mesh.geometry);
    }
  });
});

describe('a target that moves to and fro', () => {
  const trees = wood(-150, -150, 300);
  const group = vegetation(trees);
  const at = (metres: number, before?: TreeChoice) =>
    standInTrees(group, { frame, offset }, unitOf(frame, { x: metres, y: 0 }), before);
  const names = (made: TreeStandIns) =>
    new Map(drawn(made.group).map((one) => [key(one), one.name]));

  it.each([
    ['model crown', treeBands['model-crown'].to],
    ['clump', treeBands.clump.from],
  ])('does not flip the choice at the edge of the %s', (_, edge) => {
    const swing = TREE_MARGIN_M * 0.45;
    const first = at(edge);
    // Without what was chosen before, the same swing does flip some.
    expect(names(at(edge + swing))).not.toEqual(names(at(edge - swing)));
    let before = first.choice;
    for (const metres of [edge + swing, edge - swing, edge + swing, edge - swing]) {
      const next = at(metres, before);
      expect(names(next)).toEqual(names(first));
      expect(next.counts).toEqual(first.counts);
      before = next.choice;
    }
  });

  it('changes a tree once the target is the margin past the edge, either way', () => {
    const edge = treeBands['model-crown'].to;
    const one = vegetation([tree(0, 0)]);
    const step = (metres: number, before?: TreeChoice) =>
      standInTrees(one, { frame, offset }, unitOf(frame, { x: metres, y: 0 }), before);
    const near = step(edge - 1),
      low = step(edge + 1);
    expect(near.counts['model-crown']).toBe(1);
    expect(low.counts['low-crown']).toBe(1);
    expect(step(edge + TREE_MARGIN_M - 1, near.choice).counts['model-crown']).toBe(1);
    expect(step(edge + TREE_MARGIN_M + 1, near.choice).counts['low-crown']).toBe(1);
    expect(step(edge - TREE_MARGIN_M + 1, low.choice).counts['low-crown']).toBe(1);
    expect(step(edge - TREE_MARGIN_M - 1, low.choice).counts['model-crown']).toBe(1);
  });

  it('starts afresh when the choice was for other trees', () => {
    const other = standInTrees(vegetation([tree(0, 0)]), { frame, offset }, unitOf(frame, offset));
    expect(at(300, other.choice).counts).toEqual(at(300).counts);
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

  it('lean with a hillside, so that no bare steps show between them', () => {
    // Steep, as the terraced hills at Burkheim are.
    const hill = (p: Vec2) => 200 + p.x * 0.3 - p.y * 0.5;
    const { group: made } = standInTrees(
      vegetation(trees, all, hill),
      { frame, offset },
      unitOf(frame, { x: 5000, y: 0 }),
    );
    const clumps = drawn(made, 'clumps-');
    expect(clumps.length).toBeGreaterThan(100);
    // The foot of each, at its edge either way: as far over the ground as in its middle.
    let most = 0;
    for (const { matrix: m } of clumps)
      for (const [x, z] of [
        [0.7, 0],
        [-0.7, 0],
        [0, 0.7],
        [0, -0.7],
      ] as const) {
        const at = {
          x: m[0]! * x + m[8]! * z + m[12]!,
          y: m[2]! * x + m[10]! * z + m[14]!,
        };
        most = Math.max(most, Math.abs(m[1]! * x + m[9]! * z + m[13]! - hill(at)));
      }
    expect(most).toBeLessThan(1.5);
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

  it.each(['temperate', 'mediterranean', 'tropical', 'arid'] as const)(
    "have painted leaves, not the palm's plain ones, in a %s wood",
    (mix) => {
      const mixed = vegetation(trees, speciesMixes[mix]);
      const names = meshesOf(mixed).map((mesh) => mesh.name);
      expect(names.includes('tree-palm')).toBe(mix !== 'temperate');
      const { group: made } = standInTrees(
        mixed,
        { frame, offset },
        unitOf(frame, { x: 5000, y: 0 }),
      );
      const broad = meshesOf(made).find((mesh) => mesh.name === 'clumps-broad')!;
      const like = meshesOf(mixed).filter((mesh) => mesh.material === broad.material);
      expect(like.map((mesh) => mesh.name)).toEqual([expect.stringMatching(/^crowns-/)]);
    },
  );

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

  it.each([
    ['east', { z: 14, x: 8538, y: 5688 }],
    ['south', { z: 14, x: 8537, y: 5689 }],
  ])('gathers a wood over the edge to the %s at the same points from both sides', (_, tile) => {
    const home = tileFrame({ z: 14, x: 8537, y: 5688 }),
      beside = tileFrame(tile);
    // The middle of the edge between the two, and a wood over it, in units.
    const middle: Unit = [(home.cx + beside.cx) / 2, (home.cy + beside.cy) / 2];
    const spots: Unit[] = [];
    for (let i = -25; i < 25; i++)
      for (let j = -25; j < 25; j++)
        spots.push([middle[0] + i * 15 + (j % 3), middle[1] + j * 15 + (i % 4)]);
    /** A tile's stand-ins for some of the trees, its detail's frame `from` off the tile's own; the
     * clumps' places in units. */
    const seen = (at: TileFrame, from: Vec2, own: readonly Unit[]) => {
      const trees = own.map(([x, y]) =>
        tree((x - at.cx) * at.mPerUnit - from.x, (y - at.cy) * at.mPerUnit - from.y, {
          heightM: 15,
          leafType: 'broadleaved',
        }),
      );
      const made = standInTrees(vegetation(trees), { frame: at, offset: from }, [
        middle[0] + 9000,
        middle[1] + 9000,
      ]);
      const places = drawn(made.group, 'clumps-').map((c) => unitOf(at, { x: c.x, y: c.z }, from));
      return { points: made.choice.clumps, places };
    };
    const holds = (at: TileFrame) => (spot: Unit) =>
      Math.floor(spot[0] / EXTENT) === at.tile.x && Math.floor(spot[1] / EXTENT) === at.tile.y;
    const a = seen(home, { x: 3, y: 4 }, spots.filter(holds(home))),
      b = seen(beside, { x: -20, y: 9 }, spots.filter(holds(beside)));
    // The cells on the edge are gathered from both sides.
    expect([...a.points].filter((point) => b.points.has(point)).length).toBeGreaterThan(5);
    // The neighbour's trees come to the same clumps when this tile gathers them.
    const asHome = seen(home, { x: 3, y: 4 }, spots.filter(holds(beside)));
    expect(asHome.points).toEqual(b.points);
    expect(asHome.places).toHaveLength(b.places.length);
    expect(b.places.length).toBeGreaterThan(20);
    // In no set order: a kit, and so a tree's mesh, goes by its place in the detail's frame.
    for (const [x, y] of b.places) {
      const apart = asHome.places.map((place) => Math.hypot(place[0] - x, place[1] - y));
      expect(Math.min(...apart)).toBeLessThan(0.05);
    }
    // The whole wood's points are the two sides' together.
    expect(seen(home, { x: 3, y: 4 }, spots).points).toEqual(new Set([...a.points, ...b.points]));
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

  it('can be made again once the arrays went to the GPU', () => {
    const packer = new Packer();
    packer.add('trees', vegetation(wood(-100, -100, 200)), undefined, 'tree');
    const there = unpack(packer.done().layer).layers.get('trees')!;
    const at = (x: number) => standInTrees(there, { frame, offset }, unitOf(frame, { x, y: 0 }));
    const near = at(0);
    expect(near.counts['low-crown']).toBe(0);
    // As three does after an upload. The instances' own arrays are the caller's to keep.
    for (const { geometry } of meshesOf(there))
      for (const attribute of [...Object.values(geometry.attributes), geometry.index])
        (attribute as BufferAttribute | null)?.onUploadCallback();
    expect(meshesOf(there)[0]!.geometry.getAttribute('position').array).toHaveLength(0);
    const far = at(550);
    expect(far.counts['low-crown']).toBe(near.counts['model-crown']);
    for (const { geometry } of meshesOf(far.group)) {
      if (geometry.getAttribute('position').array.length === 0) continue; // The palm, as it is.
      geometry.computeBoundingBox();
      expect(geometry.boundingBox!.max.y).toBeGreaterThan(0.9);
    }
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
