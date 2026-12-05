import { writeFileSync } from 'node:fs';
import process from 'node:process';
import { generatePopulation } from '../src/demand';
import { transitWeights } from '../src/demand/mode-choice';
import { defaultScenario } from '../src/fixtures/scenarios';
import { compile } from '../src/network';
import { MAX_ACCESS_S, transitNetwork, type TransitNetwork } from '../src/routing/transit';
import { busBlocks } from '../src/transit/bus-operations';
import { openBundled, realPlaceBuilds } from './bundled-cities';

// TASK-455 phase 4: the transit graph of the bundled cities without and with the buses: its nodes,
// memory, time to build and to route, the stops it reaches and who walks to one. Usage:
//   node --expose-gc --experimental-strip-types --import ./bench/register.ts bench/rider-graph.ts
//     <out.json> [city ...]

const [out, ...only] = process.argv.slice(2);
if (!out || !globalThis.gc)
  throw new Error('Usage: node --expose-gc ... rider-graph.ts <out.json>');

const bytes = () => {
  globalThis.gc!();
  globalThis.gc!();
  const { heapUsed, arrayBuffers } = process.memoryUsage();
  return { heap: heapUsed, buffers: arrayBuffers };
};
const quantile = (v: number[], q: number) =>
  v.slice().sort((a, b) => a - b)[Math.min(v.length - 1, Math.floor(q * v.length))] ?? null;

const rows = [];
for (const id of only.length ? only : Object.keys(realPlaceBuilds)) {
  const { city } = await openBundled(id);
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  const { compiled } = result;
  const operations = busBlocks(compiled);
  const scenario = defaultScenario('grid5x5', 1);
  scenario.demand.personsPerResident = 0.15;
  const homes = generatePopulation(city, scenario.demand).map(({ homePlaceId }) => homePlaceId);
  const pairs = homes.slice(0, 2000).map((home, i) => [home, homes.at(-1 - i)!] as const);

  const measure = (buses: boolean) => {
    // The walk graph and the timetable are made once, before the first look.
    const build = () =>
      transitNetwork(
        compiled,
        1.4 + (buses ? 0 : 1e-9),
        0.6,
        buses ? { transit: compiled.transit!, runs: operations!.runs } : undefined,
      );
    if (!buses) transitNetwork(compiled, 1.4 + 2e-9);
    const before = bytes();
    const start = performance.now();
    const network: TransitNetwork | null = build();
    const buildMs = performance.now() - start;
    const after = bytes();
    if (!network) return null;
    const kinds: Record<string, { stops: number; noAccess: number; worstM: number | null }> = {};
    for (const { kind, access } of network.stops) {
      const one = (kinds[kind] ??= { stops: 0, noAccess: 0, worstM: null });
      one.stops++;
      if (!access.length) one.noAccess++;
      else {
        const m = Math.min(...access.map(({ platformM }) => platformM));
        one.worstM = Math.max(one.worstM ?? 0, m);
      }
    }
    const walks = homes.map((home) => {
      const seconds = Math.min(...network.placeAccess(home).walkS);
      return Number.isFinite(seconds) ? seconds : Infinity;
    });
    const share = (s: number) => walks.filter((walk) => walk <= s).length / walks.length;
    const queries = performance.now();
    let found = 0;
    for (const [from, to] of pairs)
      if (
        network.route(
          {
            departS: 8 * 3600,
            accessS: network.placeAccess(from).walkS,
            egressS: network.placeAccess(to).walkS,
          },
          transitWeights,
        )
      )
        found++;
    const queryMs = (performance.now() - queries) / pairs.length;
    return {
      nodes: network.nodeCount,
      lines: network.lines.length,
      stops: network.stops.length,
      kinds,
      heapMB: (after.heap - before.heap) / 2 ** 20,
      buffersMB: (after.buffers - before.buffers) / 2 ** 20,
      /** The walking seconds from every walk node to every stop, a part of the buffers. */
      walkTablesMB: (network.stops.length * compiled.walk.nodes.length * 9) / 2 ** 20,
      buildMs,
      queryMs,
      routed: found / pairs.length,
      persons: homes.length,
      medianWalkS: quantile(walks, 0.5),
      within300S: share(300),
      within600S: share(600),
      withinMax: share(MAX_ACCESS_S),
    };
  };
  const row = {
    city: id,
    walkNodes: compiled.walk.nodes.length,
    busRuns: operations?.runs.length ?? 0,
    off: measure(false),
    on: operations ? measure(true) : null,
  };
  rows.push(row);
  console.info(JSON.stringify(row));
}
writeFileSync(out, JSON.stringify(rows, null, 1) + '\n');
