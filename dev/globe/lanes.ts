// Prototype (not for main): how many lanes a street has. Overture's tiles carry no lane counts, so
// the app's importer would give each street its class's default; this table says more where a
// segment's one-way rule or width does. It is data: a sheet (sheets.ts) sets a row's count for a
// scope. No DOM, no three.js.
//
// The counts come from the OSM ways of the repository's extracts (fixtures/osm, fixtures/reference)
// that carry `lanes`. A reason ends with how many of the ways its row decides have the row's count,
// each way counted once. A row leaves the importer's default only where it has 20 ways or more.
import { hashText } from '../../src/geo/seed';
import { holdsAt, jsonOf, type Props, type Scoped } from './overture';
import type { Region, Why } from './sheets';

/** Lanes a direction, or one lane that both directions of a two-way street use in turn, which the
 * importer draws without a centre line. */
export type LaneCount = number | 'shared';

interface LaneRow {
  rule: string;
  /** Overture's classes; every class the importer gives lanes, where nothing is said. */
  classes?: readonly string[];
  link?: true;
  oneWay?: boolean;
  /** The carriageway is mapped, and narrower than this, metres. */
  belowM?: number;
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
    reason: 'a minor two-way street mapped narrower than 6.5 m: one lane for both (34 of 35)',
  },
  {
    rule: 'lanes.one-way.narrow',
    classes: ['primary', 'secondary', 'tertiary', ...minor],
    oneWay: true,
    belowM: 5,
    lanes: 1,
    reason:
      'mapped narrower than two lanes of 2.5 m, the narrowest the importer reads: one lane (40 of 40)',
  },
  {
    rule: 'lanes.link',
    link: true,
    lanes: 1,
    reason: 'a link road: one lane a direction (227 of 341)',
  },
  {
    rule: 'lanes.motorway',
    classes: ['motorway'],
    lanes: 2,
    reason: 'one carriageway of a motorway: two lanes (60 of 124)',
  },
  {
    rule: 'lanes.trunk.one-way',
    classes: ['trunk'],
    oneWay: true,
    lanes: 2,
    reason: 'one carriageway of a trunk road: two lanes (56 of 128)',
  },
  {
    rule: 'lanes.trunk.two-way',
    classes: ['trunk'],
    oneWay: false,
    lanes: 2,
    reason: 'a trunk road mapped as one line: two lanes each way, as the importer has it (0 of 17)',
  },
  {
    rule: 'lanes.primary.one-way',
    classes: ['primary'],
    oneWay: true,
    lanes: 2,
    reason: 'a one-way primary street, or half of a divided one: two lanes (376 of 812)',
  },
  {
    rule: 'lanes.primary.two-way',
    classes: ['primary'],
    oneWay: false,
    lanes: 1,
    reason: 'a primary road that is not divided: one lane each way (112 of 191)',
  },
  {
    rule: 'lanes.secondary.one-way',
    classes: ['secondary'],
    oneWay: true,
    lanes: 2,
    reason: 'a one-way secondary street, or half of a divided one: two lanes (271 of 697)',
  },
  {
    rule: 'lanes.secondary.two-way',
    classes: ['secondary'],
    oneWay: false,
    lanes: 1,
    reason: 'a secondary road that is not divided: one lane each way (199 of 304)',
  },
  {
    rule: 'lanes.tertiary.one-way',
    classes: ['tertiary'],
    oneWay: true,
    lanes: 2,
    reason: 'a one-way tertiary street, or half of a divided one: two lanes (315 of 535)',
  },
  {
    rule: 'lanes.tertiary.two-way',
    classes: ['tertiary'],
    oneWay: false,
    lanes: 1,
    reason: 'a tertiary road: one lane each way (165 of 256)',
  },
  {
    rule: 'lanes.residential.one-way',
    classes: ['residential'],
    oneWay: true,
    lanes: 1,
    reason: 'a one-way residential street: one lane (305 of 546)',
  },
  {
    rule: 'lanes.minor.one-way',
    classes: minor,
    oneWay: true,
    lanes: 1,
    reason: 'another one-way minor street: one lane (377 of 549)',
  },
  {
    rule: 'lanes.minor.two-way',
    classes: minor,
    oneWay: false,
    lanes: 1,
    reason: 'a minor street: one lane each way (565 of 696)',
  },
] as const satisfies readonly LaneRow[];

/** Names the table: it changes when a row does. The world's rows are in no sheet, so `sheetKey`
 * (sheets.ts) does not cover them: it is in the key of what is built from them (stored.ts). */
export const lanesVersion = hashText(JSON.stringify(laneRows)).toString(16).padStart(8, '0');

export type LaneRule = (typeof laneRows)[number]['rule'];
/** What a sheet can set: a row's count. A row it leaves out keeps the table's. */
export type LaneSheet = Record<LaneRule, LaneCount>;

/** The part of a scope that is read here. */
export interface LaneScope {
  sheet: Partial<LaneSheet>;
  from: Readonly<Partial<Record<LaneRule, string>>>;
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
  /** What there is to know of the street to say which count other sheets give it; none where the map
   * states one. */
  street?: Pick<LaneStreet, 'rule' | 'oneWay' | 'lanes'>;
}

/** A street of a near detail, or a part of one with a row of its own. The row is chosen by facts alone, so
 * from this and the sheets follows its count (`lanesAt`, sheets.ts). */
export interface LaneStreet {
  /** As a building's (`refOf`, overture.ts). Many streets of the map can have one. */
  ref: string;
  class: string;
  /** Longitude and latitude of its middle, which says whether it is in a region. */
  at: [lon: number, lat: number];
  oneWay: boolean;
  rule: LaneRule;
  /** Those it was drawn with, both directions together. One of a two-way street is shared. */
  lanes: number;
}

interface Rule extends Scoped {
  when?: { heading?: string; mode?: string[]; recognized?: string[]; using?: string[] };
}
interface Access extends Rule {
  access_type?: string;
}
interface Width extends Rule {
  value?: number;
}
interface Flags extends Rule {
  values?: string[];
}

/** A property's rules that hold at a place along the segment. */
const rulesAt = <T extends Rule>(value: unknown, at: number | undefined) =>
  jsonOf<T[]>(value, []).filter((rule) => holdsAt(rule, at));

const linkable = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary']);
const drivable = new Set([...linkable, ...minor]);
const mappedKeys = ['lanes', 'lanes:forward', 'lanes:backward'];
/** The most the importer reads. */
const mostLanes = 32;
const isCount = (n: number) => Number.isInteger(n) && n >= 1 && n <= mostLanes;

const tableCounts = new Map<string, LaneCount>(laneRows.map(({ rule, lanes }) => [rule, lanes]));
/** Whether a rule of a sheet is one for lanes. */
export const isLaneRule = (rule: string): rule is LaneRule => tableCounts.has(rule);

/** Both directions together. */
const totalOf = (lanes: LaneCount, oneWay: boolean) =>
  lanes === 'shared' ? 1 : lanes * (oneWay ? 1 : 2);
/** The count of a row for a street: `set`, what a sheet has for it, or the table's where it has none or one
 * that the importer would not read, which is passed over as a mapped one is. */
export function countOf(rule: LaneRule, set: LaneCount | undefined, oneWay: boolean) {
  const holds =
    set !== undefined && (set === 'shared' || isCount(set)) && isCount(totalOf(set, oneWay));
  const count = holds ? set : tableCounts.get(rule)!;
  return { count, holds, lanes: totalOf(count, oneWay) };
}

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
    return isCount(n) ? [[key, String(n)]] : [];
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

  const row = (laneRows as readonly (LaneRow & { rule: LaneRule })[]).find(
    (r) =>
      (!r.classes || r.classes.includes(kind)) &&
      // A link is not a street of its class: only its own row is for it.
      (r.link ?? false) === link &&
      (r.oneWay === undefined || r.oneWay === oneWay) &&
      (r.belowM === undefined || (!!widthM && widthM < r.belowM)),
  )!;
  const { rule } = row;
  const { count, holds, lanes } = countOf(rule, scope.sheet[rule], oneWay);
  return {
    tags: lanes === importerTotal(kind, link, oneWay) ? {} : { lanes: String(lanes) },
    street: { rule, oneWay, lanes },
    why: {
      value: String(count),
      source: 'rule',
      rule,
      scope: (holds && scope.from[rule]) || 'world',
      reason: holds ? `a sheet sets it, where the table says: ${row.reason}` : row.reason,
    },
  };
}

/** A region as an example of a sheet's own counts, from the mapped one-way streets of Punggol:
 * residential, 21 ways of 2 lanes, 14 of 3 and 5 of 4; secondary, 7 of 2, 50 of 3 and 38 of more.
 * Sengkang's, which are other ways, say the same: 45 of 64 have 2, and 20 of 33 have 3. */
export const singapore: Region = {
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
  },
};
