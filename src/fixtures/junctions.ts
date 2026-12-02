import { buildCity } from './build-city';

/** Irregular multi-lane junctions, laid out separately for inspection at marking zoom. */
export function junctions(seed = 1) {
  const { city, node, street, road } = buildCity('Junction geometry', seed);
  const layouts = [
    { x: 0, y: 0, angles: [0, 155, 205] },
    { x: 550, y: 0, angles: [15, 85, 195, 265] },
    { x: 1100, y: 0, angles: [0, 65, 145, 220, 285] },
  ];
  for (const { x, y, angles } of layouts) {
    const center = node(x, y);
    for (const degrees of angles) {
      const angle = (degrees * Math.PI) / 180;
      street(center, node(x + 180 * Math.cos(angle), y + 180 * Math.sin(angle)), 2);
    }
  }
  const westT = node(0, 550);
  const eastT = node(75, 550);
  street(westT, eastT, 2);
  street(node(-180, 550), westT, 2);
  street(westT, node(0, 730), 2);
  street(eastT, node(255, 550), 2);
  street(node(75, 370), eastT, 2);
  const merge = node(550, 550);
  road(node(370, 550), merge, { lanes: 2, roadClass: 'motorway' });
  road(merge, node(730, 550), { lanes: 2, roadClass: 'motorway' });
  const slip = road(node(370, 600), merge, {
    lanes: 2,
    roadClass: 'ramp',
    via: [{ x: 530, y: 550 }],
  });
  slip.lateralOffsetM = 7;
  return city;
}

/** TASK-471: a node of six streets, two pairs 15 degrees apart, whose ends overlap past the 10 m
 * setback cap (Boston n:541's kind). `left` mirrors it for left-hand traffic; `short` ends the
 * 195 degree street `short` metres out at a node of three arms; `lanes` per direction; the other
 * streets are `reach` metres long, and the pairs `apart` degrees; `signal` puts a signal at the
 * centre, a phase an arm. */
export function sixArms({
  left = false,
  short = 0,
  lanes = 1,
  reach = 120,
  apart = 15,
  signal = false,
} = {}) {
  const { city, node, street, signal: signalise } = buildCity('Six arms', 1);
  const flip = left ? -1 : 1;
  const center = node(0, 0);
  const at = (degrees: number, r: number) => {
    const a = (degrees * Math.PI) / 180;
    return node(r * Math.cos(a), flip * r * Math.sin(a));
  };
  const arms: ReturnType<typeof street>[] = [];
  for (const degrees of [0, apart, 100, 180, 180 + apart, 280]) {
    if (degrees === 180 + apart && short) {
      const far = at(degrees, short);
      arms.push(street(center, far, lanes));
      street(far, at(150, short + 80), lanes);
      street(far, at(220, short + 80), lanes);
    } else arms.push(street(center, at(degrees, reach), lanes));
  }
  if (signal)
    signalise(
      center,
      arms.map(([out, back]) => [back, out]),
    );
  if (left) {
    city.drivingSide = 'left';
    for (const road of Object.values(city.roads)) road.lateralOffsetM *= -1;
  }
  return city;
}

/** TASK-471 (review 2026-12-02): a node of streets `reach` metres long at `angles` degrees, with
 * `lanes` per direction on each. */
export function fan(angles: number[], lanes: number[], reach = 120) {
  const { city, node, street } = buildCity('Fan', 1);
  const center = node(0, 0);
  angles.forEach((degrees, i) => {
    const a = (degrees * Math.PI) / 180;
    street(center, node(reach * Math.cos(a), reach * Math.sin(a)), lanes[i]);
  });
  return city;
}
