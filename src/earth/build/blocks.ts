/** The built ground of a tile, raised into plain blocks: what stands for a town from afar, and under its
 * buildings until they are there. The map's tiles of zoom 13 give neighbouring houses grown together
 * and without heights, those of zoom 14 each house and some heights, and the archive of towns
 * (../tiles/coarse.ts) houses grown together with the mean of the heights that are mapped. So a block carries what its shape
 * tells; its colours, and its height where none is mapped, are the rules' and are worked out as it is
 * drawn (../page/blocks-layer.ts). */
import { ShapeUtils, Vector2 } from 'three';
import { TILE_Z } from '../contract';
import type { CoarseId } from '../page/footprint';
import type { Built } from '../tiles/openfreemap';
import { EXTENT, areaOf, type Unit } from '../tiles/shapes';

/** A vertex is three groups of numbers, 12 bytes. All arrays are its own. */
export interface Blocks {
  /** East and south of the tile's middle, in the tile's units (4096 to a side). */
  place: Int16Array;
  /** The way it faces: x, y up, z, each 127 to 1; and 0 on the ground, at the top 1 to 127: with
   * how much of its built ground its height is known for, none to all. */
  facing: Int8Array;
  /** Of its block, each 0 to 255: its size, from a house over a block of flats, halfway, to a hall; the way
   * its longest wall runs, in a quarter turn; its own number; and its height in metres, 0 where it
   * is not known. */
  block: Uint8Array;
  index: Uint32Array;
}

/** What is smaller is not drawn, square metres; and what tells the size of a block: for a house, a block
 * of flats and a hall. Where each stands alone that is its ground, square metres (building-height.ts
 * `BLOCK_M2`); where houses are grown together, more in some tiles than in others, its ground to a metre
 * of wall, so that a place has as much of each in all of them. */
const EACH = { leastM2: 12, sizes: [180, 350, 1400] } as const;
const GROWN = {
  leastM2: 30,
  map: [5.5, 11, 20],
  archive: { 13: [4, 7, 13], 12: [5.5, 9, 17] } as Record<number, Sizes>,
} as const;
type Sizes = readonly [number, number, number];
/** Deeper than a hall it is a whole block of a dense town, from here on: houses and flats. */
const DENSE = { from: 1.1, whole: 1.6, size: 0.3 };

/** Metres to a unit of a tile at its middle. */
export function unitOf({ z, y }: CoarseId) {
  const lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / 2 ** z)));
  return (2 * Math.PI * 6378137 * Math.cos(lat)) / 2 ** z / EXTENT;
}

const isEdge = (n: number) => n <= 0 || n >= EXTENT;
/** A wall where the tile was cut: the neighbour goes on behind it. */
const isCutWall = ([ax, ay]: Unit, [bx, by]: Unit) =>
  (ax === bx && isEdge(ax)) || (ay === by && isEdge(ay));

const lengthOf = (ring: Unit[]) =>
  ring.reduce((sum, [x, y], i) => {
    const [px, py] = ring.at(i - 1)!;
    return sum + Math.hypot(x - px, y - py);
  }, 0);

function alongOf(ring: Unit[]) {
  let [longest, angle] = [0, 0];
  ring.forEach(([x, y], i) => {
    const [px, py] = ring.at(i - 1)!;
    const long = Math.hypot(x - px, y - py);
    if (long > longest) [longest, angle] = [long, Math.atan2(y - py, x - px)];
  });
  const quarter = Math.PI / 2;
  return (((angle % quarter) + quarter) % quarter) / quarter;
}

/** From 0 for a house, over a half for a block of flats, to 1 for a hall. */
const over = (what: number, from: number, to: number) =>
  Math.max(0, Math.min(1, (what - from) / (to - from)));
const sizeOf = (what: number, [house, flats, hall]: Sizes) =>
  (over(what, house, flats) + over(what, flats, hall)) / 2;
function grownSizeOf(deepM: number, sizes: Sizes) {
  const [, , hall] = sizes;
  const dense = over(deepM, hall * DENSE.from, hall * DENSE.whole);
  return sizeOf(deepM, sizes) * (1 - dense) + DENSE.size * dense;
}

export function raiseBlocks(ground: readonly Built[], tile: CoarseId): Blocks {
  const metres = unitOf(tile);
  const alone = tile.z === TILE_Z;
  const archive = GROWN.archive[tile.z];
  const sizes = alone
    ? EACH.sizes
    : (ground.some(({ mapped }) => mapped !== undefined) && archive) || GROWN.map;
  const { leastM2 } = alone ? EACH : GROWN;
  const drawn = ground.filter(({ polygon }) => areaOf(polygon) * metres ** 2 >= leastM2);
  const corners = drawn.reduce(
    (sum, { polygon }) => sum + polygon.reduce((n, r) => n + r.length, 0),
    0,
  );
  const place = new Int16Array(corners * 5 * 2),
    facing = new Int8Array(corners * 5 * 4),
    block = new Uint8Array(corners * 5 * 4),
    index: number[] = [];
  let at = 0;
  let its = [0, 0, 0, 0];
  const put = ([x, y]: Unit, nx: number, ny: number, nz: number, up: number) => {
    place.set([x - EXTENT / 2, y - EXTENT / 2], at * 2);
    facing.set([Math.round(nx * 127), Math.round(ny * 127), Math.round(nz * 127), up], at * 4);
    block.set(its, at * 4);
    return at++;
  };
  drawn.forEach(({ polygon, heightM = 0, mapped = 1 }, number) => {
    const [outer, ...holes] = polygon as [Unit[], ...Unit[][]];
    const m2 = areaOf(polygon) * metres ** 2;
    const wallM = polygon.reduce((sum, ring) => sum + lengthOf(ring), 0) * metres;
    const size = alone ? sizeOf(m2, sizes) : grownSizeOf(m2 / wallM, sizes);
    its = [size * 255, alongOf(outer) * 255, (number * 97) % 256, Math.min(255, heightM)];
    its = its.map(Math.round);
    const top = 1 + Math.round(126 * (heightM && mapped));
    const flat = (ring: Unit[]) => ring.map(([x, y]) => new Vector2(x, y));
    const first = at;
    for (const ring of polygon) for (const corner of ring) put(corner, 0, 1, 0, top);
    for (const [a, b, c] of ShapeUtils.triangulateShape(flat(outer), holes.map(flat)))
      // South is down on the page: seen from above the corners run the other way.
      index.push(first + a!, first + c!, first + b!);
    polygon.forEach((ring, i) => {
      // The side that is outside, by the way the ring runs.
      const out = ShapeUtils.area(flat(ring)) > 0 === !i ? 1 : -1;
      ring.forEach((a, k) => {
        const b = ring[(k + 1) % ring.length]!;
        if (isCutWall(a, b)) return;
        const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const [nx, nz] = [((b[1] - a[1]) / long) * out, ((a[0] - b[0]) / long) * out];
        const foot = put(a, nx, 0, nz, 0);
        for (const [corner, up] of [
          [b, 0],
          [b, top],
          [a, top],
        ] as const)
          put(corner, nx, 0, nz, up);
        const [b0, b1, a1] = [foot + 1, foot + 2, foot + 3];
        index.push(...(out > 0 ? [foot, b1, b0, foot, a1, b1] : [foot, b0, b1, foot, b1, a1]));
      });
    });
  });
  return {
    place: place.slice(0, at * 2),
    facing: facing.slice(0, at * 4),
    block: block.slice(0, at * 4),
    index: Uint32Array.from(index),
  };
}
