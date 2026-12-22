import Flatbush from 'flatbush';
import type { City, ParkingFacility, Place } from '../schema';
import type { Vec2 } from '../geo/vec2';
import { adoptCrossingCache, crossingCacheOf, type CrossingCache } from './crossings';
import { nodeExtras, restoreNodeExtras, type NodeExtras } from './junctions';
import type { CLane, CLot, CMovement, CParking, CRoad, CStrip, CompiledCity } from './types';
import { compileWalk, emptyWalkGraph, type WalkGraph } from './walk';
import { packLines, unpackLine, type PackedLines } from './walk-lines';

/**
 * Traffic cells, Track 4: the pedestrian graph compiled in a worker (`src/ui/walk-worker.ts`). The
 * page posts what `compileWalk` reads of the source city and of the compiled city (`walkInput`);
 * the worker compiles the graph (`walkOfInput`) and posts it back with its links' lines packed
 * (`walkReply`), and the page unpacks it (`receiveWalkReply`). The graph equals the one compiled
 * on the page (`tests/network/walk-wire.test.ts`; the region in node, note section 18).
 *
 * The post is a structured clone the page makes in one task, so it carries only the fields the
 * walk compile reads (traced on Sindelfingen, Zurich's airport and Lübeck's region): of the source
 * city its nodes, walk, airport and country whole, and of its roads, places and parking facilities
 * the fields `SOURCE_ROAD`, `SOURCE_PLACE` and `SOURCE_PARKING` name; none of its context, rail
 * or transit. Of the compiled city it leaves out the parking spaces, rail, airside and transit,
 * the lanes' normals, the movements but whether they are ever green, the lots' stalls and paths,
 * the strips' polygons and the index maps but the roads', nodes', places', connectors' and
 * parking's. A field left out reads as undefined (an index map, a crash): a walk compile that comes
 * to read one fails the deep-equal test. The lines with most points (the roads' surfaces and
 * references, the junction outlines, the lanes' polylines, the mapped walk links' lines and the
 * places' and parking facilities' polygons) travel
 * packed in one buffer (`Shapes`), each line once however many objects share it, as structured
 * clones do. The lane index travels as its buffer and each node's
 * extras beside it (`WireCompiled`), and the crossings the compile placed before it simplified
 * the junction outlines beside them (`crossingCacheOf`). `source` is the city compile's deferred
 * walk step reads (`deferredWalkSource`).
 */
export interface WalkInput {
  source: City;
  shapes: PackedLines;
  crossings: CrossingCache;
  compiled: Omit<CompiledCity, 'laneSpatial'> & {
    laneSpatial: Pick<Flatbush, 'data' | 'byteOffset'>;
    nodeExtras: NodeExtras[];
  };
}

const SOURCE_ROAD = ['id', 'from', 'to', 'layer', 'sidewalk', 'crossings', 'provenance'] as const;
const SOURCE_PLACE = ['id', 'kind', 'shape', 'connectors'] as const;
const SOURCE_PARKING = [
  'id',
  'kind',
  'placeId',
  'shape',
  'strip',
  'aisles',
  'entries',
  'connectors',
  'provenance',
] as const;

/** Lines by identity, packed (`packLines`): a line's place stands for it in the post. */
class Shapes {
  readonly lines: Vec2[][] = [];
  private readonly at = new Map<Vec2[], number>();
  place(line: Vec2[]): Vec2[] {
    let at = this.at.get(line);
    if (at === undefined) this.at.set(line, (at = this.lines.push(line) - 1));
    return at as unknown as Vec2[];
  }
}
/** ...and the worker's side: each place read back as one line. */
function unpacker(packed: PackedLines) {
  const lines: Vec2[][] = [];
  return (at: Vec2[]) =>
    (lines[at as unknown as number] ??= unpackLine(packed, at as unknown as number));
}

function pick<T extends object>(value: T, keys: readonly string[]): T {
  const picked: Record<string, unknown> = {};
  for (const key of keys) if (key in value) picked[key] = (value as Record<string, unknown>)[key];
  return picked as T;
}
function pickAll<T extends object>(
  record: Record<string, T>,
  keys: readonly string[],
  each: (value: T) => T = (value) => value,
) {
  const picked: Record<string, T> = {};
  for (const id in record) picked[id] = each(pick(record[id]!, keys));
  return picked;
}
type Shaped = { shape: Place['shape'] | ParkingFacility['shape'] };
/** A place's or facility's polygon, its ring packed. */
const ringPlaced =
  (shapes: Shapes) =>
  <T extends Shaped>(value: T): T =>
    value.shape?.kind === 'polygon'
      ? { ...value, shape: { ...value.shape, ring: shapes.place(value.shape.ring) } }
      : value;
function ringUnpacked(value: Shaped, line: (at: Vec2[]) => Vec2[]) {
  if (value.shape?.kind === 'polygon') value.shape.ring = line(value.shape.ring);
}

/** The post, and the buffers it transfers. */
export function walkInput(
  source: City,
  compiled: CompiledCity,
): { input: WalkInput; transfer: Transferable[] } {
  const shapes = new Shapes();
  const facilities = new Map<object, object>();
  const parking: City['parking'] = {};
  for (const id in source.parking ?? {}) {
    const facility = source.parking![id]!;
    facilities.set(facility, (parking[id] = ringPlaced(shapes)(pick(facility, SOURCE_PARKING))));
  }
  const walk = source.walk && {
    ...source.walk,
    links: Object.fromEntries(
      Object.entries(source.walk.links).map(([id, link]) => [
        id,
        { ...link, line: shapes.place(link.line) },
      ]),
    ),
  };
  const city = {
    schemaVersion: source.schemaVersion,
    version: source.version,
    name: source.name,
    drivingSide: source.drivingSide,
    country: source.country,
    geo: source.geo,
    nodes: source.nodes,
    roads: pickAll(source.roads, SOURCE_ROAD),
    places: pickAll(source.places, SOURCE_PLACE, ringPlaced(shapes)),
    ...(source.parking && { parking }),
    ...(walk && { walk }),
    ...(source.airport && { airport: source.airport }),
  } as City;
  const { data, byteOffset } = compiled.laneSpatial;
  const { index } = compiled;
  const input: WalkInput = {
    source: city,
    shapes: undefined as unknown as PackedLines,
    crossings: crossingCacheOf(compiled, source),
    compiled: {
      version: compiled.version,
      drivingSide: compiled.drivingSide,
      walk: emptyWalkGraph(),
      nodes: compiled.nodes.map((node) => ({ ...node, outline: shapes.place(node.outline) })),
      roads: compiled.roads.map(
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        ({ stations, access, zone, ...road }) =>
          ({
            ...road,
            surface: shapes.place(road.surface),
            reference: shapes.place(road.reference),
          }) as CRoad,
      ),
      lanes: compiled.lanes.map(
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        ({ normals, allowed, in: entering, connectors, ...lane }) =>
          ({ ...lane, polyline: shapes.place(lane.polyline) }) as CLane,
      ),
      movements: compiled.movements.map(
        ({ idx, neverGreen }) => ({ idx, neverGreen }) as CMovement,
      ),
      places: compiled.places,
      connectors: compiled.connectors,
      parking: compiled.parking.map(
        ({ idx, id, kind, place, source }) =>
          ({ idx, id, kind, place, source: facilities.get(source) ?? source }) as CParking,
      ),
      ...(compiled.lots && {
        lots: compiled.lots.map(({ id, entries, aisles }) => ({ id, entries, aisles }) as CLot),
      }),
      ...(compiled.strips && {
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        strips: compiled.strips.map(({ polygon, slots, ...strip }) => strip as CStrip),
      }),
      ...(compiled.groups && { groups: compiled.groups }),
      index: {
        node: index.node,
        road: index.road,
        place: index.place,
        connector: index.connector,
        parking: index.parking,
      } as CompiledCity['index'],
      ...(compiled.detail && { detail: compiled.detail }),
      laneSpatial: { data, byteOffset },
      nodeExtras: compiled.nodes.map(nodeExtras),
    },
  };
  input.shapes = packLines(shapes.lines);
  return { input, transfer: [input.shapes.coords.buffer, input.shapes.offsets.buffer] };
}

/** The worker's side: the compiled city restored as `receiveCompiled` restores it. */
export function walkOfInput({ source, shapes, crossings, compiled: wire }: WalkInput): WalkGraph {
  const line = unpacker(shapes);
  for (const link of Object.values(source.walk?.links ?? {})) link.line = line(link.line);
  for (const place of Object.values(source.places)) ringUnpacked(place, line);
  for (const facility of Object.values(source.parking ?? {})) ringUnpacked(facility, line);
  const { nodeExtras: extras, laneSpatial, ...rest } = wire;
  rest.nodes.forEach((node, i) => {
    node.outline = line(node.outline);
    restoreNodeExtras(node, extras[i]!);
  });
  for (const road of rest.roads) {
    road.surface = line(road.surface);
    road.reference = line(road.reference);
  }
  for (const lane of rest.lanes) lane.polyline = line(lane.polyline);
  const compiled: CompiledCity = {
    ...rest,
    laneSpatial: Flatbush.from(laneSpatial.data, laneSpatial.byteOffset),
  };
  adoptCrossingCache(compiled, source, crossings);
  return compileWalk(source, compiled, compiled.detail);
}

/** The graph as the worker posts it: the links without their lines, which travel packed. */
export interface WalkReply {
  walk: WalkGraph;
  lines: PackedLines;
}

export function walkReply(walk: WalkGraph): { reply: WalkReply; transfer: Transferable[] } {
  const lines = packLines(walk.links.map((link) => link.line));
  return {
    reply: { walk: { ...walk, links: walk.links.map((link) => ({ ...link, line: [] })) }, lines },
    transfer: [lines.coords.buffer, lines.offsets.buffer],
  };
}

export function receiveWalkReply({ walk, lines }: WalkReply): WalkGraph {
  walk.links.forEach((link, i) => (link.line = unpackLine(lines, i)));
  return walk;
}
