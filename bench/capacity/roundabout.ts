import { createEditor } from '../../src/editor';
import { approach, atAchieved, FLOWS } from './give-way';
import type { CapacityCase } from './harness';

// TASK-401d: the south entry of a small roundabout, saturated, against random traffic circulating
// past it (right-hand traffic: anticlockwise). Both streams go straight on, the queued one to the
// north and the circulating one from west to east; the west entry meets no circulating traffic of
// its own. 50 km/h streets with one lane each way.
//
// The conflicting flow is the circulating flow just upstream of the entry (HCM 2010). R1 counts the
// cars that leave the ring segment ending at the entry. A mini-roundabout has no ring, so R2
// counts the cars that leave the west approach; all of them pass the south entry.
/** TASK-389's radius. */
const RADIUS_M = 25;
const ARM_M = 1300;
/** The approach's queue region ends this far from the centre, clear of R1's leg to the ring. */
const CLEAR_M = 80;

function roundabout(mini: boolean, flow: number): CapacityCase {
  const at = atAchieved(
    (run) => run.flow.circulating!,
    (v) => {
      const german = 1218 - 0.74 * v;
      const british = Math.min(1212 - 0.5447 * v, 1800 - v);
      const us = 1130 * Math.exp(-0.001 * v);
      return mini
        ? [
            {
              lo: german,
              hi: german,
              text: 'upper bound: FHWA-RD-00-067 p. 87 (German urban compact)',
              state: 'read',
            },
          ]
        : [
            {
              lo: british,
              hi: british,
              text: 'FHWA-RD-00-067 A.1.3 (British), limited by 1,800 downstream',
              state: 'read',
            },
            { lo: us, hi: us, text: 'HCM 2010, quoted in TASK-389' },
          ];
    },
  );
  const name = mini ? 'R2' : 'R1';
  return {
    id: `${name}@${flow}`,
    element: mini ? 'mini-roundabout entry' : 'one-lane roundabout entry',
    get published() {
      return at.published();
    },
    build({ city, node, street }) {
      const centre = node(0, 0);
      const south = node(0, ARM_M);
      const east = node(ARM_M, 0);
      const north = node(0, -ARM_M);
      const west = node(-ARM_M, 0);
      for (const end of [south, east, north, west]) street(centre, end);
      const editor = createEditor(city);
      const result = editor.apply(
        mini
          ? { kind: 'addMiniRoundabout', nodeId: centre.id }
          : { kind: 'addRoundabout', nodeId: centre.id, radiusM: RADIUS_M },
      );
      if (!result.ok) throw new Error(`${name}: ${JSON.stringify(result.diagnostics)}`);
      const built = structuredClone(editor.city);
      const roads = Object.values(built.roads);
      // The command gives its legs crosswalks; TASK-401 leaves them out.
      for (const road of roads) road.crossings = { start: false, end: false };
      const find = (is: (road: (typeof roads)[number]) => boolean) => roads.find(is)!;
      const entry = find((road) => road.from === south.id);
      const circulating = find((road) => road.from === west.id);
      const exit = find((road) => road.to === north.id);
      // R1: the leg from the approach's seam to the ring, and the ring segment ending there.
      const ring = new Set(built.nodes[centre.id]!.roundabout?.ringRoads ?? []);
      const leg = mini
        ? entry
        : find((road) => road.from === entry.to && built.nodes[road.to]!.control === 'yield');
      const past = mini ? circulating : find((road) => ring.has(road.id) && road.to === leg.to);
      return {
        city: built,
        feeds: [
          { ...approach, name: 'queued', road: entry.id, to: exit.id },
          {
            ...approach,
            name: 'circulating',
            road: circulating.id,
            to: find((road) => road.to === east.id).id,
            ratePerH: flow,
          },
        ],
        gates: {
          bottleneck: { road: leg.id, atM: 'exit', feed: 'queued' },
          downstream: { road: exit.id, atM: 300, feed: 'queued' },
          circulating: { road: past.id, atM: 'exit', feed: 'circulating' },
        },
        conflict: 'circulating',
        queue: [{ road: entry.id, fromM: ARM_M - CLEAR_M - 150, toM: ARM_M - CLEAR_M }],
        free: [{ road: exit.id, fromM: 500, toM: 1100 }],
      };
    },
    probe: at.probe,
  };
}

export const cases: CapacityCase[] = [false, true].flatMap((mini) =>
  FLOWS.map((flow) => roundabout(mini, flow)),
);
