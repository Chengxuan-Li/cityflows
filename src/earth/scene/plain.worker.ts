/** Reads and builds the plain tiles round the piece, one after another (outskirts.ts asks). */
import type { VisualSettings } from '../../render/lighting';
import type { BuildingTheme } from '../../schema/city';
import { TILE_Z, type Rules, type TileId } from '../contract';
import { rulesFor } from '../rules/regional';
import { createTiles } from '../tiles';
import { withTheme } from '../tiles/try-theme';
import { Elevation } from '../tiles/elevation';
import { readTown, tileLand } from './land';
import { buffersOf, plainTile, type PlainTile } from './plain';
import { EARTH_M, EXTENT, WORLD, type Unit } from './streets/facts';
import { osmOf } from './streets/osm';
import { readFacts, warmStreets } from './streets/read';
import { watersOf, WATER_OVER } from './water-level';

export interface PlainRequest {
  tile: TileId;
  /** Of the rules and the look: the answer names it. */
  version: string;
  /** Absent: those of the place's region. */
  rules?: Rules;
  /** Where the visitor's place is, for a tile that does not say it. */
  place?: { country?: string; subdivision?: string; region?: string };
  /** With what stands on the roofs. */
  fine: boolean;
  /** What the trees are planted and coloured by. Absent: a new visitor's. */
  look?: VisualSettings;
  /** The ground has its heights. */
  terrain?: boolean;
  /** For tests: the design theme of every building (tiles/try-theme.ts). */
  theme?: BuildingTheme;
}
export type PlainReply =
  | {
      type: 'built';
      made: PlainTile;
      frame: { lon: number; lat: number };
      /** What the reading and the building took, ms. */
      ms: [read: number, build: number];
      /** As it was asked with. */
      version: string;
      fine: boolean;
    }
  | { type: 'failed'; tile: TileId; error: string };

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<PlainRequest>) => void) | null;
  postMessage: (reply: PlainReply, transfer?: ArrayBuffer[]) => void;
};
// The land of the streets' tiles has the woods.
const tiles = createTiles({ woods: false });
void warmStreets();
/** The tiles of the ground are four times as large as those of the town. */
const elevation = new Elevation(undefined, undefined, 9);

const regionOf = ({ country, subdivision }: NonNullable<PlainRequest['place']> = {}) => ({
  ...(country && { country }),
  ...(subdivision && { subdivision }),
});

async function build({ tile, version, rules, place, look, fine, terrain, theme }: PlainRequest) {
  const { x, y } = tile;
  const box = {
    minX: x * EXTENT,
    minY: y * EXTENT,
    maxX: (x + 1) * EXTENT,
    maxY: (y + 1) * EXTENT,
  };
  const asked = performance.now();
  const [facts, read, heights] = await Promise.all([
    readFacts(box, terrain ? WATER_OVER : 0),
    withTheme(tiles.fetchTile, theme)(TILE_Z, x, y),
    terrain ? readTown(elevation, box) : undefined,
  ]);
  const start = performance.now();
  // As the page's own drawing (page/main.ts `withCountry`).
  const features = read.country ? read : { ...read, ...regionOf(place) };
  const { lon, lat } = features.frame;
  const metres = (EARTH_M / WORLD) * Math.cos((lat * Math.PI) / 180);
  const waters = heights && watersOf(facts.water, box, heights);
  const middle: Unit = [(x + 0.5) * EXTENT, (y + 0.5) * EXTENT];
  const made = plainTile(
    features,
    osmOf(facts, box, metres),
    rules ??
      rulesFor(
        features.country,
        features.subdivision,
        // The region's name is the visitor's place's: another country's tile has another.
        features.country === place?.country ? place?.region : undefined,
        { lon, lat },
      ),
    look,
    fine,
    heights && tileLand(tile, waters?.ground ?? heights),
    waters?.gridIn(middle, metres),
  );
  scope.postMessage(
    {
      type: 'built',
      made,
      frame: { lon, lat },
      ms: [Math.round(start - asked), Math.round(performance.now() - start)],
      version,
      fine,
    },
    buffersOf(made),
  );
}

scope.onmessage = ({ data }) => {
  build(data).catch((error: unknown) => {
    scope.postMessage({ type: 'failed', tile: data.tile, error: String(error) });
  });
};
