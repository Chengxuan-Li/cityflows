import { createEditor } from '../../src/editor';
import { approach } from './give-way';
import type { CapacityCase, Feed, Gate, Region } from './harness';

// TASK-434: R1's one-lane ring (25 m, 50 km/h streets) with all four arms saturated, every car
// straight on, so each entry meets the stream of the arm before it. The row is the sum of the four
// entries; the arms carry the same demand, so an even split is each arm's fair quarter.
const ARM_M = 1300;
const CLEAR_M = 80;
const sides = {
  south: { x: 0, y: ARM_M, to: 'north' },
  east: { x: ARM_M, y: 0, to: 'west' },
  north: { x: 0, y: -ARM_M, to: 'south' },
  west: { x: -ARM_M, y: 0, to: 'east' },
} as const;
type Side = keyof typeof sides;
const names = Object.keys(sides) as Side[];

export const cases: CapacityCase[] = [
  {
    id: 'R3',
    element: 'one-lane roundabout, four saturated arms',
    build({ city, node, street }) {
      const centre = node(0, 0);
      const ends = Object.fromEntries(
        names.map((side) => [side, node(sides[side].x, sides[side].y)]),
      ) as Record<Side, ReturnType<typeof node>>;
      for (const side of names) street(centre, ends[side]);
      const editor = createEditor(city);
      const result = editor.apply({ kind: 'addRoundabout', nodeId: centre.id, radiusM: 25 });
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
      const built = structuredClone(editor.city);
      const roads = Object.values(built.roads);
      for (const road of roads) road.crossings = { start: false, end: false };
      const entry = (side: Side) => roads.find((road) => road.from === ends[side].id)!;
      const exit = (side: Side) => roads.find((road) => road.to === ends[side].id)!;
      const leg = (side: Side) =>
        roads.find(
          (road) => road.from === entry(side).to && built.nodes[road.to]!.control === 'yield',
        )!;
      const gates = Object.fromEntries(
        names.map((side): [string, Gate] => [
          side,
          { road: leg(side).id, atM: 'exit', feed: side },
        ]),
      );
      return {
        city: built,
        feeds: names.map((side): Feed => ({
          ...approach,
          name: side,
          road: entry(side).id,
          to: exit(sides[side].to).id,
        })),
        gates: {
          ...gates,
          bottleneck: gates.south!,
          downstream: { road: exit('north').id, atM: 300, feed: 'south' },
        },
        queue: names.map((side): Region => ({
          road: entry(side).id,
          fromM: ARM_M - CLEAR_M - 150,
          toM: ARM_M - CLEAR_M,
        })),
        free: names.map((side): Region => ({ road: exit(side).id, fromM: 500, toM: 1100 })),
      };
    },
    probe: () => ({
      capacity: ({ flow }) => names.reduce((sum, side) => sum + flow[side]!, 0),
      measures: ({ flow }) => ({
        ...Object.fromEntries(names.map((side) => [side, flow[side]!])),
        'least arm': Math.min(...names.map((side) => flow[side]!)),
      }),
    }),
  },
];
