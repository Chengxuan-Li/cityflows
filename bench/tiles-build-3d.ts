import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { gunzipSync, gzipSync } from 'node:zlib';
import { createEditor } from '../src/editor';
import { lonLatToLocal } from '../src/geo/projection';
import { openingDetail } from '../src/network/detail';
import { compileOpened } from '../src/project/fit-connectors';
import { openProject } from '../src/project/open';
import { tileFocus, TILE_M } from '../src/render/focus';
import { withRoundaboutIslands } from '../src/render/islands';
import { paintedCity } from '../src/render/road-paint';
import { mapPalettes } from '../src/render/style';
import type { CityGeometry } from '../src/render/types';
import { smoothFacadeNormals } from '../src/render3d/facade-normals';
import { buildFarLayerSteps } from '../src/render3d/far';
import { buildGeometrySteps } from '../src/render3d/geometry';
import { cityHeights } from '../src/render3d/heights';
import { finish } from '../src/render3d/steps';
import type { CompiledCity } from '../src/network';
import { TILED_FORMAT_VERSION } from '../src/tiled/format';
import {
  cutFarLayer,
  encodeTile3d,
  FAR3D_KIND,
  NEAR_MESHES,
  TILE3D_KIND,
  type Tile3dMeta,
} from '../src/tiled/geometry3d';

// Tiled region (docs/decisions/2026-12-20-tiled-region.md), phase C1: the region's 3D geometry
// built offline, a 500 m tile at a time, as the 3D view builds a tile round the camera (scene.ts
// `tiledGeometrySteps`: `buildGeometrySteps` with the tile's focus, the heights made once, the
// facades' normals smoothed per tile), and the far layer (far.ts) cut into 2 km tiles. Written to
// dist-tiles/<place>/: 3d/<i>_<j>.bin.gz, far/<c>-<r>.bin.gz, 3d-manifest.json. The grid is laid
// from the 2 km multiple below the lowest x and z of the place's roads, nodes and features, so four
// by four near tiles make a far one.
// Usage:
//   node --max-old-space-size=16000 --experimental-transform-types --import ./bench/register.ts \
//     bench/tiles-build-3d.ts [--place luebeck-region] [--out dist-tiles] [--project <dir>]
//     [--only "i,j;i,j"] [--around oldtown|lon,lat --radius 1000] [--no-far] [--plain-buildings]
// A run with --only or --around writes its tiles over the folder's and a manifest of those alone.
// --project opens the project in <dir> (core.cityflows.json.gz and its tiles) in place of
// fixtures/projects/<place>/, the place named after the directory unless --place is given.
// The plain building set (`buildings`, drawn when the view's building details are off) is left
// out unless --plain-buildings: the 3D view draws `detailedBuildings` by default.

const FAR_M = 2000;
/** Lübeck's old town (the Marienkirche), for `--around oldtown`. */
export const OLD_TOWN = { lon: 10.6855, lat: 53.8677 };

/** The place opened and compiled as the page does for its 3D view (the walk detail round its
 * middle), its source as the scene draws it. */
export async function open(place: string, dir = `fixtures/projects/${place}`) {
  const read = (file: string) => gunzipSync(readFileSync(`${dir}/${file}.gz`)).toString('utf8');
  const opened = await openProject(read('core.cityflows.json'), { tile: async (f) => read(f) });
  if (!opened.ok) throw new Error(`${opened.file}: ${opened.error}`);
  const detail = openingDetail(Object.values(opened.project.city.nodes).map(({ pos }) => pos));
  const { city, validation } = compileOpened(opened.project.city, undefined, { detail });
  if (!validation.ok) throw new Error(JSON.stringify(validation.diagnostics.slice(0, 3)));
  return { compiled: createEditor(city, validation).compiled, source: withRoundaboutIslands(city) };
}

/** The lowest and highest x and y of the place's road surfaces, nodes and context features. */
function extent(city: CompiledCity, source: CityGeometry) {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  const add = (p: { x: number; y: number }) => {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  };
  for (const road of city.roads) road.surface.forEach(add);
  for (const node of city.nodes) add(node.pos);
  for (const f of source.context?.features ?? [])
    if (f.kind === 'area') f.rings[0]!.forEach(add);
    else if (f.kind === 'line') f.line.forEach(add);
    else add(f.pos);
  return { minX, minY, maxX, maxY };
}

/** The 3D grid of a place: its corner (a 2 km multiple) and its size in 500 m tiles. */
export function grid3d(city: CompiledCity, source: CityGeometry) {
  const box = extent(city, source);
  const origin = {
    x: Math.floor(box.minX / FAR_M) * FAR_M,
    y: Math.floor(box.minY / FAR_M) * FAR_M,
  };
  return {
    origin,
    cols: Math.floor((box.maxX - origin.x) / TILE_M) + 1,
    rows: Math.floor((box.maxY - origin.y) / TILE_M) + 1,
    box,
  };
}

/** Tile (i, j)'s meshes, as the 3D view builds and pools it: its facades' normals smoothed. */
export function buildTile3d(
  city: CompiledCity,
  source: CityGeometry,
  heights: ReturnType<typeof cityHeights>,
  origin: { x: number; y: number },
  i: number,
  j: number,
) {
  const built = finish(
    buildGeometrySteps(
      city,
      source,
      true,
      mapPalettes.light,
      tileFocus(origin, i, j),
      heights,
      true,
    ),
  );
  const meshes = {
    surfaces: built.surfaces,
    slabs: built.slabs,
    markings: built.markings,
    crossings: built.crossings,
    buildings: built.context.buildings,
    detailedBuildings: built.context.detailedBuildings,
  };
  for (const kind of ['buildings', 'detailedBuildings'] as const)
    if (meshes[kind].getAttribute('position')?.count) smoothFacadeNormals(meshes[kind]);
  built.context.ground.dispose();
  built.places.dispose();
  return { meshes, piers: built.piers };
}

async function main() {
  const args = process.argv.slice(2);
  const option = (name: string) => {
    const at = args.indexOf(`--${name}`);
    return at < 0 ? undefined : args[at + 1];
  };
  const project = option('project')?.replace(/[\\/]+$/, '');
  const place = option('place') ?? project?.split(/[\\/]/).at(-1) ?? 'luebeck-region';
  const outDir = `${option('out') ?? 'dist-tiles'}/${place}`;
  const t0 = performance.now();
  const seconds = (from: number) => ((performance.now() - from) / 1000).toFixed(1);
  const { compiled, source } = await open(place, project);
  const openS = seconds(t0);
  console.info(`${place}: opened and compiled in ${openS} s; ${compiled.roads.length} roads`);
  const t1 = performance.now();
  const painted = paintedCity(compiled);
  const heights = cityHeights(painted, source);
  const heightsS = seconds(t1);
  const { origin, cols, rows, box } = grid3d(compiled, source);
  console.info(
    `heights in ${heightsS} s; terrain ${source.terrain ? 'on' : 'off'}; grid ${cols} x ${rows} tiles of ${TILE_M} m from (${origin.x}, ${origin.y})`,
  );
  let tiles: { i: number; j: number }[] = [];
  const only = option('only');
  const around = option('around');
  if (only)
    tiles = only.split(';').map((t) => {
      const [i, j] = t.split(',').map(Number);
      return { i: i!, j: j! };
    });
  else if (around) {
    if (!source.geo) throw new Error('--around needs a place with a geo reference');
    const [lon, lat] =
      around === 'oldtown' ? [OLD_TOWN.lon, OLD_TOWN.lat] : around.split(',').map(Number);
    const at = lonLatToLocal(source.geo, { lon: lon!, lat: lat! });
    const radius = Number(option('radius') ?? 1000);
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < cols; i++) {
        const x0 = origin.x + i * TILE_M,
          y0 = origin.y + j * TILE_M;
        const dx = Math.max(x0 - at.x, 0, at.x - (x0 + TILE_M)),
          dy = Math.max(y0 - at.y, 0, at.y - (y0 + TILE_M));
        if (Math.hypot(dx, dy) <= radius) tiles.push({ i, j });
      }
  } else for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) tiles.push({ i, j });
  const whole = !only && !around;
  const plainBuildings = args.includes('--plain-buildings');
  if (whole) rmSync(outDir.replace(/\/$/, '') + '/3d', { recursive: true, force: true });
  mkdirSync(`${outDir}/3d`, { recursive: true });
  mkdirSync(`${outDir}/far`, { recursive: true });
  type Entry = {
    bytes: number;
    raw: number;
    ms: number;
    vertices: Record<string, number>;
    triangles: Record<string, number>;
    sourceVertices: number;
    piers: number;
    box?: Tile3dMeta['box'];
  };
  const near: Record<string, Entry> = {};
  const far: Record<string, Entry> = {};
  const write = (name: string, raw: Uint8Array) => {
    const gz = gzipSync(raw, { level: 9 });
    writeFileSync(`${outDir}/${name}`, gz);
    return { bytes: gz.length, raw: raw.length };
  };
  const summary = (meta: Tile3dMeta) => ({
    vertices: Object.fromEntries(Object.entries(meta.meshes).map(([k, m]) => [k, m.vertices])),
    triangles: Object.fromEntries(Object.entries(meta.meshes).map(([k, m]) => [k, m.triangles])),
    piers: meta.piers,
    box: meta.box,
  });
  const t2 = performance.now();
  let empty = 0;
  for (const [n, { i, j }] of tiles.entries()) {
    const start = performance.now();
    const { meshes, piers } = buildTile3d(compiled, source, heights, origin, i, j);
    const buildMs = performance.now() - start;
    const sourceVertices = Object.values(meshes).reduce(
      (sum, g) => sum + (g.getAttribute('position')?.count ?? 0),
      0,
    );
    if (!sourceVertices && !piers.length) {
      empty++;
      for (const g of Object.values(meshes)) g.dispose();
      continue;
    }
    const tileOrigin = { x: origin.x + i * TILE_M, z: origin.y + j * TILE_M };
    const { bytes, meta } = encodeTile3d(
      TILE3D_KIND,
      [i, j],
      tileOrigin,
      { ...meshes, buildings: plainBuildings ? meshes.buildings : undefined },
      piers,
    );
    for (const g of Object.values(meshes)) g.dispose();
    const key = `${i}_${j}`;
    const sizes = write(`3d/${key}.bin.gz`, bytes);
    const ms = performance.now() - start;
    near[key] = { ...sizes, ms: Math.round(ms), sourceVertices, ...summary(meta) };
    const verts = Object.values(meta.meshes).reduce((s, m) => s + m.vertices, 0);
    console.info(
      `  ${String(n + 1).padStart(5)}/${tiles.length} ${key.padEnd(7)} build ${buildMs.toFixed(0).padStart(5)} ms, all ${ms.toFixed(0).padStart(5)} ms, ${(sizes.bytes / 1e3).toFixed(0).padStart(5)} kB gz, ${verts} vertices (${sourceVertices} built)`,
    );
  }
  const nearS = seconds(t2);
  let farS = '0';
  if (!args.includes('--no-far')) {
    const t3 = performance.now();
    const layer = finish(
      buildFarLayerSteps(
        compiled,
        source.context?.features ?? [],
        heights.terrain,
        mapPalettes.light,
      ),
    );
    const farBuildS = seconds(t3);
    const cut = cutFarLayer(layer, { x: origin.x, z: origin.y }, FAR_M);
    rmSync(`${outDir}/far`, { recursive: true, force: true });
    mkdirSync(`${outDir}/far`, { recursive: true });
    for (const [key, { tile, meshes }] of cut) {
      const start = performance.now();
      const tileOrigin = { x: origin.x + tile[0] * FAR_M, z: origin.y + tile[1] * FAR_M };
      const { bytes, meta } = encodeTile3d(FAR3D_KIND, tile, tileOrigin, meshes);
      const sourceVertices = Object.values(meshes).reduce(
        (s, m) => s + m.attributes.position!.array.length / 3,
        0,
      );
      far[key] = {
        ...write(`far/${key}.bin.gz`, bytes),
        ms: Math.round(performance.now() - start),
        sourceVertices,
        ...summary(meta),
      };
    }
    farS = seconds(t3);
    console.info(
      `far layer: built in ${farBuildS} s (${layer.counts.buildings} buildings, ${layer.buildings.getAttribute('position').count} building vertices, ${layer.roads.getAttribute('position').count} road vertices), cut and written in ${farS} s, ${cut.size} tiles`,
    );
  }
  const heightRange = (entries: Record<string, Entry>) => {
    let lo = Infinity,
      hi = -Infinity;
    for (const e of Object.values(entries))
      if (e.box) [lo, hi] = [Math.min(lo, e.box.min[1]), Math.max(hi, e.box.max[1])];
    return [lo, hi];
  };
  const manifest = {
    format: TILED_FORMAT_VERSION,
    place,
    kinds: { near: TILE3D_KIND, far: FAR3D_KIND },
    meshes: {
      near: NEAR_MESHES.filter((kind) => plainBuildings || kind !== 'buildings'),
      far: ['farBuildings', 'farRoads'],
    },
    origin: { x: origin.x, z: origin.y },
    tileM: TILE_M,
    farM: FAR_M,
    grid: { cols, rows },
    box,
    complete: whole,
    heightRange: { near: heightRange(near), far: heightRange(far) },
    near,
    far,
  };
  writeFileSync(`${outDir}/3d-manifest.json`, JSON.stringify(manifest));
  const totals = (entries: Record<string, Entry>) => {
    const t = { files: 0, bytes: 0, raw: 0, vertices: 0, sourceVertices: 0, triangles: 0 };
    for (const e of Object.values(entries)) {
      t.files++;
      t.bytes += e.bytes;
      t.raw += e.raw;
      t.sourceVertices += e.sourceVertices;
      for (const v of Object.values(e.vertices)) t.vertices += v;
      for (const v of Object.values(e.triangles)) t.triangles += v;
    }
    return t;
  };
  const mb = (n: number) => (n / 1e6).toFixed(2);
  for (const [name, entries] of [
    ['near', near],
    ['far', far],
  ] as const) {
    const t = totals(entries);
    console.info(
      `\n${name}: ${t.files} files, ${mb(t.bytes)} MB gz, ${mb(t.raw)} MB raw, ${t.vertices} vertices (${t.sourceVertices} built), ${t.triangles} triangles`,
    );
    const byKind: Record<string, { vertices: number; triangles: number }> = {};
    for (const e of Object.values(entries))
      for (const [k, v] of Object.entries(e.vertices)) {
        const s = (byKind[k] ??= { vertices: 0, triangles: 0 });
        s.vertices += v;
        s.triangles += e.triangles[k]!;
      }
    for (const [k, s] of Object.entries(byKind))
      console.info(
        `  ${k.padEnd(18)} ${String(s.vertices).padStart(10)} vertices ${String(s.triangles).padStart(10)} triangles`,
      );
    const largest = Object.entries(entries)
      .sort((a, b) => b[1].bytes - a[1].bytes)
      .slice(0, 5);
    console.info(
      `  largest: ${largest.map(([k, e]) => `${k} ${(e.bytes / 1e3).toFixed(0)} kB gz (${(e.raw / 1e3).toFixed(0)} raw)`).join(', ')}`,
    );
    if (name === 'near') {
      const slowest = Object.entries(entries)
        .sort((a, b) => b[1].ms - a[1].ms)
        .slice(0, 5);
      const ms = Object.values(entries).map((e) => e.ms);
      console.info(
        `  time a tile: mean ${(ms.reduce((a, b) => a + b, 0) / Math.max(1, ms.length)).toFixed(0)} ms, slowest ${slowest.map(([k, e]) => `${k} ${e.ms} ms`).join(', ')}; ${empty} tiles empty`,
      );
    }
  }
  console.info(
    `\nbuild: ${seconds(t0)} s in all; open and compile ${openS} s, heights ${heightsS} s, near tiles ${nearS} s, far ${farS} s`,
  );
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('bench/tiles-build-3d.ts')) await main();
