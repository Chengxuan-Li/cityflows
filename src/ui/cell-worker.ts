import { compiledCell, readEncoded, type CompiledCell } from '../network/cell-archive';
import { cellContext, type CellPlan, type CellShareIndex } from '../network/cell-compile';
import type { CompileOptions } from '../network/compile';
import type { City } from '../schema';

/** Traffic cells, phase 4: a worker of the compile by cell (`compileInCellWorkers`). It takes the
 * part of the city its cells read (`cellShare`) as `encodeJson` writes it (`tagged`: whether it
 * needs `decodeJson`), compiles them in their order and posts each. */
export interface CellWorkerRequest {
  city: string;
  tagged: boolean;
  at: CellShareIndex;
  plan: CellPlan;
  options: CompileOptions;
  cells: number[];
}

export type CellWorkerReply =
  ({ type: 'cell' } & CompiledCell) | { type: 'error'; message: string };

const post = (reply: CellWorkerReply) => self.postMessage(reply);

self.addEventListener('message', ({ data }: MessageEvent<CellWorkerRequest>) => {
  try {
    const city = readEncoded<City>(data.city, data.tagged);
    const context = cellContext(city, data.plan, data.options, data.at);
    for (const cell of data.cells) post({ type: 'cell', ...compiledCell(context, cell) });
  } catch (error) {
    post({ type: 'error', message: error instanceof Error ? error.message : String(error) });
  }
});
