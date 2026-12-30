/** A few made-up streets and houses with every kind of mesh a town has, so that the scene's programs
 * are compiled while the visitor still looks at the globe. */
import type { OsmData } from '../../importers/osm/parse';
import type { Vec2 } from '../../geo/vec2';
import type { ContextAreaFeature } from '../../schema/city';
import { frameOf, tileAt, type TileFeatures } from '../contract';
import { unitToLonLat, type Box } from './streets/facts';

/** Where it lies does not show; the sun of central Europe. */
export const SPECIMEN_AT = { lon: 8, lat: 48 };
export const SPECIMEN_M = 300;

type Tags = Record<string, string>;
type Points = [x: number, y: number][];

/** Metres east and south of the box's north-west corner. */
export function specimenStreets(box: Box, mPerUnit: number): OsmData {
  const node: OsmData['node'] = [];
  const way: OsmData['way'] = [];
  const ids = new Map<string, number>();
  const point = ([x, y]: Points[number], tag: Tags = {}) => {
    const key = `${x},${y}`;
    let id = ids.get(key);
    if (id) Object.assign(node[id - 1]!.tag, tag);
    else {
      id = node.length + 1;
      ids.set(key, id);
      node.push({
        id,
        ...unitToLonLat(box.minX + x / mPerUnit, box.minY + y / mPerUnit),
        tag: { ...tag },
      });
    }
    return id;
  };
  const line = (tag: Tags, points: Points) =>
    way.push({ id: 1000 + way.length, nd: points.map((p) => point(p)), tag });
  const area = (tag: Tags, x: number, y: number, w: number, d: number) =>
    line(tag, [
      [x, y],
      [x + w, y],
      [x + w, y + d],
      [x, y + d],
      [x, y],
    ]);
  const road = { sidewalk: 'both', lanes: '2', lit: 'yes' };
  line({ highway: 'primary', name: 'Long Street', ...road, lanes: '4' }, [
    [-20, 150],
    [100, 150],
    [200, 150],
    [320, 150],
  ]);
  line({ highway: 'residential', name: 'Cross Street', ...road }, [
    [100, -20],
    [100, 150],
    [100, 320],
  ]);
  line({ highway: 'service' }, [
    [200, 150],
    [200, 190],
  ]);
  line({ highway: 'footway' }, [
    [110, 60],
    [180, 60],
  ]);
  point([100, 150], { highway: 'traffic_signals', crossing: 'traffic_signals' });
  point([200, 150], { highway: 'crossing', crossing: 'uncontrolled' });
  line({ railway: 'rail', electrified: 'contact_line', usage: 'main' }, [
    [-20, 285],
    [320, 285],
  ]);
  area({ natural: 'water', water: 'river' }, 220, 0, 60, 90);
  area({ leisure: 'park' }, 110, 10, 100, 80);
  area({ landuse: 'forest' }, 0, 0, 80, 60);
  area({ landuse: 'residential' }, 0, 60, 90, 80);
  area({ landuse: 'orchard' }, 110, 230, 80, 40);
  area({ amenity: 'parking' }, 180, 190, 60, 35);
  for (const [i, natural] of ['tree', 'tree', 'tree', 'tree', 'shrub'].entries())
    point([120 + 12 * i, 200], {
      natural,
      ...(i % 2 && { leaf_type: 'needleleaved' }),
    });
  return { node, way, relation: [] };
}

/** The houses, in the frame of the tile that holds the place. */
export function specimenHouses(): TileFeatures {
  const tile = tileAt(SPECIMEN_AT.lon, SPECIMEN_AT.lat);
  const frame = frameOf(tile);
  const side = frame.sideM;
  // The place in the tile's frame: both are Mercator.
  const x0 = (((SPECIMEN_AT.lon + 180) / 360) * 2 ** tile.z - tile.x - 0.5) * side;
  const s = Math.sin((SPECIMEN_AT.lat * Math.PI) / 180);
  const y0 =
    ((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * 2 ** tile.z - tile.y - 0.5) * side;
  const ring = (x: number, y: number, w: number, d: number): Vec2[] =>
    [
      [x, y],
      [x + w, y],
      [x + w, y + d],
      [x, y + d],
      [x, y],
    ].map(([a, b]) => ({ x: x0 + a! - SPECIMEN_M / 2, y: y0 + b! - SPECIMEN_M / 2 }));
  const house = (
    i: number,
    [x, y, w, d]: [number, number, number, number],
    more: Partial<ContextAreaFeature>,
  ): ContextAreaFeature => ({
    kind: 'area',
    class: 'building',
    ref: `specimen/${i}`,
    rings: [ring(x, y, w, d)],
    ...more,
  });
  const kinds: Partial<ContextAreaFeature>[] = [
    { sub: 'house', levels: 2, roof: { shape: 'gabled' } },
    { sub: 'apartments', levels: 5, roof: { shape: 'flat' } },
    { sub: 'apartments', levels: 4, roof: { shape: 'hipped' } },
    { sub: 'office', levels: 8 },
    { sub: 'retail', levels: 1 },
    { sub: 'church', heightM: 18 },
    { sub: 'garage', levels: 1 },
    { sub: 'industrial', levels: 1 },
  ];
  return {
    tile,
    frame,
    features: kinds.map((more, i) =>
      house(i, [10 + 34 * i, i % 2 ? 170 : 105, more.sub === 'garage' ? 4 : 20, 14], more),
    ),
    country: 'DE',
  } as TileFeatures;
}
