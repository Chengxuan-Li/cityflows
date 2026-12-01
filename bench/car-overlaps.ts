import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { headingAtDistance, pointAtDistance } from '../src/geo/polyline';
import type { Vec2 } from '../src/geo/vec2';
import { compile, type CompiledCity } from '../src/network';
import { gradeProfiles, laneHeightAt, levelClearanceM } from '../src/network/heights';
import { vehicleClasses } from '../src/schema';
import { boxesOverlap, type PlanBox } from '../src/sim/ground-vehicles';
import { parkedPose } from '../src/sim/manoeuvre';
import { DEFAULT_SIM_PARAMS } from '../src/sim/params';
import type { TrafficEngine } from '../src/sim/types';
import { openBundled } from './bundled-cities';
import { probeMorning } from './import-probe';

// TASK-447: car bodies that overlap, in every step of a bundled city's morning. Usage:
//   node --experimental-strip-types --import ./bench/register.ts bench/car-overlaps.ts
//     --city <id> --out <dir> [--scale 0.15] [--seed 1] [--from 7] [--to 10]   one run, as JSON
//   ... --report <dir>                                 the tables over the runs in a directory
//   ... --shots <dir> --city <id> --contact <n,n> --out <dir>   a picture of each of these contacts
// A contact is two bodies that overlap with each 0.1 m smaller a side, until 5 s without it. A body is
// a straight box: the front bumper where the snapshot has it, the rear one length back along the path
// driven (for a car that has just appeared, back along its lane); in a lane change both are shifted
// across as drawn. In a lot, a bay or a manoeuvre it is the box of the pose. Parked cars count against
// the others, not against each other. Surfaces `levelClearanceM` or more apart are two levels.

const MARGIN_M = 0.1;
const APART_S = 5;
const CELL_M = 8;
const { vehicleClasses: CLASSES, dtS: DT_S } = DEFAULT_SIM_PARAMS;
const classOf = (vclass: number) => CLASSES[vehicleClasses[vclass]!];

interface Body {
  id: number; // public id; a parked car is -1 - its space
  box: PlanBox; // full size
  /** Lane (>= 0) or movement (-1 - idx) the front is on; of a pose, its reference lane. */
  field: number;
  speed: number;
  /** In a lot, a bay or a manoeuvre, or parked: the box is a pose. */
  posed: boolean;
  lateralM: number;
  track?: Track;
}
/** The front's path, newest last; `s` is the distance driven, and `field` what it was driven on. */
interface Track {
  points: (Vec2 & { s: number; field: number })[];
  step: number;
  appearedS: number;
}
export interface CarState {
  id: number;
  lengthM: number;
  field: number;
  positionM: number;
  speed: number;
  state: string;
  phase: string | null;
  lateralM: number;
  respawns: number;
  aliveS: number;
  drivenM: number;
  origin: string;
  /** The fields under the body and how far behind the front each begins. */
  under: { field: number; fromM: number }[];
  /** How far behind the front, and on what field, the bodies meet. */
  atM: number;
  atField: number;
  leader: number;
  gapM: number;
  route: number[];
}
export interface Moment {
  timeS: number;
  depthM: number;
  heightM: number;
  at: Vec2;
  a: CarState;
  b: CarState;
}
export interface Contact {
  firstS: number;
  lastS: number;
  steps: number;
  standing: number; // steps in which neither moves (0.1 m/s)
  movementFront: boolean; // a front on a movement in some step
  onset: Moment;
  deepest: Moment & { boxes: (PlanBox & { id: number })[] };
}
export interface Run {
  city: string;
  fromH: number;
  toH: number;
  completed: number;
  meanDelayS: number;
  respawns: number;
  carSteps: number;
  levels: number; // pairs left out, on two levels
  contacts: Contact[];
}

const corners = (b: PlanBox): Vec2[] =>
  [
    [1, 1],
    [1, -1],
    [-1, -1],
    [-1, 1],
  ].map(([l, w]) => ({
    x: b.x + (Math.cos(b.heading) * l! * b.lengthM) / 2 - (Math.sin(b.heading) * w! * b.widthM) / 2,
    y: b.y + (Math.sin(b.heading) * l! * b.lengthM) / 2 + (Math.cos(b.heading) * w! * b.widthM) / 2,
  }));

/** How far one box must move to clear the other. */
function depth(a: PlanBox, b: PlanBox) {
  let least = Infinity;
  for (const heading of [a.heading, a.heading + Math.PI / 2, b.heading, b.heading + Math.PI / 2]) {
    const [nx, ny] = [Math.cos(heading), Math.sin(heading)];
    const [pa, pb] = [a, b].map((box) => corners(box).map((c) => c.x * nx + c.y * ny));
    least = Math.min(
      least,
      Math.max(...pa!) - Math.min(...pb!),
      Math.max(...pb!) - Math.min(...pa!),
    );
  }
  return least;
}

/** The middle of what two boxes share (Sutherland-Hodgman). */
function middle(a: PlanBox, b: PlanBox): Vec2 {
  let shape = corners(a);
  const clip = corners(b);
  for (let i = 0; i < 4; i++) {
    const [p, q] = [clip[i]!, clip[(i + 1) % 4]!];
    const side = (v: Vec2) => (q.x - p.x) * (v.y - p.y) - (q.y - p.y) * (v.x - p.x);
    const inner = Math.sign(side(b));
    const next: Vec2[] = [];
    shape.forEach((v, k) => {
      const w = shape[(k + 1) % shape.length]!;
      const [sv, sw] = [side(v) * inner, side(w) * inner];
      if (sv >= 0) next.push(v);
      if (sv * sw < 0) {
        const t = sv / (sv - sw);
        next.push({ x: v.x + (w.x - v.x) * t, y: v.y + (w.y - v.y) * t });
      }
    });
    if (!next.length) break;
    shape = next;
  }
  return {
    x: shape.reduce((sum, v) => sum + v.x, 0) / shape.length,
    y: shape.reduce((sum, v) => sum + v.y, 0) / shape.length,
  };
}

const shrunk = (box: PlanBox): PlanBox => ({
  ...box,
  lengthM: box.lengthM - 2 * MARGIN_M,
  widthM: box.widthM - 2 * MARGIN_M,
});

const cell = (x: number, y: number) => Math.floor(x / CELL_M) * 100003 + Math.floor(y / CELL_M);
function put(grid: Map<number, Body[]>, body: Body) {
  const key = cell(body.box.x, body.box.y);
  const list = grid.get(key);
  if (list) list.push(body);
  else grid.set(key, [body]);
}
/** A box is at most 12.3 m corner to corner, so two that meet have their middles within two cells. */
function* near(grid: Map<number, Body[]>, body: Body) {
  for (let i = -2; i <= 2; i++)
    for (let j = -2; j <= 2; j++)
      yield* grid.get(cell(body.box.x + i * CELL_M, body.box.y + j * CELL_M)) ?? [];
}

/** Follows the bodies of one run; `step` after each engine step. */
export function watch(compiled: CompiledCity) {
  const tracks = new Map<number, Track>();
  const open = new Map<string, Contact>();
  const contacts: Contact[] = [];
  const counts = { carSteps: 0, levels: new Set<string>() };
  const nodes = gradeProfiles(compiled).nodes;
  let steps = 0;
  const parked = new Map<number, Body>();
  const parkedGrid = new Map<number, Body[]>();
  let revision: number | undefined = -1;

  const height = (field: number, at: Vec2) =>
    field >= 0
      ? laneHeightAt(compiled, compiled.lanes[field]!, at)
      : nodes[compiled.movements[-field - 1]!.node]!;

  /** Points back from `positionM` on a lane, or on a movement and then its lane, for `lengthM`, oldest
   * first; before the lane straight on. */
  function behind(field: number, positionM: number, lengthM: number, s: number) {
    const move = field < 0 ? compiled.movements[-field - 1]! : undefined;
    const lane = compiled.lanes[move?.fromLane ?? field]!;
    const heading = headingAtDistance(lane.polyline, lane.cumulative, 0);
    const points: Track['points'] = [];
    for (let back = lengthM + 1; back >= 0; back -= 0.25) {
      const at = positionM - back;
      const onMove = move && at >= 0;
      const on = onMove ? move : lane;
      const along = onMove ? at : at + (move ? lane.lengthM : 0);
      const p = pointAtDistance(on.polyline, on.cumulative, Math.max(0, along));
      const out = Math.min(0, along);
      points.push({
        x: p.x + Math.cos(heading) * out,
        y: p.y + Math.sin(heading) * out,
        s: s - back,
        field: onMove ? field : lane.idx,
      });
    }
    return points;
  }

  function pointBack({ points }: Track, backM: number): Vec2 {
    const s = points.at(-1)!.s - backM;
    for (let i = points.length - 1; i > 0; i--) {
      const [a, b] = [points[i - 1]!, points[i]!];
      if (a.s > s) continue;
      const t = b.s > a.s ? (s - a.s) / (b.s - a.s) : 0;
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    }
    return points[0]!;
  }

  function fieldBack({ points }: Track, backM: number) {
    const s = points.at(-1)!.s - backM;
    return (points.find((p) => p.s >= s) ?? points.at(-1)!).field;
  }

  /** How far behind the front of `body` a point lies. */
  const backTo = ({ box }: Body, at: Vec2) =>
    box.lengthM / 2 -
    ((at.x - box.x) * Math.cos(box.heading) + (at.y - box.y) * Math.sin(box.heading));
  const fieldAt = (body: Body, at: Vec2) =>
    body.track && !body.posed
      ? fieldBack(body.track, Math.max(0, Math.min(body.box.lengthM, backTo(body, at))))
      : body.field;

  function describe(engine: TrafficEngine, body: Body, at: Vec2, timeS: number): CarState {
    const { box, track } = body;
    const detail = body.id > 0 ? engine.inspect(body.id) : null;
    const under: CarState['under'] = [];
    if (track && !body.posed)
      for (let back = 0; back <= box.lengthM; back += 0.1) {
        const field = fieldBack(track, back);
        if (under.at(-1)?.field !== field) under.push({ field, fromM: back });
      }
    return {
      id: body.id,
      lengthM: box.lengthM,
      field: body.field,
      positionM: detail?.positionM ?? 0,
      speed: body.speed,
      state: detail?.state ?? 'parked',
      phase: detail?.parkingPhase ?? null,
      lateralM: body.lateralM,
      respawns: detail?.respawns ?? 0,
      aliveS: track ? timeS - track.appearedS : 1e9,
      drivenM: track ? track.points.at(-1)!.s : 0,
      origin: detail?.originPlace ?? '',
      under,
      atM: backTo(body, at),
      atField: fieldAt(body, at),
      leader: 0,
      gapM: NaN,
      route: [],
    };
  }

  function bodyOf(
    engine: TrafficEngine,
    snapshot: ReturnType<TrafficEngine['snapshot']>,
    i: number,
  ): Body {
    const id = snapshot.id[i]!;
    const { lengthM, widthM } = classOf(snapshot.vclass[i]!);
    const front = { x: snapshot.x[i]!, y: snapshot.y[i]! };
    const heading = snapshot.heading[i]!;
    const posed = snapshot.poseLane![i]! >= 0;
    const field = posed ? snapshot.poseLane![i]! : snapshot.lane[i]!;
    const lateralM = snapshot.lateralM[i]!;
    let track = tracks.get(id);
    if (!track || track.step !== steps - 1)
      tracks.set(id, (track = { points: [], step: steps, appearedS: snapshot.timeS }));
    track.step = steps;
    const last = track.points.at(-1);
    const s = last ? last.s + Math.hypot(front.x - last.x, front.y - last.y) : 0;
    const rest = { id, field, speed: snapshot.speed[i]!, posed, lateralM, track };
    if (posed) {
      track.points = [];
      for (let back = lengthM + 1; back >= 0; back -= 0.25)
        track.points.push({
          x: front.x - Math.cos(heading) * back,
          y: front.y - Math.sin(heading) * back,
          s: s - back,
          field,
        });
    } else if (
      !last ||
      (field >= 0 &&
        last.field >= 0 &&
        field !== last.field &&
        compiled.lanes[field]!.road === compiled.lanes[last.field]!.road)
    )
      track.points = behind(field, engine.inspect(id)!.positionM, lengthM, last?.s ?? 0);
    else if (s > last.s || field !== last.field) track.points.push({ ...front, s, field });
    while (track.points.length > 2 && track.points[1]!.s < s - lengthM - 1) track.points.shift();
    const rear = posed
      ? { x: front.x - Math.cos(heading) * lengthM, y: front.y - Math.sin(heading) * lengthM }
      : pointBack(track, lengthM);
    const along = Math.atan2(front.y - rear.y, front.x - rear.x);
    let shift = 0;
    if (lateralM !== 0) {
      const lane = compiled.lanes[field]!;
      const from = compiled.lanes[lateralM > 0 ? lane.right : lane.left]!;
      const full = (lane.widthM + from.widthM) / 2;
      const t = 1 - Math.abs(lateralM) / full;
      shift = Math.sign(lateralM) * full * (1 - t * t * (3 - 2 * t));
    }
    const box = {
      x: (front.x + rear.x) / 2 - Math.sin(along) * shift,
      y: (front.y + rear.y) / 2 + Math.cos(along) * shift,
      heading: along,
      lengthM,
      widthM,
    };
    return { ...rest, box };
  }

  function readParked(stock: { occupied: Uint8Array; vclass: Uint8Array; revision?: number }) {
    if (stock.revision === revision) return;
    revision = stock.revision;
    parked.clear();
    parkedGrid.clear();
    for (const [i, space] of (compiled.parkingSpaces ?? []).entries()) {
      if (!((stock.occupied[i >> 3]! >> (i & 7)) & 1)) continue; // a bit a space
      const { lengthM, widthM } = classOf(stock.vclass[i]!);
      const { x, y, heading } = parkedPose(space, lengthM);
      const body: Body = {
        id: -1 - i,
        box: {
          x: x - (Math.cos(heading) * lengthM) / 2,
          y: y - (Math.sin(heading) * lengthM) / 2,
          heading,
          lengthM,
          widthM,
        },
        field: space.lane,
        speed: 0,
        posed: true,
        lateralM: 0,
      };
      parked.set(i, body);
      put(parkedGrid, body);
    }
  }

  return {
    contacts,
    counts,
    step(engine: TrafficEngine) {
      steps++;
      const snapshot = engine.snapshot();
      const { timeS } = snapshot;
      const bodies: Body[] = [];
      const grid = new Map<number, Body[]>();
      for (let i = 0; i < snapshot.count; i++) {
        const body = bodyOf(engine, snapshot, i);
        bodies.push(body);
        put(grid, body);
      }
      counts.carSteps += snapshot.count;
      if (snapshot.parkedCars) readParked(snapshot.parkedCars);
      let debug: ReturnType<TrafficEngine['snapshot']>['debug'];
      const visit = (a: Body, b: Body) => {
        if (!boxesOverlap(shrunk(a.box), shrunk(b.box))) return;
        const at = middle(a.box, b.box);
        const key = `${a.id},${b.id}`;
        const heightM = Math.abs(height(fieldAt(a, at), at) - height(fieldAt(b, at), at));
        if (heightM >= levelClearanceM) {
          counts.levels.add(key);
          return;
        }
        const depthM = depth(a.box, b.box);
        let contact = open.get(key);
        const fresh = !contact || timeS - contact.lastS > APART_S;
        if (fresh || depthM > contact!.deepest.depthM) {
          const moment: Moment = {
            timeS,
            depthM,
            heightM,
            at,
            a: describe(engine, a, at, timeS),
            b: describe(engine, b, at, timeS),
          };
          const boxes = [...bodies, ...parked.values()]
            .filter((o) => Math.hypot(o.box.x - at.x, o.box.y - at.y) < 35)
            .map((o) => ({ ...o.box, id: o.id }));
          if (fresh) {
            debug ??= engine.snapshot({ vehicles: true }).debug;
            for (const car of [moment.a, moment.b]) {
              const d = debug!.vehicles!.find((v) => v.id === car.id);
              if (d) Object.assign(car, { leader: d.leader, gapM: d.gapM, route: d.route });
            }
            contact = {
              firstS: timeS,
              lastS: timeS,
              steps: 0,
              standing: 0,
              movementFront: false,
              onset: moment,
              deepest: { ...moment, boxes },
            };
            open.set(key, contact);
            contacts.push(contact);
          } else contact!.deepest = { ...moment, boxes };
        }
        contact!.lastS = timeS;
        contact!.steps++;
        if (a.speed < 0.1 && b.speed < 0.1) contact!.standing++;
        if ([a, b].some((o) => !o.posed && o.field < 0)) contact!.movementFront = true;
      };
      for (const body of bodies) {
        for (const other of near(grid, body)) if (other.id > body.id) visit(body, other);
        for (const other of near(parkedGrid, body)) visit(body, other);
      }
    },
  };
}

async function load(id: string) {
  const { city } = await openBundled(id);
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  return { city, compiled: result.compiled };
}

/** The causes of TASK-447's report, by what the two bodies stand on where they meet (`classify`). */
const causes: Record<string, string[]> = {
  '1 fork mouth': ['fork', 'fork-tail', 'fork-lane'],
  '2 short lane, leader past its end': ['past-short-lane'],
  '3a lanes beside each other': ['adjacent-lanes', 'beside-in-junction'],
  '3b two roads alongside': ['roads-alongside'],
  '3c merge': ['merge', 'merge-tail'],
  '4 leaving a place or bay': ['spawn', 'leaving-bay'],
  '5 lane change': ['lane-change', 'spawn-beside-change'],
  '6 behind on one path': ['same-path'],
  '7a crossing, conflict pair': ['crossing', 'crossing-lane'],
  '7b crossing, no pair, one node': [
    'no-conflict',
    'no-conflict-lane',
    'lane-end-under-movement',
    'lane-start-under-movement',
  ],
  '7c crossing, no pair, two nodes': [
    'other-node',
    'other-node-of-group',
    'lane-under-movement',
    'lanes-crosswise',
  ],
  '8a parked car beside a lane': ['parked-beside-lane'],
  '8b manoeuvre past a parked car': ['parked-manoeuvre'],
  '8c manoeuvre, a driving car or another': ['lot', 'entering-bay'],
  '9 respawn or gateway': ['respawn', 'gateway'],
  '10 two levels, or apart': ['two-levels', 'lanes-apart'],
};

/** Whether a car looked where the front of the other is (`prepareTravel`): its own lane or movement,
 * and past its end the movements from the lane and the lane its movement ends in. A car that came onto
 * its field in this step looked from the field before. */
function seen(net: CompiledCity, car: CarState, other: CarState) {
  const before = car.under[1]?.field;
  const justIn = before !== undefined && car.positionM <= car.speed * DT_S + 0.1;
  const field = justIn ? before : car.field;
  const own =
    field < 0
      ? net.movements[-field - 1]!
      : justIn && car.field < 0
        ? net.movements[-car.field - 1]!
        : net.movements[car.route[0] ?? -1];
  return (
    other.field === field ||
    other.field === own?.toLane ||
    (field >= 0 && net.lanes[field]!.out.includes(-other.field - 1))
  );
}

/** What the two bodies stand on where they meet, or the reason that comes before it. */
export function classify(net: CompiledCity, contact: Contact): [kind: string, ...fields: number[]] {
  const { a, b, heightM } = contact.onset;
  const [headingA, headingB] = [a, b].map(
    (c) => contact.deepest.boxes.find((box) => box.id === c.id)!.heading,
  );
  const crosswise = Math.abs(Math.sin(headingA! - headingB!)) > 0.5; // more than 30 degrees
  const pair = [a, b];
  const move = (field: number) => net.movements[-field - 1]!;
  const [fa, fb] = [a.atField, b.atField];
  const roadAt = (field: number) => (field >= 0 ? net.roads[net.lanes[field]!.road]! : undefined);
  const [roadA, roadB] = [roadAt(fa), roadAt(fb)];
  const grade = (field: number) =>
    field >= 0 ? net.lanes[field]!.grade : net.nodes[move(field).node]!.grade;
  // Two decks whose profiles are nearer than `levelClearanceM` where they cross.
  const ends = (field: number) => {
    const road = roadAt(field);
    return road ? [road.from, road.to] : [move(field).node];
  };
  const joined = ends(fa).some((n) => ends(fb).includes(n));
  if (grade(fa) !== grade(fb) && (heightM > 0.5 || !joined)) return ['two-levels', fa, fb];
  if (pair.some((c) => c.id < 0)) {
    const car = a.id < 0 ? b : a;
    return [car.phase ? 'parked-manoeuvre' : 'parked-beside-lane', car.atField];
  }
  if (pair.some((c) => c.phase)) {
    const leaving = pair.some((c) => ['leave', 'exit', 'merge'].includes(c.phase ?? ''));
    const kind = pair.every((c) => c.phase) ? 'lot' : leaving ? 'leaving-bay' : 'entering-bay';
    return [kind, a.field, b.field];
  }
  const young = pair.find((c) => c.aliveS <= 0.2);
  if (young) {
    const other = young === a ? b : a;
    if (other.lateralM !== 0 && other.field !== young.field) return ['spawn-beside-change', fa, fb];
    if (young.respawns) return ['respawn', fa, fb];
    const gateway = net.places[net.index.place.get(young.origin) ?? -1]?.kind === 'gateway';
    return [gateway ? 'gateway' : 'spawn', fa, fb];
  }
  if (pair.some((c) => c.lateralM !== 0)) return ['lane-change', fa, fb];
  const under = pair.map((c) => c.under.map((u) => u.field));
  if (fa === fb || under[0]!.includes(fb) || under[1]!.includes(fa)) {
    // The one behind is the one whose front is on what the other's body is on.
    const behind = under[1]!.includes(a.field) && (fb !== b.field || a.atM < b.atM) ? a : b;
    return [seen(net, behind, behind === a ? b : a) ? 'same-path' : 'past-short-lane', fa, fb];
  }
  if (!roadA && !roadB) {
    const [m, n] = [move(fa), move(fb)];
    if (m.fromLane === n.fromLane) return ['fork', fa, fb];
    if (m.toLane === n.toLane) return ['merge', fa, fb];
    if (m.conflicts.includes(n.idx)) return ['crossing', fa, fb];
    if (m.node === n.node) {
      const [x, y] = [m, n].map((v) => net.lanes[v.fromLane]!.road);
      return [x === y ? 'beside-in-junction' : 'no-conflict', fa, fb];
    }
    const group = net.nodes[m.node]!.group;
    const one = group !== undefined && group === net.nodes[n.node]!.group;
    return [one ? 'other-node-of-group' : 'other-node', fa, fb];
  }
  if (roadA && roadB) {
    if (roadA === roadB) return ['adjacent-lanes', fa, fb];
    if (joined) return [crosswise ? 'lanes-crosswise' : 'roads-alongside', fa, fb];
    return ['lanes-apart', fa, fb];
  }
  const [lane, m, body] = roadA ? [fa, move(fb), a] : [fb, move(fa), b];
  const road = roadAt(lane)!;
  if (m.toLane === lane) {
    const other = body === a ? b : a; // enters the lane with the body already past or on it
    const sameWay = body.under.some((u) => u.field === -m.idx - 1 || u.field === m.fromLane);
    if (sameWay || seen(net, other, body)) return ['merge-tail', fa, fb];
    return ['past-short-lane', fa, fb];
  }
  if (m.fromLane === lane) return ['fork-tail', fa, fb];
  // The movement by which the body on the lane came in.
  const came = body.under.find((u) => u.field < 0 && move(u.field).toLane === lane)?.field;
  const n = came === undefined ? undefined : move(came);
  if (n?.node === m.node) {
    if (n.fromLane === m.fromLane) return ['fork-lane', fa, fb];
    if (n.conflicts.includes(m.idx)) return ['crossing-lane', fa, fb];
    const beside = [n, m].map((v) => net.lanes[v.toLane]!.road);
    return [beside[0] === beside[1] ? 'beside-in-junction' : 'no-conflict-lane', fa, fb];
  }
  if (road.to === m.node) return ['lane-end-under-movement', fa, fb];
  if (road.from === m.node) return ['lane-start-under-movement', fa, fb];
  return ['lane-under-movement', fa, fb];
}

const causeOf = (kind: string) => Object.keys(causes).find((c) => causes[c]!.includes(kind))!;

/** The node (else the road) the contact is at. */
function placeOf(net: CompiledCity, contact: Contact) {
  const [, ...fields] = classify(net, contact);
  const moves = fields.filter((f) => f < 0).map((f) => net.movements[-f - 1]!);
  const { at } = contact.onset;
  const away = (n: number) => Math.hypot(net.nodes[n]!.pos.x - at.x, net.nodes[n]!.pos.y - at.y);
  const nodes = moves.length
    ? moves.map((m) => m.node)
    : fields.flatMap((f) => {
        const { from, to } = net.roads[net.lanes[f]!.road]!;
        return [from, to];
      });
  const nearest = nodes.sort((a, b) => away(a) - away(b))[0]!;
  const road = fields[0]! >= 0 ? net.roads[net.lanes[fields[0]!]!.road]!.id : '';
  return away(nearest) < 25 || !road ? net.nodes[nearest]!.id : road;
}

async function report(dir: string) {
  const runs = readdirSync(dir)
    .filter((file) => file.endsWith('.json'))
    .map((file) => JSON.parse(readFileSync(join(dir, file), 'utf8')) as Run);
  const rows: { cause: string; kind: string; place: string; run: Run; contact: Contact }[] = [];
  for (const run of runs) {
    const { compiled } = await load(run.city);
    for (const contact of run.contacts) {
      const [kind] = classify(compiled, contact);
      const place = placeOf(compiled, contact);
      rows.push({ cause: causeOf(kind), kind, place, run, contact });
    }
  }
  const table = (lines: (string | number)[][]) =>
    console.info(
      lines
        .flatMap((l, i) => [l, ...(i ? [] : [l.map(() => '---')])])
        .map((l) => `| ${l.join(' | ')} |`)
        .join('\n') + '\n',
    );
  const names = Object.keys(causes);
  const sum = (list: typeof rows, key: 'steps' | 'standing') =>
    list.reduce((total, r) => total + r.contact[key], 0);
  table([
    [
      'Cause',
      ...runs.map((r) => r.city),
      'all',
      'pair-steps',
      'standing',
      'deepest (m)',
      'over 1 m',
    ],
    ...names.map((cause) => {
      const list = rows.filter((r) => r.cause === cause);
      return [
        cause,
        ...runs.map((run) => list.filter((r) => r.run === run).length),
        list.length,
        sum(list, 'steps'),
        // Both stand, for a second or more.
        list.filter((r) => r.contact.standing >= 10).length,
        Math.max(0, ...list.map((r) => r.contact.deepest.depthM)).toFixed(2),
        list.filter((r) => r.contact.deepest.depthM > 1).length,
      ];
    }),
    [
      'two cars on the road, a front on a movement',
      ...runs.map(
        (r) =>
          r.contacts.filter(
            (c) => c.movementFront && [c.onset.a, c.onset.b].every((o) => o.id > 0 && !o.phase),
          ).length,
      ),
    ],
    ['on two levels, left out', ...runs.map((r) => r.levels)],
    ['car-hours', ...runs.map((r) => Math.round(r.carSteps / 36000))],
    ['completed', ...runs.map((r) => r.completed)],
    ['mean delay (s)', ...runs.map((r) => r.meanDelayS.toFixed(1))],
    ['respawns', ...runs.map((r) => r.respawns)],
  ]);
  for (const cause of names) {
    const places = new Map<string, typeof rows>();
    for (const row of rows.filter((r) => r.cause === cause)) {
      const key = `${row.run.city} ${row.place}`;
      places.set(key, [...(places.get(key) ?? []), row]);
    }
    const worst = [...places].sort((a, b) => b[1].length - a[1].length).slice(0, 8);
    if (!worst.length) continue;
    table([
      [cause, 'pairs', 'pair-steps', 'deepest (m)', 'kinds', 'contacts'],
      ...worst.map(([place, list]) => [
        place,
        list.length,
        sum(list, 'steps'),
        Math.max(...list.map((r) => r.contact.deepest.depthM)).toFixed(2),
        [...new Set(list.map((r) => r.kind))].join(', '),
        list
          .slice(0, 4)
          .map((r) => r.run.contacts.indexOf(r.contact))
          .join(' '),
      ]),
    ]);
  }
}

/** One contact at its deepest, 40 m across: the two bodies, the cars and the lanes around them. */
function picture(net: CompiledCity, contact: Contact, title: string) {
  const { at, boxes, a, b } = contact.deepest;
  const [size, scale] = [480, 12];
  const X = (p: Vec2) =>
    `${((p.x - at.x) * scale + size / 2).toFixed(1)},${((p.y - at.y) * scale + size / 2).toFixed(1)}`;
  const line = (points: Vec2[]) => points.map(X).join(' ');
  const close = (points: Vec2[]) => points.some((p) => Math.hypot(p.x - at.x, p.y - at.y) < 60);
  const out: string[] = [];
  const poly = (points: Vec2[], style: string) =>
    out.push(`<polygon points="${line(points)}" style="${style}"/>`);
  const path = (points: Vec2[], style: string) =>
    out.push(`<polyline points="${line(points)}" style="fill:none;${style}"/>`);
  for (const road of net.roads)
    if (close(road.surface)) poly(road.surface, 'fill:#fff;stroke:#ccc');
  for (const node of net.nodes) if (close(node.outline)) poly(node.outline, 'fill:#f4f4f4');
  for (const lane of net.lanes)
    if (close(lane.polyline)) path(lane.polyline, 'stroke:#bbb;stroke-dasharray:4 4');
  for (const car of [a, b])
    for (const field of [...new Set([...car.under.map((u) => u.field), car.field])]) {
      const on = field >= 0 ? net.lanes[field]! : net.movements[-field - 1]!;
      const colour = car === a ? '#d0312d' : '#1f5fbf';
      path(on.polyline, `stroke:${colour};stroke-width:2;opacity:.6`);
    }
  for (const box of boxes) {
    const fill = box.id === a.id ? '#d0312d' : box.id === b.id ? '#1f5fbf' : '#999';
    const shape = corners(box);
    poly(shape, `fill:${fill};fill-opacity:.55;stroke:#333`);
    path([shape[0]!, shape[1]!], 'stroke:#000;stroke-width:3'); // the front bumper
  }
  out.push(
    `<text x="8" y="18" font-family="Arial" font-size="13">${title}</text>`,
    `<path d="M8 ${size - 10} h${5 * scale}" stroke="#000" stroke-width="2"/><text x="72" y="${size - 6}" font-family="Arial" font-size="12">5 m</text>`,
  );
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" style="background:#e9e6df">${out.join('')}</svg>`;
}

const { values } = parseArgs({
  options: {
    city: { type: 'string' },
    out: { type: 'string' },
    scale: { type: 'string', default: '0.15' },
    seed: { type: 'string', default: '1' },
    from: { type: 'string', default: '7' },
    to: { type: 'string', default: '10' },
    report: { type: 'string' },
    shots: { type: 'string' },
    contact: { type: 'string' },
  },
});
if (values.report) await report(values.report);
else if (values.shots) {
  const run = JSON.parse(readFileSync(join(values.shots, `${values.city}.json`), 'utf8')) as Run;
  const { compiled } = await load(values.city!);
  mkdirSync(values.out!, { recursive: true });
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 480, height: 480 } });
  for (const index of values.contact!.split(',').map(Number)) {
    const contact = run.contacts[index]!;
    const { timeS, depthM } = contact.deepest;
    const clock = new Date(timeS * 1000).toISOString().slice(11, 19);
    const title = `${run.city} ${clock}, ${depthM.toFixed(2)} m deep, ${contact.steps} steps`;
    await page.setContent(`<body style="margin:0">${picture(compiled, contact, title)}</body>`);
    await page.screenshot({ path: join(values.out!, `${run.city}-${index}.png`) });
  }
  await browser.close();
} else if (values.city && values.out) {
  const { city, compiled } = await load(values.city);
  const [fromH, toH] = [Number(values.from), Number(values.to)];
  const watcher = watch(compiled);
  const morning = probeMorning(city, compiled, Number(values.scale), {
    demandSeed: Number(values.seed),
    startS: fromH * 3600,
    untilS: toH * 3600,
    observe: (engine) => watcher.step(engine),
  });
  mkdirSync(values.out, { recursive: true });
  const run: Run = {
    city: values.city,
    fromH,
    toH,
    completed: morning.completed,
    meanDelayS: morning.meanDelayS,
    respawns: morning.respawns,
    carSteps: watcher.counts.carSteps,
    levels: watcher.counts.levels.size,
    contacts: watcher.contacts,
  };
  writeFileSync(join(values.out, `${values.city}.json`), JSON.stringify(run));
  console.info(
    `${values.city}: ${run.contacts.length} contacts, ${run.contacts.filter((c) => c.movementFront).length} with a front on a movement, ${run.levels} pairs on two levels; completed ${run.completed}, delay ${run.meanDelayS.toFixed(1)}, respawns ${run.respawns}`,
  );
}
