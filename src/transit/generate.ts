import { compile, type CompiledCity } from '../network';
import {
  allocateId,
  type City,
  type Line,
  type Pattern,
  type Scenario,
  type TransitPatch,
  type VehicleType,
} from '../schema';
import { blockDefaults } from './blocks';
import {
  busLineCityInput,
  generateBusLines,
  planStops,
  type BusLinePlan,
  type MappedRoute,
} from './lines';

// TASK-453: bus lines for a city's plan. Only what is generated is replaced: an element's
// provenance decides, not the plan's `source`.

/** A 12 m bus with the size of `sim/params.ts` and the top speed lines are laid out for; its other
 * figures are assumed, and `inferred` says so. */
const bus: Omit<VehicleType, 'id'> = {
  mode: 'bus',
  lengthM: 12,
  widthM: 2.55,
  maxSpeedMps: 50 / 3.6,
  accelMps2: 1,
  brakeMps2: 1.2,
  doors: 3,
  seats: 30,
  places: 70,
  boardSPerPerson: 2,
  alightSPerPerson: 1,
  provenance: {
    source: 'generated',
    inferred: [
      'accelMps2',
      'brakeMps2',
      'doors',
      'seats',
      'places',
      'boardSPerPerson',
      'alightSPerPerson',
    ],
  },
};

/** When people travel where no place has hours of its own: a scenario's defaults. */
const defaultDemand: Pick<Scenario['demand'], 'workStart' | 'workDuration'> = {
  workStart: { meanS: 8 * 3600, sdS: 1800 },
  workDuration: { meanS: 9 * 3600, sdS: 3600 },
};

export interface GenerateOptions {
  /** The city compiled, if the caller has it. */
  compiled?: CompiledCity;
  demand?: Pick<Scenario['demand'], 'workStart' | 'workDuration'>;
  /** `busLineCityInput`; absent: not counted. */
  passengersPerMovement?: number;
  /** Bus routes of the file the city comes from (`readBusRoutes`). Their lines are the map's, so a
   * later generation keeps them, and `setTransit` does not take them: for builders of cities. */
  routes?: MappedRoute[];
}

export interface GeneratedLines extends Omit<BusLinePlan, 'lines'> {
  /** With `nextId`, what `setTransit` applies: the generated bus lines and their vehicle type. Empty
   * if nothing changes: a line that comes out as it is keeps its ids. */
  transit: TransitPatch;
  nextId: number;
  /** Why there is no line. */
  reason: 'no_usable_stops' | 'no_line_possible' | null;
}

/** Lines that are the same but for ids and provenance. */
const content = (line: Omit<Line, 'id' | 'patterns'> & { patterns: object[] }) =>
  JSON.stringify(line, (key, value: unknown) => {
    if (key === 'id' || key === 'provenance') return undefined;
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)));
  });

/** Bus lines over the stops of the city's plan in the place of those generated before. */
export function generate(city: City, seed: number, options: GenerateOptions = {}): GeneratedLines {
  let { compiled } = options;
  if (!compiled) {
    const result = compile(city);
    if (!result.ok) throw new Error('Bus lines need a city that compiles');
    compiled = result.compiled;
  }
  const { transit: plan } = city;
  const old = new Map<string, Line>();
  const kept: Line[] = [];
  for (const line of Object.values(plan?.lines ?? {}))
    if (line.mode === 'bus' && line.provenance?.source === 'generated') old.set(line.id, line);
    else kept.push(line);

  const { stops, places } = planStops(city, compiled);
  const ways = compiled.transit;
  const { lines, ...figures } = generateBusLines({
    compiled,
    stops,
    places,
    ...busLineCityInput(city, options.demand ?? defaultDemand, options.passengersPerMovement),
    seed,
    routes: options.routes,
    kept: kept
      .filter(({ mode }) => mode === 'bus')
      .map((line) => ({
        name: line.name,
        stops: line.patterns.flatMap((pattern) => pattern.stops.map(({ stop }) => stop)),
        roads: line.patterns.flatMap(({ id }) =>
          (ways!.patterns[ways!.index.pattern.get(id) ?? -1]?.legs ?? []).flatMap((leg) =>
            leg.roads.map((road) => compiled.roads[road]!.id),
          ),
        ),
      })),
  });

  const counter = { nextId: city.nextId };
  const transit: TransitPatch = { set: {}, remove: {} };
  const types = Object.values(plan?.vehicleTypes ?? {}).filter(({ mode }) => mode === 'bus');
  let vehicleType = types[0]?.id;
  if (lines.length && vehicleType === undefined) {
    vehicleType = allocateId(counter, 'vt');
    transit.set.vehicleTypes = { [vehicleType]: { id: vehicleType, ...bus } };
  }
  const before = new Map([...old.values()].map((line) => [content(line), line.id]));
  for (const { name, color, patterns, route } of lines) {
    const given = {
      name,
      mode: 'bus' as const,
      color,
      patterns: patterns.map(({ stops, path, service, turn }): Omit<Pattern, 'id'> => ({
        stops,
        path,
        service,
        turn,
        layoverS: blockDefaults.layoverS,
      })),
      vehicleType: vehicleType!,
    };
    const same = before.get(content(given));
    if (same !== undefined) {
      old.delete(same);
      continue;
    }
    const id = allocateId(counter, 'ln');
    (transit.set.lines ??= {})[id] = {
      id,
      ...given,
      patterns: given.patterns.map((pattern) => ({ id: allocateId(counter, 'pt'), ...pattern })),
      provenance: route ? { source: 'osm', osmIds: route.osmIds } : { source: 'generated' },
    };
  }
  if (old.size) transit.remove.lines = [...old.keys()];
  const disruptions = plan?.disruptions?.filter((d) => !('line' in d && old.has(d.line)));
  if (disruptions && disruptions.length < plan!.disruptions!.length)
    transit.disruptions = disruptions.length ? disruptions : null;
  const used = new Set(kept.map((line) => line.vehicleType));
  const unused = types.filter(
    ({ id, provenance }) =>
      !used.has(id) && !(lines.length && id === vehicleType) && provenance?.source === 'generated',
  );
  if (unused.length) transit.remove.vehicleTypes = unused.map(({ id }) => id);

  return {
    ...figures,
    transit,
    nextId: counter.nextId,
    reason: lines.length ? null : stops.length ? 'no_line_possible' : 'no_usable_stops',
  };
}
