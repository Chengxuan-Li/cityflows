/** Reads and builds the plain tiles round the piece, one after another (outskirts.ts asks). */
import { TILE_Z, type Rules, type TileId } from '../contract';
import { rulesFor } from '../rules/regional';
import { createTiles } from '../tiles';
import { buffersOf, plainTile, type PlainTile } from './plain';
import { EARTH_M, EXTENT, WORLD } from './streets/facts';
import { osmOf } from './streets/osm';
import { readFacts, warmStreets } from './streets/read';

export interface PlainRequest {
  tile: TileId;
  /** Absent: those of the place's region. */
  rules?: Rules;
}
export type PlainReply =
  | {
      type: 'built';
      made: PlainTile;
      frame: { lon: number; lat: number };
      /** What the reading and the building took, ms. */
      ms: [read: number, build: number];
      /** The rules' it was asked with; empty, the region's own. */
      version: string;
    }
  | { type: 'failed'; tile: TileId; error: string };

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<PlainRequest>) => void) | null;
  postMessage: (reply: PlainReply, transfer?: ArrayBuffer[]) => void;
};
// The land of the streets' tiles has the woods.
const tiles = createTiles({ woods: false });
void warmStreets();

async function build({ tile, rules }: PlainRequest) {
  const { x, y } = tile;
  const box = {
    minX: x * EXTENT,
    minY: y * EXTENT,
    maxX: (x + 1) * EXTENT,
    maxY: (y + 1) * EXTENT,
  };
  const asked = performance.now();
  const [facts, features] = await Promise.all([readFacts(box), tiles.fetchTile(TILE_Z, x, y)]);
  const start = performance.now();
  const { lon, lat } = features.frame;
  const metres = (EARTH_M / WORLD) * Math.cos((lat * Math.PI) / 180);
  const made = plainTile(
    features,
    osmOf(facts, box, metres),
    rules ?? rulesFor(features.country, features.subdivision, undefined, { lon, lat }),
  );
  scope.postMessage(
    {
      type: 'built',
      made,
      frame: { lon, lat },
      ms: [Math.round(start - asked), Math.round(performance.now() - start)],
      version: rules?.version ?? '',
    },
    buffersOf(made),
  );
}

scope.onmessage = ({ data }) => {
  build(data).catch((error: unknown) => {
    scope.postMessage({ type: 'failed', tile: data.tile, error: String(error) });
  });
};
