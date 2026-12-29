import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { performance } from 'node:perf_hooks';
import process from 'node:process';
import { airportSchedules } from '../src/demand/flight-schedule';
import { compile } from '../src/network';
import { airsideRules, derivedAirsideCodes } from '../src/network/airside-codes';
import { openProject } from '../src/project/open';
import { aircraftStates, createAircraftFleet } from '../src/sim/aircraft';
import { createFlightOperations } from '../src/sim/flight-operations';
import { createGroundVehicles } from '../src/sim/ground-vehicles';
import {
  AIRPORT_FORMAT,
  AIRPORT_KIND,
  encodeHour,
  FLAG,
  KeyframeRecorder,
  type AircraftKey,
  type AircraftManifestRun,
  type AircraftTrack,
  type AirportManifest,
  type VehicleKey,
  type VehicleTrack,
} from '../src/tiled/layers/aircraft/format';

// TASK-579 (docs/decisions/2026-12-26-fra-aircraft.md): an airport's whole flight day, offline,
// for the tiled page to replay. The unit's project is opened and compiled whole (its service roads
// are the ground vehicles' lanes), and the app's aircraft fleet, flight operations and ground
// vehicles run from 00:00 to 24:00 at the engine's 0.1 s, seeded. Every simulated second each
// aircraft's, vehicle's and baggage cart's pose is a sample for its keyframes
// (src/tiled/layers/aircraft/format.ts); each approach and climb-out is drawn on from the sim's
// 10 km to `--air` km. Out: `airport/manifest.json` and an hour file a hour with tracks.
//   node --max-old-space-size=16000 --experimental-strip-types --import ./bench/register.ts \
//     bench/fra-flight-day.ts --project <unit dir> --out <dir> [--seed 1] [--daily N] [--hours 24]
//     [--air 20] [--wind HH:MM/FROM/KT ...]
//     [--rederive-codes] [--wrap 3] [--cyclic] [--pass-held]
// --wrap H (TASK-587, docs/decisions/2026-12-26-day-traffic.md): the run goes on H hours past
// 24:00 (the schedule's carry-outs parked through the night), and the clock's hours before H are
// written from it, a day later: the evening goes on past midnight with the same aircraft and
// vehicles, and the day's one seam is at H, in the curfew (as the cars' at 03:00).
// --cyclic (TASK-591, docs/decisions/2026-12-27-fra-night-seam.md; with --wrap): the day repeats,
// so the seam at H is none. Each overnight carry-out is its pair's carry-in a day later (its
// registration, the night on the carry-in's stand at the start), the day's delayed movements still
// go in the curfew, no tug stands at a nose from the start, and a vehicle stuck 10 minutes leaves.
// The manifest's `run.seam` compares the run at H with the run at 24 h + H.
// --pass-held (TASK-715, docs/decisions/2026-12-28-fra-ground.md): ground vehicles pass aircraft
// held where they stand (a push the start order refuses, an aircraft standing still in a queue)
// instead of queueing behind them on the service lanes (`passHeld`).
// --daily: fixed-wing movements in place of the airport profile's. --wind: the wind from that time
// (repeatable), to run the other configuration for part of the day. --rederive-codes: the inferred
// stand and taxi edge codes again by today's rules (`derivedAirsideCodes`, as the editor does), for
// a unit imported before them (the A2 units predate TASK-579's MARS stands and alternative centre
// lines); a generated stand keeps its code (the code it was laid out for is not stored).

const args = process.argv.slice(2);
const flag = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? undefined : args[at + 1];
};
const all = (name: string) => args.flatMap((a, i) => (a === `--${name}` ? [args[i + 1]!] : []));
const projectDir = flag('project');
const out = flag('out');
if (!projectDir || !out) throw new Error('Expected --project <unit dir> and --out <dir>');
const seed = Number(flag('seed') ?? 1);
const hours = Number(flag('hours') ?? 24);
const wrapH = Number(flag('wrap') ?? 0);
const cyclic = args.includes('--cyclic');
const passHeld = args.includes('--pass-held');
if (cyclic && !wrapH) throw new Error('--cyclic needs --wrap: the clock hours before it');
const airM = Number(flag('air') ?? 20) * 1000;
const winds = all('wind').map((w) => {
  const [clock, from, kt] = w.split('/');
  const [h, m] = clock!.split(':').map(Number);
  return { timeS: h! * 3600 + m! * 60, wind: { fromDeg: Number(from), speedKt: Number(kt) } };
});

const started = performance.now();
const elapsed = () => Math.round((performance.now() - started) / 1000);
const read = (f: string) => gunzipSync(readFileSync(`${projectDir}/${f}.gz`)).toString('utf8');
const rederive = args.includes('--rederive-codes');
// The context (its buildings) only where the codes are derived again.
const opened = await openProject(read('core.cityflows.json'), {
  tile: async (f) => read(f),
  ...(rederive ? {} : { later: () => {} }),
});
if (!opened.ok) throw new Error(`${opened.file}: ${opened.error}`);
const { city } = opened.project;
if (rederive) {
  const airport = city.airport!;
  const codes = derivedAirsideCodes(
    city,
    airport,
    Object.values(airport.stands).flatMap((s) => (s.provenance.source === 'osm' ? [s.id] : [])),
    Object.values(airport.edges).flatMap((e) =>
      e.kind === 'lead_in' || e.kind === 'runway' ? [] : [e.id],
    ),
  );
  let stands = 0,
    edges = 0;
  const setEdge = (id: string, code: (typeof airport.edges)[string]['maxCode']) => {
    const edge = airport.edges[id]!;
    if (edge.maxCode === code) return;
    edges++;
    edge.maxCode = code;
    if (edge.provenance.inferred?.includes('widthM'))
      edge.widthM = airsideRules.taxiwayWidthM[code ?? 'A'];
  };
  for (const [id, code] of codes.stands) {
    const stand = airport.stands[id]!;
    if (stand.maxCode !== code) stands++;
    stand.maxCode = code;
    // A lead-in edge takes its stand's code, as the import gives it.
    for (const edge of stand.leadIn) setEdge(edge, code);
  }
  for (const [id, code] of codes.edges) setEdge(id, code);
  console.info(`codes derived again: ${stands} stands, ${edges} edges changed`);
}
const result = compile(city);
if (!result.ok || !result.compiled.airside) throw new Error('The unit has no compiled airside');
const graph = result.compiled.airside;
const icao = graph.icao ?? '';
const daily = flag('daily');
const profile = airportSchedules[icao];
if (daily !== undefined) {
  if (!profile) throw new Error(`${icao} has no schedule profile to size`);
  (profile as { dailyMovements?: number }).dailyMovements = Number(daily);
}
console.info(`${elapsed()} s: ${icao} compiled, ${graph.stands.length} stands`);

const fleet = createAircraftFleet(graph, seed, cyclic ? { yieldUnstarted: true } : {});
const operations = createFlightOperations(fleet, seed, 0, undefined, cyclic ? { cyclic: {} } : {});
const ground = createGroundVehicles(
  result.compiled,
  {
    snapshot: () => fleet.snapshot(),
    movementSpace: () => fleet.movementSpace(),
    drainTurnarounds: () => operations.drainTurnarounds(),
  },
  {
    ...(cyclic ? { startTugs: false, stuckLeaveS: 600 } : {}),
    ...(passHeld ? { passHeld: true } : {}),
  },
);
console.info(`${elapsed()} s: operations ready, ${operations.metrics().scheduled} movements`);

// Positions from the middle of the first runway (the page places the heights above the ground
// there, as the app's scene does).
const runway = graph.runways[0]!;
const middle = runway.line[Math.floor(runway.line.length / 2)]!;
const origin = { x: Math.round(middle.x), y: Math.round(middle.y) };

const aircraftTolerance = {
  positionM: 0.25,
  heightM: 0.3,
  headingRad: 0.008,
  attitudeRad: 0.004,
  gear: 0.03,
  speedMps: 0.5,
};
const vehicleTolerance = { positionM: 0.25, headingRad: 0.02, speedMps: 0.5 };
const stateIndex = new Map(aircraftStates.map((s, i) => [s as string, i]));

const planes = new Map<number, AircraftTrack & { rec: KeyframeRecorder<AircraftKey> }>();
const vehicles = new Map<string, VehicleTrack & { rec: KeyframeRecorder<VehicleKey> }>();
const finishedPlanes: AircraftTrack[] = [];
const finishedVehicles: VehicleTrack[] = [];

// Each hour: aircraft seen, ground vehicles active, the stuck and the gridlock rule of
// bench/airside-delay.ts (TASK-329: 3 or more aircraft stuck 5 min with no movement for 30 min).
const hourly: Record<string, unknown>[] = [];
let lastLanded = 0,
  lastDeparted = 0,
  lastProgressS = 0,
  peakStuck = 0,
  peakAircraft = 0,
  peakVehicles = 0;
const gridlocks: number[] = [];
/** TASK-715: the ground vehicles' queues, every 10 s: the most standing still 60 s or more on
 * their way, and the longest line of them each held by the next (`blockedBy`). */
const vehicleQueue = { peakStill60: 0, peakAtS: 0, longestLine: 0, lineAtS: 0 };
function sampleQueues(timeS: number) {
  const rows = ground.inspect();
  const still = rows.filter((r) => r.stoppedS > 0 && timeS - r.stoppedS >= 60);
  if (still.length > vehicleQueue.peakStill60)
    Object.assign(vehicleQueue, { peakStill60: still.length, peakAtS: timeS });
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const r of still) {
    let n = 0;
    const seen = new Set<number>();
    for (let c = r as (typeof rows)[number] | undefined; c && c.stoppedS > 0 && !seen.has(c.id);) {
      seen.add(c.id);
      n++;
      c = byId.get(c.blockedBy);
    }
    if (n > vehicleQueue.longestLine)
      Object.assign(vehicleQueue, { longestLine: n, lineAtS: timeS });
  }
}
const stillSince = new Map<number, number>();

function sample(timeS: number) {
  const seenPlanes = new Set<number>();
  const poses = fleet.snapshot();
  for (const pose of poses) {
    seenPlanes.add(pose.id);
    let track = planes.get(pose.id);
    if (!track) {
      track = {
        id: pose.id,
        type: pose.typeId,
        reg: pose.registration,
        keys: [],
        rec: new KeyframeRecorder<AircraftKey>(aircraftTolerance),
      };
      planes.set(pose.id, track);
    }
    const v = pose.visual ?? {
      ...pose,
      pitch: 0,
      roll: 0,
      steering: 0,
      gear: pose.gearDown ? 1 : 0,
    };
    track.rec.add({
      t: timeS,
      x: v.x,
      y: v.y,
      h: v.heightM,
      heading: v.heading,
      pitch: v.pitch,
      roll: v.roll,
      steering: v.steering,
      gear: v.gear,
      speed: pose.speedMps,
      state: stateIndex.get(pose.state)!,
      flags:
        (pose.enginesRunning ? FLAG.engines : 0) |
        (pose.onRunway ? FLAG.onRunway : 0) |
        (pose.airborne ? FLAG.airborne : 0) |
        (pose.gearDown ? FLAG.gearDown : 0),
    });
    const moving = pose.speedMps > 0.1 || pose.airborne;
    const away = pose.state !== 'parked' && pose.state !== 'ready-for-pushback';
    if (moving || !away) stillSince.delete(pose.id);
    else if (!stillSince.has(pose.id)) stillSince.set(pose.id, timeS);
  }
  for (const [id, track] of planes)
    if (!seenPlanes.has(id)) {
      finishedPlanes.push({ id, type: track.type, reg: track.reg, keys: track.rec.finish() });
      planes.delete(id);
      stillSince.delete(id);
    }
  const seenVehicles = new Set<string>();
  const add = (key: string, base: Omit<VehicleTrack, 'keys'>, k: VehicleKey) => {
    seenVehicles.add(key);
    let track = vehicles.get(key);
    if (!track) {
      track = { ...base, keys: [], rec: new KeyframeRecorder<VehicleKey>(vehicleTolerance) };
      vehicles.set(key, track);
    }
    track.rec.add(k);
  };
  const vehiclePoses = ground.snapshot();
  for (const v of vehiclePoses) {
    add(
      `${v.id}`,
      { id: v.id, kind: v.kind, parent: -1, slot: 0 },
      {
        t: timeS,
        x: v.x,
        y: v.y,
        heading: v.heading,
        speed: v.speedMps,
        attached: v.attachedTo,
      },
    );
    v.carts.forEach((c, slot) =>
      add(
        `${v.id}:${slot}`,
        { id: v.id, kind: 'cart', parent: v.id, slot },
        {
          t: timeS,
          x: c.x,
          y: c.y,
          heading: c.heading,
          speed: v.speedMps,
          attached: -1,
        },
      ),
    );
  }
  for (const [key, track] of vehicles)
    if (!seenVehicles.has(key)) {
      const { rec, ...rest } = track;
      finishedVehicles.push({ ...rest, keys: rec.finish() });
      vehicles.delete(key);
    }
  peakAircraft = Math.max(peakAircraft, poses.length);
  peakVehicles = Math.max(peakVehicles, vehiclePoses.length);
  const m = fleet.metrics();
  if (m.landed !== lastLanded || m.departed !== lastDeparted) lastProgressS = timeS;
  lastLanded = m.landed;
  lastDeparted = m.departed;
  let stuck5 = 0;
  for (const since of stillSince.values()) if (timeS - since >= 300) stuck5++;
  peakStuck = Math.max(peakStuck, stuck5);
  if (stuck5 >= 3 && timeS - lastProgressS >= 1800 && gridlocks.at(-1) !== lastProgressS)
    gridlocks.push(lastProgressS);
  return { aircraft: poses.length, vehicles: vehiclePoses.length, stuck5 };
}

// TASK-591: the apron at the seam, at the run's H and at 24 h + H, for `run.seam`.
type SeamPose = { reg: string; type: string; x: number; y: number; heading: number };
const seamAt = () => ({
  aircraft: fleet.snapshot().map((p): SeamPose => {
    const v = p.visual ?? p;
    return { reg: p.registration, type: p.typeId, x: v.x, y: v.y, heading: v.heading };
  }),
  vehicles: ground.snapshot().map((v) => ({ id: v.id, kind: v.kind, x: v.x, y: v.y })),
});
let seamStart: ReturnType<typeof seamAt> | null = null;
let seamEnd: ReturnType<typeof seamAt> | null = null;
let lastMovementS = 0;

const endS = (hours + wrapH) * 3600;
let windAt = 0;
let last = { aircraft: 0, vehicles: 0, stuck5: 0 };
for (let step = 0; step <= endS * 10; step++) {
  const timeS = step / 10;
  while (windAt < winds.length && winds[windAt]!.timeS <= timeS)
    operations.setWind(winds[windAt++]!.wind);
  operations.step(timeS);
  fleet.step(timeS);
  ground.step(timeS);
  if (step % 100 === 0) sampleQueues(timeS);
  if (step % 10 === 0) {
    const m = fleet.metrics();
    if (m.landed !== lastLanded || m.departed !== lastDeparted) lastMovementS = timeS;
    last = sample(timeS);
  }
  if (wrapH && step === wrapH * 36_000) seamStart = seamAt();
  if (wrapH && step === endS * 10) seamEnd = seamAt();
  if (step % 36_000 === 0 && step > 0) {
    const row = {
      hour: timeS / 3600,
      wallS: elapsed(),
      ...last,
      flights: operations.metrics(),
      fleet: fleet.metrics(),
      ground: (({ visits, served, late, missed, dropped, stuck, withdrawn, cleared }) => ({
        visits,
        served,
        late,
        missed,
        dropped,
        stuck,
        withdrawn,
        cleared,
      }))(ground.metrics()),
    };
    hourly.push(row);
    console.info(JSON.stringify(row));
  }
}
for (const [id, track] of planes)
  finishedPlanes.push({ id, type: track.type, reg: track.reg, keys: track.rec.finish() });
for (const track of vehicles.values()) {
  const { rec, ...rest } = track;
  finishedVehicles.push({ ...rest, keys: rec.finish() });
}

/** The approach drawn back and the climb-out drawn on, straight along the first and last
 * heading, from the sim's 10 km to `airM` from the runway: the glide path's 3 degrees in, the
 * climb's last gradient out (at least 5 %), gear up. */
const approach = stateIndex.get('approach')!;
const climb = stateIndex.get('climb')!;
let drawnIn = 0,
  drawnOut = 0;
for (const track of finishedPlanes) {
  const first = track.keys[0]!;
  const lastKey = track.keys.at(-1)!;
  const awayM = (k: AircraftKey) =>
    Math.min(
      ...graph.runways.flatMap((r) =>
        [r.line[0]!, r.line.at(-1)!].map((e) => Math.hypot(k.x - e.x, k.y - e.y)),
      ),
    );
  if (first.state === approach && first.flags & FLAG.airborne) {
    const d = airM - awayM(first);
    if (d > 0) {
      const c = Math.cos(first.heading),
        s = Math.sin(first.heading);
      const speed = Math.max(first.speed, 70);
      track.keys.unshift({
        ...first,
        t: first.t - d / speed,
        x: first.x - c * d,
        y: first.y - s * d,
        h: first.h + d * Math.tan((3 * Math.PI) / 180),
        gear: 0,
        speed,
        flags: first.flags & ~FLAG.gearDown,
      });
      drawnIn++;
    }
  }
  if (lastKey.state === climb && lastKey.flags & FLAG.airborne && track.keys.length >= 2) {
    const d = airM - awayM(lastKey);
    const before = track.keys.at(-2)!;
    const run = Math.hypot(lastKey.x - before.x, lastKey.y - before.y);
    const gradient = Math.max(0.05, Math.min(0.15, run > 1 ? (lastKey.h - before.h) / run : 0.08));
    if (d > 0) {
      const c = Math.cos(lastKey.heading),
        s = Math.sin(lastKey.heading);
      const speed = Math.min(130, Math.max(lastKey.speed, 80) * 1.15);
      track.keys.push({
        ...lastKey,
        t: lastKey.t + d / ((speed + lastKey.speed) / 2),
        x: lastKey.x + c * d,
        y: lastKey.y + s * d,
        h: lastKey.h + d * gradient,
        pitch: lastKey.pitch * 0.6,
        gear: 0,
        speed,
        flags: lastKey.flags & ~FLAG.gearDown,
      });
      drawnOut++;
    }
  }
}

/** TASK-591: whether the apron at 24 h + H is the apron at H: the same registrations, each
 * within 1 m and 0.02 rad of where it was, and the same vehicles. */
function seamFigures() {
  if (!seamStart || !seamEnd) return undefined;
  const before = new Map(seamEnd.aircraft.map((p) => [p.reg, p]));
  let same = 0,
    maxMoveM = 0,
    maxTurnRad = 0;
  const moved: string[] = [];
  for (const p of seamStart.aircraft) {
    const q = before.get(p.reg);
    if (!q) continue;
    const d = Math.hypot(p.x - q.x, p.y - q.y);
    const turn = Math.abs(
      Math.atan2(Math.sin(p.heading - q.heading), Math.cos(p.heading - q.heading)),
    );
    maxMoveM = Math.max(maxMoveM, d);
    maxTurnRad = Math.max(maxTurnRad, turn);
    if (d <= 1 && turn <= 0.02 && p.type === q.type) same++;
    else moved.push(p.reg);
  }
  const startRegs = new Set(seamStart.aircraft.map((p) => p.reg));
  return {
    atS: wrapH * 3600,
    aircraftEnd: seamEnd.aircraft.length,
    aircraftStart: seamStart.aircraft.length,
    same,
    maxMoveM: Math.round(maxMoveM * 1000) / 1000,
    maxTurnRad: Math.round(maxTurnRad * 10000) / 10000,
    moved,
    onlyAtEnd: seamEnd.aircraft
      .filter((p) => !startRegs.has(p.reg))
      .map((p) => `${p.reg} ${p.type}`),
    onlyAtStart: seamStart.aircraft
      .filter((p) => !before.has(p.reg))
      .map((p) => `${p.reg} ${p.type}`),
    vehiclesEnd: seamEnd.vehicles.length,
    vehiclesStart: seamStart.vehicles.length,
    lastMovementS,
  };
}

/** TASK-715 (docs/decisions/2026-12-28-fra-ground.md): the movements in the curfew, as the
 * flight board has them at the run's end: an arrival at its landing, a departure at its
 * off-block; the planned time and when it went, and the lateness the schedule gave it
 * (`curfewLate`), if any: the others are the day's own delays. */
function curfewMovements() {
  const curfew = profile?.curfew;
  if (!curfew) return undefined;
  const board = operations.board(endS);
  const inCurfew = (s: number) => {
    const t = ((s % 86400) + 86400) % 86400;
    return curfew.startS < curfew.endS
      ? t >= curfew.startS && t < curfew.endS
      : t >= curfew.startS || t < curfew.endS;
  };
  return (['arrival', 'departure'] as const).flatMap((kind) =>
    (kind === 'arrival' ? board.arrivals : board.departures).flatMap((m) => {
      const done = m.state === (kind === 'arrival' ? 'arrived' : 'departed');
      if (!done || m.delayS === null || !inCurfew(m.timeS + m.delayS)) return [];
      return [
        {
          kind,
          flight: m.id,
          type: m.typeId,
          reg: m.registration ?? null,
          plannedS: Math.round(m.timeS),
          atS: Math.round(m.timeS + m.delayS),
          ...(m.lateS !== undefined && { scheduledLateS: m.lateS }),
        },
      ];
    }),
  );
}

const flights = operations.metrics();
const run: AircraftManifestRun = {
  seed,
  schedule: icao in airportSchedules ? icao : 'large-airport default',
  dailyMovements: profile?.dailyMovements ?? null,
  scheduled: flights.scheduled,
  completed: flights.completed,
  meanDelayS: Math.round(flights.meanDelayS),
  worstDelayS: Math.round(flights.worstDelayS),
  diverted: flights.diverted,
  held: flights.held,
  tows: flights.tows,
  fleet: fleet.metrics(),
  ground: ground.metrics(),
  peakAircraft,
  peakVehicles,
  peakStuck5: peakStuck,
  vehicleQueue,
  gridlocks,
  transitions: fleet.runwayTransitions(),
  approachesDrawnIn: drawnIn,
  climbsDrawnOut: drawnOut,
  aircraftTracks: finishedPlanes.length,
  vehicleTracks: finishedVehicles.length,
  aircraftKeys: finishedPlanes.reduce((n, t) => n + t.keys.length, 0),
  vehicleKeys: finishedVehicles.reduce((n, t) => n + t.keys.length, 0),
  wallS: elapsed(),
  winds: winds.map(({ timeS, wind }) => ({ timeS, ...wind })),
  ...(wrapH ? { wrapS: wrapH * 3600 } : {}),
  ...(cyclic ? { cyclic: true, seam: seamFigures() } : {}),
  ...(passHeld ? { passHeld: true } : {}),
  curfewMovements: curfewMovements(),
};
const dir = `${out}/airport`;
mkdirSync(dir, { recursive: true });
const manifest: AirportManifest = {
  kind: AIRPORT_KIND,
  format: AIRPORT_FORMAT,
  icao,
  origin,
  hours: {},
  run,
};
finishedPlanes.sort((a, b) => a.id - b.id);
finishedVehicles.sort((a, b) => a.id - b.id || a.slot - b.slot);
// Hours past the day's end (a climb-out drawn on past 24:00) are not written: the page wraps.
// TASK-587: with --wrap, the hours before it are the run's a day later (its keys a day earlier).
const dayEarlier = <T extends { keys: { t: number }[] }>(tracks: T[]) =>
  tracks.map((track) => ({ ...track, keys: track.keys.map((k) => ({ ...k, t: k.t - 86400 })) }));
const nextPlanes = wrapH ? dayEarlier(finishedPlanes) : [];
const nextVehicles = wrapH ? dayEarlier(finishedVehicles) : [];
for (let hour = 0; hour < 24; hour++) {
  const next = hour < wrapH;
  const bytes = encodeHour(
    hour,
    origin,
    next ? nextPlanes : finishedPlanes,
    next ? nextVehicles : finishedVehicles,
  );
  if (!bytes) continue;
  const gz = gzipSync(bytes, { level: 9 });
  const name = String(hour).padStart(2, '0');
  writeFileSync(`${dir}/${name}.bin.gz`, gz);
  const meta = JSON.parse(
    new TextDecoder().decode(bytes.subarray(8, 8 + new DataView(bytes.buffer).getUint32(4, true))),
  ) as { meta: { aircraft: unknown[]; vehicles: unknown[] } };
  manifest.hours[name] = {
    bytes: gz.byteLength,
    aircraft: meta.meta.aircraft.length,
    vehicles: meta.meta.vehicles.length,
  };
}
writeFileSync(`${dir}/manifest.json`, `${JSON.stringify(manifest, null, 1)}\n`);
console.info(
  JSON.stringify({ ...run, transitions: fleet.runwayTransitions().length, ground: undefined }),
);
console.info(`${elapsed()} s: written to ${dir}`);
