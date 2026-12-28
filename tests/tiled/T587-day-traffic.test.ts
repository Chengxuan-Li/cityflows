import { describe, expect, it } from 'vitest';
import { generatePopulation } from '../../src/demand';
import {
  DAY_S,
  dayTripRequests,
  dayTrips,
  hourlyShares,
  SPREAD_DAY,
  WEEKDAY_PROFILE,
  type DayTrip,
} from '../../src/demand/day';
import { createRandom } from '../../src/geo/random';
import { demandPlaces, type DemandPlace } from '../../src/demand/regional';
import { servedTrips } from '../../src/demand/served';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { town } from '../../src/fixtures/town';
import { cellLayout, DEFAULT_CELL_PARAMS } from '../../src/sim/cells';
import { DEFAULT_SIM_PARAMS } from '../../src/sim/params';
import { createTreeRouter, roadNet, routedTrips, tripEnds } from '../../src/tiled/assign';
import { coreInput } from '../../src/tiled/build';
import { decodeCore, encodeCore } from '../../src/tiled/core';
import { createCoreRunner } from '../../src/tiled/core-run';
import { createDayClock, type CarClock, type CarWindow } from '../../src/tiled/day-clock';
import {
  dayCoreTrips,
  dayPaths,
  decodeDayNetwork,
  decodeDaySlice,
  encodeDayNetwork,
  encodeDaySlice,
  sliceAt,
  sliceDay,
  sliceRecords,
  type DayMeta,
  type DaySlice,
} from '../../src/tiled/day';
import { decodeTiled } from '../../src/tiled/format';
import { limit } from '../timeouts';
import { setup } from '../sim/fixtures';

// TASK-587 (docs/decisions/2026-12-26-day-traffic.md): the day's demand, its slices, the replay
// against the core runner it was taken from, the wrap at midnight and the day clock over it.

const H = 3600;
const SEAM_S = 3 * H;
const SLICE_S = 900;
const TOLERANCE_S = 0.25;

const correlation = (a: readonly number[], b: readonly number[]) => {
  const mean = (v: readonly number[]) => v.reduce((s, x) => s + x, 0) / v.length;
  const ma = mean(a),
    mb = mean(b);
  let num = 0,
    da = 0,
    db = 0;
  a.forEach((x, i) => {
    num += (x - ma) * (b[i]! - mb);
    da += (x - ma) ** 2;
    db += (b[i]! - mb) ** 2;
  });
  return num / Math.sqrt(da * db);
};

/** A plain region of 40 km: homes, work places, shops, schools and other places at random. */
function region() {
  const r = createRandom(5);
  const kinds = ['residential', 'work', 'retail', 'school', 'other'] as const;
  const places: DemandPlace[] = Array.from({ length: 2000 }, (_, i) => ({
    id: `p:${i}`,
    kind: kinds[i % 5]!,
    centroid: { x: r.uniform(0, 40000), y: r.uniform(0, 40000) },
    population: 100,
    jobs: 50,
    attraction: 10,
  }));
  const persons = Array.from({ length: 20000 }, (_, i) => ({
    id: `person:${i}`,
    homePlaceId: `p:${5 * (i % 400)}`,
    workPlaceId: `p:${5 * ((i * 7) % 400) + 1}`,
  }));
  return { places, persons };
}

describe('TASK-587 the day traffic', () => {
  it('T587-profile the weekday profile and the day demand have the survey curve shape', () => {
    const shape = (shares: readonly number[]) => {
      const sum = (from: number, to: number) => shares.slice(from, to).reduce((s, v) => s + v, 0);
      const midday = sum(10, 15) / 5;
      const morning = Math.max(...shares.slice(6, 9));
      const evening = Math.max(...shares.slice(15, 19));
      expect(sum(0, 5)).toBeLessThan(0.03);
      expect(shares.indexOf(morning)).toBeGreaterThanOrEqual(6);
      expect(morning).toBeGreaterThan(1.2 * midday);
      expect(evening).toBeGreaterThan(1.1 * midday);
      expect(evening).toBeGreaterThanOrEqual(0.9 * morning);
      for (let h = 10; h < 15; h++) expect(shares[h]).toBeGreaterThan(0.5 * evening);
      expect(sum(21, 24)).toBeLessThan(sum(18, 21));
    };
    const total = WEEKDAY_PROFILE.reduce((s, v) => s + v, 0);
    const profile = WEEKDAY_PROFILE.map((v) => v / total);
    expect(profile).toHaveLength(24);
    shape(profile);
    const { places, persons } = region();
    // TASK-590: TASK-587's day (the default's commute has a sharper peak, T590).
    const trips = dayTrips(places, persons, () => true, 1, SPREAD_DAY);
    const shares = hourlyShares(trips.map((t) => t.departS));
    shape(shares);
    expect(correlation(shares, profile)).toBeGreaterThan(0.95);
    expect(trips.length / persons.length).toBeGreaterThan(2.6);
    expect(trips.every((t) => t.departS >= 0 && t.departS < DAY_S)).toBe(true);
    const purposes = new Set(trips.map((t) => t.purpose));
    for (const p of ['work', 'home', 'escort', 'shopping', 'errand', 'leisure'])
      expect(purposes.has(p as DayTrip['purpose'])).toBe(true);
    // A person's day is a pure function of the person: the same alone as among the others.
    const alone = dayTrips(places, [persons[123]!], () => true, 1, SPREAD_DAY);
    expect(alone).toEqual(trips.filter((t) => t.personId === persons[123]!.id));
    // Every trip leaves from where the trip before took the person.
    const byPerson = new Map<string, DayTrip[]>();
    for (const t of trips) byPerson.set(t.personId, [...(byPerson.get(t.personId) ?? []), t]);
    for (const list of byPerson.values())
      for (let k = 1; k < list.length; k++) expect(list[k]!.from).toBe(list[k - 1]!.to);
  });

  it('T587-slice the slice of a clock time, wrapped', () => {
    expect(sliceAt(7 * H + 50 * 60, SLICE_S)).toBe(31);
    expect(sliceAt(17.5 * H, SLICE_S)).toBe(70);
    expect(sliceAt(DAY_S - 0.05, SLICE_S)).toBe(95);
    expect(sliceAt(DAY_S, SLICE_S)).toBe(0);
    expect(sliceAt(-1, SLICE_S)).toBe(95);
    expect(sliceAt(DAY_S + 10 * 60, SLICE_S)).toBe(0);
    expect(sliceAt(3600, 3600)).toBe(1);
  });

  it(
    'T587-replay the slices place the cars as the run did, and the day wraps without a seam',
    () => {
      const city = town();
      const compiled = setup(city);
      const settings = defaultScenario('town', 1);
      settings.demand.personsPerResident = 0.4;
      const persons = generatePopulation(city, settings.demand);
      const places = demandPlaces(city, compiled);
      const day = dayTrips(places, persons, servedTrips(city, compiled), 1);
      // Two trips more across the night's edges, between the two places the day's trips go to
      // that lie furthest apart: one over midnight, one over the seam.
      const used = [...new Set(day.map((t) => t.to))];
      let [a, b] = [used[0]!, used[0]!];
      for (const p of used)
        for (const q of used) {
          const d = (u: number, v: number) =>
            Math.hypot(
              places[u]!.centroid.x - places[v]!.centroid.x,
              places[u]!.centroid.y - places[v]!.centroid.y,
            );
          if (d(p, q) > d(a, b)) [a, b] = [p, q];
        }
      day.push(
        { personId: 'x:1', from: a, to: b, departS: DAY_S - 40, purpose: 'leisure' },
        { personId: 'x:2', from: b, to: a, departS: SEAM_S - 20, purpose: 'home' },
      );
      const trips = dayTripRequests(places, day, settings.demand);
      const net = roadNet(compiled);
      const ends = tripEnds(compiled, net, trips);
      const router = createTreeRouter(net);
      const weights = Float64Array.from(compiled.roads, (r) => r.lengthM / r.speedLimitMps);
      const routes = Array.from(
        ends.trip,
        (_, k) => router(ends.origin[k]!, [ends.destination[k]!], weights)[0]!,
      );
      const untilS = DAY_S + SEAM_S + 2 * H;
      const cellParams = { ...DEFAULT_CELL_PARAMS, laneKm: 6, allCoarse: true };
      const layout = cellLayout(compiled, cellParams);
      const input = coreInput(
        compiled,
        layout,
        cellParams,
        undefined,
        {
          startS: 0,
          endS: untilS,
          dtS: DEFAULT_SIM_PARAMS.dtS,
          respawnS: DEFAULT_SIM_PARAMS.gridlock.respawnS,
          source: { place: 'town' },
        },
        dayCoreTrips(routedTrips(trips, ends, routes, 0), SEAM_S),
      );
      const core = decodeCore(decodeTiled(encodeCore(input)));
      const shown = (departS: number) => departS >= SEAM_S;
      const keep = { sampleS: 1, toleranceS: TOLERANCE_S, shown };
      const { paths, stuck } = dayPaths(core, createCoreRunner(core), untilS, keep);
      expect(stuck).toBe(0);
      expect(paths.length).toBeGreaterThan(300);
      // Every trip of the day is shown once: those before the seam a day later.
      expect(paths.length).toBe(core.trips.count - paths.filter((p) => p.departS >= DAY_S).length);
      const sliced = sliceDay(paths, core.roadFreeFlowS, SLICE_S);
      const meta: DayMeta = {
        startS: 0,
        endS: DAY_S,
        sliceS: SLICE_S,
        slices: sliced.entries.length,
        seamS: SEAM_S,
        dtS: 0.1,
        sampleS: 1,
        toleranceS: TOLERANCE_S,
        trips: paths.length,
        departedBefore: sliced.departedBefore,
        doneBefore: sliced.doneBefore,
        source: {},
      };
      const { cell, byAirside } = input.roads;
      const network = decodeDayNetwork(
        decodeTiled(
          encodeDayNetwork({
            meta,
            freeFlowS: core.roadFreeFlowS,
            recordCell: Int32Array.from(cell, (c, r) => (c >= 0 && !byAirside[r] ? c : -1)),
            neighbours: input.cells.neighbours,
            hulls: input.cells.hulls,
          }),
        ),
      );
      expect(network.meta.trips).toBe(paths.length);
      const slices: DaySlice[] = sliced.entries.map((entries, k) =>
        decodeDaySlice(decodeTiled(encodeDaySlice(k, k * SLICE_S, entries)), network),
      );
      const cursors = slices.map((s) => ({
        key: new Int32Array(s.count),
        road: new Int32Array(s.count),
        atS: -Infinity,
      }));
      const replay = (clockS: number) => {
        const k = sliceAt(clockS, SLICE_S);
        return sliceRecords(slices[k]!, network, clockS % DAY_S, cursors[k]!);
      };
      // Each shown trip's route, and its index among the shown (its id on the page).
      const shownId = new Int32Array(core.trips.count).fill(-1);
      let next = 0;
      for (let i = 0; i < core.trips.count; i++)
        if (shown(core.trips.departS[i]!)) shownId[i] = next++;
      const ff = network.roadFreeFlowS;
      const coveredOf = (id: number, road: number, along: number, near: number) => {
        const roads = paths[id]!.roads;
        let best = Infinity;
        let sum = 0;
        for (let r = 0; r < roads.length; r++) {
          if (roads[r] === road) {
            const at = sum + along * ff[road]!;
            if (Math.abs(at - near) < Math.abs(best - near)) best = at;
          }
          sum += ff[roads[r]!]!;
        }
        return best;
      };
      // The run again, sampled at the run times of the clock times checked (run time r is clock
      // time r mod 24 h).
      const clocks = [3.5, 7.75, 8.2, 12, 16.9, 17.5, 23.5, 0.02, 1.9, 2.99].map((h) => h * H);
      const runTimes = clocks
        .flatMap((c) => [c, c + DAY_S])
        .filter((r) => r <= untilS)
        .sort((x, y) => x - y);
      const expected = new Map<number, Map<number, number>>();
      const runner = createCoreRunner(core);
      for (const r of runTimes) {
        runner.warmUp(r);
        const on = new Map<number, number>();
        runner.sample(
          (i, coveredS) => shown(core.trips.departS[i]!) && on.set(shownId[i]!, coveredS),
        );
        expected.set(r, on);
      }
      let compared = 0;
      for (const clockS of clocks) {
        // The clock shows the trips of run times c and c + 24 h.
        const want = new Map(expected.get(clockS)!);
        for (const [id, c] of expected.get(clockS + DAY_S) ?? []) want.set(id, c);
        const got = replay(clockS);
        const ids = Array.from(got.id);
        expect(ids).toEqual([...want.keys()].sort((a, b) => a - b));
        for (let i = 0; i < got.count; i++) {
          const c = want.get(got.id[i]!)!;
          const at = coveredOf(got.id[i]!, got.road[i]!, got.along[i]!, c);
          expect(Math.abs(at - c)).toBeLessThan(TOLERANCE_S + 0.11);
          compared++;
        }
      }
      expect(compared).toBeGreaterThan(50);
      // Across midnight and the seam: the same cars, each a step further on.
      for (const edge of [DAY_S, SEAM_S]) {
        const before = replay(edge - 0.1);
        const after = replay(edge % DAY_S);
        const moved = new Map(Array.from(before.id, (id, i) => [id, i]));
        const same = Array.from(after.id).filter((id) => moved.has(id));
        expect(same.length).toBeGreaterThan(0);
        expect(same.length).toBeGreaterThanOrEqual(Math.min(before.count, after.count) - 1);
        for (const id of same) {
          const i = moved.get(id)!,
            j = Array.from(after.id).indexOf(id);
          const a = coveredOf(id, before.road[i]!, before.along[i]!, 0);
          const b = coveredOf(id, after.road[j]!, after.along[j]!, a);
          expect(b - a).toBeGreaterThanOrEqual(-0.01);
          expect(b - a).toBeLessThan(0.2);
        }
      }
      // Midnight has cars, and the counts run on through the day from it.
      expect(replay(0).count).toBeGreaterThan(0);
      const k = sliceAt(23.99 * H, SLICE_S);
      const late = replay(23.99 * H);
      expect(network.meta.departedBefore[k]! + late.departed).toBeLessThanOrEqual(paths.length);
      expect(network.meta.departedBefore[k]! + late.departed).toBeGreaterThan(0.99 * paths.length);
    },
    limit(240_000),
  );

  it('T587-day-clock a whole-day window follows the car run across midnight, and seeks any time', () => {
    const window: CarWindow = { startS: 0, endS: DAY_S };
    const clock = createDayClock(DAY_S - 5, 0);
    clock.setSpeed(10, 0);
    let car = { timeS: DAY_S - 5, playing: true, speed: 10, seek: 0 };
    const seen: { t: number; cars: boolean }[] = [];
    let snapMs = 0;
    for (let now = 0; now <= 2000; now += 16) {
      if (now - snapMs >= 100) {
        car = { ...car, timeS: (car.timeS + (10 * (now - snapMs)) / 1000) % DAY_S };
        snapMs = now;
      }
      const clockCar: CarClock = { ...car, ageMs: now - snapMs };
      const step = clock.step(now, window, clockCar, true);
      expect(step.seek).toBeNull();
      seen.push({ t: step.timeS, cars: step.cars });
    }
    expect(seen.every((s) => s.cars)).toBe(true);
    expect(seen.every((s) => s.t >= 0 && s.t < DAY_S)).toBe(true);
    // It went past midnight, onto the new day, never more than a frame's run apart.
    expect(seen.at(-1)!.t).toBeGreaterThan(5);
    expect(seen.at(-1)!.t).toBeLessThan(20);
    for (let k = 1; k < seen.length; k++) {
      const d = (seen[k]!.t - seen[k - 1]!.t + DAY_S) % DAY_S;
      expect(d).toBeLessThan(2);
    }
    // Set to any time: a seek there, the clock holding until the run answers it.
    clock.set(17.5 * H, 3000);
    const asked = clock.step(3000, window, { ...car, ageMs: 0 }, true);
    expect(asked.seek?.timeS).toBe(17.5 * H);
    expect(clock.step(3100, window, { ...car, ageMs: 0 }, true).timeS).toBe(17.5 * H);
    const answered = { timeS: 17.5 * H, playing: true, speed: 10, seek: asked.seek!.id, ageMs: 0 };
    const after = clock.step(3200, window, answered, true);
    expect(after.cars).toBe(true);
    expect(after.timeS).toBe(17.5 * H);
  });
});
