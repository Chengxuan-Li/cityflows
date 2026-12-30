// How many lanes a street has. Overture's tiles carry no lane counts, so the app's importer would give
// each street its class's default; this table says more where a segment's one-way rule or width does.
//
// The counts come from the OSM ways of the repository's extracts (fixtures/osm) that carry `lanes`. A
// comment ends with how many of the ways that a row decides have the row's count.
import { accessAt, isLink, rulesAt, type Props, type Scoped } from './facts';

/** Lanes a direction, or one lane that both directions of a two-way street use in turn, which the
 * importer draws without a centre line. */
type LaneCount = number | 'shared';

interface LaneRow {
  /** Overture's classes; every class the importer gives lanes, where nothing is said. */
  classes?: readonly string[];
  link?: true;
  oneWay?: boolean;
  /** The carriageway is mapped, and narrower than this, metres. */
  belowM?: number;
  lanes: LaneCount;
}

const minor = ['residential', 'unclassified', 'living_street', 'service'];
const middling = ['primary', 'secondary', 'tertiary'];

/** The first row that fits a segment decides. */
const rows: readonly LaneRow[] = [
  // One lane for both directions (34 of 35).
  { classes: minor, oneWay: false, belowM: 6.5, lanes: 'shared' },
  // Narrower than two lanes of 2.5 m, the narrowest the importer reads (40 of 40).
  { classes: [...middling, ...minor], oneWay: true, belowM: 5, lanes: 1 },
  // Link roads (227 of 341).
  { link: true, lanes: 1 },
  // A carriageway of a motorway (60 of 124) or of a trunk road (56 of 128); an undivided trunk road
  // has two each way, as the importer has it.
  { classes: ['motorway', 'trunk'], lanes: 2 },
  // One-way, or half of a divided street: primary 376 of 812, secondary 271 of 697, tertiary 315 of 535.
  { classes: middling, oneWay: true, lanes: 2 },
  // Not divided: one each way (primary 112 of 191, secondary 199 of 304, tertiary 165 of 256).
  { classes: middling, oneWay: false, lanes: 1 },
  // Minor streets: one-way 377 of 549, two-way 565 of 696.
  { classes: minor, lanes: 1 },
];

interface Width extends Scoped {
  value?: number;
}
const drivable = new Set(['motorway', 'trunk', ...middling, ...minor]);

/** The lanes the importer gives a street with no `lanes` tag, both directions together
 * (`roadSpecs`, src/importers/osm/roads.ts). */
const importerTotal = (kind: string, link: boolean, oneWay: boolean) =>
  (!link && (kind === 'motorway' || kind === 'trunk') ? 2 : 1) * (oneWay ? 1 : 2);

/** The OSM tags to add for the lanes of a street at a place along it (`at`, 0 to 1). None where the
 * importer comes to the same count by itself: a written count would stop it from narrowing a guessed
 * street to the room it has (`fitGuessedWidths`, src/importers/osm/corridors.ts). */
export function laneTags(props: Props, at?: number): { lanes?: string } {
  const kind = String(props.class ?? '');
  const { subclass } = props;
  if (props.subtype !== 'road' || !drivable.has(kind)) return {};
  if (kind === 'service' && (subclass === 'driveway' || subclass === 'parking_aisle')) return {};
  const link = isLink(props, at);
  const oneWay =
    // The importer takes a motorway for one-way where nothing says so.
    (kind === 'motorway' && !link) || accessAt(props, at).oneway !== undefined;
  const widthM = rulesAt<Width>(props.width_rules, at)[0]?.value;
  const { lanes } = rows.find(
    (row) =>
      (!row.classes || row.classes.includes(kind)) &&
      (row.link ?? false) === link &&
      (row.oneWay === undefined || row.oneWay === oneWay) &&
      (row.belowM === undefined || (!!widthM && widthM < row.belowM)),
  )!;
  const total = lanes === 'shared' ? 1 : lanes * (oneWay ? 1 : 2);
  return total === importerTotal(kind, link, oneWay) ? {} : { lanes: String(total) };
}
