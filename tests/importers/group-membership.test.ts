import { describe, expect, it } from 'vitest';
import { importOsm } from '../../src/importers/osm';
import { addLaneTurns, type JunctionRoads } from '../../src/importers/osm/turns';
import { compile } from '../../src/network';
import { groupAngle } from '../../src/network/groups';
import type { City, Road } from '../../src/schema';
import { osm } from './junction-group-osm';

// TASK-219 (TASK-216 D2): a junction group does not reach along a carriageway across a median
// crossover or a slip road's diverge before the junction.

const main = { highway: 'primary', oneway: 'yes', lanes: '5', name: 'Main' };
const H = 8;

/** A signalised junction at x = 0 of the dual carriageway Main (five-lane one-way primary ways,
 * eastbound at y = 8, westbound at y = -8) and the two-way Side; `crossover` adds an untagged
 * service crossover between the carriageways at x = 20, `slip` a link leaving the westbound
 * carriageway at x = 15 for Side north of the junction. */
function junction({ crossover = false, slip = false, turns = '' }) {
  const stops = [250, ...(crossover ? [20] : []), ...(slip ? [15] : [])].sort((a, b) => b - a);
  return osm(
    [
      {
        id: 1,
        tags: main,
        points: [[-250, H], [0, H], ...(crossover ? [[20, H]] : []), [250, H]] as [
          number,
          number,
        ][],
      },
      {
        id: 2,
        tags: turns ? { ...main, 'turn:lanes': turns } : main,
        points: [...stops.map((x) => [x, -H]), [0, -H], [-250, -H]] as [number, number][],
      },
      {
        id: 3,
        tags: { highway: 'residential', name: 'Side' },
        points: [[0, 250], [0, H], [0, -H], ...(slip ? [[0, -H - 20]] : []), [0, -250]] as [
          number,
          number,
        ][],
      },
      ...(crossover
        ? [
            {
              id: 4,
              tags: { highway: 'service' },
              points: [
                [20, -H],
                [20, H],
              ] as [number, number][],
            },
          ]
        : []),
      ...(slip
        ? [
            {
              id: 5,
              tags: { highway: 'primary_link', oneway: 'yes', name: 'Main' },
              points: [
                [15, -H],
                [5, -H - 15],
                [0, -H - 20],
              ] as [number, number][],
            },
          ]
        : []),
    ],
    { [`0,${-H}`]: { highway: 'traffic_signals' } },
  );
}

function load(xml: string) {
  const result = importOsm(xml, { importerVersion: 'test' });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  const compiled = compile(result.city);
  if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics.slice(0, 3)));
  return { city: result.city, compiled: compiled.compiled };
}

const nodeAt = (city: City, x: number, y: number) =>
  Object.values(city.nodes).find((n) => Math.hypot(n.pos.x - x, n.pos.y - y) < 0.5)!;
const westbound = (city: City) =>
  Object.values(city.roads).filter(
    (r) => r.provenance.osmIds?.includes(2) && city.nodes[r.to]!.pos.x >= -1,
  );

describe('TASK-219 junction-group membership', () => {
  it('a median crossover on the carriageway before the junction joins no group', () => {
    const { city, compiled } = load(junction({ crossover: true }));
    const [group] = Object.values(city.junctionGroups!);
    const ends = [nodeAt(city, 20, -H), nodeAt(city, 20, H)];
    for (const end of ends) {
      expect(group!.nodes).not.toContain(end.id);
      expect(end.control).toBe('uncontrolled');
    }
    expect(group!.nodes).toEqual([nodeAt(city, 0, H).id, nodeAt(city, 0, -H).id].sort());
    // The westbound stop line is at the junction: the entry is the 20 m from the crossover.
    const entry = westbound(city).find((r) => r.to === nodeAt(city, 0, -H).id)!;
    expect(entry.from).toBe(ends[0]!.id);
    const lanes = compiled.roads[compiled.index.road.get(entry.id)!]!.lanes;
    expect(lanes.every((lane) => compiled.lanes[lane]!.stopM !== undefined)).toBe(true);
  });

  it('a carriageway keeps its arrows for the junction past a median crossover (TASK-234)', () => {
    // The westbound arrows mark the junction's left turn; at the crossover, a left exit too, they
    // made the two left lanes turn into the crossover only.
    const { city, compiled } = load(
      junction({ crossover: true, turns: 'left|left|through|through|through' }),
    );
    const crossover = nodeAt(city, 20, -H);
    expect(crossover.turnRules).toEqual([]);
    const before = westbound(city).find((r) => r.to === crossover.id)!;
    const lanes = compiled.roads[compiled.index.road.get(before.id)!]!.lanes;
    for (const lane of lanes) {
      const turns = compiled.lanes[lane]!.out.map((m) => compiled.movements[m]!.turn);
      expect(turns, compiled.lanes[lane]!.id).toContain('through');
    }
  });

  it("a slip road's diverge before the junction joins no group", () => {
    const { city } = load(junction({ slip: true }));
    const [group] = Object.values(city.junctionGroups!);
    const diverge = nodeAt(city, 15, -H);
    expect(group!.nodes).not.toContain(diverge.id);
    expect(group!.nodes).toContain(nodeAt(city, 0, -H).id);
    expect(
      westbound(city).some((r) => r.from === diverge.id && r.to === nodeAt(city, 0, -H).id),
    ).toBe(true);
  });
});

it('TASK-387: lanes into a straight inner link do not cross unmarked lanes', () => {
  const road = (
    n: number,
    from: string,
    to: string,
    ax: number,
    ay: number,
    bx: number,
    by: number,
  ): Road => ({
    id: `r:${n}`,
    from,
    to,
    centerline: [
      { x: ax, y: ay },
      { x: bx, y: by },
    ],
    lanes: Array.from({ length: 5 }, () => ({ widthM: 3, allowed: ['car'] })),
    speedLimitMps: 10,
    roadClass: 'primary',
    streetGroupId: null,
    lateralOffsetM: 0,
    name: null,
    provenance: { source: 'osm', osmIds: [n], inferred: [] },
  });
  const approach = road(1, 'n:1', 'n:2', 0, 0, 40, 0);
  const inner = road(2, 'n:2', 'n:3', 40, 0, 60, 0);
  const left = road(3, 'n:3', 'n:4', 60, 0, 60, -40);
  const right = road(4, 'n:3', 'n:5', 60, 0, 60, 40);
  const incident: JunctionRoads = {
    incoming: [
      {
        road: approach,
        wayId: 1,
        turnLanes: 'left|left|through|through|right',
        cutStart: false,
        cutEnd: false,
        attributes: '',
        layer: 0,
      },
    ],
    outgoing: [
      {
        road: inner,
        wayId: 2,
        turnLanes: undefined,
        cutStart: false,
        cutEnd: false,
        attributes: '',
        layer: 0,
      },
    ],
  };
  const node: City['nodes'][string] = {
    id: 'n:2',
    pos: { x: 40, y: 0 },
    layer: 0,
    control: 'uncontrolled',
    minorRoads: [],
    turnRules: [],
    signal: null,
    provenance: { source: 'osm' },
  };
  addLaneTurns(node, incident, 'right', [], {
    entry: () => true,
    exitsVia: () => [left, right],
    angle: groupAngle,
  });
  // The through arrows defer, but their two lanes still occupy space in the lane block.
  expect(
    node.turnRules.filter((rule) => rule.allowed).map((rule) => [rule.fromLane, rule.toLane]),
  ).toEqual([
    [0, 0],
    [1, 1],
    [4, 4],
  ]);
});
