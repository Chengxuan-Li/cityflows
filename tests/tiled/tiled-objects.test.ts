import { readFileSync } from 'node:fs';
import {
  InstancedMesh,
  Matrix4,
  PerspectiveCamera,
  Scene,
  Vector3,
  type BufferGeometry,
  type Group,
  type Object3D,
  type WebGLRenderer,
} from 'three';
import { describe, expect, it } from 'vitest';
import { createGeoReference, lonLatToLocal } from '../../src/geo/projection';
import { importContext } from '../../src/importers/osm/context';
import { parseOsm, type OsmData } from '../../src/importers/osm/parse';
import { mapPalettes } from '../../src/render/style';
import { buildLandforms } from '../../src/render3d/landforms';
import { buildPower, farSupportM } from '../../src/render3d/power';
import { distantSupportGeometry, supportGeometry } from '../../src/render3d/power-towers';
import { buildStructures } from '../../src/render3d/structures';
import {
  farShapeGeometry,
  shapeGeometry,
  type ShapeName,
} from '../../src/render3d/structure-shapes';
import type { Terrain } from '../../src/render3d/terrain';
import { Turbines3D } from '../../src/render3d/turbines';
import type { ContextFeature } from '../../src/schema';
import { decodeLayerTile, encodeLayerTile } from '../../src/tiled/layers/format';
import { landforms, landformsTile } from '../../src/tiled/layers/landforms/build';
import { unpackMatrix } from '../../src/tiled/layers/levels';
import { power } from '../../src/tiled/layers/power/build';
import type { PowerExtra } from '../../src/tiled/layers/power/tile';
import { powerView, wiresM } from '../../src/tiled/layers/power/view';
import { structures, structuresTile } from '../../src/tiled/layers/structures/build';
import { turbines } from '../../src/tiled/layers/turbines/build';
import { turbinesView } from '../../src/tiled/layers/turbines/view';
import type {
  LayerBuildContext,
  LayerBuilder,
  LayerTile,
  LayerViewContext,
  LayerViewModule,
} from '../../src/tiled/layers/types';

// Tiled region, step 3 (docs/decisions/2026-12-20-large-regions-plan.md): power lines,
// structures, landforms and wind turbines by 2 km ground tile reproduce what the app builds for the
// whole place, each once; the views share one geometry a shape across tiles and draw far levels.
// Power: the 380 kV Umspannwerk Karben excerpt (tests/importers/karben-power.osm); landforms:
// Glashütten's crags (tests/importers/landforms-glashuetten.osm); structures and turbines made up.

const FAR_M = 2000;
/** Ground rising 2 m every 100 m eastward. */
const groundAt = (x: number) => 0.02 * x;
const terrain = {
  grid: undefined,
  groundAt,
  surfaceAt: groundAt,
  patches: [],
} as unknown as Terrain;

/** A build context over `features`, its grid's corner `corner` (so the tiles cut through them). */
function context(features: ContextFeature[], corner: { x: number; y: number }): LayerBuildContext {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  const add = (p: { x: number; y: number }) => {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  };
  for (const f of features)
    if (f.kind === 'area') f.rings[0]!.forEach(add);
    else if (f.kind === 'line') f.line.forEach(add);
    else add(f.pos);
  expect(minX).toBeGreaterThan(corner.x);
  expect(minY).toBeGreaterThan(corner.y);
  return {
    place: 'test',
    source: { context: { features } },
    heights: { terrain },
    origin: corner,
    cols: Math.ceil((maxX - corner.x) / 500),
    rows: Math.ceil((maxY - corner.y) / 500),
    tileM: 500,
    farM: FAR_M,
    palette: mapPalettes.light,
  } as unknown as LayerBuildContext;
}

/** Every ground tile of `ctx` that `builder` fills, encoded and decoded. */
function tiles(ctx: LayerBuildContext, builder: LayerBuilder) {
  builder.prepare?.(ctx);
  const out: LayerTile[] = [];
  for (let r = 0; r * FAR_M < ctx.rows * 500; r++)
    for (let c = 0; c * FAR_M < ctx.cols * 500; c++) {
      const content = builder.tile(ctx, c, r);
      if (!content) continue;
      const origin = { x: ctx.origin.x + c * FAR_M, z: ctx.origin.y + r * FAR_M };
      out.push(decodeLayerTile(encodeLayerTile(builder.name, `${c}-${r}`, origin, content)!.bytes));
    }
  return out;
}

const position = (m: Matrix4) => new Vector3().setFromMatrixPosition(m);
/** Matrices' elements, rounded and sorted, for comparing sets. */
const sorted = (matrices: Matrix4[]) =>
  matrices.map((m) => m.elements.map((v) => Math.round(v * 100) / 100).join()).sort();
const appMatrices = (mesh: InstancedMesh) =>
  Array.from({ length: mesh.count }, (_, i) => {
    const m = new Matrix4();
    mesh.getMatrixAt(i, m);
    return m;
  });
const tileMatrices = (tile: LayerTile, set: string) => {
  const m = tile.instances[set]?.matrix?.array;
  return m
    ? Array.from({ length: m.length / 12 }, (_, i) =>
        unpackMatrix(m, i, tile.origin, new Matrix4()),
      )
    : [];
};
const triangles = (g: BufferGeometry) =>
  (g.index ? g.index.count : g.getAttribute('position').count) / 3;

/** A view of `module` in a scene, with a camera to move. */
function view(module: LayerViewModule) {
  const scene = new Scene();
  const camera = new PerspectiveCamera(45, 16 / 9, 1, 50_000);
  const ctx = {
    scene,
    renderer: { domElement: { clientHeight: 900 } } as unknown as WebGLRenderer,
    camera,
    look: { style: 'model', palette: mapPalettes.light, sunDirection: new Vector3(0, 1, 0) },
    time: { value: 0 },
    ground: { at: () => 0, version: 0 },
  } satisfies LayerViewContext;
  const created = module.create(ctx);
  const roots: Object3D[] = [];
  return {
    camera,
    add(tile: LayerTile) {
      const objects = created.objects(tile);
      for (const o of objects) scene.add(o);
      roots.push(...objects);
      return objects;
    },
    frame(at: Vector3) {
      camera.position.copy(at);
      camera.updateMatrixWorld();
      created.frame?.({ nowMs: 1000, target: at, distance: 0, simTimeS: null });
    },
    roots,
  };
}

describe('tiled region, step 3: map objects by ground tile', () => {
  const karben = parseOsm(readFileSync('tests/importers/karben-power.osm', 'utf8')) as OsmData;
  const geo = createGeoReference({ lon: 8.8105, lat: 50.2037 });
  const positions = new Map(karben.node.map((n) => [n.id, lonLatToLocal(geo, n)]));
  const far = { min: { x: -1e5, y: -1e5 }, max: { x: 1e5, y: 1e5 } };
  // The excerpt's box (as tests/importers/power.test.ts reads it).
  const nw = lonLatToLocal(geo, { lon: 8.7965, lat: 50.2127 }),
    se = lonLatToLocal(geo, { lon: 8.8245, lat: 50.1947 });
  const powerFeatures = importContext(karben, positions, { min: nw, max: se });
  // The tiles' corners cut the substation and its lines four ways.
  const powerCtx = context(powerFeatures, { x: -2 * FAR_M, y: -2 * FAR_M });

  it('TASK-S3-power-1 the tiles carry every support, wire and yard box of the app, each once', () => {
    const whole = buildPower(powerFeatures, groundAt)!;
    expect(whole.counts.supports).toBeGreaterThan(20);
    const list = tiles(powerCtx, power);
    expect(list.length).toBeGreaterThan(1);
    const extras = list.map((t) => t.extra as PowerExtra);
    expect(extras.reduce((s, e) => s + e.supports, 0)).toBe(whole.counts.supports);
    expect(extras.reduce((s, e) => s + e.wires, 0)).toBe(whole.counts.wires);
    expect(extras.reduce((s, e) => s + e.yardBoxes, 0)).toBe(whole.counts.yardBoxes);
    // The supports where the app stands them, each with its key's model: the near triangles of the
    // tiles are the app's.
    const app = whole.group.children.filter(
      (o): o is InstancedMesh =>
        o instanceof InstancedMesh &&
        o.name.startsWith('power ') &&
        !o.name.startsWith('power yard'),
    );
    const near = app.filter((m) => m.count);
    expect(
      sorted(
        list.flatMap((t) =>
          extras[list.indexOf(t)]!.templates.flatMap((_, k) => tileMatrices(t, `s${k}`)),
        ),
      ),
    ).toEqual(sorted(near.flatMap(appMatrices)));
    const appTriangles = near.reduce((s, m) => s + m.count * triangles(m.geometry), 0);
    const tileTriangles = list.reduce(
      (s, t, i) =>
        s +
        extras[i]!.templates.reduce(
          (n, { model }, k) =>
            n +
            (t.instances[`s${k}`]!.matrix!.array.length / 12) *
              triangles(supportGeometry(model, false)),
          0,
        ),
      0,
    );
    expect(tileTriangles).toBe(appTriangles);
    // The wires' ends, back at the tiles' corners, are the app's.
    const wire = whole.group.getObjectByName('power wires') as unknown as {
      geometry: BufferGeometry;
    };
    const ends = (a: ArrayLike<number>, b: ArrayLike<number>, dx = 0, dz = 0) =>
      Array.from({ length: a.length / 3 }, (_, i) =>
        [
          a[i * 3]! + dx,
          a[i * 3 + 1]!,
          a[i * 3 + 2]! + dz,
          b[i * 3]! + dx,
          b[i * 3 + 1]!,
          b[i * 3 + 2]! + dz,
        ]
          .map((v) => v.toFixed(1))
          .join(),
      ).sort();
    expect(
      list
        .flatMap((t) =>
          t.instances.wires
            ? ends(t.instances.wires.wa!.array, t.instances.wires.wb!.array, t.origin.x, t.origin.z)
            : [],
        )
        .sort(),
    ).toEqual(ends(wire.geometry.getAttribute('wa').array, wire.geometry.getAttribute('wb').array));
  });

  it('TASK-S3-power-2 the view shares a model across tiles, drops the wires beyond 3 km and draws distant towers cheaply', () => {
    const list = tiles(powerCtx, power);
    const v = view(powerView);
    for (const t of list) v.add(t);
    const meshes = () =>
      v.roots.flatMap((r) =>
        r.children.filter(
          (o): o is InstancedMesh => o instanceof InstancedMesh && !o.name.startsWith('power yard'),
        ),
      );
    // One geometry a model for all the tiles.
    const byModel = new Map<string, Set<BufferGeometry>>();
    list.forEach((t, i) => {
      const root = v.roots[i] as Group;
      (t.extra as PowerExtra).templates.forEach(({ key }) => {
        const set = byModel.get(key) ?? new Set();
        for (const m of root.children)
          if (
            m instanceof InstancedMesh &&
            m.name.startsWith('power ') &&
            !m.name.startsWith('power yard')
          )
            set.add(m.geometry);
        byModel.set(key, set);
      });
    });
    const geometries = new Set(meshes().map((m) => m.geometry));
    expect(geometries.size).toBeLessThanOrEqual(3 * byModel.size);
    expect([...geometries].every((g) => g.userData.shared)).toBe(true);
    const drawn = () => meshes().reduce((s, m) => s + m.count * triangles(m.geometry), 0);
    const wires = () => v.roots.filter((r) => r.getObjectByName('power wires')?.visible).length;
    // Over the substation: near models and every tile's wires.
    v.frame(new Vector3(0, 300, 0));
    const close = drawn();
    expect(wires()).toBe(list.filter((t) => t.instances.wires).length);
    // 8 km away: distant models, no wires.
    v.frame(new Vector3(8000, 300, 0));
    expect(wires()).toBe(0);
    const distant = drawn();
    expect(distant).toBeLessThan(close / 15);
    // 2 km away: far models.
    v.frame(new Vector3(farSupportM + 800, 300, 0));
    expect(drawn()).toBeLessThan(close / 4);
    expect(drawn()).toBeGreaterThan(distant);
    expect(wiresM).toBe(3000);
    // The distant model of a 380 kV tower: a few dozen triangles.
    const model = (list[0]!.extra as PowerExtra).templates.find(
      (t) => t.model.kind === 'tower',
    )!.model;
    expect(triangles(distantSupportGeometry(model)!)).toBeLessThan(80);
  });

  it('TASK-S3-area-1 built by shard on z14-sized tiles, power and structures tiles are the same bytes', () => {
    // As bench/tiles-build-layers.ts --global: tiles of the global grid's z14 side, each shard (here
    // 2 by 2 tiles, one edge through the substation) prepared from the features near it alone,
    // against the whole place's.
    const side = 1442.3;
    const run = (builder: LayerBuilder, features: ContextFeature[], byArea: boolean) => {
      const ctx = { ...context(features, { x: -4 * side, y: -4 * side }), farM: side, byArea };
      builder.prepare?.(ctx);
      const out = new Map<string, string>();
      for (let sr = 0; sr < 4; sr++)
        for (let sc = 0; sc < 4; sc++) {
          const area = {
            minX: ctx.origin.x + sc * 2 * side,
            minY: ctx.origin.y + sr * 2 * side,
            maxX: ctx.origin.x + (sc + 1) * 2 * side,
            maxY: ctx.origin.y + (sr + 1) * 2 * side,
          };
          if (byArea) builder.prepareArea!(ctx, area);
          for (let r = sr * 2; r < sr * 2 + 2; r++)
            for (let c = sc * 2; c < sc * 2 + 2; c++) {
              const content = builder.tile(ctx, c, r);
              const origin = { x: ctx.origin.x + c * side, z: ctx.origin.y + r * side };
              const encoded =
                content && encodeLayerTile(builder.name, `${c}-${r}`, origin, content);
              if (encoded) out.set(`${c}-${r}`, Buffer.from(encoded.bytes).toString('base64'));
            }
        }
      return out;
    };
    for (const [builder, features] of [
      [power, powerFeatures],
      [structures, structureFeatures],
    ] as const) {
      const whole = run(builder, features, false);
      expect(whole.size, builder.name).toBeGreaterThan(1);
      expect(run(builder, features, true), builder.name).toEqual(whole);
    }
  });

  // Structures: two of each kind either side of a tile edge, a mast on a building's roof.
  const kinds = [
    ['chimney', { heightM: 120, diameterM: 8 }],
    ['chimney', {}],
    ['storage_tank', { diameterM: 20 }],
    ['cooling_tower', { heightM: 141, diameterM: 100 }],
    ['mast:communication:guyed_tube', { heightM: 116 }],
    ['tower:observation:lattice', {}],
    ['silo', { heightM: 30, diameterM: 8 }],
    ['water_tower', {}],
    ['crane:gantry', {}],
  ] as const;
  const structureFeatures: ContextFeature[] = [
    ...kinds.flatMap(([sub, more], i): ContextFeature[] =>
      [-150, 150].map((x) => ({
        kind: 'point',
        class: 'structure',
        pos: { x: x + i * 7, y: 300 + i * 200 },
        sub,
        ...more,
      })),
    ),
    { kind: 'point', class: 'structure', pos: { x: 3000, y: 3000 }, sub: 'mast', heightM: 8 },
    {
      kind: 'area',
      class: 'building',
      rings: [
        [
          { x: 2990, y: 2990 },
          { x: 3010, y: 2990 },
          { x: 3010, y: 3010 },
          { x: 2990, y: 3010 },
        ],
      ],
      heightM: 30,
    } as ContextFeature,
  ];
  const structureCtx = context(structureFeatures, { x: -FAR_M, y: -FAR_M });

  it('TASK-S3-structures-1 the tiles build the app’s structures, lines and roof masts, each once', () => {
    const whole = buildStructures(structureFeatures, terrain)!;
    expect(whole.counts.lifted).toBe(1);
    const list = tiles(structureCtx, structures);
    expect(list.length).toBeGreaterThan(1);
    const shapes = new Set<string>();
    for (const t of list)
      for (const s of Object.keys((t.extra as { shapes: object }).shapes)) shapes.add(s);
    for (const shape of shapes) {
      const app = whole.group.getObjectByName(`structures ${shape}`) as InstancedMesh;
      expect(sorted(list.flatMap((t) => tileMatrices(t, shape)))).toEqual(sorted(appMatrices(app)));
    }
    expect(shapes.size).toBe(whole.group.children.filter((o) => o instanceof InstancedMesh).length);
    for (const name of ['guys', 'braces'] as const) {
      const app = whole.group.getObjectByName(`structures ${name}`) as unknown as {
        geometry: BufferGeometry;
      };
      expect(list.reduce((s, t) => s + (t.instances[name]?.p?.array.length ?? 0), 0)).toBe(
        app.geometry.getAttribute('position').array.length,
      );
    }
    // A tile's app build is the app's for its instances.
    const one = structuresTile(structureCtx, 0, 1)!;
    expect(Object.values(one.built.counts).some((n) => n > 0)).toBe(true);
    one.built.dispose();
  });

  it('TASK-S3-structures-2 the round structures have far shapes a fraction of the near ones', () => {
    for (const shape of [
      'chimney',
      'chimneyMarked',
      'coolingTower',
      'silo',
      'tank',
      'tvTower',
      'waterTower',
    ] as ShapeName[]) {
      const near = triangles(shapeGeometry(shape)),
        far = triangles(farShapeGeometry(shape));
      expect(far, shape).toBeLessThan(near / 3);
      // Still a unit shape: standing on y = 0, its top at y = 1.
      const g = farShapeGeometry(shape);
      g.computeBoundingBox();
      expect(g.boundingBox!.min.y).toBeCloseTo(0, 5);
      expect(g.boundingBox!.max.y).toBeCloseTo(1, 1);
    }
  });

  it('TASK-S3-landforms-1 the tiles build the app’s cliffs, scree and boulders, each once', () => {
    const data = parseOsm(
      readFileSync('tests/importers/landforms-glashuetten.osm', 'utf8'),
    ) as OsmData;
    const g = createGeoReference({ lon: 8.422, lat: 50.227 });
    const at = new Map(data.node.map((n) => [n.id, lonLatToLocal(g, n)]));
    const features = importContext(data, at, far);
    const ctx = context(features, { x: -FAR_M, y: -FAR_M });
    const whole = buildLandforms(features, terrain, mapPalettes.light)!;
    expect(whole.counts.cliffs).toBeGreaterThan(1);
    expect(whole.counts.boulders).toBeGreaterThan(1);
    const built: NonNullable<ReturnType<typeof landformsTile>>[] = [];
    for (let r = 0; r < 2; r++)
      for (let c = 0; c < 2; c++) {
        const t = landformsTile(ctx, c, r);
        if (t) built.push(t);
      }
    const sum = (k: 'cliffs' | 'faceVertices' | 'boulders') =>
      built.reduce((s, t) => s + t.built.counts[k], 0);
    expect(sum('cliffs')).toBe(whole.counts.cliffs);
    expect(sum('faceVertices')).toBe(whole.counts.faceVertices);
    expect(sum('boulders')).toBe(whole.counts.boulders);
    const list = tiles(ctx, landforms);
    expect(
      sorted(list.flatMap((t) => [0, 1, 2].flatMap((v) => tileMatrices(t, `rock${v}`)))),
    ).toEqual(sorted(whole.boulders.flatMap(appMatrices)));
    expect(list.some((t) => t.meshes.faces && t.meshes.scree)).toBe(true);
  });

  it('TASK-S3-turbines-1 the tiles hold the app’s turbines; the view shares their shapes', () => {
    const features: ContextFeature[] = [
      [-300, 200, 166, 160],
      [400, 200, 140, 112],
      [-300, -500, 65, 44],
      [2500, 2600, 135, 115],
    ].map(([x, y, hubM, crownM]) => ({
      kind: 'point',
      class: 'wind_turbine',
      pos: { x: x!, y: y! },
      heightM: hubM,
      crownM,
    }));
    const ctx = context(features, { x: -FAR_M, y: -FAR_M });
    const app = new Turbines3D(features, groundAt);
    const list = tiles(ctx, turbines);
    expect(list.length).toBe(4);
    const v = view(turbinesView);
    const groups = list.flatMap((t) => v.add(t)) as Group[];
    const sites = groups.flatMap((g) =>
      (g.children.filter((o) => o.name.startsWith('turbine-nacelles')) as InstancedMesh[])
        .flatMap(appMatrices)
        .map(position),
    );
    const appSites = appMatrices(app.meshes.nacelles).map(position);
    const key = (p: Vector3) => [p.x, p.y, p.z].map((n) => n.toFixed(2)).join();
    expect(sites.map(key).sort()).toEqual(appSites.map(key).sort());
    const nacelles = groups.map(
      (g) => (g.getObjectByName('turbine-nacelles') as InstancedMesh).geometry,
    );
    expect(new Set(nacelles).size).toBe(1);
    v.frame(new Vector3(0, 300, 1000));
  });
});
