import { expect, test } from 'vitest';
import { bridgeReadings } from '../../bench/gc-probe';
import { planStreets, type StreetOptions } from '../../src/citygen/streets';
import { importGenerated } from '../../src/importers/generated';
import { compile, type CompiledCity } from '../../src/network';
import { limit } from '../timeouts';

// TASK-461: generated organic and radial plans, with and without a river, through the unchanged
// importer. About 160 to 240 roads a city.

const organic = (seed: number): StreetOptions => ({ pattern: 'organic', seed, blocks: 7 });
const radial = (seed: number): StreetOptions => ({ pattern: 'radial', seed, blocks: 7 });
const river =
  (pattern: (seed: number) => StreetOptions) =>
  (seed: number): StreetOptions => ({ ...pattern(seed), river: true });
/** Each pattern, the options of a seed, and the roads its cities have. */
const variants = [
  { name: 'organic', options: organic, roads: [200, 280] },
  { name: 'radial', options: radial, roads: [180, 300] },
  { name: 'organic with a river', options: river(organic), roads: [180, 300] },
  { name: 'radial with a river', options: river(radial), roads: [140, 260] },
] as const;

function imported(options: StreetOptions) {
  const result = importGenerated(options);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(-3)));
  const compiled = compile(result.city);
  if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics.slice(0, 3)));
  return { ...result, compiled: compiled.compiled, compileDiagnostics: compiled.diagnostics };
}

/** Roads in one strongly connected piece, a gateway's cut road counting as a way out and back. */
function stronglyConnected(net: CompiledCity): boolean {
  const next = net.roads.map((): number[] => []);
  const back = net.roads.map((): number[] => []);
  const link = (a: number, b: number) => {
    next[a]!.push(b);
    back[b]!.push(a);
  };
  for (const m of net.movements) link(net.lanes[m.fromLane]!.road, net.lanes[m.toLane]!.road);
  for (const node of net.nodes) {
    if (node.movements.length) continue;
    const roads = net.roads.filter((r) => r.from === node.idx || r.to === node.idx);
    for (const into of roads.filter((r) => r.to === node.idx))
      for (const out of roads.filter((r) => r.from === node.idx)) link(into.idx, out.idx);
  }
  const reach = (edges: number[][]) => {
    const seen = new Set([0]);
    const queue = [0];
    while (queue.length)
      for (const r of edges[queue.pop()!]!) if (!seen.has(r) && seen.add(r)) queue.push(r);
    return seen.size;
  };
  return reach(next) === net.roads.length && reach(back) === net.roads.length;
}

test.each(variants)(
  'T461 20 seeds a pattern ($name): no error, one component, no too-short road, no unintended junction group',
  ({ options, roads: [least, most] }) => {
    for (let seed = 1; seed <= 20; seed++) {
      const { city, diagnostics, compileDiagnostics, compiled } = imported(options(seed));
      const codes = [...diagnostics, ...compileDiagnostics].map((d) => `${d.severity}:${d.code}`);
      const roads = Object.keys(city.roads).length;
      expect(roads, `seed ${seed}`).toBeGreaterThan(least);
      expect(roads, `seed ${seed}`).toBeLessThan(most);
      expect(
        codes.filter((c) => c.startsWith('error')),
        `seed ${seed}`,
      ).toEqual([]);
      for (const code of [
        'road_too_short',
        'disconnected_component',
        'dead_end',
        'node_no_movements',
        'osm_unsupported_tag',
        'osm_incomplete_way',
        'signal_conflict',
        'signal_unserved_movement',
      ])
        expect(
          codes.filter((c) => c.endsWith(`:${code}`)),
          `seed ${seed}`,
        ).toEqual([]);
      expect(stronglyConnected(compiled), `seed ${seed}`).toBe(true);
      // The plan makes no junction group: every street is at least 45 m between junctions.
      expect(city.junctionGroups ?? {}, `seed ${seed}`).toEqual({});
      expect(city.geo!.source.attribution).toBe('Generated city');
    }
  },
  limit(240_000),
);

test.each(variants)(
  'T461 signals where the plan put them ($name)',
  ({ options }) => {
    for (const seed of [1, 2, 3]) {
      const plan = planStreets(options(seed));
      const planned = plan.nodes
        .filter((n) => n.tags.some(([k, v]) => k === 'highway' && v === 'traffic_signals'))
        .map((n) => n.id)
        .sort((a, b) => a - b);
      const signs = new Map(
        plan.nodes.flatMap((n) => {
          const sign = n.tags.find(([k]) => k === 'highway')?.[1];
          return sign === 'stop' || sign === 'give_way' ? [[n.id, sign]] : [];
        }),
      );
      const { city } = imported(options(seed));
      const nodes = Object.values(city.nodes);
      const signalled = nodes
        .filter((n) => n.control === 'signal')
        .map((n) => n.provenance.osmIds![0]!)
        .sort((a, b) => a - b);
      expect(signalled).toEqual(planned);
      expect(planned.length).toBeGreaterThan(0);
      // Each sign moved to its junction, as the importer reads a stop line before a junction.
      const transferred = nodes.flatMap((n) =>
        (n.provenance.inferred ?? []).flatMap((i) => {
          const match = /^controlTransferred:(stop|give_way):node\/(\d+)$/.exec(i);
          return match ? [[Number(match[2]), match[1]] as const] : [];
        }),
      );
      expect(new Map(transferred)).toEqual(signs);
      expect(nodes.some((n) => n.control === 'stop')).toBe(true);
      expect(nodes.some((n) => n.control === 'yield' && n.minorRoads.length > 0)).toBe(true);
    }
  },
  limit(60_000),
);

test.each(variants)(
  'T461 lanes, speeds and turn lanes read, none inferred ($name)',
  ({ options }) => {
    const { city, diagnostics } = imported(options(4));
    const guessed = ['lanes', 'speedLimitMps', 'oneway', 'sharedLane', 'lanes:bus'];
    for (const road of Object.values(city.roads))
      expect(
        road.provenance.inferred!.filter((i) => guessed.includes(i)),
        road.id,
      ).toEqual([]);
    const codes = diagnostics.map((d) => d.code);
    for (const code of ['osm_inferred_lanes', 'osm_inferred_speeds', 'osm_unsupported_tag'])
      expect(codes).not.toContain(code);
    // Every signalised approach of two lanes has its arrows: left alone on the left lane.
    for (const node of Object.values(city.nodes).filter((n) => n.control === 'signal')) {
      const approaches = Object.values(city.roads).filter(
        (r) => r.to === node.id && r.lanes.length === 2,
      );
      expect(approaches.length, node.id).toBeGreaterThan(0);
      for (const road of approaches)
        expect(
          node.turnRules.some((rule) => rule.from === road.id && rule.fromLane === 0),
          `${node.id} from ${road.id}`,
        ).toBe(true);
    }
    // Streets; TASK-462's lot service roads (20) and aisles (the importer's 10) are not.
    const speeds = new Set(
      Object.values(city.roads)
        .filter((r) => r.roadClass !== 'service')
        .map((r) => Math.round(r.speedLimitMps * 3.6)),
    );
    expect([...speeds].sort()).toEqual([30, 50]);
    const roundabout = Object.values(city.roads).filter((r) =>
      r.provenance.osmIds?.some((id) =>
        planStreets(options(4)).ways.some(
          (w) => w.id === id && w.tags.some(([k, v]) => k === 'junction' && v === 'roundabout'),
        ),
      ),
    );
    expect(roundabout.length).toBe(4);
  },
  limit(60_000),
);

test.each([variants[2], variants[3]])(
  'T461 bridges above the river ($name)',
  ({ options }) => {
    const rows: string[] = [];
    for (const seed of [1, 2, 3]) {
      const plan = planStreets(options(seed));
      const planned = plan.ways.filter((way) => way.bridge).map((way) => way.id);
      const { city, compiled } = imported(options(seed));
      const bridges = Object.values(city.roads).filter((road) => road.layer === 1);
      // Each planned bridge comes back as the roads of its two directions, on a deck at layer 1
      // between nodes on the ground.
      expect(
        [...new Set(bridges.flatMap((road) => road.provenance.osmIds!))].sort((a, b) => a - b),
        `seed ${seed}`,
      ).toEqual(planned);
      for (const road of bridges)
        expect([city.nodes[road.from]!.layer, city.nodes[road.to]!.layer], road.id).toEqual([0, 0]);
      expect(
        (city.context?.features ?? []).some((f) => f.kind === 'area' && f.class === 'water'),
      ).toBe(true);
      for (const reading of bridgeReadings(city, compiled)) {
        // `network/heights.ts`: ramps of 60 m (or half the road) up to a 5 m deck.
        expect(reading.deckM, reading.road).toBe(5);
        expect(reading.endsM, reading.road).toEqual([0, 0]);
        expect(reading.overWaterM, reading.road).toBeGreaterThan(30);
        expect(reading.lowestOverWaterM, reading.road).toBeGreaterThan(1);
        rows.push(
          `seed ${seed} ${reading.road}: ${reading.lengthM.toFixed(0)} m, approach ` +
            `${reading.approachM.toFixed(0)} m at ${(100 * reading.meanSlope).toFixed(1)}% ` +
            `(steepest ${(100 * reading.steepestSlope).toFixed(1)}%), ` +
            `${reading.overWaterM.toFixed(0)} m over water at ${reading.lowestOverWaterM.toFixed(1)} m or more`,
        );
      }
    }
    console.info(rows.join('\n'));
  },
  limit(60_000),
);
