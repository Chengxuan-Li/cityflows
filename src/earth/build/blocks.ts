/** The built ground of a coarse tile, raised into low blocks: what stands for a town from afar, and
 * under its buildings until they are there. The map's tiles give the ground with neighbouring houses
 * grown together and without heights, so a block carries only what its shape tells; how high it is and
 * its colours are the rules' and are worked out as it is drawn (../page/blocks-layer.ts). */
import { ShapeUtils, Vector2 } from 'three';
import type { CoarseId } from '../page/footprint';
import { EXTENT, areaOf, type Polygon, type Unit } from '../tiles/shapes';

/** A vertex is three groups of numbers, 12 bytes. All arrays are its own. */
export interface Blocks {
  /** East and south of the tile's middle, in the tile's units (4096 to a side). */
  place: Int16Array;
  /** The way it faces: x, y up, z, each 127 to 1; and 1 at the top, 0 on the ground. */
  facing: Int8Array;
  /** Of its block, each 0 to 255: how much it is a large building's rather than a house's; the way
   * its longest wall runs, in a quarter turn; and its own number. */
  block: Uint8Array;
  index: Uint32Array;
}

/** What is smaller is not drawn, square metres. */
const LEAST_M2 = 30;
/** Ground to a metre of wall: rows of houses have the first, halls and blocks of flats the second. */
const HOUSES = 5.5;
const LARGE = 11;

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

export function raiseBlocks(polygons: readonly Polygon[], tile: CoarseId): Blocks {
  const metres = unitOf(tile);
  const drawn = polygons.filter((polygon) => areaOf(polygon) * metres ** 2 >= LEAST_M2);
  const corners = drawn.reduce(
    (sum, polygon) => sum + polygon.reduce((n, r) => n + r.length, 0),
    0,
  );
  const place = new Int16Array(corners * 5 * 2),
    facing = new Int8Array(corners * 5 * 4),
    block = new Uint8Array(corners * 5 * 4),
    index: number[] = [];
  let at = 0;
  let its: [number, number, number] = [0, 0, 0];
  const put = ([x, y]: Unit, nx: number, ny: number, nz: number, up: number) => {
    place.set([x - EXTENT / 2, y - EXTENT / 2], at * 2);
    facing.set([Math.round(nx * 127), Math.round(ny * 127), Math.round(nz * 127), up], at * 4);
    block.set(its, at * 4);
    return at++;
  };
  drawn.forEach((polygon, number) => {
    const [outer, ...holes] = polygon as [Unit[], ...Unit[][]];
    const deep =
      (areaOf(polygon) / polygon.reduce((sum, ring) => sum + lengthOf(ring), 0)) * metres;
    const large = Math.max(0, Math.min(1, (deep - HOUSES) / (LARGE - HOUSES)));
    its = [Math.round(large * 255), Math.round(alongOf(outer) * 255), (number * 97) % 256];
    const flat = (ring: Unit[]) => ring.map(([x, y]) => new Vector2(x, y));
    const first = at;
    for (const ring of polygon) for (const corner of ring) put(corner, 0, 1, 0, 1);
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
          [b, 1],
          [a, 1],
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
