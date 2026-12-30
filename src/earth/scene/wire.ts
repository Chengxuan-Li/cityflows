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
type WirePiece = Omit<BuiltPiece, 'compiled' | 'made'> & {
  compiled: WireCompiled;
  made: WireMade;
};
export type PieceReply =
  ({ type: 'built'; id: number } & WirePiece) | { type: 'failed'; id: number; error: string };

export function sendPiece({ compiled, made, ...rest }: BuiltPiece): [WirePiece, ArrayBuffer[]] {
  const { data, byteOffset } = compiled.laneSpatial;
  const { context } = made;
  const markings = arraysOf(made.markings);
  const [ground, buildings, detailedBuildings] = meshes.map((name) => arraysOf(context[name]));
  const arrays = { ground: ground!, buildings: buildings!, detailedBuildings: detailedBuildings! };
  return [
    {
      ...rest,
      compiled: {
        ...compiled,
        laneSpatial: { data, byteOffset },
        nodeExtras: compiled.nodes.map(nodeExtras),
      },
      made: { context: { ...context, ...arrays }, markings },
    },
    [...new Set([...Object.values(arrays), markings].flatMap(buffersIn))],
  ];
}

export function receivePiece({
  compiled: sent,
  made: { context, markings },
  ...rest
}: WirePiece): BuiltPiece {
  const { nodeExtras: extras, ...wire } = sent;
  const { data, byteOffset } = wire.laneSpatial;
  wire.nodes.forEach((node, i) => restoreNodeExtras(node, extras[i]!));
  return {
    ...rest,
    compiled: { ...wire, laneSpatial: Flatbush.from(data, byteOffset) },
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
}
