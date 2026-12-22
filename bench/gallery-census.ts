import type { Box, GallerySample } from './gallery-samples';

// The condition gallery's census of OSM tags (bench/gallery.ts census): what the pilot area holds,
// by key=value, for the keys that decide what is drawn, and whether the app's import and the tile
// builders draw each value. Pure: the Overpass replies, the app's query text and the importer
// probe (gallery-probe.ts) come in as data.

export type OsmType = 'node' | 'way' | 'relation';
export type Tags = Record<string, string>;

/** The keys counted by value. */
export const CENSUS_KEYS = [
  'landuse',
  'natural',
  'leisure',
  'man_made',
  'power',
  'waterway',
  'aeroway',
  'railway',
  'amenity',
  'building',
  'barrier',
  'historic',
  'tourism',
  'highway',
  'golf',
  'area:highway',
] as const;
/** The tags the census reads: the counted keys and the ones that refine them. */
export const CENSUS_COLUMNS = [
  ...CENSUS_KEYS,
  'generator:source',
  'plant:source',
  'area',
  'tunnel',
  'bridge',
  'layer',
  'type',
  'meadow',
  'orchard',
  'location',
] as const;
/** The `highway` values counted: areas and features that are not a road's line. Roads themselves
 * are counted only by their structures (`tunnel`, `bridge`, `layer`). */
export const SPECIAL_HIGHWAY = [
  'services',
  'rest_area',
  'platform',
  'bus_stop',
  'elevator',
  'street_lamp',
  'construction',
  'proposed',
  'raceway',
  'busway',
  'bus_guideway',
  'corridor',
  'escape',
  'emergency_bay',
  'via_ferrata',
];
/** How many building values the census keeps; the rest are summed in one row. */
export const BUILDING_TOP = 30;
/** Features this far round a sample (m) are listed as near it. */
export const NEAR_M = 2000;

/** The pieces a box is cut into, `cols` by `rows`, west to east, south to north. */
export function censusPieces([w, s, e, n]: Box, cols: number, rows: number): Box[] {
  const pieces: Box[] = [];
  const round = (v: number) => Math.round(v * 1e6) / 1e6;
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < cols; i++)
      pieces.push([
        round(w + ((e - w) * i) / cols),
        round(s + ((n - s) * j) / rows),
        round(w + ((e - w) * (i + 1)) / cols),
        round(s + ((n - s) * (j + 1)) / rows),
      ]);
  return pieces;
}

/** A box's four quarters, for a piece too large for one request. */
export const quarters = (box: Box) => censusPieces(box, 2, 2);

/**
 * A way created shortly before the census date (version 1, 2026-12-14T09:39:33Z). Some public
 * Overpass instances serve a database months old, and a dated query there answers with that old
 * state without a word; a reply that lacks this way is from such an instance. (XML replies carry
 * `osm_base`, the database's time; CSV replies do not.)
 */
export const FRESHNESS_WITNESS = 1594255621;

/** The census request for one piece, as tab-separated values (type, id, centre, the columns),
 * tags and centres only, closed by a `census_end` row so that a cut-off reply is caught; its id
 * is that of the freshness witness, 0 where the database lacks it. */
export function censusQuery([w, s, e, n]: Box, date: string): string {
  const b = `(${s},${w},${n},${e})`;
  const columns = CENSUS_COLUMNS.map((c) => `"${c}"`).join(',');
  const selected = [
    ...['landuse', 'natural', 'leisure', 'man_made', 'power', 'waterway', 'aeroway', 'railway'].map(
      (k) => `nwr[${k}]${b};`,
    ),
    `way[amenity]${b};rel[amenity]${b};`,
    ...['barrier', 'historic', 'tourism', 'golf'].map((k) => `nwr[${k}]${b};`),
    `nwr[highway~"^(${SPECIAL_HIGHWAY.join('|')})$"]${b};`,
    `way[highway][area=yes]${b};rel[highway]${b};way["area:highway"]${b};`,
    `way[highway][tunnel]${b};way[highway][bridge]${b};way[highway][layer]${b};`,
  ].join('');
  return (
    `[out:csv(::type,::id,::lat,::lon,${columns};false;"\\t")][timeout:900][maxsize:2000000000]` +
    `[date:"${date}"];(${selected});out tags center;` +
    `(way[building]${b};rel[building]${b};node[building]${b};);out tags;` +
    `way(id:${FRESHNESS_WITNESS});make census_end ::id=sum(id());out;`
  );
}

export interface CensusRow {
  type: OsmType;
  id: number;
  lon?: number;
  lat?: number;
  tags: Tags;
}

/** The rows of a census reply; throws when its closing row is missing (a cut-off reply) or lacks
 * the freshness witness (a stale database). */
export const parseCensus = (text: string) => parseRows(text, CENSUS_COLUMNS);

/** The rows of a tab-separated reply with `columns` after type, id and centre, closed by the
 * `census_end` row (see `censusQuery`). */
export function parseRows(text: string, columns: readonly string[]): CensusRow[] {
  const lines = text.split('\n').filter((l) => l.length);
  const end = lines.at(-1)?.split('\t');
  if (end?.[0] !== 'census_end')
    throw new Error(`Census reply incomplete: ${JSON.stringify(text.slice(-300))}`);
  if (end.length !== 4 + columns.length)
    throw new Error('Census reply with other columns (an older census)');
  if (end[1] !== String(FRESHNESS_WITNESS))
    throw new Error('Census reply from a stale database: the freshness witness is missing');
  return lines.slice(0, -1).map((line) => {
    const cells = line.split('\t');
    const type = cells[0] as OsmType;
    if (type !== 'node' && type !== 'way' && type !== 'relation')
      throw new Error(`Census row of type ${type}: ${line.slice(0, 200)}`);
    const tags: Tags = {};
    columns.forEach((column, i) => {
      const value = cells[4 + i];
      if (value) tags[column] = value;
    });
    const row: CensusRow = { type, id: Number(cells[1]), tags };
    if (cells[2] && cells[3]) {
      row.lat = Number(cells[2]);
      row.lon = Number(cells[3]);
    }
    return row;
  });
}

// --- The app's Overpass query, read as filters ---------------------------------------------

/**
 * The app's query (`buildQuery`) read at `date`, with the same content. Two changes: the date
 * and a longer server timeout in the settings, and every equality filter `[k=v]` written as the
 * anchored regular expression `[k~"^v$"]`, which matches the same elements. With a date, Overpass
 * looks an equality filter up in its global tag index (way_tags_global), and for
 * `[highway=service][service=parking_aisle]` that ran out of its 2 GB on every public instance on
 * 2026-12-21, even for a 1 km box; a regular expression is evaluated on the box's elements.
 */
export function datedQuery(query: string, date: string): string {
  const head = '[out:xml][timeout:60];';
  if (!query.startsWith(head)) throw new Error(`The app's query no longer starts with ${head}`);
  const body = query
    .slice(head.length)
    .replace(
      /\[("?[\w:-]+"?)=([\w:-]+)\]/g,
      (_, key: string, value: string) => `[${key}~"^${value}$"]`,
    );
  return `[out:xml][timeout:900][date:"${date}"];${body}`;
}

type Filter =
  | { key: string; op: 'has' | 'none' }
  | { key: string; op: 'eq' | 'ne'; value: string }
  | { key: string; op: 're' | 'nre'; re: RegExp };
export interface Statement {
  types: OsmType[];
  filters: Filter[];
}

/** The tag statements of an Overpass query (`way[k=v][k2~"re"](bbox)` and the like). Statements
 * on other sets (`way(bn.x)`, `rel(bw.x)`) are left out: they fetch no tagged feature of their own. */
export function queryStatements(query: string): Statement[] {
  const statements: Statement[] = [];
  for (const [, type, body] of query.matchAll(/\b(node|way|rel|nwr)((?:\[[^\]]+\])+)\(/g)) {
    const types: OsmType[] =
      type === 'nwr'
        ? ['node', 'way', 'relation']
        : [type === 'rel' ? 'relation' : (type as OsmType)];
    const filters = [...body!.matchAll(/\[([^\]]+)\]/g)].map(([, f]): Filter => {
      // `[!key]`: the key absent (query v17's ground solar, `[!building]`).
      const absent = /^!"?([^"!=~]+)"?$/.exec(f!);
      if (absent) return { key: absent[1]!, op: 'none' };
      const m = /^"?([^"!=~]+)"?(?:(!?)([=~])"?(.*?)"?)?$/.exec(f!);
      if (!m) throw new Error(`Unread Overpass filter [${f}]`);
      const [, key, not, op, value] = m;
      if (!op) return { key: key!, op: 'has' };
      if (op === '=') return { key: key!, op: not ? 'ne' : 'eq', value: value! };
      return { key: key!, op: not ? 'nre' : 're', re: new RegExp(value!) };
    });
    statements.push({ types, filters });
  }
  return statements;
}

const passes = (f: Filter, tags: Tags) => {
  const v = tags[f.key];
  switch (f.op) {
    case 'has':
      return v !== undefined;
    case 'none':
      return v === undefined;
    case 'eq':
      return v === f.value;
    case 'ne':
      return v !== f.value;
    case 're':
      return v !== undefined && f.re.test(v);
    case 'nre':
      return v === undefined || !f.re.test(v);
  }
};

/** Whether one of the statements fetches an element of this type with these tags. */
export const fetchedBy = (statements: Statement[], type: OsmType, tags: Tags) =>
  statements.some((s) => s.types.includes(type) && s.filters.every((f) => passes(f, tags)));

// --- Counting ---------------------------------------------------------------------------------

export interface CensusEntry {
  label: string;
  key: string;
  /** The tags that stand for the entry when it is classified. */
  tags: Tags;
  /** A tunnel, bridge or layer on a way of `key`; `fetched` says whether the way itself is. */
  structure?: { prop: 'tunnel' | 'bridge' | 'layer'; value: string; fetched: boolean };
  node: number;
  way: number;
  relation: number;
}
export const total = (e: Pick<CensusEntry, 'node' | 'way' | 'relation'>) =>
  e.node + e.way + e.relation;

/** The kinds the Wetterau sample is picked for. */
export type WetterauKind = 'turbine' | 'solar' | 'field' | 'orchard';
/** A solar park is a solar plant, or a solar generator mapped as an area, on the ground: not on a
 * roof (`location`) and not a building's outline. Roof panels are mapped either way too. */
export function wetterauKind(type: OsmType, tags: Tags): WetterauKind | undefined {
  if (tags.power === 'generator' && tags['generator:source'] === 'wind') return 'turbine';
  const onGround = !/roof/.test(tags.location ?? '') && !tags.building;
  if (
    onGround &&
    ((tags.power === 'plant' && tags['plant:source'] === 'solar') ||
      (type !== 'node' && tags.power === 'generator' && tags['generator:source'] === 'solar'))
  )
    return 'solar';
  if (tags.landuse === 'farmland') return 'field';
  if (tags.landuse === 'orchard' || tags.meadow === 'meadow_orchard') return 'orchard';
}

/** The columns the Wetterau request reads. */
export const WETTERAU_COLUMNS = [
  'power',
  'generator:source',
  'plant:source',
  'location',
  'building',
  'landuse',
  'meadow',
] as const;

/** The request for the Wetterau kinds within a box (power generators and plants, fields,
 * orchards, orchard meadows), as `censusQuery`: centres, a closing row with the witness. */
export function wetterauQuery([w, s, e, n]: Box, date: string): string {
  const b = `(${s},${w},${n},${e})`;
  const columns = WETTERAU_COLUMNS.map((c) => `"${c}"`).join(',');
  return (
    `[out:csv(::type,::id,::lat,::lon,${columns};false;"\\t")][timeout:900][date:"${date}"];` +
    `(nwr[power~"^(generator|plant)$"]${b};nwr[landuse~"^(farmland|orchard)$"]${b};` +
    `nwr[meadow~"^meadow_orchard$"]${b};);out tags center;` +
    `way(id:${FRESHNESS_WITNESS});make census_end ::id=sum(id());out;`
  );
}

/** The Wetterau points of a reply to `wetterauQuery`. */
export const wetterauPoints = (text: string) =>
  parseRows(text, WETTERAU_COLUMNS).flatMap((row) => {
    const kind = wetterauKind(row.type, row.tags);
    return kind && row.lon !== undefined && row.lat !== undefined
      ? [{ kind, lon: row.lon, lat: row.lat }]
      : [];
  });

export class Census {
  readonly entries = new Map<string, CensusEntry>();
  /** Per sample, the count of each entry with its centre inside the box, and within `NEAR_M`. */
  readonly bySample = new Map<string, Map<string, { inside: number; near: number }>>();
  private readonly seen = {
    node: new Set<number>(),
    way: new Set<number>(),
    relation: new Set<number>(),
  };
  private readonly near: { id: string; box: Box; grown: Box }[];
  private readonly statements: Statement[];

  constructor(statements: Statement[], samples: Pick<GallerySample, 'id' | 'box'>[] = []) {
    this.statements = statements;
    this.near = samples.map(({ id, box }) => {
      const dy = NEAR_M / 111_195,
        dx = dy / Math.cos((((box[1] + box[3]) / 2) * Math.PI) / 180);
      return { id, box, grown: [box[0] - dx, box[1] - dy, box[2] + dx, box[3] + dy] };
    });
    for (const { id } of samples) this.bySample.set(id, new Map());
  }

  /** Counts a row once (pieces overlap where a feature crosses their edge). */
  add(row: CensusRow) {
    if (this.seen[row.type].has(row.id)) return;
    this.seen[row.type].add(row.id);
    const labels = this.labels(row);
    for (const entry of labels) {
      const known = this.entries.get(entry.label);
      if (known) known[row.type]++;
      else this.entries.set(entry.label, { ...entry, node: 0, way: 0, relation: 0, [row.type]: 1 });
    }
    if (row.lon === undefined || row.lat === undefined) return;
    for (const { id, box, grown } of this.near) {
      if (!within(grown, row.lon, row.lat)) continue;
      const inside = within(box, row.lon, row.lat);
      const counts = this.bySample.get(id)!;
      for (const { label } of labels) {
        const c = counts.get(label) ?? { inside: 0, near: 0 };
        if (inside) c.inside++;
        else c.near++;
        counts.set(label, c);
      }
    }
  }

  private labels(row: CensusRow): Omit<CensusEntry, 'node' | 'way' | 'relation'>[] {
    const t = row.tags;
    const out: Omit<CensusEntry, 'node' | 'way' | 'relation'>[] = [];
    const plain = (key: string, value: string, extra: Tags = {}, suffix = '') =>
      out.push({ label: `${key}=${value}${suffix}`, key, tags: { [key]: value, ...extra } });
    for (const key of CENSUS_KEYS) {
      const value = t[key];
      if (value === undefined) continue;
      if (key === 'amenity' && row.type === 'node') continue;
      if (key === 'highway') {
        const area = row.type === 'relation' || (row.type === 'way' && t.area === 'yes');
        if (area) plain(key, value, { area: 'yes' }, ' area=yes');
        else if (SPECIAL_HIGHWAY.includes(value)) plain(key, value);
        continue;
      }
      plain(key, value);
      if (key === 'power' && value === 'generator' && t['generator:source'])
        plain(
          key,
          value,
          { 'generator:source': t['generator:source'] },
          ` generator:source=${t['generator:source']}`,
        );
      if (key === 'power' && value === 'plant' && t['plant:source'])
        plain(
          key,
          value,
          { 'plant:source': t['plant:source'] },
          ` plant:source=${t['plant:source']}`,
        );
    }
    // Structures, on ways only: a road's (and its layer), a track's, a waterway's.
    if (row.type === 'way') {
      const base = (['highway', 'railway', 'waterway'] as const).find((k) => t[k] !== undefined);
      if (base)
        for (const prop of ['tunnel', 'bridge', 'layer'] as const) {
          const value = t[prop];
          if (value === undefined || value === 'no' || (prop === 'layer' && base !== 'highway'))
            continue;
          const fetched = fetchedBy(this.statements, 'way', { [base]: t[base]! });
          out.push({
            label: `${base}+${prop}=${value}${fetched ? '' : ' (way not fetched)'}`,
            key: base,
            tags: { [base]: t[base]!, [prop]: value },
            structure: { prop, value, fetched },
          });
        }
    }
    return out;
  }
}

const within = ([w, s, e, n]: Box, lon: number, lat: number) =>
  lon >= w && lon <= e && lat >= s && lat <= n;

// --- Classification ---------------------------------------------------------------------------

export type Status = 'drawn' | 'dropped' | 'unknown';
export interface Verdict {
  status: Status;
  how: string;
}
/** What the importer probe made of a stand-in element: per shape, the context features' kinds
 * (`area green:orchard (own look)`), empty when none. */
export type ProbeShapes = Partial<Record<'area' | 'line' | 'point', string[]>>;

/**
 * What the probe cannot see, read from the importers: values read outside the context features (or
 * beside them), and how they are drawn. A rule applies to the entry's `key` and one of its
 * `values` ('*': any), and to elements of `types` (all when absent); with `area`, only to
 * `area=yes` entries. It applies when a statement fetches the element by the entry's tags, or:
 * - `onFetchedWays`: a node that arrives as a node of a fetched way (Overpass `>>`) and is read
 *   there, though no statement fetches it by its own tags;
 * - `fetchedWith`: tags such elements nearly always carry beside the entry's, by which the query
 *   fetches them (the census does not read every tag).
 * `fallback` rules apply only when the probe made nothing of the value.
 */
const handled: {
  key: string;
  values: string[] | '*';
  status: Status;
  how: string;
  types?: OsmType[];
  area?: true;
  onFetchedWays?: true;
  fetchedWith?: Tags;
  fallback?: true;
}[] = [
  {
    key: 'aeroway',
    values: [
      'aerodrome',
      'runway',
      'taxiway',
      'taxilane',
      'apron',
      'helipad',
      'turn_pad',
      'terminal',
      'hangar',
      'threshold',
      'stopway',
      'parking_position',
      'gate',
      'holding_position',
      'windsock',
      'navigationaid',
      'jet_bridge',
    ],
    status: 'drawn',
    how: 'the airside (importers/osm/airport.ts), drawn by the transit layer`s airport tiles',
  },
  {
    key: 'aeroway',
    values: '*',
    status: 'dropped',
    how: 'fetched (nwr[aeroway]), but airport.ts reads no such value',
    fallback: true,
  },
  {
    key: 'railway',
    values: ['rail', 'light_rail', 'subway', 'narrow_gauge', 'tram'],
    status: 'drawn',
    how: 'track (importers/osm/rail.ts), drawn by the transit layer',
  },
  {
    key: 'railway',
    values: [
      'switch',
      'buffer_stop',
      'stop',
      'level_crossing',
      'tram_level_crossing',
      'crossing',
      'signal',
    ],
    status: 'drawn',
    how: 'a rail node of a fetched track (rail.ts), drawn with the track',
    types: ['node'],
    onFetchedWays: true,
  },
  {
    key: 'railway',
    values: ['tram_stop'],
    status: 'drawn',
    how: 'a tram stop on a fetched track (tram-stops.ts), drawn by the transit layer',
    types: ['node'],
    onFetchedWays: true,
  },
  {
    key: 'railway',
    values: ['platform', 'station'],
    status: 'drawn',
    how: 'stations and platforms (rail.ts, tram-stops.ts), drawn by the transit layer',
  },
  {
    key: 'highway',
    values: ['bus_stop', 'platform'],
    status: 'drawn',
    how: 'a bus stop (bus-stops.ts), drawn by the street layer; fetched with public_transport=platform',
    fetchedWith: { public_transport: 'platform' },
  },
  {
    key: 'highway',
    values: ['elevator'],
    status: 'drawn',
    how: 'an elevator on a fetched walkway (context point elevator), drawn in the near tiles',
    types: ['node'],
    onFetchedWays: true,
  },
  {
    key: 'highway',
    values: '*',
    area: true,
    status: 'dropped',
    how: 'its outline is read as a road or walkway ring (filter.ts, walk.ts); the area is not drawn',
    fallback: true,
  },
  {
    key: 'historic',
    values: ['city_gate'],
    status: 'drawn',
    how: 'a gate arch over the road it stands on (context line city_gate), in the near tiles',
    types: ['node'],
  },
  {
    key: 'historic',
    values: ['city_gate'],
    status: 'dropped',
    how: 'fetched, but read only on nodes (context.ts gateArches); an outline is drawn only by its own building tag, counted under building=',
    types: ['way', 'relation'],
    fallback: true,
  },
  {
    key: 'amenity',
    values: ['parking'],
    status: 'drawn',
    how: 'a parking lot (importers/osm/lots.ts), drawn by the ground-near layer`s lots',
  },
  {
    key: 'golf',
    values: '*',
    status: 'dropped',
    how: 'fetched (way[golf]), but only the land cover golf values and water hazards are read',
    fallback: true,
  },
  {
    key: 'power',
    values: ['catenary_mast'],
    status: 'drawn',
    how: 'catenary masts (rail.ts), drawn by the transit layer',
  },
];

const shapesOf = (type: OsmType): ('area' | 'line' | 'point')[] =>
  type === 'node' ? ['point'] : type === 'way' ? ['area', 'line'] : ['area'];

/** The verdict for the elements of one type of an entry. */
export function verdictFor(
  entry: CensusEntry,
  type: OsmType,
  statements: Statement[],
  probe: ProbeShapes | undefined,
): Verdict {
  if (entry.structure) return structureVerdict(entry.key, entry.structure);
  const value = entry.tags[entry.key]!;
  const fetchTags = type === 'relation' ? { ...entry.tags, type: 'multipolygon' } : entry.tags;
  const fetched = fetchedBy(statements, type, fetchTags);
  const rule = (fallback: boolean) =>
    handled.find(
      (h) =>
        h.key === entry.key &&
        (h.values === '*' || h.values.includes(value)) &&
        (!h.types || h.types.includes(type)) &&
        (!h.area || entry.tags.area === 'yes') &&
        !h.fallback === !fallback &&
        (fetched ||
          (h.onFetchedWays && type === 'node') ||
          (h.fetchedWith && fetchedBy(statements, type, { ...fetchTags, ...h.fetchedWith }))),
    );
  const hand = rule(false);
  if (hand) return { status: hand.status, how: hand.how };
  if (!fetched)
    return {
      status: 'dropped',
      how:
        type === 'node'
          ? 'not in the app`s query (a node of a fetched way at most, whose tag no importer reads)'
          : 'not in the app`s query (src/importers/overpass.ts)',
    };
  const made = shapesOf(type).flatMap((shape) => probe?.[shape] ?? []);
  if (made.length) return { status: 'drawn', how: `context ${[...new Set(made)].join(', ')}` };
  const last = rule(true);
  if (last) return { status: last.status, how: last.how };
  return {
    status: 'unknown',
    how: 'fetched, but the probe import made no context feature of it and no other importer is known to read it',
  };
}

function structureVerdict(
  key: string,
  { prop, value, fetched }: NonNullable<CensusEntry['structure']>,
): Verdict {
  if (!fetched) return { status: 'dropped', how: 'the way itself is not in the app`s query' };
  if (key === 'waterway')
    return prop === 'tunnel'
      ? { status: 'dropped', how: 'a covered waterway is not open water (context.ts lineClass)' }
      : { status: 'dropped', how: 'the bridge tag is ignored: the waterway is drawn flat' };
  if (prop === 'layer')
    return /^-?\d+$/.test(value)
      ? { status: 'drawn', how: 'the road`s level (roads.ts osmLayer)' }
      : { status: 'unknown', how: 'not an integer: the import warns and ignores it' };
  if (prop === 'bridge')
    return {
      status: 'drawn',
      how: `a ${key === 'highway' ? 'road' : 'track'} on a deck (roads.ts isBridge, rail.ts), with piers`,
    };
  if (value === 'building_passage')
    return { status: 'drawn', how: 'at ground level under a building (roads.ts)' };
  return {
    status: 'drawn',
    how: `a ${key === 'highway' ? 'road' : 'track'} below ground, its portals and mouths (render3d/tunnels.ts)`,
  };
}

export interface ClassifiedEntry {
  label: string;
  total: number;
  node: number;
  way: number;
  relation: number;
  status: Status;
  how: string;
  byType: Partial<Record<OsmType, Status>>;
}

/** An entry's verdict: that of its most common element type, each type's status beside it. */
export function classify(
  entry: CensusEntry,
  statements: Statement[],
  probe: ProbeShapes | undefined,
): ClassifiedEntry {
  const types = (['node', 'way', 'relation'] as const).filter((t) => entry[t] > 0);
  const verdicts = types.map((t) => verdictFor(entry, t, statements, probe));
  const main = types.reduce((a, t, i) => (entry[t] > entry[types[a]!] ? i : a), 0);
  return {
    label: entry.label,
    total: total(entry),
    node: entry.node,
    way: entry.way,
    relation: entry.relation,
    status: verdicts[main]!.status,
    how: verdicts[main]!.how,
    byType: Object.fromEntries(types.map((t, i) => [t, verdicts[i]!.status])),
  };
}

/** The entries in the census's order: building values past the top `BUILDING_TOP` summed in one
 * row, then dropped first, unknown next, drawn last, each by count. */
export function ordered(entries: ClassifiedEntry[]): ClassifiedEntry[] {
  const buildings = entries
    .filter((e) => e.label.startsWith('building='))
    .sort((a, b) => b.total - a.total);
  const rest = buildings.slice(BUILDING_TOP);
  const kept = entries.filter((e) => !e.label.startsWith('building=') || !rest.includes(e));
  if (rest.length)
    kept.push({
      label: `building=(${rest.length} other values)`,
      total: rest.reduce((s, e) => s + e.total, 0),
      node: rest.reduce((s, e) => s + e.node, 0),
      way: rest.reduce((s, e) => s + e.way, 0),
      relation: rest.reduce((s, e) => s + e.relation, 0),
      status: 'drawn',
      how: 'buildings (context area building)',
      byType: {},
    });
  const rank: Record<Status, number> = { dropped: 0, unknown: 1, drawn: 2 };
  return kept.sort(
    (a, b) =>
      rank[a.status] - rank[b.status] || b.total - a.total || a.label.localeCompare(b.label),
  );
}

/** The census as a readable table. */
export function censusTable(entries: ClassifiedEntry[]): string {
  const rows = entries.map((e) => {
    const mixed = new Set(Object.values(e.byType)).size > 1;
    const types = mixed
      ? ` [${Object.entries(e.byType)
          .map(([t, s]) => `${t[0]} ${s}`)
          .join(', ')}]`
      : '';
    return [
      e.status,
      e.label,
      String(e.total),
      String(e.node),
      String(e.way),
      String(e.relation),
      e.how + types,
    ];
  });
  const head = ['status', 'key=value', 'total', 'nodes', 'ways', 'rels', 'how'];
  const widths = head.map((h, i) =>
    Math.min(60, Math.max(h.length, ...rows.map((r) => r[i]!.length))),
  );
  const line = (r: string[]) =>
    r
      .map((c, i) =>
        i === r.length - 1 ? c : i >= 2 && i <= 5 ? c.padStart(widths[i]!) : c.padEnd(widths[i]!),
      )
      .join('  ');
  return [line(head), ...rows.map(line)].join('\n') + '\n';
}

// --- The Wetterau square ----------------------------------------------------------------------

/** Whether a point lies inside the shape the segments outline (even-odd: holes count). */
export function insideSegments(
  segments: [number, number, number, number][],
  lon: number,
  lat: number,
): boolean {
  let inside = false;
  for (const [x1, y1, x2, y2] of segments)
    if (y1 > lat !== y2 > lat && lon < ((x2 - x1) * (lat - y1)) / (y2 - y1) + x1) inside = !inside;
  return inside;
}

export interface SquareScore {
  box: Box;
  counts: Record<WetterauKind, number>;
  /** How many of the four kinds it holds. */
  kinds: number;
  score: number;
}

/**
 * The `sizeM` squares (on a `stepM` lattice over `within`) holding at least two of the kinds,
 * best first: those holding more kinds first, then by the sum of log(1 + count) of the kinds, so a
 * square with some of each beats one with many of one. `accept` keeps a square by its centre.
 */
export function bestSquares(
  points: { kind: WetterauKind; lon: number; lat: number }[],
  [w, s, e, n]: Box,
  accept: (lon: number, lat: number) => boolean,
  sizeM = 2000,
  stepM = 250,
): SquareScore[] {
  const dLat = sizeM / 111_195;
  const dLon = dLat / Math.cos((((s + n) / 2) * Math.PI) / 180);
  const sLat = (dLat * stepM) / sizeM,
    sLon = (dLon * stepM) / sizeM;
  const cols = Math.ceil((e - w) / sLon),
    rows = Math.ceil((n - s) / sLat);
  // Counts per lattice cell, then each square sums its cells.
  const per = sizeM / stepM;
  const kinds: WetterauKind[] = ['turbine', 'solar', 'field', 'orchard'];
  const grid = new Map<WetterauKind, Uint32Array>(
    kinds.map((k) => [k, new Uint32Array(cols * rows)]),
  );
  for (const p of points) {
    const i = Math.floor((p.lon - w) / sLon),
      j = Math.floor((p.lat - s) / sLat);
    if (i >= 0 && j >= 0 && i < cols && j < rows) grid.get(p.kind)![j * cols + i]!++;
  }
  const out: SquareScore[] = [];
  for (let j = 0; j + per <= rows; j++)
    for (let i = 0; i + per <= cols; i++) {
      const box: Box = [w + i * sLon, s + j * sLat, w + i * sLon + dLon, s + j * sLat + dLat];
      if (!accept((box[0] + box[2]) / 2, (box[1] + box[3]) / 2)) continue;
      const counts = Object.fromEntries(
        kinds.map((k) => {
          let sum = 0;
          const g = grid.get(k)!;
          for (let b = j; b < j + per; b++)
            for (let a = i; a < i + per; a++) sum += g[b * cols + a]!;
          return [k, sum];
        }),
      ) as Record<WetterauKind, number>;
      const held = kinds.filter((k) => counts[k]).length;
      if (held < 2) continue;
      const score = kinds.reduce((sum, k) => sum + Math.log1p(counts[k]), 0);
      out.push({ box, counts, kinds: held, score });
    }
  return out.sort((a, b) => b.kinds - a.kinds || b.score - a.score);
}
