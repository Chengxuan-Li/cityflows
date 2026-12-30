// Prototype (not for main): what each thing in a summary (near-summary.ts) is that goes as JSON: of an airport,
// of its network, of the plots of a site, and of the land. The makers take each value for what the app's types
// say that it is. They reckon with a list of one number as with that number, and make a list of as many things
// as an object says that it is long, but no limit (near-limits.ts) sees a number in there. So a value of any
// other type than its name has here is a fault of the form, whoever wrote the summary.
//
// The compiler holds this to the app's types: a field too few is an error of its, one of another type, or one
// that may be missing and is not said to. A name that is not here is let pass, since no maker knows it: what the
// app may leave in a city beside its types is not to cost a tile its houses.
import type { Vec2 } from '../../src/geo/vec2';
import type { AirsideGraph } from '../../src/network/airside';
import type { AllotmentLayout } from '../../src/render/allotments';
import type { ContextArea, ContextFeature, ContextLine, ContextPoint } from '../../src/schema/city';
import {
  airsideEdgeKinds,
  airsideSurfaceKinds,
  standKinds,
  type Airport,
} from '../../src/schema/airport';
import { aircraftCodes } from '../../src/schema/aircraft';

/** Says where a value is of another type than `T`: by the names from it on, which are none where it is the value
 * itself. Nothing where it is of the type. */
export interface Is<T> {
  (value: unknown): string | undefined;
  /** Only for the compiler: one of `T` is neither one of more nor one of less. */
  readonly of?: (value: T) => T;
}
const is =
  <T>(holds: (value: unknown) => boolean): Is<T> =>
  (value) =>
    holds(value) ? undefined : '';
const number = is<number>((value) => typeof value === 'number');
const text = is<string>((value) => typeof value === 'string');
const flag = is<boolean>((value) => typeof value === 'boolean');
const yes = is<true>((value) => value === true);
const oneOf = <T extends string>(...names: readonly T[]) =>
  is<T>((value) => (names as readonly unknown[]).includes(value));
/** What may be missing. JSON has no other word for that. */
const maybe =
  <T>(of: Is<T>): Is<T | undefined> =>
  (value) =>
    value === undefined ? undefined : of(value);
const orNull =
  <T>(of: Is<T>): Is<T | null> =>
  (value) =>
    value === null ? undefined : of(value);
const first = <T>(items: readonly T[], wrong: (item: T) => string | undefined) => {
  for (const item of items) {
    const where = wrong(item);
    if (where !== undefined) return where;
  }
  return undefined;
};
const within = (name: string, where: string | undefined) =>
  where === undefined ? undefined : name + where;
const list =
  <T>(of: Is<T>): Is<T[]> =>
  (value) =>
    Array.isArray(value) ? first(value, (item) => within('[]', of(item))) : '';
const pair =
  <T>(of: Is<T>): Is<[T, T]> =>
  (value) =>
    Array.isArray(value) && value.length === 2 ? list(of)(value) : '';
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
/** Things by names of their own. */
const named =
  <T>(of: Is<T>): Is<Record<string, T>> =>
  (value) =>
    isObject(value) ? first(Object.values(value), (item) => within('{}', of(item))) : '';
/** What is said by the names that are here, of which the value has its own only. */
function record<T extends object>(shape: { [K in keyof T]-?: Is<T[K]> }): Is<T> {
  const fields = Object.entries(shape as Record<string, Is<unknown>>);
  return (value) =>
    isObject(value)
      ? first(fields, ([name, of]) =>
          within(`.${name}`, of(Object.hasOwn(value, name) ? value[name] : undefined)),
        )
      : '';
}

/** What a summary leaves out (near-live.ts `said`, `plotsOf`), and the index of an airport's network, which
 * near-city.ts makes. */
type Unsaid =
  ('provenance' | 'osmId' | 'osmIds' | 'index') | ('paths' | 'beds' | 'crops' | 'terraces');
/** A type as it comes out of JSON. */
export type InJson<T> = T extends Float64Array
  ? number[]
  : T extends readonly unknown[]
    ? { [K in keyof T]: InJson<T[K]> }
    : T extends object
      ? { [K in keyof T as Exclude<K, Unsaid>]: InJson<T[K]> }
      : T;
type Said<T, K extends keyof T> = InJson<NonNullable<T[K]>>;
type Each<T> = T extends readonly (infer I)[] ? I : T extends Record<string, infer V> ? V : never;

const place = record<Vec2>({ x: number, y: number });
const rings = list(list(place));
const code = orNull(oneOf(...aircraftCodes));
const operations = record<Said<Airport, 'runwayOperations'>>({
  configurations: maybe(
    list(record({ id: text, arrivalEnds: list(text), departureEnds: list(text) })),
  ),
  concepts: maybe(list(record({ startS: number, endS: number, configurationId: orNull(text) }))),
  tailwindLimitKt: maybe(number),
});

const runwayEnd = record<Each<Each<Said<Airport, 'runways'>>['ends']>>({
  ...{ designator: text, node: text, pos: place, displacedM: number, heading: number },
  threshold: record({ node: text, pos: place }),
});
export const isAirport = record<InJson<Airport>>({
  ...{ name: orNull(text), iata: maybe(text), icao: maybe(text), boundary: maybe(rings) },
  nodes: named(record({ id: text, pos: place, layer: number })),
  edges: named(
    record<Each<Said<Airport, 'edges'>>>({
      ...{ id: text, from: text, to: text, line: list(place), kind: oneOf(...airsideEdgeKinds) },
      ...{ layer: number, widthM: number, maxCode: code, oneway: maybe(yes) },
      ...{ ref: maybe(text), name: maybe(text), surface: maybe(text) },
      ...{ runway: maybe(text), stand: maybe(text) },
    }),
  ),
  runways: named(
    record<Each<Said<Airport, 'runways'>>>({
      ...{ id: text, ref: text, ends: pair(runwayEnd), edges: list(text) },
      ...{ lengthM: number, widthM: number, surface: maybe(text), maxCode: code, stopways: rings },
    }),
  ),
  holdingPositions: named(
    record<Each<Said<Airport, 'holdingPositions'>>>({
      ...{ id: text, node: text, ref: maybe(text), kind: oneOf('runway', 'intermediate') },
      ...{ runway: orNull(text), side: orNull(oneOf('left', 'right')), toward: orNull(text) },
    }),
  ),
  stands: named(
    record<Each<Said<Airport, 'stands'>>>({
      ...{ id: text, ref: maybe(text), kind: oneOf(...standKinds), pos: place, heading: number },
      ...{ leadIn: list(text), gate: orNull(text), maxCode: code },
    }),
  ),
  gates: named(
    record<Each<Said<Airport, 'gates'>>>({
      ...{ id: text, ref: maybe(text), pos: place, terminal: orNull(text) },
    }),
  ),
  terminals: named(
    record<Each<Said<Airport, 'terminals'>>>({
      ...{ id: text, name: maybe(text), rings, group: number },
    }),
  ),
  jetBridges: maybe(list(record({ line: list(place), stand: orNull(text) }))),
  helipads: named(
    record<Each<Said<Airport, 'helipads'>>>({
      ...{ id: text, pos: place, ring: maybe(list(place)), ref: maybe(text), name: maybe(text) },
    }),
  ),
  surfaces: list(
    record<Each<Said<Airport, 'surfaces'>>>({
      ...{ kind: oneOf(...airsideSurfaceKinds), rings, name: maybe(text) },
      ...{ ref: maybe(text), surface: maybe(text) },
    }),
  ),
  hangars: list(
    record<Each<Said<Airport, 'hangars'>>>({ rings, name: maybe(text), ref: maybe(text) }),
  ),
  windsocks: list(record<Each<Said<Airport, 'windsocks'>>>({ pos: place, lit: maybe(flag) })),
  approachAids: list(
    record<Each<Said<Airport, 'approachAids'>>>({
      ...{ kind: text, pos: place, facing: maybe(number), runway: maybe(text), end: maybe(text) },
    }),
  ),
  turnPads: list(record<Each<Said<Airport, 'turnPads'>>>({ pos: place, node: maybe(text) })),
  roadCrossings: list(
    record({ edge: text, pos: place, roads: list(text), roadOsmIds: list(number) }),
  ),
  runwayOperations: maybe(operations),
});

type InGraph<K extends keyof AirsideGraph> = Each<Said<AirsideGraph, K>>;
const end = record<InGraph<'runways'>['ends'][0]>({
  ...{ designator: text, node: number, threshold: number },
  ...{ stationM: number, thresholdM: number, heading: number },
});
export const isAirside = record<InJson<AirsideGraph>>({
  ...{ name: orNull(text), icao: maybe(text), maxSpanM: number },
  nodes: list(
    record({ idx: number, id: text, pos: place, edges: list(number), runways: list(number) }),
  ),
  edges: list(
    record<InGraph<'edges'>>({
      ...{ idx: number, id: text, from: number, to: number, line: list(place) },
      ...{ cumulative: list(number), lengthM: number, widthM: number, maxCode: number },
      ...{ kind: oneOf(...airsideEdgeKinds), ref: maybe(text), oneway: flag },
      ...{ runway: number, stand: number },
    }),
  ),
  runways: list(
    record<InGraph<'runways'>>({
      ...{ idx: number, id: text, ref: text, ends: pair(end), edges: list(number) },
      ...{ nodes: list(number), stationsM: list(number), line: list(place) },
      ...{ lengthM: number, widthM: number, maxCode: number },
    }),
  ),
  holds: list(
    record<InGraph<'holds'>>({
      ...{ idx: number, id: text, ref: maybe(text), node: number, runway: number, toward: number },
    }),
  ),
  stands: list(
    record<InGraph<'stands'>>({
      ...{ idx: number, id: text, ref: maybe(text), kind: oneOf(...standKinds), pos: place },
      ...{ heading: number, leadIn: list(number), root: number, stop: number, maxCode: number },
      ...{ roadBandsM: list(pair(number)), aheadM: number },
    }),
  ),
  helipads: list(record<InGraph<'helipads'>>({ id: text, ref: maybe(text), pos: place })),
  hangars: list(record({ pos: place, node: number })),
  crossings: list(
    record<InGraph<'crossings'>>({
      ...{ idx: number, edge: number, pos: place, stationM: number },
      stops: list(record({ lane: number, positionM: number })),
    }),
  ),
  runwayOperations: maybe(operations),
});

type InPlot<K extends keyof AllotmentLayout['plots'][number]> = Each<
  AllotmentLayout['plots'][number][K]
>;
const fence = record<InPlot<'fences'>>({
  ...{ from: place, to: place, heightM: number },
  kind: oneOf('perimeter', 'wire', 'wood', 'picket'),
});
const hedge = record({ from: place, to: place, heightM: number, widthM: number });
const shed = record<InPlot<'sheds'>>({
  ...{ kind: oneOf('shed', 'den', 'greenhouse'), pos: place, angle: number, facing: place },
  ...{ widthM: number, depthM: number, wallM: number, roofM: number, porchM: number },
  ...{ roofKind: oneOf('gable', 'mono', 'flat'), pitch: number },
  ...{ walls: number, roof: number, trim: number, door: number },
  openings: list(
    record<InPlot<'sheds'>['openings'][number]>({
      ...{ kind: oneOf('door', 'window'), side: oneOf('front', 'back', 'left', 'right') },
      ...{ alongM: number, widthM: number, heightM: number, sillM: number },
    }),
  ),
});
const prop = record<InPlot<'props'>>({
  kind: oneOf('compost', 'butt', 'bench', 'table', 'trampoline', 'tunnel', 'coldframe'),
  ...{ pos: place, angle: number, widthM: number, depthM: number, colour: number },
});
const planted = {
  ...{ fences: list(fence), hedges: list(hedge) },
  ...{ shrubs: list(place), trees: list(place) },
};
export const isLayout = record<InJson<AllotmentLayout>>({
  ...{ axis: number, ...planted },
  plots: list(
    record({
      ...{ ring: list(place), raised: rings, bushes: list(place), ...planted },
      ...{ props: list(prop), sheds: list(shed) },
    }),
  ),
});

// --- The land -------------------------------------------------------------------------------------

/** Its kinds, and the classes of each that a summary has. There is no building among them: those are the
 * page's own (near-local.ts), and a maker goes up the wall of one by its height. */
const classes = {
  area: { water: 1, green: 1, landuse: 1, parking: 1 },
  line: {
    ...{ rail: 1, tram: 1, monorail: 1, power_line: 1, tree_row: 1, landform: 1 },
    ...{ waterway: 1, weir: 1, dam: 1, lock_gate: 1, city_wall: 1, city_gate: 1 },
  },
  point: {
    ...{ tree: 1, street_lamp: 1, elevator: 1, wind_turbine: 1, structure: 1, landform: 1 },
    ...{ power_tower: 1, power_portal: 1, power_pole: 1 },
    ...{ power_substation: 1, power_transformer: 1 },
  },
} satisfies {
  area: Record<Exclude<ContextArea, 'building'>, 1>;
  line: Record<ContextLine, 1>;
  point: Record<ContextPoint, 1>;
};

type Names<U> = U extends unknown ? keyof U : never;
type Of<U, K> = U extends unknown ? (K extends keyof U ? NonNullable<U[K]> : never) : never;
/** Where it is goes in columns of its own, and only a building has parts: in here they would be corners that
 * nobody counted. */
const elsewhere = ['rings', 'line', 'pos', 'ref', 'parts'] as const;
/** What else only a building has, and which source a value came from: no maker asks that of the land. */
type NotAsked =
  | ('levels' | 'roof' | 'colour' | 'material' | 'minHeightM' | 'architecture')
  | ('sources' | 'others');
type Word = Exclude<
  Names<ContextFeature>,
  'kind' | 'class' | (typeof elsewhere)[number] | NotAsked
>;
/** What is said of the land, each name the same of all its kinds. */
const words = record<{ [K in Word]?: Of<ContextFeature, K> }>({
  ...{ sub: maybe(text), name: maybe(text), cemt: maybe(text), structure: maybe(text) },
  ...{ heightM: maybe(number), widthM: maybe(number), crownM: maybe(number) },
  ...{ diameterM: maybe(number), eleM: maybe(number), maxheightM: maybe(number) },
  ...{ spacingM: maybe(number), layer: maybe(number), voltageKv: maybe(number) },
  ...{ cables: maybe(number), circuits: maybe(number), bundle: maybe(number) },
  ...{ boat: maybe(flag), walkway: maybe(yes), bridge: maybe(yes) },
});
/** What is said of a feature of the land beside where it is. */
export const isAbout: Is<object> = (value) => {
  if (!isObject(value)) return '';
  const { kind, class: of } = value;
  if (typeof kind !== 'string' || !Object.hasOwn(classes, kind)) return '.kind';
  if (typeof of !== 'string' || !Object.hasOwn(classes[kind as keyof typeof classes], of))
    return '.class';
  const other = elsewhere.find((name) => Object.hasOwn(value, name));
  return other === undefined ? words(value) : `.${other}`;
};
