import Flatbush from 'flatbush';
import { dispatch } from '../editor/commands';
import type { CommandPatch } from '../editor/commands/types';
import { applyPatch } from '../editor/patch';
import { simView } from '../host/sim-view';
import {
  compile,
  type CompiledCity,
  type CompileOptions,
  type CompileResult,
  type Diagnostic,
} from '../network';
import { adoptSignalPrograms, signalProgramsOf } from '../network/compile';
import { adoptCrossingCache, crossingCacheOf, type CrossingCache } from '../network/crossings';
import { nodeExtras, restoreNodeExtras, type NodeExtras } from '../network/junctions';
import type { City, Command, Patch } from '../schema';
import { Assembler, chunksOf, type Chunk } from './chunks';

/**
 * Traffic cells, Track 4: an edit's costly steps off the page (`EditorWork`; `edit-worker.ts` runs
 * `createEditCopy`, `edit-client.ts` drives it). The copy holds the editor's city (sent in pieces,
 * then each change as its patch) and makes a command's patch (`dispatch`) and compiles (`compile`)
 * on it. A compiled city goes back in pieces (`chunksOf`), with what compile keeps beside it (the
 * nodes' extras, the signal programs, the crossing placements: `receiveCompiledReply` restores
 * them), and to the engine, as the engine takes it (`simView`), over a channel of its own.
 */
export type EditRequest =
  | { type: 'city'; chunk: Chunk }
  | { type: 'cityDone' }
  | { type: 'engine'; port: MessagePort }
  | { type: 'advance'; patch: Patch; version: number }
  | { type: 'patch'; id: number; command: Command }
  | { type: 'compile'; id: number; patch: Patch; version: number; options: CompileOptions };

export type EditReply =
  | { type: 'patch'; id: number; patch: CommandPatch }
  | { type: 'chunk'; id: number; chunk: Chunk }
  | { type: 'compiled'; id: number; failed?: Extract<CompileResult, { ok: false }> }
  | { type: 'error'; id: number; message: string };

/** What the engine's worker is sent for a compile: `key` names it in the page's request. */
export interface EnginePatch {
  key: number;
  compiled: unknown;
}

/** What a compile's pieces build. */
interface CompiledReply {
  compiled: Omit<CompiledCity, 'laneSpatial'>;
  laneSpatial: Pick<Flatbush, 'data' | 'byteOffset'>;
  nodeExtras: NodeExtras[];
  programs: Parameters<typeof adoptSignalPrograms>[1];
  crossings: CrossingCache;
  diagnostics: Diagnostic[];
}

/** The worker's side: `handle` each request; replies and the engine's cities go to `post`. */
export function createEditCopy(
  post: (reply: EditReply) => void,
  toEngine: (patch: EnginePatch) => void,
) {
  let assembling: Assembler | null = new Assembler();
  let city: City | undefined;
  return function handle(request: Exclude<EditRequest, { type: 'engine' }>) {
    switch (request.type) {
      case 'city':
        return assembling!.add(request.chunk);
      case 'cityDone':
        city = assembling!.root as unknown as City;
        assembling = null;
        return;
      case 'advance':
        city = applyPatch(city!, request.patch);
        city.version = request.version;
        return;
      case 'patch':
        return post({ type: 'patch', id: request.id, patch: dispatch(city!, request.command) });
      case 'compile': {
        const { id, patch, version, options } = request;
        const candidate = applyPatch(city!, patch);
        candidate.version = version;
        const result = compile(candidate, undefined, options);
        if (!result.ok) return post({ type: 'compiled', id, failed: result });
        const { compiled, diagnostics } = result;
        const { laneSpatial, ...rest } = compiled;
        const { data, byteOffset } = laneSpatial;
        toEngine({
          key: id,
          compiled: { ...simView(compiled), laneSpatial: { data, byteOffset } },
        });
        const reply: CompiledReply = {
          compiled: rest,
          laneSpatial: { data, byteOffset },
          nodeExtras: compiled.nodes.map(nodeExtras),
          programs: signalProgramsOf(compiled),
          crossings: crossingCacheOf(compiled, candidate),
          diagnostics,
        };
        for (const chunk of chunksOf(reply as unknown as Record<string, unknown>))
          post({ type: 'chunk', id, chunk });
        return post({ type: 'compiled', id });
      }
    }
  };
}

/** The page's side: the compiled city the pieces built, as `compile(candidate)` leaves it: the
 * nodes' extras, the lane index, the signal programs and the crossing placements (for `candidate`,
 * the page's city), and its facilities the city's own objects. */
export function receiveCompiledReply(pieces: Assembler, candidate: City): CompileResult {
  const {
    compiled: rest,
    laneSpatial,
    nodeExtras,
    programs,
    crossings,
    diagnostics,
  } = pieces.root as unknown as CompiledReply;
  rest.nodes.forEach((node, i) => restoreNodeExtras(node, nodeExtras[i]!));
  for (const facility of rest.parking) facility.source = candidate.parking![facility.id]!;
  const compiled: CompiledCity = {
    ...rest,
    laneSpatial: Flatbush.from(laneSpatial.data, laneSpatial.byteOffset),
  };
  adoptSignalPrograms(compiled, programs);
  adoptCrossingCache(compiled, candidate, crossings);
  return { ok: true, compiled, diagnostics };
}
