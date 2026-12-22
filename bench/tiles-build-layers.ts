import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { gzipSync } from 'node:zlib';
import { lonLatToLocal } from '../src/geo/projection';
import { TILE_M } from '../src/render/focus';
import { paintedCity } from '../src/render/road-paint';
import { mapPalettes } from '../src/render/style';
import { cityHeights } from '../src/render3d/heights';
import { layerBuilders } from '../src/tiled/layers/builders';
import { encodeLayerTile, type LayerManifest } from '../src/tiled/layers/format';
import type { LayerBuildContext } from '../src/tiled/layers/types';
import { grid3d, OLD_TOWN, open } from './tiles-build-3d';

// Tiled region (docs/decisions/2026-12-20-tiled-region.md), phase D: the 3D view's other kinds as
// layers (src/tiled/layers), each built offline into tiles of its grid (500 m near, 2 km far or
// ground) on the 3D grid's corner. Written to dist-tiles/<place>/layers/<layer>/<key>.bin.gz and
// layers/<layer>/manifest.json. The place is opened once for all the layers asked for.
// Usage:
//   node --max-old-space-size=16000 --experimental-transform-types --import ./bench/register.ts \
//     bench/tiles-build-layers.ts [--place luebeck-region] [--out dist-tiles] [--project <dir>]
//     [--layers a,b] [--around oldtown|lon,lat --radius 1000] [--only "key;key"]
// A run with --around or --only writes its tiles over the layer's folder and adds them to its
// manifest (marked incomplete); a whole run replaces the layer's folder.

const FAR_M = 2000;

async function main() {
  const args = process.argv.slice(2);
  const option = (name: string) => {
    const at = args.indexOf(`--${name}`);
    return at < 0 ? undefined : args[at + 1];
  };
  const project = option('project')?.replace(/[\\/]+$/, '');
  const place = option('place') ?? project?.split(/[\\/]/).at(-1) ?? 'luebeck-region';
  const outDir = `${option('out') ?? 'dist-tiles'}/${place}`;
  const names = option('layers')?.split(',');
  const chosen = names ? layerBuilders.filter((b) => names.includes(b.name)) : layerBuilders;
  if (names)
    for (const n of names)
      if (!layerBuilders.some((b) => b.name === n)) throw new Error(`No layer ${n}`);
  if (!chosen.length) throw new Error('No layers to build');
  const t0 = performance.now();
  const seconds = (from: number) => ((performance.now() - from) / 1000).toFixed(1);
  const { compiled, source } = await open(place, project);
  const painted = paintedCity(compiled);
  const heights = cityHeights(painted, source);
  const { origin, cols, rows } = grid3d(compiled, source);
  console.info(
    `${place}: opened, compiled and heights in ${seconds(t0)} s; grid ${cols} x ${rows}`,
  );
  const ctx: LayerBuildContext = {
    place,
    compiled,
    source,
    painted,
    heights,
    origin,
    cols,
    rows,
    tileM: TILE_M,
    farM: FAR_M,
    palette: mapPalettes.light,
  };
  const only = option('only')?.split(';');
  const around = option('around');
  let at: { x: number; y: number } | null = null;
  if (around) {
    if (!source.geo) throw new Error('--around needs a place with a geo reference');
    const [lon, lat] =
      around === 'oldtown' ? [OLD_TOWN.lon, OLD_TOWN.lat] : around.split(',').map(Number);
    at = lonLatToLocal(source.geo, { lon: lon!, lat: lat! });
  }
  const radius = Number(option('radius') ?? 1000);
  const whole = !only && !at;

  for (const builder of chosen) {
    const tileM = builder.grid === 'near' ? TILE_M : FAR_M;
    const per = tileM / TILE_M;
    const gc = Math.ceil(cols / per),
      gr = Math.ceil(rows / per);
    const sep = builder.grid === 'near' ? '_' : '-';
    const keys: { i: number; j: number; key: string }[] = [];
    for (let j = 0; j < gr; j++)
      for (let i = 0; i < gc; i++) {
        const key = `${i}${sep}${j}`;
        if (only && !only.includes(key)) continue;
        if (at) {
          const x0 = origin.x + i * tileM,
            y0 = origin.y + j * tileM;
          const dx = Math.max(x0 - at.x, 0, at.x - (x0 + tileM)),
            dy = Math.max(y0 - at.y, 0, at.y - (y0 + tileM));
          if (Math.hypot(dx, dy) > radius) continue;
        }
        keys.push({ i, j, key });
      }
    const dir = `${outDir}/layers/${builder.name}`;
    if (whole) rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const manifestPath = `${dir}/manifest.json`;
    const previous: LayerManifest | null =
      !whole && existsSync(manifestPath)
        ? (JSON.parse(readFileSync(manifestPath, 'utf8')) as LayerManifest)
        : null;
    const manifest: LayerManifest = {
      layer: builder.name,
      grid: builder.grid,
      origin: { x: origin.x, z: origin.y },
      tileM,
      complete: whole,
      tiles: previous?.tiles ?? {},
    };
    const t1 = performance.now();
    await builder.prepare?.(ctx);
    const prepareS = seconds(t1);
    let bytes = 0,
      written = 0;
    const t2 = performance.now();
    for (const { i, j, key } of keys) {
      const start = performance.now();
      const content = builder.tile(ctx, i, j);
      const tileOrigin = { x: origin.x + i * tileM, z: origin.y + j * tileM };
      const encoded = content && encodeLayerTile(builder.name, key, tileOrigin, content);
      delete manifest.tiles[key];
      if (!encoded) {
        rmSync(`${dir}/${key}.bin.gz`, { force: true });
        continue;
      }
      const gz = gzipSync(encoded.bytes, { level: 9 });
      writeFileSync(`${dir}/${key}.bin.gz`, gz);
      const meta = encoded.meta;
      manifest.tiles[key] = {
        bytes: gz.length,
        raw: encoded.bytes.length,
        ms: Math.round(performance.now() - start),
        box: meta.box,
        triangles: Object.values(meta.meshes).reduce((s, m) => s + m.triangles, 0),
        instances: Object.values(meta.instances).reduce((s, m) => s + m.count, 0),
      };
      bytes += gz.length;
      written++;
    }
    writeFileSync(manifestPath, JSON.stringify(manifest));
    console.info(
      `${builder.name} (${builder.grid}): prepare ${prepareS} s, ${written} of ${keys.length} tiles in ${seconds(t2)} s, ${(bytes / 1e6).toFixed(2)} MB gz`,
    );
  }
  console.info(`build: ${seconds(t0)} s in all`);
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('bench/tiles-build-layers.ts')) await main();
