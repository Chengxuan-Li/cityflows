import {
  allocateId,
  type City,
  type DrivingSide,
  type Line,
  type OperationsPlan,
  type Service,
  type TransitMode,
  type TransitStopSpec,
  type VehicleType,
} from '../schema';
import { generated } from './build-city';
import { grid5x5 } from './grid5x5';

/** A grid city with a tram track beside it and an operations plan: a bus line there and back on a
 * binding path, a bus line round a block on routed ways, and a tram line. Synthetic figures. */
export function transitTown(drivingSide: DrivingSide = 'right') {
  const city: City & { transit: OperationsPlan } = {
    ...grid5x5(),
    transit: { stops: {}, lines: {}, vehicleTypes: {}, depots: {}, source: 'generated' },
  };
  city.name = 'Transit town';
  city.drivingSide = drivingSide;
  if (drivingSide === 'left')
    for (const road of Object.values(city.roads)) road.lateralOffsetM *= -1;
  const plan = city.transit;

  /** The road between two grid corners. */
  const road = (ax: number, ay: number, bx: number, by: number) => {
    const at = (id: string, x: number, y: number) =>
      city.nodes[id]!.pos.x === 120 * x && city.nodes[id]!.pos.y === 120 * y;
    return Object.values(city.roads).find((r) => at(r.from, ax, ay) && at(r.to, bx, by))!;
  };
  const addStop = (
    name: string,
    at: TransitStopSpec['at'],
    bay: TransitStopSpec['bay'] = { kind: 'lane' },
  ) => {
    const id = allocateId(city, 'sp');
    plan.stops[id] = { id, name, at, bay, provenance: generated };
    return id;
  };
  const busStop = (name: string, on: { id: string }, bay?: TransitStopSpec['bay']) =>
    addStop(name, { kind: 'road', roadId: on.id, lane: 0, positionM: 60 }, bay);
  const addType = (mode: TransitMode, figures: Pick<VehicleType, 'lengthM' | 'places'>) => {
    const id = allocateId(city, 'vt');
    plan.vehicleTypes[id] = {
      id,
      mode,
      ...figures,
      widthM: 2.5,
      maxSpeedMps: 50 / 3.6,
      accelMps2: 1,
      brakeMps2: 1.2,
      doors: 3,
      seats: 30,
      boardSPerPerson: 2,
      alightSPerPerson: 1,
      provenance: generated,
    };
    return id;
  };
  const addLine = (line: Omit<Line, 'id' | 'provenance'>) => {
    const id = allocateId(city, 'ln');
    plan.lines[id] = { id, ...line, provenance: generated };
    return id;
  };
  const every = (headwayS: number, fromH: number, toH: number): Service => ({
    kind: 'headway',
    windows: [{ fromS: fromH * 3600, toS: toH * 3600, headwayS }],
  });

  const bus = addType('bus', { lengthM: 12, places: 70 });
  const tram = addType('tram', { lengthM: 36, places: 210 });

  const east = [0, 1, 2, 3].map((x) => road(x, 3, x + 1, 3));
  const west = [4, 3, 2, 1].map((x) => road(x, 3, x - 1, 3));
  const yard = allocateId(city, 'dp');
  const homes = Object.values(city.places).find((place) => place.kind === 'residential')!;
  plan.depots[yard] = {
    id: yard,
    at: { placeId: homes.id },
    capacity: null,
    provenance: generated,
  };
  const [a, b, c] = [
    busStop('West Street', east[0]!),
    busStop('Middle Street', east[1]!, { kind: 'layby', lengthM: 30 }),
    busStop('East Street', east[3]!),
  ];
  const [d, e, f] = [
    busStop('East Street', west[0]!),
    busStop('Middle Street', west[2]!),
    busStop('West Street', west[3]!),
  ];
  const cross = addLine({
    name: '1',
    mode: 'bus',
    color: '#0072b2',
    vehicleType: bus,
    depot: yard,
    patterns: [
      {
        id: allocateId(city, 'pt'),
        stops: [
          { stop: a, timingPoint: true },
          { stop: b, minDwellS: 20 },
          { stop: c, minDwellS: 20 },
        ],
        path: { kind: 'roads', roads: east.map(({ id }) => id) },
        service: every(600, 6, 25.5),
        turn: { kind: 'loop' },
        layoverS: 120,
      },
      {
        id: allocateId(city, 'pt'),
        stops: [{ stop: d }, { stop: e, minDwellS: 20 }, { stop: f, minDwellS: 20 }],
        path: { kind: 'roads', roads: west.map(({ id }) => id) },
        service: every(600, 6, 25.5),
        turn: { kind: 'loop' },
        layoverS: 120,
      },
    ],
  });

  const g = busStop('North Street', road(0, 0, 0, 1));
  const h = busStop('Cross Street', road(0, 1, 1, 1));
  const i = busStop('Park Street', road(1, 1, 1, 0));
  const ring = addLine({
    name: '2',
    mode: 'bus',
    color: '#d55e00',
    vehicleType: bus,
    patterns: [
      {
        id: allocateId(city, 'pt'),
        stops: [g, h, i, g].map((stop) => ({ stop, minDwellS: 15 })),
        service: { kind: 'trips', departS: [7, 7.25, 7.5, 24.5].map((hour) => hour * 3600) },
        turn: { kind: 'sameStop' },
      },
    ],
  });

  const railNodes = [0, 1, 2, 3].map(() => allocateId(city, 'rn'));
  const tracks = [0, 1, 2].map(() => allocateId(city, 'rt'));
  const at = (k: number) => ({ x: k * 160, y: -60 });
  const tramStops = [0, 2].map((k) => ({
    id: allocateId(city, 'ts'),
    name: k ? 'Tram East' : 'Tram West',
    lines: ['T'],
    layer: 0,
    tracks: [tracks[k]!],
    halts: [{ track: tracks[k]!, pos: { x: at(k).x + 80, y: -60 } }],
    platform: null,
    osmIds: [],
  }));
  city.rail = {
    nodes: Object.fromEntries(
      railNodes.map((id, k) => [id, { id, pos: at(k), kind: 'plain' as const, layer: 0 }]),
    ),
    tracks: Object.fromEntries(
      tracks.map((id, k) => [
        id,
        {
          id,
          from: railNodes[k]!,
          to: railNodes[k + 1]!,
          line: [at(k), at(k + 1)],
          kind: 'tram' as const,
          layer: 0,
        },
      ]),
    ),
    platforms: {},
    tramStops: Object.fromEntries(tramStops.map((stop) => [stop.id, stop])),
  };
  const [j, k] = tramStops.map((stop) => addStop(stop.name, { kind: 'tramStop', id: stop.id }));
  const tramLine = addLine({
    name: 'T',
    mode: 'tram',
    vehicleType: tram,
    patterns: [
      [j!, k!],
      [k!, j!],
    ].map((stops) => ({
      id: allocateId(city, 'pt'),
      stops: stops.map((stop) => ({ stop, minDwellS: 25 })),
      path: { kind: 'rail' as const },
      service: every(900, 6, 24),
      turn: { kind: 'sameStop' as const },
    })),
  });
  return { city, lines: { cross, ring, tram: tramLine } };
}
