import { allocateId, type City, type DrivingSide, type OperationsPlan } from '../schema';
import { generated } from './build-city';
import { town } from './town';

/** The town with bus stops on both sides of its outer arterials, every fourth block, and no lines.
 * Its signals are for right-hand traffic: on the left it has none. */
export function busTown(drivingSide: DrivingSide = 'right') {
  const city: City & { transit: OperationsPlan } = {
    ...town(),
    transit: { stops: {}, lines: {}, vehicleTypes: {}, depots: {}, source: 'imported' },
  };
  city.drivingSide = drivingSide;
  if (drivingSide === 'left') {
    for (const road of Object.values(city.roads)) road.lateralOffsetM *= -1;
    for (const node of Object.values(city.nodes))
      if (node.signal)
        Object.assign(node, { control: 'uncontrolled', signal: null, turnRules: [] });
  }
  for (const road of Object.values(city.roads)) {
    if (road.roadClass !== 'primary') continue;
    const [a, b] = [city.nodes[road.from]!.pos, city.nodes[road.to]!.pos];
    const [line, along] = a.y === b.y ? [a.y, a.x + b.x] : [a.x, a.y + b.y];
    if ((line !== 400 && line !== 1200) || along % 800 !== 300) continue;
    const id = allocateId(city, 'sp');
    city.transit.stops[id] = {
      id,
      name: `${a.y === b.y ? 'East' : 'South'} ${(a.x + b.x) / 2} ${(a.y + b.y) / 2}`,
      at: {
        kind: 'road',
        roadId: road.id,
        lane: drivingSide === 'right' ? road.lanes.length - 1 : 0,
        positionM: 45,
      },
      bay: { kind: 'lane' },
      provenance: generated,
    };
  }
  return city;
}
