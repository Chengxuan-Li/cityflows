import { describe, expect, it } from 'vitest';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import { syntheticAirport } from '../../src/fixtures/synthetic-airport';
import { town } from '../../src/fixtures/town';
import { importOsm } from '../../src/importers/osm';
import type { City } from '../../src/schema';
import { osm } from '../importers/junction-group-osm';
import {
  corridorRoads,
  junctionUnits,
  partitionCells,
  type CellPartition,
} from '../../src/network/cells';
import { compile } from '../../src/network/compile';
import type { CompiledCity } from '../../src/network/types';

function compiledOf(city: City): CompiledCity {
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  return result.compiled;
}

/** A dual carriageway with a signalised crossing (a junction group), a roundabout of radius 25 m
 * round (150, 150) with four arms, a one-way motorway along y = -250 with an off-ramp to a
 * residential street, and a primary road with a `primary_link` to the roundabout's west arm. */
function synthetic(): CompiledCity {
  const ring: [number, number][] = Array.from({ length: 17 }, (_, i) => {
    const angle = (((i % 16) * 22.5) / 180) * Math.PI;
    return [150 + Math.round(25 * Math.cos(angle)), 150 + Math.round(25 * Math.sin(angle))];
  });
  const main = { highway: 'secondary', oneway: 'yes', lanes: '2', name: 'Main' };
  const xml = osm(
    [
      {
        id: 1,
        tags: main,
        points: [
          [-250, 8],
          [0, 8],
          [150, 8],
          [250, 8],
        ],
      },
      {
        id: 2,
        tags: main,
        points: [
          [250, -8],
          [0, -8],
          [-250, -8],
        ],
      },
      {
        id: 3,
        tags: { highway: 'residential', name: 'Side' },
        points: [
          [0, 250],
          [0, 150],
          [0, 8],
          [0, -8],
          [0, -150],
          [0, -250],
        ],
      },
      { id: 4, tags: { highway: 'secondary', junction: 'roundabout' }, points: ring },
      {
        id: 5,
        tags: { highway: 'residential' },
        points: [
          [150, 175],
          [150, 280],
        ],
      },
      {
        id: 6,
        tags: { highway: 'residential' },
        points: [
          [175, 150],
          [280, 150],
        ],
      },
      {
        id: 7,
        tags: { highway: 'residential' },
        points: [
          [150, 125],
          [150, 8],
        ],
      },
      {
        id: 8,
        tags: { highway: 'residential' },
        points: [
          [125, 150],
          [0, 150],
          [-100, 150],
          [-150, 150],
        ],
      },
      {
        id: 9,
        tags: { highway: 'motorway', oneway: 'yes', lanes: '2' },
        points: [
          [-280, -250],
          [100, -250],
          [280, -250],
        ],
      },
      {
        id: 10,
        tags: { highway: 'motorway_link', oneway: 'yes' },
        points: [
          [100, -250],
          [100, -150],
        ],
      },
      {
        id: 11,
        tags: { highway: 'residential' },
        points: [
          [0, -150],
          [100, -150],
          [250, -150],
        ],
      },
      {
        id: 12,
        tags: { highway: 'primary' },
        points: [
          [-150, -100],
          [-150, 100],
          [-150, 150],
          [-150, 250],
        ],
      },
      {
        id: 13,
        tags: { highway: 'primary_link', oneway: 'yes' },
        points: [
          [-150, 100],
          [-100, 150],
        ],
      },
    ] as { id: number; tags: Record<string, string>; points: [number, number][] }[],
    { '0,-8': { highway: 'traffic_signals' } },
  );
  const result = importOsm(xml, { importerVersion: 'test' });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  return compiledOf(result.city);
}

/** The invariants of section 4.1 at every level. */
function expectValid(compiled: CompiledCity, partition: CellPartition) {
  const { levels } = partition;
  for (const [l, level] of levels.entries()) {
    expect(level.node).toHaveLength(compiled.nodes.length);
    for (const cell of level.node) expect(cell >= 0 && cell < level.count).toBe(true);
    for (const road of compiled.roads) expect(level.road[road.idx]).toBe(level.node[road.to]);
    // Every cell holds a node, and the levels nest: a node's group is its cell's parent.
    expect(new Set(level.node).size).toBe(level.count);
    if (l + 1 < levels.length) {
      expect(level.parent).toHaveLength(level.count);
      for (const p of level.parent) expect(p >= 0 && p < levels[l + 1]!.count).toBe(true);
      for (let n = 0; n < compiled.nodes.length; n++)
        expect(level.parent[level.node[n]!]).toBe(levels[l + 1]!.node[n]);
    }
  }
  const units = new Map<number, number>();
  for (let n = 0; n < compiled.nodes.length; n++) {
    const cell = units.get(partition.unit[n]!) ?? levels[0]!.node[n]!;
    expect(levels[0]!.node[n]).toBe(cell);
    units.set(partition.unit[n]!, cell);
  }
  for (const group of compiled.groups ?? [])
    expect(new Set(group.nodes.map((n) => levels[0]!.node[n]!)).size).toBe(1);
}

describe('traffic cells (phase 0 partition)', () => {
  it.each([
    ['grid5x5', grid5x5, 2],
    ['town', town, 10],
  ] as const)('partitions %s, deterministically and nested', (_, build, target) => {
    const compiled = compiledOf(build());
    const partition = partitionCells(compiled, { targetLaneKm: target });
    expectValid(compiled, partition);
    expect(partition.levels).toHaveLength(3);
    expect(partition.levels[0]!.count).toBeGreaterThan(3);
    expect(partition.levels[1]!.count).toBeLessThan(partition.levels[0]!.count);
    const again = partitionCells(compiledOf(build()), { targetLaneKm: target });
    for (const [l, level] of again.levels.entries()) {
      expect(level.node).toEqual(partition.levels[l]!.node);
      expect(level.parent).toEqual(partition.levels[l]!.parent);
    }
    expect([...partition.corridor].every((c) => c === 0)).toBe(true);
  });

  it('keeps junction groups and roundabouts whole and labels the corridor', () => {
    const compiled = synthetic();
    expect(compiled.groups?.length).toBeGreaterThan(0);
    const corridor = corridorRoads(compiled);
    for (const road of compiled.roads) {
      const highway = road.roadClass === 'motorway' || road.roadClass === 'trunk';
      // The motorway's off-ramp is corridor; the primary_link between ordinary roads is not.
      const ramp = road.roadClass === 'ramp' && compiled.nodes[road.from]!.pos.y < -200;
      expect([road.id, corridor[road.idx]]).toEqual([road.id, highway || ramp ? 1 : 0]);
    }
    expect(compiled.roads.some((r) => r.roadClass === 'ramp' && !corridor[r.idx])).toBe(true);
    const units = junctionUnits(compiled);
    const ringNodes = compiled.nodes.filter(
      ({ pos }) => Math.abs(Math.hypot(pos.x - 150, pos.y - 150) - 25) < 3,
    );
    expect(ringNodes.length).toBeGreaterThanOrEqual(4);
    expect(new Set(ringNodes.map((n) => units[n.idx])).size).toBe(1);
    // No other node joins the ring's unit.
    expect(compiled.nodes.filter((n) => units[n.idx] === units[ringNodes[0]!.idx])).toHaveLength(
      ringNodes.length,
    );
    // The last: a group heavier than many cells is one leaf; its levels above still open.
    for (const [target, fanout] of [
      [0.2, 8],
      [0.5, 8],
      [1, 8],
      [0.05, 2],
    ]) {
      const partition = partitionCells(compiled, { targetLaneKm: target!, fanout });
      expectValid(compiled, partition);
      expect(partition.levels[0]!.count).toBeGreaterThan(2);
      expect(new Set(ringNodes.map((n) => partition.levels[0]!.node[n.idx])).size).toBe(1);
    }
  });

  it('keeps the roads stopping at airside crossings together', () => {
    const city = syntheticAirport();
    // Two crossings of the airport's access loop, on two roads that meet at a corner.
    const loop = Object.values(city.roads)
      .filter((road) => road.name === 'Terminal Road')
      .sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
    const edge = Object.keys(city.airport!.edges)[0]!;
    city.airport!.roadCrossings = loop.slice(0, 2).map((road) => {
      const [a, b] = [road.centerline[0]!, road.centerline.at(-1)!];
      return {
        edge,
        pos: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        roads: [road.id],
        roadOsmIds: [],
      };
    });
    const compiled = compiledOf(city);
    expect(compiled.airside!.crossings.every((c) => c.stops.length > 0)).toBe(true);
    const ends = loop
      .slice(0, 2)
      .flatMap((road) => [road.from, road.to].map((id) => compiled.index.node.get(id)!));
    expect(new Set(ends).size).toBe(3);
    const units = junctionUnits(compiled);
    expect(new Set(ends.map((n) => units[n]))).toEqual(new Set([units[ends[0]!]]));
    const partition = partitionCells(compiled, { targetLaneKm: 0.2 });
    expectValid(compiled, partition);
    expect(partition.levels[0]!.count).toBeGreaterThan(1);
  });
});
