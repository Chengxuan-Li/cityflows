/** What goes between the page and the worker that builds a piece (city.worker.ts). */
import Flatbush from 'flatbush';
import type { CompiledCity } from '../../network';
import { nodeExtras, restoreNodeExtras, type NodeExtras } from '../../network/junctions';
import type { City } from '../../schema/city';
import type { Rules } from '../contract';

export interface PieceRequest {
  id: number;
  lon: number;
  lat: number;
  /** The rules to build with; absent, those of the place's region. */
  rules?: Rules;
}

/** The compiled city as structured clone carries it: its lane index has constructors that a clone
 * cannot copy, so it travels as its buffer, and what `compile` keeps beside the nodes travels by node. */
type WireCompiled = Omit<CompiledCity, 'laneSpatial'> & {
  laneSpatial: Pick<CompiledCity['laneSpatial'], 'data' | 'byteOffset'>;
  nodeExtras: NodeExtras[];
};

export interface BuiltPiece {
  city: City;
  compiled: CompiledCity;
  rules: Rules;
  /** What had to be left out, with the reason. */
  without: string[];
  /** How long each step took in the worker, ms. */
  ms: Record<string, number>;
}
export type PieceReply =
  | ({ type: 'built'; id: number } & Omit<BuiltPiece, 'compiled'> & { compiled: WireCompiled })
  | { type: 'failed'; id: number; error: string };

export function sendCompiled(compiled: CompiledCity): WireCompiled {
  const { data, byteOffset } = compiled.laneSpatial;
  return {
    ...compiled,
    laneSpatial: { data, byteOffset },
    nodeExtras: compiled.nodes.map(nodeExtras),
  };
}

export function receiveCompiled({ nodeExtras: extras, ...wire }: WireCompiled): CompiledCity {
  const { data, byteOffset } = wire.laneSpatial;
  wire.nodes.forEach((node, i) => restoreNodeExtras(node, extras[i]!));
  return { ...wire, laneSpatial: Flatbush.from(data, byteOffset) };
}
