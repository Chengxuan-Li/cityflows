import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import process from 'node:process';
import { parseArgs } from 'node:util';
import { GENERATOR_VERSION, generateStreets, type StreetOptions } from '../src/citygen/streets';
import {
  generatedImportOptions,
  labelGenerated,
  roundedCityJson,
} from '../src/importers/generated';
import { importOsm } from '../src/importers/osm';
import { cumulativeLengths, pointAtDistance, pointInPolygon } from '../src/geo/polyline';
import { compile, type CompiledCity } from '../src/network';
import { gradeProfiles, profileHeightAt } from '../src/network/heights';
import type { City } from '../src/schema';

// TASK-461: generate a street plan, import it and read what came back: sizes, times, the XML and
// `City` hashes, the importer's diagnostics, and with `--river` each bridge's approach and slope.
// `--locale` makes every locale-dependent call without a locale use the given one, as a process or
// browser with that default would. `--audit` also runs the geometry audit and compares it, per road
// or junction, with the worst German city (Freiburg, Munich, Sindelfingen, Lübeck; TASK-465 rule 3,
// the bars in `bench/gc-bars.json`). Usage:
// node --experimental-strip-types --import ./bench/register.ts bench/gc-probe.ts
//   [--pattern organic|radial] [--seed 1] [--blocks 16] [--river] [--country de|gb|us] [--locale da-DK]
//   [--xml out.osm] [--audit] [--json]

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
  options: StreetOptions;
  xmlBytes: number;
  xmlSha: string;
  generateMs: number;
  importMs: number;
  citySha: string;
  /** The `City` rounded to 0.1 mm: equal across V8 versions where `citySha` is not. */
  cityRoundedSha: string;
  roads: number;
  nodes: number;
  areaKm2: number;
  signals: number;
  junctionGroups: number;
  diagnostics: Record<string, number>;
  city: City;
  compiled: CompiledCity;
}

export function readGenerated(options: StreetOptions): GeneratedReading {
  const started = performance.now();
  const xml = generateStreets(options);
  const generated = performance.now();
  const result = importOsm(xml, generatedImportOptions());
  const imported = performance.now();
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(-3)));
  const city = labelGenerated(result.city, { version: GENERATOR_VERSION, options });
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
    city,
    compiled: compiledResult.compiled,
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

if (process.argv[1]?.replaceAll('\\', '/').endsWith('/gc-probe.ts')) {
  const { values } = parseArgs({
    options: {
      pattern: { type: 'string', default: 'organic' },
      seed: { type: 'string', default: '1' },
      blocks: { type: 'string', default: '16' },
      river: { type: 'boolean', default: false },
      country: { type: 'string' },
      locale: { type: 'string' },
      xml: { type: 'string' },
      audit: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
    },
  });
  if (values.locale) defaultLocale(values.locale);
  const options: StreetOptions = {
    pattern: values.pattern as StreetOptions['pattern'],
    seed: Number(values.seed),
    blocks: Number(values.blocks),
    ...(values.river && { river: true }),
    ...(values.country && { country: values.country as StreetOptions['country'] }),
  };
  if (values.xml) writeFileSync(values.xml, generateStreets(options));
  const reading = readGenerated(options);
  const { city, compiled, ...summary } = reading;
  const report: Record<string, unknown> = { ...summary };
  if (options.river) report.bridges = bridgeReadings(city, compiled);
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
