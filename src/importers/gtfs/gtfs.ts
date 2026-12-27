/**
 * TASK-578: what the tiled view needs of a GTFS feed (https://gtfs.org/schedule/reference/): the
 * rail, underground and tram trips of one service day, their calls and categories. The reader takes
 * a file's lines one at a time (bench/a2-trains.ts streams them), so a national feed's stop_times
 * (1.4 GB at gtfs.de) never sits in memory whole.
 */

/** The categories a departure board names, coarsest first by how a train is drawn. */
export const trainCategories = [
  'ICE',
  'IC',
  'EC',
  'NJ',
  'FLX',
  'RE',
  'RB',
  'S',
  'U',
  'Tram',
] as const;
export type TrainCategory = (typeof trainCategories)[number];

/** One CSV record's fields (RFC 4180: quoted fields with commas and doubled quotes). */
export function csvFields(line: string): string[] {
  const out: string[] = [];
  let i = 0;
  const n = line.endsWith('\r') ? line.length - 1 : line.length;
  for (;;) {
    if (line[i] === '"') {
      let value = '';
      i++;
      for (;;) {
        const q = line.indexOf('"', i);
        if (q < 0 || q >= n) throw new Error(`Unclosed quote in CSV: ${line.slice(0, 80)}`);
        value += line.slice(i, q);
        if (line[q + 1] === '"') {
          value += '"';
          i = q + 2;
        } else {
          i = q + 1;
          break;
        }
      }
      out.push(value);
    } else {
      let c = line.indexOf(',', i);
      if (c < 0 || c > n) c = n;
      out.push(line.slice(i, c));
      i = c;
    }
    if (i >= n) break;
    if (line[i] !== ',') throw new Error(`Bad CSV field at ${i}: ${line.slice(0, 80)}`);
    i++;
    if (i === n) {
      out.push('');
      break;
    }
  }
  return out;
}

/** A CSV file's records as objects by its header, one line at a time. */
export function csvReader(onRecord: (r: Record<string, string>) => void) {
  let header: string[] | null = null;
  return (line: string) => {
    if (!line.trim()) return;
    const fields = csvFields(header || line.charCodeAt(0) !== 0xfeff ? line : line.slice(1));
    if (!header) {
      header = fields;
      return;
    }
    const r: Record<string, string> = {};
    for (let i = 0; i < header.length; i++) r[header[i]!] = fields[i] ?? '';
    onRecord(r);
  };
}

/** GTFS time (`HH:MM:SS`, hours past 24 for the service day's night) in seconds. */
export function gtfsSeconds(time: string): number {
  const m = /^\s*(\d+):(\d\d):(\d\d)\s*$/.exec(time);
  if (!m) throw new Error(`Not a GTFS time: ${time}`);
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/** The service ids that run on `date` (YYYYMMDD): calendar.txt's weekday within its dates, then
 * calendar_dates.txt's exceptions (1 adds, 2 removes). */
export function servicesOn(
  date: string,
  calendar: readonly Record<string, string>[],
  exceptions: readonly Record<string, string>[],
): Set<string> {
  const day = new Date(`${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T12:00:00Z`);
  const weekday = weekdays[day.getUTCDay()]!;
  const on = new Set<string>();
  for (const c of calendar)
    if (c[weekday] === '1' && c.start_date! <= date && date <= c.end_date!) on.add(c.service_id!);
  for (const e of exceptions) {
    if (e.date !== date) continue;
    if (e.exception_type === '1') on.add(e.service_id!);
    else if (e.exception_type === '2') on.delete(e.service_id!);
  }
  return on;
}

/** The mode a route type runs as (basic and extended types), or null for buses, ferries, cable
 * cars and the like. */
export function railModeOf(routeType: number): 'rail' | 'subway' | 'tram' | null {
  if (routeType === 2 || (routeType >= 100 && routeType < 200)) return 'rail';
  if (routeType === 1 || (routeType >= 400 && routeType < 500)) return 'subway';
  if (routeType === 0 || (routeType >= 900 && routeType < 1000)) return 'tram';
  return null;
}

/** A route's category and the line as a board shows it (`ICE 11`, `S8`, `RE30`, `U4`, `11`), from
 * its type and short name (gtfs.de names long-distance lines `ICE 11`, `EC 62`, some only by
 * number) and its agency. */
export function categoryOf(
  routeType: number,
  shortName: string,
  agency: string,
  feed: 'fv' | 'rv' | 'nv',
): { category: TrainCategory; line: string } | null {
  const mode = railModeOf(routeType);
  if (!mode) return null;
  const name = shortName.trim();
  if (mode === 'subway') return { category: 'U', line: name };
  if (mode === 'tram') {
    // Frankfurt's Stadtbahn runs partly as GTFS trams; its lines are U1 to U9.
    if (/^U\s?\d/.test(name)) return { category: 'U', line: name.replace(/\s+/g, '') };
    return { category: 'Tram', line: name };
  }
  const m = /^([A-Za-z]+)\s*(.*)$/.exec(name);
  const prefix = m?.[1]?.toUpperCase() ?? '';
  const rest = (m?.[2] ?? name).trim();
  const join = (p: string, r: string, space: boolean) =>
    r && r !== p ? `${p}${space ? ' ' : ''}${r}` : p;
  switch (prefix) {
    case 'ICE':
    case 'TGV':
      return { category: 'ICE', line: join(prefix, rest, true) };
    case 'IC':
      return { category: 'IC', line: join('IC', rest, true) };
    case 'EC':
    case 'ECE':
    case 'RJ':
    case 'RJX':
      return { category: 'EC', line: join(prefix, rest, true) };
    case 'EN':
    case 'NJ':
      return { category: 'NJ', line: join(prefix, rest, true) };
    case 'FLX':
      return { category: 'FLX', line: name };
    case 'S':
      return { category: 'S', line: join('S', rest, false) };
    case 'RE':
    case 'MEX':
    case 'IRE':
    case 'FEX':
      return { category: 'RE', line: join(prefix, rest, false) };
    case 'RB':
    case 'HLB':
    case 'VIA':
    case 'R':
      return { category: 'RB', line: join(prefix, rest, false) };
  }
  if (feed === 'fv') {
    // Long-distance lines named by number alone (82 to 90: the Paris and Brussels ICE and TGV).
    const tgv = /SNCF|TGV/i.test(agency);
    return { category: 'ICE', line: tgv ? `TGV ${name}` : `ICE ${name}` };
  }
  return { category: 'RB', line: name || 'RB' };
}

export interface GtfsStop {
  id: string;
  name: string;
  lat: number;
  lon: number;
  parent: string | null;
}
export interface GtfsCall {
  stop: string;
  arrivalS: number;
  departureS: number;
}
export interface GtfsTrip {
  id: string;
  category: TrainCategory;
  line: string;
  mode: 'rail' | 'subway' | 'tram';
  calls: GtfsCall[];
  /** The stop it runs to, where `calls` is a part of the trip (a portion running coupled to
   * another train left out: place.ts `uncouple`); else its last call's. */
  dest?: string;
}

/** Normalised for comparing station names: lower case, umlauts spelled out, `Hbf` as the word,
 * brackets and punctuation gone. */
export function nameKey(name: string): string {
  return name
    .toLowerCase()
    .replaceAll('ä', 'ae')
    .replaceAll('ö', 'oe')
    .replaceAll('ü', 'ue')
    .replaceAll('ß', 'ss')
    .replace(/\bhbf\b/g, 'hauptbahnhof')
    .replace(/\bfernbf\b/g, 'fernbahnhof')
    .replace(/\bregionalbf\b/g, 'regionalbahnhof')
    .replace(/\bbf\b/g, 'bahnhof')
    .replace(/\bstr\b\.?/g, 'strasse')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** How alike two station names are, 0 to 1: the share of the shorter's words in the longer,
 * ignoring the words every station of a town shares. */
export function nameLikeness(a: string, b: string): number {
  const common = new Set(['main', 'frankfurt', 'am', 'a', 'd', 'bahnhof', 'station', 'gleis']);
  const words = (s: string) =>
    new Set(
      nameKey(s)
        .split(' ')
        .filter((w) => w && !common.has(w)),
    );
  const x = words(a),
    y = words(b);
  if (!x.size || !y.size) return nameKey(a) === nameKey(b) ? 1 : 0;
  const [small, large] = x.size <= y.size ? [x, y] : [y, x];
  let hits = 0;
  for (const w of small)
    if ([...large].some((v) => v === w || (w.length >= 5 && (v.startsWith(w) || w.startsWith(v)))))
      hits++;
  return hits / small.size;
}

/** Words naming one part of a station apart from another: Frankfurt Hbf's S-Bahn station below
 * the hall (`tief`), the airport's long-distance and regional stations. */
const STATION_PARTS = ['tief', 'fernbahnhof', 'regionalbahnhof'];

/** Whether a platform's name (`platform`) names a part of the station the stop's name (`stop`)
 * does not (TASK-592: `Frankfurt(Main)Hbf` is not `Frankfurt Hbf (tief)`; the airport's
 * `Fernbf` is not its `Regionalbahnhof`). */
export function otherStationPart(stop: string, platform: string): boolean {
  const s = new Set(nameKey(stop).split(' ')),
    p = new Set(nameKey(platform).split(' '));
  return STATION_PARTS.some((w) => p.has(w) && !s.has(w));
}

/** Whether a platform's name names no station, only the platform (`Bstg. 12/13`, `Gleis 3`). */
export function bareplatformName(name: string): boolean {
  const generic = new Set(['bstg', 'bahnsteig', 'gleis', 'platform', 'steig']);
  return nameKey(name)
    .split(' ')
    .every((w) => !w || generic.has(w) || /^\d+[a-z]?$/.test(w));
}
