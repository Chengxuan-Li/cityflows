import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { probeMorning } from './import-probe';
import { compile } from '../src/network';
import { keepClearZones } from '../src/network/keep-clear';
import { openProject } from '../src/project/open';
import { markRings, type WaitLink } from '../src/sim/debug-snapshot';
import type { SimParams } from '../src/schema';
import type { TrafficEngine } from '../src/sim/types';

// TASK-435: where a bundled city's day jams. Runs the day as `probeMorning` does (07:00, the
// generated population, mode choice on) and appends one JSON line per simulated minute: the
// counts, every car that has stood for 30 s with what it waits for, the rings of that wait-for
// graph and the respawns of the minute. The last line is the summary.
//   node --experimental-strip-types --import ./bench/register.ts bench/day-jam.ts <out.jsonl>
//     [--city munich] [--scale 0.15] [--seed 1] [--from 7] [--until 24] [--choice on|off]
//     [--transit off|on] [--buses on|off] [--driver <setting>]
// TASK-490: `--from` starts the day later, `--transit on` drives the bus lines of the city's plan (as
// `day-run`'s) and a bus's rows say `bus`; `--driver` turns a driver setting on. TASK-491: `--buses on`
// is the same as `--transit on` and also lists every bus each minute.
// The wait-for graph is read from outside (positions, routes and the intersection decisions), so
// a head's blockers are the stopped cars at the place its rule looked at: the conflicting
// movement's, or the tail of each lane its path leaves by. Rings are the strongly connected
// parts, so a car with several blockers counts as waiting for all of them.

const [out, ...rest] = process.argv.slice(2);
if (!out) throw new Error('Usage: day-jam.ts <out.jsonl> [options]');
const option = (name: string, fallback: string) => {
  const i = rest.indexOf(`--${name}`);
  return i < 0 ? fallback : rest[i + 1]!;
};
const cityId = option('city', 'munich');
const scale = Number(option('scale', '0.15'));
const seed = Number(option('seed', '1'));
const untilS = Number(option('until', '24')) * 3600;
const fromS = Number(option('from', '7')) * 3600;
const transit = option('transit', 'off');
if (transit !== 'on' && transit !== 'off') throw new Error('--transit is on or off');
const opened = await openProject(
  readFileSync(`fixtures/projects/${cityId}.cityflows.json`, 'utf8'),
);
if (!opened.ok) throw new Error(opened.error);
const { city } = opened.project;
const result = compile(city);
if (!result.ok) throw new Error('The project does not compile');
const { compiled } = result;
const zones = keepClearZones(compiled, true);
writeFileSync(out, '');
const write = (line: object) => appendFileSync(out, JSON.stringify(line) + '\n');

type Decision = { atS: number; movement: number; reason: string; other: number };
const last = new Map<number, Decision>();
let counts = new Map<number, Record<string, number>>();
let nowS = fromS;
const still = new Map<number, { lane: number; x: number; y: number; sinceS: number }>();
const respawns = new Map<number, number>();
let fading = new Map<number, object>();
let events: object[] = [];
let tick = 0;

type Car = {
  id: number;
  lane: number;
  at: number;
  ageS: number;
  length: number;
  bus: boolean;
  state: number;
  speed: number;
};
const movementOfField = (field: number) => compiled.movements[-field - 1]!;
const laneName = (field: number) =>
  field >= 0 ? compiled.lanes[field]!.id : movementOfField(field).id;

function cars(engine: TrafficEngine) {
  const snap = engine.snapshot();
  const fields = new Map<number, Car[]>();
  for (const [i, id] of snap.id.entries()) {
    const lane = snap.lane[i]!;
    if (lane === -2147483648) continue;
    const detail = engine.inspect(id)!;
    const car: Car = {
      id,
      lane,
      at: detail.positionM,
      ageS: snap.timeS - (still.get(id)?.sinceS ?? snap.timeS),
      length: { car: 4.5, van: 5.5, truck: 12, bus: 12 }[detail.vehicleClass],
      bus: detail.vehicleClass === 'bus',
      state: snap.state[i]!,
      speed: snap.speed[i]!,
    };
    const list = fields.get(lane);
    if (list) list.push(car);
    else fields.set(lane, [car]);
  }
  for (const list of fields.values()) list.sort((a, b) => b.at - a.at);
  return fields;
}

/** TASK-491: where every bus is, with the lane's cars ahead of it (`--buses on`). */
function buses(engine: TrafficEngine) {
  const snap = engine.snapshot();
  const fields = cars(engine);
  const rows: object[] = [];
  for (const [i, id] of snap.id.entries()) {
    const detail = engine.inspect(id);
    if (!detail?.bus) continue;
    const lane = snap.lane[i]!;
    const list = fields.get(lane) ?? [];
    const k = list.findIndex((c) => c.id === id);
    rows.push({
      id,
      line: detail.bus.line,
      run: detail.bus.run,
      next: detail.bus.nextStop,
      lane: lane === -2147483648 ? null : laneName(lane),
      at: Math.round(detail.positionM * 10) / 10,
      speed: Math.round(snap.speed[i]! * 10) / 10,
      age: Math.round(snap.timeS - (still.get(id)?.sinceS ?? snap.timeS)),
      queueIndex: k,
      laneCars: list.length,
    });
  }
  return rows;
}

/** What each car that has stood for `minAgeS` waits for, with the stopped cars in its way. */
function waits(engine: TrafficEngine, minAgeS: number) {
  const fields = cars(engine);
  const tail = (field: number) => fields.get(field)?.at(-1);
  const standing = (car: Car | undefined) =>
    car && (car.speed < 0.1 || car.state !== 1) ? car : undefined;
  const rows: Record<string, unknown>[] = [];
  const links: WaitLink[] = [];
  for (const list of fields.values())
    for (const [i, car] of list.entries()) {
      if (car.ageS < minAgeS) continue;
      const detail = engine.inspect(car.id)!;
      const blockers = new Set<number>();
      const block = (field: number) => {
        for (const other of fields.get(field) ?? []) if (standing(other)) blockers.add(other.id);
      };
      const row: Record<string, unknown> = {
        id: car.id,
        lane: laneName(car.lane),
        at: Math.round(car.at * 10) / 10,
        age: Math.round(car.ageS),
        len: car.length,
        ...(car.bus && { bus: true }),
      };
      if (car.state !== 1) row.kind = 'arriving';
      else if (i > 0) {
        row.kind = 'queue';
        const ahead = list[i - 1]!;
        row.gap = Math.round((ahead.at - ahead.length - car.at) * 10) / 10;
        if (standing(ahead)) blockers.add(ahead.id);
      } else if (car.lane < 0) {
        row.kind = 'on-movement';
        const movement = movementOfField(car.lane);
        const next = standing(tail(movement.toLane));
        if (next) blockers.add(next.id);
        for (const m of movement.conflicts) block(-m - 1);
        row.exit = compiled.lanes[movement.toLane]!.id;
      } else {
        const lane = compiled.lanes[car.lane]!;
        const decision = last.get(car.id - 1);
        const recent = decision && nowS - decision.atS < 1 ? decision : undefined;
        const route = detail.route;
        const step = route ? route.roads.indexOf(lane.road) : -1;
        const movement = compiled.movements[recent?.movement ?? route?.movements[step] ?? -1];
        row.kind = recent ? recent.reason : 'no-request';
        row.toStop = Math.round((lane.stopM - car.at) * 10) / 10;
        row.counts = counts.get(car.id - 1);
        row.zone = zones[car.lane]!.find((z) => car.at <= z.fromM && z.fromM - car.at < 1.5)?.kind;
        if (movement) {
          const group = compiled.nodes[movement.node]!.group;
          row.movement = movement.id;
          row.wrongLane = movement.fromLane !== car.lane || undefined;
          row.node = compiled.nodes[movement.node]!.id;
          row.signal = !!compiled.nodes[movement.node]!.signal || undefined;
          row.group = group;
          // The lanes its path leaves by: through its junction group, when it has one.
          const path = [movement];
          if (group !== undefined && route)
            for (let k = step + 1; k < route.movements.length; k++) {
              if (compiled.roads[compiled.lanes[path.at(-1)!.toLane]!.road]!.group !== group) break;
              path.push(compiled.movements[route.movements[k]!]!);
            }
          row.exit = path.map((m) => compiled.lanes[m.toLane]!.id);
          if (!recent || recent.reason === 'exit-full' || recent.reason === 'box') {
            for (const m of path) {
              block(-m.idx - 1);
              const end = standing(tail(m.toLane));
              if (end && end.at - end.length < car.length + 8) blockers.add(end.id);
              if (recent?.reason !== 'exit-full') for (const c of m.conflicts) block(-c - 1);
            }
            // A car admitted to the group holds its whole path: its inner lanes and movements.
            if (recent?.reason === 'box' && group !== undefined)
              for (const field of fields.keys())
                if (
                  (field < 0
                    ? compiled.nodes[movementOfField(field).node]!.group
                    : compiled.roads[compiled.lanes[field]!.road]!.group) === group
                )
                  block(field);
          }
        }
        if (recent && recent.other >= 0) {
          const other = compiled.movements[recent.other]!;
          row.other = other.id;
          block(-other.idx - 1);
          if (recent.reason === 'approach') {
            const first = standing(fields.get(other.fromLane)?.[0]);
            if (first) blockers.add(first.id);
          }
        }
      }
      blockers.delete(car.id);
      row.by = [...blockers];
      rows.push(row);
      for (const to of blockers) links.push({ from: car.id, to, ring: false });
    }
  const old = new Set(rows.map((r) => r.id));
  markRings(links);
  const ring = new Set(links.flatMap((l) => (l.ring ? [l.from, l.to] : [])));
  for (const row of rows) if (ring.has(row.id as number) && old.has(row.id)) row.ring = true;
  return rows;
}

const started = performance.now();
const m = probeMorning(city, compiled, scale, {
  demandSeed: seed,
  startS: fromS,
  untilS,
  endS: untilS,
  modeChoice: option('choice', 'on') === 'on',
  busService: transit === 'on' || option('buses', 'off') === 'on',
  ...(rest.includes('--driver') && {
    driver: [option('driver', '') as keyof SimParams['driver']],
  }),
  intersectionObserver(id, movement, reason, other) {
    last.set(id, { atS: nowS, movement: movement.idx, reason, other: other?.idx ?? -1 });
    let c = counts.get(id);
    if (!c) counts.set(id, (c = {}));
    c[reason] = (c[reason] ?? 0) + 1;
  },
  observe(engine) {
    nowS = engine.timeS;
    if (++tick % 20) return;
    const snap = engine.snapshot();
    const seen = new Map<number, number>();
    for (const [i, id] of snap.id.entries()) {
      seen.set(id, i);
      const [lane, x, y] = [snap.lane[i]!, snap.x[i]!, snap.y[i]!];
      const before = still.get(id);
      if (!before || before.lane !== lane || before.x !== x || before.y !== y)
        still.set(id, { lane, x, y, sinceS: snap.timeS });
    }
    // Cars about to respawn: their rows just before; a respawn counts once the car has left.
    const nowFading = new Map<number, object>();
    const fresh = [...seen].some(([id, i]) => snap.fade[i]! < 1 && !fading.has(id));
    const rows = fresh ? waits(engine, 0) : [];
    for (const [id, i] of seen) {
      if (snap.fade[i]! >= 1) continue;
      nowFading.set(id, fading.get(id) ?? rows.find((r) => r.id === id) ?? { id });
    }
    for (const [id, row] of fading) {
      if (nowFading.has(id)) continue;
      const detail = engine.inspect(id)!;
      if (detail.respawns > (respawns.get(id) ?? 0) || detail.failReason === 'gridlocked') {
        respawns.set(id, detail.respawns);
        events.push({ atS: Math.round(nowS), failed: detail.failReason, ...row });
      }
    }
    fading = nowFading;
    if (tick % 600) return;
    const metrics = engine.metrics();
    write({
      t: Math.round(nowS),
      wallS: Math.round((performance.now() - started) / 1000),
      ...metrics.trips,
      respawns: metrics.respawns,
      gridlocked: metrics.failedByReason.gridlocked,
      noParking: metrics.failedByReason.no_parking,
      events,
      stood: waits(engine, 30),
      buses: buses(engine),
    });
    events = [];
    counts = new Map();
  },
});
write({ summary: { ...m, walkLegs: undefined, modes: undefined, riders: undefined } });
