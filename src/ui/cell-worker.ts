import { compiledCell, readEncoded, type CompiledCell } from '../network/cell-archive';
import { cellContext, type CellPlan, type CellShareIndex } from '../network/cell-compile';
import {
  cellExtent,
  cellPart,
  parkingView,
  simplifiedLines,
  workParking,
  type CellPart,
  type ParkingRequest,
  type ParkingResult,
} from '../network/cell-parking';
import type { CompileOptions } from '../network/compile';
import type { City } from '../schema';

/** Traffic cells, phase 4: a worker of the compile by cell (`compileInCellWorkers`). It takes the
 * part of the city its cells read (`cellShare`) as `encodeJson` writes it (`tagged`: whether it
 * needs `decodeJson`), compiles them in their order and posts each with its extent. Then
 * (`CellWorkerParking`) it sends the cells other workers' parking reads to them, takes those its
 * own reads from them, and posts its parking (`network/cell-parking.ts`). */
export interface CellWorkerRequest {
  city: string;
  tagged: boolean;
  at: CellShareIndex;
  plan: CellPlan;
  options: CompileOptions;
  cells: number[];
}

/** The parking step: `give` names the cells to send on each of `ports`, `expect` how many come in. */
export interface CellWorkerParking {
  request: ParkingRequest;
  ports: MessagePort[];
  give: { port: number; cells: number[] }[];
  expect: number;
}

export type CellWorkerReply =
  | { type: 'ready' }
  | ({ type: 'cell'; extent: [number, number, number, number] } & CompiledCell)
  | { type: 'parked'; result: ParkingResult }
  | { type: 'error'; message: string };

const post = (reply: CellWorkerReply) => self.postMessage(reply);
const fail = (error: unknown) =>
  post({ type: 'error', message: error instanceof Error ? error.message : String(error) });

let context: ReturnType<typeof cellContext> | undefined;
const own = new Map<number, CompiledCell>();

function park({ request, ports, give, expect }: CellWorkerParking) {
  for (const { port, cells } of give)
    for (const cell of cells) {
      const { network, extras } = own.get(cell)!;
      ports[port]!.postMessage(cellPart(context!, network, extras));
    }
  const sent: CellPart[] = [];
  const work = () => {
    try {
      const networks = [...own.values()].map(({ network }) => network);
      const view = parkingView(context!, networks, sent, request);
      const result = workParking(view.city, view.compiled, request.job);
      // A place compiled by detail: the lines `endFinish` simplifies, for the cells here.
      if (context!.options.detail) result.lines = simplifiedLines(networks);
      post({ type: 'parked', result });
    } catch (error) {
      fail(error);
    }
  };
  if (!expect) return work();
  for (const port of ports)
    port.onmessage = ({ data }: MessageEvent<CellPart>) => {
      sent.push(data);
      if (sent.length === expect) work();
    };
}

self.addEventListener(
  'message',
  ({ data }: MessageEvent<CellWorkerRequest | CellWorkerParking>) => {
    try {
      if ('request' in data) return park(data);
      const city = readEncoded<City>(data.city, data.tagged);
      context = cellContext(city, data.plan, data.options, data.at);
      for (const cell of data.cells) {
        const compiled = compiledCell(context, cell);
        own.set(cell, compiled);
        post({ type: 'cell', extent: cellExtent(compiled.network), ...compiled });
      }
    } catch (error) {
      fail(error);
    }
  },
);

// Its script is in: the page's later downloads no longer hold it back.
post({ type: 'ready' });
