// Prototype (not for main): how many lanes a street has. Overture's tiles carry no lane counts, so
// the app's importer would give each street its class's default; this table says more where a
// segment's one-way rule, width, speed limit or subclass does. It is data: a sheet (sheets.ts) sets
// a row's count for a scope. No DOM, no three.js.
//
// The counts were read from the OSM ways of the repository's extracts (fixtures/osm,
// fixtures/reference) that carry `lanes`, joined by way id to the segments of the 2026-12-16
// tiles; "6 of 8" in a reason counts such segments.
import type { Props } from './overture';
import type { Region, Scope, Why } from './sheets';

/** Lanes a direction, or one lane that both directions of a two-way street use in turn, which the
 * importer draws without a centre line. */
export type LaneCount = number | 'shared';

interface LaneRow {
  rule: string;
  /** Overture's classes; every class the importer gives lanes, where nothing is said. */
  classes?: readonly string[];
  link?: true;
  subclass?: string;
  oneWay?: boolean;
  /** The carriageway is mapped, and narrower than this, metres. */
  belowM?: number;
  /** The speed limit is mapped, and at least this, km/h. */
  fromKph?: number;
  lanes: LaneCount;
  reason: string;
}

const minor = ['residential', 'unclassified', 'living_street', 'service'];

/** The rows, the first that fits a segment decides. */
export const laneRows = [
  {
    rule: 'lanes.minor.narrow',
    classes: minor,
    oneWay: false,
    belowM: 6.5,
    lanes: 'shared',
    reason: 'a minor two-way street mapped narrower than 6.5 m: one lane for both (31 of 32)',
  },
  {
    rule: 'lanes.one-way.narrow',
    oneWay: true,
    belowM: 5,
    lanes: 1,
    reason: 'mapped narrower than two lanes of 2.5 m, the narrowest the importer reads',
  },
  {
    rule: 'lanes.link',
    link: true,
    lanes: 1,
    reason: 'a link road: one lane (157 of 199)',
  },
  {
    rule: 'lanes.living-street.two-way',
    classes: ['living_street'],
    oneWay: false,
    lanes: 'shared',
    reason: 'a living street has no centre line (6 of 8)',
  },
  {
    rule: 'lanes.alley.two-way',
    classes: ['service'],
    subclass: 'alley',
    oneWay: false,
    lanes: 'shared',
    reason: 'an alley has room for one lane (3 of 3)',
  },
  {
    rule: 'lanes.motorway',
    classes: ['motorway'],
    lanes: 2,
    reason: 'one carriageway of a motorway: two lanes',
  },
  {
    rule: 'lanes.trunk.one-way',
    classes: ['trunk'],
    oneWay: true,
    lanes: 2,
    reason: 'one carriageway of a trunk road: two lanes',
  },
  {
    rule: 'lanes.trunk.two-way',
    classes: ['trunk'],
    oneWay: false,
    lanes: 1,
    reason: 'a trunk road mapped as one line is not divided: one lane each way (5 of 6)',
  },
  {
    rule: 'lanes.primary.one-way',
    classes: ['primary'],
    oneWay: true,
    lanes: 2,
    reason: 'a one-way primary street, or half of a divided one: two lanes',
  },
  {
    rule: 'lanes.primary.two-way',
    classes: ['primary'],
    oneWay: false,
    lanes: 1,
    reason: 'a primary road that is not divided: one lane each way',
  },
  {
    rule: 'lanes.secondary.one-way',
    classes: ['secondary'],
    oneWay: true,
    lanes: 2,
    reason: 'a one-way secondary street, or half of a divided one: two lanes',
  },
  {
    rule: 'lanes.secondary.two-way',
    classes: ['secondary'],
    oneWay: false,
    lanes: 1,
    reason: 'a secondary road that is not divided: one lane each way',
  },
  {
    rule: 'lanes.tertiary.one-way.fast',
    classes: ['tertiary'],
    oneWay: true,
    fromKph: 40,
    lanes: 2,
    reason: 'a one-way tertiary street with a limit of 40 km/h or more: two lanes',
  },
  {
    rule: 'lanes.tertiary.one-way',
    classes: ['tertiary'],
    oneWay: true,
    lanes: 1,
    reason: 'a one-way tertiary street, slow or with no mapped limit: one lane',
  },
  {
    rule: 'lanes.tertiary.two-way',
    classes: ['tertiary'],
    oneWay: false,
    lanes: 1,
    reason: 'a tertiary road: one lane each way',
  },
  {
    rule: 'lanes.residential.one-way',
    classes: ['residential'],
    oneWay: true,
    lanes: 1,
    reason: 'a one-way residential street: one lane',
  },
  {
    rule: 'lanes.minor.one-way',
    classes: minor,
    oneWay: true,
    lanes: 1,
    reason: 'a one-way minor street: one lane',
  },
  {
    rule: 'lanes.minor.two-way',
    classes: minor,
    oneWay: false,
    lanes: 1,
    reason: 'a minor street: one lane each way',
  },
] as const satisfies readonly LaneRow[];

export type LaneRule = (typeof laneRows)[number]['rule'];
/** What a sheet can set: a row's count. A row it leaves out keeps the table's. */
export type LaneSheet = Record<LaneRule, LaneCount>;

/** The part of a scope that is read here. `scopeAt` (sheets.ts) copies every rule of a region's
 * sheet by its name, these too, though its `Sheet` does not list them yet. */
export interface LaneScope {
  sheet: Partial<Scope['sheet'] & LaneSheet>;
  from: Readonly<Record<string, string>>;
}

export interface LaneWhy extends Pick<Why, 'value' | 'scope'> {
  source: 'mapped' | 'rule';
  rule?: LaneRule;
  reason: string;
}

export interface Lanes {
  /** The OSM tags to add. Empty where the importer comes to the same count by itself: a written
   * count would stop it from narrowing a guessed street to the room it has (`fitGuessedWidths`,
   * src/importers/osm/corridors.ts). */
  tags: Record<string, string>;
  why: LaneWhy;
}

interface Rule {
  between?: [number, number];
  when?: { heading?: string; mode?: string[]; recognized?: string[]; using?: string[] };
}
interface Access extends Rule {
  access_type?: string;
}
interface Speed extends Rule {
  max_speed?: { value?: number; unit?: string };
}
interface Width extends Rule {
  value?: number;
}
interface Flags extends Rule {
  values?: string[];
}

/** A property's rules that hold at a place along the segment, read as osm.ts reads them: `at`
 * undefined, those that cover most of it. */
function rulesAt<T extends Rule>(value: unknown, at: number | undefined): T[] {
  if (typeof value !== 'string') return [];
  let rules: T[];
  try {
    rules = JSON.parse(value) as T[];
  } catch {
    return [];
  }
  return rules.filter(({ between }) => {
    if (!between) return true;
    const [a, b] = between;
    return at === undefined ? b - a >= 0.5 : at >= a - 1e-6 && at <= b + 1e-6;
  });
}

const linkable = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary']);
const drivable = new Set([...linkable, ...minor]);
const mappedKeys = ['lanes', 'lanes:forward', 'lanes:backward'];
const mostLanes = 32;

/** The lanes the importer gives a street with no `lanes` tag, both directions together
 * (`roadSpecs`, src/importers/osm/roads.ts). */
const importerTotal = (kind: string, link: boolean, oneWay: boolean) =>
  (!link && (kind === 'motorway' || kind === 'trunk') ? 2 : 1) * (oneWay ? 1 : 2);

/** The lanes of a street at a place along it (`at`, 0 to 1), as OSM tags, and what decided them.
 * Undefined for what the importer gives no lanes: paths, rails, driveways, parking aisles. */
export function lanesOf(props: Props, scope: LaneScope, at?: number): Lanes | undefined {
  const kind = String(props.class ?? '');
  const { subclass } = props;
  if (props.subtype !== 'road' || !drivable.has(kind)) return undefined;
  if (kind === 'service' && (subclass === 'driveway' || subclass === 'parking_aisle'))
    return undefined;

  const mapped = mappedKeys.flatMap((key): [string, string][] => {
    const n = Number(props[key]);
    return Number.isInteger(n) && n >= 1 && n <= mostLanes ? [[key, String(n)]] : [];
  });
  if (mapped.length) {
    const value = mapped.map(([key, n]) => (key === 'lanes' ? n : `${key} ${n}`)).join(', ');
    return {
      tags: Object.fromEntries(mapped),
      why: { value, source: 'mapped', reason: 'the tile states the count' },
    };
  }

  const link =
    linkable.has(kind) &&
    (subclass === 'link' ||
      rulesAt<Flags>(props.road_flags, at).some(({ values }) => values?.includes('is_link')));
  const oneWay =
    // The importer takes a motorway for one-way where nothing says so.
    (kind === 'motorway' && !link) ||
    rulesAt<Access>(props.access_restrictions, at).some(
      ({ access_type, when }) =>
        access_type === 'denied' && when?.heading && !when.mode && !when.using && !when.recognized,
    );
  const widthM = rulesAt<Width>(props.width_rules, at)[0]?.value;
  const speed = rulesAt<Speed>(props.speed_limits, at).find(
    ({ when, max_speed }) => !when && max_speed?.value,
  )?.max_speed;
  const kph = speed?.value && speed.value * (speed.unit === 'mph' ? 1.609344 : 1);

  const row = (laneRows as readonly (LaneRow & { rule: LaneRule })[]).find(
    (r) =>
      (!r.classes || r.classes.includes(kind)) &&
      // A link is not a street of its class: only its own row and the narrow one are for it.
      (r.link ? link : !link || !r.classes) &&
      (r.subclass === undefined || r.subclass === subclass) &&
      (r.oneWay === undefined || r.oneWay === oneWay) &&
      (r.belowM === undefined || (!!widthM && widthM < r.belowM)) &&
      (r.fromKph === undefined || (!!kph && kph >= r.fromKph)),
  )!;
  const lanes = scope.sheet[row.rule] ?? row.lanes;
  const total = lanes === 'shared' ? 1 : lanes * (oneWay ? 1 : 2);
  return {
    tags: total === importerTotal(kind, link, oneWay) ? {} : { lanes: String(total) },
    why: {
      value: String(lanes),
      source: 'rule',
      rule: row.rule,
      scope: scope.from[row.rule] ?? 'world',
      reason: row.reason,
    },
  };
}

/** A region as an example of a sheet's own counts. The counts come from the mapped ones of Punggol
 * (one-way streets: residential 2 or 3 lanes, never 1; secondary mostly 3 or 4; tertiary mostly
 * 3) and fit those of Sengkang, whose ways are others, better than the world's do. */
export const singapore: Omit<Region, 'sheet'> & { sheet: Partial<LaneSheet> } = {
  name: 'Singapore (rough)',
  // Drawn by hand: a rough outline of the main island, not a boundary.
  polygon: [
    [103.6, 1.19],
    [103.615, 1.32],
    [103.66, 1.4],
    [103.71, 1.452],
    [103.76, 1.449],
    [103.8, 1.47],
    [103.835, 1.47],
    [103.88, 1.43],
    [103.95, 1.425],
    [104.04, 1.37],
    [104.05, 1.3],
    [103.85, 1.2],
  ],
  sheet: {
    'lanes.residential.one-way': 2,
    'lanes.secondary.one-way': 3,
    'lanes.tertiary.one-way.fast': 3,
  },
};
