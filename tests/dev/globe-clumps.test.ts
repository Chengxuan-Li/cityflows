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
  extentOf,
  lowCrown,
  standInTrees,
  type Eye,
  type Extent,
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

/** A camera on the ground at a point of the detail's frame. */
const eyeAt = (p: Vec2, heightM = 0, at = frame): Eye => {
  const [ux, uy] = unitOf(at, p);
  return { ux, uy, heightM };
};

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
    standInTrees(group, { frame, offset }, eyeAt({ x: metres, y: 0 }));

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

  it('is in one level only, by its distance from the camera', () => {
    const { group: split } = from(300);
    const seen = drawn(split);
    expect(seen.map(key).sort()).toEqual(model.map(key).sort());
    for (const one of seen) {
      const metres = Math.hypot(one.x - 300, one.z);
      expect(one.name.startsWith('low-')).toBe(metres >= treeBands['low-crown'].from);
    }
  });

  it('goes by how high up the camera is too', () => {
    const at = (heightM: number) =>
      standInTrees(group, { frame, offset }, eyeAt({ x: 0, y: 0 }, heightM)).counts;
    expect(at(0)['model-crown']).toBe(trees.length);
    expect(at(600)).toMatchObject({ 'model-crown': 0, 'low-crown': trees.length });
    // A wood seen from 3 km is in one band from end to end.
    expect(at(3000)).toMatchObject({ 'model-crown': 0 });
    expect(at(3000)['low-crown']).toBeLessThan(trees.length * 0.02);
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
    // Also what was taken out of the group in the meantime.
    split.remove(made[0]!);
    dispose();
    for (const thing of gone) expect(given).not.toContain(thing);
    for (const mesh of made) {
      expect(gone).toContain(mesh);
      if (mesh.name.startsWith('low-') && !given.has(mesh.geometry))
        expect(gone).toContain(mesh.geometry);
    }
  });
});

describe('a camera that moves to and fro', () => {
  const trees = wood(-150, -150, 300);
  const group = vegetation(trees);
  const at = (metres: number, before?: TreeChoice) =>
    standInTrees(group, { frame, offset }, eyeAt({ x: metres, y: 0 }), before);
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

  it('changes a tree once the camera is the margin past the edge, either way', () => {
    const edge = treeBands['model-crown'].to;
    const one = vegetation([tree(0, 0)]);
    const step = (metres: number, before?: TreeChoice) =>
      standInTrees(one, { frame, offset }, eyeAt({ x: metres, y: 0 }), before);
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
    const other = standInTrees(vegetation([tree(0, 0)]), { frame, offset }, eyeAt(offset));
    expect(at(300, other.choice).counts).toEqual(at(300).counts);
  });
});

describe('clumps', () => {
  const side = 420;
  const trees = wood(-side / 2, -side / 2, side);
  const group = vegetation(trees);
  const far = (metres = 5000) => standInTrees(group, { frame, offset }, eyeAt({ x: metres, y: 0 }));

  it('stand for a wood, about one to a lattice cell, where its trees stand', () => {
    const { group: made, counts } = far();
    const clumps = drawn(made, 'clumps-');
    expect(clumps).toHaveLength(counts.clump);
    const cells = (side / CLUMP_M) ** 2;
    expect(counts.clump).toBeGreaterThan(cells * 0.8);
    expect(counts.clump).toBeLessThan(cells * 1.4);
    expect(counts['low-crown']).toBeLessThan(trees.length * 0.02);
    for (const mesh of meshesOf(made))
      expect(triangles(mesh.geometry)).toBeLessThanOrEqual(
        mesh.name.startsWith('clumps-') ? 12 : 40,
      );
    const heights = trees.map((t) => t.heightM);
    for (const { x, y, z, matrix } of clumps) {
      expect(Math.max(Math.abs(x), Math.abs(z))).toBeLessThan(side / 2 + 6);
      expect(Math.abs(y - ground({ x, y: z }))).toBeLessThan(0.2);
      expect(matrix[5]).toBeGreaterThanOrEqual(Math.min(...heights) * 0.85);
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

  it('stand upright on a hillside, each on the ground under it', () => {
    // Steep, as the terraced hills at Burkheim are.
    const hill = (p: Vec2) => 200 + p.x * 0.3 - p.y * 0.5;
    const { group: made } = standInTrees(
      vegetation(trees, all, hill),
      { frame, offset },
      eyeAt({ x: 5000, y: 0 }),
    );
    const { geometry } = meshesOf(made).find((mesh) => mesh.name.startsWith('clumps-'))!;
    geometry.computeBoundingBox();
    const { min, max } = geometry.boundingBox!;
    const foot = min.y,
      out = max.x;
    expect(drawn(made, 'clumps-').length).toBeGreaterThan(300);
    for (const { x, y, z, matrix: m } of drawn(made, 'clumps-')) {
      // The leaves' shader takes a crown's lighting from its upright axis, and three its normals from
      // axes at right angles.
      expect([m[1], m[4], m[6], m[9]]).toEqual([0, 0, 0, 0]);
      expect(m[0]! * m[8]! + m[2]! * m[10]!).toBeCloseTo(0, 3);
      expect(Math.abs(y - hill({ x, y: z }))).toBeLessThan(1);
      // No bare step shows: the corners of its foot are in the ground.
      for (let k = 0; k < 4; k++) {
        const c = out * Math.cos((k * Math.PI) / 2),
          s = out * Math.sin((k * Math.PI) / 2);
        const rim = { x: x + m[0]! * c + m[8]! * s, y: z + m[2]! * c + m[10]! * s };
        expect(y + foot * m[5]!).toBeLessThan(hill(rim) + 0.5);
      }
    }
  });

  it('are no lumps: each stands for a few trees, as wide as those together and in their mean colour', () => {
    const { group: made, counts, gathered } = far();
    expect(gathered / counts.clump).toBeLessThan(6);
    // Crowns of 3 m radius.
    for (const { matrix: m } of drawn(made, 'clumps-'))
      expect(Math.hypot(m[0]!, m[2]!)).toBeLessThan(3 * 6);
    const sum = (list: Drawn[], of: (one: Drawn) => number) =>
      list.reduce((all, one) => all + of(one), 0);
    const area = ({ matrix: m }: Drawn) => Math.hypot(m[0]!, m[2]!) ** 2;
    const clumps = drawn(made, 'clumps-'),
      singles = drawn(made, 'low-');
    for (const k of [0, 1, 2]) {
      const mean = (list: Drawn[]) =>
        sum(list, (one) => area(one) * one.colour[k]!) / sum(list, area);
      expect(mean(clumps) / mean(drawn(group))).toBeCloseTo(1, 1);
    }
    expect(clumps.length + singles.length).toBeGreaterThan(trees.length / 6);
  });

  it('are the same from wherever they are seen', () => {
    const one = new Map(
      drawn(far(treeBands.clump.from + 100).group, 'clumps-').map((c) => [key(c), c]),
    );
    const two = new Map(drawn(far(5000).group, 'clumps-').map((c) => [key(c), c]));
    expect(one.size).toBeGreaterThan(20);
    expect(one.size).toBeLessThan(two.size);
    for (const [at, clump] of one) expect(two.get(at)).toEqual(clump);
  });

  it('leave plants under 2.5 m as low crowns, which cast no shadow past the model crowns', () => {
    const low = wood(0, 0, 60, 2, { heightM: 1.6, crownM: 0.9 });
    const vines = vegetation([...low, ...trees]);
    const places = drawn(vines);
    for (const metres of [5000, 600]) {
      const {
        group: made,
        counts,
        gathered,
      } = standInTrees(vines, { frame, offset }, eyeAt({ x: metres, y: 0 }));
      const plants = meshesOf(made).filter((mesh) => mesh.name.startsWith('plants-'));
      expect(drawn(made, 'plants-')).toHaveLength(low.length);
      for (const mesh of plants) expect(mesh.castShadow).toBe(false);
      const others = meshesOf(made).filter((mesh) => !plants.includes(mesh));
      for (const mesh of others) expect(mesh.castShadow).toBe(true);
      // Nothing goes without a stand-in.
      expect(counts['model-crown'] + counts['low-crown'] + gathered).toBe(places.length);
    }
    const { group: near, counts } = standInTrees(vines, { frame, offset }, eyeAt({ x: 0, y: 0 }));
    expect(counts['model-crown']).toBe(places.length);
    for (const mesh of meshesOf(near)) expect(mesh.castShadow).toBe(true);
  });

  it.each(['temperate', 'mediterranean', 'tropical', 'arid'] as const)(
    "have painted leaves, not the palm's plain ones, in a %s wood",
    (mix) => {
      const mixed = vegetation(trees, speciesMixes[mix]);
      const names = meshesOf(mixed).map((mesh) => mesh.name);
      expect(names.includes('tree-palm')).toBe(mix !== 'temperate');
      const { group: made } = standInTrees(mixed, { frame, offset }, eyeAt({ x: 5000, y: 0 }));
      const broad = meshesOf(made).find((mesh) => mesh.name === 'clumps-broad')!;
      const like = meshesOf(mixed).filter((mesh) => mesh.material === broad.material);
      expect(like.map((mesh) => mesh.name)).toEqual([expect.stringMatching(/^crowns-/)]);
    },
  );

  it('are for stands: a lone tree stays itself', () => {
    const lone = vegetation([tree(0, 0), tree(200, 40), tree(320, 90)]);
    const { counts } = standInTrees(lone, { frame, offset }, eyeAt({ x: 5000, y: 0 }));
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

  /** A wood 1.2 km long and 480 m wide over the edge between two units, each of which gathers the
   * trees on its own ground, and how many clumps there are and how much ground they cover, in belts of
   * 112 m along it: `at` metres from the edge, to the east or the south. */
  const overEdge = (
    [one, two]: readonly [TileFrame, TileFrame],
    [ownOne, ownTwo]: readonly [Extent, Extent],
    share: boolean,
  ) => {
    const east = ownTwo.minX === ownOne.maxX;
    const { mPerUnit } = one;
    const edge = east ? ownOne.maxX : ownOne.maxY,
      along = east ? (ownOne.minY + ownOne.maxY) / 2 : (ownOne.minX + ownOne.maxX) / 2;
    const inside = (e: Extent, [x, y]: Unit) =>
      x >= e.minX && x < e.maxX && y >= e.minY && y < e.maxY;
    const spots: Unit[] = [];
    for (let across = -240; across < 240; across += 6)
      for (let far = -600; far < 600; far += 6) {
        const a = edge + (across + ((far / 6) % 3)) / mPerUnit,
          b = along + (far + ((across / 6) % 4) * 0.7) / mPerUnit;
        spots.push(east ? [a, b] : [b, a]);
      }
    const eye = { ux: edge, uy: along, heightM: 5000 };
    const units = [
      { at: one, own: ownOne, from: { x: 3, y: 4 } },
      { at: two, own: ownTwo, from: { x: -20, y: 9 } },
    ].map(({ at, own, from }) => {
      const trees = spots
        .filter((spot) => inside(own, spot))
        .map(([x, y]) =>
          tree((x - at.cx) * at.mPerUnit - from.x, (y - at.cy) * at.mPerUnit - from.y, {
            heightM: 15,
            leafType: 'broadleaved',
          }),
        );
      const made = standInTrees(
        vegetation(trees),
        { frame: at, offset: from, ...(share && { own }) },
        eye,
      );
      const clumps = drawn(made.group, 'clumps-').map(({ x, z, matrix: m }) => {
        const [ux, uy] = unitOf(at, { x, y: z }, from);
        return {
          across: ((east ? ux : uy) - edge) * mPerUnit,
          area: Math.PI * Math.hypot(m[0]!, m[2]!) * Math.hypot(m[8]!, m[10]!),
        };
      });
      expect(made.counts['low-crown']).toBeLessThan(trees.length * 0.02);
      return { points: made.choice.clumps, clumps };
    });
    const belt = (at: number) => {
      const found = units
        .flatMap(({ clumps }) => clumps)
        .filter(({ across }) => Math.abs(across - at) < 2 * CLUMP_M);
      return {
        count: found.length,
        cover: found.reduce((sum, { area }) => sum + area, 0) / (4 * CLUMP_M * 1200),
      };
    };
    const twice = [...units[0]!.points].filter((point) => units[1]!.points.has(point)).length;
    const inner = [-168, 168].map(belt);
    const mean = (key: 'count' | 'cover') => inner.reduce((sum, one) => sum + one[key] / 2, 0);
    return { twice, edge: belt(0), inside: { count: mean('count'), cover: mean('cover') } };
  };
  const home = tileFrame({ z: 14, x: 8537, y: 5688 });
  const eastern = tileFrame({ z: 14, x: 8538, y: 5688 }),
    southern = tileFrame({ z: 14, x: 8537, y: 5689 });
  const pairs = [
    ['two tiles, east', [home, eastern], [extentOf(home), extentOf(eastern)]],
    ['two tiles, south', [home, southern], [extentOf(home), extentOf(southern)]],
    ['two quarters', [home, home], [extentOf(home, 0, 4), extentOf(home, 1, 4)]],
    ['a tile and a quarter', [home, eastern], [extentOf(home), extentOf(eastern, 0, 4)]],
  ] as const;

  it.each(pairs)(
    'gives a wood over the edge of %s as many clumps there as inside',
    (_, at, own) => {
      const { twice, edge, inside } = overEdge(at, own, true);
      // No point of the lattice is gathered to from both sides.
      expect(twice).toBe(0);
      expect(Math.abs(edge.count / inside.count - 1)).toBeLessThan(0.15);
      expect(Math.abs(edge.cover / inside.cover - 1)).toBeLessThan(0.15);
    },
  );

  it('would have two clumps for each cell on the edge if units did not know their ground', () => {
    const { twice, edge, inside } = overEdge(...([pairs[0][1], pairs[0][2]] as const), false);
    expect(twice).toBeGreaterThan(30);
    expect(edge.count / inside.count).toBeGreaterThan(1.05);
  });

  it('has its points about 12 m apart at any latitude, jittered', () => {
    for (const y of [2000, 5688, 8192, 11000]) {
      const at = tileFrame({ z: 14, x: 8537, y });
      const found = new Set<string>();
      const span = 240 / at.mPerUnit,
        step = span / 200;
      for (let i = 0; i < 200; i++)
        for (let j = 0; j < 200; j++)
          found.add(latticePoint(at.cx + i * step, at.cy + j * step).key);
      expect(Math.sqrt(240 ** 2 / found.size)).toBeGreaterThan(10.5);
      expect(Math.sqrt(240 ** 2 / found.size)).toBeLessThan(13);
    }
  });
});

describe('packing', () => {
  it('takes the stand-ins as they are, in no new shader', () => {
    const group = vegetation(wood(-300, -300, 600));
    const target = eyeAt({ x: treeBands.clump.from + 500, y: 0 });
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
    const target = eyeAt({ x: treeBands.clump.from + 500, y: 0 });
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
    const at = (x: number) => standInTrees(there, { frame, offset }, eyeAt({ x, y: 0 }));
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
    const { counts } = standInTrees(group, { frame, offset }, eyeAt({ x: 0, y: 0 }));
    expect(counts['model-crown']).toBe(1);
  });
});
