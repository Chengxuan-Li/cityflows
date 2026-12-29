// Prototype (not for main): the buildings of one tile that say little about themselves, so that the
// rules decide much, for the tests of what an edit rebuilds (dev/globe/rebuild.ts).
import {
  EXTENT,
  unitToLonLat,
  type Props,
  type RawFeature,
  type TileId,
} from '../../dev/globe/overture';
import { patchSet, readPatchFile, type PatchValues } from '../../dev/globe/patches';

/** The number of the first house of the row (`street`). */
export const ROW = 800;
/** Where a building stands in its tile, units, west and north first. */
const spot = (i: number) =>
  i < ROW
    ? { x: 400 + (i % 12) * 270, y: 400 + Math.floor(i / 12) * 270 }
    : { x: 400 + (i - ROW) * 24, y: 3000 };

/** Its facts, by its number: with and without a height, floors, a roof, a colour. */
const said: Props[] = [
  { class: 'house' },
  { class: 'house', num_floors: 2 },
  { class: 'garage' },
  { class: 'house', height: 9 },
  { class: 'house', height: 7, roof_shape: 'gabled' },
  { class: 'apartments', num_floors: 5, facade_color: '#cc8844' },
  { class: 'shed', height: 2.5 },
  { subtype: 'residential' },
];

/** `count` buildings that stand apart. Every eighth that is flats is made of two parts, one with floors
 * alone. After those come `row` houses that touch, numbered from `ROW`. */
export function street(tile: TileId, { count = 48, row = 0 } = {}) {
  const box = (x: number, y: number, w: number, h: number) => [
    (
      [
        [x, y],
        [x + w, y],
        [x + w, y + h],
        [x, y + h],
      ] as const
    ).map(([u, v]): [number, number] => [tile.x * EXTENT + u, tile.y * EXTENT + v]),
  ];
  const feature = (record: string, geometry: ReturnType<typeof box>, props: Props): RawFeature => ({
    id: `gers-${record}`,
    type: 3,
    geometry,
    crosses: false,
    props: {
      ...props,
      sources: JSON.stringify([
        { property: '', dataset: 'OpenStreetMap', record_id: `${record}@1` },
      ]),
    },
  });
  const buildings = [
    ...Array.from({ length: count }, (_, i) => {
      const { x, y } = spot(i);
      return feature(`w${100 + i}`, box(x, y, 32 + (i % 5) * 9, 26), said[i % said.length]!);
    }),
    ...Array.from({ length: row }, (_, i) =>
      feature(`w${100 + ROW + i}`, box(spot(ROW + i).x, 3000, 24, 30), {
        class: 'house',
        height: 8 + (i % 3),
      }),
    ),
  ];
  const parts = Array.from({ length: Math.ceil(count / 8) }, (_, i) => i * 8 + 5)
    .filter((i) => i < count)
    .flatMap((i) => {
      const { x, y } = spot(i);
      const building_id = `gers-w${100 + i}`;
      return [
        feature(`w${2000 + i}`, box(x, y, 14, 26), { building_id, num_floors: 7 }),
        feature(`w${3000 + i}`, box(x + 14, y, 12, 26), { building_id }),
      ];
    });
  return { buildings, parts };
}

/** The ground the building of a number stands on, longitude and latitude. */
export function placeOf(tile: TileId, i: number): [number, number] {
  const { x, y } = spot(i);
  const { lon, lat } = unitToLonLat(tile.x * EXTENT + x + 10, tile.y * EXTENT + y + 10);
  return [lon, lat];
}

/** One patch file that sets values of buildings by their numbers, as the page has it. */
export const patched = (tile: TileId, sets: Record<number, PatchValues>) =>
  patchSet([
    readPatchFile(
      JSON.stringify({
        header: {
          id: 'test',
          licence: 'CC0-1.0',
          credit: 'a test',
          source: 'a test',
          date: '2026-12-28',
        },
        patches: Object.entries(sets).map(([i, set]) => ({
          ref: `osm:way/${100 + Number(i)}`,
          anchor: placeOf(tile, Number(i)),
          set,
        })),
      }),
    ),
  ]);

/** A slope with a hollow. */
export const slope = (tile: TileId) => (ux: number, uy: number) =>
  280 + (ux - tile.x * EXTENT) / 200 + 6 * Math.sin((uy - tile.y * EXTENT) / 700);
