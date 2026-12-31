import { type CoarseTile, coarseTile } from './coarse';
import { decodeTiled, gunzip, type TiledFile } from './format';
import { decodeTile3d, FAR3D_KIND, loadMeshoptDecoder, TILE3D_KIND } from './geometry3d';
import { decodeLayerTile } from './layers/format';
import type { HeightsExtra } from './layers/terrain/heights';
import type { LayerTile } from './layers/tile';

/**
 * The tile decode worker's protocol (docs/decisions/2026-12-28-shared-basis.md, "The decode
 * worker"; TASK-704): a tile's gzipped file goes to a worker, which gunzips and decodes it and
 * hands back what it decoded as plain objects and typed arrays, their buffers transferred. No three
 * here or in a message: the view makes its GPU objects from the arrays (three-adapter.ts).
 *
 * The handler is a function of its messages (`createTileHandler`), so the worker (tile-worker.ts)
 * and the main-thread fallback (tile-decoder.ts) run the same code, and tests run it without a
 * worker. TASK-736: it loads meshoptimizer's decoder (geometry3d.ts `loadMeshoptDecoder`) before
 * its first decode, so the page loads it in the workers alone.
 */

/** A decoded 3D tile (geometry3d.ts `decodeTile3d`). */
export type DecodedTile3d = ReturnType<typeof decodeTile3d>;

/** A terrain heights tile's block (layers/terrain/heights.ts): its extra and its Int16 values. */
export type HeightsBlock = HeightsExtra & { h: Int16Array };

/** What each kind of request decodes to. */
export interface DecodedOf {
  /** A layer tile (layers/format.ts). */
  layer: LayerTile;
  /** A near 3D tile (`cityflows-tiled-3d`). */
  near3d: DecodedTile3d;
  /** A far 3D tile (`cityflows-tiled-far`). */
  far3d: DecodedTile3d;
  /** A coarse level's tile (coarse.ts), from its layer tile. */
  coarse: CoarseTile;
  /** A terrain heights tile. */
  heights: HeightsBlock;
  /** Any file of the container (format.ts), for an app's own kinds. */
  tiled: TiledFile;
}
export type DecodeKind = keyof DecodedOf;
export const DECODE_KINDS: readonly DecodeKind[] = [
  'layer',
  'near3d',
  'far3d',
  'coarse',
  'heights',
  'tiled',
];

/** Decode a tile of `kind` from its file (after gunzip). Throws on a file of another kind. */
export function decodeTileOf<K extends DecodeKind>(kind: K, raw: Uint8Array): DecodedOf[K] {
  return decoders[kind](raw) as DecodedOf[K];
}

const decoders: { [K in DecodeKind]: (raw: Uint8Array) => DecodedOf[K] } = {
  layer: decodeLayerTile,
  near3d: (raw) => tile3d(raw, TILE3D_KIND),
  far3d: (raw) => tile3d(raw, FAR3D_KIND),
  coarse: (raw) => coarseTile(decodeLayerTile(raw)),
  heights: (raw) => {
    const tile = decodeLayerTile(raw);
    const h = tile.instances.heights?.h?.array;
    if (!(h instanceof Int16Array)) throw new Error(`${tile.layer} ${tile.key}: no heights`);
    return { ...(tile.extra as HeightsExtra), h };
  },
  tiled: (raw) => decodeTiled(raw),
};

function tile3d(raw: Uint8Array, kind: string) {
  const file = decodeTiled(raw);
  if (file.kind !== kind) throw new Error(`Not a ${kind} tile: ${file.kind}`);
  return decodeTile3d(file);
}

/** To a worker: decode a gzipped file (`bytes`, handed over), or cancel a request. */
export type ToWorker =
  | {
      type: 'decode';
      id: number;
      kind: DecodeKind;
      bytes: Uint8Array;
      /** Hand the gzipped bytes back with the answer (`gz`), for a view that keeps them. */
      keepGz?: boolean;
    }
  | { type: 'cancel'; id: number };

/** Milliseconds a request took in its worker: the gunzip, then the decode. */
export interface DecodeMs {
  gunzip: number;
  decode: number;
}

/** From a worker: once it runs (`ready`), then one answer a request. */
export type FromWorker =
  | { type: 'ready' }
  | {
      type: 'done';
      id: number;
      kind: DecodeKind;
      value: DecodedOf[DecodeKind];
      ms: DecodeMs;
      gz?: Uint8Array;
    }
  | { type: 'error'; id: number; name: string; message: string }
  /** Cancelled: decoded no further, nothing delivered. */
  | { type: 'dropped'; id: number };

/** The buffers under every typed array in `value` (plain objects and arrays, walked), each once:
 * what a message hands over. Shared buffers are left out (they are shared, not moved). */
export function transferables(value: unknown, out = new Set<ArrayBuffer>()): ArrayBuffer[] {
  const walk = (v: unknown) => {
    if (!v || typeof v !== 'object') return;
    if (ArrayBuffer.isView(v)) {
      if (v.buffer instanceof ArrayBuffer) out.add(v.buffer);
      return;
    }
    if (v instanceof ArrayBuffer) {
      out.add(v);
      return;
    }
    for (const child of Array.isArray(v) ? v : Object.values(v)) walk(child);
  };
  walk(value);
  return [...out];
}

const now = () => globalThis.performance?.now() ?? Date.now();

/**
 * The handler of a worker's messages: `post` sends an answer and the buffers it hands over. Each
 * decode answers once: `done`, `error` or, when a `cancel` for it came while it ran, `dropped`
 * (checked after the gunzip and after the decode). A cancel for a request not running (done
 * already) is ignored. Nothing is thrown across: a failure is an `error` answer.
 */
export function createTileHandler(post: (message: FromWorker, transfer: Transferable[]) => void) {
  const running = new Set<number>();
  const cancelled = new Set<number>();
  return async function handle(message: ToWorker): Promise<void> {
    if (message.type === 'cancel') {
      if (running.has(message.id)) cancelled.add(message.id);
      return;
    }
    const { id, kind, bytes, keepGz } = message;
    running.add(id);
    try {
      if (!Object.hasOwn(decoders, kind)) throw new Error(`Unknown tile kind ${String(kind)}`);
      await loadMeshoptDecoder();
      const t0 = now();
      const raw = await gunzip(bytes);
      const t1 = now();
      if (cancelled.has(id)) return post({ type: 'dropped', id }, []);
      const value = decodeTileOf(kind, raw);
      const t2 = now();
      if (cancelled.has(id)) return post({ type: 'dropped', id }, []);
      const gz = keepGz ? bytes : undefined;
      post(
        { type: 'done', id, kind, value, ms: { gunzip: t1 - t0, decode: t2 - t1 }, gz },
        transferables([value, gz]),
      );
    } catch (e) {
      const error = e instanceof Error ? e : new Error(String(e));
      post({ type: 'error', id, name: error.name, message: error.message }, []);
    } finally {
      running.delete(id);
      cancelled.delete(id);
    }
  };
}
