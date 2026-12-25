import {
  parallelOffset,
  pointInPolygon,
  polylineCrossings,
  polylineLength,
} from '../../geo/polyline';
import type { Vec2 } from '../../geo/vec2';
import Flatbush from 'flatbush';
import type { Diagnostic } from '../../network';
import { cemtClearanceM } from '../../network/navigation';
import {
  buildingThemes,
  type ContextArea,
  type ContextAreaFeature,
  type ContextFeature,
  type ContextLine,
  type RoofShape,
} from '../../schema';
import { clip, polygonSources } from './buildings';
import { osmRef } from './ref';
import { clipPart, contains, type Bounds } from './clip';
import { seaPolygons } from './coastline';
import { drivableClass, isJetBridge } from './filter';
import type { OsmData, OsmTags } from './parse';
import { surfaceLot } from './lots';
import { polygonCenter } from './places';
import { landCover } from './land-cover';
import { importTurbines, isWindTurbine } from './turbines';
import { barrierClass, barrierDetails, barrierNodes, damArea } from './waterworks';
import { settleSolar } from './solar';
import { importPower } from './power';
import { importStructures } from './structures';
import { importLandforms } from './landforms';

function areaClass(tag: OsmTags): ContextArea | undefined {
  if (isWindTurbine(tag)) return;
  if (tag.building && tag.building !== 'no') return 'building';
  if (tag.power === 'substation') return; // a yard: importPower (power.ts)
  if (
    tag.natural === 'water' ||
    tag.waterway === 'riverbank' ||
    ['reservoir', 'basin'].includes(tag.landuse ?? '') ||
    ['water_hazard', 'lateral_water_hazard'].includes(tag.golf ?? '')
  )
    return 'water';
  const cover = landCover(tag);
  if (cover) return cover.class;
  if (damArea(tag)) return 'landuse';
  if (
    ['residential', 'commercial', 'retail', 'industrial', 'railway', 'construction'].includes(
      tag.landuse ?? '',
    ) ||
    tag.man_made === 'pier'
  )
    return 'landuse';
  if (tag.amenity === 'parking') return 'parking';
}

/** TASK-201: a `building:part` area that is not itself tagged as a building. */
const buildingPart = (tag: OsmTags) =>
  !tag.building && !!tag['building:part'] && tag['building:part'] !== 'no';

/** TASK-273: a city wall, by either tagging; its stairs (`highway=steps`) are walk, and a wall
 * mapped as a building (a gate or tower over the wall) is that building. */
const cityWall = (tag: OsmTags) =>
  (tag.barrier === 'city_wall' || tag.historic === 'citywalls') &&
  tag.highway !== 'steps' &&
  (!tag.building || tag.building === 'no');
const walkways = new Set(['footway', 'path', 'pedestrian', 'cycleway', 'bridleway']);
const waterways = new Set(['river', 'stream', 'canal']);
const cemtClasses = new Set(Object.keys(cemtClearanceM));

/** TASK-509: what a waterway's bridges must clear: its UNECE (CEMT) class, the vessel height
 * limit tagged on it (`maxheight:physical`, else `maxheight`), and whether boats may use it. */
function navigation(tag: OsmTags) {
  const cemt = tag.CEMT?.trim();
  const maxheightM = measurement(tag['maxheight:physical'] ?? tag.maxheight);
  const boat = tag.boat === 'yes' ? true : tag.boat === 'no' ? false : undefined;
  return {
    ...(cemt && cemtClasses.has(cemt) && { cemt }),
    ...(maxheightM !== undefined && { maxheightM }),
    ...(boat !== undefined && { boat }),
  };
}

function lineClass(tag: OsmTags): ContextLine | undefined {
  const barrier = barrierClass(tag);
  if (barrier) return barrier;
  // A hedge is a row of shrubs (`sub: 'hedge'`), drawn as a tree row is.
  if (tag.natural === 'tree_row' || tag.barrier === 'hedge') return 'tree_row';
  if (cityWall(tag)) return 'city_wall';
  // TASK-488: a waterway in any tunnel (culvert, covered) is not open water.
  if (waterways.has(tag.waterway ?? ''))
    return tag.tunnel && tag.tunnel !== 'no' ? undefined : 'waterway';
  if (tag.tunnel === 'yes' && Number(tag.layer) < 0) return;
  // railway=monorail: a guideway (render3d/monorail.ts); none in a tunnel or a building passage.
  if (tag.railway === 'monorail') return tag.tunnel && tag.tunnel !== 'no' ? undefined : 'monorail';
  if (['rail', 'light_rail', 'subway', 'narrow_gauge'].includes(tag.railway ?? '')) return 'rail';
  if (tag.railway === 'tram') return 'tram';
}

// Douglas-Peucker, including closed rings (whose first split is the farthest vertex).
function simplify(points: Vec2[]): Vec2[] {
  if (points.length < 3) return points;
  const keep = new Set([0, points.length - 1]);
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [first, last] = stack.pop()!;
    const a = points[first!]!,
      b = points[last!]!;
    const dx = b.x - a.x,
      dy = b.y - a.y,
      length2 = dx * dx + dy * dy;
    let maximum = 0.3 ** 2,
      split = -1;
    for (let i = first! + 1; i < last!; i++) {
      const p = points[i]!;
      const t = length2
        ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length2))
        : 0;
      const distance2 = (p.x - a.x - t * dx) ** 2 + (p.y - a.y - t * dy) ** 2;
      if (distance2 > maximum) {
        maximum = distance2;
        split = i;
      }
    }
    if (split >= 0) {
      keep.add(split);
      stack.push([first!, split], [split, last!]);
    }
  }
  return points.filter((_, i) => keep.has(i));
}

const area = (ring: Vec2[]) =>
  Math.abs(
    ring.reduce((sum, a, i) => {
      const b = ring[(i + 1) % ring.length]!;
      return sum + a.x * b.y - b.x * a.y;
    }, 0) / 2,
  );

export function measurement(value: string | undefined, allowZero = false): number | undefined {
  if (!value) return;
  const match = /^\s*(\d+(?:\.\d+)?)\s*(m|ft|')?\s*$/.exec(value);
  if (!match) return;
  const n = Number(match[1]) * (match[2] === 'ft' || match[2] === "'" ? 0.3048 : 1);
  return Number.isFinite(n) && (n > 0 || (allowZero && n === 0)) ? n : undefined;
}

const roofShapes = new Set<RoofShape>([
  'flat',
  'gabled',
  'hipped',
  'pyramidal',
  'skillion',
  'mansard',
  'gambrel',
  'half-hipped',
  'round',
  'dome',
  'onion',
]);
const namedColours: Record<string, string> = {
  black: '#000000',
  silver: '#c0c0c0',
  gray: '#808080',
  grey: '#808080',
  white: '#ffffff',
  maroon: '#800000',
  red: '#ff0000',
  purple: '#800080',
  fuchsia: '#ff00ff',
  green: '#008000',
  lime: '#00ff00',
  olive: '#808000',
  yellow: '#ffff00',
  navy: '#000080',
  blue: '#0000ff',
  teal: '#008080',
  aqua: '#00ffff',
  orange: '#ffa500',
  brown: '#a52a2a',
  beige: '#f5f5dc',
  tan: '#d2b48c',
  pink: '#ffc0cb',
  gold: '#ffd700',
  darkred: '#8b0000',
  darkgreen: '#006400',
  darkblue: '#00008b',
  darkgray: '#a9a9a9',
  darkgrey: '#a9a9a9',
  lightgray: '#d3d3d3',
  lightgrey: '#d3d3d3',
  lightblue: '#add8e6',
  lightgreen: '#90ee90',
  lightyellow: '#ffffe0',
  salmon: '#fa8072',
  darksalmon: '#e9967a',
  coral: '#ff7f50',
  bisque: '#ffe4c4',
  ivory: '#fffff0',
  whitesmoke: '#f5f5f5',
  gainsboro: '#dcdcdc',
  chocolate: '#d2691e',
  sienna: '#a0522d',
  saddlebrown: '#8b4513',
  firebrick: '#b22222',
  rosybrown: '#bc8f8f',
  slategray: '#708090',
  slategrey: '#708090',
};

function colour(value: string | undefined): string | undefined {
  const normalized = value?.trim().toLowerCase();
  if (!normalized) return;
  if (/^#[0-9a-f]{6}$/.test(normalized)) return normalized;
  if (/^#[0-9a-f]{3}$/.test(normalized))
    return '#' + [...normalized.slice(1)].map((c) => c + c).join('');
  return Object.hasOwn(namedColours, normalized) ? namedColours[normalized] : undefined;
}

function nonnegativeMeasurement(value: string | undefined): number | undefined {
  return measurement(value, true);
}

function direction(value: string | undefined): number | undefined {
  if (!value?.trim()) return;
  const compass = [
    'N',
    'NNE',
    'NE',
    'ENE',
    'E',
    'ESE',
    'SE',
    'SSE',
    'S',
    'SSW',
    'SW',
    'WSW',
    'W',
    'WNW',
    'NW',
    'NNW',
  ];
  const index = compass.indexOf(value.trim().toUpperCase());
  if (index >= 0) return index * 22.5;
  const degrees = Number(value);
  return Number.isFinite(degrees) ? ((degrees % 360) + 360) % 360 : undefined;
}

function buildingDetails(
  tag: OsmTags,
  mappedShapes: Map<string, { shape: RoofShape; count: number }>,
) {
  const colourValue = colour(tag['building:colour']);
  const material = tag['building:material']?.trim().toLowerCase();
  const minLevel = nonnegativeMeasurement(tag['building:min_level']);
  const minHeightM =
    nonnegativeMeasurement(tag.min_height) ??
    (minLevel !== undefined
      ? minLevel * 3
      : (tag.building ?? tag['building:part']) === 'roof'
        ? 3
        : undefined);
  const rawShape = tag['roof:shape']?.trim().toLowerCase();
  let shape: RoofShape = 'flat';
  if (rawShape) {
    if (roofShapes.has(rawShape as RoofShape)) shape = rawShape as RoofShape;
    else {
      shape =
        rawShape === 'quadruple_saltbox' ? 'hipped' : rawShape === 'saltbox' ? 'gabled' : 'flat';
      const previous = mappedShapes.get(rawShape);
      mappedShapes.set(rawShape, { shape, count: (previous?.count ?? 0) + 1 });
    }
  }
  const heightM = nonnegativeMeasurement(tag['roof:height']);
  const levels = nonnegativeMeasurement(tag['roof:levels']);
  const roofColour = colour(tag['roof:colour']);
  const roofMaterial = tag['roof:material']?.trim().toLowerCase();
  const orientation = tag['roof:orientation'];
  const directionDeg = direction(tag['roof:direction']);
  const details: Omit<NonNullable<ContextAreaFeature['roof']>, 'shape'> = {
    ...(heightM !== undefined && { heightM }),
    ...(levels !== undefined && { levels }),
    ...(roofColour && { colour: roofColour }),
    ...(roofMaterial && { material: roofMaterial }),
    ...((orientation === 'along' || orientation === 'across') && { orientation }),
    ...(directionDeg !== undefined && { directionDeg }),
  };
  return {
    ...(rawShape || Object.keys(details).length ? { roof: { shape, ...details } } : {}),
    ...(colourValue && { colour: colourValue }),
    ...(material && { material }),
    ...(minHeightM !== undefined && { minHeightM }),
  };
}

/** TASK-570: a building's design theme, where `building:architecture` names one of the Model
 * city's (`buildingThemes`); real OSM values (gothic, baroque, modern) name none. */
function architectureOf(value: string | undefined) {
  const theme = buildingThemes.find((t) => t === value?.trim());
  return theme ? { architecture: theme } : {};
}

/** TASK-274: the largest building outline (m²) read as the tower of the elevator node inside it. */
export const elevatorTowerM2 = 16;

export function importContext(
  data: OsmData,
  positions: Map<number, Vec2>,
  bounds: Bounds,
  diagnostics: Diagnostic[] = [],
  omitLots = false,
): ContextFeature[] {
  // Snap inward at the boundary: every serialized tenth of a metre remains in the bbox.
  const snapped: Bounds = {
    min: { x: Math.ceil(bounds.min.x * 10) / 10, y: Math.ceil(bounds.min.y * 10) / 10 },
    max: { x: Math.floor(bounds.max.x * 10) / 10, y: Math.floor(bounds.max.y * 10) / 10 },
    ...(bounds.ring && { ring: bounds.ring }),
  };
  const round = (line: Vec2[]) =>
    simplify(line)
      .map((p) => ({ x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 }))
      .filter((p, i, a) => !i || p.x !== a[i - 1]!.x || p.y !== a[i - 1]!.y);
  const features: ContextFeature[] = [];
  const mappedShapes = new Map<string, { shape: RoofShape; count: number }>();
  /** A position rounded to 0.1 m, when it lies in the bounds. */
  const placeAt = (p: Vec2 | undefined) => {
    if (
      !p ||
      p.x < snapped.min.x ||
      p.y < snapped.min.y ||
      p.x > snapped.max.x ||
      p.y > snapped.max.y ||
      (snapped.ring && !pointInPolygon(p, snapped.ring))
    )
      return;
    return { x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 };
  };
  const pointAt = (id: number) => placeAt(positions.get(id));
  for (const node of data.node) {
    const lamp = node.tag.highway === 'street_lamp';
    if (!lamp && node.tag.natural !== 'tree') continue;
    const pos = pointAt(node.id);
    if (!pos) continue;
    const heightM = measurement(node.tag.height),
      crownM = lamp ? undefined : measurement(node.tag.diameter_crown);
    const sub = lamp ? (node.tag.lamp_mount ?? node.tag.support) : node.tag.leaf_type;
    features.push({
      kind: 'point',
      class: lamp ? 'street_lamp' : 'tree',
      pos,
      ref: osmRef('node', node.id),
      ...(heightM !== undefined && { heightM }),
      ...(crownM !== undefined && { crownM }),
      ...(sub && { sub }),
    });
  }
  /** A ring clipped to the bounds and rounded, closed; none under 4 m². */
  const close = (ring: Vec2[]) => {
    const clipped = clip(ring, snapped);
    if (clipped.length < 3) return;
    const points = round([...clipped, clipped[0]!]);
    return points.length >= 4 && area(points) >= 4 ? points : undefined;
  };
  /** Each outer ring of a polygon source with its holes, clipped and rounded, and its `ref`
   * (TASK-593). */
  const areasOf = (source: ReturnType<typeof polygonSources>[number]) => {
    const projected = source.rings.flatMap(({ role, ids }) => {
      const ring = ids.slice(0, -1).map((id) => positions.get(id));
      return ring.every((p): p is Vec2 => p !== undefined) ? [{ role, ring, ids }] : [];
    });
    const outers = projected.filter((r) => r.role === 'outer');
    const innerOwners = projected
      .filter((r) => r.role === 'inner')
      .map(({ ring }) => ({
        ring,
        owner: outers
          .filter((outer) => pointInPolygon(ring[0]!, [...outer.ring, outer.ring[0]!]))
          .sort((a, b) => area(a.ring) - area(b.ring))[0],
      }));
    // TASK-593: two outer rings that touch may share their lowest node; a ring is named by its
    // lowest node that no other outer ring of the relation has.
    const seen = new Set<number>(),
      shared = new Set<number>();
    if (outers.length > 1)
      for (const { ids } of outers)
        for (const id of new Set(ids)) (seen.has(id) ? shared : seen).add(id);
    return outers.flatMap((shape) => {
      const outer = close(shape.ring);
      if (!outer) return [];
      const own = shared.size ? shape.ids.filter((id) => !shared.has(id)) : shape.ids;
      const holes = innerOwners
        .filter((inner) => inner.owner === shape)
        .map((inner) => close(inner.ring))
        .filter((ring): ring is Vec2[] => !!ring);
      return area(outer) - holes.reduce((sum, hole) => sum + area(hole), 0) < 4
        ? []
        : [
            {
              rings: [outer, ...holes],
              ref: osmRef(source.type, source.id, own.length ? own : shape.ids),
            },
          ];
    });
  };
  const areas = (source: ReturnType<typeof polygonSources>[number]) =>
    areasOf(source).map(({ rings }) => rings);
  const lots: Vec2[][] = [];
  for (const source of polygonSources(data, (tag) => areaClass(tag) !== undefined, {
    ownInners: true,
  })) {
    if (omitLots && surfaceLot(source.tag)) {
      // Ground solar: the arrays over a car park the lots importer draws are its carports.
      lots.push(...areas(source).map((rings) => rings[0]!));
      continue;
    }
    for (const { rings, ref } of areasOf(source)) {
      const tag = source.tag;
      const kind = areaClass(tag)!;
      // TASK-488: water keeps its `water=*` kind (river, canal, harbour, pond).
      const sub =
        kind === 'building'
          ? tag.building
          : kind === 'parking'
            ? tag.parking
            : kind === 'water'
              ? (tag.water ??
                (tag.lock === 'yes' ? 'lock' : undefined) ??
                tag.landuse ??
                tag.natural ??
                tag.waterway)
              : tag.man_made === 'pier'
                ? 'pier'
                : kind === 'landuse' && damArea(tag)
                  ? 'dam'
                  : (landCover(tag)?.key ?? tag.landuse ?? tag.natural ?? tag.leisure);
      const heightM =
        kind === 'building' || (kind === 'landuse' && damArea(tag))
          ? measurement(tag.height)
          : undefined;
      const levels = kind === 'building' ? measurement(tag['building:levels']) : undefined;
      features.push({
        kind: 'area',
        class: kind,
        rings,
        ref,
        ...(sub && { sub }),
        ...(heightM !== undefined && { heightM }),
        ...(levels !== undefined && { levels }),
        ...(kind === 'building' && buildingDetails(tag, mappedShapes)),
        ...(kind === 'building' && architectureOf(tag['building:architecture'])),
      });
    }
  }
  // TASK-488: the sea, from the coastline closed against the bounds.
  const sea = seaPolygons(
    data,
    positions,
    snapped.ring ?? [
      snapped.min,
      { x: snapped.max.x, y: snapped.min.y },
      snapped.max,
      { x: snapped.min.x, y: snapped.max.y },
    ],
  );
  if (sea.open)
    diagnostics.push({
      severity: 'warning',
      code: 'osm_coastline_open',
      refs: [],
      message: `Left out the sea: ${sea.open} coastline ${sea.open === 1 ? 'line ends' : 'lines end'} inside the area`,
    });
  for (const [outer, ...holes] of sea.polygons) {
    const ring = close(outer!);
    if (!ring) continue;
    features.push({
      kind: 'area',
      class: 'water',
      sub: 'sea',
      rings: [ring, ...holes.map(close).filter((hole): hole is Vec2[] => !!hole)],
    });
  }
  // TASK-201: each part belongs to the smallest building outline around its centre; parts
  // outside every outline are left out (the outline is what 2D, demand and picking use).
  const buildings = features
    .filter((f): f is ContextAreaFeature => f.kind === 'area' && f.class === 'building')
    .map((feature) => ({ feature, area: area(feature.rings[0]!) }))
    .sort((a, b) => a.area - b.area);
  // TASK-523: the outlines by box; the smallest around a centre is the first in that order whose
  // box holds it (Lübeck's region tested every outline for each part).
  const buildingBoxes = ringBoxIndex(buildings.map(({ feature }) => feature.rings[0]!));
  const lotBoxes = ringBoxIndex(lots);
  settleSolar(
    features,
    (p) => buildingBoxes(p, p).some((i) => pointInPolygon(p, buildings[i]!.feature.rings[0]!)),
    diagnostics,
    (p) => lotBoxes(p, p).some((i) => pointInPolygon(p, lots[i]!)),
  );
  let orphans = 0;
  for (const source of polygonSources(data, buildingPart))
    for (const { rings, ref } of areasOf(source)) {
      const centre = polygonCenter(rings[0]!);
      const owner =
        centre &&
        buildingBoxes(centre, centre)
          .map((i) => buildings[i]!)
          .find(({ feature }) => pointInPolygon(centre, feature.rings[0]!));
      if (!owner) {
        orphans++;
        continue;
      }
      const tag = source.tag;
      const heightM = measurement(tag.height);
      const levels = measurement(tag['building:levels']);
      (owner.feature.parts ??= []).push({
        rings,
        ref,
        sub: tag['building:part']!,
        ...(heightM !== undefined && { heightM }),
        ...(levels !== undefined && { levels }),
        ...buildingDetails(tag, mappedShapes),
      });
    }
  if (orphans)
    diagnostics.push({
      severity: 'warning',
      code: 'osm_unsupported_tag',
      refs: [],
      message: `Left out ${orphans} building parts outside every building outline`,
    });
  const wooded = features.filter(
    (f): f is Extract<ContextFeature, { kind: 'area' }> =>
      f.kind === 'area' &&
      (f.class === 'green' || !!f.sub?.startsWith('solar')) &&
      ['wood', 'forest', 'nature_reserve', 'scrub', 'park', 'solar'].includes(
        f.sub?.split(':')[0] ?? '',
      ),
  );
  const woodedBoxes = ringBoxIndex(wooded.map((area) => area.rings[0]!));
  for (const way of data.way) {
    if (isJetBridge(way)) continue;
    const kind = lineClass(way.tag);
    const path =
      kind !== 'city_wall' &&
      ['footway', 'path', 'cycleway', 'pedestrian', 'steps', 'track'].includes(
        way.tag.highway ?? '',
      );
    // TASK-488: a pier mapped as a line is a deck of its `width`, else 2 m.
    const pier = way.tag.man_made === 'pier' && way.nd[0] !== way.nd.at(-1);
    if (!kind && !path && !pier) continue;
    // A dam on a closed way is an area unless tagged `area=no`.
    if (damArea(way.tag) && way.nd.length >= 4 && way.nd[0] === way.nd.at(-1)) continue;
    // Missing nodes break a line rather than drawing a fabricated bridge across the gap.
    let run: Vec2[] = [];
    const flush = () => {
      for (const part of clipPart(
        run.map((pos, i) => ({ key: String(i), pos })),
        snapped,
        'context',
        new Set(),
      )) {
        const line = round(part.points.map((point) => point.pos));
        const woodedNear = (points: Vec2[]) => {
          let minX = Infinity,
            minY = Infinity,
            maxX = -Infinity,
            maxY = -Infinity;
          for (const p of points) {
            minX = Math.min(minX, p.x);
            minY = Math.min(minY, p.y);
            maxX = Math.max(maxX, p.x);
            maxY = Math.max(maxY, p.y);
          }
          return woodedBoxes({ x: minX, y: minY }, { x: maxX, y: maxY }).map((i) => wooded[i]!);
        };
        if (line.length < 2 || polylineLength(line) < 2) continue;
        const widthM = measurement(way.tag.width);
        if (pier) {
          const width = widthM ?? 2;
          const ring = round(
            clip(
              [...parallelOffset(line, -width / 2), ...parallelOffset(line, width / 2).reverse()],
              snapped,
            ),
          );
          if (ring.length >= 3)
            features.push({
              kind: 'area',
              class: 'landuse',
              sub: 'pier',
              rings: [[...ring, ring[0]!]],
              ref: osmRef('way', way.id),
            });
          continue;
        }
        if (path) {
          if (
            !woodedNear(line).some(
              (area) =>
                line.some((p) => pointInPolygon(p, area.rings[0]!)) ||
                polylineCrossings(line, area.rings[0]!).length > 0,
            )
          )
            continue;
          const width = widthM ?? (way.tag.highway === 'pedestrian' ? 3 : 2);
          const ring = round(
            clip(
              [...parallelOffset(line, -width / 2), ...parallelOffset(line, width / 2).reverse()],
              snapped,
            ),
          );
          if (ring.length >= 3)
            features.push({
              kind: 'area',
              class: 'landuse',
              sub: 'path',
              rings: [[...ring, ring[0]!]],
              ref: osmRef('way', way.id),
            });
          continue;
        }
        const spacing = kind === 'tree_row' ? measurement(way.tag.spacing) : undefined;
        const spacingM = spacing !== undefined && spacing >= 2 ? spacing : undefined;
        const layer = way.tag.layer === undefined ? undefined : Number(way.tag.layer);
        const wall = kind === 'city_wall';
        const heightM = wall ? measurement(way.tag.height) : undefined;
        features.push({
          kind: 'line',
          class: kind!,
          line,
          ref: osmRef('way', way.id),
          ...(kind === 'waterway' && { sub: way.tag.waterway, ...navigation(way.tag) }),
          ...(kind === 'tree_row' && way.tag.natural !== 'tree_row' && { sub: 'hedge' }),
          ...(widthM !== undefined && { widthM }),
          ...(spacingM !== undefined && { spacingM }),
          ...(Number.isInteger(layer) && { layer }),
          ...(heightM !== undefined && { heightM }),
          ...(wall && walkways.has(way.tag.highway ?? '') && { walkway: true as const }),
          ...((wall || kind === 'monorail') &&
            way.tag.bridge &&
            way.tag.bridge !== 'no' && { bridge: true as const }),
          ...(kind === 'weir' || kind === 'dam' || kind === 'lock_gate'
            ? barrierDetails(way.tag)
            : {}),
          ...(kind === 'monorail' && way.tag.service && { sub: way.tag.service }),
        });
      }
      run = [];
    };
    for (const id of way.nd) {
      const p = positions.get(id);
      if (p) run.push(p);
      else flush();
    }
    flush();
  }
  features.push(...gateArches(data, positions, snapped, buildings, round));
  features.push(...barrierNodes(data, positions, snapped, features, round));
  features.push(
    ...importPower(
      data,
      positions,
      { snapped, pointAt, areas: areasOf, buildings, buildingBoxes, measurement },
      diagnostics,
    ),
  );
  features.push(...importLandforms(data, positions, snapped, round));
  // TASK-274: an elevator mapped only as a node. One tagged `indoor=yes` is left out, and so is one
  // inside a building outline, indoors, unless the outline is its tower: at most `elevatorTowerM2`,
  // without parts and not itself valued `elevator` (that shaft is drawn by TASK-263).
  for (const node of data.node) {
    if (node.tag.highway !== 'elevator' || node.tag.indoor === 'yes') continue;
    const pos = pointAt(node.id);
    if (!pos) continue;
    const around = buildings.find(
      ({ feature: { rings } }) =>
        pointInPolygon(pos, rings[0]!) && !rings.slice(1).some((hole) => pointInPolygon(pos, hole)),
    );
    if (
      around &&
      (around.area > elevatorTowerM2 || around.feature.parts || around.feature.sub === 'elevator')
    )
      continue;
    const heightM = measurement(node.tag.height);
    features.push({
      kind: 'point',
      class: 'elevator',
      pos,
      ref: osmRef('node', node.id),
      ...(heightM !== undefined && { heightM }),
      ...(node.tag.level && { sub: node.tag.level }),
    });
  }
  features.push(...importTurbines(data, positions, placeAt));
  // Chimneys, towers, masts, tanks, silos, cooling towers and cranes (structures.ts).
  importStructures(data, features, buildings, buildingBoxes, pointAt, (accepts) =>
    polygonSources(data, accepts).flatMap((source) =>
      areasOf(source).map(({ rings, ref }) => ({ tag: source.tag, rings, ref })),
    ),
  );
  // TASK-593: a building outline's ref is its own (the boundary checks it): a second outline
  // with a ref already taken (an object listed twice in a file) goes without.
  const taken = new Set<string>();
  for (const feature of features) {
    if (feature.kind !== 'area' || feature.class !== 'building' || !feature.ref) continue;
    if (taken.has(feature.ref)) delete feature.ref;
    else taken.add(feature.ref);
  }
  for (const [shape, mapped] of mappedShapes)
    diagnostics.push({
      severity: 'warning',
      code: 'osm_unsupported_tag',
      refs: [],
      message: `Mapped ${mapped.count} building roofs from ${shape} to ${mapped.shape}`,
    });
  return features;
}

/** TASK-273: a gate mapped only as a node on a way (`historic=city_gate`) is an arch across that
 * way: a line square to it through the node, spanning its tagged `width` (else 3 m a lane, else
 * 6 m for a road and 3 m for a path) with a 1.5 m pier at each side. A node inside a building
 * outline is that building's gate (a gatehouse), and a node on no way has no direction. */
function gateArches(
  data: OsmData,
  positions: Map<number, Vec2>,
  bounds: Bounds,
  buildings: { feature: ContextAreaFeature }[],
  round: (line: Vec2[]) => Vec2[],
): ContextFeature[] {
  const gates = data.node.filter((node) => node.tag.historic === 'city_gate');
  if (!gates.length) return [];
  const arches: ContextFeature[] = [];
  for (const node of gates) {
    const p = positions.get(node.id);
    if (!p || !contains(bounds, p)) continue;
    if (buildings.some(({ feature }) => pointInPolygon(p, feature.rings[0]!))) continue;
    // The road through the gate before any path, then the first in file order.
    const ways = data.way
      .filter((way) => way.tag.highway && way.nd.includes(node.id))
      .sort((a, b) => Number(!drivableClass(a)) - Number(!drivableClass(b)));
    const way = ways[0];
    if (!way) continue;
    const i = way.nd.indexOf(node.id);
    const before = positions.get(way.nd[Math.max(0, i - 1)]!),
      after = positions.get(way.nd[Math.min(way.nd.length - 1, i + 1)]!);
    if (!before || !after) continue;
    const length = Math.hypot(after.x - before.x, after.y - before.y);
    if (!length) continue;
    const lanes = Number(way.tag.lanes);
    const span =
      measurement(way.tag.width) ??
      (Number.isInteger(lanes) && lanes > 0 ? lanes * 3 : drivableClass(way) ? 6 : 3);
    const half = span / 2 + 1.5;
    const nx = -(after.y - before.y) / length,
      ny = (after.x - before.x) / length;
    const heightM = measurement(node.tag.height);
    arches.push({
      kind: 'line',
      class: 'city_gate',
      ref: osmRef('node', node.id),
      line: round([
        { x: p.x - nx * half, y: p.y - ny * half },
        { x: p.x + nx * half, y: p.y + ny * half },
      ]),
      ...(heightM !== undefined && { heightM }),
    });
  }
  return arches;
}

/** TASK-523: rings by box; the indices of those whose box meets the box from `min` to `max`,
 * ascending. */
function ringBoxIndex(rings: readonly (readonly Vec2[])[]) {
  if (!rings.length) return (): number[] => [];
  const index = new Flatbush(rings.length);
  for (const ring of rings) {
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const p of ring) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
    index.add(minX, minY, maxX, maxY);
  }
  index.finish();
  return (min: Vec2, max: Vec2) => index.search(min.x, min.y, max.x, max.y).sort((a, b) => a - b);
}
