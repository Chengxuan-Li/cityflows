import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import process from 'node:process';
import { parseArgs } from 'node:util';
import { ringDistance, segmentDistance } from '../src/citygen/buildings';
import { planCity, type CityOptions } from '../src/citygen/land-use';
import { GENERATOR_VERSION, generateStreets } from '../src/citygen/streets';
import { distance } from '../src/geo/polyline';
import type { Vec2 } from '../src/geo/vec2';
import { labelGenerated, roundedCityJson } from '../src/importers/generated';
import { importOsm } from '../src/importers/osm';
import { cumulativeLengths, pointAtDistance, pointInPolygon } from '../src/geo/polyline';
import { compile, type CompiledCity } from '../src/network';
import { gradeProfiles, profileHeightAt } from '../src/network/heights';
import { createWays } from '../src/network/transit';
import type { City } from '../src/schema';
import type { GeneratedLines } from '../src/transit/generate';
import { busLineDefaults, planStops } from '../src/transit/lines';
import { generatedCityImportOptions, withBusLines } from '../src/ui/new-city/city';
import { carExitCensus, probeWalk } from './import-probe';

// TASK-461: generate a street plan, import it and read what came back: sizes, times, the XML and
// `City` hashes, the importer's diagnostics, and with `--river` each bridge's approach and slope.
// `--locale` makes every locale-dependent call without a locale use the given one, as a process or
// browser with that default would. `--audit` also runs the geometry audit and compares it, per road
// or junction, with the worst German city (Freiburg, Munich, Sindelfingen, Lübeck; TASK-465 rule 3,
// the bars in `bench/gc-bars.json`). The city is the dialog's: with its bus stops and lines
// (TASK-463, `busLines` in the report). `--lines` prints one row of TASK-463's table for each size
// and density asked for. Usage:
// node --experimental-strip-types --import ./bench/register.ts bench/gc-probe.ts
//   [--pattern organic|radial] [--seed 1] [--blocks 16] [--river] [--country de|gb|us] [--locale da-DK]
//   [--xml out.osm] [--audit] [--json] [--lines 6,9,13,16] [--densities 150]

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/** Make the default locale of `localeCompare` and `toLocale*Case` the given one. */
export function defaultLocale(locale: string) {
  const compare = String.prototype.localeCompare;
  const lower = String.prototype.toLocaleLowerCase;
  const upper = String.prototype.toLocaleUpperCase;
  String.prototype.localeCompare = function (
    this: string,
    that: string,
    locales?: Intl.LocalesArgument,
    options?: Intl.CollatorOptions,
  ) {
    return compare.call(this, that, locales ?? locale, options);
  };
  String.prototype.toLocaleLowerCase = function (this: string, locales?: Intl.LocalesArgument) {
    return lower.call(this, locales ?? locale);
  };
  String.prototype.toLocaleUpperCase = function (this: string, locales?: Intl.LocalesArgument) {
    return upper.call(this, locales ?? locale);
  };
  return () => {
    String.prototype.localeCompare = compare;
    String.prototype.toLocaleLowerCase = lower;
    String.prototype.toLocaleUpperCase = upper;
  };
}

export interface GeneratedReading {
  options: CityOptions;
  xmlBytes: number;
  xmlSha: string;
  generateMs: number;
  importMs: number;
  /** `generate`'s bus lines over the stops (TASK-463). */
  linesMs: number;
  citySha: string;
  /** The `City` rounded to 0.1 mm: equal across V8 versions where `citySha` is not. */
  cityRoundedSha: string;
  roads: number;
  nodes: number;
  areaKm2: number;
  signals: number;
  junctionGroups: number;
  diagnostics: Record<string, number>;
  busLines: ReturnType<typeof linesReading>;
  lines: GeneratedLines;
  city: City;
  compiled: CompiledCity;
}

export function readGenerated(options: CityOptions): GeneratedReading {
  const started = performance.now();
  const xml = generateStreets(options);
  const generated = performance.now();
  const result = importOsm(xml, generatedCityImportOptions());
  const imported = performance.now();
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(-3)));
  const labelled = labelGenerated(result.city, { version: GENERATOR_VERSION, options });
  const first = compile(labelled);
  if (!first.ok) throw new Error(JSON.stringify(first.diagnostics.slice(0, 3)));
  const { city, lines } = withBusLines(labelled, options.seed, first.compiled);
  const linesDone = performance.now();
  const compiledResult = compile(city);
  if (!compiledResult.ok) throw new Error(JSON.stringify(compiledResult.diagnostics.slice(0, 3)));
  const diagnostics: Record<string, number> = {};
  for (const d of [...result.diagnostics, ...compiledResult.diagnostics])
    diagnostics[`${d.severity}:${d.code}`] = (diagnostics[`${d.severity}:${d.code}`] ?? 0) + 1;
  const [west, south, east, north] = city.geo!.bbox;
  const widthKm = (east - west) * 64.6439;
  const heightKm = (north - south) * 111.3195;
  return {
    options,
    xmlBytes: xml.length,
    xmlSha: sha256(xml),
    generateMs: Math.round(generated - started),
    importMs: Math.round(imported - generated),
    linesMs: Math.round(linesDone - imported),
    citySha: sha256(JSON.stringify(city)),
    cityRoundedSha: sha256(roundedCityJson(city)),
    roads: Object.keys(city.roads).length,
    nodes: Object.keys(city.nodes).length,
    areaKm2: Math.round(widthKm * heightKm * 100) / 100,
    signals:
      Object.values(city.nodes).filter((n) => n.signal).length +
      Object.values(city.junctionGroups ?? {}).filter((g) => g.signal).length,
    junctionGroups: Object.keys(city.junctionGroups ?? {}).length,
    diagnostics,
    busLines: linesReading(city, compiledResult.compiled, lines),
    lines,
    city,
    compiled: compiledResult.compiled,
  };
}

/**
 * TASK-463: the bus plan of a city: stops and stop places, lines and their peak headways (min),
 * U-turns on the lines' legs and in junction groups (on legs and turns), and the share of residents
 * (and of residents and jobs, as `bench/bus-lines.ts` reads Munich's 65%) within 400 m of a stop a
 * line calls at, each place counted at the mean of its outline.
 */
export function linesReading(city: City, net: CompiledCity, made: GeneratedLines) {
  const { stops, places } = planStops(city, net);
  const busLines = Object.values(city.transit?.lines ?? {}).filter((l) => l.mode === 'bus');
  const served = new Set(
    busLines.flatMap((l) => l.patterns.flatMap((p) => p.stops)).map((s) => s.stop),
  );
  const points = stops.filter((s) => served.has(s.id)).map((s) => s.point);
  let residents = 0,
    residentsNear = 0,
    people = 0,
    peopleNear = 0;
  for (const place of Object.values(city.places)) {
    if (place.kind === 'gateway') continue;
    const ring = place.shape.kind === 'polygon' ? place.shape.ring : [place.shape.pos];
    const pos = {
      x: ring.reduce((s, p) => s + p.x, 0) / ring.length,
      y: ring.reduce((s, p) => s + p.y, 0) / ring.length,
    };
    const near = points.some((q) => distance(pos, q) <= busLineDefaults.walkM);
    residents += place.population;
    people += place.population + place.jobs;
    if (near) {
      residentsNear += place.population;
      peopleNear += place.population + place.jobs;
    }
  }
  let legUturns = 0,
    groupUturns = 0;
  const transit = net.transit;
  if (transit) {
    const ways = createWays(net);
    const join = (way: number[]) =>
      way.slice(1).map((road, i) => net.movements[ways.next(way[i]!).get(road)!]!);
    for (const pattern of transit.patterns) {
      if (transit.lines[pattern.line]!.mode !== 'bus') continue;
      for (const m of pattern.legs.flatMap((leg) => join(leg.roads)))
        if (m.turn === 'uturn') {
          legUturns++;
          if (net.nodes[m.node]!.group !== undefined) groupUturns++;
        }
      for (const m of (pattern.turn?.legs ?? []).flatMap((leg) => join(leg.roads)))
        if (m.turn === 'uturn' && net.nodes[m.node]!.group !== undefined) groupUturns++;
    }
  }
  const share = (n: number, of: number) => Math.round((n / Math.max(1, of)) * 1000) / 1000;
  return {
    stops: stops.length,
    stopPlaces: places.length,
    lines: busLines.length,
    servedPlaces: new Set(stops.filter((s) => served.has(s.id)).map((s) => s.place)).size,
    headwaysMin: busLines.map((l) =>
      Math.min(
        ...l.patterns.flatMap((p) =>
          p.service.kind === 'headway' ? p.service.windows.map((w) => w.headwayS / 60) : [],
        ),
      ),
    ),
    legUturns,
    groupUturns,
    reason: made.reason,
    dropped: made.dropped.map((d) => d.reason),
    hubsWithout: made.hubs.filter((h) => !h.lines.length).map((h) => h.reason),
    residents,
    residentsShare: share(residentsNear, residents),
    peopleShare: share(peopleNear, people),
  };
}

/** TASK-461: each bridge road (a deck above grade) as `network/heights.ts` draws it: its length,
 * deck and end heights, the approach at each end (the ramp of `profileAt`: 60 m, or half the road
 * if shorter), the mean and the steepest slope of the ramp, and how much of it lies over water and
 * how low. */
export function bridgeReadings(city: City, net: CompiledCity) {
  const water = (city.context?.features ?? []).flatMap((f) =>
    f.kind === 'area' && f.class === 'water' ? [f.rings[0]!] : [],
  );
  const profiles = gradeProfiles(net).roads;
  const step = 0.5;
  return net.roads
    .filter((road) => road.grade > 0)
    .map((road) => {
      const profile = profiles[road.idx]!;
      const lengths = cumulativeLengths(road.reference);
      let steepest = 0,
        overWaterM = 0,
        lowestOverWaterM = Infinity;
      for (let s = 0; s < profile.lengthM; s += step) {
        const next = Math.min(profile.lengthM, s + step);
        const h = profileHeightAt(profile, s);
        steepest = Math.max(steepest, Math.abs(profileHeightAt(profile, next) - h) / (next - s));
        const p = pointAtDistance(road.reference, lengths, road.stations[0]! + s);
        if (water.some((ring) => pointInPolygon(p, ring))) {
          overWaterM += step;
          lowestOverWaterM = Math.min(lowestOverWaterM, h);
        }
      }
      const approachM = Math.min(60, profile.lengthM / 2);
      return {
        road: road.id,
        lengthM: profile.lengthM,
        deckM: profile.deckM,
        endsM: [profile.fromM, profile.toM],
        approachM,
        meanSlope: (profile.deckM - Math.max(profile.fromM, profile.toM)) / approachM,
        steepestSlope: steepest,
        overWaterM,
        lowestOverWaterM,
      };
    });
}

/** Nodes with a junction outline: through and continuation nodes have none. */
export const junctionCount = (net: CompiledCity) =>
  net.nodes.filter((node) => node.outline.length > 0).length;

const insideRing = (p: Vec2, ring: Vec2[]) => {
  let result = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!,
      b = ring[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < a.x + ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y))
      result = !result;
  }
  return result;
};

/**
 * TASK-462: how far each building outline stands from the lanes (less half their width), the
 * sidewalks (likewise), the junction surfaces and the water, and from the other outlines. A
 * negative margin is an outline over a road; an overlap is two outlines at distance 0.
 */
export function outlineClearance(city: City, net: CompiledCity) {
  const cell = 40;
  const grid = new Map<string, { a: Vec2; b: Vec2; half: number; kind: string }[]>();
  const cells = (minX: number, minY: number, maxX: number, maxY: number) => {
    const keys: string[] = [];
    for (let x = Math.floor(minX / cell); x <= Math.floor(maxX / cell); x++)
      for (let y = Math.floor(minY / cell); y <= Math.floor(maxY / cell); y++)
        keys.push(`${x},${y}`);
    return keys;
  };
  const addLine = (line: Vec2[], half: number, kind: string, closed = false) => {
    for (let i = 0; i + (closed ? 0 : 1) < line.length; i++) {
      const a = line[i]!,
        b = line[(i + 1) % line.length]!;
      const item = { a, b, half, kind };
      for (const key of cells(
        Math.min(a.x, b.x),
        Math.min(a.y, b.y),
        Math.max(a.x, b.x),
        Math.max(a.y, b.y),
      ))
        grid.set(key, [...(grid.get(key) ?? []), item]);
    }
  };
  for (const lane of net.lanes) addLine(lane.polyline, lane.widthM / 2, 'lane');
  for (const link of net.walk.links)
    if (link.kind === 'sidewalk') addLine(link.line, link.widthM / 2, 'sidewalk');
  const surfaces: { ring: Vec2[]; kind: string }[] = [];
  for (const node of net.nodes)
    if (node.outline.length >= 3) {
      addLine(node.outline, 0, 'junction', true);
      surfaces.push({ ring: node.outline, kind: 'junction' });
    }
  // Context rings repeat their first point last.
  const open = (ring: Vec2[]) =>
    ring.length > 1 && ring[0]!.x === ring.at(-1)!.x && ring[0]!.y === ring.at(-1)!.y
      ? ring.slice(0, -1)
      : ring;
  const features = city.context?.features ?? [];
  for (const f of features)
    if (f.kind === 'area' && f.class === 'water')
      for (const ring of f.rings.map(open)) {
        addLine(ring, 0, 'water', true);
        surfaces.push({ ring, kind: 'water' });
      }
  const buildings = features.flatMap((f) =>
    f.kind === 'area' && f.class === 'building' ? [open(f.rings[0]!)] : [],
  );
  const margin: Record<string, number> = { lane: Infinity, sidewalk: Infinity, junction: Infinity };
  const over: Record<string, number> = { lane: 0, sidewalk: 0, junction: 0, water: 0 };
  const boxes = buildings.map((ring) => ({
    minX: Math.min(...ring.map((p) => p.x)),
    minY: Math.min(...ring.map((p) => p.y)),
    maxX: Math.max(...ring.map((p) => p.x)),
    maxY: Math.max(...ring.map((p) => p.y)),
  }));
  for (const [k, ring] of buildings.entries()) {
    const box = boxes[k]!;
    const worst: Record<string, number> = {};
    const seen = new Set<object>();
    for (const key of cells(box.minX - 15, box.minY - 15, box.maxX + 15, box.maxY + 15))
      for (const item of grid.get(key) ?? []) {
        if (seen.has(item)) continue;
        seen.add(item);
        let d = Infinity;
        for (let i = 0; i < ring.length; i++)
          d = Math.min(d, segmentDistance(ring[i]!, ring[(i + 1) % ring.length]!, item.a, item.b));
        if (insideRing(item.a, ring)) d = 0;
        worst[item.kind] = Math.min(worst[item.kind] ?? Infinity, d - item.half);
      }
    for (const { ring: surface, kind } of surfaces)
      if (ring.some((p) => insideRing(p, surface))) worst[kind] = Math.min(worst[kind] ?? 0, -1);
    for (const [kind, value] of Object.entries(worst)) {
      margin[kind] = Math.min(margin[kind] ?? Infinity, value);
      if (value < 0) over[kind] = (over[kind] ?? 0) + 1;
    }
  }
  let overlaps = 0,
    leastGapM = Infinity;
  const order = boxes.map((_, i) => i).sort((p, q) => boxes[p]!.minX - boxes[q]!.minX);
  for (let i = 0; i < order.length; i++)
    for (let j = i + 1; j < order.length; j++) {
      const p = boxes[order[i]!]!,
        q = boxes[order[j]!]!;
      if (q.minX > p.maxX + 5) break;
      if (q.minY > p.maxY + 5 || q.maxY < p.minY - 5) continue;
      const gap = ringDistance(buildings[order[i]!]!, buildings[order[j]!]!);
      leastGapM = Math.min(leastGapM, gap);
      if (gap === 0) overlaps++;
    }
  const round = (value: number) => Math.round(value * 100) / 100;
  return {
    outlines: buildings.length,
    marginM: Object.fromEntries(Object.entries(margin).map(([k, v]) => [k, round(v)])),
    over,
    overlaps,
    leastGapM: round(leastGapM),
  };
}

/**
 * TASK-462: what the importer read from a generated city: residents and jobs against the target
 * (the importer's own sums; gateways apart), places by kind, the gateway share, lots and kerb bays
 * by road class, places without a car exit or a walk route, and the outlines' clearance.
 */
export function placesReading(city: City, net: CompiledCity, options: CityOptions) {
  const { target, blocks } = planCity(options);
  const places = Object.values(city.places);
  const local = places.filter((p) => p.kind !== 'gateway');
  const gateways = places.filter((p) => p.kind === 'gateway');
  const sum = (list: typeof places, key: 'population' | 'jobs') =>
    list.reduce((total, p) => total + p[key], 0);
  const residents = sum(local, 'population'),
    jobs = sum(local, 'jobs');
  const kinds: Record<string, { places: number; population: number; jobs: number }> = {};
  for (const p of places) {
    const row = (kinds[`${p.kind}:${p.name}`] ??= { places: 0, population: 0, jobs: 0 });
    row.places++;
    row.population += p.population;
    row.jobs += p.jobs;
  }
  const facilities = Object.values(city.parking ?? {});
  const lots = facilities.filter((f) => f.kind === 'lot');
  const bays: Record<string, number> = {};
  for (const f of facilities)
    if (f.kind === 'roadside' && f.strip) {
      const roadClass = city.roads[f.strip.roadId]!.roadClass;
      bays[roadClass] = (bays[roadClass] ?? 0) + f.capacity;
    }
  const walk = probeWalk(city, net);
  const share = (value: number, of: number) => Math.round((value / of) * 10_000) / 10_000;
  const levels = blocks.flatMap((b) => b.outlines.map((o) => ({ zone: b.zone, levels: o.levels })));
  const meanLevels: Record<string, number> = {};
  for (const zone of new Set(levels.map((l) => l.zone))) {
    const list = levels.filter((l) => l.zone === zone);
    meanLevels[zone] = Math.round((list.reduce((s, l) => s + l.levels, 0) / list.length) * 10) / 10;
  }
  return {
    areaHa: Math.round(target.areaHa * 100) / 100,
    target: { residents: Math.round(target.residents), jobs: Math.round(target.jobs) },
    residents,
    jobs,
    residentsError: share(residents - target.residents, target.residents),
    jobsError: share(jobs - target.jobs, target.jobs),
    jobsPerResident: share(jobs, residents),
    gateways: {
      places: gateways.length,
      population: sum(gateways, 'population'),
      jobs: sum(gateways, 'jobs'),
      shareOfResidents: share(sum(gateways, 'population'), residents),
    },
    kinds,
    meanLevels,
    zones: Object.fromEntries(
      [...new Set(blocks.map((b) => b.zone))].map((z) => [
        z,
        blocks.filter((b) => b.zone === z).length,
      ]),
    ),
    lots: {
      count: lots.length,
      withAisles: lots.filter((l) => l.aisles?.length && l.entries?.length).length,
      spaces: lots.reduce((n, l) => n + l.capacity, 0),
      retailBlocks: blocks.filter((b) => b.zone === 'retail').length,
    },
    kerbBaysByClass: bays,
    withoutCarExit: carExitCensus(net).places.length,
    withoutWalkRoute: walk.places.outside.length + walk.places.unattached.length,
    places: places.length,
    clearance: outlineClearance(city, net),
  };
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('/gc-probe.ts')) {
  const { values } = parseArgs({
    options: {
      pattern: { type: 'string', default: 'organic' },
      seed: { type: 'string', default: '1' },
      blocks: { type: 'string', default: '16' },
      river: { type: 'boolean', default: false },
      country: { type: 'string' },
      density: { type: 'string' },
      places: { type: 'boolean', default: false },
      locale: { type: 'string' },
      xml: { type: 'string' },
      audit: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      lines: { type: 'string' },
      densities: { type: 'string', default: '150' },
    },
  });
  if (values.locale) defaultLocale(values.locale);
  const options: CityOptions = {
    pattern: values.pattern as CityOptions['pattern'],
    seed: Number(values.seed),
    blocks: Number(values.blocks),
    ...(values.river && { river: true }),
    ...(values.country && { country: values.country as CityOptions['country'] }),
    ...(values.density && { density: Number(values.density) as CityOptions['density'] }),
  };
  if (values.lines) {
    for (const density of values.densities.split(',').map(Number) as CityOptions['density'][])
      for (const blocks of values.lines.split(',').map(Number)) {
        const reading = readGenerated({ ...options, blocks, density });
        const { stopPlaces, lines, headwaysMin, residentsShare, peopleShare, ...rest } =
          reading.busLines;
        console.log(
          JSON.stringify({
            pattern: options.pattern,
            river: options.river ?? false,
            blocks,
            density,
            areaKm2: reading.areaKm2,
            roads: reading.roads,
            stopPlaces,
            lines,
            headwaysMin,
            residentsShare,
            peopleShare,
            ...rest,
            linesMs: reading.linesMs,
            again:
              sha256(JSON.stringify(readGenerated(reading.options).city.transit)) ===
              sha256(JSON.stringify(reading.city.transit)),
          }),
        );
      }
    process.exit(0);
  }
  if (values.xml) writeFileSync(values.xml, generateStreets(options));
  const reading = readGenerated(options);
  const { city, compiled, ...summary } = reading;
  const report: Record<string, unknown> = { ...summary, lines: undefined };
  if (options.river) report.bridges = bridgeReadings(city, compiled);
  if (values.places) report.places = placesReading(city, compiled, options);
  if (values.audit) {
    // TASK-465 rule 3 as `bench/gc-gates.ts` reads it: per 1,000 roads or junctions against the
    // worst of the four German cities in `bench/gc-bars.json` (no bundled city is opened here).
    const { geometryReading, measureGeometry, readBars } = await import('./gc-gates');
    const row = measureGeometry(city, compiled);
    const { worst } = readBars();
    const audit: Record<string, { generated: number; worst: number; over: boolean }> = {};
    for (const [column, reading] of Object.entries(geometryReading)) {
      if (reading === 'inventory') continue;
      const key = column as keyof typeof row.perRoad;
      audit[column] = {
        generated: row.perRoad[key],
        worst: worst[key],
        over: row.perRoad[key] > worst[key] + 1e-9,
      };
    }
    audit.forkPer1000 = {
      generated: row.forkPer1000,
      worst: 0,
      over: row.forkPer1000 > 0,
    };
    report.audit = audit;
    report.auditOver = Object.entries(audit)
      .filter(([, value]) => value.over)
      .map(([key]) => key);
  }
  console.log(JSON.stringify(report, null, values.json ? 0 : 2));
}
