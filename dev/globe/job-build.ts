// Prototype (not for main): the job that makes a tile's own view. First the buildings on simple
// ground (the first view); then the roads painted on the ground and the trees.
import type { BufferAttribute, BufferGeometry } from 'three';
import { buildContext, type SourceRange } from '../../src/render3d/context';
import { smoothFacadeNormals } from '../../src/render3d/facade-normals';
import { createTerrain, type Terrain } from '../../src/render3d/terrain';
import { roofRegion } from '../../src/render3d/roof-finish';
import { buildingPieces } from '../../src/render3d/roofs';
import { mapPalettes } from '../../src/render/style';
import type { ContextAreaFeature } from '../../src/schema/city';
import { assembleBuildings, neighboursNeeded, type Pick, type TileBuildings } from './assemble';
import { checkpoint } from './cancel';
import { builtOnUrban } from './coarse';
import { transferOf } from './cache';
import {
  groundMesh,
  paintGround,
  paintRegion,
  paintRoads,
  plantTrees,
  terrainGrid,
} from './ground';
import { RefList, tableOf, type IdTable } from './ids';
import { lightGround, lighten } from './layout';
import { paintedBuildings, paintingBytes, paintingOf, takeColours, type Painting } from './palette';
import { EXTENT, decodeLayer, readTile, tileFrame, type TileFrame, type TileId } from './overture';
import type { TileReport } from './patch-report';
import type { TilePatches } from './patches';
import { readAs, usesOf, type Uses } from './rebuild';
import { roomsOf } from './replace';
import { paintKey, sheetsAt, type Sheets } from './sheets';
import { generatorsOf, mustHave, skipped, storeTile, storedTile, used, viewKey } from './stored';
import {
  baseFor,
  decodedMs,
  heightAt,
  Refused,
  isLate,
  loadBase,
  loadBuildings,
  loadHeights,
  post,
  request,
} from './worker-data';

export interface BuildJob {
  type: 'build';
  id: number;
  tile: TileId;
  /** `near`: walls with windows, a finer ground texture, every tree. `far`: plain blocks. */
  detail: 'near' | 'far';
  sheets: Sheets;
  /** Those that touch the tile. */
  patches?: TilePatches;
  release: string;
  useCache: boolean;
  texturePx: number;
  /** It is drawn already, but for something that did not come: nothing is sent if that does not come now
   * either, and the job fails. */
  whole?: boolean;
}

export interface Packed {
  attributes: Record<string, { array: ArrayBufferView; itemSize: number; normalized: boolean }>;
  index?: ArrayBufferView;
  /** The building each vertex was made from (ids.ts). */
  ids?: IdTable;
  /** What the rows of its vertices stand for: the colours of its walls and roofs. */
  painting?: Painting;
  /** What the numbers of the attribute `surface` stand for (layout.ts `lighten`). */
  surfaces?: Float32Array<ArrayBuffer>;
  /** Where each range of `ids` has its triangles and surfaces (replace.ts `roomsOf`); as it is posted,
   * not stored. */
  rooms?: Uint32Array;
}

export interface TileStats {
  cache: 'hit' | 'miss';
  /** Milliseconds, from the job's start in the worker. */
  firstMs: number;
  completeMs?: number;
  fetchMs: number;
  decodeMs: number;
  assembleMs: number;
  terrainMs: number;
  buildMs: number;
  groundMs: number;
  /** Waiting for the roads' tile after the first view, and decoding and painting it. */
  roadsWaitMs?: number;
  roadsMs?: number;
  treesMs?: number;
  buildings: number;
  parts: number;
  joined: number;
  osm: number;
  other: number;
  datasets: Record<string, number>;
  triangles: number;
  bytes: number;
  segments?: number;
  trees?: number;
  /** Of a zoom-14 tile: coarse.ts `builtOnUrban`. */
  builtOnUrban?: number;
}

type LightGround = ReturnType<typeof lightGround<ReturnType<typeof groundMesh>>>;

interface Stored {
  buildings: Packed;
  ground: LightGround;
  picks: Pick[];
  patches: TileReport;
  uses: Uses;
  trees: Float32Array;
  texture: Blob;
  stats: TileStats;
}

function pack(geometry: BufferGeometry, sources: readonly SourceRange[]): Packed {
  const attributes: Packed['attributes'] = {};
  for (const [name, attribute] of Object.entries(geometry.attributes)) {
    const a = attribute as BufferAttribute;
    attributes[name] = { array: a.array, itemSize: a.itemSize, normalized: a.normalized };
  }
  return {
    attributes,
    ...(geometry.index && { index: geometry.index.array }),
    ids: tableOf(sources, 'vertex', new RefList()),
  };
}

/** Says how high over its building's foot each corner of a plain block is, which the app says of walls
 * with windows only: the Model look shades a wall toward the street by it, and one that says nothing
 * is as dark all the way up as at its foot. */
function measureHeights(attributes: Packed['attributes'], sources: readonly SourceRange[]) {
  const position = attributes.position!.array as Float32Array,
    info = attributes.windowInfo!.array as Float32Array;
  for (const { start, count } of sources) {
    let foot = Infinity;
    for (let i = start; i < start + count; i++) foot = Math.min(foot, position[i * 3 + 1]!);
    for (let i = start; i < start + count; i++) info[i * 3 + 1] = position[i * 3 + 1]! - foot;
  }
}

/** The vertices, not 0, of the undersides of plain blocks that stand on the ground: their walls and
 * plinths go down into it all round (context.ts), so nobody sees them. A building of which a piece is
 * a roof on posts, or begins higher up, keeps its own. */
function undersides(
  normal: Float32Array,
  sources: readonly SourceRange[],
  features: readonly ContextAreaFeature[],
) {
  const stands = ({ sub, minHeightM = 0 }: ContextAreaFeature) => sub !== 'roof' && minHeightM <= 0;
  const standing = new Set(
    features.filter((feature) => buildingPieces(feature).every(stands)).map(({ ref }) => ref),
  );
  const hidden = new Uint8Array(normal.length / 3);
  for (const { ref, start, count } of sources)
    if (standing.has(ref))
      for (let i = start; i < start + count; i++) hidden[i] = Number(normal[i * 3 + 1]! < -0.99);
  return hidden;
}

/** A tile's buildings (`assembleBuildings`) as one mesh, and that mesh packed with the table of its
 * buildings and the rows of their colours (palette.ts), painted by the rules of `key` (`paintKey`).
 * `near`: walls with windows and roofs as they are shaped; `far`: plain blocks. */
export function buildingMesh(
  frame: TileFrame,
  assembled: { features: readonly ContextAreaFeature[]; picks: readonly Pick[] },
  terrain: Terrain,
  detail: 'near' | 'far',
  key: string,
) {
  const region = roofRegion(undefined, frame.origin);
  const context = buildContext(
    assembled.features,
    terrain,
    false,
    mapPalettes.light,
    undefined,
    false,
    region,
    false,
  );
  const near = detail === 'near';
  const geometry = near ? context.detailedBuildings : context.buildings;
  (near ? context.buildings : context.detailedBuildings).dispose();
  context.ground.dispose();
  // The Model city look lights curved walls by these (style-pass.ts would add them on the main
  // thread, after the buffers here are released).
  // A tile without buildings has an empty geometry.
  if (geometry.getAttribute('normal')) smoothFacadeNormals(geometry);
  const sources = near ? context.sources.detailed : context.sources.buildings;
  const packed = pack(geometry, sources);
  if (geometry.getAttribute('normal')) {
    const buildings = paintedBuildings(frame, assembled, { roofs: context.roofs });
    packed.painting = paintingOf(key, region, buildings);
    if (!near) measureHeights(packed.attributes, sources);
    takeColours(packed.attributes, sources, packed.painting, !near);
    const normal = geometry.getAttribute('normal').array as Float32Array;
    const hidden = near ? undefined : undersides(normal, sources, assembled.features);
    return { geometry, packed: { ...packed, ...lighten(packed, !near, hidden) } };
  }
  return { geometry, packed };
}

const buffersOf = (packed: Packed) => [
  ...Object.values(packed.attributes).map((a) => a.array.buffer as ArrayBuffer),
  ...(packed.index ? [packed.index.buffer as ArrayBuffer] : []),
  ...(packed.ids ? [packed.ids.ranges.buffer as ArrayBuffer] : []),
  ...(packed.painting
    ? [packed.painting.texels.buffer as ArrayBuffer, packed.painting.fixed.buffer as ArrayBuffer]
    : []),
  ...(packed.surfaces ? [packed.surfaces.buffer] : []),
];

/** Bytes a tile's buildings hold: on the GPU, and what their colours are worked out from. */
export const packedBytes = (packed: Packed) => {
  const { painting } = packed;
  return (
    buffersOf(packed).reduce((sum, buffer) => sum + buffer.byteLength, 0) +
    // Its rows are among the buffers already, once.
    (painting ? paintingBytes(painting) - painting.texels.byteLength : 0)
  );
};

export const copyOf = (packed: Packed): Packed => {
  const copy = <T extends ArrayBufferView>(view: T) =>
    new (view.constructor as new (b: ArrayBuffer) => T)((view.buffer as ArrayBuffer).slice(0));
  return {
    attributes: Object.fromEntries(
      Object.entries(packed.attributes).map(([name, a]) => [name, { ...a, array: copy(a.array) }]),
    ),
    ...(packed.index && { index: copy(packed.index) }),
    ...(packed.ids && { ids: { ...packed.ids, ranges: copy(packed.ids.ranges) } }),
    ...(packed.painting && {
      painting: {
        ...packed.painting,
        texels: copy(packed.painting.texels),
        fixed: copy(packed.painting.fixed),
      },
    }),
    ...(packed.surfaces && { surfaces: copy(packed.surfaces) }),
  };
};

/** The tiles beside one whose buildings its own reach into. None is past the date line, as for the near
 * detail (overture.ts `tilesRound`): a building that is cut there stays cut. */
export const neighboursOf = (tile: TileId, own: TileBuildings): TileId[] =>
  neighboursNeeded(tile, own)
    .map(([dx, dy]) => ({ z: tile.z, x: tile.x + dx, y: tile.y + dy }))
    .filter(({ z, x, y }) => Math.min(x, y) >= 0 && Math.max(x, y) < 2 ** z);

/** Makes a tile's own view and posts it in two steps, `first` and `complete`. */
export async function build(job: BuildJob) {
  const start = performance.now();
  const since = () => performance.now() - start;
  const { tile, detail } = job;
  const level = detail === 'near' ? 'L1' : 'L1-plain';
  const sheets = sheetsAt(job.sheets, level);
  const frame = tileFrame(tile);
  const key = job.useCache ? await viewKey(level, tile, job, job.texturePx) : undefined;
  if (key) {
    const ready = await storedTile(key, async (hit: Stored) => {
      mustHave(hit, 'buildings', 'ground', 'picks', 'patches', 'uses', 'trees', 'stats');
      const bitmap = await createImageBitmap(hit.texture);
      const rooms = roomsOf(hit.buildings);
      return { hit, rooms, bitmap, transfer: transferOf([bitmap, hit.buildings, hit.ground]) };
    });
    if (ready) {
      const { hit, rooms, bitmap, transfer } = ready;
      await checkpoint(job.id);
      const stats: TileStats = {
        ...hit.stats,
        cache: 'hit',
        firstMs: since(),
        completeMs: since(),
      };
      post(
        {
          type: 'first',
          id: job.id,
          tile,
          buildings: { ...hit.buildings, rooms },
          ground: hit.ground,
          bitmap,
          picks: hit.picks,
          patches: hit.patches,
          uses: hit.uses,
          stats,
        },
        transfer,
      );
      post({ type: 'complete', id: job.id, tile, trees: hit.trees, stats, short: false }, [
        hit.trees.buffer as ArrayBuffer,
      ]);
      await used(key);
      return;
    }
  }

  // Everything the tile needs from the network, at once; the roads are used after the first view.
  const parent = { z: 13, x: tile.x >> 1, y: tile.y >> 1 };
  const decodedBefore = decodedMs();
  /** False once something the tile is made of could not be read: it is drawn, and not stored. */
  let whole = true;
  /** It may come later: the page asks for the tile again. Where all of it is of archives that are gone,
   * those: it may come if they are back. */
  let short: boolean | string[] = false;
  const without =
    <T>(theme: string, nothing: T) =>
    (error: unknown) => {
      if (job.whole) throw error;
      whole = false;
      if (isLate(error)) short = true;
      else if (error instanceof Refused && short !== true)
        short = [...new Set([...(short || []), theme])];
      return nothing;
    };
  const roads = request(job.id, 'transportation', tile).catch(without('transportation', undefined));
  const [own, base] = await Promise.all([
    loadBuildings(job.id, tile),
    loadBase(job.id, parent),
    loadHeights(tile),
    ...(job.whole ? [roads] : []),
  ]);
  const neighbours = await Promise.all(
    neighboursOf(tile, own).map((beside) =>
      loadBuildings(job.id, beside).catch(
        without<TileBuildings>('buildings', { buildings: [], parts: [] }),
      ),
    ),
  );
  await checkpoint(job.id);
  const decodeMs = decodedMs() - decodedBefore;
  // Waiting for the network (and for tiles another job is decoding).
  const fetchMs = since() - decodeMs;

  let mark = performance.now();
  const lap = () => {
    const now = performance.now(),
      took = now - mark;
    mark = now;
    return took;
  };
  const { patches, hash } = job.patches ?? { patches: [], hash: '' };
  const assembled = assembleBuildings(frame, own, neighbours, sheets, patches);
  const patched: TileReport = { hash, ...assembled.patches };
  const assembleMs = lap();
  await checkpoint(job.id);
  const grid = terrainGrid(frame, heightAt);
  const uses = {
    ...usesOf(frame, assembled.picks, { sheets, patches }, generatorsOf(level)),
    read: readAs(assembled, grid),
  };
  const terrain = createTerrain(grid, []);
  const mesh = lightGround(groundMesh(frame, terrain.groundAt));
  const terrainMs = lap();
  await checkpoint(job.id);
  const { packed: buildings } = buildingMesh(
    frame,
    assembled,
    terrain,
    detail,
    paintKey(sheets, tile, patches),
  );
  const buildMs = lap();
  await checkpoint(job.id);

  const k = job.texturePx / EXTENT;
  const canvas = new OffscreenCanvas(job.texturePx, job.texturePx);
  const painter = {
    ctx: canvas.getContext('2d')!,
    k,
    x0: tile.x * EXTENT,
    y0: tile.y * EXTENT,
  };
  const layers = baseFor(base, tile);
  paintGround(painter, frame, layers);
  paintRegion(painter, frame, sheets.region);
  const firstBitmap = await createImageBitmap(canvas);
  const groundMs = lap();

  const stats: TileStats = {
    cache: 'miss',
    firstMs: since(),
    fetchMs,
    decodeMs,
    assembleMs,
    terrainMs,
    buildMs,
    groundMs,
    buildings: assembled.counts.buildings,
    parts: assembled.counts.parts,
    joined: assembled.counts.joined,
    osm: assembled.counts.osm,
    other: assembled.counts.other,
    datasets: assembled.datasets,
    triangles: ((buildings.index as Uint32Array | undefined)?.length ?? 0) / 3,
    bytes: packedBytes(buildings),
    builtOnUrban: builtOnUrban(tile, own.buildings, layers),
  };
  const kept = key ? copyOf(buildings) : undefined;
  const groundKept = key
    ? { ...mesh, positions: mesh.positions.slice(), normals: mesh.normals.slice() }
    : undefined;
  post(
    {
      type: 'first',
      id: job.id,
      tile,
      buildings: { ...buildings, rooms: roomsOf(buildings) },
      ground: mesh,
      bitmap: firstBitmap,
      picks: assembled.picks,
      patches: patched,
      uses,
      stats,
    },
    [
      firstBitmap,
      ...buffersOf(buildings),
      mesh.positions.buffer as ArrayBuffer,
      mesh.normals.buffer as ArrayBuffer,
    ],
  );

  // After the first view: roads on the ground, then trees.
  mark = performance.now();
  const got = await roads;
  await checkpoint(job.id);
  stats.roadsWaitMs = lap();
  const segments = got ? decodeLayer(readTile(got), 'segment', tile) : [];
  stats.segments = paintRoads(painter, frame, segments);
  paintRegion(painter, frame, sheets.region);
  const bitmap = await createImageBitmap(canvas);
  stats.roadsMs = lap();
  await checkpoint(job.id);

  const maskPx = 512;
  const maskCanvas = new OffscreenCanvas(maskPx, maskPx);
  const mask = {
    ctx: maskCanvas.getContext('2d', { willReadFrequently: true })!,
    k: maskPx / EXTENT,
    x0: painter.x0,
    y0: painter.y0,
  };
  paintGround(mask, frame, layers, true);
  paintRoads(mask, frame, segments, true);
  mask.ctx.fillStyle = '#000';
  const half = frame.sideM / 2,
    toPx = maskPx / frame.sideM;
  for (const feature of assembled.features) {
    mask.ctx.beginPath();
    feature.rings[0]!.forEach((p, i) =>
      i
        ? mask.ctx.lineTo((p.x + half) * toPx, (p.y + half) * toPx)
        : mask.ctx.moveTo((p.x + half) * toPx, (p.y + half) * toPx),
    );
    mask.ctx.fill();
    mask.ctx.lineWidth = 3;
    mask.ctx.strokeStyle = '#000';
    mask.ctx.stroke();
  }
  const planted = plantTrees(
    frame,
    mask.ctx.getImageData(0, 0, maskPx, maskPx).data,
    maskPx,
    layers.land,
    terrain.groundAt,
    detail === 'near' ? 22 : 44,
    detail === 'near' ? 30000 : 9000,
  );
  stats.treesMs = lap();
  stats.trees = planted.trees.length / 5;
  stats.completeMs = since();
  const { trees } = planted;
  const store = key && whole && kept && groundKept;
  const treesKept = store ? trees.slice() : trees;
  post({ type: 'complete', id: job.id, tile, bitmap, trees, stats, short }, [
    bitmap,
    trees.buffer as ArrayBuffer,
  ]);
  // Last: nothing on the page waits for it. This worker's next job does (worker.ts).
  if (key && !store) skipped();
  if (store)
    await storeTile(key, tile, async (): Promise<Stored> => {
      const texture = await canvas.convertToBlob({ type: 'image/webp', quality: 0.92 });
      const { picks } = assembled;
      return {
        buildings: kept,
        ground: groundKept,
        picks,
        patches: patched,
        uses,
        trees: treesKept,
        texture,
        stats,
      };
    });
}
