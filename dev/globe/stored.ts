// Prototype (not for main): what the browser keeps of a tile, and under which key. The page asks by
// the key whether a tile is stored; the jobs read it and store it (cache.ts). Whatever goes wrong
// with the store, the tile is made without it.
import { REVISION } from 'three';
import {
  GENERATOR,
  HEIGHTS,
  cacheGet,
  cachePut,
  contentKey,
  packTile,
  tileGet,
  touch,
  unpackTile,
} from './cache';
import { inTime } from './in-time';
import type { DetailOptions } from './detail';
import type { TileId } from './overture';
import type { TilePatches } from './patches';
import { zoomOf, type Level } from './select';
import { nearKey, shapeKey, sheetsAt, type Sheets } from './sheets';

/** The versions of the code that makes a tile, raised by hand when what it makes changes. One that is
 * not raised gives a tile as older code made it. */
export const versions = {
  /** What is read of a map object: overture.ts `factsOf`, assemble.ts and its `Pick`. */
  facts: '2',
  /** How buffers are laid out, and all that is not named here. */
  layout: GENERATOR,
  /** A tile's own view (job-build.ts). */
  view: '1',
  /** Coarse tiles but for their boxes, which are never stored (job-coarse.ts). */
  coarse: '1',
  /** The near detail (detail.ts, and job-detail.ts with what it reads). */
  detail: '1',
};

/** What a tile is made from, besides the options of its job. */
export interface Basis {
  release: string;
  /** The page's, not yet as they hold at the level. */
  sheets: Sheets;
  /** Those that touch the tile; none without it. */
  patches?: TilePatches;
}

/** The key of a tile's own view, or of a coarse tile. Colours are rows of a texture that are painted
 * anew (palette.ts), so the rules that only paint are not in it. Nor are a coarse tile's patches: only
 * its boxes have their shapes, and those are not stored. */
export function viewKey(
  level: Exclude<Level, 'N'>,
  tile: TileId,
  { release, sheets, patches }: Basis,
  texturePx: number,
) {
  const { facts, layout, view, coarse } = versions;
  return contentKey({
    release,
    tile,
    level,
    sheets: shapeKey(sheetsAt(sheets, level), tile),
    generators: {
      facts,
      layout,
      ...(zoomOf(level) < 14 ? { coarse } : { view }),
      heights: HEIGHTS,
      three: REVISION,
      texturePx: String(texturePx),
    },
    patches: zoomOf(level) < 14 ? '' : (patches?.hash ?? ''),
  });
}

/** The keys of a tile's near detail: one, or with `quarters` one for each quarter, from 0 to 3 whatever
 * the order they are built in. Its colours are in its vertices, so all the rules it reads are in them.
 * Undefined where there can be none. */
export async function nearKeys(
  tile: TileId,
  { release, sheets, patches }: Basis,
  { layers, cells, landCover, crowns, quarters }: DetailOptions,
): Promise<string[] | undefined> {
  const { facts, layout, detail } = versions;
  const units = quarters ? [0, 1, 2, 3].map((quarter) => `quarter ${quarter}`) : ['tile'];
  const keys = await Promise.all(
    units.map((unit) =>
      contentKey({
        release,
        tile,
        level: 'N',
        sheets: nearKey(sheetsAt(sheets, 'N'), tile),
        generators: {
          facts,
          layout,
          detail,
          heights: HEIGHTS,
          three: REVISION,
          unit,
          layers: [...layers].sort().join(),
          cells: String(cells),
          landCover: String(landCover),
          crowns,
        },
        patches: patches?.hash ?? '',
      }),
    ),
  );
  return keys.every((key) => key !== undefined) ? keys : undefined;
}

/** The browser's store is waited for no longer than this, milliseconds. */
const STORE_MS = 3000;

/** A stored tile. It is not marked as used, since that waits for the other workers' writing: the job
 * calls `used` once the tile is posted. */
export async function storedTile<T extends object>(key: string): Promise<T | undefined> {
  const bytes = await inTime(
    (signal) => cacheGet<Uint8Array<ArrayBuffer>>(key, signal),
    STORE_MS,
    undefined,
  );
  if (!bytes) return undefined;
  try {
    return await unpackTile<T>(bytes);
  } catch {
    // It says so, and drops the entry.
    return inTime((signal) => tileGet<T>(key, signal), STORE_MS, undefined);
  }
}

/** Marks a stored tile as used now. */
export const used = (key: string) => inTime((signal) => touch(key, signal), STORE_MS, undefined);

let last: Promise<void> = Promise.resolve();
/** The end of the storing that is under way. A worker waits for it before its next job: while that
 * runs without a pause nothing can close the store, and every other worker's reads would wait. */
export const storing = () => last;

/** Stores what was made of a tile (`packTile` says of what kind it may be). To be called once the
 * tile is posted, with buffers that did not go with it. It never fails. */
export function storeTile(key: string, tile: TileId, value: () => object | Promise<object>) {
  last = (async () => {
    try {
      const bytes = await packTile(tile, await value());
      const put = (signal: AbortSignal) =>
        cachePut(key, bytes, bytes.byteLength, undefined, signal);
      await inTime(put, STORE_MS, undefined);
    } catch (error) {
      console.warn('globe cache: a tile was not stored', error);
    }
  })();
  return last;
}
