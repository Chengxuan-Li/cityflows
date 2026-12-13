import { bypass } from '../fixtures/bypass';
import { disconnected } from '../fixtures/disconnected';
import { dividedHighway } from '../fixtures/divided-highway';
import { ramp } from '../fixtures/ramp';
import { scenarios } from '../fixtures/scenarios';
import { shortTurnLane } from '../fixtures/short-turn-lane';
import { signalApproach } from '../fixtures/signal-approach';
import { station } from '../fixtures/station';
import { syntheticAirport, syntheticAirportBacktrack } from '../fixtures/synthetic-airport';
import { openProject } from '../project/open';
import { withAirportDay } from './open-city';
import type { OpenResult, Project } from '../project/types';
import type { City } from '../schema';

/** TASK-529: each archive is a file of its own, fetched where it is opened (the open worker), so
 * its download can report its progress. */
const archives = import.meta.glob<string>('../../fixtures/projects/*.cityflows.json', {
  query: '?url',
  import: 'default',
  eager: true,
});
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

/** The URL of a bundled archive, or undefined for a city generated in the browser. */
export const archiveUrl = (id: string): string | undefined =>
  archives[`../../fixtures/projects/${id}.cityflows.json`];

/** A bundled city made by its generator (`archiveUrl` is undefined for it). */
export function generatedBundle(id: string): Project {
  const scenario = scenarios.find((entry) => entry.id === id);
  const generate = generators[id];
  if (!scenario || !generate) throw new Error(`Missing bundled project ${id}`);
  return { city: generate(scenario.seed), scenarios: [scenario] };
}

export async function bundledProject(id: string): Promise<OpenResult> {
  const url = archiveUrl(id);
  const result: OpenResult = url
    ? await openProject(await (await fetch(url)).text())
    : { ok: true, project: generatedBundle(id) };
  return result.ok ? { ok: true, project: withAirportDay(result.project) } : result;
}
