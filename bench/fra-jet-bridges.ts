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
import { bridgeProgress, type BridgeTransition } from '../src/render/apron';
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
// TASK-591 (docs/decisions/2026-12-27-fra-night-seam.md): a cyclic day (its run `cyclic`,
// bench/fra-flight-day.ts --cyclic) is joined in the run's time (the hours before the wrap a day
// later) and docked over two of its days, each overnight aircraft one stay from its arrival to its
// departure; the second day's transitions are kept, by the clock: a bridge docked through the
// night stays docked at 00:00 and at the wrap.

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
const DAY_S = 86_400;
const wrapS = Number((manifest.run as { wrapS?: number }).wrapS ?? 0);
const cyclic = (manifest.run as { cyclic?: boolean }).cyclic === true && wrapS > 0;
const tracks = new Map<number, AircraftTrack>();
// TASK-591: a cyclic day's in the run's time, the hours before the wrap a day later.
const runHour = (name: string) => Number(name) + (cyclic && Number(name) * 3600 < wrapS ? 24 : 0);
for (const name of Object.keys(manifest.hours).sort((a, b) => runHour(a) - runHour(b))) {
  const hour = decodeHour(gunzipSync(readFileSync(`${dayDir}/${name}.bin.gz`)));
  const shift = (runHour(name) - Number(name)) * 3600;
  for (const track of hour.aircraft) {
    const keys = shift ? track.keys.map((k) => ({ ...k, t: k.t + shift })) : track.keys;
    const known = tracks.get(track.id);
    if (!known) tracks.set(track.id, { ...track, keys: [...keys] });
    else {
      const lastT = known.keys.at(-1)!.t;
      known.keys.push(...keys.filter((k: AircraftKey) => k.t > lastT));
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
const { events, figures } = cyclic
  ? dockCyclic()
  : dockBridges(bridges, standPoints, [...tracks.values()]);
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

/** TASK-591: a cyclic day's docking. Its tracks (the run's time, from the wrap to a day later)
 * twice, a day apart, each overnight aircraft's track at the end of the first joined to the one
 * that starts the second where it stands (the same registration within 1 m): docked over both,
 * the second day's transitions by the clock, each bridge's state at 00:00 and at the wrap a
 * transition of its own. The figures are the one day's. */
function dockCyclic() {
  const endS = wrapS + DAY_S;
  const day = [...tracks.values()].map((track) => ({
    ...track,
    keys: track.keys.filter((k) => k.t >= wrapS - 1e-6 && k.t <= endS + 1e-6),
  }));
  const one = day.filter((t) => t.keys.length);
  const ends = new Map<string, AircraftTrack>();
  const starts = new Map<string, AircraftTrack>();
  for (const t of one) {
    if (t.keys.at(-1)!.t >= endS - 1e-6) ends.set(t.reg, t);
    if (t.keys[0]!.t <= wrapS + 1e-6) starts.set(t.reg, t);
  }
  const first = one.map((t) => ({
    ...t,
    id: t.id + 10_000_000,
    keys: t.keys.map((k) => ({ ...k, t: k.t - DAY_S })),
  }));
  const second: AircraftTrack[] = [];
  let joined = 0;
  for (const t of one) {
    const before = ends.get(t.reg);
    const at = t.keys[0]!;
    const last = before?.keys.at(-1);
    if (starts.get(t.reg) === t && before && last && Math.hypot(last.x - at.x, last.y - at.y) < 1) {
      // One stay: the first day's track (to the wrap) and this one (from it).
      const head = first.find((f) => f.id === before.id + 10_000_000)!;
      head.keys.push(...t.keys.filter((k) => k.t > wrapS + 1e-6));
      joined++;
    } else second.push(t);
  }
  const both = dockBridges(bridges, standPoints, [...first, ...second]);
  const figures = dockBridges(bridges, standPoints, one).figures;
  const atClock = (t: number) => (t >= DAY_S ? t - DAY_S : t);
  const events = both.events.map((list) => {
    const out: BridgeTransition[] = [];
    const stateAt = (t: number): BridgeTransition | null => {
      let last: BridgeTransition | undefined;
      for (const e of list) if (e.changedS <= t) last = e;
      if (!last) return null;
      const from = bridgeProgress(last, t);
      if (from === 0 && last.target === 0) return null;
      return { ...last, from, changedS: t };
    };
    for (const t of [DAY_S, wrapS]) {
      const state = stateAt(t);
      if (state && !list.some((e) => e.changedS === t))
        out.push({ ...state, changedS: atClock(t) });
    }
    for (const e of list)
      if (e.changedS >= wrapS && e.changedS < endS)
        out.push({ ...e, changedS: atClock(e.changedS) });
    return out.sort((a, b) => a.changedS - b.changedS);
  });
  console.info(`cyclic day: ${joined} overnight aircraft joined across the wrap`);
  return { events, figures };
}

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
