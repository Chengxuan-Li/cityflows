// Prototype (not for main): what the browser keeps of a tile, and under which key. The page asks by
// the key whether a tile is stored; the jobs read it and store it (cache.ts). Whatever goes wrong
// with the store, the tile is made without it.
import { REVISION } from 'three';
import {
  GENERATOR,
  HEIGHTS,
  cacheDrop,
  cacheGet,
  cachePut,
  causeOf,
  contentKey,
  packTile,
  touch,
  unpackTile,
} from './cache';
import { inTime } from './in-time';
import type { DetailOptions } from './detail';
import { lanesVersion } from './lanes';
import type { TileId } from './overture';
import type { TilePatches } from './patches';
import { zoomOf, type Level } from './select';
import { nearKey, patchVersion, shapeKey, sheetsAt, type Sheets } from './sheets';

/** The versions of the code that makes a tile, raised by hand when what it makes changes. One that is
 * not raised gives a tile as older code made it. */
export const versions = {
  /** What is read of a map object: overture.ts `factsOf`, assemble.ts and its `Pick`, and the record
   * made of those (rebuild.ts `Uses`). */
  facts: '4',
  /** How buffers are laid out, and all that is not named here. */
  layout: GENERATOR,
  /** A tile's own view (job-build.ts), and that its buildings are kept beside it (facts.ts). */
  view: '3',
  /** Coarse tiles but for their boxes, which are never stored (job-coarse.ts). */
  coarse: '1',
  /** The near detail (detail.ts, near-live.ts, near-local.ts and what they build by, skirt.ts, and
   * job-detail.ts with what it reads). */
  detail: '13',
};

/** The versions of what makes a tile of a level: part of its key, and of its record (rebuild.ts). */
export function generatorsOf(level: Level): Record<string, string> {
  const { facts, layout, view, coarse, detail } = versions;
  const own: Record<string, string> =
    level === 'N' ? { detail, lanes: lanesVersion } : zoomOf(level) < 14 ? { coarse } : { view };
  return { facts, layout, ...own, heights: HEIGHTS, three: REVISION };
}

/** What a tile is made from, besides the options of its job. */
export interface Basis {
  release: string;
  /** The page's, not yet as they hold at the level. */
  sheets: Sheets;
  /** Those that touch the tile (patches.ts `PatchSet.at`), of the near detail `PatchSet.round`; none
   * without it. */
  patches?: TilePatches;
}

/** The key of a tile's own view, or of a coarse tile. Colours are rows of a texture that are painted
 * anew (palette.ts), so the rules that only paint are not in it, nor what patches say of paint. Nor are
 * a coarse tile's patches: only its boxes have their shapes, and those are not stored. */
export function viewKey(
  level: Exclude<Level, 'N'>,
  tile: TileId,
  { release, sheets, patches }: Basis,
  texturePx: number,
) {
  return contentKey({
    release,
    tile,
    level,
    sheets: shapeKey(sheetsAt(sheets, level), tile),
    generators: { ...generatorsOf(level), texturePx: String(texturePx) },
    patches: zoomOf(level) < 14 ? '' : patchVersion(patches?.patches ?? []),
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
  const units = quarters ? [0, 1, 2, 3].map((quarter) => `quarter ${quarter}`) : ['tile'];
  const keys = await Promise.all(
    units.map((unit) =>
      contentKey({
        release,
        tile,
        level: 'N',
        sheets: nearKey(sheetsAt(sheets, 'N'), tile),
        generators: {
          ...generatorsOf('N'),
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

// --- Reading and storing ---

/** What became of what was asked of the store, and of what was given to it. */
export interface StoreCounts {
  /** Values stored, read back, and asked for in vain. */
  stored: number;
  read: number;
  missed: number;
  /** Not stored, or not read although it may be there: the store refused or took too long. */
  refused: number;
  /** Drawn and deliberately not stored: made without something that may be there the next time. */
  skipped: number;
}
export interface StoreNews extends StoreCounts {
  /** What went wrong, each cause once. */
  causes: string[];
}
/** A worker's news for the page. */
export interface StoreMessage {
  type: 'store';
  id: number;
  news: StoreNews;
}
const counts = ['stored', 'read', 'missed', 'refused', 'skipped'] as const;
export const noNews = (): StoreNews => ({
  ...{ stored: 0, read: 0, missed: 0, refused: 0, skipped: 0 },
  causes: [],
});
let news = noNews();

/** Adds news to news. */
export function addNews(to: StoreNews, more: StoreNews) {
  for (const name of counts) to[name] += more[name];
  for (const cause of more.causes) if (!to.causes.includes(cause)) to.causes.push(cause);
}
/** What happened in this thread since this was last called; undefined if nothing did. A worker sends it
 * to the page, which says each cause once (tiles.ts). */
export function takeNews(): StoreNews | undefined {
  if (!news.causes.length && !counts.some((name) => news[name])) return undefined;
  const taken = news;
  news = noNews();
  return taken;
}
function wentWrong(cause: string) {
  if (!news.causes.includes(cause)) news.causes.push(cause);
}
/** The store refused, or took too long. */
export function refused(cause: string) {
  news.refused++;
  wentWrong(cause);
}
/** A tile is drawn, and not to be stored: it lacks something. */
export const skipped = () => void news.skipped++;

/** The browser's store is waited for no longer than this, milliseconds. */
const STORE_MS = 3000;
const LATE = `took longer than ${STORE_MS / 1000} s`;

/** A stored value as `prepare` makes it ready, or undefined. One that cannot be read or used is dropped, so
 * that it is made again: `prepare` does all that may fail for what the value is, and posts nothing. The
 * value is not marked as used, since that waits for the other workers' writing: `used` does it. */
export async function storedBytes<R>(
  key: string,
  prepare: (bytes: Uint8Array<ArrayBuffer>) => R | Promise<R>,
): Promise<R | undefined> {
  const bytes = await inTime<Uint8Array<ArrayBuffer> | string | undefined>(
    (signal) => cacheGet(key, signal),
    STORE_MS,
    LATE,
  );
  if (typeof bytes === 'string') {
    refused(`reading ${LATE}`);
    return undefined;
  }
  if (!bytes) {
    news.missed++;
    return undefined;
  }
  try {
    const ready = await prepare(bytes);
    news.read++;
    return ready;
  } catch (error) {
    news.missed++;
    wentWrong(`a stored entry could not be used (${causeOf(error)})`);
    // A store that refuses keeps the entry; the tile is made all the same.
    await inTime((signal) => cacheDrop(key, signal), STORE_MS, undefined);
    return undefined;
  }
}

/** `storedBytes` of a tile (`storeTile`). */
export const storedTile = <T extends object, R>(
  key: string,
  prepare: (tile: T) => R | Promise<R>,
) => storedBytes(key, async (bytes) => prepare(await unpackTile<T>(bytes)));

/** Throws if a stored value lacks something: older code made it, and no version was raised. */
export function mustHave<T extends object>(value: T, ...names: (keyof T & string)[]) {
  for (const name of names)
    if (value[name] === undefined || value[name] === null) throw new Error(`it has no ${name}`);
}

let last: Promise<unknown> = Promise.resolve();
/** The end of the writing that is under way. A worker waits for it before its next job: while that
 * runs without a pause nothing can close the store, and every other worker's reads would wait. */
export const storing = () => last;

/** Marks a stored tile as used now. */
export const used = (key: string) =>
  (last = inTime((signal) => touch(key, signal), STORE_MS, undefined));

/** Stores bytes; gives whether they are stored. It never fails. */
export async function storeBytes(key: string, bytes: Uint8Array<ArrayBuffer>) {
  const why = await inTime(
    (signal) => cachePut(key, bytes, bytes.byteLength, undefined, signal),
    STORE_MS,
    `storing ${LATE}`,
  );
  if (why === undefined) news.stored++;
  else refused(why);
  return why === undefined;
}

/** Stores what was made of a tile (`packTile` says of what kind it may be). To be called once the
 * tile is posted, with buffers that did not go with it. It never fails. */
export function storeTile(key: string, tile: TileId, value: () => object | Promise<object>) {
  return (last = (async () => {
    try {
      await storeBytes(key, await packTile(tile, await value()));
    } catch (error) {
      refused(`a tile could not be packed (${causeOf(error)})`);
    }
  })());
}
