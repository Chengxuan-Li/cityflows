import { readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { compile, type CompiledCity } from '../../src/network';
import type { City } from '../../src/schema';
import { openProject } from '../../src/project/open';
import type { IntersectionObserver } from '../../src/sim/intersection';
import { probeMorning } from '../import-probe';
import { loadAuditCity } from '../junction-audit';
import { runOnce, type CapacityCase, type Probe } from './harness';
import { cases as giveWay } from './give-way';
import { cases as jam } from './jam';
import { cases as merge } from './merge';
import { cases as roundabout } from './roundabout';
import { cases as ring } from './ring';
import { cases as taperRamp } from './taper-ramp';

// TASK-434: heads refused by the junction rules for over a minute without a break (red lights not
// counted), by rule, and the cars of conflicting movements granted meanwhile: with none the exit is
// simply full, with many the head is starved. `seconds` are refused vehicle-seconds.
// Usage: node --experimental-strip-types --import ./bench/register.ts ./bench/capacity/starvation.ts
//   <case id> [out.json]        one capacity case, seed 1, its first 1,200 s
//   --city munich,freiburg+choice,... [out.json]   a morning each at 0.15 (mode choice off, or on)
const LONG_S = 60;

export interface Episode {
  trip: number;
  movement: string;
  node: string;
  control: string;
  priority: number;
  turn: string;
  fromRoad: string;
  toRoad: string;
  fromClass: string;
  ring: boolean;
  startS: number;
  seconds: number;
  reasons: Record<string, number>;
  /** Refusals by a conflicting movement: its road and the reason. */
  by: Record<string, number>;
  /** Cars of movements that conflict with the head's, granted while it stood, by road and by
   * rank against the head's movement. */
  passedBy: Record<string, number>;
  passed: number;
  passedByLower: number;
  /** Of those, the ones into the head's own exit lane. */
  passedIntoExit: number;
}

export function createStarvationProbe(compiled: CompiledCity, longS = LONG_S) {
  const ringRoads = ringsOf(compiled);
  let timeS = 0;
  const episodes: Episode[] = [];
  interface Open {
    movement: number;
    startS: number;
    lastS: number;
    reasons: Record<string, number>;
    by: Record<string, number>;
    passed: Map<number, number>;
  }
  const open = new Map<number, Open>();
  const roadOf = (lane: number) => compiled.roads[compiled.lanes[lane]!.road]!;
  function close(trip: number, e: Open) {
    open.delete(trip);
    let seconds = 0;
    for (const [reason, steps] of Object.entries(e.reasons))
      if (reason !== 'signal') seconds += steps / 10;
    if (seconds < longS) return;
    const m = compiled.movements[e.movement]!;
    const node = compiled.nodes[m.node]!;
    const passedBy: Record<string, number> = {};
    let lower = 0;
    let intoExit = 0;
    for (const idx of e.passed.values()) {
      const other = compiled.movements[idx]!;
      const rank = Math.sign(other.priority - m.priority);
      if (rank < 0) lower++;
      if (other.toLane === m.toLane) intoExit++;
      const key = `${roadOf(other.fromLane).id} ${['lower', 'same', 'higher'][rank + 1]}`;
      passedBy[key] = (passedBy[key] ?? 0) + 1;
    }
    episodes.push({
      trip,
      movement: m.id,
      node: node.id,
      control: node.signal ? 'signal' : node.control,
      priority: m.priority,
      turn: m.turn,
      fromRoad: roadOf(m.fromLane).id,
      toRoad: roadOf(m.toLane).id,
      fromClass: roadOf(m.fromLane).roadClass,
      ring: ringRoads.has(compiled.lanes[m.fromLane]!.road),
      startS: e.startS,
      seconds,
      reasons: Object.fromEntries(Object.entries(e.reasons).map(([r, n]) => [r, n / 10])),
      by: Object.fromEntries(Object.entries(e.by).map(([r, n]) => [r, n / 10])),
      passedBy,
      passed: e.passed.size,
      passedByLower: lower,
      passedIntoExit: intoExit,
    });
  }
  const decision: IntersectionObserver = (trip, movement, reason, other) => {
    const e = open.get(trip);
    if (reason === 'granted') {
      for (const [id, head] of open) {
        if (id === trip || head.movement === movement.idx) continue;
        const m = compiled.movements[head.movement]!;
        if (m.toLane === movement.toLane || m.conflicts.includes(movement.idx))
          head.passed.set(trip, movement.idx);
      }
      return;
    }
    let head = e;
    if (head && (head.movement !== movement.idx || timeS - head.lastS > 2)) {
      close(trip, head);
      head = undefined;
    }
    if (!head) {
      head = {
        movement: movement.idx,
        startS: timeS,
        lastS: timeS,
        reasons: {},
        by: {},
        passed: new Map(),
      };
      open.set(trip, head);
    }
    head.lastS = timeS;
    head.reasons[reason] = (head.reasons[reason] ?? 0) + 1;
    if (other) {
      const key = `${roadOf(other.fromLane).id} ${reason}`;
      head.by[key] = (head.by[key] ?? 0) + 1;
    }
  };
  return {
    decision,
    advance(now: number) {
      timeS = now;
      if (Math.round(now * 10) % 600 === 0)
        for (const [trip, e] of open) if (now - e.lastS > 2) close(trip, e);
    },
    finish() {
      for (const [trip, e] of open) close(trip, e);
      return episodes;
    },
  };
}

/** Roads of a ring: one-way roads that lead back to themselves in under 400 m, each junction left by
 * the road that turns least (an editor ring by its flag). */
export function ringsOf(compiled: CompiledCity) {
  const out = new Set<number>();
  const byFrom = new Map<number, typeof compiled.roads>();
  for (const r of compiled.roads) {
    const list = byFrom.get(r.from) ?? [];
    list.push(r);
    byFrom.set(r.from, list);
  }
  for (const road of compiled.roads) {
    if (road.roundaboutRing) out.add(road.idx);
    if (out.has(road.idx)) continue;
    const path = [road.idx];
    let lengthM = road.lengthM;
    let turned = 0;
    let at = road;
    const heading = (r: typeof road, end: boolean) => {
      const line = compiled.lanes[r.lanes[0]!]!.polyline;
      const [a, b] = end ? [line.at(-2)!, line.at(-1)!] : [line[0]!, line[1]!];
      return Math.atan2(b.y - a.y, b.x - a.x);
    };
    const wrap = (x: number) => Math.atan2(Math.sin(x), Math.cos(x));
    const bend = (r: typeof road) => {
      const { polyline } = compiled.lanes[r.lanes[0]!]!;
      let sum = 0;
      for (let i = 2; i < polyline.length; i++) {
        const [a, b, c] = [polyline[i - 2]!, polyline[i - 1]!, polyline[i]!];
        sum += wrap(Math.atan2(c.y - b.y, c.x - b.x) - Math.atan2(b.y - a.y, b.x - a.x));
      }
      return sum;
    };
    turned += bend(road);
    while (lengthM < 400 && path.length < 40) {
      const nexts = (byFrom.get(at.to) ?? []).filter(
        (r) => r.streetGroupId === null || r.streetGroupId !== at.streetGroupId,
      );
      if (!nexts.length) break;
      const end = heading(at, true);
      const next = nexts.reduce((a, b) =>
        Math.abs(wrap(heading(a, false) - end)) <= Math.abs(wrap(heading(b, false) - end)) ? a : b,
      );
      turned += wrap(heading(next, false) - end);
      if (next.idx === road.idx) {
        if (Math.abs(Math.abs(turned) - 2 * Math.PI) < 0.5) for (const i of path) out.add(i);
        break;
      }
      if (path.includes(next.idx)) break;
      path.push(next.idx);
      turned += bend(next);
      lengthM += next.lengthM;
      at = next;
    }
  }
  return out;
}

export function summarise(episodes: Episode[]) {
  const sites = new Map<string, Episode[]>();
  for (const e of episodes)
    sites.set(`${e.node} ${e.movement}`, [...(sites.get(`${e.node} ${e.movement}`) ?? []), e]);
  return [...sites.values()]
    .map((list) => {
      const first = list[0]!;
      const sum = (pick: (e: Episode) => Record<string, number>) => {
        const total: Record<string, number> = {};
        for (const e of list)
          for (const [k, v] of Object.entries(pick(e)))
            total[k] = Math.round(((total[k] ?? 0) + v) * 10) / 10;
        return total;
      };
      return {
        node: first.node,
        movement: first.movement,
        control: first.control,
        turn: first.turn,
        fromClass: first.fromClass,
        ring: first.ring,
        heads: list.length,
        longestS: Math.max(...list.map((e) => e.seconds)),
        reasons: sum((e) => e.reasons),
        by: sum((e) => e.by),
        passed: list.reduce((n, e) => n + e.passed, 0),
        passedByLower: list.reduce((n, e) => n + e.passedByLower, 0),
        passedIntoExit: list.reduce((n, e) => n + e.passedIntoExit, 0),
        passedBy: sum((e) => e.passedBy),
      };
    })
    .sort((a, b) => b.longestS - a.longestS);
}

const all: CapacityCase[] = [...merge, ...taperRamp, ...giveWay, ...roundabout, ...ring, ...jam];

if (process.argv[1]?.replaceAll('\\', '/').endsWith('/starvation.ts')) {
  const [what, ...rest] = process.argv.slice(2);
  if (what === '--city') {
    const [names, file] = rest;
    const out: Record<string, Episode[]> = {};
    for (const entry of names!.split(',')) {
      const [name, choice] = entry.split('+');
      let city: City;
      if (name === 'freiburg') {
        const opened = await openProject(readFileSync('fixtures/projects/freiburg.cityflows.json'));
        if (!opened.ok) throw new Error(JSON.stringify(opened));
        city = opened.project.city;
      } else city = loadAuditCity(name as 'munich' | 'sindelfingen');
      const result = compile(city);
      if (!result.ok) throw new Error('compile');
      const probe = createStarvationProbe(result.compiled);
      let step = 0;
      const morning = probeMorning(city, result.compiled, 0.15, {
        modeChoice: choice === 'choice',
        intersectionObserver: probe.decision,
        observe: () => probe.advance(++step / 10),
      });
      const episodes = probe.finish();
      console.info(entry, {
        rings: ringsOf(result.compiled).size,
        completed: morning.completed,
        respawns: morning.respawns,
        stalledHeads: morning.stalledHeads,
        failed: morning.failedByReason,
        stateHash: morning.stateHash,
        episodes: episodes.length,
      });
      out[entry] = episodes;
      console.info(
        JSON.stringify(summarise(episodes).slice(0, 60), null, 0).replaceAll(
          '},{"node"',
          '},\n{"node"',
        ),
      );
    }
    if (file) writeFileSync(file, JSON.stringify(out));
  } else {
    const testCase = all.find((c) => c.id === what);
    if (!testCase) throw new Error(`No case ${what}`);
    let finish = () => [] as Episode[];
    const run = runOnce(
      {
        ...testCase,
        probe: (compiled): Probe => {
          const probe = createStarvationProbe(compiled);
          finish = probe.finish;
          return { decision: probe.decision, step: (s) => probe.advance(s.timeS) };
        },
      },
      1,
      { warmupS: 600, windowS: 600 },
    );
    const episodes = finish();
    console.info(what, run.flow, { respawns: run.respawns });
    console.info(JSON.stringify(summarise(episodes), null, 1));
    if (rest[0]) writeFileSync(rest[0], JSON.stringify(episodes));
  }
}
