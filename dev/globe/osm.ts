// Prototype (not for main): one tile of Overture's layers as the OSM-shaped data the app's own
// importer reads (src/importers/osm). Streets and rails come from the transportation tile, whose
// segments carry a class and flags but none of OSM's tags, so their tags are rebuilt here; lane
// counts, which they do not have either, come from a table and the sheets (lanes.ts). Land, land
// use, water and infrastructure carry their OSM tags (`source_tags`) and pass through as they are.
// No DOM, no three.js.
import type { OsmData } from '../../src/importers/osm/parse';
import { lanesOf, type LaneStreet } from './lanes';
import {
  EXTENT,
  bboxOf,
  geometrySource,
  holdsAt,
  jsonOf,
  polygonsOf,
  refOf,
  unitToLonLat,
  type Props,
  type RawFeature,
  type Scoped,
  type TileFrame,
  type TileId,
  type Unit,
} from './overture';
import { scopeAt, worldSheet, type Sheets } from './sheets';

type Tags = Record<string, string | undefined>;

export interface TileFacts {
  segments: RawFeature[];
  connectors: RawFeature[];
  land: RawFeature[];
  landUse: RawFeature[];
  water: RawFeature[];
  /** The water of the tiles round it too, not cut at its edge, for the heights of bridges alone: it is
   * not drawn, and `tileOsm` leaves it out. */
  waterRound?: RawFeature[];
  infrastructure: RawFeature[];
  landCover: RawFeature[];
}

export interface OsmCounts {
  roads: number;
  rails: number;
  roadKm: number;
  railKm: number;
  /** Segments whose flags along their length could not be placed (the tile cut them). */
  unplaced: number;
  roundabouts: number;
  areas: number;
  lines: number;
  points: number;
  signals: number;
  /** Tagged points moved onto the street they belong to. */
  snapped: number;
  nodes: number;
}

/** Degrees to about a centimetre. */
const rounded = (degrees: number) => Math.round(degrees * 1e7) / 1e7;
/** Streets without those that are there already: of the pieces that a street is cut into, and of what the
 * quarters of a tile both read. */
export const eachOnce = (streets: readonly LaneStreet[]) => [
  ...new Map(
    streets.map((street) => [
      `${street.ref} ${street.at.join()} ${street.rule} ${street.oneWay}`,
      street,
    ]),
  ).values(),
];

/** A whole number from a string, the same in every session, above every OSM id. */
export function madeId(text: string) {
  let h1 = 0xdeadbeef,
    h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 2 ** 52 + (h2 & 0xfffff) * 2 ** 32 + (h1 >>> 0);
}

/** The OSM object Overture names as a feature's source: its type letter and number. */
function osmSource(props: Props) {
  const source = geometrySource(props);
  const match = /^([nwr])(\d+)(?:@\d+)?$/.exec(source?.record_id ?? '');
  return match ? { type: match[1]!, id: Number(match[2]) } : undefined;
}

interface Flags extends Scoped {
  values?: string[];
}
interface Level extends Scoped {
  value?: number;
}
interface Surface extends Scoped {
  value?: string;
}
interface Width extends Scoped {
  value?: number;
}
interface Speed extends Scoped {
  max_speed?: { value?: number; unit?: string };
  when?: unknown;
}
interface Access extends Scoped {
  access_type?: string;
  when?: { heading?: string; mode?: string[]; recognized?: string[]; using?: string[] };
}

const roadClasses = new Set([
  'motorway',
  'trunk',
  'primary',
  'secondary',
  'tertiary',
  'residential',
  'living_street',
  'unclassified',
  'service',
  'pedestrian',
  'footway',
  'steps',
  'path',
  'track',
  'cycleway',
  'bridleway',
]);
const linked = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary']);
const railClasses: Record<string, string> = {
  standard_gauge: 'rail',
  narrow_gauge: 'narrow_gauge',
  broad_gauge: 'rail',
  tram: 'tram',
  subway: 'subway',
  light_rail: 'light_rail',
  monorail: 'monorail',
  funicular: 'funicular',
};

/** A segment's OSM tags at a place along it. `undefined`: nothing the importer draws. */
function segmentTags(props: Props, at: number | undefined): Tags | undefined {
  const tags: Tags = {};
  const flagsOf = (key: string) =>
    new Set(
      jsonOf<Flags[]>(props[key], [])
        .filter((rule) => holdsAt(rule, at))
        .flatMap((rule) => rule.values ?? []),
    );
  const subclass = typeof props.subclass === 'string' ? props.subclass : '';
  const kind = String(props.class ?? '');
  if (props.subtype === 'rail') {
    const flags = flagsOf('rail_flags');
    if (flags.has('is_abandoned') || flags.has('is_disused')) return undefined;
    const railway = railClasses[kind];
    if (!railway) return undefined;
    tags.railway = railway;
    if (flags.has('is_bridge')) tags.bridge = 'yes';
    if (flags.has('is_tunnel')) tags.tunnel = 'yes';
    else if (flags.has('is_covered')) tags.covered = 'yes';
    for (const service of ['siding', 'yard', 'spur', 'crossover'])
      if (flags.has(`is_${service}`)) tags.service = service;
    if (flags.has('is_passenger')) tags.usage = 'main';
  } else if (props.subtype === 'road') {
    if (!roadClasses.has(kind)) return undefined;
    const flags = flagsOf('road_flags');
    tags.highway =
      linked.has(kind) && (subclass === 'link' || flags.has('is_link')) ? `${kind}_link` : kind;
    if (kind === 'service' && ['driveway', 'parking_aisle', 'alley'].includes(subclass))
      tags.service = subclass;
    if (kind === 'footway' && subclass === 'sidewalk') tags.footway = 'sidewalk';
    if (kind === 'footway' && subclass === 'crosswalk') tags.footway = 'crossing';
    if (kind === 'cycleway' && subclass === 'cycle_crossing') tags.cycleway = 'crossing';
    if (flags.has('is_bridge')) tags.bridge = 'yes';
    if (flags.has('is_tunnel')) tags.tunnel = 'yes';
    else if (flags.has('is_covered')) tags.covered = 'yes';
    const access = jsonOf<Access[]>(props.access_restrictions, []).filter((rule) =>
      holdsAt(rule, at),
    );
    for (const rule of access) {
      const when = rule.when ?? {};
      if (rule.access_type !== 'denied') {
        if (when.recognized?.includes('as_private') && !when.mode) tags.access = 'private';
        continue;
      }
      if (when.heading && !when.mode && !when.using && !when.recognized)
        tags.oneway = when.heading === 'backward' ? 'yes' : '-1';
      else if (!when.heading && !when.mode && !when.using && !when.recognized) tags.access = 'no';
      else if (!when.heading && when.mode?.includes('motor_vehicle')) tags.motor_vehicle = 'no';
    }
    const speed = jsonOf<Speed[]>(props.speed_limits, []).find(
      (rule) => holdsAt(rule, at) && !rule.when && rule.max_speed?.value,
    )?.max_speed;
    if (speed?.value)
      tags.maxspeed = speed.unit === 'mph' ? `${speed.value} mph` : String(speed.value);
    const surface = jsonOf<Surface[]>(props.road_surface, []).find((rule) => holdsAt(rule, at));
    if (surface?.value) tags.surface = surface.value;
    const width = jsonOf<Width[]>(props.width_rules, []).find((rule) => holdsAt(rule, at));
    if (width?.value) tags.width = String(width.value);
    const route = jsonOf<{ ref?: string }[]>(props.routes, [])[0];
    if (route?.ref) tags.ref = route.ref;
  } else return undefined;
  const level = jsonOf<Level[]>(props.level_rules, []).find((rule) => holdsAt(rule, at))?.value;
  if (level) tags.layer = String(level);
  if (typeof props['@name'] === 'string') tags.name = props['@name'];
  return tags;
}

/** Points that only mean something on the street they lie on. */
const onStreet = (tags: Tags) =>
  ['traffic_signals', 'crossing', 'stop', 'give_way', 'mini_roundabout', 'turning_circle'].includes(
    tags.highway ?? '',
  ) ||
  ['level_crossing', 'crossing', 'tram_level_crossing'].includes(tags.railway ?? '') ||
  tags.public_transport === 'stop_position' ||
  (tags.barrier !== undefined && ['bollard', 'gate', 'lift_gate'].includes(tags.barrier));

/** ESA's land cover where OSM maps nothing: as the tags the importer reads. */
const coverTags: Record<string, Tags> = {
  forest: { natural: 'wood' },
  shrub: { natural: 'scrub' },
  grass: { natural: 'grassland' },
  crop: { landuse: 'farmland' },
  wetland: { natural: 'wetland' },
  mangrove: { natural: 'wetland', wetland: 'mangrove' },
  barren: { natural: 'bare_rock' },
  snow: { natural: 'glacier' },
  moss: { natural: 'heath' },
};

/** A place on a line and on the whole segment the line is a piece of. */
interface Anchor {
  s: number;
  at: number;
}

/** How far a connector may lie off its segment, in units. A tile leaves out the points of a line that
 * bend it by less than about a unit, a connector's among them; one that is not on the piece lies
 * much further off. */
const ANCHOR_U = 2;

/** The connectors that lie on a line, in its order, both numbers rising or falling together. */
function anchorsOn(
  points: readonly Unit[],
  along: readonly number[],
  listed: readonly { p: Unit; at: number }[],
): Anchor[] {
  const found = listed.flatMap(({ p, at }) => {
    const places: { s: number; d: number }[] = [];
    for (let i = 1; i < points.length; i++) {
      const [ax, ay] = points[i - 1]!,
        dx = points[i]![0] - ax,
        dy = points[i]![1] - ay,
        length = along[i]! - along[i - 1]!;
      const t = Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / length ** 2));
      const d = Math.hypot(p[0] - ax - t * dx, p[1] - ay - t * dy);
      if (d <= ANCHOR_U) places.push({ s: along[i - 1]! + t * length, d });
    }
    places.sort((m, n) => m.d - n.d || m.s - n.s);
    const [nearest] = places;
    // Where the line comes by twice, the connector does not say where on it.
    return nearest && places.every(({ s }) => Math.abs(s - nearest.s) < 5 * ANCHOR_U)
      ? [{ s: nearest.s, at }]
      : [];
  });
  found.sort((m, n) => m.s - n.s || m.at - n.at);
  // Kept from the first on, which is right as long as no wrong one is found: a connector of the segment
  // lies on the piece or well clear of it (`ANCHOR_U`).
  const way = Math.sign((found.at(-1)?.at ?? 0) - (found[0]?.at ?? 0));
  const kept: Anchor[] = [];
  for (const anchor of found) {
    const last = kept.at(-1);
    if (!last || (anchor.s - last.s > 1e-6 && (anchor.at - last.at) * way > 1e-9))
      kept.push(anchor);
  }
  return kept;
}

/** From one number of the anchors to the other, straight between two of them; past the ends at the
 * scale of them all. */
function between(anchors: readonly Anchor[], from: keyof Anchor, to: keyof Anchor, value: number) {
  const rising = anchors.at(-1)![from] > anchors[0]![from];
  const order = rising ? anchors : [...anchors].reverse();
  const first = order[0]!,
    last = order.at(-1)!;
  const line = (a: Anchor, b: Anchor, start = a) =>
    start[to] + ((value - start[from]) * (b[to] - a[to])) / (b[from] - a[from]);
  if (value <= first[from]) return line(first, last);
  if (value >= last[from]) return line(first, last, last);
  const i = order.findIndex((anchor) => anchor[from] > value);
  return line(order[i - 1]!, order[i]!);
}

export interface OsmOptions {
  /** The ground whose features are taken, in units: west, north, east, south. Without it the tile and a
   * margin. */
  box?: readonly [number, number, number, number];
  /** Also the land cover from satellite, as the lowest layer. */
  landCover?: boolean;
  /** The rules that hold at the near detail (`sheetsAt`), for the lanes; without them the world's. */
  sheets?: Sheets;
}

/** One tile's facts as OSM-shaped data, what was made of them, and the streets that a rule gave their
 * lanes. Features that do not reach the tile (and a margin) are left out. */
export function tileOsm(
  frame: TileFrame,
  facts: TileFacts,
  options: OsmOptions = {},
): { data: OsmData; counts: OsmCounts; streets: LaneStreet[] } {
  const { tile } = frame;
  const sheets = options.sheets ?? { world: worldSheet };
  const streets: LaneStreet[] = [];
  const margin = 96;
  const [x0, y0, x1, y1] = options.box ?? [
    tile.x * EXTENT - margin,
    tile.y * EXTENT - margin,
    (tile.x + 1) * EXTENT + margin,
    (tile.y + 1) * EXTENT + margin,
  ];
  const reaches = (geometry: Unit[][]) => {
    const box = bboxOf(geometry);
    return box.maxX >= x0 && box.minX <= x1 && box.maxY >= y0 && box.minY <= y1;
  };
  const counts: OsmCounts = {
    roads: 0,
    rails: 0,
    roadKm: 0,
    railKm: 0,
    unplaced: 0,
    roundabouts: 0,
    areas: 0,
    lines: 0,
    points: 0,
    signals: 0,
    snapped: 0,
    nodes: 0,
  };

  const nodes = new Map<number, OsmData['node'][number]>();
  const ways: OsmData['way'] = [];
  const relations: OsmData['relation'] = [];
  // The importer keeps nodes, ways and relations in one id space in places, so every id is made
  // here, from OSM's own where Overture names it: `n123` and `w123` do not collide.
  const taken = new Set<number>();
  const keyOf = (p: Unit) => `${p[0]},${p[1]}`;
  const addNode = (id: number, p: Unit, tag: Tags = {}) => {
    const existing = nodes.get(id);
    if (existing) {
      for (const [k, v] of Object.entries(tag)) existing.tag[k] ??= v;
      return id;
    }
    const { lon, lat } = unitToLonLat(p[0], p[1]);
    nodes.set(id, { id, lat, lon, tag: { ...tag } });
    return id;
  };
  /** An id for a way or a relation: from the OSM object that made the feature, where one did and
   * it is still free, so that the same object has the same id in every tile. */
  const elementId = (source: ReturnType<typeof osmSource>, fallback: string) => {
    const named = source && source.type !== 'n' ? madeId(`${source.type}${source.id}`) : undefined;
    let id = named !== undefined && !taken.has(named) ? named : madeId(fallback);
    while (taken.has(id)) id++;
    taken.add(id);
    return id;
  };

  // Streets and rails. Junctions are Overture's connectors: two segments share a node only
  // where both name the connector that lies there.
  const connectorAt = new Map<string, { gers: string; node: number }>();
  for (const connector of facts.connectors) {
    const p = connector.geometry[0]?.[0];
    if (!p) continue;
    const source = osmSource(connector.props);
    connectorAt.set(keyOf(p), {
      gers: connector.id,
      node: madeId(source?.type === 'n' ? `n${source.id}` : `connector:${connector.id}`),
    });
  }
  const connectorPlaces = new Map(
    facts.connectors.flatMap(({ id, geometry }) =>
      geometry[0]?.[0] ? [[id, geometry[0][0]]] : [],
    ),
  );
  /** Street and rail nodes by place, for the tagged points that belong on them. */
  const streetNodes = new Map<string, number>();
  for (const segment of facts.segments) {
    if (segment.type !== 2 || !reaches(segment.geometry)) continue;
    if (segment.props.subtype !== 'road' && segment.props.subtype !== 'rail') continue;
    const connectors = jsonOf<{ connector_id?: string; at?: number }[]>(
      segment.props.connectors,
      [],
    );
    const own = new Set(connectors.map((c) => c.connector_id ?? ''));
    // One a segment passes twice does not say where.
    const listed = connectors.flatMap(({ connector_id: id = '', at = 0 }) => {
      const p = connectorPlaces.get(id);
      return p && connectors.filter((c) => c.connector_id === id).length === 1 ? [{ p, at }] : [];
    });
    const source = osmSource(segment.props);
    const sources = jsonOf<unknown[]>(segment.props.sources, []);
    const breaks = [
      ...jsonOf<Scoped[]>(segment.props.road_flags, []),
      ...jsonOf<Scoped[]>(segment.props.rail_flags, []),
      ...jsonOf<Scoped[]>(segment.props.level_rules, []),
    ].flatMap((rule) => rule.between ?? []);
    segment.geometry.forEach((line, part) => {
      const points = line.filter((p, i) => i === 0 || keyOf(p) !== keyOf(line[i - 1]!));
      if (points.length < 2) return;
      const along = [0];
      for (let i = 1; i < points.length; i++)
        along.push(
          along[i - 1]! +
            Math.hypot(points[i]![0] - points[i - 1]![0], points[i]![1] - points[i - 1]![1]),
        );
      // Where the piece lies on the whole segment, from the connectors on it.
      const anchors = breaks.length ? anchorsOn(points, along, listed) : [];
      const placed = anchors.length > 1;
      const atOf = (s: number) => (placed ? between(anchors, 's', 'at', s) : undefined);
      // Cut where a flag or a level starts or ends.
      const cuts: number[] = [];
      if (placed)
        for (const at of breaks) {
          const s = between(anchors, 'at', 's', at);
          if (s <= 1 || s >= along.at(-1)! - 1) continue;
          let nearest = 0;
          for (let i = 1; i < points.length; i++)
            if (Math.abs(along[i]! - s) < Math.abs(along[nearest]! - s)) nearest = i;
          if (Math.abs(along[nearest]! - s) > 3) {
            // No vertex there: make one.
            const i = along.findIndex((value) => value > s);
            const t = (s - along[i - 1]!) / (along[i]! - along[i - 1]!);
            const p: Unit = [
              Math.round(points[i - 1]![0] + t * (points[i]![0] - points[i - 1]![0])),
              Math.round(points[i - 1]![1] + t * (points[i]![1] - points[i - 1]![1])),
            ];
            if (keyOf(p) === keyOf(points[i - 1]!)) nearest = i - 1;
            else if (keyOf(p) === keyOf(points[i]!)) nearest = i;
            else {
              points.splice(i, 0, p);
              along.splice(i, 0, s);
              for (let n = 0; n < cuts.length; n++) if (cuts[n]! >= i) cuts[n]!++;
              nearest = i;
            }
          }
          if (nearest > 0 && nearest < points.length - 1 && !cuts.includes(nearest))
            cuts.push(nearest);
        }
      else if (breaks.length) counts.unplaced++;
      cuts.sort((m, n) => m - n);
      const ids = points.map((p) => {
        const key = keyOf(p);
        const connector = connectorAt.get(key);
        const id =
          connector && own.has(connector.gers) ? connector.node : madeId(`${segment.id}:${key}`);
        addNode(id, p);
        if (!streetNodes.has(key)) streetNodes.set(key, id);
        return id;
      });
      // Of the whole street, so that the quarters of a tile find the same.
      const middle = unitToLonLat(...(segment.middles?.[part] ?? points[points.length >> 1]!));
      // Rounded as it is kept, so that the same is found from what is kept.
      const at: LaneStreet['at'] = [rounded(middle.lon), rounded(middle.lat)];
      const scope = scopeAt(sheets, ...at);
      const { ref } = refOf(segment.props, segment.id, 'segment');
      const closed = ids[0] === ids.at(-1);
      const metres = along.at(-1)! * frame.mPerUnit;
      const bounds = [0, ...cuts, points.length - 1];
      for (let n = 1; n < bounds.length; n++) {
        const from = bounds[n - 1]!,
          to = bounds[n]!;
        const place = atOf((along[from]! + along[to]!) / 2);
        const tags = segmentTags(segment.props, place);
        if (!tags) continue;
        const lane = lanesOf(segment.props, scope, place);
        Object.assign(tags, lane?.tags);
        if (lane?.street)
          streets.push({ ref, class: String(segment.props.class), at, ...lane.street });
        // A short one-way ring is a roundabout: Overture does not say so.
        if (
          closed &&
          !cuts.length &&
          tags.oneway &&
          metres < 260 &&
          tags.highway &&
          !['service', 'footway', 'path', 'cycleway', 'pedestrian', 'steps', 'track'].includes(
            tags.highway,
          )
        ) {
          tags.junction = 'roundabout';
          counts.roundabouts++;
        }
        let run = ids.slice(from, to + 1);
        const name = `${segment.id}:${part}:${n}`;
        const single = sources.length === 1 && bounds.length === 2 && segment.geometry.length === 1;
        // A ring that meets nothing else along its way would be one road from a node to itself.
        if (run[0] === run.at(-1) && run.length >= 3) {
          const middle = run.length >> 1;
          ways.push({
            id: elementId(undefined, `${name}:b`),
            nd: run.slice(middle),
            tag: { ...tags },
          });
          run = run.slice(0, middle + 1);
        }
        if (new Set(run).size < 2) continue;
        ways.push({ id: elementId(single ? source : undefined, name), nd: run, tag: tags });
        const km = ((along[to]! - along[from]!) * frame.mPerUnit) / 1000;
        if (tags.railway) {
          counts.rails++;
          counts.railKm += km;
        } else {
          counts.roads++;
          counts.roadKm += km;
        }
      }
    });
  }

  // Land, land use, water and infrastructure: OSM's own tags.
  const nodeIds = new Set<number>();
  const place = (p: Unit, name: string) => addNode(madeId(`${name}:${keyOf(p)}`), p);
  const ring = (points: Unit[], name: string) => {
    const ids = points.map((p) => place(p, name));
    if (ids[0] !== ids.at(-1)) ids.push(ids[0]!);
    return ids;
  };
  const addArea = (
    polygon: Unit[][],
    tags: Tags,
    source: ReturnType<typeof osmSource>,
    name: string,
  ) => {
    counts.areas++;
    if (polygon.length === 1) {
      const rest = Object.fromEntries(Object.entries(tags).filter(([key]) => key !== 'type'));
      ways.push({ id: elementId(source, name), nd: ring(polygon[0]!, name), tag: rest });
      return;
    }
    const member = polygon.map((points, i) => {
      const id = elementId(undefined, `${name}:ring${i}`);
      ways.push({ id, nd: ring(points, `${name}:${i}`), tag: {} });
      return { type: 'way', ref: id, role: i ? 'inner' : 'outer' };
    });
    relations.push({
      id: elementId(source, name),
      member,
      tag: { ...tags, type: 'multipolygon' },
    });
  };
  const layers: [string, RawFeature[]][] = [
    ['land', facts.land],
    ['land_use', facts.landUse],
    ['water', facts.water],
    ['infrastructure', facts.infrastructure],
  ];
  for (const [layer, features] of layers)
    for (const feature of features) {
      // The sea comes from the coastline and has no tags of its own.
      const sea = layer === 'water' && feature.type === 3 && feature.props.subtype === 'ocean';
      const tags = sea
        ? { natural: 'water', water: 'sea' }
        : jsonOf<Tags | undefined>(feature.props.source_tags, undefined);
      if (!tags || !reaches(feature.geometry)) continue;
      for (const [k, v] of Object.entries(tags)) if (typeof v !== 'string') tags[k] = String(v);
      const source = osmSource(feature.props);
      const name = `${layer}:${feature.id}`;
      if (feature.type === 1) {
        for (const points of feature.geometry)
          for (const p of points) {
            counts.points++;
            if (tags.highway === 'traffic_signals') counts.signals++;
            const own = source?.type === 'n' ? madeId(`n${source.id}`) : undefined;
            if (own !== undefined && nodes.has(own) && !nodeIds.has(own)) {
              // The point is a node of a street already.
              addNode(own, p, tags);
              if (onStreet(tags)) counts.snapped++;
              continue;
            }
            if (onStreet(tags)) {
              // The base tiles are a zoom coarser: look a unit or two round the point.
              let found: number | undefined;
              for (let r = 0; r <= 2 && found === undefined; r++)
                for (let dx = -r; dx <= r && found === undefined; dx++)
                  for (let dy = -r; dy <= r && found === undefined; dy++)
                    if (Math.max(Math.abs(dx), Math.abs(dy)) === r)
                      found = streetNodes.get(`${p[0] + dx},${p[1] + dy}`);
              if (found !== undefined) {
                addNode(found, p, tags);
                counts.snapped++;
                continue;
              }
            }
            const id = own !== undefined && !nodes.has(own) ? own : madeId(`${name}:${keyOf(p)}`);
            nodeIds.add(id);
            addNode(id, p, tags);
          }
      } else if (feature.type === 2) {
        feature.geometry.forEach((line, part) => {
          const ids = line.map((p) => place(p, name)).filter((id, i, all) => id !== all[i - 1]);
          if (ids.length < 2) return;
          counts.lines++;
          ways.push({
            id: elementId(feature.geometry.length === 1 ? source : undefined, `${name}:${part}`),
            nd: ids,
            tag: { ...tags },
          });
        });
      } else if (feature.type === 3) {
        const polygons = polygonsOf(feature.geometry);
        polygons.forEach((polygon, part) =>
          addArea(
            polygon,
            { ...tags },
            polygons.length === 1 ? source : undefined,
            `${name}:${part}`,
          ),
        );
      }
    }
  if (options.landCover)
    for (const feature of facts.landCover) {
      const tags = coverTags[String(feature.props.subtype ?? '')];
      if (!tags || feature.type !== 3 || !reaches(feature.geometry)) continue;
      polygonsOf(feature.geometry).forEach((polygon, part) =>
        addArea(
          polygon,
          { ...tags, source: 'esa_worldcover' },
          undefined,
          `cover:${feature.id}:${part}`,
        ),
      );
    }

  const byId = <T extends { id: number }>(list: T[]) => list.sort((m, n) => m.id - n.id);
  counts.nodes = nodes.size;
  counts.roadKm = Math.round(counts.roadKm * 10) / 10;
  counts.railKm = Math.round(counts.railKm * 10) / 10;
  return {
    data: { node: byId([...nodes.values()]), way: byId(ways), relation: byId(relations) },
    counts,
    streets: eachOnce(streets),
  };
}

/** The tile's corners as the importer's clip ring: longitude, latitude. */
export function tileRing(tile: TileId): [number, number][] {
  const nw = unitToLonLat(tile.x * EXTENT, tile.y * EXTENT),
    se = unitToLonLat((tile.x + 1) * EXTENT, (tile.y + 1) * EXTENT);
  return [
    [nw.lon, nw.lat],
    [se.lon, nw.lat],
    [se.lon, se.lat],
    [nw.lon, se.lat],
  ];
}
