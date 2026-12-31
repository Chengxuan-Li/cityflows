import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { createEditor } from '../src/editor';
import { lonLatToLocal, type GeoReference } from '../src/geo/projection';
import { placeCredits } from '../src/importers/terrain-sources';
import { openingDetail } from '../src/network/detail';
import { compileOpened } from '../src/project/fit-connectors';
import { openProject } from '../src/project/open';
import { ownsBox, tileBox, tileFocus, TILE_M } from '../src/render/focus';
import { withRoundaboutIslands } from '../src/render/islands';
import { withTerminals } from '../src/render/terminals';
import { paintedCity } from '../src/render/road-paint';
import { mapPalettes } from '../src/render/style';
import type { CityGeometry } from '../src/render/types';
import type { BuildingPalette } from '../src/render3d/building-palette';
import { smoothFacadeNormals } from '../src/render3d/facade-normals';
import { buildFarLayerSteps } from '../src/render3d/far';
import { buildGeometrySteps } from '../src/render3d/geometry';
import { cityHeights } from '../src/render3d/heights';
import { finish } from '../src/render3d/steps';
import type { CompiledCity } from '../src/network';
import type { Vec2 } from '../src/geo/vec2';
import type { City, ContextFeature } from '../src/schema';
import { TILED_FORMAT_VERSION } from '../src/tiled/format';
import {
  encodeTile3d,
  FAR3D_KIND,
  FAR_STEP_M,
  NEAR_MESHES,
  NEAR_STEP_M,
  TILE3D_KIND,
  type PaletteSource,
  type Tile3dMeta,
} from '../src/tiled/geometry3d';
import { cutFarLayer } from '../src/tiled/three-adapter';
import { coarseContent, COARSE_LAYER } from '../src/tiled/coarse';
import { buildCoarse, coarsePlace, type CoarsePlace } from '../src/tiled/coarse-build';
import {
  BLOCK_ZOOM,
  globalGrid,
  localFrame,
  NEAR_ZOOM,
  SHARD_ZOOM,
  sizeAt,
  tileAt,
  tileSquare,
  type GlobalGrid,
} from '../src/tiled/grid';
import {
  factsFile,
  factsJson,
  factsOf,
  footprintsFile,
  footprintsJson,
  type FactsTile,
} from '../src/tiled/facts';
import { encodeLayerTile } from '../src/tiled/layers/format';
import {
  batches,
  builderVersion,
  cached,
  inputHash,
  optionsOf,
  runJobs,
  sha256,
  worker,
  workersFor,
  type Entry,
  type Job,
  type Key,
  type Option,
  type PoolBuilder,
} from './tiles-pool';
import { globalPlan, placeKeys, shardKeys, type PlaceInfo } from './tiles-plan';
// TASK-736: meshoptimizer's index codec, for the stepped meshes.
import './meshopt';

// Tiled region (docs/decisions/2026-12-20-tiled-region.md), phase C1: the region's 3D geometry
// built offline, a near tile at a time, as the 3D view builds a tile round the camera (scene.ts
// `tiledGeometrySteps`: `buildGeometrySteps` with the tile's focus, the heights made once, the
// facades' normals smoothed per tile), and the far layer (far.ts) cut into far tiles (four by four
// near tiles).
// Usage:
//   node --max-old-space-size=16000 --experimental-transform-types --import ./bench/register.ts \
//     bench/tiles-build-3d.ts [--place luebeck-region] [--out dist-tiles] [--project <dir>]
//     [--only "i,j;i,j"] [--around oldtown|lon,lat --radius 1000] [--no-far] [--plain-buildings]
//     [--workers <n> [--batch <tiles>]] [--global [--cache <dir>] [--shards z/x/y,...]
//     [--split-over <objects>] [--builder <version>]]
// On the place's own grid (by default; 500 m tiles laid from the 2 km multiple below the lowest x
// and z of the place's roads, nodes and features), written to dist-tiles/<place>/: 3d/<i>_<j>.bin.gz,
// far/<c>-<r>.bin.gz, 3d-manifest.json, and each tile's build time in times/3d.json and
// times/far.json. A run with --only or --around writes its tiles over the folder's and a manifest
// of those alone.
// --global (large regions, Stage 1): on the global grid (src/tiled/grid.ts: z16 near tiles, z14 far
// tiles, keys their global x and y) by shard, into the build cache (bench/tiles-pool.ts; by default
// <out>/cache), skipping tiles already there; bench/tiles-pack.ts makes the packs and the release.
// --project opens the project in <dir> (core.cityflows.json.gz and its tiles) in place of
// fixtures/projects/<place>/, the place named after the directory unless --place is given.
// The plain building set (`buildings`, drawn when the view's building details are off) is left
// out unless --plain-buildings: the 3D view draws `detailedBuildings` by default.
// --workers: n processes (fewer while the machine has under 24 GB free past --worker-gb (6) GB each) each open
// the place once and take batches of tiles (default 2) from one queue, the far layer one job.

const FAR_M = 2000;
const script = fileURLToPath(import.meta.url);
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
  // TASK-588: the source as the scene draws it, its airport's terminal buildings marked.
  return {
    compiled: createEditor(city, validation).compiled,
    source: withTerminals(withRoundaboutIslands(city)),
  };
}

/** Each thing of the place by its middle (or point): road surfaces, nodes and context features. */
function forEachThing(
  city: CompiledCity,
  source: CityGeometry,
  add: (minX: number, minY: number, maxX: number, maxY: number) => void,
) {
  const boxOf = (points: Iterable<{ x: number; y: number }>) => {
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const p of points) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    if (minX <= maxX) add(minX, minY, maxX, maxY);
  };
  for (const road of city.roads) boxOf(road.surface);
  for (const node of city.nodes) add(node.pos.x, node.pos.y, node.pos.x, node.pos.y);
  for (const f of source.context?.features ?? [])
    boxOf(f.kind === 'area' ? f.rings[0]! : f.kind === 'line' ? f.line : [f.pos]);
}

/** The lowest and highest x and y of the place's road surfaces, nodes and context features. */
function extent(city: CompiledCity, source: CityGeometry) {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  forEachThing(city, source, (x0, y0, x1, y1) => {
    if (x0 < minX) minX = x0;
    if (x1 > maxX) maxX = x1;
    if (y0 < minY) minY = y0;
    if (y1 > maxY) maxY = y1;
  });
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

/** What a build needs to know of a place before opening it (bench/tiles-plan.ts): its extent, its
 * frame and its density by z10 shard (its things, each counted in the shard of its middle). */
export function placeInfo(city: CompiledCity, source: CityGeometry): PlaceInfo {
  const geo: GeoReference = source.geo ?? { origin: { lon: 0, lat: 0 }, scale: 1 };
  const grid = globalGrid(geo);
  const density: Record<string, number> = {};
  forEachThing(city, source, (x0, y0, x1, y1) => {
    const t = tileAt(grid, SHARD_ZOOM, (x0 + x1) / 2, (y0 + y1) / 2);
    density[`${t.x}/${t.y}`] = (density[`${t.x}/${t.y}`] ?? 0) + 1;
  });
  return {
    box: extent(city, source),
    geo,
    density,
    terrain: Boolean(source.terrain),
    credits: placeCredits(source),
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
  sizeM = TILE_M,
) {
  const built = finish(
    buildGeometrySteps(
      city,
      source,
      true,
      mapPalettes.light,
      tileFocus(origin, i, j, sizeM),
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
  const palette = tilePalette(built.context.palette);
  built.context.palette.texture.dispose();
  // TASK-712: which building drew which triangles (smoothing the normals keeps the triangles).
  // TASK-722: the palette their colour indices take.
  return { meshes, piers: built.piers, ids: built.context.buildingRuns, palette };
}

/** TASK-722: the context build's palette (render3d/building-palette.ts) as the tile format takes
 * it (geometry3d.ts `PaletteSource`): its texels, and each owner's entries by the ref of the
 * outline, wall or gate it was built from (an elevator mapped as a node has none). */
export function tilePalette(palette: BuildingPalette): PaletteSource {
  return {
    colours: palette.texture.image.data as Float32Array,
    owners: palette.owners.map(({ feature, first, count }) => ({
      ...(feature?.ref && { ref: feature.ref }),
      first,
      count,
    })),
  };
}

/** TASK-712: the frame and grid the facts files name (the global grid only). */
interface FactsCtx {
  grid: GlobalGrid;
  frame: string;
  /** The building outlines with a ref, by the near block that owns them (`<i>,<j>`), and by
   * the z16 tile that does; made once. */
  blocks?: Map<string, { feature: ContextFeature; z16: string }[]>;
}

/** The middle of a ring's box. */
function middleOf(ring: readonly Vec2[]) {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const p of ring) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
}

/**
 * TASK-712: the facts and footprints (src/tiled/facts.ts) of the buildings near block (i, j) owns,
 * a file of each for each of its z16 tiles that owns any: `facts-<x>-<y>` and `footprints-<x>-<y>`,
 * the canonical text (gzipped by the cache). An outline is the block's as the build draws it (the
 * middle of its first ring's box in the block's square: render/focus.ts `inFocus`), and the z16
 * tile's by the same middle; its parts go with it. Values are the City's (`factsOf`), never filled
 * in. Only the buildings, which this layer draws: the points (trees, lamps, masts) are drawn by
 * other layers (and the importer gives a lamp and its mast one node's ref, which the format
 * refuses: the decision note).
 */
export function blockFacts(
  source: CityGeometry,
  facts: FactsCtx,
  origin: { x: number; y: number },
  i: number,
  j: number,
  sizeM: number,
): Record<string, Uint8Array> {
  if (!facts.blocks) {
    facts.blocks = new Map();
    for (const feature of source.context?.features ?? []) {
      if (feature.kind !== 'area' || feature.class !== 'building' || !feature.ref) continue;
      const m = middleOf(feature.rings[0]!);
      const block = `${Math.floor((m.x - origin.x) / sizeM)},${Math.floor((m.y - origin.y) / sizeM)}`;
      const t = tileAt(facts.grid, NEAR_ZOOM, m.x, m.y);
      const list = facts.blocks.get(block) ?? facts.blocks.set(block, []).get(block)!;
      list.push({ feature, z16: `${t.x}-${t.y}` });
    }
  }
  const own = tileBox(origin, i, j, sizeM);
  // The block's outlines by the build's own rule (the grouping's neighbours too: a middle on an
  // edge may round either way).
  const mine = [-1, 0, 1]
    .flatMap((dj) => [-1, 0, 1].flatMap((di) => facts.blocks!.get(`${i + di},${j + dj}`) ?? []))
    .filter(({ feature }) => {
      const m = middleOf((feature as Extract<ContextFeature, { kind: 'area' }>).rings[0]!);
      return ownsBox(own, m.x, m.y, m.x, m.y);
    });
  const { objects, footprints } = factsOf(
    { context: { features: mine.map((b) => b.feature) } } as Pick<City, 'context'>,
    () => true,
  );
  const tileOf = new Map<string, string>(mine.map((b) => [b.feature.ref!, b.z16]));
  for (const o of objects)
    if (o.class === 'building' && o.parent !== undefined) tileOf.set(o.ref, tileOf.get(o.parent)!);
  const out: Record<string, Uint8Array> = {};
  const encoder = new TextEncoder();
  for (const key of [...new Set(tileOf.values())].sort()) {
    const [x, y] = key.split('-').map(Number) as [number, number];
    const s = tileSquare(facts.grid, NEAR_ZOOM, x, y);
    const tile = {
      frame: facts.frame,
      tile: { z: NEAR_ZOOM, x, y, square: [s.minX, s.minY, s.maxX, s.maxY] as FactsTile['square'] },
    };
    const owned = objects.filter((o) => tileOf.get(o.ref) === key);
    const prints = footprints.filter((f) => tileOf.get(f.ref) === key);
    out[`facts-${key}`] = encoder.encode(factsJson(factsFile(source as City, tile, owned)));
    out[`footprints-${key}`] = encoder.encode(footprintsJson(footprintsFile(tile, prints)));
  }
  return out;
}

interface Ctx3d {
  compiled: CompiledCity;
  source: CityGeometry;
  heights: ReturnType<typeof cityHeights>;
  origin: { x: number; y: number };
  tileM: number;
  farM: number;
  plainBuildings: boolean;
  far?: ReturnType<typeof cutFarLayer>;
  /** Global grid only: the L2 (z12) side and the place's extent, for the coarse tiles. */
  coarseM?: number;
  box?: PlaceInfo['box'];
  coarse?: CoarsePlace;
  /** TASK-712: the facts files' frame and grid (global grid only: no facts on a place's own). */
  facts?: FactsCtx;
}

const summary = (meta: Tile3dMeta) => ({
  vertices: Object.fromEntries(Object.entries(meta.meshes).map(([k, m]) => [k, m.vertices])),
  triangles: Object.fromEntries(Object.entries(meta.meshes).map(([k, m]) => [k, m.triangles])),
  piers: meta.piers,
  box: meta.box,
});

const nearBuilder: PoolBuilder<Ctx3d> = {
  name: '3d',
  grid: 'near',
  tile(ctx, i, j) {
    const { meshes, piers, ids, palette } = buildTile3d(
      ctx.compiled,
      ctx.source,
      ctx.heights,
      ctx.origin,
      i,
      j,
      ctx.tileM,
    );
    const sourceVertices = Object.values(meshes).reduce(
      (sum, g) => sum + (g.getAttribute('position')?.count ?? 0),
      0,
    );
    if (!sourceVertices && !piers.length) {
      for (const g of Object.values(meshes)) g.dispose();
      return null;
    }
    const corner = { x: ctx.origin.x + i * ctx.tileM, z: ctx.origin.y + j * ctx.tileM };
    const { bytes, meta, decoded } = encodeTile3d(
      TILE3D_KIND,
      [i, j],
      corner,
      { ...meshes, buildings: ctx.plainBuildings ? meshes.buildings : undefined },
      piers,
      // TASK-712: the table ref -> triangles (the runs on a mesh not written are dropped).
      ids,
      // TASK-722: the building colours, the entries the written meshes use.
      palette,
      // TASK-731: stored by steps.
      NEAR_STEP_M,
    );
    for (const g of Object.values(meshes)) g.dispose();
    // TASK-712: on the global grid, the facts and footprints of what its z16 tiles own.
    const files = ctx.facts && blockFacts(ctx.source, ctx.facts, ctx.origin, i, j, ctx.tileM);
    return {
      raw: bytes,
      // TASK-728: a tile stored by steps lists its size as decoded (the budgets read it).
      summary: { sourceVertices, ...summary(meta), raw: decoded },
      ...(files && Object.keys(files).length && { files }),
    };
  },
};

const farBuilder: PoolBuilder<Ctx3d> = {
  name: 'far',
  grid: 'far',
  prepare(ctx) {
    const layer = finish(
      buildFarLayerSteps(
        ctx.compiled,
        ctx.source.context?.features ?? [],
        ctx.heights.terrain,
        mapPalettes.light,
      ),
    );
    ctx.far = cutFarLayer(layer, { x: ctx.origin.x, z: ctx.origin.y }, ctx.farM);
  },
  tile(ctx, c, r) {
    const cut = ctx.far!.get(`${c}-${r}`);
    if (!cut) return null;
    const corner = { x: ctx.origin.x + c * ctx.farM, z: ctx.origin.y + r * ctx.farM };
    // TASK-731: stored by steps, as the far roofs' join stores them (bench/tiles-far-derive.ts).
    const { bytes, meta, decoded } = encodeTile3d(
      FAR3D_KIND,
      [c, r],
      corner,
      cut.meshes,
      [],
      undefined,
      undefined,
      FAR_STEP_M,
    );
    const sourceVertices = Object.values(cut.meshes).reduce(
      (s, m) => s + m.attributes.position!.array.length / 3,
      0,
    );
    return { raw: bytes, summary: { sourceVertices, ...summary(meta), raw: decoded } };
  },
};

/** Large regions, Stage 1: the L2 coarse tiles (coarse.ts), on the global grid only; L3 and L4
 * are made from them by the join (bench/tiles-pack.ts). */
const coarseBuilder: PoolBuilder<Ctx3d> = {
  name: COARSE_LAYER,
  grid: 'coarse',
  prepare(ctx) {
    ctx.coarse = coarsePlace(
      ctx.compiled,
      ctx.source,
      ctx.heights.terrain,
      mapPalettes.light,
      ctx.box!,
    );
  },
  tile(ctx, x, y) {
    const size = ctx.coarseM!;
    const corner = { x: ctx.origin.x + x * size, z: ctx.origin.y + y * size };
    const tile = buildCoarse(ctx.coarse!, ctx.heights.terrain, 12, x, y, corner, size);
    if (!tile) return null;
    const encoded = encodeLayerTile(COARSE_LAYER, `${x}-${y}`, corner, coarseContent(tile))!;
    return {
      raw: encoded.bytes,
      summary: { buildings: tile.buildings.turn.length, roads: tile.roads.cls.length },
    };
  },
};

const builders = [nearBuilder, farBuilder, coarseBuilder];

/** The place opened, compiled and its heights made; on the global grid or the place's own. */
async function context(
  place: string,
  project: string | undefined,
  option: Option,
  global: boolean,
): Promise<{ ctx: Ctx3d; info: PlaceInfo }> {
  const { compiled, source } = await open(place, project);
  const heights = cityHeights(paintedCity(compiled), source);
  const info = placeInfo(compiled, source);
  const plainBuildings = option('plain-buildings') !== undefined;
  if (global) {
    const plan = globalPlan(info, option);
    return {
      ctx: {
        compiled,
        source,
        heights,
        origin: plan.grid.origin,
        tileM: sizeAt(plan.grid, BLOCK_ZOOM),
        farM: sizeAt(plan.grid, 14),
        plainBuildings,
        coarseM: sizeAt(plan.grid, 12),
        box: info.box,
        facts: { grid: plan.grid, frame: JSON.stringify(localFrame(info.geo).id) },
      } satisfies Ctx3d,
      info,
    };
  }
  return {
    ctx: {
      compiled,
      source,
      heights,
      origin: grid3d(compiled, source).origin,
      tileM: TILE_M,
      farM: FAR_M,
      plainBuildings,
    } satisfies Ctx3d,
    info,
  };
}

async function main() {
  const args = process.argv.slice(2);
  // `--plain-buildings` takes no value; read it as a flag.
  const option: Option = (name) =>
    name === 'plain-buildings'
      ? args.includes('--plain-buildings')
        ? ''
        : undefined
      : optionsOf(args)(name);
  const project = option('project')?.replace(/[\\/]+$/, '');
  const place = option('place') ?? project?.split(/[\\/]/).at(-1) ?? 'luebeck-region';
  const projectDir = project ?? `fixtures/projects/${place}`;
  const global = args.includes('--global');
  if (args.includes('--worker'))
    return worker(() => context(place, project, option, global), builders);
  const outDir = `${option('out') ?? 'dist-tiles'}/${place}`;
  const t0 = performance.now();
  const seconds = (from: number) => ((performance.now() - from) / 1000).toFixed(1);
  const asked = Number(option('workers') ?? 0);
  const batch = Number(option('batch') ?? 2);
  const noFar = args.includes('--no-far');
  const plainBuildings = args.includes('--plain-buildings');

  // The builder version as the run starts (the tree may change while it runs).
  const version = global ? (option('builder') ?? builderVersion()) : '';
  // The place's facts: from the cache's record of this input, or by opening it here.
  const cacheDir = option('cache') ?? `${option('out') ?? 'dist-tiles'}/cache`;
  const input = inputHash(projectDir);
  const infoPath = `${cacheDir}/place-info/${input}.json`;
  let opened: Awaited<ReturnType<typeof context>> | null = null;
  let info: PlaceInfo;
  try {
    if (asked) info = JSON.parse(readFileSync(infoPath, 'utf8')) as PlaceInfo;
    else throw new Error('serial: open here');
  } catch {
    opened = await context(place, project, option, global);
    info = opened.info;
    mkdirSync(`${cacheDir}/place-info`, { recursive: true });
    writeFileSync(infoPath, JSON.stringify(info));
    console.info(`${place}: opened, compiled and heights in ${seconds(t0)} s`);
  }
  const ctx = asked ? null : opened!.ctx;

  let at: { x: number; y: number } | null = null;
  const around = option('around');
  if (around) {
    const [lon, lat] =
      around === 'oldtown' ? [OLD_TOWN.lon, OLD_TOWN.lat] : around.split(',').map(Number);
    at = lonLatToLocal(info.geo, { lon: lon!, lat: lat! });
  }
  const radius = Number(option('radius') ?? 1000);
  const only = option('only')
    ?.split(';')
    .map((t) => t.split(',').map(Number) as [number, number]);
  const whole = !only && !at;
  const chosen = noFar ? [nearBuilder] : global ? builders : [nearBuilder, farBuilder];

  type Out = { keys: Key[]; entries: Map<string, Entry | null>; times: Record<string, number> };
  const outs = new Map<string, Out>();
  const jobs: Job[] = [];
  if (global) {
    const plan = globalPlan(info, option);
    console.info(
      `${place}: global grid, z16 ${plan.grid.tileM} m; ${plan.chosen.length} of ${plan.shards.length} shards; builder ${version}, input ${input.slice(0, 16)}`,
    );
    for (const b of chosen) {
      const out: Out = { keys: [], entries: new Map(), times: {} };
      outs.set(b.name, out);
      const sink = {
        kind: 'cache' as const,
        dir: cacheDir,
        prefix: sha256(
          `${version}\n${input}\n${b.name}\n${b.name === '3d' && plainBuildings ? 'plain' : ''}\n${JSON.stringify(plan.grid)}`,
        ),
      };
      for (const shard of plan.chosen) {
        const keys = shardKeys(plan, shard, b.grid, at, radius);
        const todo = keys.filter((k) => {
          const hit = cached(sink, b.name, k.key);
          if (hit !== undefined) out.entries.set(k.key, hit && hit.entry);
          return hit === undefined;
        });
        out.keys.push(...keys);
        jobs.push(
          ...batches(b.name, todo, b.name === 'far' ? Math.max(1, todo.length) : batch, sink),
        );
      }
    }
  } else {
    if (whole) rmSync(`${outDir}/3d`, { recursive: true, force: true });
    for (const b of chosen) {
      const dir = `${outDir}/${b.name}`;
      if (b.name === 'far') rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
      const keys = placeKeys(info.box, b.grid, at, radius).filter(
        (k) => b.name === 'far' || !only || only.some(([i, j]) => i === k.i && j === k.j),
      );
      outs.set(b.name, { keys, entries: new Map(), times: {} });
      jobs.push(
        ...batches(b.name, keys, b.name === 'far' ? Math.max(1, keys.length) : batch, {
          kind: 'folder',
          dir,
        }),
      );
    }
  }
  const todo = jobs.reduce((n, j) => n + j.keys.length, 0);
  const workers = asked && todo ? workersFor(asked, Number(option('worker-gb') ?? 6)) : 0;
  console.info(
    `${todo} tiles to build in ${jobs.length} jobs${workers ? ` on ${workers} workers` : ''}`,
  );
  const t2 = performance.now();
  // The far layer's job first: it is the longest.
  jobs.sort((a, b) => Number(b.builder === 'far') - Number(a.builder === 'far'));
  await runJobs({
    script,
    args,
    builders,
    jobs,
    ctx,
    workers,
    done(job, results, prepareS) {
      const out = outs.get(job.builder)!;
      for (const [key, entry, ms] of results) {
        out.entries.set(key, entry);
        out.times[key] = ms;
      }
      if (prepareS !== null && job.builder === 'far')
        console.info(`far layer: built and cut in ${prepareS.toFixed(1)} s`);
    },
  });
  const buildS = seconds(t2);

  mkdirSync(`${outDir}/times`, { recursive: true });
  for (const [name, out] of outs) {
    if (Object.keys(out.times).length)
      writeFileSync(`${outDir}/times/${name}.json`, JSON.stringify(out.times));
  }
  const listed = (name: string) => {
    const out = outs.get(name);
    const entries: Record<string, Entry> = {};
    for (const k of out?.keys ?? []) {
      const e = out!.entries.get(k.key);
      if (e) entries[k.key] = e;
    }
    return entries;
  };
  const near = listed('3d'),
    far = listed('far');
  if (!global) {
    const heightRange = (entries: Record<string, Entry>) => {
      let lo = Infinity,
        hi = -Infinity;
      for (const e of Object.values(entries)) {
        const box = e.box as Tile3dMeta['box'];
        if (box) [lo, hi] = [Math.min(lo, box.min[1]), Math.max(hi, box.max[1])];
      }
      return [lo, hi];
    };
    const g = placeKeys(info.box, 'near', null, 0);
    const box = info.box;
    const origin = {
      x: Math.floor(box.minX / FAR_M) * FAR_M,
      z: Math.floor(box.minY / FAR_M) * FAR_M,
    };
    const manifest = {
      format: TILED_FORMAT_VERSION,
      place,
      kinds: { near: TILE3D_KIND, far: FAR3D_KIND },
      meshes: {
        near: NEAR_MESHES.filter((kind) => plainBuildings || kind !== 'buildings'),
        far: ['farBuildings', 'farRoads'],
      },
      origin,
      tileM: TILE_M,
      farM: FAR_M,
      grid: { cols: Math.max(...g.map((k) => k.i)) + 1, rows: Math.max(...g.map((k) => k.j)) + 1 },
      box,
      complete: whole,
      heightRange: { near: heightRange(near), far: heightRange(far) },
      near,
      far,
    };
    writeFileSync(`${outDir}/3d-manifest.json`, JSON.stringify(manifest));
  }
  const mb = (n: number) => (n / 1e6).toFixed(2);
  for (const [name, entries] of [
    ['near', near],
    ['far', far],
  ] as const) {
    const t = { files: 0, bytes: 0, raw: 0, vertices: 0, sourceVertices: 0, triangles: 0 };
    for (const e of Object.values(entries)) {
      t.files++;
      t.bytes += e.bytes;
      t.raw += e.raw;
      t.sourceVertices += e.sourceVertices as number;
      for (const v of Object.values(e.vertices as Record<string, number>)) t.vertices += v;
      for (const v of Object.values(e.triangles as Record<string, number>)) t.triangles += v;
    }
    console.info(
      `${name}: ${t.files} tiles, ${mb(t.bytes)} MB gz, ${mb(t.raw)} MB raw, ${t.vertices} vertices (${t.sourceVertices} built), ${t.triangles} triangles`,
    );
    const largest = Object.entries(entries)
      .sort((a, b) => b[1].bytes - a[1].bytes)
      .slice(0, 5);
    console.info(
      `  largest: ${largest.map(([k, e]) => `${k} ${(e.bytes / 1e3).toFixed(0)} kB gz`).join(', ')}`,
    );
  }
  const times = Object.values(outs.get('3d')?.times ?? {});
  if (times.length)
    console.info(
      `near tiles: mean ${(times.reduce((a, b) => a + b, 0) / times.length).toFixed(0)} ms a tile, slowest ${Math.max(...times)} ms`,
    );
  console.info(`\nbuild: ${seconds(t0)} s in all; tiles ${buildS} s`);
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('bench/tiles-build-3d.ts')) await main();
