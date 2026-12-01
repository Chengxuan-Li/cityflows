import type { RailGraph } from '../../network/rail';
import {
  plannedCalls,
  plannedRuns,
  trainDefaults,
  trainPoseAt,
  trainPositionAt,
  type TrainRoute,
  type TrainTimetable,
} from '../../network/trains';
import { crossingPasses } from './crossings';
import { CROSSING_CLOSED, CROSSING_WARNING, type RailMover } from './mover';

type Event = { facility: number; enterS: number; exitS: number; warningS: number };
type Service = {
  departure: number;
  cycle: number;
  ageS: number;
  held: boolean;
  current: number[];
  proposed: number[];
  tailClearedS: number[];
  /** NaN: ordinary motion warning; Infinity: upstream interlock; finite: fresh warning. */
  warningStartedS: number[];
};
export type Clock = {
  routeId: string;
  requestedS: number;
  cycle: number;
  ageS: number;
  held: boolean;
  tailCleared?: { nodes: string[]; enterS: number; exitS: number; timeS: number }[];
  warningRestarts?: { nodes: string[]; enterS: number; exitS: number; startedS: number | null }[];
};

/** Time at a coordinate within one monotonic motion phase. */
function phaseTime(phase: TrainRoute['phases'][number], position: number) {
  let low = 0,
    high = phase.durationS;
  const forward = phase.speedMps + (phase.acceleration * phase.durationS) / 2 >= 0;
  for (let i = 0; i < 40; i++) {
    const mid = (low + high) / 2;
    const at = phase.positionM + phase.speedMps * mid + (phase.acceleration * mid * mid) / 2;
    if (at < position === forward) low = mid;
    else high = mid;
  }
  return phase.timeS + (low + high) / 2;
}

/** The trains on the timetable's clocks: each runs its route's motion by its own clock, which a
 * crossing held by a road vehicle or a track held by a delayed train stops. */
export function createTimetableMover(
  rail: RailGraph,
  table: TrainTimetable,
  /** Per facility, the warning before a train. */
  warningsS: readonly number[],
  dtS: number,
  startS: number,
  clocks?: Clock[],
) {
  const facilities = rail.facilities ?? [];
  const events = table.routes.map((route) => {
    const result: Event[] = [];
    facilities.forEach((facility, index) => {
      const warningS = warningsS[index]!;
      for (const [lo, hi] of crossingPasses(rail, route, facility))
        for (const phase of route.phases) {
          const end =
            phase.positionM +
            phase.speedMps * phase.durationS +
            (phase.acceleration * phase.durationS ** 2) / 2;
          const low = Math.max(lo, Math.min(phase.positionM, end));
          const high = Math.min(hi, Math.max(phase.positionM, end));
          if (low > high) continue;
          const forward = end >= phase.positionM;
          const enterS =
            Math.abs(end - phase.positionM) < 1e-9
              ? phase.timeS
              : phaseTime(phase, forward ? low : high);
          const exitS =
            Math.abs(end - phase.positionM) < 1e-9
              ? phase.timeS + phase.durationS
              : phaseTime(phase, forward ? high : low);
          const previous = result.at(-1);
          if (previous?.facility === index && enterS <= previous.exitS + 1e-6)
            previous.exitS = Math.max(previous.exitS, exitS);
          else result.push({ facility: index, enterS, exitS, warningS });
        }
    });
    return result.sort((a, b) => a.enterS - b.enterS || a.facility - b.facility);
  });
  const served = Uint8Array.from(facilities, (_, f) =>
    Number(events.some((e) => e.some((v) => v.facility === f))),
  );
  /** Without a served crossing the timetable runs as published. */
  const enabled = served.some(Boolean);
  const services: Service[] = [];
  const nextCycle = new Int32Array(table.departures.length);
  const warningMax = Math.max(0, ...events.flatMap((e) => e.map((v) => v.warningS)));
  // Initial occurrences include trains already inside the imported network.
  table.departures.forEach((d, i) => {
    const route = table.routes[d.route]!;
    nextCycle[i] = Math.floor((startS - d.timeS - route.durationS) / table.periodS);
  });
  let nextSpawnS = -Infinity;
  function spawn(timeS: number) {
    if (timeS + warningMax < nextSpawnS) return;
    nextSpawnS = Infinity;
    table.departures.forEach((departure, i) => {
      while (departure.timeS + nextCycle[i]! * table.periodS <= timeS + warningMax) {
        const cycle = nextCycle[i]!++;
        const ageS = timeS - departure.timeS - cycle * table.periodS;
        if (ageS < table.routes[departure.route]!.durationS + 1)
          services.push({
            departure: i,
            cycle,
            ageS,
            held: false,
            current: [],
            proposed: [],
            tailClearedS: events[departure.route]!.map((event) =>
              ageS > event.exitS ? timeS - (ageS - event.exitS) : Infinity,
            ),
            warningStartedS: events[departure.route]!.map(() => NaN),
          });
      }
      nextSpawnS = Math.min(nextSpawnS, departure.timeS + nextCycle[i]! * table.periodS);
    });
  }
  let snapshotTimeS = startS;
  spawn(startS);
  for (const clock of clocks ?? []) {
    const departure = table.departures.findIndex(
      (d) => d.requestedS === clock.requestedS && table.routes[d.route]!.id === clock.routeId,
    );
    if (departure < 0) continue;
    let service = services.find((s) => s.departure === departure && s.cycle === clock.cycle);
    if (!service) {
      service = {
        departure,
        cycle: clock.cycle,
        ageS: clock.ageS,
        held: false,
        current: [],
        proposed: [],
        tailClearedS: [],
        warningStartedS: [],
      };
      services.push(service);
    }
    service.ageS = clock.ageS;
    service.held = clock.held;
    service.tailClearedS = events[table.departures[departure]!.route]!.map((event) => {
      if (clock.ageS <= event.exitS) return Infinity;
      const nodes = facilities[event.facility]!.nodes;
      const previous = clock.tailCleared?.find(
        (clear) =>
          clear.enterS === event.enterS &&
          clear.exitS === event.exitS &&
          clear.nodes.length === nodes.length &&
          clear.nodes.every((node) => nodes.includes(node)),
      );
      return previous?.timeS ?? startS - (clock.ageS - event.exitS);
    });
    service.warningStartedS = events[table.departures[departure]!.route]!.map((event) => {
      const nodes = facilities[event.facility]!.nodes;
      const previous = clock.warningRestarts?.find(
        (warning) =>
          warning.enterS === event.enterS &&
          warning.exitS === event.exitS &&
          warning.nodes.length === nodes.length &&
          warning.nodes.every((n) => nodes.includes(n)),
      );
      return previous ? (previous.startedS ?? Infinity) : NaN;
    });
  }
  function tracksAt(service: Service, age: number, into: number[]) {
    into.length = 0;
    const route = table.routes[table.departures[service.departure]!.route]!;
    if (age < 0 || age >= route.durationS) return;
    const at = trainPositionAt(route, age).positionM;
    const half = trainDefaults[route.kind].lengthM / 2;
    let low = 0,
      high = route.sections.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (route.sections[mid]!.endM <= at - half) low = mid + 1;
      else high = mid;
    }
    for (let i = low; i < route.sections.length && route.sections[i]!.startM < at + half; i++)
      into.push(route.sections[i]!.track);
  }
  const trackOwners = new Int32Array(rail.tracks.length);
  const nextOwners = new Int32Array(rail.tracks.length);
  /** TASK-228: per route, its occupancy by track (`TrainRoute.occupancy`, one entry per section),
   * and whether two routes run a shared track in opposite directions (a route that turns back at a
   * terminal runs each of its tracks both ways). */
  const occupancyByTrack = table.routes.map((route) => {
    const byTrack = new Map<number, { enterS: number; exitS: number; forward: boolean }[]>();
    route.occupancy.forEach((o, i) => {
      const list = byTrack.get(o.track) ?? [];
      list.push({ enterS: o.enterS, exitS: o.exitS, forward: route.sections[i]!.forward });
      byTrack.set(o.track, list);
    });
    return byTrack;
  });
  const opposes = table.routes.map((a, i) =>
    table.routes.map((b, j) =>
      [...occupancyByTrack[i]!].some(([track, mine]) =>
        occupancyByTrack[j]!.get(track)?.some(
          (theirs) =>
            a.terminal !== undefined ||
            b.terminal !== undefined ||
            mine.some((m) => m.forward !== theirs.forward),
        ),
      ),
    ),
  );
  /** The services in service behind their timetable at the start of the step, and whether each
   * was standing (held) then. */
  const delayed: number[] = [];
  const delayedStanding: boolean[] = [];
  /** TASK-228: whether a service about to enter at `ageS` on `route` waits for the delayed service
   * `delayed[k]`. As before TASK-228, it waits for a delayed run of its own route, and for one on
   * a route running a shared track in the opposite direction, since the two could meet head on.
   * For any other route it waits only when, on the delayed service's clock, the delayed one would
   * still hold a shared track while the entering one is on it: the timetable's own check
   * (`buildTimetable`) on live clocks. A delayed service standing still holds every shared track
   * still ahead of it without end, since when it moves again is not known. Before, one delayed
   * tram held every unstarted run of every route sharing any of its tracks until it left the map,
   * and the runs it held, late in turn, held the next ones (Freiburg's backlog). */
  function waitsFor(k: number, route: number, ageS: number) {
    const other = services[delayed[k]!]!;
    const theirs = table.departures[other.departure]!.route;
    if (theirs === route || opposes[theirs]![route]) return true;
    const mine = occupancyByTrack[route]!;
    for (const o of table.routes[theirs]!.occupancy) {
      if (o.exitS <= other.ageS) continue;
      const exitS = delayedStanding[k] ? Infinity : o.exitS - other.ageS;
      for (const m of mine.get(o.track) ?? [])
        if (m.enterS - ageS < exitS && m.exitS - ageS > o.enterS - other.ageS) return true;
    }
    return false;
  }
  const behindS = (service: Service, timeS: number) =>
    timeS -
    table.departures[service.departure]!.timeS -
    service.cycle * table.periodS -
    service.ageS;

  const mover: RailMover = {
    table,
    served,
    controlled: enabled,
    step(timeS, occupied) {
      snapshotTimeS = timeS + dtS;
      if (!enabled) return;
      spawn(timeS);
      trackOwners.fill(-1);
      nextOwners.fill(-1);
      delayed.length = 0;
      delayedStanding.length = 0;
      for (let i = 0; i < services.length; i++) {
        const service = services[i]!;
        tracksAt(service, service.ageS, service.current);
        tracksAt(service, service.ageS + dtS, service.proposed);
        for (const track of service.current) trackOwners[track] = i;
        if (service.current.length && behindS(service, timeS) > dtS) {
          delayed.push(i);
          delayedStanding.push(service.held);
        }
      }
      for (let i = 0; i < services.length; i++) {
        const service = services[i]!;
        const route = table.departures[service.departure]!.route;
        const next = service.ageS + dtS;
        const blocked = events[route]!.find(
          (event) =>
            occupied[event.facility] && service.ageS <= event.enterS && next >= event.enterS - dtS,
        );
        service.held = blocked !== undefined;
        // A delayed train keeps its physical track reservation; following/opposing services
        // wait before their nose enters it. Other routes retain their own clocks.
        const trackHeld =
          service.proposed.some(
            (track) =>
              (trackOwners[track] !== -1 && trackOwners[track] !== i) || nextOwners[track] !== -1,
          ) ||
          (!service.current.length &&
            service.proposed.length > 0 &&
            delayed.some((_, k) => waitsFor(k, route, service.ageS)));
        // TASK-225: a service standing still for its track (or before it enters the map) does
        // not keep a crossing it has not reached closed; a fresh warning runs when it moves.
        events[route]!.forEach((event, index) => {
          if (
            service.ageS < event.enterS &&
            service.ageS >= event.enterS - event.warningS &&
            ((blocked && event.facility !== blocked.facility && event.enterS > blocked.enterS) ||
              (trackHeld && next < event.enterS - dtS))
          )
            service.warningStartedS[index] = Infinity;
          else if (service.warningStartedS[index] === Infinity)
            service.warningStartedS[index] = timeS;
        });
        // A downstream discharge may reopen while the train is positively held at a
        // different crossing. Its nose cannot enter until a full new warning completes.
        if (!service.held)
          service.held = events[route]!.some(
            (event, index) =>
              Number.isFinite(service.warningStartedS[index]) &&
              timeS < service.warningStartedS[index]! + event.warningS &&
              service.ageS <= event.enterS &&
              next >= event.enterS - dtS,
          );
        if (!service.held) service.held = trackHeld;
        if (!service.held) {
          events[route]!.forEach((event, index) => {
            if (service.ageS <= event.exitS && next > event.exitS)
              service.tailClearedS[index] = timeS + event.exitS - service.ageS;
            if (next > event.enterS) service.warningStartedS[index] = NaN;
          });
          service.ageS = next;
          for (const track of service.proposed) nextOwners[track] = i;
        } else service.proposed.length = 0;
      }
      for (let i = services.length - 1; i >= 0; i--)
        if (
          services[i]!.ageS >=
            table.routes[table.departures[services[i]!.departure]!.route]!.durationS &&
          services[i]!.tailClearedS.every((cleared) => snapshotTimeS > cleared + 1)
        )
          services.splice(i, 1);
    },
    settle(occupied) {
      for (const service of services)
        for (const event of events[table.departures[service.departure]!.route]!)
          if (
            occupied[event.facility] &&
            service.ageS >= event.enterS &&
            service.ageS <= event.exitS
          ) {
            service.ageS = event.enterS - dtS;
            service.held = true;
          }
      for (const service of services)
        events[table.departures[service.departure]!.route]!.forEach((event, index) => {
          if (service.ageS <= event.exitS) service.tailClearedS[index] = Infinity;
        });
    },
    crossings(states) {
      for (const service of services) {
        const route = table.departures[service.departure]!.route;
        for (const [index, event] of events[route]!.entries()) {
          if (
            service.ageS < event.enterS - event.warningS ||
            (service.ageS > event.exitS && snapshotTimeS > service.tailClearedS[index]! + 1)
          )
            continue;
          const warningStart = service.warningStartedS[index]!;
          if (warningStart === Infinity) continue;
          const state = (
            Number.isNaN(warningStart)
              ? service.ageS >= event.enterS - event.warningS + 3
              : snapshotTimeS >= warningStart + 3
          )
            ? CROSSING_CLOSED
            : CROSSING_WARNING;
          states[event.facility] = Math.max(states[event.facility]!, state);
        }
      }
    },
    runs: () =>
      enabled
        ? services.map((s) => ({
            departure: s.departure,
            cycle: s.cycle,
            ageS: s.ageS,
            delayS: behindS(s, snapshotTimeS),
            held: s.held,
          }))
        : plannedRuns(table, snapshotTimeS),
    poses: () =>
      mover.runs().flatMap((run) => {
        const pose = trainPoseAt(rail, table, run.departure, run.cycle, run.ageS);
        if (pose && run.held) pose.speedMps = 0;
        return pose ? [pose] : [];
      }),
    calls: (run) => plannedCalls(table, run),
    status: () => null,
    hash: () => null,
  };
  return {
    ...mover,
    clocks: (): Clock[] =>
      services.map((s) => ({
        routeId: table.routes[table.departures[s.departure]!.route]!.id,
        requestedS: table.departures[s.departure]!.requestedS,
        cycle: s.cycle,
        ageS: s.ageS,
        held: s.held,
        warningRestarts: events[table.departures[s.departure]!.route]!.flatMap((event, index) =>
          Number.isNaN(s.warningStartedS[index])
            ? []
            : [
                {
                  nodes: facilities[event.facility]!.nodes,
                  enterS: event.enterS,
                  exitS: event.exitS,
                  startedS: Number.isFinite(s.warningStartedS[index])
                    ? s.warningStartedS[index]!
                    : null,
                },
              ],
        ),
        tailCleared: events[table.departures[s.departure]!.route]!.flatMap((event, index) =>
          Number.isFinite(s.tailClearedS[index])
            ? [
                {
                  nodes: facilities[event.facility]!.nodes,
                  enterS: event.enterS,
                  exitS: event.exitS,
                  timeS: s.tailClearedS[index]!,
                },
              ]
            : [],
        ),
      })),
  };
}
