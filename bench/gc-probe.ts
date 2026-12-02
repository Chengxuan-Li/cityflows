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
import { compile, type CompiledCity } from '../src/network';
import type { City } from '../src/schema';

// TASK-461: generate a street plan, import it and read what came back: sizes, times, the XML and
// `City` hashes, the importer's diagnostics. `--locale` makes every locale-dependent call without
// a locale use the given one, as a process or browser with that default would. `--audit` also runs
// the geometry audit and compares it, per road or junction, with the worst German city
// (Freiburg, Munich, Sindelfingen, Lübeck; TASK-465 rule 3). Usage:
// node --experimental-strip-types --import ./bench/register.ts bench/gc-probe.ts
//   [--seed 1] [--blocks 16] [--locale da-DK] [--xml out.osm] [--audit] [--json]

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

/** TASK-465 rule 3's reading: counts and sums per road (or per junction for junction measures),
 * maxima as they are. */
export function auditPerRoad(
  totals: Record<string, number | null>,
  roads: number,
  junctions: number,
): Record<string, number> {
  const perJunction = /^(junctionSelfX|bulge|outlineBulge|throughNodes|corners|noses|degreeTwo)/;
  const maximum = /(MaxM|P95M|FarM|NearM|LaneM)$/;
  const read: Record<string, number> = {};
  for (const [key, value] of Object.entries(totals)) {
    if (value === null) continue;
    read[key] = maximum.test(key)
      ? value
      : value / (perJunction.test(key) ? Math.max(1, junctions) : Math.max(1, roads));
  }
  return read;
}

/** Nodes with a junction outline: through and continuation nodes have none. */
export const junctionCount = (net: CompiledCity) =>
  net.nodes.filter((node) => node.outline.length > 0).length;

if (process.argv[1]?.replaceAll('\\', '/').endsWith('/gc-probe.ts')) {
  const { values } = parseArgs({
    options: {
      seed: { type: 'string', default: '1' },
      blocks: { type: 'string', default: '16' },
      locale: { type: 'string' },
      xml: { type: 'string' },
      audit: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
    },
  });
  if (values.locale) defaultLocale(values.locale);
  const options: StreetOptions = {
    pattern: 'organic',
    seed: Number(values.seed),
    blocks: Number(values.blocks),
  };
  if (values.xml) writeFileSync(values.xml, generateStreets(options));
  const reading = readGenerated(options);
  const { city, compiled, ...summary } = reading;
  const report: Record<string, unknown> = { ...summary };
  if (values.audit) {
    const { auditGeometry, compileBundled, laneExtents, laneExtentTotals, totals } =
      await import('./geometry-audit');
    const read = (c: City, net: CompiledCity) => ({
      ...auditPerRoad(totals(auditGeometry(c, net, true)), net.roads.length, junctionCount(net)),
      laneOutsideOver2mPerRoad:
        laneExtentTotals(laneExtents(c, net)).outsideOver2m / net.roads.length,
      laneOutsideMaxM: laneExtentTotals(laneExtents(c, net)).outsideMaxM,
    });
    const generated = read(city, compiled);
    const german: Record<string, Record<string, number>> = {};
    for (const id of ['freiburg', 'munich', 'sindelfingen', 'luebeck']) {
      const bundled = await compileBundled(id);
      german[id] = read(bundled.city, bundled.net);
    }
    const worst: Record<string, { generated: number; worst: number; city: string; over: boolean }> =
      {};
    for (const [key, value] of Object.entries(generated)) {
      let city = '',
        bar = -Infinity;
      for (const [id, row] of Object.entries(german))
        if ((row[key] ?? -Infinity) > bar) [city, bar] = [id, row[key]!];
      worst[key] = { generated: value, worst: bar, city, over: value > bar + 1e-9 };
    }
    report.audit = worst;
  }
  console.log(JSON.stringify(report, null, values.json ? 0 : 2));
}
