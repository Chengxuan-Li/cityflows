/** Reads and builds a piece off the page's thread. The page ends it to give a piece up. */
import { TILE_Z } from '../contract';
import { rippleBytes } from '../../render3d/water-ripples';
import { rulesFor } from '../rules/regional';
import type { ImportResult } from '../../importers/types';
import { createTiles } from '../tiles';
import { Elevation } from '../tiles/elevation';
import { readTown } from './land';
import { meshesOf } from './meshes';
import { groundOf, modelsIn, NoStreets, pieceOf } from './piece';
import { placedTile, withoutModelled } from './placed';
import { tilesOn } from './streets/facts';
import { plainTile } from './plain';
import { SPECIMEN_AT, SPECIMEN_M, specimenHouses, specimenStreets } from './specimen';
import { osmOf } from './streets/osm';
import { readFacts, warmStreets } from './streets/read';
import { watersOf, WATER_OVER } from './water-level';
import { sendPiece, type BuiltPiece, type PieceReply, type PieceRequest } from './wire';

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<PieceRequest>) => void) | null;
  postMessage: (reply: PieceReply, transfer?: ArrayBuffer[]) => void;
};
// The land of the streets' tiles has the woods.
const tiles = createTiles({ woods: false });
void warmStreets();
const elevation = new Elevation();
/** The last piece's streets, imported: the next one is mostly the same under other rules. */
let last: { of: string; imports: Map<string, ImportResult> } | undefined;

async function build(request: PieceRequest) {
  const { id, lon, lat, sideM, rules: given, place, terrain, places, modelled = [] } = request;
  const ms: Record<string, number> = {};
  let at = performance.now();
  const lap = (step: string) => {
    const now = performance.now();
    ms[step] = Math.round(now - at);
    at = now;
  };
  const { box, mPerUnit } = groundOf({ lon, lat }, sideM);
  const timed = async <T>(step: string, work: Promise<T>) => {
    const start = performance.now();
    const got = await work;
    ms[step] = Math.round(performance.now() - start);
    return got;
  };
  const [facts, read, heights] = await Promise.all([
    timed('read streets', readFacts(box, terrain ? WATER_OVER : 0)),
    timed(
      'read buildings',
      Promise.all(tilesOn(box).map(({ x, y }) => tiles.fetchTile(TILE_Z, x, y))),
    ),
    terrain ? timed('read heights', readTown(elevation, box)) : undefined,
  ]);
  lap('read');
  const placed = read.map((tile) => {
    const { tile: made, models } = placedTile(tile, places);
    const there = models.filter(({ entry }) => modelled.includes(entry));
    return { all: made, tile: withoutModelled(made, there), models: there };
  });
  const buildings = placed.map(({ tile }) => tile);
  // The page knows it from the search; else the tiles say in which borders they lie.
  const where = place?.country ? place : buildings.find(({ country }) => country);
  const rules = given ?? rulesFor(where?.country, where?.subdivision, place?.region, { lon, lat });
  const streets = osmOf(facts, box, mPerUnit);
  lap('streets');
  const waters = heights && watersOf(facts.water, box, heights);
  if (waters) lap('water level');
  const country = where?.country;
  const of = JSON.stringify([lon, lat, sideM, country]);
  if (last?.of !== of) last = { of, imports: new Map() };
  const { imports } = last;
  const { city, compiled, without, water } = pieceOf(
    {
      ...{ box, streets, tiles: buildings, rules, country, imports },
      ...(heights && { heights, waters }),
    },
    lap,
  );
  const edits = buildings.flatMap((tile) => tile.edits ?? []);
  const meshes = meshesOf(city, compiled, rules, water, edits);
  const models = placed.flatMap(({ all, models }) => modelsIn(city, all, models));
  lap('meshes');
  reply(id, {
    ...{ city, compiled, rules, ...meshes, without, ms },
    ...(water && { water }),
    ...(models.length && { models }),
  });
}

/** The made-up piece, and the same as a tile of the surroundings. */
function specimen(id: number) {
  const { box, mPerUnit } = groundOf(SPECIMEN_AT, SPECIMEN_M);
  const houses = specimenHouses();
  const streets = specimenStreets(box, mPerUnit);
  const rules = rulesFor('DE');
  const { city, compiled, without } = pieceOf({ box, streets, tiles: [houses], rules });
  reply(id, {
    ...{ city, compiled, rules, without, ms: {} },
    ...meshesOf(city, compiled, rules),
    plain: { made: plainTile(houses, streets, rules), frame: houses.frame },
    ripples: rippleBytes(),
  });
}

function reply(id: number, piece: BuiltPiece) {
  for (const [message, transfer] of sendPiece(id, piece)) scope.postMessage(message, transfer);
}

scope.onmessage = ({ data }) => {
  const work = data.specimen ? Promise.resolve(data.id).then(specimen) : build(data);
  work.catch((error: unknown) => {
    const text = error instanceof Error ? (error.stack ?? error.message) : String(error);
    const bare = error instanceof NoStreets;
    scope.postMessage({ type: 'failed', id: data.id, error: text, bare });
  });
};
