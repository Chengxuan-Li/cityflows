import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { blockFacts, buildTile3d } from '../../bench/tiles-build-3d';
import { importOsmCached } from '../../bench/city-cache';
import { compile } from '../../src/network';
import { paintedCity } from '../../src/render/road-paint';
import { focusSource, tileFocus } from '../../src/render/focus';
import { mapPalettes } from '../../src/render/style';
import { cityHeights } from '../../src/render3d/heights';
import { roofRegion } from '../../src/render3d/roof-finish';
import { createTerrain } from '../../src/render3d/terrain';
import type { ContextFeature } from '../../src/schema/city';
import { decodeFacts, decodeFootprints } from '../../src/tiled/facts';
import { gzip } from '../../src/tiled/format';
import {
  encodeGenRequest,
  generateBlock,
  runGenRequest,
  terrainOf,
  type GenInput,
} from '../../src/tiled/gen-buildings';
import {
  decodeTile3d,
  encodeTile3d,
  TILE3D_KIND,
  type PlainMesh,
} from '../../src/tiled/geometry3d';
import { BLOCK_ZOOM, globalGrid, localFrame, sizeAt, tileAt } from '../../src/tiled/grid';
import { decodeLayerTile, encodeLayerTile } from '../../src/tiled/layers/format';
import { roofsTile } from '../../src/tiled/layers/roofs/build';
import { heightsBlock, type TerrainGrid } from '../../src/tiled/layers/terrain/heights';
import { limit } from '../timeouts';

// TASK-714: a near block's buildings made from TASK-712's facts and footprints (as the page's
// worker makes them) against the bake's own near tile and roofs tile. Lübeck's old town on the
// global grid; the block's neighbours' facts too (what its buildings are built beside).

const place = (() => {
  let cached: ReturnType<typeof load> | undefined;
  return () => (cached ??= load());
})();

function load() {
  const imported = importOsmCached(readFileSync('fixtures/osm/luebeck-altstadt.osm', 'utf8'), {
    importerVersion: 'test',
  });
  if (!imported.ok) throw new Error('Import failed');
  const result = compile(imported.city);
  if (!result.ok) throw new Error('Compile failed');
  const compiled = result.compiled,
    source = imported.city;
  const painted = paintedCity(compiled);
  const heights = cityHeights(painted, source);
  const grid = globalGrid(source.geo!);
  const sizeM = sizeAt(grid, BLOCK_ZOOM);
  const middle = tileAt(grid, BLOCK_ZOOM, 0, 0);
  const ctx = { grid, frame: JSON.stringify(localFrame(source.geo!).id) };
  // The facts of the 3 by 3 blocks round the middle one.
  const files: Record<string, Uint8Array> = {};
  for (let dj = -1; dj <= 1; dj++)
    for (let di = -1; di <= 1; di++)
      Object.assign(
        files,
        blockFacts(source, ctx, grid.origin, middle.x + di, middle.y + dj, sizeM),
      );
  const layerCtx = {
    place: 'luebeck-altstadt',
    compiled,
    source,
    painted,
    heights,
    origin: grid.origin,
    cols: 0,
    rows: 0,
    tileM: sizeM,
    farM: sizeAt(grid, 14),
    palette: mapPalettes.light,
  };
  return { compiled, source, heights, grid, sizeM, middle, files, layerCtx };
}

/** The block's input from the facts files of its z16 tiles and those round them. */
async function inputOf(bx: number, by: number): Promise<GenInput> {
  const { files, grid, sizeM, source } = place();
  const keys: string[] = [];
  for (let y = 2 * by - 1; y <= 2 * by + 2; y++)
    for (let x = 2 * bx - 1; x <= 2 * bx + 2; x++)
      if (files[`facts-${x}-${y}`]) keys.push(`${x}-${y}`);
  const facts = await Promise.all(keys.map((k) => decodeFacts(files[`facts-${k}`]!)));
  const footprints = await Promise.all(
    keys.map((k, i) => decodeFootprints(files[`footprints-${k}`]!, facts[i])),
  );
  return {
    block: { x: bx, y: by },
    corner: { x: grid.origin.x + bx * sizeM, z: grid.origin.y + by * sizeM },
    sizeM,
    region: roofRegion(source.country, source.geo?.origin),
    sun: 1,
    facts,
    footprints,
    heights: [],
  };
}

/** Per ref: its triangles' corners, every attribute of each, in an order of their own. */
function byRef(tile: ReturnType<typeof decodeTile3d>, only?: string[]) {
  const mesh = tile.meshes.detailedBuildings!;
  const runs = tile.ids!.ranges.detailedBuildings!;
  const n = runs.length / 3;
  const out = new Map<string, string[]>();
  for (let k = 0; k < n; k++) {
    const ref = tile.ids!.refs[runs[k]!]!;
    const list = out.get(ref) ?? out.set(ref, []).get(ref)!;
    for (let t = runs[n + k]!; t < runs[n + k]! + runs[2 * n + k]!; t++)
      list.push(triangle(mesh, t, only));
  }
  for (const list of out.values()) list.sort();
  return out;
}
function triangle(mesh: PlainMesh, t: number, only?: string[]) {
  const corners = [0, 1, 2].map((k) => {
    const v = mesh.index[3 * t + k]!;
    return (only ?? Object.keys(mesh.attributes))
      .sort()
      .map((name) => {
        const a = mesh.attributes[name]!;
        return Array.from(a.array.slice(v * a.itemSize, (v + 1) * a.itemSize)).join(',');
      })
      .join(';');
  });
  const first = corners.indexOf([...corners].sort()[0]!);
  return [0, 1, 2].map((k) => corners[(first + k) % 3]).join('|');
}

/** The context the facts do not carry, from the City, round the block (render/focus.ts
 * `focusSource`): commercial and retail land, structure points, weirs, elevators. */
function contextOf(bx: number, by: number): ContextFeature[] {
  const { source, grid, sizeM } = place();
  const around = focusSource(source, tileFocus(grid.origin, bx, by, sizeM)).context?.features;
  return (around ?? []).filter(
    (f) =>
      (f.kind === 'area' &&
        f.class === 'landuse' &&
        (f.sub === 'commercial' || f.sub === 'retail')) ||
      (f.kind === 'point' && (f.class === 'structure' || f.class === 'elevator')) ||
      (f.kind === 'line' && (f.class === 'weir' || f.class === 'lock_gate' || f.class === 'dam')),
  );
}

test(
  "a block's buildings made from the facts are the bake's: the same refs, triangles and attributes",
  async () => {
    const { compiled, source, heights, grid, sizeM, middle, layerCtx } = place();
    let refs = 0,
      styled = 0;
    for (const [bx, by] of [
      [middle.x, middle.y],
      [middle.x + 1, middle.y],
    ] as const) {
      const corner = { x: grid.origin.x + bx * sizeM, z: grid.origin.y + by * sizeM };
      const built = buildTile3d(compiled, source, heights, grid.origin, bx, by, sizeM);
      const baked = decodeTile3d(
        encodeTile3d(
          TILE3D_KIND,
          [bx, by],
          corner,
          { detailedBuildings: built.meshes.detailedBuildings },
          [],
          built.ids,
        ).bytes,
      );
      const input = await inputOf(bx, by);
      // With the land use and points the facts lack: every attribute the bake's.
      const made = generateBlock({ ...input, context: contextOf(bx, by) }, {}, heights.terrain);
      const a = byRef(baked),
        b = byRef(decodeTile3d(made.near!));
      expect([...b.keys()].sort()).toEqual([...a.keys()].sort());
      for (const [ref, triangles] of a) expect(b.get(ref), ref).toEqual(triangles);
      refs += a.size;
      // From the facts alone: the same triangles; only a few walls' style (`uv`: facade-style.ts
      // `wallStyle`, its shop fronts on commercial land) differs.
      const alone = decodeTile3d(generateBlock(input, {}, heights.terrain).near!);
      const positions = byRef(alone, ['position']);
      for (const [ref, triangles] of byRef(baked, ['position']))
        expect(positions.get(ref), ref).toEqual(triangles);
      const rest = byRef(alone, ['color', 'facade', 'normal', 'position', 'smoothNormal']);
      for (const [ref, triangles] of byRef(baked, [
        'color',
        'facade',
        'normal',
        'position',
        'smoothNormal',
      ]))
        expect(rest.get(ref), ref).toEqual(triangles);
      const full = byRef(alone);
      styled += [...a].filter(
        ([ref, t]) => JSON.stringify(full.get(ref)) !== JSON.stringify(t),
      ).length;
      // The roofs layer's tile: its guessed roofs and props as the layer's build makes them.
      const tile = roofsTile(layerCtx, bx, by);
      const roofs = tile && encodeLayerTile('roofs', `${bx}_${by}`, corner, tile.content);
      tile?.dispose();
      const want = roofs ? decodeLayerTile(roofs.bytes) : null;
      const got = made.roofs ? decodeLayerTile(made.roofs) : null;
      expect(got?.meshes.roofs?.index.length ?? 0).toBe(want?.meshes.roofs?.index.length ?? 0);
      if (want?.meshes.roofs) {
        const sorted = (m: PlainMesh) =>
          Array.from({ length: m.index.length / 3 }, (_, t) => triangle(m, t)).sort();
        expect(sorted(got!.meshes.roofs!)).toEqual(sorted(want.meshes.roofs));
      }
      expect(Object.keys(got?.instances ?? {}).sort()).toEqual(
        Object.keys(want?.instances ?? {}).sort(),
      );
      // The props' instances, in the order of their buildings (the facts' order is the refs').
      const rows = (arrays: Record<string, { array: ArrayLike<number>; itemSize: number }>) => {
        const names = Object.keys(arrays).sort();
        const n = arrays[names[0]!]!.array.length / arrays[names[0]!]!.itemSize;
        return Array.from({ length: n }, (_, i) =>
          names
            .map((k) => {
              const a = arrays[k]!;
              return Array.from(a.array).slice(i * a.itemSize, (i + 1) * a.itemSize);
            })
            .join(';'),
        ).sort();
      };
      for (const [set, arrays] of Object.entries(want?.instances ?? {}))
        expect(rows(got!.instances[set]!), set).toEqual(rows(arrays));
    }
    expect(refs).toBeGreaterThan(300);
    expect(styled).toBeLessThan(refs * 0.1);
  },
  limit(240_000),
);

test('the heights blocks of a grid sample as the whole grid does', () => {
  const cols = 41,
    rows = 33;
  const h = new Int16Array(cols * rows);
  for (let i = 0; i < h.length; i++) h[i] = Math.round(800 + 300 * Math.sin(i * 0.37) + i * 0.5);
  const bytes = new Uint8Array(h.buffer);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  const grid: TerrainGrid = {
    originM: { x: -137.5, y: 42.25 },
    cellM: 10,
    cols,
    rows,
    baseM: 91.3,
    heights: btoa(binary),
  };
  const whole = createTerrain({ ...grid, source: 'test' });
  // Four squares of 150 m; the mosaic of their blocks against the grid inside them.
  const blocks = [
    [-130, 50],
    [20, 50],
    [-130, 200],
    [20, 200],
  ].map(([x, y]) => {
    const b = heightsBlock(grid, h, x!, y!, 150)!;
    return { ...b.extra, h: b.h };
  });
  const mosaic = terrainOf(blocks)!;
  for (let k = 0; k < 400; k++) {
    const x = -130 + ((k * 7.31) % 300),
      y = 50 + ((k * 13.17) % 300);
    expect(mosaic.groundAt(x, y)).toBeCloseTo(whole.groundAt(x, y), 9);
    expect(mosaic.surfaceAt(x, y)).toBeCloseTo(whole.surfaceAt(x, y), 9);
  }
  // A block of another base (another pack's grid) is left out.
  const other = { ...blocks[0]!, baseM: 50 };
  expect(terrainOf([blocks[0]!, other])!.groundAt(-100, 80)).toBeCloseTo(
    whole.groundAt(-100, 80),
    9,
  );
});

test(
  'a request goes through its container and the worker gives what the generator does',
  async () => {
    const { middle } = place();
    const input = await inputOf(middle.x, middle.y);
    const { files } = place();
    // A heights block under the block (a slope), as the release's heights tile holds it.
    const extra = {
      originM: { x: input.corner.x - 300, y: input.corner.z - 300 },
      cellM: 10,
      cols: 140,
      rows: 140,
      baseM: 10,
    };
    const h = new Int16Array(140 * 140);
    for (let i = 0; i < h.length; i++) h[i] = (i % 140) * 3;
    const heightsGz = await gzip(
      encodeLayerTile(
        'terrain-heights',
        '0-0',
        { x: extra.originM.x, z: extra.originM.y },
        {
          instances: { heights: { h: { array: h, itemSize: 1 } } },
          extra,
        },
      )!.bytes,
    );
    const facts: Record<string, { facts: Uint8Array; footprints: Uint8Array }> = {};
    for (const f of input.facts) {
      const k = `${f.tile.x}-${f.tile.y}`;
      facts[k] = {
        facts: await gzip(files[`facts-${k}`]!),
        footprints: await gzip(files[`footprints-${k}`]!),
      };
    }
    const { block, corner, sizeM, region, sun } = input;
    const header = { block, corner, sizeM, region, sun };
    const request = encodeGenRequest(header, { facts, heights: { '0-0': heightsGz } });
    const answer = await runGenRequest(request);
    const direct = generateBlock({ ...input, heights: [{ ...extra, h }] });
    expect(answer.near?.meshes.detailedBuildings?.index.length).toBe(
      decodeTile3d(direct.near!).meshes.detailedBuildings!.index.length,
    );
    expect(byRef(answer.near!)).toEqual(byRef(decodeTile3d(direct.near!)));
    expect(answer.counts.buildings).toBeGreaterThan(100);
    expect(answer.ms.total).toBeGreaterThan(0);
  },
  limit(240_000),
);
