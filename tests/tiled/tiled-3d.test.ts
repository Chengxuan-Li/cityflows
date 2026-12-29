import { readFileSync } from 'node:fs';
import { Float32BufferAttribute, type BufferGeometry } from 'three';
import { expect, test } from 'vitest';
import { buildTile3d, grid3d } from '../../bench/tiles-build-3d';
import { importOsmCached } from '../../bench/city-cache';
import { compile } from '../../src/network';
import { TILE_M, type Focus } from '../../src/render/focus';
import { paintedCity } from '../../src/render/road-paint';
import { mapPalettes } from '../../src/render/style';
import { FLOOD_ATTRIBUTE } from '../../src/render3d/church-lights';
import { smoothFacadeNormals } from '../../src/render3d/facade-normals';
import { buildFarLayer } from '../../src/render3d/far';
import { buildGeometrySteps } from '../../src/render3d/geometry';
import { cityHeights } from '../../src/render3d/heights';
import { finish } from '../../src/render3d/steps';
import { decodeTiled, encodeTiled, gunzip, gzip } from '../../src/tiled/format';
import {
  decodeTile3d,
  encodeTile3d,
  FAR3D_KIND,
  MATERIAL_ATTRIBUTES,
  NEAR_MESHES,
  TILE3D_KIND,
  type MeshKind,
  type PlainMesh,
} from '../../src/tiled/geometry3d';
import { cutFarLayer, toBufferGeometry } from '../../src/tiled/three-adapter';
import { limit } from '../timeouts';

// Tiled region (docs/decisions/2026-12-20-tiled-region.md), phase C1: Lübeck's old town built a
// 500 m tile at a time on the grid bench/tiles-build-3d.ts lays (every tile, no rim: the grid
// covers all the place's things), its tiles' files read back.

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
  const city = result.compiled,
    source = imported.city;
  const heights = cityHeights(paintedCity(city), source);
  const grid = grid3d(city, source);
  const tiles = [];
  for (let j = 0; j < grid.rows; j++)
    for (let i = 0; i < grid.cols; i++)
      tiles.push({ i, j, ...buildTile3d(city, source, heights, grid.origin, i, j) });
  return { city, source, heights, grid, tiles };
}

/** Each triangle of `geometry`: its corners' attributes (to the millimetre), in order. A church's
 * floodlight attribute (church-lights.ts) is on the meshes with a church; the whole build's other
 * pieces carry it as zeros (context.ts `merged`), which a tile without a church stands for. */
function triangles(geometry: BufferGeometry, names = Object.keys(geometry.attributes).sort()) {
  const corner = (v: number) =>
    names
      .map((name) => {
        const a = geometry.getAttribute(name);
        if (!a && name === FLOOD_ATTRIBUTE) return '0.000,0.000';
        const values = [];
        for (let k = 0; k < a.itemSize; k++) values.push(a.array[v * a.itemSize + k]!.toFixed(3));
        return values.join(',');
      })
      .join(' ');
  const index = geometry.index?.array;
  const count = index ? index.length : (geometry.getAttribute('position')?.count ?? 0);
  const out: string[] = [];
  for (let t = 0; t + 2 < count; t += 3) {
    const at = (k: number) => (index ? index[t + k]! : t + k);
    out.push([corner(at(0)), corner(at(1)), corner(at(2))].join(' | '));
  }
  return out;
}

/** TASK-722: a building geometry with its vertices' colours through its palette (`colours`, RGBA
 * an entry) in place of its colour index, as the tiles carried them before the palette. */
function withColours(geometry: BufferGeometry, colours: ArrayLike<number>) {
  const index = geometry.getAttribute('colourIndex');
  if (!index) return geometry;
  const out = new Float32Array(3 * index.count);
  for (let v = 0; v < index.count; v++)
    for (let k = 0; k < 3; k++) out[3 * v + k] = colours[4 * index.getX(v) + k]!;
  const coloured = geometry.clone();
  coloured.deleteAttribute('colourIndex');
  return coloured.setAttribute('color', new Float32BufferAttribute(out, 3));
}

/** The value of attribute `name` at corner `k` of the mesh's index, as the shader reads it. */
function read(mesh: PlainMesh, name: string, k: number, origin: { x: number; z: number }) {
  const { array, itemSize, normalized } = mesh.attributes[name]!;
  const v = mesh.index[k]!;
  const out = [];
  for (let c = 0; c < itemSize; c++) {
    let value = array[v * itemSize + c]!;
    if (normalized) value = array instanceof Int8Array ? Math.max(-1, value / 127) : value / 255;
    if (name === 'position') value += c === 0 ? origin.x : c === 2 ? origin.z : 0;
    out.push(value);
  }
  return out;
}

test(
  'TASK-C1 a tile file read back draws the triangles it was given, each attribute within its quantisation',
  { timeout: limit(120_000) },
  async () => {
    const { tiles, grid } = place();
    let checked = 0;
    for (const { i, j, meshes, piers } of tiles) {
      const origin = { x: grid.origin.x + i * TILE_M, z: grid.origin.y + j * TILE_M };
      const { bytes, meta } = encodeTile3d(TILE3D_KIND, [i, j], origin, meshes, piers);
      const gz = await gzip(bytes);
      const back = decodeTile3d(await gunzip(gz));
      // Written again from what was read, the file is the same bytes.
      const file = decodeTiled(bytes);
      expect(encodeTiled(file.kind, file.meta, file.arrays)).toEqual(bytes);
      expect(back.meta).toEqual(meta);
      expect(Array.from(back.piers)).toEqual(
        Array.from(new Float32Array(piers.flatMap((p) => [p.x, p.y, p.height, p.base]))),
      );
      for (const kind of NEAR_MESHES) {
        const source = meshes[kind];
        const count = source.index?.count ?? source.getAttribute('position')?.count ?? 0;
        const mesh = back.meshes[kind];
        if (!count) {
          expect(mesh).toBeUndefined();
          continue;
        }
        expect(mesh!.index.length).toBe(count);
        const tolerance = (name: string) =>
          name === 'normal' || name === 'smoothNormal'
            ? 0.5 / 127 + 1e-6
            : name === 'color'
              ? 0.5 / 255 + 1e-6
              : name === 'position'
                ? 1e-3
                : 0;
        for (const name of Object.keys(source.attributes)) {
          const a = source.getAttribute(name);
          const tol = tolerance(name);
          for (let k = 0; k < count; k++) {
            const v = source.index ? source.index.getX(k) : k;
            const got = read(mesh!, name, k, origin);
            for (let c = 0; c < a.itemSize; c++) {
              const want = a.array[v * a.itemSize + c]!;
              if (Math.abs(got[c]! - want) > tol)
                throw new Error(`${i},${j} ${kind} ${name}[${k}].${c}: ${got[c]} for ${want}`);
            }
          }
        }
        checked++;
        // The rebuilt three geometry carries the same arrays.
        const geometry = toBufferGeometry(mesh!);
        expect(geometry.index!.count).toBe(count);
        expect(Object.keys(geometry.attributes).sort()).toEqual(
          Object.keys(source.attributes).sort(),
        );
      }
    }
    expect(checked).toBeGreaterThan(20);
  },
);

test(
  "TASK-C1 a tile's meshes carry what each kind's material reads, as the build makes it",
  { timeout: limit(120_000) },
  () => {
    const { tiles, grid } = place();
    const seen = new Set<string>();
    for (const { i, j, meshes, piers, ids, palette } of tiles) {
      const origin = { x: grid.origin.x + i * TILE_M, z: grid.origin.y + j * TILE_M };
      // As the bake writes it: with its palette (TASK-722).
      const back = decodeTile3d(
        encodeTile3d(TILE3D_KIND, [i, j], origin, meshes, piers, ids, palette).bytes,
      );
      for (const [kind, mesh] of Object.entries(back.meshes) as [MeshKind, PlainMesh][]) {
        seen.add(kind);
        // TASK-722: a building mesh's colour index in place of its colour.
        const reads = { ...MATERIAL_ATTRIBUTES[kind] } as Record<string, number>;
        if (kind === 'buildings' || kind === 'detailedBuildings') {
          delete reads.color;
          reads.colourIndex = 1;
        }
        for (const [name, size] of Object.entries(reads))
          expect([kind, name, mesh.attributes[name]?.itemSize]).toEqual([kind, name, size]);
        const built = meshes[kind as (typeof NEAR_MESHES)[number]];
        expect(Object.keys(mesh.attributes).sort()).toEqual(Object.keys(built.attributes).sort());
        for (const [name, a] of Object.entries(mesh.attributes)) {
          expect(a.itemSize).toBe(built.getAttribute(name).itemSize);
          expect(a.normalized).toBe(
            name === 'normal' || name === 'smoothNormal' || name === 'color',
          );
        }
      }
    }
    expect([...seen].sort()).toEqual([...NEAR_MESHES].sort());
  },
);

test(
  'TASK-C1 the tiles of a place draw the triangles of one build of it whole',
  { timeout: limit(180_000) },
  () => {
    const { city, source, heights, grid, tiles } = place();
    const box = {
      minX: grid.origin.x,
      minY: grid.origin.y,
      maxX: grid.origin.x + grid.cols * TILE_M,
      maxY: grid.origin.y + grid.rows * TILE_M,
    };
    const whole: Focus = {
      ...box,
      centre: { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 },
    };
    const all = finish(
      buildGeometrySteps(city, source, true, mapPalettes.light, whole, heights, true),
    );
    // TASK-722: the buildings by their colours (each build numbers its palette its own way).
    const allColours = all.context.palette.texture.image.data as Float32Array;
    const wholeMeshes = {
      surfaces: all.surfaces,
      slabs: all.slabs,
      markings: all.markings,
      crossings: all.crossings,
      buildings: withColours(all.context.buildings, allColours),
      detailedBuildings: withColours(all.context.detailedBuildings, allColours),
    };
    const tileMesh = (t: (typeof tiles)[number], kind: (typeof NEAR_MESHES)[number]) =>
      kind === 'buildings' || kind === 'detailedBuildings'
        ? withColours(t.meshes[kind], t.palette.colours)
        : t.meshes[kind];
    for (const kind of NEAR_MESHES) {
      const expected = wholeMeshes[kind];
      // The road surfaces' vertices are merged and their normals made per build, so where a
      // street runs into the next tile they differ a little from the whole build's: the shapes
      // and every other attribute compared exactly, the normals within 0.05. Smoothed per tile,
      // the facades' normals differ where a corner line meets another tile's (no seams across
      // tiles, as the bench builds them): compared below.
      const names = Object.keys(expected.attributes)
        .filter((n) => n !== 'smoothNormal' && n !== 'normal')
        .sort();
      const keyed = (geometries: BufferGeometry[]) => {
        const shapes = geometries.flatMap((g) => triangles(g, names));
        const normals = geometries.flatMap((g) => triangles(g, ['normal']));
        return shapes
          .map((shape, k) => ({ shape, normal: normals[k]!.split(/[ ,|]+/).map(Number) }))
          .sort((a, b) =>
            a.shape < b.shape
              ? -1
              : a.shape > b.shape
                ? 1
                : a.normal.join() < b.normal.join()
                  ? -1
                  : 1,
          );
      };
      const want = keyed([expected]);
      const got = keyed(tiles.map((t) => tileMesh(t, kind)));
      expect(got.length).toBe(want.length);
      expect(got.map((t) => t.shape)).toEqual(want.map((t) => t.shape));
      let apart = 0,
        most = 0;
      got.forEach((t, k) => {
        const d = Math.max(...t.normal.map((v, n) => Math.abs(v - want[k]!.normal[n]!)));
        if (d > 0) apart++;
        most = Math.max(most, d);
      });
      console.info(kind, want.length, 'triangles;', apart, 'with normals apart, at most', most);
      expect(most).toBeLessThan(0.05);
    }
    const piers = (list: typeof all.piers) => list.map((p) => JSON.stringify(p)).sort();
    expect(piers(tiles.flatMap((t) => t.piers))).toEqual(piers(all.piers));
    // The smoothed normals: the share of facade corners a tile's edge leaves apart.
    for (const kind of ['buildings', 'detailedBuildings'] as const) {
      smoothFacadeNormals(wholeMeshes[kind]);
      const names = Object.keys(wholeMeshes[kind].attributes).sort();
      const want = new Set(triangles(wholeMeshes[kind], names));
      const got = tiles.flatMap((t) => triangles(tileMesh(t, kind), names));
      const apart = got.filter((t) => !want.has(t)).length;
      console.info(kind, 'triangles smoothed apart at tile edges', apart, 'of', got.length);
      expect(apart / got.length).toBeLessThan(0.05);
    }
  },
);

test(
  'TASK-C1 the far layer cut into 2 km tiles draws each prism and ribbon once, whole',
  { timeout: limit(120_000) },
  async () => {
    const { city, source, heights, grid } = place();
    const far = buildFarLayer(
      city,
      source.context?.features ?? [],
      heights.terrain,
      mapPalettes.light,
    );
    const origin = { x: grid.origin.x, z: grid.origin.y };
    const cut = cutFarLayer(far, origin, 2000);
    expect(cut.size).toBeGreaterThan(1);
    const decoded = new Map<string, ReturnType<typeof decodeTile3d>>();
    for (const [key, { tile, meshes }] of cut) {
      const tileOrigin = { x: origin.x + tile[0] * 2000, z: origin.z + tile[1] * 2000 };
      const bytes = encodeTile3d(FAR3D_KIND, tile, tileOrigin, meshes).bytes;
      decoded.set(key, decodeTile3d(await gunzip(await gzip(bytes))));
    }
    for (const [kind, geometry] of [
      ['farBuildings', far.buildings],
      ['farRoads', far.roads],
    ] as const) {
      const whole: PlainMesh = {
        attributes: geometry.attributes as unknown as PlainMesh['attributes'],
        index: geometry.index!.array as Uint32Array,
      };
      for (const tile of decoded.values()) {
        const mesh = tile.meshes[kind];
        if (mesh)
          for (const [name, size] of Object.entries(MATERIAL_ATTRIBUTES[kind]))
            expect(mesh.attributes[name]?.itemSize).toBe(size);
      }
      // Each triangle in order, in the tile its middle lies in, its tile's next one.
      const next = new Map<string, number>();
      const centre = geometry.getAttribute('farCentre');
      for (let k = 0; k < whole.index.length; k += 3) {
        const v = whole.index[k]!;
        const key = `${Math.floor((centre.getX(v) - origin.x) / 2000)}-${Math.floor((centre.getY(v) - origin.z) / 2000)}`;
        const tile = decoded.get(key)!;
        const at = next.get(key) ?? 0;
        next.set(key, at + 3);
        const mesh = tile.meshes[kind]!;
        const tileOrigin = tile.meta.origin;
        for (let c = 0; c < 3; c++)
          for (const name of Object.keys(geometry.attributes)) {
            const got = read(mesh, name, at + c, tileOrigin),
              want = read(whole, name, k + c, { x: 0, z: 0 });
            for (let n = 0; n < want.length; n++)
              if (Math.abs(got[n]! - want[n]!) > 1e-3)
                throw new Error(`${kind} ${key} ${name}: ${got[n]} for ${want[n]}`);
          }
      }
      for (const [key, tile] of decoded)
        expect([key, next.get(key) ?? 0]).toEqual([key, tile.meshes[kind]?.index.length ?? 0]);
    }
  },
);
