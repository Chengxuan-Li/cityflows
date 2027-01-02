/** What goes between the page and the worker that builds a piece (city.worker.ts). */
import Flatbush from 'flatbush';
import type { CompiledCity } from '../../network';
import { nodeExtras, restoreNodeExtras, type NodeExtras } from '../../network/junctions';
import type { WalkShape } from '../../render/walk-geometry';
import type { buildContext } from '../../render3d/context';
import type { BuiltAhead } from '../../render3d/geometry';
import type { City } from '../../schema/city';
import type { Rules } from '../contract';
import type { ModelMark } from '../places/models';
import type { Place } from '../places/types';
import { arraysOf, buffersIn, geometryOf, type Arrays } from './arrays';
import type { PlainTile } from './plain';
import type { WaterGrid } from './water-level';

export interface PieceRequest {
  id: number;
  lon: number;
  lat: number;
  /** The piece's side, metres; absent, the smallest. */
  sideM?: number;
  /** The rules to build with; absent, those of the place's region. */
  rules?: Rules;
  /** Where the visitor's place is, where the page knows it. */
  place?: { country?: string; subdivision?: string; region?: string };
  /** A few made-up houses in place of what stands there, to have every kind of mesh once. */
  specimen?: boolean;
  /** The ground has its heights. */
  terrain?: boolean;
  /** What is said of places with ground in the piece, and by their entries the models that are there: only
   * for those is a building left out. */
  places?: Place[];
  modelled?: string[];
}

/** The compiled city as structured clone carries it: its lane index has constructors that a clone
 * cannot copy, so it travels as its buffer, and what `compile` keeps beside the nodes travels by node. */
type WireCompiled = Omit<CompiledCity, 'laneSpatial'> & {
  laneSpatial: Pick<CompiledCity['laneSpatial'], 'data' | 'byteOffset'>;
  nodeExtras: NodeExtras[];
};
type MapContext = ReturnType<typeof buildContext>;
const meshes = ['ground', 'buildings', 'detailedBuildings'] as const;
type WireContext = Omit<MapContext, (typeof meshes)[number]> &
  Record<(typeof meshes)[number], Arrays>;
interface WireMade {
  context: WireContext;
  markings: Arrays;
}

export interface BuiltPiece {
  city: City;
  compiled: CompiledCity;
  rules: Rules;
  /** Its land, buildings and road paint as meshes, and its footways as shapes: the longest steps of the
   * scene. */
  made: BuiltAhead;
  /** Each shape with its link's place in the network. */
  walks: (Omit<WalkShape, 'link'> & { link: number })[];
  /** What had to be left out, with the reason. */
  without: string[];
  /** How high the water lies, where the ground has heights (water-level.ts). */
  water?: WaterGrid;
  /** The models that stand in the place of its buildings, in the city's frame. */
  models?: ModelMark[];
  /** How long each step took in the worker, ms. */
  ms: Record<string, number>;
  /** The specimen as a tile of the surroundings too. */
  plain?: { made: PlainTile; frame: { lon: number; lat: number } };
  /** With the specimen: the water's ripples, baked (render3d/water-ripples.ts). */
  ripples?: Uint8Array<ArrayBuffer>;
}
type WirePiece = Omit<BuiltPiece, 'compiled' | 'made' | 'walks'> & {
  made: WireMade;
};
/** What a worker tells of a piece, in turn: each message is read by the page in one go, so that a large
 * piece comes in several. */
export type PieceReply =
  | { type: 'part'; of: 'network' | 'walk'; key: string; value: unknown }
  | { type: 'walks'; walks: WireWalks }
  | ({ type: 'built'; id: number } & WirePiece)
  /** `bare`: there is no street, and so no piece. */
  | { type: 'failed'; id: number; error: string; bare: boolean };

/** The shapes' rings as numbers: loose points take the page long to read. */
interface WireWalks {
  shapes: (Omit<BuiltPiece['walks'][number], 'polygons'> & { count: number })[];
  /** Corners of each ring, and the x and y of each corner. */
  rings: Uint32Array;
  corners: Float64Array;
}
function packWalks(walks: BuiltPiece['walks']): WireWalks {
  const all = walks.flatMap(({ polygons }) => polygons);
  const corners = new Float64Array(2 * all.reduce((sum, ring) => sum + ring.length, 0));
  let i = 0;
  for (const ring of all)
    for (const { x, y } of ring) {
      corners[i++] = x;
      corners[i++] = y;
    }
  return {
    shapes: walks.map(({ polygons, ...shape }) => ({ ...shape, count: polygons.length })),
    rings: Uint32Array.from(all, (ring) => ring.length),
    corners,
  };
}
function unpackWalks({ shapes, rings, corners }: WireWalks): BuiltPiece['walks'] {
  let ring = 0,
    i = 0;
  const next = () =>
    Array.from({ length: rings[ring++]! }, () => ({ x: corners[i++]!, y: corners[i++]! }));
  return shapes.map(({ count, ...shape }) => ({
    ...shape,
    polygons: Array.from({ length: count }, next),
  }));
}

/** How many entries of a list, or shapes, go in one message. */
const AT_ONCE = 400;
function* inRuns<T>(list: readonly T[]) {
  for (let i = 0; i < list.length || !i; i += AT_ONCE) yield list.slice(i, i + AT_ONCE);
}
function* partsOf(of: 'network' | 'walk', whole: object): Generator<[PieceReply, ArrayBuffer[]]> {
  for (const [key, value] of Object.entries(whole))
    for (const run of Array.isArray(value) ? inRuns(value) : [value])
      yield [{ type: 'part', of, key, value: run }, []];
}

/** The messages for a piece, each with the buffers it hands over. */
export function sendPiece(
  id: number,
  { compiled, made, walks, ...rest }: BuiltPiece,
): [PieceReply, ArrayBuffer[]][] {
  const { data, byteOffset } = compiled.laneSpatial;
  const { context } = made;
  const markings = arraysOf(made.markings);
  const [ground, buildings, detailedBuildings] = meshes.map((name) => arraysOf(context[name]));
  const arrays = { ground: ground!, buildings: buildings!, detailedBuildings: detailedBuildings! };
  const { walk, ...network } = compiled;
  const nodes = compiled.nodes.map(nodeExtras);
  const wire = { ...network, laneSpatial: { data, byteOffset }, nodeExtras: nodes };
  return [
    ...partsOf('network', wire),
    ...partsOf('walk', walk),
    ...Array.from(inRuns(walks), (run): [PieceReply, ArrayBuffer[]] => {
      const packed = packWalks(run);
      return [{ type: 'walks', walks: packed }, [packed.corners.buffer as ArrayBuffer]];
    }),
    [
      { type: 'built', id, ...rest, made: { context: { ...context, ...arrays }, markings } },
      [...new Set([...Object.values(arrays), markings].flatMap(buffersIn))],
    ],
  ];
}

/** Puts a piece together from its messages; given each in turn, it answers with the piece at the last. */
export function pieceReceiver() {
  const parts: Record<'network' | 'walk', Record<string, unknown>> = { network: {}, walk: {} };
  const walks: BuiltPiece['walks'] = [];
  return (message: Exclude<PieceReply, { type: 'failed' }>): BuiltPiece | undefined => {
    if (message.type === 'part') {
      const { key, value } = message;
      const into = parts[message.of];
      const before = into[key];
      if (Array.isArray(before)) for (const entry of value as unknown[]) before.push(entry);
      else into[key] = value;
      return;
    }
    if (message.type === 'walks') {
      walks.push(...unpackWalks(message.walks));
      return;
    }
    const {
      nodeExtras: extras,
      laneSpatial,
      ...network
    } = parts.network as unknown as Omit<WireCompiled, 'walk'>;
    network.nodes.forEach((node, i) => restoreNodeExtras(node, extras[i]!));
    const { city, rules, without, ms, plain, ripples, water, made, models } = message;
    const { context, markings } = made;
    return {
      ...{ city, rules, without, ms, walks },
      ...(plain && { plain }),
      ...(ripples && { ripples }),
      ...(water && { water }),
      ...(models && { models }),
      compiled: {
        ...network,
        laneSpatial: Flatbush.from(laneSpatial.data, laneSpatial.byteOffset),
        walk: parts.walk as unknown as CompiledCity['walk'],
      },
      made: {
        context: {
          ...context,
          ground: geometryOf(context.ground),
          buildings: geometryOf(context.buildings),
          detailedBuildings: geometryOf(context.detailedBuildings),
        },
        markings: geometryOf(markings),
      },
    };
  };
}
