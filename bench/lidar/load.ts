import { readFileSync } from 'node:fs';
import Flatbush from 'flatbush';
import { pointInPolygon } from '../../src/geo/polyline';
import { localToLonLat, lonLatToLocal } from '../../src/geo/projection';
import type { Vec2 } from '../../src/geo/vec2';
import type { ClassMasks } from '../../src/importers/lidar/classes';
import type { Cloud, Masks } from '../../src/importers/lidar/classify';
import { readLas } from '../../src/importers/lidar/las';
import { lonLatToUtm, utmToLonLat } from '../../src/importers/lidar/utm';
import { parseOsm } from '../../src/importers/osm/parse';
import { polygonCenter } from '../../src/importers/osm/places';
import type { City, ContextAreaFeature } from '../../src/schema';

// TASK-580: the bench side of the LiDAR pipeline: files in, the city's frame out.

export const ZONE = 18;
export const SOURCE = 'usgs-3dep-ny-fingerlakes-2020';
export type Box = [number, number, number, number];
export interface Area {
  name: string;
  box: Box;
  role: 'development' | 'held-out';
}

export function readAreas(): Area[] {
  const file = JSON.parse(readFileSync('bench/lidar/areas.json', 'utf8')) as {
    areas: Record<string, { box: Box; role: Area['role'] }>;
  };
  return Object.entries(file.areas).map(([name, a]) => ({ name, box: a.box, role: a.role }));
}

export function readProject(path: string) {
  return JSON.parse(readFileSync(path, 'utf8')) as { city: City } & Record<string, unknown>;
}

/** A UTM box as a closed ring in the city's frame. */
export function boxRing(city: City, [x0, y0, x1, y1]: Box): Vec2[] {
  const corners: [number, number][] = [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
    [x0, y0],
  ];
  return corners.map(([e, n]) => lonLatToLocal(city.geo!, utmToLonLat(ZONE, e, n)));
}

/** An area's points in the city's frame, with their UTM positions kept for the boxes; `path` the
 * survey (TASK-592: the sidecars' writer names it). */
export function readCloud(
  city: City,
  name: string,
  path = `lidar-data/${name}.las`,
): Cloud & { e: Float64Array; n: Float64Array; intensity: Uint16Array } {
  const las = readLas(new Uint8Array(readFileSync(path)));
  const x = new Float64Array(las.count),
    y = new Float64Array(las.count);
  for (let i = 0; i < las.count; i++) {
    const p = lonLatToLocal(city.geo!, utmToLonLat(ZONE, las.x[i]!, las.y[i]!));
    x[i] = p.x;
    y[i] = p.y;
  }
  return {
    count: las.count,
    x,
    y,
    z: las.z,
    numberOfReturns: las.numberOfReturns,
    returnNumber: las.returnNumber,
    survey: las.classification,
    intensity: las.intensity,
    e: las.x,
    n: las.y,
  };
}

/** The UTM easting and northing of a local point. */
export function localToUtm(city: City, p: Vec2) {
  return lonLatToUtm(ZONE, localToLonLat(city.geo!, p));
}

/** Widths of bridges by class, metres, where the way carries neither `width` nor `lanes`. */
const bridgeWidth: Record<string, number> = {
  motorway: 14,
  trunk: 12,
  primary: 12,
  secondary: 10,
  tertiary: 10,
  residential: 8,
  unclassified: 8,
  service: 6,
};

/** The OSM masks: bridges and power lines from the extract (the city keeps no road or rail
 * tags), water and footprints from the city. */
export function readMasks(city: City, extract: string): Masks & { osmTrees: number } {
  const osm = parseOsm(readFileSync(extract, 'utf8'));
  if (typeof osm === 'string') throw new Error(osm);
  const nodes = new Map(osm.node.map((n) => [n.id, n]));
  const line = (refs: number[]) =>
    refs.flatMap((ref) => {
      const node = nodes.get(ref);
      return node ? [lonLatToLocal(city.geo!, node)] : [];
    });
  const bridges: Masks['bridges'] = [];
  const power: Masks['power'] = [];
  for (const way of osm.way) {
    const t = way.tag;
    if (t.bridge && t.bridge !== 'no' && (t.highway || t.railway)) {
      const lanes = Number(t.lanes);
      const widthM =
        Number.parseFloat(t.width ?? '') ||
        (lanes > 0 ? lanes * 3.5 + 2 : t.railway ? 5 : (bridgeWidth[t.highway ?? ''] ?? 4));
      bridges.push({ line: line(way.nd), widthM });
    }
    if (t.power === 'line' || t.power === 'minor_line') power.push(line(way.nd));
  }
  const areas = (city.context?.features ?? []).filter(
    (f): f is ContextAreaFeature => f.kind === 'area',
  );
  return {
    footprints: areas.filter((f) => f.class === 'building').map((f) => f.rings[0]!),
    water: areas.filter((f) => f.class === 'water').map((f) => f.rings),
    bridges,
    power,
    osmTrees: osm.node.filter((n) => n.tag.natural === 'tree').length,
  };
}

/** TASK-590: the surfaces the point classes need, from the extract: carriageways (road classes a
 * vehicle drives, by `width`, else `lanes` at 3.2 m, else the class's width below), car parks
 * (closed `amenity=parking` ways) and rail (`railway=rail`, `light_rail`, `tram`). */
const carriageway: Record<string, number> = {
  ...bridgeWidth,
  motorway_link: 7,
  trunk_link: 7,
  primary_link: 7,
  secondary_link: 7,
  tertiary_link: 7,
  living_street: 6,
  busway: 7,
};
export function readClassMasks(city: City, extract: string): ClassMasks {
  const osm = parseOsm(readFileSync(extract, 'utf8'));
  if (typeof osm === 'string') throw new Error(osm);
  const nodes = new Map(osm.node.map((n) => [n.id, n]));
  const line = (refs: number[]) =>
    refs.flatMap((ref) => {
      const node = nodes.get(ref);
      return node ? [lonLatToLocal(city.geo!, node)] : [];
    });
  const roads: ClassMasks['roads'] = [];
  const parking: ClassMasks['parking'] = [];
  const rail: ClassMasks['rail'] = [];
  for (const way of osm.way) {
    const t = way.tag;
    const width = carriageway[t.highway ?? ''];
    if (width !== undefined && t.area !== 'yes') {
      const lanes = Number(t.lanes);
      roads.push({
        line: line(way.nd),
        widthM: Number.parseFloat(t.width ?? '') || (lanes > 0 ? lanes * 3.2 : width),
      });
    }
    if (t.amenity === 'parking' && way.nd.length > 3 && way.nd[0] === way.nd.at(-1))
      parking.push(line(way.nd));
    if (t.railway === 'rail' || t.railway === 'light_rail' || t.railway === 'tram')
      rail.push(line(way.nd));
  }
  return { ...readMasks(city, extract), roads, parking, rail };
}

/** How far a point lies from the nearest footprint (0 inside, Infinity beyond 3 m), with a 20 m
 * bucket index (TASK-582's crown test). */
export function footprintTest(rings: Vec2[][]) {
  const B = 20,
    REACH = 3;
  const buckets = new Map<string, Vec2[][]>();
  for (const open of rings) {
    const first = open[0]!,
      last = open[open.length - 1]!;
    const ring = first.x === last.x && first.y === last.y ? open : [...open, first];
    const xs = ring.map((q) => q.x),
      ys = ring.map((q) => q.y);
    for (
      let bx = Math.floor((Math.min(...xs) - REACH) / B);
      bx <= Math.floor((Math.max(...xs) + REACH) / B);
      bx++
    )
      for (
        let by = Math.floor((Math.min(...ys) - REACH) / B);
        by <= Math.floor((Math.max(...ys) + REACH) / B);
        by++
      ) {
        const k = `${bx},${by}`;
        const list = buckets.get(k);
        if (list) list.push(ring);
        else buckets.set(k, [ring]);
      }
  }
  return (p: Vec2) => {
    let best = Infinity;
    for (const ring of buckets.get(`${Math.floor(p.x / B)},${Math.floor(p.y / B)}`) ?? []) {
      if (pointInPolygon(p, ring)) return 0;
      for (let i = 1; i < ring.length; i++) {
        const a = ring[i - 1]!,
          b = ring[i]!;
        const dx = b.x - a.x,
          dy = b.y - a.y;
        const t = Math.max(
          0,
          Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)),
        );
        best = Math.min(best, Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy));
      }
    }
    return best <= REACH ? best : Infinity;
  };
}

/** Which of the city's buildings OSM gives a `roof:shape` and a `height`: by the building way's
 * or relation's first outer node, in the outline. */
export function osmRoofTags(city: City, extract: string) {
  const osm = parseOsm(readFileSync(extract, 'utf8'));
  if (typeof osm === 'string') throw new Error(osm);
  const nodes = new Map(osm.node.map((n) => [n.id, n]));
  const tagged: { at: Vec2[]; shape?: string; height?: string }[] = [];
  for (const way of osm.way)
    if (way.tag.building && (way.tag['roof:shape'] || way.tag.height))
      tagged.push({
        at: way.nd.flatMap((ref) => {
          const node = nodes.get(ref);
          return node ? [lonLatToLocal(city.geo!, node)] : [];
        }),
        shape: way.tag['roof:shape'],
        height: way.tag.height,
      });
  return tagged;
}

const ringArea = (ring: readonly Vec2[]) =>
  Math.abs(
    ring.reduce(
      (s, a, i) => s + a.x * ring[(i + 1) % ring.length]!.y - ring[(i + 1) % ring.length]!.x * a.y,
      0,
    ),
  ) / 2;

/** Reference heights by the index of the city's context feature, matched as bench/withhold.ts
 * matches them: the one reference footprint that holds the building's centre and is between half
 * and twice its area. For scoring only: the reference is not copied into the city. */
export function referenceHeights(city: City, file: string, field: string) {
  type Feature = {
    properties: Record<string, unknown>;
    geometry: { type: string; coordinates: unknown };
  };
  const reference = JSON.parse(readFileSync(file, 'utf8')) as { features: Feature[] };
  const polygons: { ring: Vec2[]; heightM: number; m2: number }[] = [];
  for (const feature of reference.features) {
    const heightM = Number(feature.properties[field]);
    if (!(heightM > 0)) continue;
    const shapes = (
      feature.geometry.type === 'Polygon'
        ? [feature.geometry.coordinates]
        : feature.geometry.coordinates
    ) as [number, number][][][];
    for (const [outer] of shapes) {
      const ring = outer!.map(([lon, lat]) => lonLatToLocal(city.geo!, { lon, lat }));
      polygons.push({ ring, heightM, m2: ringArea(ring) });
    }
  }
  const index = new Flatbush(polygons.length);
  for (const { ring } of polygons) {
    const xs = ring.map((p) => p.x),
      ys = ring.map((p) => p.y);
    index.add(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys));
  }
  index.finish();
  const heights = new Map<number, number>();
  (city.context?.features ?? []).forEach((f, i) => {
    if (f.kind !== 'area' || f.class !== 'building') return;
    const outer = f.rings[0]!;
    const centre = polygonCenter(outer.slice(0, -1));
    if (!centre) return;
    const m2 = ringArea(outer);
    const hits = index
      .search(centre.x, centre.y, centre.x, centre.y)
      .filter(
        (k) =>
          pointInPolygon(centre, polygons[k]!.ring) &&
          polygons[k]!.m2 > m2 / 2 &&
          polygons[k]!.m2 < m2 * 2,
      );
    if (hits.length === 1) heights.set(i, polygons[hits[0]!]!.heightM);
  });
  return heights;
}
