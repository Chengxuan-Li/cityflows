import { expect } from 'vitest';
import { openBundled } from '../bench/bundled-cities';
import { probeMorning } from '../bench/import-probe';
import { generatePopulation } from '../src/demand';
import { compile } from '../src/network';
import { openingDetail } from '../src/network/detail';
import { compileOpened } from '../src/project/fit-connectors';
import type { TrafficEngine } from '../src/sim/types';

/** The showcase gate's morning (TASK-258): the bundled place at 0.15 persons per resident, mode
 * choice on, the bundled population, from 07:00 until `untilS` (10:00 by default). TASK-523: with
 * `asOpened`, the place as the app opens it instead: its walk graph on the cells round its middle,
 * its own scenario (`scenarios[0]`) and population. */
export async function showcaseMorning(
  id: string,
  { untilS, asOpened = false }: { untilS?: number; asOpened?: boolean } = {},
) {
  const opened = await openBundled(id);
  const detail = asOpened
    ? openingDetail(Object.values(opened.city.nodes).map(({ pos }) => pos))
    : undefined;
  const result = asOpened
    ? (({ city, validation }) => ({ city, ...validation }))(
        compileOpened(opened.city, undefined, detail && { detail }),
      )
    : { city: opened.city, ...compile(opened.city) };
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  const { city, compiled } = result;
  const project = { ...opened, city };
  const scenario = project.scenarios[0]!;
  const demand = asOpened
    ? { scenario, population: project.population ?? generatePopulation(city, scenario.demand) }
    : undefined;
  // The most wait any single visit to one road added (TASK-154's drain criterion, generalised
  // to every road as TASK-197 measured it), sampled every simulated second, and where.
  const worstVisit = { addedS: 0, road: '' };
  const visits = new Map<number, { road: number; waitS: number }>();
  // TASK-523: the train runs seen on the rail network, sampled every simulated second (the transit
  // list holds only runs that carry riders, and buses: mainline runs are not on it).
  const trainRuns = new Set<string>();
  let last: TrafficEngine | undefined;
  let tick = 0;
  const morning = probeMorning(city, compiled, 0.15, {
    untilS,
    demand,
    observe(engine) {
      last = engine;
      if (++tick % 10) return;
      const snapshot = engine.snapshot();
      for (const train of snapshot.rail?.trains ?? []) trainRuns.add(train.id);
      const active = new Set(snapshot.id);
      for (const vehicle of visits.keys()) if (!active.has(vehicle)) visits.delete(vehicle);
      for (const [i, vehicle] of snapshot.id.entries()) {
        const segment = snapshot.lane[i]!;
        if (segment === -2147483648) {
          visits.delete(vehicle);
          continue;
        }
        const lane = segment < 0 ? compiled.movements[-segment - 1]!.fromLane : segment;
        const road = compiled.lanes[lane]!.road;
        const visit = visits.get(vehicle);
        const waitS = engine.waitingS(vehicle)!;
        if (visit?.road !== road) visits.set(vehicle, { road, waitS });
        else if (waitS - visit.waitS > worstVisit.addedS)
          Object.assign(worstVisit, {
            addedS: waitS - visit.waitS,
            road: compiled.roads[road]!.id,
          });
      }
    },
  });
  const aircraft = last?.metrics().aircraft;
  const aircraftMovements = aircraft ? aircraft.landed + aircraft.departed : 0;
  console.info(
    `${city.name} morning ${asOpened ? 'as the app opens it' : 'at 0.15'}, mode choice on`,
    {
      persons: morning.persons,
      completed: morning.completed,
      failed: morning.failed,
      failedByReason: morning.failedByReason,
      stalledHeads: morning.stalledHeads,
      localArrivals: morning.localArrivals,
      meanDelayS: morning.meanDelayS,
      worstVisit,
      aircraftMovements,
      trainRuns: trainRuns.size,
      stateHash: morning.stateHash,
    },
  );
  return { project, morning, worstVisit, aircraftMovements, trainRuns: trainRuns.size };
}

/** The gate's seven assertions. */
export function expectShowcaseGate({
  project,
  morning,
  worstVisit,
}: Awaited<ReturnType<typeof showcaseMorning>>) {
  // The archive's population is the one the morning generated from the same demand.
  expect(project.population).toHaveLength(morning.persons);
  // At most 3 gridlocked trips and 1,800 s a visit (owner, 2026-11-30).
  expect(morning.failedByReason.gridlocked).toBeLessThanOrEqual(3);
  expect(morning.stalledHeads).toBe(0);
  expect(morning.failedByReason.no_route).toBe(0);
  // Every other failure is a counted parking failure, under 2% of local arrivals.
  expect(morning.failed - morning.failedByReason.gridlocked).toBe(
    morning.failedByReason.no_parking,
  );
  expect(morning.failedByReason.no_parking).toBeLessThan(0.02 * morning.localArrivals);
  expect(worstVisit.addedS, worstVisit.road).toBeLessThan(1800);
}
