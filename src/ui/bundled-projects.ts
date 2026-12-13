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
import type { OpenResult } from '../project/types';
import { bundledRegionWindows, windowFor } from '../project/windows';
import type { City } from '../schema';

const archives = import.meta.glob<string>('../../fixtures/projects/*.cityflows.json', {
  query: '?raw',
  import: 'default',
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

/** TASK-258: the real places of the New city panel, each a bundled archive built by
 * `bench/bundled-cities.ts` from its committed extract; `?city=<id>` opens one, as it opens the
 * archives the builder holds out of the panel (TASK-284: York). */
export const realPlaces = [
  {
    id: 'freiburg',
    name: 'Freiburg im Breisgau',
    note: 'Altstadt and Hauptbahnhof: trams, S-Bahn, Dreisam bridges',
  },
  {
    id: 'munich',
    name: 'Munich Donnersbergerbrücke',
    note: 'Mittlerer Ring over the main line, S-Bahn and trams',
  },
  {
    id: 'sindelfingen',
    name: 'Sindelfingen A81',
    note: 'A81 junction with roundabouts by the Mercedes-Benz plant',
  },
  {
    id: 'philadelphia',
    name: 'Philadelphia Center City',
    note: 'One-way grid around City Hall: right on red, trains below',
  },
  {
    id: 'luebeck',
    name: 'Lübeck Altstadt',
    note: 'Altstadt island and Hauptbahnhof: Holstentor, Trave bridges',
  },
  {
    id: 'luebeck-region',
    name: 'Lübeck and surroundings',
    note: 'A 22 km square around the Altstadt: the Trave, A1 and A20, a plain beyond',
  },
  {
    id: 'york',
    name: 'York city centre',
    note: 'City walls and station: left-hand traffic, mini-roundabouts',
  },
  {
    id: 'london-city-airport',
    name: 'London City Airport',
    note: 'One runway between the docks: taxiways, stands, the DLR',
  },
  {
    id: 'heathrow',
    name: 'London Heathrow Airport',
    note: 'Two runways, five terminals, the Piccadilly line: about 1,300 movements a day',
  },
  {
    id: 'zurich-airport',
    name: 'Zurich Airport',
    note: 'Three runways, Dock E, the rail station under the terminal, Kloten',
  },
  {
    id: 'boston-logan',
    name: 'Boston Logan Airport',
    note: 'Six runways, four terminals and the Ted Williams Tunnel',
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

async function readBundle(place: string): Promise<OpenResult> {
  const id = windowOf(place);
  const archive = archives[`../../fixtures/projects/${id}.cityflows.json`];
  if (archive) return openProject(await archive());
  const dir = `../../fixtures/projects/${id}/`;
  const core = shards[`${dir}core.cityflows.json.gz`];
  if (core)
    return openProject(await gunzipped(await core()), {
      tile: async (file) => {
        const tile = shards[`${dir}${file}.gz`];
        if (!tile) throw new Error(`Missing tile ${file}`);
        return gunzipped(await tile());
      },
    });
  const scenario = scenarios.find((entry) => entry.id === id);
  const generate = generators[id];
  if (!scenario || !generate) throw new Error(`Missing bundled project ${id}`);
  return { ok: true, project: { city: generate(scenario.seed), scenarios: [scenario] } };
}

export async function bundledProject(id: string): Promise<OpenResult> {
  const result = await readBundle(id);
  if (!result.ok || !result.project.city.airport) return result;
  const [scenario, ...others] = result.project.scenarios;
  if (!scenario) return result;
  const midnight = (Math.floor(scenario.startS / 86_400) + 1) * 86_400;
  return {
    ok: true,
    project: { ...result.project, scenarios: [{ ...scenario, endS: midnight }, ...others] },
  };
}
