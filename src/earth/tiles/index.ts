/** `fetchTile` (../contract.ts): a tile's buildings as features, from Overture's published tiles,
 * or from OpenFreeMap's once Overture's cannot be read. No DOM: it runs in a page, in a worker and
 * in node. */
import { TILE_Z, frameOf, type BuildingSource, type FetchTile, type TileId } from '../contract';
import type { TileFeatures } from '../contract';
import type { ContextAreaFeature } from '../../schema/city';
import { Countries, type Where } from './country';
import { filledShapes } from './facts';
import { Host, Kept, netDefaults, type NetOptions } from './net';
import type { CoarseId } from '../page/footprint';
import { Towns } from './coarse';
import { LandCover } from './cover';
import { OpenFreeMapTiles, type Built, type StreetedTile } from './openfreemap';
import { OVERTURE_RELEASE, OvertureTiles, type LeftOut } from './overture';

export { OVERTURE_RELEASE } from './overture';
export type { LeftOut } from './overture';
export type { Where } from './country';

/** Where the session reads buildings from. */
export interface SourceState {
  source: BuildingSource;
  /** Empty until the first OpenFreeMap tile is asked for, when that is the source. */
  release: string;
  /** Why it is not Overture any more. */
  why?: string;
}
export interface TilesStats {
  requests: number;
  /** Over the link, as they came. */
  bytes: number;
  leftOut: LeftOut;
}
export interface Tiles {
  fetchTile: FetchTile;
  /** A quick answer from the tile's own data alone: those of its buildings that lie wholly in
   * them, just as `fetchTile` gives them, with `partial` set; no woods, and the country only if it
   * is known already. Where the full answer is here already, that one. `fetchTile` may be called
   * at the same time: it lets this one go first, and reads nothing again. */
  fetchTileFirst: FetchTile;
  /** Makes ready for the first tile, before a place is known: one request to each of Overture's two
   * archives. For the page's start. Never rejects. */
  warm: () => Promise<void>;
  /** The source of the tiles fetched from now on. It changes once at most, to OpenFreeMap. */
  buildingSource: () => SourceState;
  /** Told when the source changes. The result ends that. */
  onSourceChange: (heard: (state: SourceState) => void) => () => void;
  /** The country a place lies in, by Overture's borders; empty where it is not known. */
  countryAt: (lon: number, lat: number, signal?: AbortSignal) => Promise<Where>;
  /** What is built on in a tile of zoom 12 to 14, from the archive of towns (coarse.ts), else from
   * OpenFreeMap (openfreemap.ts), which has none of zoom 12: undefined. */
  builtGround: (tile: CoarseId, signal?: AbortSignal) => Promise<Built[] | undefined>;
  /** The land cover of a tile, as a vector tile of that one layer (cover.ts); none where the archive
   * knows the towns. */
  landCover: (tile: CoarseId, signal?: AbortSignal) => Promise<ArrayBuffer>;
  /** A tile of the archive of towns; empty where it has none. */
  townGround: (tile: CoarseId, signal?: AbortSignal) => Promise<ArrayBuffer>;
  stats: () => TilesStats;
}

export interface TilesOptions extends Partial<NetOptions> {
  release?: string;
  /** The archive of towns; none if empty. */
  towns?: string;
  /** Leave out the woods and the middles of the streets, which cost a request to OpenFreeMap for each tile
   * (default: with them). */
  woods?: boolean;
}

/** From this zoom on OpenFreeMap's tiles hold buildings. */
const FREE_FROM = 13;
/** Tiles kept as they were given. */
const KEPT = 32;
/** So many tiles one after the other that cannot be read end the use of Overture, though its
 * archive answers. */
const FAILURES = 3;
/** The longest that full answers wait for the first ones that were asked for before them. */
const FIRST_MS = 3000;

const shapesFilled = (buildings: ContextAreaFeature[]): Partial<TileFeatures> => {
  const refs = buildings.flatMap(filledShapes);
  return refs.length ? { roofShapeUnmapped: refs } : {};
};

/** A session's reader. The page uses the one below; tests make their own. */
export function createTiles(options: TilesOptions = {}): Tiles {
  const net = { ...netDefaults, ...options },
    withWoods = options.woods ?? true;
  const overtureHost = new Host(net),
    freeHost = new Host(net);
  const overture = new OvertureTiles(overtureHost, options.release ?? OVERTURE_RELEASE),
    countries = new Countries(overtureHost, overture.release),
    cover = new LandCover(overtureHost, overture.release),
    townsHost = new Host(net),
    towns = new Towns(townsHost, options.towns),
    free = new OpenFreeMapTiles(freeHost);
  const kept = new Kept<TileFeatures>(KEPT);
  const listeners = new Set<(state: SourceState) => void>();
  let failures = 0,
    fellBack: string | undefined;
  /** Quick answers on their way. */
  const firsts = new Set<Promise<unknown>>();

  const buildingSource = (): SourceState =>
    fellBack === undefined
      ? { source: 'overture', release: overture.release }
      : { source: 'openfreemap', release: free.release, why: fellBack };

  /** The country of a tile is no reason to go without its buildings, nor are its woods. */
  const orElse = <T>(value: Promise<T>, other: T, signal: AbortSignal) =>
    value.catch(() => {
      signal.throwIfAborted();
      return other;
    });

  async function buildings(tile: TileId, how: 'read' | 'readFirst', signal?: AbortSignal) {
    if (fellBack === undefined) {
      try {
        const features = await overture[how](tile, signal);
        failures = 0;
        return { features, source: 'overture', release: overture.release } as const;
      } catch (error) {
        signal?.throwIfAborted();
        // The full answer fails with the first, and is counted.
        if (how === 'read') failures++;
        // One tile that fails while the archive is there is asked for again by who wants it.
        if (failures < FAILURES && (await overture.isThere())) throw error;
        let features;
        try {
          features = await free[how](tile, signal);
        } catch {
          // Neither can be read: it is this side's connection, and says nothing of Overture.
          signal?.throwIfAborted();
          throw error;
        }
        if (fellBack === undefined) {
          fellBack = String((error as Error).message ?? error);
          const state = buildingSource();
          for (const heard of listeners) heard(state);
        }
        return { features, source: 'openfreemap', release: free.release } as const;
      }
    }
    const features = await free[how](tile, signal);
    return { features, source: 'openfreemap', release: free.release } as const;
  }

  async function load(tile: TileId, signal: AbortSignal): Promise<StreetedTile> {
    // Neighbours, borders and woods would share the line with a quick answer.
    if (firsts.size) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise((done) => (timer = setTimeout(done, FIRST_MS)));
      await Promise.race([Promise.allSettled(firsts), late]);
      clearTimeout(timer);
      signal.throwIfAborted();
    }
    const frame = frameOf(tile);
    const [{ features, source, release }, where, woods, streets] = await Promise.all([
      buildings(tile, 'read', signal),
      orElse<Where>(countries.at(frame.lon, frame.lat, signal), {}, signal),
      withWoods ? orElse(free.woods(tile, signal), [], signal) : [],
      withWoods ? orElse(free.streets(tile, signal), [], signal) : [],
    ]);
    return {
      ...{ tile, frame, features: [...features, ...woods], ...where, source, release },
      ...shapesFilled(features),
      ...(streets.length && { streets }),
    };
  }

  async function first(tile: TileId, signal?: AbortSignal): Promise<TileFeatures> {
    const { features, source, release } = await buildings(tile, 'readFirst', signal);
    const frame = frameOf(tile);
    return {
      ...{ tile, frame, features, ...countries.known(frame.lon, frame.lat), source, release },
      ...shapesFilled(features),
      partial: true,
    };
  }

  const wrongZoom = (z: number) =>
    Promise.reject(new Error(`tiles are of zoom ${TILE_Z}, not ${z}`));

  return {
    fetchTile: (z, x, y, signal) =>
      z === TILE_Z
        ? kept.get(`${x}/${y}`, (stop) => load({ z, x, y }, stop), signal)
        : wrongZoom(z),
    fetchTileFirst(z, x, y, signal) {
      if (z !== TILE_Z) return wrongZoom(z);
      const full = signal?.aborted ? undefined : kept.peek(`${x}/${y}`);
      if (full) return Promise.resolve(full);
      const answer = first({ z, x, y }, signal);
      const done = () => void firsts.delete(answer);
      firsts.add(answer);
      answer.then(done, done);
      return answer;
    },
    warm: async () => {
      await Promise.allSettled([overture.archive.warm(), countries.warm()]);
    },
    buildingSource,
    onSourceChange(heard) {
      listeners.add(heard);
      return () => void listeners.delete(heard);
    },
    countryAt: (lon, lat, signal) =>
      countries.at(lon, lat, signal).catch((error: unknown) => {
        if (signal?.aborted) throw error;
        return {};
      }),
    builtGround: async (tile, signal) =>
      (tile.z < TILE_Z ? await towns.blocks(tile, signal) : undefined) ??
      (tile.z < FREE_FROM ? undefined : free.builtGround(tile, signal)),
    landCover: async (tile, signal) =>
      (await towns.read(tile, signal)) ? new ArrayBuffer(0) : cover.read(tile, signal),
    // Who asks takes it away.
    townGround: async (tile, signal) =>
      ((await towns.read(tile, signal)) ?? new Uint8Array()).slice().buffer,
    stats: () => ({
      requests: overtureHost.requests + freeHost.requests + townsHost.requests,
      bytes: overtureHost.bytes + freeHost.bytes + townsHost.bytes,
      leftOut: { ...overture.leftOut },
    }),
  };
}
