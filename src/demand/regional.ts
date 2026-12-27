import { createRandom, type Random } from '../geo/random';
import type { Vec2 } from '../geo/vec2';
import type { CompiledCity } from '../network';
import type { City, DemandConfig, Person } from '../schema';
import { withHouseholds } from './households';
import { servedTrips, type Served } from './served';

/**
 * Large regions (docs/decisions/2026-12-20-large-regions-plan.md, "The pilot's traffic"): a
 * synthetic, hierarchical commuter demand. Zones (counties and municipalities) first, then places:
 *
 * 1. Each place's zone: the zone whose boundary holds its centroid; a gateway is the outside, one
 *    zone more; any other place outside every zone has no residents or jobs here.
 * 2. Zone to zone: a doubly constrained gravity model. A zone sends its persons (as
 *    `generatePopulation` counts them: a home's population times `personsPerResident`) and
 *    attracts in proportion to its jobs, scaled to the persons; the deterrence between two zones
 *    is `exp(-d / scaleM)` averaged over their homes and jobs gathered in `gridM` squares, so
 *    a zone's pull on itself follows how its homes and jobs lie, with no made-up inner distance.
 *    Balanced by Furness iterations.
 * 3. Place: each person draws a destination zone by its home zone's row of the matrix; inside the
 *    home zone the work place by the app's place gravity (`generatePopulation`: jobs times
 *    `exp(-d / gravityScaleM)`), in another zone by jobs alone. A work place no car from the home
 *    can serve (a gateway's, TASK-288) is drawn again among those it can.
 *
 * Every draw is on the person's own stream (`person:<home>:<i>`), so the persons, their ids and
 * seeds are a pure function of the places, the zones and the seed, whatever order or batch
 * they are made in. No Bundesagentur data: the zones' persons and jobs are the places', which the
 * importer derives from OSM floor area.
 */

export interface DemandZone {
  id: string;
  name: string;
  /** Boundary rings in the local frame; a point is inside when it lies inside an odd number of
   * them (outer rings and holes alike). */
  rings: readonly (readonly Vec2[])[];
}

export interface RegionalParams {
  /** Zone-to-zone deterrence `exp(-d / scaleM)`, d in metres between squares. */
  scaleM: number;
  /** The squares homes and jobs are gathered in for the deterrence. */
  gridM: number;
  /** Furness iterations (a fixed count: the matrix does not depend on a tolerance). */
  iterations: number;
}

export const DEFAULT_REGIONAL: RegionalParams = { scaleM: 10000, gridM: 1000, iterations: 60 };

/** What the model reads of a place. */
export interface DemandPlace {
  id: string;
  kind: string;
  centroid: Vec2;
  population: number;
  jobs: number;
  /** The place's weight for visits other than work (TASK-587's day, day.ts). */
  attraction?: number;
}

function ringBox(rings: DemandZone['rings']) {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const ring of rings)
    for (const { x, y } of ring) {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  return { minX, minY, maxX, maxY };
}

/** The index of the first zone holding each point (even-odd over its rings), -1 for none. */
export function zonesOf(zones: readonly DemandZone[], points: readonly Vec2[]): Int32Array {
  const boxes = zones.map((zone) => ringBox(zone.rings));
  return Int32Array.from(points, ({ x, y }) => {
    for (let z = 0; z < zones.length; z++) {
      const box = boxes[z]!;
      if (x < box.minX || x > box.maxX || y < box.minY || y > box.maxY) continue;
      let inside = false;
      for (const ring of zones[z]!.rings)
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
          const a = ring[i]!,
            b = ring[j]!;
          if (a.y > y !== b.y > y && x < a.x + ((b.x - a.x) * (y - a.y)) / (b.y - a.y))
            inside = !inside;
        }
      if (inside) return z;
    }
    return -1;
  });
}

/**
 * The zone-to-zone deterrence: for each pair, `exp(-d / scaleM)` between the zones' homes
 * (weights `from`) and jobs (weights `to`), each gathered by zone into `gridM` squares at their
 * weighted centres. Row-major, `zoneCount` squared; 0 where a zone has no weight.
 */
export function zoneDeterrence(
  zoneCount: number,
  zoneOf: ArrayLike<number>,
  points: readonly Vec2[],
  from: ArrayLike<number>,
  to: ArrayLike<number>,
  { scaleM, gridM }: Pick<RegionalParams, 'scaleM' | 'gridM'>,
): Float64Array {
  const gather = (weights: ArrayLike<number>) => {
    const squares = new Map<string, { zone: number; w: number; x: number; y: number }>();
    points.forEach((p, i) => {
      const w = weights[i]!;
      const zone = zoneOf[i]!;
      if (!(w > 0) || zone < 0) return;
      const key = `${zone}:${Math.floor(p.x / gridM)}:${Math.floor(p.y / gridM)}`;
      const s = squares.get(key);
      if (s) {
        s.w += w;
        s.x += w * p.x;
        s.y += w * p.y;
      } else squares.set(key, { zone, w, x: w * p.x, y: w * p.y });
    });
    return [...squares.keys()].sort().map((key) => {
      const s = squares.get(key)!;
      return { zone: s.zone, w: s.w, x: s.x / s.w, y: s.y / s.w };
    });
  };
  const homes = gather(from);
  const jobs = gather(to);
  const sum = new Float64Array(zoneCount * zoneCount);
  const homeW = new Float64Array(zoneCount);
  const jobW = new Float64Array(zoneCount);
  for (const h of homes) homeW[h.zone]! += h.w;
  for (const j of jobs) jobW[j.zone]! += j.w;
  for (const h of homes) {
    const row = h.zone * zoneCount;
    for (const j of jobs)
      sum[row + j.zone]! += h.w * j.w * Math.exp(-Math.hypot(h.x - j.x, h.y - j.y) / scaleM);
  }
  for (let a = 0; a < zoneCount; a++)
    for (let b = 0; b < zoneCount; b++) {
      const w = homeW[a]! * jobW[b]!;
      sum[a * zoneCount + b] = w > 0 ? sum[a * zoneCount + b]! / w : 0;
    }
  return sum;
}

/**
 * A doubly constrained gravity model: `T[i][j] = a_i O_i b_j D_j F[i][j]`, with each row summing
 * to `origins[i]` and each column to `destinations[j]` scaled so both sum alike. Row-major.
 */
export function gravityMatrix(
  origins: ArrayLike<number>,
  destinations: ArrayLike<number>,
  deterrence: Float64Array,
  iterations: number,
): Float64Array {
  const n = origins.length;
  let totalO = 0;
  let totalD = 0;
  for (let i = 0; i < n; i++) {
    totalO += origins[i]!;
    totalD += destinations[i]!;
  }
  const D = Float64Array.from({ length: n }, (_, j) =>
    totalD > 0 ? (destinations[j]! * totalO) / totalD : 0,
  );
  const a = new Float64Array(n).fill(1);
  const b = new Float64Array(n).fill(1);
  for (let k = 0; k < iterations; k++) {
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (let j = 0; j < n; j++) s += b[j]! * D[j]! * deterrence[i * n + j]!;
      a[i] = s > 0 ? 1 / s : 0;
    }
    for (let j = 0; j < n; j++) {
      let s = 0;
      for (let i = 0; i < n; i++) s += a[i]! * origins[i]! * deterrence[i * n + j]!;
      b[j] = s > 0 ? 1 / s : 0;
    }
  }
  const t = new Float64Array(n * n);
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++)
      t[i * n + j] = a[i]! * origins[i]! * b[j]! * D[j]! * deterrence[i * n + j]!;
  return t;
}

/** A draw by cumulative weights (ascending, the last the total): the index, -1 if all are 0. */
function drawIndex(cumulative: ArrayLike<number>, random: Random) {
  const total = cumulative[cumulative.length - 1] ?? 0;
  if (!(total > 0)) return -1;
  const u = random.uniform(0, total);
  let low = 0;
  let high = cumulative.length - 1;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (u < cumulative[mid]!) high = mid;
    else low = mid + 1;
  }
  return low;
}

const cumulate = (values: readonly number[]) => {
  let total = 0;
  return Float64Array.from(values, (v) => (total += v));
};

export interface RegionalDemand {
  /** Zones, then the outside (`zoneCount` is zones plus one). */
  zoneCount: number;
  /** Each place's zone (the outside for a gateway), -1 for none. */
  zoneOfPlace: Int32Array;
  /** Persons by home zone and jobs by zone, the deterrence and the gravity matrix (row-major). */
  persons: Float64Array;
  jobs: Float64Array;
  deterrence: Float64Array;
  matrix: Float64Array;
}

/** Steps 1 and 2: the places' zones and the zone-to-zone matrix. */
export function regionalMatrix(
  places: readonly DemandPlace[],
  zones: readonly DemandZone[],
  personsPerResident: number,
  params: RegionalParams = DEFAULT_REGIONAL,
): RegionalDemand {
  const outside = zones.length;
  const zoneCount = zones.length + 1;
  const inZone = zonesOf(
    zones,
    places.map((p) => p.centroid),
  );
  const zoneOfPlace = Int32Array.from(places, (p, i) =>
    p.kind === 'gateway' ? outside : inZone[i]!,
  );
  const homeCount = places.map((p) =>
    p.kind === 'residential' || p.kind === 'gateway'
      ? Math.round(p.population * personsPerResident)
      : 0,
  );
  const jobCount = places.map((p) => Math.max(0, p.jobs));
  const persons = new Float64Array(zoneCount);
  const jobs = new Float64Array(zoneCount);
  places.forEach((_, i) => {
    const z = zoneOfPlace[i]!;
    if (z < 0) return;
    persons[z]! += homeCount[i]!;
    jobs[z]! += jobCount[i]!;
  });
  const deterrence = zoneDeterrence(
    zoneCount,
    zoneOfPlace,
    places.map((p) => p.centroid),
    homeCount,
    jobCount,
    params,
  );
  const matrix = gravityMatrix(persons, jobs, deterrence, params.iterations);
  return { zoneCount, zoneOfPlace, persons, jobs, deterrence, matrix };
}

/**
 * Step 3: the persons (without households) of the homes listed, in that order; `places` all of
 * them, `demand` from `regionalMatrix`. A pure function of its inputs for each home, so homes may
 * be done in any batches (per zone, per shard) and joined in place order.
 */
export function regionalPersons(
  places: readonly DemandPlace[],
  demand: RegionalDemand,
  config: Pick<DemandConfig, 'seed' | 'personsPerResident' | 'carShare' | 'gravityScaleM'>,
  served: Served,
  homes: readonly number[] = places.map((_, i) => i),
): Omit<Person, 'householdId'>[] {
  const { zoneCount, zoneOfPlace, matrix } = demand;
  const random = createRandom(config.seed).derive('regional');
  const workByZone = Array.from({ length: zoneCount }, () => [] as number[]);
  places.forEach((p, i) => {
    if (p.jobs > 0 && zoneOfPlace[i]! >= 0) workByZone[zoneOfPlace[i]!]!.push(i);
  });
  const jobsCumulative = workByZone.map((list) => cumulate(list.map((i) => places[i]!.jobs)));
  // Each zone's work places' centroids and jobs as arrays, for the place gravity of each home.
  const work = workByZone.map((list) => ({
    x: Float64Array.from(list, (w) => places[w]!.centroid.x),
    y: Float64Array.from(list, (w) => places[w]!.centroid.y),
    jobs: Float64Array.from(list, (w) => places[w]!.jobs),
  }));
  const rows = Array.from({ length: zoneCount }, (_, z) =>
    cumulate(Array.from(matrix.subarray(z * zoneCount, (z + 1) * zoneCount))),
  );
  const persons: Omit<Person, 'householdId'>[] = [];
  for (const h of homes) {
    const home = places[h]!;
    if (home.kind !== 'residential' && home.kind !== 'gateway') continue;
    const zone = zoneOfPlace[h]!;
    const count = Math.round(home.population * config.personsPerResident);
    if (zone < 0 || count === 0) continue;
    // By destination zone, lazily: the cumulative weights of its work places for this home (the
    // place gravity in the home's own zone, jobs elsewhere), and those it can serve.
    const weights = new Map<number, Float64Array>();
    const servable = new Map<number, Float64Array>();
    const checked = new Map<number, boolean>();
    const canServe = (w: number) => {
      let ok = checked.get(w);
      if (ok === undefined) {
        const id = places[w]!.id;
        ok = served(home.id, id, true) && served(id, home.id);
        checked.set(w, ok);
      }
      return ok;
    };
    const weightsIn = (z: number) => {
      let cumulative = weights.get(z);
      if (cumulative) return cumulative;
      const list = workByZone[z]!;
      if (z !== zone || z === zoneCount - 1) cumulative = jobsCumulative[z]!;
      else {
        // The same sums as cumulating `jobs * exp(-(d - nearest) / gravityScaleM)` over the list.
        const { x, y, jobs } = work[z]!;
        const { x: hx, y: hy } = home.centroid;
        const d = new Float64Array(list.length);
        let nearest = Infinity;
        for (let k = 0; k < d.length; k++) {
          d[k] = Math.hypot(x[k]! - hx, y[k]! - hy);
          nearest = Math.min(nearest, d[k]!);
        }
        cumulative = d;
        let total = 0;
        for (let k = 0; k < d.length; k++)
          cumulative[k] = total += jobs[k]! * Math.exp(-(d[k]! - nearest) / config.gravityScaleM);
      }
      weights.set(z, cumulative);
      return cumulative;
    };
    for (let i = 0; i < count; i++) {
      const id = `person:${home.id}:${i}`;
      const personRandom = random.derive(id);
      const hasCar = personRandom.next() < config.carShare;
      const to = drawIndex(rows[zone]!, personRandom);
      let work = -1;
      if (to >= 0) {
        const list = workByZone[to]!;
        const cumulative = weightsIn(to);
        const k = drawIndex(cumulative, personRandom);
        work = k >= 0 ? list[k]! : -1;
        if (work >= 0 && !canServe(work)) {
          let only = servable.get(to);
          if (!only) {
            let total = 0;
            only = Float64Array.from(list, (w, n) => {
              const weight = cumulative[n]! - (n ? cumulative[n - 1]! : 0);
              return (total += canServe(w) ? weight : 0);
            });
            servable.set(to, only);
          }
          const again = drawIndex(only, personRandom);
          // With no work place it can serve, the draw stands and the person stays home, as
          // `scheduleTrips` leaves them.
          if (again >= 0) work = list[again]!;
        }
      }
      persons.push({
        id,
        homePlaceId: home.id,
        workPlaceId: work >= 0 ? places[work]!.id : null,
        hasCar,
        agenda: [],
      });
    }
  }
  return persons;
}

/** The places as the model reads them: the compiled places (centroids) in compiled order. */
export function demandPlaces(city: City, compiled: CompiledCity): DemandPlace[] {
  return compiled.places.map((p) => {
    const place = city.places[p.id]!;
    return {
      id: p.id,
      kind: p.kind,
      centroid: p.centroid,
      population: place.population,
      jobs: place.jobs,
      attraction: place.attraction,
    };
  });
}

/**
 * The hierarchical population of `city` (compiled as `compiled`) for `zones`: `regionalMatrix`,
 * `regionalPersons` and households, in the shape `generatePopulation` gives, so `scheduleTrips`
 * makes their trips as it does the app's.
 */
export function regionalPopulation(
  city: City,
  compiled: CompiledCity,
  config: DemandConfig,
  zones: readonly DemandZone[],
  params: RegionalParams = DEFAULT_REGIONAL,
): { persons: Person[]; demand: RegionalDemand; places: DemandPlace[] } {
  const places = demandPlaces(city, compiled);
  const demand = regionalMatrix(places, zones, config.personsPerResident, params);
  const persons = regionalPersons(places, demand, config, servedTrips(city, compiled));
  return { persons: withHouseholds(city, persons, config.seed), demand, places };
}
