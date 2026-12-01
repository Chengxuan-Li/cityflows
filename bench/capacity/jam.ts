import { approach } from './give-way';
import { fixedSignal, type CapacityCase } from './harness';

// TASK-434: a major road and a minor one that turns right into it, both saturated, where the road
// they share is jammed: a signal 200 m on shows green half the time. Every car that joins takes room
// another waits for, so the row shows how the two share it. J1: the minor road gives way; J2: no
// sign, and the major road ranks higher by its class.
const END_M = 1300;

export const cases: CapacityCase[] = (['yield', 'uncontrolled'] as const).map((control, i) => ({
  id: `J${i + 1}`,
  element: `${control === 'yield' ? 'give way' : 'no sign'}, right turn into a jammed road`,
  build({ city, node, road }) {
    const centre = node(0, 0);
    const light = node(200, 0);
    const primary = { roadClass: 'primary' } as const;
    const major = road(node(-END_M, 0), centre, primary);
    const joined = road(centre, light, primary);
    const out = road(light, node(200 + END_M, 0), primary);
    const minor = road(node(0, END_M), centre, { roadClass: 'residential' });
    // A side street, so that the signal is one.
    const side = road(node(200, 200), light, { roadClass: 'residential' });
    centre.control = control;
    if (control === 'yield') centre.minorRoads = [minor.id];
    fixedSignal(
      light,
      [
        { greenS: 25, groups: [[joined.id, out.id]] },
        { greenS: 25, groups: [[side.id, out.id]] },
      ],
      3,
      2,
    );
    return {
      city,
      feeds: [
        { ...approach, name: 'major', road: major.id, to: out.id },
        { ...approach, name: 'minor', road: minor.id, to: out.id },
      ],
      gates: {
        bottleneck: { road: out.id, atM: 100 },
        downstream: { road: out.id, atM: 900 },
        major: { road: major.id, atM: 'exit', feed: 'major' },
        minor: { road: minor.id, atM: 'exit', feed: 'minor' },
      },
      queue: [
        { road: major.id, fromM: 1100, toM: 1290 },
        { road: minor.id, fromM: 1100, toM: 1290 },
      ],
      free: [{ road: out.id, fromM: 600, toM: 1200 }],
    };
  },
  probe: () => ({
    measures: ({ flow }) => ({ major: flow.major!, minor: flow.minor! }),
  }),
}));
