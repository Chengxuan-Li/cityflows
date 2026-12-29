// Prototype (not for main): which object each stretch of a mesh was made from (dev/globe/ids.ts),
// from the generators through packing and unpacking to a ray that hits a mesh.
import { describe, expect, it } from 'vitest';
import { Mesh, Raycaster, Vector3, type InstancedMesh } from 'three';
import { assembleBuildings } from '../../dev/globe/assemble';
import { buildDetail } from '../../dev/globe/detail';
import { terrainGrid } from '../../dev/globe/ground';
import {
  RefList,
  idsOf,
  rangeOf,
  rangesOf,
  refAt,
  refOfHit,
  tableOf,
  tableProblem,
  type IdTable,
} from '../../dev/globe/ids';
import { buildingMesh } from '../../dev/globe/job-build';
import { EXTENT, tileFrame, type RawFeature, type Unit } from '../../dev/globe/overture';
import { worldSheet } from '../../dev/globe/sheets';
import { unpack } from '../../dev/globe/unpack';
import { createTerrain } from '../../src/render3d/terrain';

// The rooftop signs draw on a canvas: a stand-in that draws nothing (no DOM here).
const pen = new Proxy({}, { get: () => () => undefined, set: () => true });
(globalThis as { document?: unknown }).document ??= {
  createElement: () => ({ getContext: () => pen }),
};

describe('id tables', () => {
  const table = tableOf(
    [
      { ref: 'osm:way/1', start: 0, count: 6 },
      { ref: 'osm:way/2', start: 6, count: 3 },
      { start: 9, count: 3 },
      { ref: 'osm:way/1', start: 12, count: 9 },
    ],
    'vertex',
    new RefList(),
  );

  it('give the ref at an index, and none outside the mesh or where no object made it', () => {
    expect([0, 5, 6, 8, 12, 20].map((i) => refAt(table, i))).toEqual([
      'osm:way/1',
      'osm:way/1',
      'osm:way/2',
      'osm:way/2',
      'osm:way/1',
      'osm:way/1',
    ]);
    expect([-1, 9, 11, 21].map((i) => refAt(table, i))).toEqual(Array(4).fill(undefined));
  });

  it('give every range of a ref', () => {
    expect(rangeOf(table, 'osm:way/1')).toEqual([
      { ref: 'osm:way/1', start: 0, count: 6 },
      { ref: 'osm:way/1', start: 12, count: 9 },
    ]);
    expect(rangeOf(table, 'osm:way/3')).toEqual([]);
  });

  it('share one list of refs between the meshes of a tile', () => {
    const refs = new RefList();
    const a = tableOf([{ ref: 'a', start: 0, count: 1 }], 'vertex', refs);
    const b = tableOf(
      [
        { ref: 'b', start: 0, count: 1 },
        { ref: 'a', start: 1, count: 1 },
      ],
      'instance',
      refs,
    );
    expect(refs.list).toEqual(['a', 'b']);
    expect(refAt(a, 0)).toBe('a');
    expect(rangeOf(b, 'a')).toEqual([{ ref: 'a', start: 1, count: 1 }]);
  });

  it('are checked: in order, apart, and over the whole mesh', () => {
    const made = (...ranges: [number, number][]) =>
      tableOf(
        ranges.map(([start, count]) => ({ ref: 'a', start, count })),
        'vertex',
        new RefList(),
      );
    expect(tableProblem(table, 21)).toBeUndefined();
    expect(tableProblem(made(), 0)).toBeUndefined();
    expect(tableProblem(made([0, 3], [2, 4]), 6)).toMatch(/overlaps/);
    expect(tableProblem(made([0, 3], [4, 2]), 6)).toMatch(/gap/);
    expect(tableProblem(made([3, 3], [0, 3]), 6)).toMatch(/gap/);
    expect(tableProblem(made([0, 3]), 6)).toMatch(/end at 3 of 6/);
    expect(tableProblem(made([0, 9]), 6)).toMatch(/end at 9 of 6/);
    expect(tableProblem(made([0, 0], [0, 6]), 6)).toMatch(/empty/);
  });
});

// A tile with houses, a block of flats, a garage, a building with a part and one from no OSM
// object, on a slope.
const tile = { z: 14, x: 8549, y: 5695 };
const frame = tileFrame(tile);
const slope = (ux: number, uy: number) =>
  280 + (ux - tile.x * EXTENT) / 200 + (uy - tile.y * EXTENT) / 300;
const box = (x: number, y: number, w: number, h: number): Unit[][] => [
  [
    [tile.x * EXTENT + x, tile.y * EXTENT + y],
    [tile.x * EXTENT + x + w, tile.y * EXTENT + y],
    [tile.x * EXTENT + x + w, tile.y * EXTENT + y + h],
    [tile.x * EXTENT + x, tile.y * EXTENT + y + h],
  ],
];
const feature = (
  id: string,
  geometry: Unit[][],
  props: RawFeature['props'],
  record?: string,
): RawFeature => ({
  id,
  type: 3,
  geometry,
  crosses: false,
  props: {
    ...props,
    sources: JSON.stringify([
      record
        ? { property: '', dataset: 'OpenStreetMap', record_id: record }
        : { property: '', dataset: 'Microsoft ML Buildings' },
    ]),
  },
});
const own = {
  buildings: [
    ...Array.from({ length: 24 }, (_, i) =>
      feature(
        `house-${i}`,
        box(300 + (i % 8) * 60, 300 + Math.floor(i / 8) * 60, 32, 24),
        { class: 'house', height: 6 },
        `w${100 + i}@1`,
      ),
    ),
    ...Array.from({ length: 12 }, (_, i) =>
      feature(
        `flats-${i}`,
        box(1200 + (i % 4) * 150, 300 + Math.floor(i / 4) * 100, 100, 32),
        { class: 'apartments', height: 16, num_floors: 5, roof_shape: 'flat' },
        `w${200 + i}@1`,
      ),
    ),
    feature('garage', box(300, 900, 10, 10), { class: 'garage', height: 3 }, 'w300@1'),
    feature('town-hall', box(900, 900, 60, 60), { class: 'public', height: 30 }, 'r400@1'),
    feature('unnamed', box(1300, 1300, 60, 40), { height: 9 }),
  ],
  parts: [
    feature('tower', box(900, 900, 20, 20), { building_id: 'town-hall', height: 40 }, 'w401@1'),
  ],
};
const assembled = assembleBuildings(frame, own, [], { world: worldSheet });
const refs = assembled.features.map((f) => f.ref!);

/** Where a building's middle is, in the tile's frame. */
const middleOf = (ref: string) => {
  const { box: b } = assembled.picks.find((pick) => pick.ref === ref)!;
  return { x: (b[0] + b[2]) / 2, y: (b[1] + b[3]) / 2 };
};

describe('the buildings of a tile’s own view', () => {
  const terrain = createTerrain(terrainGrid(frame, slope), []);
  for (const detail of ['near', 'far'] as const)
    it(`name the building of every vertex (${detail})`, () => {
      const { packed } = buildingMesh(frame, assembled, terrain, detail, '');
      const at = packed.attributes.position!.array as Float32Array;
      const count = at.length / 3;
      const table = packed.ids!;
      expect(table.unit).toBe('vertex');
      expect(tableProblem(table, count)).toBeUndefined();
      expect([...table.refs].sort()).toEqual([...refs].sort());
      // Every vertex lies on the building its range names.
      for (const { ref, start, count: n } of rangesOf(table)) {
        const { box: b } = assembled.picks.find((pick) => pick.ref === ref)!;
        for (let i = start; i < start + n; i++) {
          expect(at[i * 3]).toBeGreaterThan(b[0] - 1.5);
          expect(at[i * 3]).toBeLessThan(b[2] + 1.5);
          expect(at[i * 3 + 2]).toBeGreaterThan(b[1] - 1.5);
          expect(at[i * 3 + 2]).toBeLessThan(b[3] + 1.5);
        }
      }
    });
});

describe('the buildings of the near detail', () => {
  // Sent as a worker sends them: the buffers handed over, the rest copied.
  const bare = {
    segments: [],
    connectors: [],
    land: [],
    landUse: [],
    water: [],
    infrastructure: [],
    landCover: [],
  };
  const made = buildDetail(frame, bare, assembled.features, slope, {
    layers: ['buildings'],
    cells: 164,
    landCover: false,
    crowns: 'kit',
  });
  const [part] = made.parts;
  const offset = part!.place;
  const sent = structuredClone(part!.layer, { transfer: part!.transfer as ArrayBuffer[] });
  const group = unpack(sent).layers.get('buildings')!;
  const meshes: (Mesh | InstancedMesh)[] = [];
  group.traverse((object) => {
    if ((object as Mesh).isMesh) meshes.push(object as Mesh);
  });
  const instanced = (mesh: Mesh): mesh is InstancedMesh => (mesh as InstancedMesh).isInstancedMesh;

  it('are built whole', () => {
    expect(made.stats.errors).toEqual([]);
    expect(made.stats.sizes.buildings!.skipped).toBe(0);
    // Walls; guessed roofs; props, balconies and garage doors.
    expect(meshes.filter((mesh) => !instanced(mesh))).toHaveLength(2);
    expect(meshes.filter((mesh) => instanced(mesh)).length).toBeGreaterThanOrEqual(4);
  });

  it('keep a table over every mesh, after packing and unpacking', () => {
    for (const mesh of meshes) {
      const table = idsOf(mesh)!;
      expect(table.unit).toBe(instanced(mesh) ? 'instance' : 'vertex');
      const total = instanced(mesh) ? mesh.count : mesh.geometry.getAttribute('position').count;
      expect(tableProblem(table, total)).toBeUndefined();
      for (const range of rangesOf(table)) expect(refs).toContain(range.ref);
    }
  });

  it('are where their building is', () => {
    const at = new Vector3();
    for (const mesh of meshes)
      for (const { ref, start, count } of rangesOf(idsOf(mesh)!)) {
        const { box: b } = assembled.picks.find((pick) => pick.ref === ref)!;
        for (let i = start; i < start + count; i++) {
          if (instanced(mesh)) at.fromArray(mesh.instanceMatrix.array, i * 16 + 12);
          else at.fromBufferAttribute(mesh.geometry.getAttribute('position'), i);
          expect(at.x + offset.x).toBeGreaterThan(b[0] - 2.5);
          expect(at.x + offset.x).toBeLessThan(b[2] + 2.5);
          expect(at.z + offset.y).toBeGreaterThan(b[1] - 2.5);
          expect(at.z + offset.y).toBeLessThan(b[3] + 2.5);
        }
      }
  });

  it('answer a ray with the ref of what it hits', () => {
    const down = new Vector3(0, -1, 0);
    let instances = 0;
    for (const ref of refs) {
      const middle = middleOf(ref);
      const ray = new Raycaster(
        new Vector3(middle.x - offset.x + 0.3, 1000, middle.y - offset.y + 0.2),
        down,
      );
      const hits = ray.intersectObjects(meshes);
      expect(hits.length).toBeGreaterThan(0);
      for (const hit of hits) {
        expect(refOfHit(hit.object, hit)).toBe(ref);
        if (hit.instanceId !== undefined) instances++;
      }
    }
    expect(instances).toBeGreaterThan(0);
  });

  it('give no ref for a city wall, whose stretch of the mesh is no building’s', () => {
    const wall = {
      ...feature('wall', [box(2000, 2000, 300, 0)[0]!.slice(0, 2)], {}, 'w500@1'),
      type: 2 as const,
    };
    wall.props.source_tags = JSON.stringify({ barrier: 'city_wall', height: '6' });
    const { parts, stats } = buildDetail(
      frame,
      { ...bare, infrastructure: [wall] },
      assembled.features,
      slope,
      { layers: ['buildings'], cells: 164, landCover: false, crowns: 'kit' },
    );
    expect(stats.errors).toEqual([]);
    const layer = structuredClone(parts[0]!.layer, {
      transfer: parts[0]!.transfer as ArrayBuffer[],
    });
    const walls = unpack(layer)
      .layers.get('buildings')!
      .children.find((mesh) => {
        return !instanced(mesh as Mesh) && rangesOf(idsOf(mesh as Mesh)!).some(({ ref }) => !ref);
      }) as Mesh;
    const table = idsOf(walls)!;
    expect(tableProblem(table, walls.geometry.getAttribute('position').count)).toBeUndefined();
    const own = rangesOf(table).filter(({ ref }) => ref === undefined);
    expect(own).toHaveLength(1);
    const [{ start, count }] = own as [(typeof own)[0]];
    const at = walls.geometry.getAttribute('position');
    const [west] = box(2000, 2000, 300, 0)[0]!;
    const x0 = (west![0] - frame.cx) * frame.mPerUnit;
    for (let i = start; i < start + count; i++) {
      expect(refOfHit(walls, { vertex: i })).toBeUndefined();
      expect(at.getX(i) + parts[0]!.place.x).toBeGreaterThan(x0 - 5);
    }
    // The buildings beside it are named as before.
    expect(new Set(rangesOf(table).flatMap(({ ref }) => ref ?? []))).toEqual(new Set(refs));
  });

  it('give no ref for a mesh without a table, nor for a hit outside it', () => {
    expect(refOfHit(new Mesh(), { faceIndex: 0 })).toBeUndefined();
    const walls = meshes.find((mesh) => !instanced(mesh))!;
    const table: IdTable = idsOf(walls)!;
    expect(refOfHit(walls, {})).toBeUndefined();
    expect(refOfHit(walls, { vertex: 0 })).toBe(refAt(table, 0));
    expect(refOfHit(walls, { faceIndex: 1e9 })).toBeUndefined();
  });
});
