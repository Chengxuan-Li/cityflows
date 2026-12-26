import { createHash } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { performance } from 'node:perf_hooks';
import process from 'node:process';
import { compile } from '../src/network';
import { airsideRules, derivedAirsideCodes } from '../src/network/airside-codes';
import { openProject } from '../src/project/open';
import { apronLayout } from '../src/render/apron';
import type { City } from '../src/schema/city';
import {
  BRIDGES_FILE,
  BRIDGES_FORMAT,
  dockBridges,
  encodeBridges,
} from '../src/tiled/layers/aircraft/bridges';
import {
  AIRPORT_MANIFEST_FORMAT,
  decodeHour,
  type AircraftKey,
  type AircraftTrack,
  type AirportManifest,
} from '../src/tiled/layers/aircraft/format';

// TASK-586 (docs/decisions/2026-12-26-fra-jet-bridges.md): the jet bridges of a replayed airport
// day (bench/fra-flight-day.ts), docked to its aircraft. The unit's airside is compiled as the day
// ran it (`--rederive-codes` as the day's run), the app's bridge layout placed on it
// (`apronLayout`), and the bridges docked from the day's aircraft keyframes alone
// (src/tiled/layers/aircraft/bridges.ts `dockBridges`): a pure function of the day's files, so a
// new day is docked by running this on its folder.
//   node --max-old-space-size=16000 --experimental-strip-types --import ./bench/register.ts \
//     bench/fra-jet-bridges.ts --project <unit dir> --airport <day's airport dir> [--out <dir>]
//     [--rederive-codes]
// Out (by default the day's folder): `bridges.bin.gz` and the manifest at format 2 naming it; a
// different --out gets the hour files hard-linked from the day's folder.

const args = process.argv.slice(2);
const flag = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? undefined : args[at + 1];
};
const projectDir = flag('project');
const dayDir = flag('airport');
if (!projectDir || !dayDir) throw new Error('Expected --project <unit dir> and --airport <dir>');
const out = flag('out') ?? dayDir;
const started = performance.now();
const elapsed = () => Math.round((performance.now() - started) / 1000);

// The day's aircraft, each track's keyframes over the hours joined (a file holds a track's
// keyframes in its hour and the one either side).
const manifest = JSON.parse(readFileSync(`${dayDir}/manifest.json`, 'utf8')) as AirportManifest;
const tracks = new Map<number, AircraftTrack>();
for (const name of Object.keys(manifest.hours).sort()) {
  const hour = decodeHour(gunzipSync(readFileSync(`${dayDir}/${name}.bin.gz`)));
  for (const track of hour.aircraft) {
    const known = tracks.get(track.id);
    if (!known) tracks.set(track.id, { ...track, keys: [...track.keys] });
    else {
      const lastT = known.keys.at(-1)!.t;
      known.keys.push(...track.keys.filter((k: AircraftKey) => k.t > lastT));
    }
  }
}
console.info(`${elapsed()} s: ${tracks.size} aircraft tracks read`);

// The unit with its buildings (the bridges stand at multi-level terminals).
const read = (f: string) => gunzipSync(readFileSync(`${projectDir}/${f}.gz`)).toString('utf8');
const opened = await openProject(read('core.cityflows.json'), { tile: async (f) => read(f) });
if (!opened.ok) throw new Error(`${opened.file}: ${opened.error}`);
const { city } = opened.project;
if (args.includes('--rederive-codes')) rederiveCodes(city);
const result = compile(city);
if (!result.ok || !result.compiled.airside) throw new Error('The unit has no compiled airside');
const graph = result.compiled.airside;
if ((graph.icao ?? '') !== manifest.icao)
  throw new Error(`The unit is ${graph.icao}, the day ${manifest.icao}`);
const { bridges } = apronLayout(city.airport!, graph, city.context);
console.info(`${elapsed()} s: ${manifest.icao} compiled, ${bridges.length} bridges`);

const standPoints = new Map(graph.stands.map((s) => [s.id, s.pos]));
const { events, figures } = dockBridges(bridges, standPoints, [...tracks.values()]);
const bytes = gzipSync(encodeBridges(manifest.origin, bridges, events), { level: 9 });
mkdirSync(out, { recursive: true });
if (out !== dayDir)
  for (const name of Object.keys(manifest.hours)) {
    const to = `${out}/${name}.bin.gz`;
    if (!existsSync(to)) linkSync(`${dayDir}/${name}.bin.gz`, to);
  }
writeFileSync(`${out}/${BRIDGES_FILE}`, bytes);
const next: AirportManifest = {
  ...manifest,
  format: AIRPORT_MANIFEST_FORMAT,
  bridges: {
    file: BRIDGES_FILE,
    format: BRIDGES_FORMAT,
    bytes: bytes.byteLength,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    bridges: bridges.length,
    figures: { ...figures },
  },
};
writeFileSync(`${out}/manifest.json`, `${JSON.stringify(next, null, 1)}\n`);
console.info(JSON.stringify({ bridges: bridges.length, bytes: bytes.byteLength, ...figures }));
console.info(`${elapsed()} s: written to ${out}`);

/** The inferred stand and taxi edge codes again by today's rules, as bench/fra-flight-day.ts
 * `--rederive-codes` derives them for the day's run (the bridges stand at code C stands and up). */
function rederiveCodes(city: City) {
  const airport = city.airport!;
  const codes = derivedAirsideCodes(
    city,
    airport,
    Object.values(airport.stands).flatMap((s) => (s.provenance.source === 'osm' ? [s.id] : [])),
    Object.values(airport.edges).flatMap((e) =>
      e.kind === 'lead_in' || e.kind === 'runway' ? [] : [e.id],
    ),
  );
  const setEdge = (id: string, code: (typeof airport.edges)[string]['maxCode']) => {
    const edge = airport.edges[id]!;
    if (edge.maxCode === code) return;
    edge.maxCode = code;
    if (edge.provenance.inferred?.includes('widthM'))
      edge.widthM = airsideRules.taxiwayWidthM[code ?? 'A'];
  };
  for (const [id, code] of codes.stands) {
    const stand = airport.stands[id]!;
    stand.maxCode = code;
    for (const edge of stand.leadIn) setEdge(edge, code);
  }
  for (const [id, code] of codes.edges) setEdge(id, code);
}
