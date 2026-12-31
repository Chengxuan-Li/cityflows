import { gunzip } from '../../format';
import type { TileSource } from '../../release';
import { distanceToSquare } from '../../stream3d';
import type { HeightsBlock } from '../../tile-protocol';
import { createLoader } from '../../tiles';
import { decodeLayerTile, type LayerManifest } from '../format';
import { GroundHeights, TERRAIN_HEIGHTS, type HeightsExtra, type HeightsTile } from './heights';

/**
 * Tiled region: the ground's heights in the tiled 3D view, from the `terrain-heights` layer
 * (heights.ts). Its tiles stream on their own (not with the drawn tiles: a drawn tile that waits
 * for its ground must not hold a request the heights need), those round the camera's target first
 * and any a drawn tile waits for (`ready`). Until a point's own tile is in, its height is the
 * nearest tile's, or `fallback`'s (the 3D tiles' height range); a flat place (no layer, or one
 * without tiles) is at 0 everywhere, as before.
 *
 * With a decoder (`GroundOptions.decoder`: the page's tile decoder, tile-decoder.ts) a tile's file
 * is gunzipped and decoded in its workers, and a request no longer wanted is cancelled there too;
 * without one, on the main thread. The heights are the same either way.
 */

/** The ground's height under a point, world metres: the terrain's (layer `terrain-heights`) on a
 * place with terrain, 0 on a flat one. `version` grows whenever a height may have changed (a
 * heights tile came or went), so what was placed on the ground can be placed again. A layer's
 * view is given it (its app's view contract). */
export interface TiledGround {
  at(x: number, z: number): number;
  readonly version: number;
}

/** The heights tiles kept at most, and asked for at once (TASK-737: waiting together in the
 * source's queue, which reads neighbours in one request; view3d.ts `IN_FLIGHT`). */
const KEPT = 64;
const IN_FLIGHT = 64;

export interface TiledGroundSource extends TiledGround {
  /** Whether the place has terrain: null until the layer's manifest is read. */
  readonly terrain: boolean | null;
  /** The height at (`x`, `z`) and whether its own tile gave it (false: a stand-in). */
  sample(x: number, z: number): { h: number; exact: boolean };
  /** Once a frame: the tiles within `reachM` of (`x`, `z`), nearest first. */
  want(x: number, z: number, reachM: number): void;
  /** Resolves once the heights under the square are in (or failed, or the place is flat). */
  ready(square: { minX: number; minZ: number; maxX: number; maxZ: number }): Promise<void>;
  error(): string | null;
}

/** A heights tile's block from its gzipped file, on the main thread. */
async function heightsHere(gz: Uint8Array, path: string): Promise<HeightsBlock> {
  const tile = decodeLayerTile(await gunzip(gz));
  const h = tile.instances.heights?.h?.array;
  if (!(h instanceof Int16Array)) throw new Error(`${path}: no heights`);
  return { ...(tile.extra as HeightsExtra), h };
}

/** What the ground needs of a tile decoder: tile-decoder.ts `TileDecoder` is one. */
export interface GroundDecoder {
  decode(
    kind: 'heights',
    bytes: Uint8Array,
    options: { priority?: () => number; signal?: AbortSignal },
  ): Promise<{ value: HeightsBlock }>;
}

export interface GroundOptions {
  /** Decodes the heights tiles; without one, they decode here. The bytes each read of the source
   * gives are handed over (a worker's transfer detaches them): its own bytes, as a fetch's. */
  decoder?: GroundDecoder;
}

export function createGround(
  sourceReady: Promise<TileSource>,
  fallback: () => number | null,
  options: GroundOptions = {},
): TiledGroundSource {
  const { decoder } = options;
  let terrain: boolean | null = null;
  let heights: GroundHeights | null = null;
  let manifest: LayerManifest | null = null;
  let error: string | null = null;
  let squares: { key: string; minX: number; minZ: number; maxX: number; maxZ: number }[] = [];
  /** Keys a drawn tile waits for, and the waits. */
  const pinned = new Map<string, number>();
  const waits = new Set<{ keys: string[]; resolve: () => void }>();
  const failed = new Set<string>();
  let around: string[] = [];
  let at = { x: 0, z: 0 };
  let lastWanted = '';

  const settle = () => {
    for (const wait of waits)
      if (wait.keys.every((k) => heights!.has(k) || failed.has(k))) {
        waits.delete(wait);
        for (const k of wait.keys) {
          const n = (pinned.get(k) ?? 1) - 1;
          if (n > 0) pinned.set(k, n);
          else pinned.delete(k);
        }
        wait.resolve();
      }
  };

  const loader = createLoader<HeightsTile>({
    cap: KEPT,
    maxInFlight: IN_FLIGHT,
    load: async (key, signal) => {
      const path = `layers/${TERRAIN_HEIGHTS}/${key}.bin.gz`;
      const source = await sourceReady;
      // First of all the page's requests: what a drawn tile waits for, then nearest the target.
      const priority = () => {
        if (pinned.has(key)) return -2e9;
        const s = squares.find((q) => q.key === key);
        return around.includes(key) && s ? distanceToSquare(s, at.x, at.z) : Infinity;
      };
      const gz = await source.bytes(path, priority);
      // With a decoder, in its workers (tile-protocol.ts `heights`: the same block and checks).
      const { h, ...extra } = decoder
        ? (await decoder.decode('heights', gz, { priority, signal })).value
        : await heightsHere(gz, path);
      const [c, r] = key.split('-').map(Number) as [number, number];
      const m = manifest!;
      const minX = m.origin.x + c * m.tileM,
        minZ = m.origin.z + r * m.tileM;
      const value: HeightsTile = {
        ...extra,
        key,
        h,
        square: { minX, minZ, maxX: minX + m.tileM, maxZ: minZ + m.tileM },
      };
      return { value, bytes: h.byteLength };
    },
    onLoad: (_, tile) => {
      failed.delete(tile.key);
      heights!.add(tile);
      settle();
    },
    onEvict: (key) => heights!.remove(key),
    onError: (key, e) => {
      failed.add(key);
      error = `${TERRAIN_HEIGHTS} ${key}: ${String(e)}`;
      settle();
    },
  });

  const pump = () => {
    if (!terrain) return;
    const order = [...pinned.keys(), ...around.filter((k) => !pinned.has(k))];
    const key = order.join();
    if (key === lastWanted) return;
    lastWanted = key;
    loader.want(order);
  };

  /** The heights tiles' squares, from the manifest as it stands (a release's fills in as its packs
   * open round the camera). */
  const index = (m: LayerManifest) => {
    squares = Object.keys(m.tiles).map((key) => {
      const [c, r] = key.split('-').map(Number) as [number, number];
      const minX = m.origin.x + c * m.tileM,
        minZ = m.origin.z + r * m.tileM;
      return { key, minX, minZ, maxX: minX + m.tileM, maxZ: minZ + m.tileM };
    });
  };
  const known = sourceReady
    .then(async (source) => {
      const m = await source.json<LayerManifest>(`layers/${TERRAIN_HEIGHTS}/manifest.json`);
      return { source, m };
    })
    .catch(() => ({ source: null, m: null }))
    .then(({ source, m }) => {
      // A release lists the layer only where a pack has heights tiles.
      if (!m || (!source?.lazy && !Object.keys(m.tiles).length)) {
        terrain = false;
        return;
      }
      manifest = m;
      heights = new GroundHeights({ origin: m.origin, tileM: m.tileM });
      index(m);
      source?.onChange(() => {
        index(m);
        lastWanted = '';
      });
      terrain = true;
      pump();
    });

  const sample = (x: number, z: number) => {
    if (!terrain) return { h: 0, exact: terrain === false };
    const got = heights!.sample(x, z);
    if (got) return got;
    return { h: fallback() ?? 0, exact: false };
  };

  return {
    get terrain() {
      return terrain;
    },
    get version() {
      return heights?.version ?? 0;
    },
    at: (x, z) => sample(x, z).h,
    sample,
    want(x, z, reachM) {
      at = { x, z };
      if (!terrain) return;
      around = squares
        .map((s) => ({ key: s.key, d: distanceToSquare(s, x, z) }))
        .filter((s) => s.d <= reachM)
        .sort((a, b) => a.d - b.d || (a.key < b.key ? -1 : 1))
        .slice(0, KEPT / 2)
        .map((s) => s.key);
      pump();
    },
    async ready(square) {
      await known;
      if (!terrain) return;
      const keys = squares
        .filter(
          (s) =>
            s.minX < square.maxX &&
            s.maxX > square.minX &&
            s.minZ < square.maxZ &&
            s.maxZ > square.minZ,
        )
        .map((s) => s.key)
        .filter((k) => !heights!.has(k) && !failed.has(k));
      if (!keys.length) return;
      await new Promise<void>((resolve) => {
        for (const k of keys) pinned.set(k, (pinned.get(k) ?? 0) + 1);
        waits.add({ keys, resolve });
        pump();
      });
    },
    error: () => error,
  };
}
