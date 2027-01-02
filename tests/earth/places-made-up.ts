import { createGeoReference, localToLonLat } from '../../src/geo/projection';
import type { TileFeatures } from '../../src/earth/contract';
import {
  FORMAT,
  type AreaEntry,
  type BuildingEntry,
  type Entry,
  type LonLat,
  type Place,
} from '../../src/earth/places/types';
import { street, tile } from './made-up';

export const made = tile(street);
/** An outline in the made-up tile's frame, as a place file has it. */
export const placed = (ring: readonly { x: number; y: number }[], of: TileFeatures = made) =>
  ring.map((point): LonLat => {
    const { lon, lat } = localToLonLat(createGeoReference(of.frame), point);
    return [lon, lat];
  });
export const box = (minX: number, minY: number, maxX: number, maxY: number) =>
  placed([
    { x: minX, y: minY },
    { x: maxX, y: minY },
    { x: maxX, y: maxY },
    { x: minX, y: maxY },
  ]);

const photo = 'A photo of the street side, 2024. https://example.org/a.jpg';
type Made = Partial<Omit<Entry, 'history' | 'affects' | 'edit'>> & {
  state?: 'proposed' | 'accepted' | 'replaced' | 'locked';
  accepted?: string;
  basedOn?: string;
};
const common = (id: string, { state = 'accepted', accepted, basedOn, ...more }: Made) => ({
  ...{ why: `Because of ${id}`, evidence: photo, author: 'Agent One', source: 'A photo' },
  ...{ licence: 'CC BY 4.0', date: '2027-01-01' },
  ...more,
  history: {
    ...{ id, basedOn: basedOn ?? null, rejected: [], state },
    log: [
      { state: 'proposed' as const, by: 'Agent One', date: '2027-01-01' },
      ...(state === 'proposed'
        ? []
        : [
            {
              ...{ state: 'accepted' as const, by: 'Agent Two', reviewer: 'AI' as const },
              date: accepted ?? '2027-01-02',
            },
          ]),
      ...(state === 'replaced' || state === 'locked'
        ? [{ state, by: 'Cheng', reviewer: 'person' as const, date: '2027-01-03' }]
        : []),
    ],
  },
});
export const area = (
  id: string,
  edit: AreaEntry['edit'],
  more: Made & { where?: LonLat[]; only?: AreaEntry['affects']['only'] } = {},
): AreaEntry => {
  const { where = box(-20, -20, 200, 120), only, ...rest } = more;
  return { affects: { area: where, ...(only && { only }) }, edit, ...common(id, rest) };
};
export const one = (
  id: string,
  ref: string,
  edit: BuildingEntry['edit'],
  more: Made = {},
): BuildingEntry => {
  const feature = street.find((f) => f.ref === ref)!;
  return {
    affects: {
      building: {
        ...{ ref: `made:${ref}`, outline: placed(feature.rings[0]!.slice(0, -1)) },
        ...{ outlineSource: 'OpenStreetMap contributors', outlineLicence: 'ODbL 1.0' },
      },
    },
    edit,
    ...common(id, more),
  };
};
export const place = (...entries: Entry[]): Place => ({
  ...{ format: FORMAT, name: 'A made-up street', area: box(-1000, -1000, 1000, 1000) },
  entries,
});
