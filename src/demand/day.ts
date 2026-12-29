import { createRandom, type Random } from '../geo/random';
import type { Vec2 } from '../geo/vec2';
import type { DemandConfig, Person, PlaceKind, TripRequest } from '../schema';
import type { DemandPlace } from './regional';
import type { Served } from './served';
import { tripVehicle } from './vehicle';

/**
 * TASK-587 (docs/decisions/2026-12-26-day-traffic.md): a whole weekday of car trips for the
 * regional persons (regional.ts: each with a home and a work place). Synthetic, as the morning
 * peak it extends: the same persons, now with the trips of their whole day by purpose.
 *
 * - **Work.** A share of the persons goes to work today, leaving home at an hour drawn from
 *   `workOut`, and back after a full-time or a part-time day. On the way some drop a child at a
 *   school (escort), and on the way home some stop to shop or for an errand.
 * - **Evenings.** Some workers go out again after they are home (leisure).
 * - **The others** (not at work today, or with no work place) make one or two home-based tours:
 *   shopping, errands, leisure or escort, each leaving at an hour drawn from its purpose's profile
 *   while they are at home.
 * - **Places.** A purpose's place is drawn among the places of its kinds by attraction times
 *   `exp(-d / scaleM)` from where the person is, within `4 scaleM` (a 2 km grid's squares); a leg
 *   no car can serve drops the tour, or for a stop or an escort the stop alone.
 * - **Times.** A chained leg leaves after the one before arrives (straight distance times 1.35 at
 *   `speedMps`, plus 3 minutes) and the stay. A trip after midnight is a trip of the same day's
 *   night (its departure taken modulo 24 hours): the day repeats.
 *
 * Every draw is on the person's own stream (`day:<person id>`), so a person's trips do not depend
 * on the others. Every trip is a car trip: the persons are the morning pack's drivers (99.7 % of
 * them drove there).
 */

export const DAY_S = 86_400;
const H = 3600;

export type DayPurpose = 'work' | 'home' | 'escort' | 'shopping' | 'errand' | 'leisure';
type OutPurpose = Exclude<DayPurpose, 'work' | 'home'>;

/**
 * Weekday trips by the hour they start (0 to 23), a share of the day's trips (all purposes and
 * modes). Shaped on the weekday curve of the German national travel survey, Mobilität in
 * Deutschland 2017 (infas, DLR, IVT and infas 360 for the BMVI, Ergebnisbericht, 2018/2019: the
 * trips by starting time over a weekday): low at night, a morning peak at 7 to 8, a plateau over
 * the middle of the day, and the day's peak at 16 to 18, falling through the evening. Hand-shaped
 * to that curve, not its published values; the day model below is tuned to it (T587).
 */
export const WEEKDAY_PROFILE: readonly number[] = [
  0.4, 0.2, 0.1, 0.1, 0.3, 1.2, 3.8, 8.0, 6.6, 5.4, 5.6, 6.0, 6.6, 6.4, 6.2, 7.0, 8.0, 8.2, 6.8,
  4.6, 3.0, 2.0, 1.2, 0.6,
];

export interface PurposeParams {
  kinds: readonly PlaceKind[];
  scaleM: number;
  /** Hourly weights (0 to 23; TASK-718 any number of equal bins) of the time its tour leaves home. */
  hours: readonly number[];
  /** The stay there, uniform, seconds. */
  stayS: readonly [number, number];
}

export interface DayParams {
  /** Of the persons with a work place, the share at work today. */
  worksShare: number;
  /** Weights of the bin (an hour of 24, TASK-590 a quarter hour of 96) a worker leaves home in. */
  workOut: readonly number[];
  /** The working day (leaving home to leaving work): full-time, else part-time; clamped. */
  fullTimeShare: number;
  fullTimeS: { meanS: number; sdS: number };
  partTimeS: { meanS: number; sdS: number };
  workS: readonly [number, number];
  /** Workers: an escort on the way to work, a stop on the way home (shopping, else an errand),
   * and going out in the evening (leisure). */
  escortShare: number;
  stopShare: number;
  stopShopping: number;
  eveningShare: number;
  /** Workers: a trip out from work and back in the working day (business, lunch, an errand),
   * leaving at an hour of `fromWork` at least an hour after arriving and before leaving. */
  fromWorkShare: number;
  fromWork: readonly number[];
  /** The others: the chance of a first and of a second home-based tour, and its purpose. */
  homeTours: readonly [number, number];
  homePurpose: Readonly<Record<OutPurpose, number>>;
  purposes: Readonly<Record<OutPurpose, PurposeParams>>;
  /** A chained leg's travel estimate: straight distance x 1.35 at this speed, plus 180 s. */
  speedMps: number;
}

/** TASK-587's hourly weights of the hour a worker leaves home: spread from 05:00 to 10:00. */
// prettier-ignore
export const SPREAD_WORK_OUT: readonly number[] = [
  0.05, 0.02, 0.02, 0.1, 0.8, 6, 18, 25, 21, 11, 5, 2.5, 1.5, 1.2, 1, 0.6, 0.3, 0.2, 0.1, 0.1, 0.1, 0.2,
  0.2, 0.1,
];

/**
 * TASK-590 (docs/decisions/2026-12-27-day-demand.md): the car commuters' departures from home by
 * quarter hour (96 weights summing to 1): a share `core` of them at a normal time around `peakH`
 * (standard deviation `sdH`, hours), the rest spread by the hourly weights `spread` (shift work,
 * flexible and part-time hours).
 */
export function commuteOut(
  core: number,
  peakH: number,
  sdH: number,
  spread: readonly number[] = SPREAD_WORK_OUT,
) {
  const total = spread.reduce((a, b) => a + b, 0);
  const normal = Array.from({ length: 96 }, (_, k) => {
    const h = (k + 0.5) / 4;
    return Math.exp(-0.5 * ((h - peakH) / sdH) ** 2);
  });
  const normalTotal = normal.reduce((a, b) => a + b, 0);
  return normal.map(
    (v, k) => (1 - core) * (spread[Math.floor(k / 4)]! / total / 4) + (core * v) / normalTotal,
  );
}

/** TASK-587's day: the work departures spread over the morning (`SPREAD_WORK_OUT`). */
// prettier-ignore
export const SPREAD_DAY: DayParams = {
  worksShare: 0.8,
  workOut: SPREAD_WORK_OUT,
  fullTimeShare: 0.72,
  fullTimeS: { meanS: 9 * H, sdS: 0.9 * H },
  partTimeS: { meanS: 5 * H, sdS: 1 * H },
  workS: [3 * H, 11 * H],
  escortShare: 0.1,
  stopShare: 0.25,
  stopShopping: 0.6,
  eveningShare: 0.2,
  fromWorkShare: 0.3,
  fromWork: [0, 0, 0, 0, 0, 0, 0, 0, 1, 3, 5, 7, 9, 8, 6, 5, 3, 1, 0, 0, 0, 0, 0, 0],
  homeTours: [0.92, 0.55],
  homePurpose: { shopping: 0.38, errand: 0.27, leisure: 0.25, escort: 0.1 },
  purposes: {
    // Morning drop-offs and early-afternoon pick-ups.
    escort: { kinds: ['school'], scaleM: 2500, stayS: [120, 600],
      hours: [0, 0, 0, 0, 0, 0, 2, 40, 8, 1, 1, 2, 10, 14, 8, 6, 4, 2, 0, 0, 0, 0, 0, 0] },
    shopping: { kinds: ['retail'], scaleM: 3000, stayS: [900, 3600],
      hours: [0, 0, 0, 0, 0, 0, 0.5, 3, 6, 9, 11, 11, 9, 8, 8, 9, 10, 10, 8, 5, 2, 0.5, 0, 0] },
    errand: { kinds: ['retail', 'other'], scaleM: 4000, stayS: [600, 4800],
      hours: [0, 0, 0, 0, 0, 0, 1, 4, 9, 12, 12, 11, 8, 7, 9, 10, 9, 7, 4, 2, 1, 0, 0, 0] },
    leisure: { kinds: ['other', 'retail'], scaleM: 6000, stayS: [1800, 2 * H],
      hours: [0, 0, 0, 0, 0, 0, 0, 0.5, 2, 4, 5, 5, 5, 5, 6, 7, 9, 11, 11, 8, 4, 2, 0.5, 0.2] },
  },
  speedMps: 11,
};

/**
 * TASK-590 (docs/decisions/2026-12-27-day-demand.md): the day of the A2 pack at a 15 % share. As
 * `SPREAD_DAY`, but the car commute has its peak: 75 % of the workers leave home around 07:24
 * (standard deviation 33 minutes), the rest spread as before; and a full-time day is 9 hours with
 * a standard deviation of 36 minutes (54 before), so the way home has its peak too. The morning's
 * hour 07:00 to 08:00 then holds 15 % of the day's trips on A2 (8.1 % in the survey's curve), and
 * the cars on the road at 07:50 are about those of the morning pack (TASK-587) at the share's
 * scale. TASK-718: the A2 day until then (`DEFAULT_DAY` is now `MID_DAY`).
 */
export const PEAK_DAY: DayParams = {
  ...SPREAD_DAY,
  workOut: commuteOut(0.75, 7.4, 0.55),
  fullTimeS: { meanS: 9 * H, sdS: 0.6 * H },
};

/**
 * TASK-718 (docs/decisions/2026-12-29-morning-peak.md): the departures of car trips on a weekday
 * by quarter hour (96, per cent of the day's), from Mobilität in Deutschland 2023 (infas, DLR,
 * IVT and infas 360 for the BMDV): the departures that give the share of private cars on the road
 * by hour of Monday to Friday in the Ergebnisbericht's Abbildung 29 (read from its vector paths,
 * each value the hour before it), with car trips of MiD's mean driving time (Tabelle 21), and the
 * start-time bands of car drivers' trips of the Tabellenband (Tabelle A W7, "MIV (Fahrer)", moved
 * to the weekday by Tabelle B W7). MiD publishes no quarter hours: they are those of the fitted
 * curve (piecewise linear by half hours). The hours: `MID_CAR_WEEKDAY`.
 */
// prettier-ignore
export const MID_CAR_WEEKDAY_QUARTERS: readonly number[] = [
  0.002, 0.005, 0.008, 0.01, 0.011, 0.009, 0.009, 0.008,
  0.009, 0.013, 0.017, 0.021, 0.022, 0.019, 0.021, 0.025,
  0.045, 0.08, 0.132, 0.201, 0.287, 0.388, 0.53, 0.714,
  0.961, 1.272, 1.573, 1.862, 2.018, 2.038, 1.944, 1.734,
  1.538, 1.355, 1.246, 1.21, 1.237, 1.325, 1.411, 1.496,
  1.537, 1.535, 1.526, 1.508, 1.509, 1.529, 1.553, 1.583,
  1.586, 1.562, 1.531, 1.492, 1.489, 1.52, 1.579, 1.664,
  1.748, 1.829, 1.907, 1.98, 2.064, 2.16, 2.254, 2.344,
  2.404, 2.429, 2.422, 2.376, 2.29, 2.165, 2.012, 1.831,
  1.647, 1.46, 1.296, 1.155, 1.034, 0.933, 0.829, 0.724,
  0.631, 0.55, 0.494, 0.461, 0.446, 0.451, 0.449, 0.439,
  0.4, 0.332, 0.253, 0.161, 0.088, 0.035, 0.006, 0.002,
];

/** TASK-718: `MID_CAR_WEEKDAY_QUARTERS` by the hour (24, per cent of the day's car trips). */
export const MID_CAR_WEEKDAY: readonly number[] = Array.from({ length: 24 }, (_, h) =>
  MID_CAR_WEEKDAY_QUARTERS.slice(4 * h, 4 * h + 4).reduce((a, b) => a + b, 0),
);

/** A trip of the day: its purpose is the activity it goes to. */
export interface DayTrip {
  personId: string;
  from: number;
  to: number;
  /** Seconds since midnight, from 0 to under 24 hours (the day repeats). */
  departS: number;
  purpose: DayPurpose;
}

const GRID_M = 2000;

/** The places of a purpose's kinds by 2 km square, and a draw near a point. */
function chooser(places: readonly DemandPlace[], kinds: readonly PlaceKind[], scaleM: number) {
  const squares = new Map<string, number[]>();
  places.forEach((p, i) => {
    if (!kinds.includes(p.kind as PlaceKind) || !((p.attraction ?? 0) > 0)) return;
    const key = `${Math.floor(p.centroid.x / GRID_M)}:${Math.floor(p.centroid.y / GRID_M)}`;
    const list = squares.get(key);
    if (list) list.push(i);
    else squares.set(key, [i]);
  });
  const reach = Math.ceil((4 * scaleM) / GRID_M);
  const ids: number[] = [];
  const sums: number[] = [];
  return (at: Vec2, random: Random, not: readonly number[]) => {
    ids.length = 0;
    sums.length = 0;
    let total = 0;
    const gx = Math.floor(at.x / GRID_M),
      gy = Math.floor(at.y / GRID_M);
    for (let j = gy - reach; j <= gy + reach; j++)
      for (let i = gx - reach; i <= gx + reach; i++)
        for (const k of squares.get(`${i}:${j}`) ?? []) {
          if (not.includes(k)) continue;
          const c = places[k]!.centroid;
          const d = Math.hypot(c.x - at.x, c.y - at.y);
          if (d > 4 * scaleM) continue;
          total += places[k]!.attraction! * Math.exp(-d / scaleM);
          ids.push(k);
          sums.push(total);
        }
    if (!(total > 0)) return -1;
    const u = random.uniform(0, total);
    let low = 0,
      high = sums.length - 1;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (u < sums[mid]!) high = mid;
      else low = mid + 1;
    }
    return ids[low]!;
  };
}

/** A bin of the day by `weights` (24 hours, or TASK-590 any number of equal bins: 96 quarter
 * hours) from `earliestS` on (the share of a bin after it counted), then a time in it; null when no
 * weight is left before `latestS`. */
function drawTime(weights: readonly number[], earliestS: number, latestS: number, random: Random) {
  const n = weights.length;
  const B = DAY_S / n;
  const w = (h: number) =>
    (weights[h]! * Math.max(0, Math.min((h + 1) * B, latestS) - Math.max(h * B, earliestS))) / B;
  let total = 0;
  for (let h = 0; h < n; h++) total += w(h);
  if (!(total > 0)) return null;
  let u = random.uniform(0, total);
  let h = 0;
  while (h < n - 1 && (u -= w(h)) >= 0) h++;
  return random.uniform(Math.max(h * B, earliestS), Math.min((h + 1) * B, latestS));
}

const drawKey = <K extends string>(shares: Readonly<Record<K, number>>, random: Random): K => {
  const keys = Object.keys(shares).sort() as K[];
  let u = random.uniform(
    0,
    keys.reduce((s, k) => s + shares[k], 0),
  );
  for (const k of keys) if ((u -= shares[k]) < 0) return k;
  return keys.at(-1)!;
};

/**
 * The day's trips of `persons` (the regional persons, `places` in compiled order as
 * `demandPlaces` gives them), by person, each person's in order.
 */
export function dayTrips(
  places: readonly DemandPlace[],
  persons: readonly Pick<Person, 'id' | 'homePlaceId' | 'workPlaceId'>[],
  served: Served,
  seed: number,
  params: DayParams = DEFAULT_DAY,
): DayTrip[] {
  const index = new Map(places.map((p, i) => [p.id, i]));
  const purposes = Object.keys(params.purposes) as OutPurpose[];
  const choose = Object.fromEntries(
    purposes.map((k) => [k, chooser(places, params.purposes[k].kinds, params.purposes[k].scaleM)]),
  ) as Record<OutPurpose, ReturnType<typeof chooser>>;
  const random = createRandom(seed).derive('day');
  const travelS = (a: number, b: number) => {
    const p = places[a]!.centroid,
      q = places[b]!.centroid;
    return 180 + (1.35 * Math.hypot(p.x - q.x, p.y - q.y)) / params.speedMps;
  };
  const stay = (purpose: OutPurpose, r: Random) => r.uniform(...params.purposes[purpose].stayS);
  const out: DayTrip[] = [];
  for (const person of persons) {
    const r = random.derive(person.id);
    const home = index.get(person.homePlaceId)!;
    const work = person.workPlaceId === null ? -1 : index.get(person.workPlaceId)!;
    const trips: DayTrip[] = [];
    const leg = (from: number, to: number, departS: number, purpose: DayPurpose) =>
      trips.push({ personId: person.id, from, to, departS, purpose });
    const ok = (from: number, to: number) =>
      served(places[from]!.id, places[to]!.id, from === home);
    const gateway = places[home]!.kind === 'gateway';
    /** A home-based tour leaving at the purpose's hours between `earliestS` and `latestS`; the
     * time it is back, or null when none was made. */
    const tour = (purpose: OutPurpose, earliestS: number, latestS: number) => {
      const at = choose[purpose](places[home]!.centroid, r, [home, work]);
      if (at < 0 || !ok(home, at) || !ok(at, home)) return null;
      const leaveS = drawTime(params.purposes[purpose].hours, earliestS, latestS, r);
      if (leaveS === null) return null;
      const backS = leaveS + travelS(home, at) + stay(purpose, r);
      leg(home, at, leaveS, purpose);
      leg(at, home, backS, 'home');
      return backS + travelS(at, home);
    };
    const working =
      work >= 0 && ok(home, work) && ok(work, home) && (gateway || r.next() < params.worksShare);
    if (working) {
      const leaveS = drawTime(params.workOut, 0, DAY_S, r)!;
      let at = home;
      let t = leaveS;
      if (!gateway && r.next() < params.escortShare) {
        const school = choose.escort(places[home]!.centroid, r, [home, work]);
        if (school >= 0 && ok(home, school) && ok(school, work)) {
          leg(home, school, t, 'escort');
          t += travelS(home, school) + stay('escort', r);
          at = school;
        }
      }
      leg(at, work, t, 'work');
      const fullTime = r.next() < params.fullTimeShare;
      const { meanS, sdS } = fullTime ? params.fullTimeS : params.partTimeS;
      const dayS = Math.min(params.workS[1], Math.max(params.workS[0], r.normal(meanS, sdS)));
      let homeS = leaveS + dayS;
      if (!gateway && r.next() < params.fromWorkShare) {
        const arrivedS = t + travelS(at, work);
        const outS = drawTime(params.fromWork, arrivedS + H, homeS - H, r);
        const to = choose.errand(places[work]!.centroid, r, [home, work]);
        if (outS !== null && to >= 0 && ok(work, to) && ok(to, work)) {
          leg(work, to, outS, 'errand');
          leg(
            to,
            work,
            Math.min(homeS - 600, outS + travelS(work, to) + stay('errand', r)),
            'work',
          );
        }
      }
      if (!gateway && r.next() < params.stopShare) {
        const purpose = r.next() < params.stopShopping ? 'shopping' : 'errand';
        const stop = choose[purpose](places[home]!.centroid, r, [home, work]);
        if (stop >= 0 && ok(work, stop) && ok(stop, home)) {
          leg(work, stop, homeS, purpose);
          homeS += travelS(work, stop) + stay(purpose, r);
          leg(stop, home, homeS, 'home');
          homeS += travelS(stop, home);
        } else {
          leg(work, home, homeS, 'home');
          homeS += travelS(work, home);
        }
      } else {
        leg(work, home, homeS, 'home');
        homeS += travelS(work, home);
      }
      if (!gateway && r.next() < params.eveningShare) tour('leisure', homeS + 1800, DAY_S);
    } else if (!gateway) {
      let freeS = 0;
      for (const chance of params.homeTours) {
        if (r.next() >= chance) break;
        const back = tour(drawKey(params.homePurpose, r), freeS, DAY_S);
        if (back === null) break;
        freeS = back + 1800;
      }
    }
    for (const trip of trips)
      out.push({ ...trip, departS: ((trip.departS % DAY_S) + DAY_S) % DAY_S });
  }
  return out;
}

/** The day's trips as the schedule's car trips (`scheduleTrips`' shape), sorted by departure
 * then id. */
export function dayTripRequests(
  places: readonly DemandPlace[],
  trips: readonly DayTrip[],
  demand: DemandConfig,
): TripRequest[] {
  const count = new Map<string, number>();
  return trips
    .map((trip) => {
      const k = (count.get(trip.personId) ?? 0) + 1;
      count.set(trip.personId, k);
      const id = `${trip.personId}:day:${k}`;
      const from = places[trip.from]!.id,
        to = places[trip.to]!.id;
      return {
        id,
        personId: trip.personId,
        originPlaceId: from,
        destinationPlaceId: to,
        departS: trip.departS,
        mode: 'car' as const,
        legs: [{ mode: 'car' as const, fromPlaceId: from, toPlaceId: to }],
        ...tripVehicle(id, demand, 'local', 'car'),
      };
    })
    .sort((a, b) => a.departS - b.departS || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** The share of `departures` (seconds of the day) starting in each hour, 0 to 23. */
export function hourlyShares(departures: Iterable<number>) {
  const counts = new Array<number>(24).fill(0);
  let n = 0;
  for (const s of departures) {
    counts[Math.floor((((s % DAY_S) + DAY_S) % DAY_S) / H)]!++;
    n++;
  }
  return counts.map((c) => (n ? c / n : 0));
}

/**
 * TASK-718 (docs/decisions/2026-12-29-morning-peak.md): the A2 day whose car departures follow
 * MiD's weekday car profile (`MID_CAR_WEEKDAY_QUARTERS`). The persons, purposes, chains and shares
 * of `PEAK_DAY`; the work departures by quarter hour, the trips out from work and the tours' hours
 * fitted to the profile (iterative proportional fitting on the A2 persons at 15 %, the ratios
 * smoothed over neighbouring bins: `a2/r2/718/scripts/fit-day.ts`), with no work departure from
 * 14:00 and no leisure tour from 21:00 on (their way home would fall in MiD's quiet night), and a
 * full-time day of 9 hours with TASK-587's standard deviation of 54 minutes. Weights in per cent;
 * their bins are hours, or quarter hours for `workOut`.
 */
// prettier-ignore
export const MID_DAY: DayParams = {
  ...PEAK_DAY,
  workOut: [
    0, 0, 0, 0.0203, 0.0281, 0.0237, 0.0363, 0.0264, 0.0269, 0.0546, 0.0673, 0.0709,
    0.0769, 0.051, 0.104, 0.0825, 0.206, 0.299, 0.56, 0.591, 1.1, 1.35, 2.03, 2.7,
    3.47, 4.55, 5.92, 6.65, 6.79, 6.73, 6.19, 5.38, 4.56, 3.95, 3.61, 3.34,
    3.18, 3.22, 3.47, 3.62, 2.91, 3.03, 2.53, 2.78, 0.613, 1.09, 0.719, 0.623,
    0.381, 0.157, 0.0828, 0.0799, 0.0982, 0.14, 0.244, 0.396, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  ],
  fullTimeS: { meanS: 9 * H, sdS: 0.9 * H },
  fromWork: [
    0, 0, 0, 0, 0, 0, 0, 0, 1.63, 3.74, 7.75, 18,
    16.6, 14.6, 17.4, 13.5, 6.21, 0.554, 0, 0, 0, 0, 0, 0,
  ],
  purposes: {
    escort: { ...PEAK_DAY.purposes.escort, hours: [
      0, 0, 0, 0, 0, 0, 2.14, 38.6, 6.78, 0.649, 0.807, 2.68,
      9.61, 13.3, 12.1, 8.41, 4.31, 0.577, 0, 0, 0, 0, 0, 0,
    ] },
    shopping: { ...PEAK_DAY.purposes.shopping, hours: [
      0, 0, 0, 0, 0, 0, 0.575, 3.12, 5.47, 6.28, 9.54, 15.9,
      9.3, 8.17, 13, 13.6, 11.6, 3.1, 0.146, 0.00267, 0.00171, 0.26, 0, 0,
    ] },
    errand: { ...PEAK_DAY.purposes.errand, hours: [
      0, 0, 0, 0, 0, 0, 1.08, 3.92, 7.74, 7.9, 9.82, 15,
      7.8, 6.74, 13.8, 14.2, 9.85, 2.05, 0.0688, 0.00101, 0, 0, 0, 0,
    ] },
    leisure: { ...PEAK_DAY.purposes.leisure, hours: [
      0, 0, 0, 0, 0, 0, 0, 0.847, 2.97, 4.55, 7.07, 11.8,
      8.43, 8.32, 15.9, 17.2, 17, 5.57, 0.327, 0.00697, 0.00557, 0, 0, 0,
    ] },
  },
};

/** The day `dayTrips` makes unless told otherwise: TASK-718's. */
export const DEFAULT_DAY: DayParams = MID_DAY;
