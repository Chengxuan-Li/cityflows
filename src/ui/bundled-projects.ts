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
  landCoverSampler,
};

export { realPlaces } from './real-places';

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
