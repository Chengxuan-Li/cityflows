import { createGeoReference, localToLonLat, type GeoReference } from '../src/geo/projection';
import { globalGrid, tileSquare, type TileKey } from '../src/tiled/grid';

// Stage 1, the pilot's shards (docs/decisions/2026-12-20-large-regions-plan.md): the global grid's
// shard squares (src/tiled/grid.ts) in A2's one frame, and their slippy-tile boxes in degrees, which
// osmium cuts the extract by.

/** West, south, east, north in degrees. */
export type LonLatBox = [number, number, number, number];

/** A2's one local frame: every shard is imported with this origin (Frankfurt; plan, Stage 3). */
export const A2_ORIGIN = { lon: 8.68, lat: 50.11 };
export const a2Frame = (): GeoReference => createGeoReference(A2_ORIGIN);

/** A unit's directory name: `z10-536-346`. */
export const unitName = ({ z, x, y }: TileKey) => `z${z}-${x}-${y}`;

export function parseUnit(name: string): TileKey {
  const m = /^z?(\d+)[-/](\d+)[-/](\d+)$/.exec(name);
  if (!m) throw new Error(`Not a tile key: ${name}`);
  return { z: Number(m[1]), x: Number(m[2]), y: Number(m[3]) };
}

export const children = ({ z, x, y }: TileKey): TileKey[] =>
  [0, 1].flatMap((dy) => [0, 1].map((dx) => ({ z: z + 1, x: 2 * x + dx, y: 2 * y + dy })));

/** The unit's square in the frame of `geo`, as the global grid lays it. */
export const square = (geo: GeoReference, t: TileKey) => tileSquare(globalGrid(geo), t.z, t.x, t.y);

/** The square as a lon/lat ring (the import's demand area), from the frame. */
export function squareRing(geo: GeoReference, t: TileKey): [number, number][] {
  const s = square(geo, t);
  return [
    [s.minX, s.maxY],
    [s.maxX, s.maxY],
    [s.maxX, s.minY],
    [s.minX, s.minY],
  ].map(([x, y]) => {
    const { lon, lat } = localToLonLat(geo, { x: x!, y: y! });
    return [lon, lat];
  });
}

const lonOf = (x: number, z: number) => (x / 2 ** z) * 360 - 180;
const latOf = (y: number, z: number) =>
  (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI;

/** The slippy tile's box in degrees. */
export const tileBox = ({ z, x, y }: TileKey): LonLatBox => [
  lonOf(x, z),
  latOf(y + 1, z),
  lonOf(x + 1, z),
  latOf(y, z),
];

/** `box` grown by at least `marginM` true metres on every side. */
export function grow([w, s, e, n]: LonLatBox, marginM: number): LonLatBox {
  const dLat = (marginM / 6378137) * (180 / Math.PI);
  const dLon = dLat / Math.cos((Math.max(Math.abs(s), Math.abs(n)) * Math.PI) / 180);
  return [w - dLon, s - dLat, e + dLon, n + dLat];
}

export const ringOf = ([w, s, e, n]: LonLatBox): [number, number][] => [
  [w, s],
  [e, s],
  [e, n],
  [w, n],
];

/** The pilot's 19 shards (plan, Stage 3: the pilot's geometry), z10 x/y. */
export const A2_SHARDS: TileKey[] = [
  [533, 346],
  [533, 347],
  [534, 346],
  [534, 347],
  [534, 348],
  [535, 345],
  [535, 346],
  [535, 347],
  [535, 348],
  [536, 345],
  [536, 346],
  [536, 347],
  [536, 348],
  [537, 345],
  [537, 346],
  [537, 347],
  [537, 348],
  [538, 345],
  [538, 346],
].map(([x, y]) => ({ z: 10, x: x!, y: y! }));
