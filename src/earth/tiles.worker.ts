/** Reads tiles off the page's thread: fetches them, takes them apart, and hands them on packed. */
import { raiseBlocks } from './build/blocks';
import { readFarLand } from './scene/land';
import { createTiles } from './tiles';
import { Elevation, pictureOf } from './tiles/elevation';
import { pack } from './tiles/packed';
import type { Asked, Question, ReadReply, ReadRequest } from './tiles/wire';

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<ReadRequest>) => void) | null;
  postMessage: (reply: ReadReply, transfer: Transferable[]) => void;
};
const tiles = createTiles();
const elevation = new Elevation();
tiles.onSourceChange((source) => scope.postMessage({ source }, []));

const stats = () => {
  const { requests, bytes, leftOut } = tiles.stats();
  return { requests: requests + elevation.requests, bytes: bytes + elevation.bytes, leftOut };
};

type Answer<Q extends Question> = Promise<{ value: Asked[Q]['get']; transfer?: Transferable[] }>;
const answers: {
  [Q in Question]: (give: Asked[Q]['give'], signal: AbortSignal) => Answer<Q>;
} = {
  tile: async ({ z, x, y }, signal) => pack(await tiles.fetchTile(z, x, y, signal)),
  first: async ({ z, x, y }, signal) => pack(await tiles.fetchTileFirst(z, x, y, signal)),
  building: async ({ tile: { z, x, y }, ref }, signal) => {
    const { features, ...tile } = await tiles.fetchTile(z, x, y, signal);
    return pack({ ...tile, features: features.filter((one) => one.ref === ref) });
  },
  blocks: async (tile, signal) => {
    const ground = await tiles.builtGround(tile, signal);
    if (!ground) return { value: undefined };
    const value = raiseBlocks(ground, tile);
    return { value, transfer: Object.values(value).map(({ buffer }) => buffer as ArrayBuffer) };
  },
  cover: async (tile, signal) => {
    const value = await tiles.landCover(tile, signal);
    return { value, transfer: [value] };
  },
  towns: async (tile, signal) => {
    const value = await tiles.townGround(tile, signal);
    return { value, transfer: [value] };
  },
  elevation: async (tile, signal) => {
    const read = await elevation.read(tile, signal);
    if (read instanceof ArrayBuffer) return { value: read, transfer: [read] };
    const value = await createImageBitmap(new ImageData(pictureOf(read.heights), read.side), {
      ...{ colorSpaceConversion: 'none', premultiplyAlpha: 'none' },
    });
    return { value, transfer: [value] };
  },
  farLand: async (at) => {
    const value = await readFarLand(elevation, at);
    return { value, transfer: [value.heights.buffer] };
  },
  country: async ({ lon, lat }, signal) => ({ value: await tiles.countryAt(lon, lat, signal) }),
  warm: async () => ({ value: (await tiles.warm()) as undefined }),
};

const running = new Map<number, AbortController>();
scope.onmessage = ({ data }) => {
  const { id } = data;
  if (data.ask === 'stop') return running.get(id)?.abort();
  const stop = new AbortController();
  running.set(id, stop);
  const answer = answers[data.ask] as (give: unknown, signal: AbortSignal) => Answer<Question>;
  answer(data.give, stop.signal)
    .then(
      ({ value, transfer = [] }) =>
        // What nobody waits for any more is not packed off.
        stop.signal.aborted || scope.postMessage({ id, value, stats: stats() }, transfer),
      (error: unknown) => {
        if (stop.signal.aborted) return;
        const why = error instanceof Error ? error.message : String(error);
        scope.postMessage({ id, error: why, stats: stats() }, []);
      },
    )
    .finally(() => running.delete(id));
};
