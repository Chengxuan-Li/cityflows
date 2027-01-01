/** Makes the archive of what towns are from afar, for the preview's globe: `node --experimental-strip-types --import
 * ./bench/register.ts bench/earth-coarse-pack.ts <folder> [x y side]`, the square given in tiles of zoom 11, by default
 * the 105 km round Freiburg. It reads Overture's buildings of zoom 14, which stay in the folder, and writes
 * one PMTiles file there: blocks for zoom 11 to 13 and areas of town for zoom 6 to 11 (earth-coarse.ts), all of them
 * vector tiles that the page's map can draw as they are. Overture's buildings are published under the ODbL,
 * and so is what is made of them: the file says so. */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { COARSE, TOWN_STEPS } from '../src/earth/tiles/coarse-form';
import { heightOf, isUnderground, type Props } from '../src/earth/tiles/facts';
import {
  EXTENT,
  areaOf,
  boxOf,
  isOwn,
  polygonsOf,
  type Polygon,
  type Unit,
} from '../src/earth/tiles/shapes';
import { writeArchive, type ArchiveTile } from '../src/tiled/pmtiles';
import {
  CELLS,
  LEVELS,
  builtAt,
  closed,
  figuresOf,
  halved,
  joined,
  over,
  softened,
  townOf,
  within,
  type Fact,
  type Grid,
  type Level,
} from './earth-coarse';
import { KeptArchive } from './earth-coarse-read';
import { areaTile, type Area } from './earth-coarse-tile';

const RELEASE = '2026-12-16.0';
const [folder, ...square] = process.argv.slice(2);
if (!folder) throw new Error('Usage: earth-coarse-pack.ts <folder> [x y side]');
const [left = 1064, top = 708, side = 8] = square.map(Number);
if (Math.log2(side) % 1) throw new Error('The square is 1, 2, 4, 8, … tiles wide');

const metresOf = (z: number, y: number) => {
  const lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / 2 ** z)));
  return (2 * Math.PI * 6378137 * Math.cos(lat)) / 2 ** z / EXTENT;
};
/** Tiles of zoom 14 to the side of one of zoom 11, in which the work is done. */
const EIGHT = 8;
/** Points to a cell's side of which it is asked whether they are built on. */
const POINTS = 16;

interface Piece {
  x: number;
  y: number;
  levels: Record<Level, Polygon[]>;
  facts: Fact[];
  /** The built share of its 16 by 16 cells. */
  built: Float32Array;
}

function pieceOf(x: number, y: number, data: Uint8Array): Piece {
  const layer = new VectorTile(new PbfReader(data)).layers.building;
  const metres = metresOf(14, y);
  const outlines: Polygon[] = [];
  const facts: Fact[] = [];
  for (let i = 0; i < (layer?.length ?? 0); i++) {
    const feature = layer!.feature(i);
    const props = feature.properties as Props;
    if (feature.type !== 3 || isUnderground(props)) continue;
    const rings = feature.loadGeometry().map((ring) => ring.map((at): Unit => [at.x, at.y]));
    const polygons = polygonsOf(rings);
    outlines.push(...polygons);
    const box = boxOf(rings);
    if (!isOwn(box)) continue;
    buildings++;
    facts.push({
      ...{ x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 },
      area: polygons.reduce((sum, polygon) => sum + areaOf(polygon), 0),
      heightM: heightOf(props.height),
    });
  }
  // Each level from the one before it: the wider gap takes the narrower with it.
  const thirteen = closed(outlines, LEVELS[13].closeM / metres);
  const twelve = closed(thirteen, LEVELS[12].closeM / metres);
  const eleven = closed(twelve, LEVELS[11].closeM / metres);
  const cells = CELLS / EIGHT;
  const hit = builtAt(outlines, cells * POINTS);
  const built = new Float32Array(cells * cells);
  hit.forEach((is, i) => {
    const [px, py] = [i % (cells * POINTS), Math.floor(i / (cells * POINTS))];
    built[Math.floor(py / POINTS) * cells + Math.floor(px / POINTS)]! += is / POINTS ** 2;
  });
  return {
    ...{ x, y, facts, built },
    levels: { 13: within(thirteen, 1), 12: within(twelve, 1), 11: within(eleven, 1) },
  };
}

const gzip = (bytes: Uint8Array) => new Uint8Array(gzipSync(bytes, { level: 9 }));
const tiles: ArchiveTile[] = [];
const sizes = new Map<string, { tiles: number; bytes: number; areas: number; corners: number }>();
function weigh(name: string, areas: Area[]) {
  const one = sizes.get(name) ?? { tiles: 0, bytes: 0, areas: 0, corners: 0 };
  sizes.set(name, one);
  if (!areas.length) return;
  one.tiles++;
  one.bytes += gzip(areaTile({ [name.split(' ')[0]!]: areas })).length;
  one.areas += areas.length;
  one.corners += areas.reduce((sum, { polygon }) => sum + polygon.flat().length, 0);
}

function blocksOf(z: Level, x: number, y: number, pieces: readonly Piece[]): Area[] {
  const n = 2 ** (14 - z);
  const here = pieces.filter((one) => Math.floor(one.x / n) === x && Math.floor(one.y / n) === y);
  const placed = here.map((one) => ({ one, dx: one.x - x * n, dy: one.y - y * n }));
  const polygons = joined(
    placed.map(({ one, dx, dy }) => ({ dx, dy, polygons: one.levels[z] })),
    n,
    LEVELS[z],
    metresOf(z, y),
  );
  const facts = placed.flatMap(({ one, dx, dy }) =>
    one.facts.map((fact) => ({
      ...fact,
      x: (fact.x + dx * EXTENT) / n,
      y: (fact.y + dy * EXTENT) / n,
    })),
  );
  const figures = figuresOf(polygons, facts);
  return polygons.map((polygon, i) => ({
    polygon,
    says: { [COARSE.height]: figures[i]!.heightM, [COARSE.mapped]: figures[i]!.mapped },
  }));
}

const started = performance.now();
const archive = new KeptArchive(
  `https://overturemaps-extras-us-west-2.s3.us-west-2.amazonaws.com/tiles/${RELEASE}/buildings.pmtiles`,
  join(folder, `overture-${RELEASE}-buildings`),
);
let buildings = 0,
  read = 0;
let grid: Grid = { side: side * CELLS, values: new Float32Array((side * CELLS) ** 2) };
/** The blocks of zoom 11, which go into the tiles of the tint. */
const farBlocks = new Map<string, Area[]>();
for (let ty = top; ty < top + side; ty++)
  for (let tx = left; tx < left + side; tx++) {
    const pieces: Piece[] = [];
    const asked = Array.from({ length: EIGHT * EIGHT }, (_, i) => ({
      z: 14,
      x: tx * EIGHT + (i % EIGHT),
      y: ty * EIGHT + Math.floor(i / EIGHT),
    }));
    await archive.each(asked, ({ x, y }, data) => {
      pieces.push(pieceOf(x, y, data));
      read++;
    });
    const cells = CELLS / EIGHT;
    for (const { x, y, built } of pieces)
      built.forEach((share, i) => {
        const gx = (x - left * EIGHT) * cells + (i % cells),
          gy = (y - top * EIGHT) * cells + Math.floor(i / cells);
        grid.values[gy * grid.side + gx] = townOf(share);
      });
    farBlocks.set(`${tx}/${ty}`, blocksOf(11, tx, ty, pieces));
    for (const z of [12, 13] as const) {
      const n = 2 ** (z - 11);
      for (let y = ty * n; y < (ty + 1) * n; y++)
        for (let x = tx * n; x < (tx + 1) * n; x++) {
          const areas = blocksOf(z, x, y, pieces);
          weigh(`${COARSE.blocks} z${z}`, areas);
          // An empty one too: it says that there is nothing, where none would mean that nobody looked.
          tiles.push({ z, x, y, data: gzip(areaTile({ [COARSE.blocks]: areas })) });
        }
    }
    const s = (performance.now() - started) / 1000;
    console.log(
      `${tx}/${ty}: ${pieces.length} tiles, ${buildings} buildings so far, ${s.toFixed(0)} s`,
    );
  }
for (let z = 11; z >= 6; z--) {
  const n = 2 ** (11 - z);
  if (z < 11) grid = halved(grid);
  const soft = softened(grid);
  for (let y = Math.floor(top / n); y * n < top + side; y++)
    for (let x = Math.floor(left / n); x * n < left + side; x++) {
      const [gx, gy] = [(x - left / n) * CELLS, (y - top / n) * CELLS];
      const town = TOWN_STEPS.flatMap(({ over: limit }, step) =>
        over(soft, gx, gy, limit).map((polygon) => ({
          polygon,
          says: { [COARSE.step]: step + 1 },
        })),
      );
      weigh(`${COARSE.town} z${z}`, town);
      const blocks = z === 11 ? farBlocks.get(`${x}/${y}`)! : [];
      if (z === 11) weigh(`${COARSE.blocks} z11`, blocks);
      tiles.push({
        ...{ z, x, y },
        data: gzip(areaTile({ [COARSE.town]: town, [COARSE.blocks]: blocks })),
      });
    }
}

const lon = (x: number) => (x / 2 ** 11) * 360 - 180;
const lat = (y: number) =>
  (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** 11))) * 180) / Math.PI;
const file = join(folder, `towns-${RELEASE}-${left}-${top}-${side}.pmtiles`);
const bytes = writeArchive(
  tiles,
  {
    name: 'Towns from afar',
    description: 'Blocks and built-up areas, made of the buildings of zoom 14',
    attribution:
      '© OpenStreetMap contributors, Overture Maps Foundation (https://docs.overturemaps.org/attribution/)',
    license: 'ODbL-1.0',
    source: `Overture Maps buildings ${RELEASE}`,
  },
  gzip,
  [lon(left), lat(top + side), lon(left + side), lat(top)],
);
writeFileSync(file, bytes);
console.log(`${file}: ${bytes.length} bytes, ${tiles.length} tiles`);
console.log(
  `read: ${read} tiles, ${buildings} buildings; asked for ${archive.requests} times, ${archive.bytes} bytes`,
);
console.log(`${((performance.now() - started) / 1000).toFixed(0)} s`);
console.table(Object.fromEntries(sizes));
