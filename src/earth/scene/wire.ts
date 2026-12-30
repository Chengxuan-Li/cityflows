/** What goes between the page and the worker that builds a piece (city.worker.ts). */
import Flatbush from 'flatbush';
import type { CompiledCity } from '../../network';
import { nodeExtras, restoreNodeExtras, type NodeExtras } from '../../network/junctions';
import type { CityGeometry } from '../../render/types';
import type { WalkShape } from '../../render/walk-geometry';
import type { buildContext } from '../../render3d/context';
import type { City } from '../../schema/city';
import type { Rules } from '../contract';
import { arraysOf, buffersIn, geometryOf, type Arrays } from './arrays';
import type { PlainTile } from './plain';

export interface PieceRequest {
  id: number;
  lon: number;
  lat: number;
  /** The piece's side, metres; absent, the smallest. */
  sideM?: number;
  /** The rules to build with; absent, those of the place's region. */
  rules?: Rules;
  /** A few made-up houses in place of what stands there, to have every kind of mesh once. */
  specimen?: boolean;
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
  made: NonNullable<CityGeometry['made']>;
  /** Each shape with its link's place in the network. */
  walks: (Omit<WalkShape, 'link'> & { link: number })[];
  /** What had to be left out, with the reason. */
  without: string[];
  /** How long each step took in the worker, ms. */
  ms: Record<string, number>;
  /** The specimen as a tile of the surroundings too. */
  plain?: { made: PlainTile; frame: { lon: number; lat: number } };
}
type WirePiece = Omit<BuiltPiece, 'compiled' | 'made' | 'walks'> & {
  made: WireMade;
};
/** What a worker tells of a piece, in turn: each message is read by the page in one go, so that a large
 * piece comes in several. */
export type PieceReply =
  | { type: 'network'; compiled: Omit<WireCompiled, 'walk'> }
  | { type: 'walk'; walk: CompiledCity['walk']; walks: WireWalks }
  | ({ type: 'built'; id: number } & WirePiece)
  | { type: 'failed'; id: number; error: string };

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
  const extras = compiled.nodes.map(nodeExtras);
  const packed = packWalks(walks);
  return [
    [
      {
        type: 'network',
        compiled: { ...network, laneSpatial: { data, byteOffset }, nodeExtras: extras },
      },
      [],
    ],
    [{ type: 'walk', walk, walks: packed }, [packed.corners.buffer as ArrayBuffer]],
    [
      { type: 'built', id, ...rest, made: { context: { ...context, ...arrays }, markings } },
      [...new Set([...Object.values(arrays), markings].flatMap(buffersIn))],
    ],
  ];
}

/** Puts a piece together from its messages; given each in turn, it answers with the piece at the last. */
export function pieceReceiver() {
  let network: Omit<CompiledCity, 'walk'> | undefined;
  let walk: CompiledCity['walk'] | undefined;
  let walks: BuiltPiece['walks'] = [];
  return (message: Exclude<PieceReply, { type: 'failed' }>): BuiltPiece | undefined => {
    if (message.type === 'network') {
      const { nodeExtras: extras, ...wire } = message.compiled;
      const { data, byteOffset } = wire.laneSpatial;
      wire.nodes.forEach((node, i) => restoreNodeExtras(node, extras[i]!));
      network = { ...wire, laneSpatial: Flatbush.from(data, byteOffset) };
      return;
    }
    if (message.type === 'walk') {
      walk = message.walk;
      walks = unpackWalks(message.walks);
      return;
    }
    const { city, rules, without, ms, plain, made } = message;
    const { context, markings } = made;
    return {
      ...{ city, rules, without, ms, walks },
      ...(plain && { plain }),
      compiled: { ...network!, walk: walk! },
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
