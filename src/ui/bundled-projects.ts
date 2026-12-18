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
import type { City } from '../schema';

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

/** A gzipped asset's text (a server may already have undone the gzip). */
async function gunzipped(url: string) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return new TextDecoder().decode(bytes);
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).text();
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
 * (TASK-530), which lists every real place with its picture, leaves them out. */
export const previewPlaces = [
  {
    id: 'luebeck-region',
    name: 'Lübeck and surroundings',
    note: 'A 22 km square around the Altstadt: the Trave, A1 and A20, a plain beyond',
  },
];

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
    const result = await openProject(await gunzipped(await core()), {
      manifest,
      ...(later && { later }),
      tile: async (file) => {
        const tile = shards[`${dir}${file}.gz`];
        if (!tile) throw new Error(`Missing tile ${file}`);
        return gunzipped(await tile());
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
