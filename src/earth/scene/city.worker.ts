/** Reads and builds a piece off the page's thread. The page ends it to give a piece up. */
import { TILE_Z } from '../contract';
import { rulesFor } from '../rules/regional';
import { createTiles } from '../tiles';
import { groundOf, pieceOf, tilesOn } from './piece';
import { osmOf } from './streets/osm';
import { readFacts, warmStreets } from './streets/read';
import { sendCompiled, type PieceReply, type PieceRequest } from './wire';

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<PieceRequest>) => void) | null;
  postMessage: (reply: PieceReply) => void;
};
// The land of the streets' tiles has the woods.
const tiles = createTiles({ woods: false });
void warmStreets();

async function build({ id, lon, lat, rules: given }: PieceRequest): Promise<PieceReply> {
  const ms: Record<string, number> = {};
  let at = performance.now();
  const lap = (step: string) => {
    const now = performance.now();
    ms[step] = Math.round(now - at);
    at = now;
  };
  const { box, mPerUnit } = groundOf({ lon, lat });
  const [facts, buildings] = await Promise.all([
    readFacts(box),
    Promise.all(tilesOn(box).map(({ x, y }) => tiles.fetchTile(TILE_Z, x, y))),
  ]);
  lap('read');
  const where = buildings.find(({ country }) => country);
  const rules = given ?? rulesFor(where?.country, where?.subdivision, undefined, { lon, lat });
  const streets = osmOf(facts, box, mPerUnit);
  lap('streets');
  const { city, compiled, without } = pieceOf({ box, streets, tiles: buildings, rules }, lap);
  return { type: 'built', id, city, compiled: sendCompiled(compiled), rules, without, ms };
}

scope.onmessage = ({ data }) => {
  void build(data)
    .catch((error: unknown): PieceReply => {
      const text = error instanceof Error ? (error.stack ?? error.message) : String(error);
      return { type: 'failed', id: data.id, error: text };
    })
    .then((reply) => scope.postMessage(reply));
};
