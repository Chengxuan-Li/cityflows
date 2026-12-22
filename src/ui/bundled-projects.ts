import { bypass } from '../fixtures/bypass';
import { disconnected } from '../fixtures/disconnected';
import { dividedHighway } from '../fixtures/divided-highway';
import { landCoverSampler } from '../fixtures/land-cover-sampler';
import { ramp } from '../fixtures/ramp';
import { scenarios } from '../fixtures/scenarios';
import { shortTurnLane } from '../fixtures/short-turn-lane';
import { signalApproach } from '../fixtures/signal-approach';
import { station } from '../fixtures/station';
import { syntheticAirport, syntheticAirportBacktrack } from '../fixtures/synthetic-airport';
import { openProject } from '../project/open';
import type { Manifest } from '../project/manifest';
import type { OpenResult, Project } from '../project/types';
import { CELL_INDEX_FILE } from '../network/cell-archive';
import { bundledRegionWindows, windowFor } from '../project/windows';
import { withAirportDay } from './open-city';
import { gunzipped } from './gunzip';
import type { TileReaderReply, TileReaderRequest } from './tile-reader';
import type { City } from '../schema';
import type { CellsCalibration } from '../sim/cells';

/** TASK-529: each archive is a file of its own, fetched where it is opened (the open worker), so
 * its download can report its progress. */
const archives = import.meta.glob<string>('../../fixtures/projects/*.cityflows.json', {
  query: '?url',
  import: 'default',
  eager: true,
});
/** TASK-523: a sharded place's core and 2 km tiles of context, gzipped, served as assets. */
const shards = import.meta.glob<string>('../../fixtures/projects/*/**/*.json.gz', {
  query: '?url',
  import: 'default',
});

/** Traffic cells, phase 4: `gunzipped` in a worker of its own (`tile-reader.ts`), started at the
 * first read and ended once none is left; on the page where there are no workers. Read on the page,
 * the region's tiles took 29.6 and 31.5 s at 10 Mbit/s (two runs) once the walk graph, the trips
 * and the post no longer waited for them (21.5 s while they did): their bytes waited behind the
 * page's work. */
function tileReader(): (url: string) => Promise<string> {
  if (typeof Worker === 'undefined' || typeof location === 'undefined') return gunzipped;
  let worker: Worker | undefined;
  let next = 0;
  const waiting = new Map<
    number,
    { resolve: (text: string) => void; reject: (e: Error) => void }
  >();
  const end = (error?: Error) => {
    if (error) for (const { reject } of waiting.values()) reject(error);
    if (error) waiting.clear();
    worker?.terminate();
    worker = undefined;
  };
  return (url) =>
    new Promise<string>((resolve, reject) => {
      if (!worker) {
        worker = new Worker(new URL('./tile-reader.ts', import.meta.url), { type: 'module' });
        worker.onmessage = ({ data }: MessageEvent<TileReaderReply>) => {
          const read = waiting.get(data.id);
          waiting.delete(data.id);
          if ('error' in data) read?.reject(new Error(data.error));
          else read?.resolve(data.text);
          if (!waiting.size) end();
        };
        worker.onerror = (event) => end(new Error(event.message || 'The tile reader failed'));
      }
      const id = next++;
      waiting.set(id, { resolve, reject });
      worker.postMessage({ id, url: new URL(url, location.href).href } satisfies TileReaderRequest);
    });
}

const generators: Record<string, (seed: number) => City> = {
  signalApproach,
  bypass,
  ramp,
  dividedHighway,
  shortTurnLane,
  disconnected,
  station,
  syntheticAirport,
  syntheticAirportBacktrack,
  landCoverSampler,
};

export { realPlaces } from './real-places';

/** TASK-523: places the preview build's New city panel lists after the real places; the front page
 * (TASK-530), which lists every real place with its picture, leaves them out. Their fixtures stay
 * local, never in git (owner, 2026-12-21): a place is listed where its core is present. */
export const previewPlaces = [
  {
    id: 'luebeck-region',
    name: 'Lübeck and surroundings',
    note: 'A 22 km square around the Altstadt: the Trave, A1 and A20, a plain beyond',
  },
].filter(({ id }) => `../../fixtures/projects/${id}/core.cityflows.json.gz` in shards);

/** TASK-523: a region opens whole (Phase C: the full square fits a stock tab). As test fixtures,
 * `?window=<id>` opens one of its windows (plan Task 5a, D1) and `?focus=<lon>,<lat>` the window
 * nearest that point; `?window=full` is the default, the whole square. */
function windowOf(id: string): string {
  const windows = bundledRegionWindows[id];
  const query = new URLSearchParams(globalThis.location?.search ?? '');
  const chosen = query.get('window');
  if (!windows || chosen === 'full') return id;
  if (chosen && windows.some((w) => w.id === chosen)) return chosen;
  const asked = query.get('focus')?.split(',');
  if (!(asked?.length === 2 && asked.every((n) => Number.isFinite(Number(n))))) return id;
  const focus = { lon: Number(asked[0]), lat: Number(asked[1]) };
  return windowFor(
    windows,
    focus,
    (w) => `../../fixtures/projects/${w}/core.cityflows.json.gz` in shards,
  )!.id;
}

/** The URL of a bundled archive, or undefined for a city generated in the browser or a sharded
 * place (`shardedBundle`). */
export const archiveUrl = (id: string): string | undefined =>
  archives[`../../fixtures/projects/${windowOf(id)}.cityflows.json`];

/** TASK-523: the reader of a sharded place (its core, and its tiles as they are asked for), read on
 * the page; undefined for any other place. Traffic cells, phase 4: given `later`, it opens with the
 * core and the base member alone, and `later` gets the reading of the tiles (`openProject`). */
export function shardedBundle(
  place: string,
  manifest?: (manifest: Manifest) => void,
): ((later?: (tiles: () => Promise<void>) => void) => Promise<Project>) | undefined {
  const dir = `../../fixtures/projects/${windowOf(place)}/`;
  const core = shards[`${dir}core.cityflows.json.gz`];
  if (!core) return undefined;
  return async (later) => {
    const read = tileReader();
    const result = await openProject(await gunzipped(await core()), {
      manifest,
      ...(later && { later }),
      tile: async (file) => {
        const tile = shards[`${dir}${file}.gz`];
        if (!tile) throw new Error(`Missing tile ${file}`);
        return read(await tile());
      },
    });
    if (!result.ok) throw new Error(`${result.file} — ${result.error}`);
    return result.project;
  };
}

/** Traffic cells, phase 4: whether a sharded place keeps its context in tiles (a place too large
 * for one archive: the full region, not its windows), known before it is read. */
export const tiledPlace = (place: string) => {
  const dir = `../../fixtures/projects/${windowOf(place)}/tiles/`;
  return Object.keys(shards).some((key) => key.startsWith(dir));
};

/** Traffic cells, phase 3: each place's fit of g (`bench/cells-fit.ts`), where it has one. */
const calibrations = import.meta.glob<CellsCalibration>(
  '../../fixtures/projects/*/cells-calibration.json',
  { import: 'default' },
);

/** Traffic cells, phase 3, switches for tests (as `?window`): `?cells` runs a place with a walk
 * detail with `farField: 'cells'` (and its fit of g, where it has one); `?at=8:00` opens it at
 * that time, run to it with no cell micro (`engine.warmUp`); with `?demo=camera` no cell is ever
 * micro (`CellParams.allCoarse`, the demo camera, note section 20). */
export function openingSwitches(place: string) {
  const query = new URLSearchParams(globalThis.location?.search ?? '');
  const at = /^(\d{1,2}):(\d{2})$/.exec(query.get('at') ?? '');
  const cells = query.has('cells');
  return {
    cells,
    demo: cells && query.get('demo') === 'camera',
    calibration: cells
      ? calibrations[`../../fixtures/projects/${windowOf(place)}/cells-calibration.json`]
      : undefined,
    atS: at ? Number(at[1]) * 3600 + Number(at[2]) * 60 : undefined,
  };
}
export type OpeningSwitches = ReturnType<typeof openingSwitches>;

/** Traffic cells, phase 4: a sharded place's cell plan (`network/cell-archive.ts`), downloaded
 * once; undefined where the place has none. `prefetch` starts the download (beside the core's and
 * the tiles'). */
export function cellArchive(place: string) {
  const url = shards[`../../fixtures/projects/${windowOf(place)}/${CELL_INDEX_FILE}.gz`];
  if (!url) return undefined;
  let index: Promise<string> | undefined;
  const read = () => (index ??= url().then(gunzipped));
  return {
    index: read,
    prefetch() {
      // A failure surfaces where the index is read.
      void read().catch(() => {});
    },
  };
}
export type CellArchiveReader = NonNullable<ReturnType<typeof cellArchive>>;

/** A bundled city made by its generator (`archiveUrl` is undefined for it). */
export function generatedBundle(id: string): Project {
  const scenario = scenarios.find((entry) => entry.id === id);
  const generate = generators[id];
  if (!scenario || !generate) throw new Error(`Missing bundled project ${id}`);
  return { city: generate(scenario.seed), scenarios: [scenario] };
}

export async function bundledProject(id: string): Promise<OpenResult> {
  const url = archiveUrl(id);
  const sharded = url ? undefined : shardedBundle(id);
  const result: OpenResult = url
    ? await openProject(await (await fetch(url)).text())
    : { ok: true, project: sharded ? await sharded() : generatedBundle(id) };
  return result.ok ? { ok: true, project: withAirportDay(result.project) } : result;
}
