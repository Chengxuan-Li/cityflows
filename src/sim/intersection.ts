import { headingAtDistance, pointAtDistance } from '../geo/polyline';
import type { CMovement, CompiledCity } from '../network';
import { reservesCrossingSpace } from '../network/keep-clear';
import { tracksInService } from '../network/trams';
import { vehicleClasses, type SimParams } from '../schema';
import { reachableLanes, type Route } from '../routing';
import { AMBER, GREEN, RED, createSignalControl, type SignalControl } from './signals';
import { boxesOverlap, type PlanBox } from './ground-vehicles';
import { createVehicleProfiles, DRIVING, type Vehicles } from './vehicle';

/** Constant current acceleration, then the speed cap; a stop short of the target is unreachable. */
function travelTime(distance: number, speed: number, cap: number, acceleration: number) {
  if (distance <= 0) return 0;
  speed = Math.min(speed, cap);
  if (Math.abs(acceleration) < 1e-9) return speed > 0 ? distance / speed : Infinity;
  if (acceleration < 0) {
    const squared = speed * speed + 2 * acceleration * distance;
    return squared < 0 ? Infinity : (2 * distance) / (speed + Math.sqrt(squared));
  }
  const acceleratingDistance = (cap * cap - speed * speed) / (2 * acceleration);
  if (distance <= acceleratingDistance)
    return (2 * distance) / (Math.sqrt(speed * speed + 2 * acceleration * distance) + speed);
  return (cap - speed) / acceleration + (distance - acceleratingDistance) / cap;
}

/** TASK-444: kept on each side of a body that another would pass through. */
const TAIL_MARGIN_M = 0.1;

const busClass = vehicleClasses.indexOf('bus');

/** `waitsFor`: no movement, or the exit lane. */
const NOTHING = -1;
const EXIT = -2;

/** TASK-490: how long a head stands at its line before drivers who can still stop let it in. */
const LET_IN_AFTER_S = 60;
const STREAM = 1;
const ROOM = 2;

export type IntersectionObserver = (
  id: number,
  movement: CMovement,
  reason:
    | 'signal'
    | 'stop'
    | 'box'
    | 'exit-full'
    | 'movement'
    | 'approach'
    | 'gap'
    | 'merge'
    | 'let-in'
    | 'granted',
  other?: CMovement,
) => void;

export function createIntersections(
  compiled: CompiledCity,
  vehicles: Vehicles,
  params: SimParams,
  mergeAllows: (id: number, movement: CMovement) => boolean = () => true,
  options: {
    onDecision?: IntersectionObserver;
    acceleration?: (id: number) => number;
    groupRoute?: (id: number, movement: CMovement) => { route: Route; step: number } | null;
    routeVersion?: () => number;
    /** TASK-170: the run's signal control (timed and actuated signals); without it each signal
     * shows its compiled program at the step's time. */
    signalColors?: (timeS: number, colors: Uint8Array) => void;
    /** TASK-230: check the list of granted cars against `grants` at every `signals`. */
    checkGranted?: boolean;
  } = {},
) {
  // TASK-230: whether a movement leaves an inner road of a junction group, once per movement.
  const innerFlags = Uint8Array.from(compiled.movements, (movement) =>
    Number(compiled.roads[compiled.lanes[movement.fromLane]!.road]!.group !== undefined),
  );
  const inner = (movement: CMovement) => innerFlags[movement.idx] === 1;
  // TASK-230: flags in a typed array; the engine reads them with -1 for a car without a movement,
  // and a negative index into a plain array takes V8's slow lookup path.
  const continuations = Uint8Array.from(compiled.movements, (movement) => {
    const node = compiled.nodes[movement.node]!;
    return Number(
      node.control === 'uncontrolled' &&
        !node.signal &&
        movement.conflicts.length === 0 &&
        movement.turn !== 'merge' &&
        !movement.neverGreen &&
        !movement.turnOnRed &&
        compiled.nodes[movement.node]!.group === undefined,
    );
  });
  const colors = new Uint8Array(compiled.movements.length);
  const opposingZones = compiled.movements.map((movement) =>
    movement.conflicts.map((idx) => {
      const other = compiled.movements[idx]!;
      return other.conflictZones[other.conflicts.indexOf(movement.idx)]!;
    }),
  );
  // Grants persist to the movement exit, even after the rear clears a particular conflict.
  const occupancy = new Uint16Array(compiled.movements.length);
  const grants = new Int32Array(vehicles.count).fill(-1);
  const redGrants = new Uint8Array(vehicles.count);
  // Retain provenance until the rear clears the exit, without treating same-path leaders as conflicts.
  const exitedFrom = new Int32Array(vehicles.count).fill(-1);
  // TASK-460: the movements taken before `exitedFrom`, the last first, as far back as the body may reach.
  const earlier = Array.from({ length: vehicles.count }, (): number[] => []);
  // TASK-230: the cars holding a grant, at `grantedAt` (-1 for none), so that `signals` visits
  // them instead of every car. Listed from `grants` at the first `signals`: a live edit's patch
  // writes the carried grants into the new array before it.
  const granted: number[] = [];
  const grantedAt = new Int32Array(vehicles.count).fill(-1);
  let listed = false;
  const onRed = (movement: CMovement) => !!movement.turnOnRed && colors[movement.idx] === RED;
  // TASK-230: a minor movement at a stop sign, once per movement (every request asks).
  const stopSign = Uint8Array.from(compiled.movements, (movement) =>
    Number(compiled.nodes[movement.node]!.control === 'stop' && movement.priority < 10),
  );
  const atStopSign = (movement: CMovement) => !inner(movement) && stopSign[movement.idx] === 1;
  const needsStop = (movement: CMovement) =>
    atStopSign(movement) || (!inner(movement) && onRed(movement));
  // TASK-445, read and written only with `driver.waitingHeadKeepsClaim`: what a car's last refusal
  // was for (a conflicting movement, or its exit lane) and in which `resolve`, and whether a car it
  // does not outrank has gone before it into that exit lane.
  const { waitingHeadKeepsClaim } = params.driver;
  const waitsFor = new Int32Array(vehicles.count).fill(NOTHING);
  const refusedAt = new Int32Array(vehicles.count);
  let resolves = 0;
  const passed = new Uint8Array(vehicles.count);
  // TASK-490, read and written only with `driver.letWaitingHeadIn`: the `resolve` in which a car was
  // last refused for the traffic of another movement (`STREAM`) or for room on its exit (`ROOM`).
  const { letWaitingHeadIn } = params.driver;
  const heldAt = new Int32Array(vehicles.count).fill(-2);
  const heldFor = new Uint8Array(vehicles.count);
  const candidates = compiled.nodes.map((): number[] => []);
  const activeNodes: number[] = [];
  const headings = compiled.lanes.map((lane) =>
    headingAtDistance(lane.polyline, lane.cumulative, lane.lengthM),
  );
  const profiles = createVehicleProfiles(params);
  const profile = (id: number) => profiles[vehicles.vclass[id]!]!;
  const longestM = Math.max(...profiles.map((p) => p.lengthM));
  const allowedLanes = vehicleClasses.map((name) =>
    compiled.lanes.map((lane) => lane.allowed.includes(name)),
  );
  const reservedSpace = new Float64Array(compiled.lanes.length);
  // TASK-165: measure exit storage from the far edge of the crossing at the node the lane
  // leaves when that crossing keeps its queue reserve (TASK-381).
  const crosswalkEnd = new Float64Array(compiled.lanes.length);
  for (const { crossing } of compiled.walk.links) {
    if (!crossing) continue;
    for (const span of crossing.spans) {
      const lane = compiled.lanes[span.lane]!;
      if (compiled.roads[lane.road]!.from !== crossing.node) continue;
      if (!reservesCrossingSpace(compiled, crossing, span)) continue;
      crosswalkEnd[lane.idx] = Math.max(crosswalkEnd[lane.idx]!, span.atM + span.halfM);
    }
  }
  type Plan = { route: Route; step: number };
  type GroupPath = { movements: number[] } & Plan;
  // TASK-211: per-vehicle arrays are allocated whole; a sparse `[]` written at large ids turns
  // into a dictionary, and these are read for every car each step.
  const groupPaths = Array<GroupPath | undefined>(vehicles.count).fill(undefined);
  const groupOccupants = compiled.groups?.map(() => new Set<number>()) ?? [];

  function leaveGroup(id: number, lane?: number) {
    const chain = groupPaths[id];
    if (!chain) return;
    const exit = compiled.movements[chain.movements.at(-1)!]!.toLane;
    if (lane !== undefined && lane !== exit) return;
    reservedSpace[exit] = Math.max(
      0,
      reservedSpace[exit]! - profile(id).lengthM - params.idm.minGapM,
    );
    const first = compiled.movements[chain.movements[0]!]!;
    groupOccupants[compiled.nodes[first.node]!.group!]!.delete(id);
    groupPaths[id] = undefined;
  }
  const chainCache: (
    | {
        route: Route | null;
        step: number;
        version: number;
        chains: Map<number, GroupPath | undefined>;
      }
    | undefined
  )[] = Array(vehicles.count).fill(undefined);

  function entryChain(id: number, movement: CMovement, given?: Plan) {
    const route = vehicles.route[id]!;
    const step = vehicles.routeStep[id]!;
    const version = options.routeVersion?.() ?? 0;
    let cache = chainCache[id];
    if (cache?.route !== route || cache.step !== step || cache.version !== version) {
      cache = { route, step, version, chains: new Map() };
      chainCache[id] = cache;
    }
    if (cache.chains.has(movement.idx)) return cache.chains.get(movement.idx);
    const group = compiled.groups![compiled.nodes[movement.node]!.group!]!;
    const plan = given ?? (options.groupRoute ? options.groupRoute(id, movement) : { route, step });
    let chain: GroupPath | undefined;
    if (plan) {
      const lastRoad = plan.route.roads.at(-1)!;
      const endsInside = compiled.roads[lastRoad]!.group === group.idx;
      const remaining = plan.route.roads.length - 1 - plan.step;
      const usableExit = (movements: number[]) => {
        const exit = compiled.lanes[compiled.movements[movements.at(-1)!]!.toLane]!;
        const exitStep = plan.step + movements.length;
        const final = exitStep === plan.route.roads.length - 1;
        const cutoff = final
          ? compiled.connectors[vehicles.destination[id]!]!.positionM
          : Math.max(0, compiled.roads[exit.road]!.lengthM - 10);
        const targets = final
          ? [compiled.connectors[vehicles.destination[id]!]!.lane]
          : plan.route.targetLanes[exitStep]!;
        return [
          ...reachableLanes(
            compiled,
            allowedLanes[vehicles.vclass[id]!]!,
            exit.idx,
            cutoff,
            params.laneChangeDistanceM,
          ),
        ].some((candidate) => targets.includes(candidate.lane));
      };
      // TASK-204: the chain the route planned, when it is one; otherwise the first usable one.
      // The route's movements put the car where the roads after the group need the fewest lane
      // changes; the first usable chain only reaches the exit road's target lanes, which can
      // leave a change for a queue further on (Munich jg:10778 into r:697, then r:654).
      const planned = plan.route.movements;
      for (const candidate of group.chains) {
        if (candidate.movements[0] !== movement.idx) continue;
        const movements = endsInside
          ? candidate.movements.slice(0, remaining)
          : candidate.movements;
        if (
          movements.every((m, i) => {
            const lane = compiled.lanes[compiled.movements[m]!.toLane]!;
            return (
              lane.road === plan.route.roads[plan.step + i + 1] &&
              lane.allowed.includes(vehicleClasses[vehicles.vclass[id]!]!) &&
              !compiled.movements[m]!.neverGreen
            );
          }) &&
          usableExit(movements)
        ) {
          chain ??= { movements, ...plan };
          if (movements.every((m, i) => plan.step + i < 0 || planned[plan.step + i] === m)) {
            chain = { movements, ...plan };
            break;
          }
        }
      }
      // The road router also permits a lane change on a sufficiently long inner road.
      // Such a route need not have a lane-contiguous compiled chain.
      if (!chain) {
        const movements = [movement.idx];
        let lane = compiled.lanes[movement.toLane]!;
        while (compiled.roads[lane.road]!.group === group.idx) {
          const next = compiled.movements[plan.route.movements[plan.step + movements.length] ?? -1];
          if (!next) break;
          if (
            next.neverGreen ||
            compiled.lanes[next.fromLane]!.road !== lane.road ||
            !allowedLanes[vehicles.vclass[id]!]![next.toLane] ||
            ![
              ...reachableLanes(
                compiled,
                allowedLanes[vehicles.vclass[id]!]!,
                lane.idx,
                Math.max(0, compiled.roads[lane.road]!.lengthM - 10),
                params.laneChangeDistanceM,
              ),
            ].some((candidate) => candidate.lane === next.fromLane)
          )
            break;
          movements.push(next.idx);
          lane = compiled.lanes[next.toLane]!;
        }
        if (compiled.roads[lane.road]!.group !== group.idx || lane.road === lastRoad)
          if (usableExit(movements)) chain = { movements, ...plan };
      }
      if (chain) {
        const movements = [...chain.movements];
        let lane = compiled.lanes[compiled.movements[movements.at(-1)!]!.toLane]!;
        while (lane.lengthM < profile(id).lengthM + params.idm.minGapM) {
          const step = plan.step + movements.length;
          if (step === plan.route.roads.length - 1) break;
          const onward = lane.out.filter(
            (m) =>
              continuations[m] &&
              compiled.lanes[compiled.movements[m]!.toLane]!.road === plan.route.roads[step + 1] &&
              allowedLanes[vehicles.vclass[id]!]![compiled.movements[m]!.toLane],
          );
          // TASK-470: into the lane the route planned, or one it can go on from; a body longer than
          // that road cannot change lanes on it.
          const next =
            onward.find((m) => m === planned[step]) ??
            onward.find((m) => usableExit([...movements, m])) ??
            onward[0];
          if (next === undefined) break;
          movements.push(next);
          lane = compiled.lanes[compiled.movements[next]!.toLane]!;
        }
        chain = { ...chain, movements };
      }
    }
    cache.chains.set(movement.idx, chain);
    return chain;
  }

  // TASK-501: the no-room link (`CLane.noRoom`) a car was admitted onto, and the movement beyond
  // it that showed green then; -1 for none. Like an inner link's, its far signal does not stop it.
  const throughLink = new Int32Array(vehicles.count).fill(-1);
  const onward = new Int32Array(vehicles.count).fill(-1);
  let admittedOnto = -1;
  let admittedOnward = -1;

  function signalAllows(id: number, movement: CMovement) {
    if (movement.neverGreen) return false;
    if (inner(movement) || throughLink[id] === movement.fromLane) return true;
    if (!compiled.nodes[movement.node]!.signal || colors[movement.idx] === GREEN) return true;
    if (onRed(movement)) return !!redGrants[id] || vehicles.stopped[id]! >= 1 - 1e-9;
    const distance = compiled.lanes[movement.fromLane]!.stopM - vehicles.position[id]!;
    return (
      colors[movement.idx] === AMBER &&
      vehicles.speed[id]! ** 2 > 2 * profile(id).idm.bMps2 * distance
    );
  }

  function release(id: number) {
    if (vehicles.lane[id]! < 0) {
      exitedFrom[id] = grants[id]!;
      passed[id] = 0;
    }
    occupancy[grants[id]!] = occupancy[grants[id]!]! - 1;
    grants[id] = -1;
    redGrants[id] = 0;
    const at = grantedAt[id]!;
    if (at === -1) return;
    const last = granted.pop()!;
    if (last !== id) {
      granted[at] = last;
      grantedAt[last] = at;
    }
    grantedAt[id] = -1;
  }

  let ownControl: SignalControl | undefined;
  const signalColors =
    options.signalColors ??
    ((timeS: number, colors: Uint8Array) =>
      (ownControl ??= createSignalControl(
        compiled,
        compiled.nodes.map((n) => n.signal),
        vehicles,
        params,
        timeS,
        () => undefined,
      )).update(timeS, colors));
  function signals(timeS: number) {
    signalColors(timeS, colors);
    if (!listed || options.checkGranted) {
      let count = 0;
      for (let id = 0; id < vehicles.count; id++) {
        if (grants[id] === -1) continue;
        count++;
        if (listed && granted[grantedAt[id]!] !== id)
          throw new Error(`Vehicle ${id}: granted, but not listed`);
        if (!listed) grantedAt[id] = granted.push(id) - 1;
      }
      if (count !== granted.length) throw new Error('A listed car holds no grant');
      listed = true;
    }
    // A reservation cannot authorize entry after the light changes. Each car's check reads and
    // writes only its own grant (and the movement's count), so their order is free; from the end,
    // a release moves an already visited car into the freed place.
    for (let i = granted.length - 1; i >= 0; i--) {
      const id = granted[i]!;
      const idx = grants[id]!;
      if (vehicles.lane[id]! < 0) continue;
      const movement = compiled.movements[idx]!;
      if (colors[idx] === GREEN) redGrants[id] = 0;
      if (compiled.nodes[movement.node]!.signal && !signalAllows(id, movement)) release(id);
      // TASK-501: a car not yet past its line gives back a grant onto a no-room link when the light
      // beyond the link changes, as it does for its own light's amber.
      else if (
        onward[id] !== -1 &&
        colors[onward[id]!] !== GREEN &&
        vehicles.lane[id] === movement.fromLane &&
        vehicles.speed[id]! ** 2 <=
          2 *
            profile(id).idm.bMps2 *
            (compiled.lanes[movement.fromLane]!.stopM - vehicles.position[id]!)
      )
        release(id);
    }
  }

  function request(id: number, movement: CMovement) {
    if (needsStop(movement) && vehicles.stopped[id]! < 1 - 1e-9) {
      options.onDecision?.(id, movement, 'stop');
      return;
    }
    const queue = candidates[movement.node]!;
    if (!queue.length) activeNodes.push(movement.node);
    queue.push(id);
  }

  const movementSpeed = (movement: CMovement, id: number) =>
    Math.min(
      compiled.lanes[movement.fromLane]!.speedLimitMps,
      compiled.lanes[movement.toLane]!.speedLimitMps,
      profile(id).maxSpeedMps,
    );
  /** From the car's front to `distance` into `movement`; `baseM`, the way to the movement's start,
   * is the rest of its lane unless the car is farther back (TASK-501: before a no-room link). */
  const candidateTime = (
    id: number,
    movement: CMovement,
    distance: number,
    baseM = compiled.lanes[movement.fromLane]!.lengthM - vehicles.position[id]!,
  ) =>
    travelTime(
      baseM + distance,
      vehicles.speed[id]!,
      movementSpeed(movement, id),
      profile(id).idm.aMps2,
    );

  function refuse(
    id: number,
    movement: CMovement,
    reason: Parameters<IntersectionObserver>[2],
    other?: CMovement,
  ) {
    options.onDecision?.(id, movement, reason, other);
    if (waitingHeadKeepsClaim) {
      refusedAt[id] = resolves;
      waitsFor[id] =
        reason === 'movement' || reason === 'approach'
          ? other!.idx
          : reason === 'exit-full' || reason === 'box'
            ? EXIT
            : NOTHING;
    }
    if (letWaitingHeadIn) {
      heldFor[id] =
        reason === 'movement' || reason === 'approach' || reason === 'gap' || reason === 'merge'
          ? STREAM
          : reason === 'exit-full' || reason === 'box'
            ? ROOM
            : 0;
      heldAt[id] = heldFor[id] ? resolves : -2;
    }
    return false;
  }

  /** TASK-490: whether car `id`, about to take `movement`, lets in the head of a conflicting
   * movement that has stood at its line for `LET_IN_AFTER_S` and longer than `id`, and was refused
   * in this `resolve` or the last for the traffic (any conflicting movement) or for room on the exit
   * lane both want. Only a driver who can still stop before its line, and not at a signal or a
   * junction group. */
  function letsIn(id: number, movement: CMovement) {
    const node = compiled.nodes[movement.node]!;
    if (node.signal || node.group !== undefined) return null;
    const toStop = compiled.lanes[movement.fromLane]!.stopM - params.idm.minGapM;
    const room = toStop - vehicles.position[id]!;
    if (vehicles.speed[id]! ** 2 > 2 * profile(id).idm.bMps2 * Math.max(0, room)) return null;
    for (const idx of movement.conflicts) {
      const other = compiled.movements[idx]!;
      const head = vehicles.first(other.fromLane);
      if (
        head === -1 ||
        head === id ||
        vehicles.movement[head] !== idx ||
        vehicles.state[head] !== DRIVING ||
        grants[head] !== -1 ||
        heldAt[head]! < resolves - 1 ||
        vehicles.stopped[head]! < LET_IN_AFTER_S ||
        vehicles.stopped[head]! < vehicles.stopped[id]! ||
        (vehicles.stopped[head] === vehicles.stopped[id] && head > id) ||
        (heldFor[head] === ROOM && other.toLane !== movement.toLane)
      )
        continue;
      return other;
    }
    return null;
  }

  /** TASK-445: the car first on the lane of `other`, a movement that conflicts with `movement`, when
   * it was refused in this `resolve` or the last for that stream: for its cars, if `other` has the
   * higher priority, or for room on the exit lane both want. Otherwise -1. Not at signals, groups
   * and merges. */
  function heldHead(movement: CMovement, other: CMovement) {
    const node = compiled.nodes[movement.node]!;
    if (node.signal || node.group !== undefined || other.turn === 'merge') return -1;
    const head = vehicles.first(other.fromLane);
    if (
      head === -1 ||
      vehicles.movement[head] !== other.idx ||
      vehicles.state[head] !== DRIVING ||
      grants[head] !== -1 ||
      refusedAt[head]! < resolves - 1
    )
      return -1;
    const waits =
      waitsFor[head] === EXIT
        ? other.toLane === movement.toLane
        : waitsFor[head] === movement.idx && other.priority > movement.priority;
    return waits ? head : -1;
  }

  function exitRear(tail: number, horizon: number) {
    const lane = compiled.lanes[vehicles.lane[tail]!]!;
    let space = Infinity;
    let behind = profile(tail).lengthM;
    for (let car = tail; car !== -1; car = vehicles.previous[car]!) {
      let front = vehicles.position[car]! + vehicles.speed[car]! * horizon;
      const destination = compiled.connectors[vehicles.destination[car]!];
      if (destination?.lane === lane.idx && destination.positionM >= vehicles.position[car]!)
        front = Math.min(front, destination.positionM);
      const next =
        vehicles.movement[car] === -1 ? undefined : compiled.movements[vehicles.movement[car]!];
      if (next && !signalAllows(car, next))
        front = Math.min(front, Math.max(vehicles.position[car]!, lane.stopM - params.idm.minGapM));
      space = Math.min(space, front - behind);
      if (vehicles.position[car]! - behind >= space) break;
      const ahead = vehicles.previous[car]!;
      if (ahead !== -1) behind += profile(ahead).lengthM + params.idm.minGapM;
    }
    return space;
  }

  /** Whether admitted car `id` still holds a member movement that conflicts with `path`. With a
   * `requester` entering by `entry`, a conflict the holder has not yet reached is held only if
   * the holder could arrive there before the requester's rear clears it (canGrant's timing). */
  function conflictsWithClearance(
    path: GroupPath,
    id: number,
    requester?: number,
    entry?: CMovement,
    baseM?: number,
  ) {
    const held = groupPaths[id]!;
    const field = vehicles.lane[id]!;
    const at = held.movements.findIndex((m) =>
      field < 0
        ? m === -field - 1
        : compiled.lanes[compiled.movements[m]!.toLane]!.road === compiled.lanes[field]!.road,
    );
    const cleared = at + Number(field >= 0 && vehicles.position[id]! >= profile(id).lengthM);
    let ahead = 0;
    for (const m of path.movements) {
      const movement = compiled.movements[m]!;
      for (let i = 0; i < movement.conflicts.length; i++) {
        const k = held.movements.indexOf(movement.conflicts[i]!);
        if (k < Math.max(0, cleared)) continue;
        if (requester === undefined || at === -1 || k <= at) return true;
        // The holder's front to the start of member k, then into the conflict zone.
        let distance =
          (field < 0
            ? compiled.movements[held.movements[at]!]!.lengthM +
              compiled.lanes[compiled.movements[held.movements[at]!]!.toLane]!.lengthM
            : compiled.lanes[field]!.lengthM) - vehicles.position[id]!;
        for (let j = at + 1; j < k; j++) {
          const member = compiled.movements[held.movements[j]!]!;
          distance += member.lengthM + compiled.lanes[member.toLane]!.lengthM;
        }
        const [start] = opposingZones[movement.idx]![i]!;
        const arrival = travelTime(
          distance + start,
          vehicles.speed[id]!,
          profile(id).maxSpeedMps,
          profile(id).idm.aMps2,
        );
        const exit = candidateTime(
          requester,
          entry!,
          ahead + movement.conflictZones[i]![1] + profile(requester).lengthM,
          baseM,
        );
        if (arrival < exit + params.intersection.zoneMarginS) return true;
      }
      ahead += movement.lengthM + compiled.lanes[movement.toLane]!.lengthM;
    }
    return false;
  }

  const railBands = compiled.lanes.map(() => [] as { fromM: number; toM: number }[]);
  const rail = compiled.rail;
  if (rail?.facilities?.length) {
    const tracks = tracksInService(rail);
    for (const facility of rail.facilities) {
      if (facility.railSpans?.some((span) => tracks.has(span.track)))
        for (const span of facility.spans ?? [])
          if (span.segment >= 0) railBands[span.segment]!.push(span);
    }
  }
  const maxLength = Math.max(...profiles.map((p) => p.lengthM));
  const exitBands = railBands.map((spans, lane) =>
    spans.some((s) => s.toM >= compiled.lanes[lane]!.stopM - maxLength - params.idm.minGapM),
  );
  const railExits = compiled.movements.map((m) =>
    m.conflicts.flatMap((rival, i) => {
      const exit = compiled.movements[rival]!;
      return exitBands[exit.fromLane] ? [{ exit, end: m.conflictZones[i]![1] }] : [];
    }),
  );
  function onRail(id: number) {
    const front = vehicles.position[id]!;
    return railBands[vehicles.lane[id]!]!.some(
      (span) => front >= span.fromM && front - profile(id).lengthM <= span.toM,
    );
  }
  function usesRailExit(exit: CMovement) {
    const lane = compiled.lanes[exit.fromLane]!;
    const front = vehicles.first(lane.idx);
    if (front !== -1 && vehicles.movement[front] === exit.idx && onRail(front)) return true;
    for (const m of lane.in) {
      const entering = vehicles.first(-m - 1);
      if (entering === -1) continue;
      const step = vehicles.routeStep[entering]! + 1;
      const route = vehicles.route[entering];
      if (
        route?.movements[step] === exit.idx &&
        route.roads[step + 1] === compiled.lanes[exit.toLane]!.road &&
        railBands[lane.idx]!.some(
          (span) => span.fromM <= profile(entering).lengthM + params.idm.minGapM,
        )
      )
        return true;
    }
    return false;
  }
  function obstructsRailExit(id: number, movement: CMovement) {
    let end = -Infinity;
    for (const rival of railExits[movement.idx]!)
      if (usesRailExit(rival.exit)) end = Math.max(end, rival.end);
    if (end === -Infinity) return false;
    // A stopped candidate and vehicles already promised this exit must fit beyond its last shared zone.
    const lane = compiled.lanes[movement.toLane]!,
      tail = vehicles.last(lane.idx);
    const gap = params.idm.minGapM;
    let storage =
      movement.lengthM +
      Math.min(
        lane.stopM,
        tail === -1 ? Infinity : vehicles.position[tail]! - profile(tail).lengthM,
      ) -
      end;
    for (const m of lane.in) {
      for (let v = vehicles.first(-m - 1); v !== -1; v = vehicles.next[v]!)
        if (v !== id) storage -= profile(v).lengthM + gap;
      for (let v = vehicles.first(compiled.movements[m]!.fromLane); v !== -1; v = vehicles.next[v]!)
        if (v !== id && grants[v] === m) storage -= profile(v).lengthM + gap;
    }
    return storage < profile(id).lengthM + gap;
  }
  /** Whether `movement`'s exit (a group's chain's) lacks room for car `id`. TASK-501: `onward` asks
   * for a movement beyond a no-room link, `baseM` ahead, at `plan`'s step (null: as a reroute). */
  function blockedExit(
    id: number,
    movement: CMovement,
    onward?: { plan: Plan | null; baseM: number },
  ): 'exit-full' | 'box' | null {
    const baseM = onward?.baseM;
    const groupIndex = compiled.nodes[movement.node]!.group;
    if (groupIndex !== undefined && !inner(movement)) {
      const chain = entryChain(id, movement, onward?.plan ?? undefined);
      if (!chain) return 'box';
      for (const car of groupOccupants[groupIndex]!) {
        if (car === id) continue;
        if (conflictsWithClearance(chain, car, id, movement, baseM)) return 'box';
      }
      let distance = 0;
      for (const idx of chain.movements) {
        const part = compiled.movements[idx]!;
        if (
          idx !== movement.idx &&
          compiled.movements[chain.movements[chain.movements.indexOf(idx) - 1]!]!.toLane !==
            part.fromLane &&
          vehicles.last(part.fromLane) !== -1
        )
          return 'box';
        distance += part.lengthM;
        const tail = vehicles.last(part.toLane);
        const clearance =
          crosswalkEnd[part.toLane]! +
          profile(id).lengthM +
          params.idm.minGapM +
          reservedSpace[part.toLane]!;
        if (reservedSpace[part.toLane]! > 0 && compiled.lanes[part.toLane]!.lengthM < clearance)
          return 'exit-full';
        if (tail !== -1) {
          const horizon = Math.min(
            params.intersection.boxWaitS,
            candidateTime(id, movement, distance, baseM),
          );
          const space = exitRear(tail, horizon);
          if (space < clearance) return 'exit-full';
        }
        distance += compiled.lanes[part.toLane]!.lengthM;
      }
      return null;
    }
    const body = profile(id).lengthM + params.idm.minGapM;
    const clearance = crosswalkEnd[movement.toLane]! + body;
    const horizon =
      vehicles.stopped[id]! >= params.intersection.boxWaitS
        ? 0
        : Math.min(
            params.intersection.boxWaitS,
            candidateTime(id, movement, movement.lengthM, baseM),
          );
    const exitTail = vehicles.last(movement.toLane);
    if (exitTail !== -1) {
      const space = exitRear(exitTail, horizon);
      if (space < clearance) return vehicles.position[exitTail]! < clearance ? 'exit-full' : 'box';
    }
    // Cars still crossing toward the exit are moving: they need room for the body only, as a
    // platoon shares a green. A queue that forms is judged from the exit lane's tail above.
    for (const idx of compiled.lanes[movement.toLane]!.in) {
      const incoming = compiled.movements[idx]!;
      for (let car = vehicles.first(-idx - 1); car !== -1; car = vehicles.next[car]!) {
        const front = vehicles.position[car]! - incoming.lengthM + vehicles.speed[car]! * horizon;
        if (idx !== movement.idx && front < 0) continue;
        if (front - profile(car).lengthM < body) return 'box';
      }
    }
    return null;
  }

  // TASK-470: the exit lanes of the node `resolve` is at whose room a standing bus further ahead in
  // the node's order waits for, and its length. Not at groups, whose exit is a chain's. Only a bus,
  // which nothing takes off the road; a truck that waits so is respawned.
  const awaited: { lane: number; lengthM: number }[] = [];
  function waitsForRoom(id: number, movement: CMovement) {
    if (vehicles.vclass[id] === busClass && compiled.nodes[movement.node]!.group === undefined)
      awaited.push({ lane: movement.toLane, lengthM: profile(id).lengthM });
  }
  /** Room comes a car's length at a time: a shorter body does not take what a longer one ahead of it
   * in the order waits for. */
  const roomTaken = (id: number, movement: CMovement) =>
    awaited.some((a) => a.lane === movement.toLane && a.lengthM > profile(id).lengthM);

  /**
   * TASK-501 (TASK-131 phase 3 item 2): where `movement` leads onto a no-room link (`CLane.noRoom`;
   * a group's chain, through the group), the car goes only when it can also go on from the link:
   * the movement it plans there shows green and its exit has room for its body. Else the reason it
   * waits at its own line, not on the link with its tail in the junction behind. RiLSA keeps the
   * inner area between coordinated signals clear; StVO section 11(1), Highway Code rule 174 and
   * MUTCD 4D: no vehicle enters a junction (here its inner link) it cannot leave.
   */
  function linkRefusal(id: number, movement: CMovement): 'signal' | 'exit-full' | 'box' | null {
    admittedOnto = -1;
    admittedOnward = -1;
    const grouped = compiled.nodes[movement.node]!.group !== undefined && !inner(movement);
    const chain = grouped ? entryChain(id, movement) : undefined;
    const path = chain ? chain.movements : [movement.idx];
    const link = compiled.lanes[compiled.movements[path.at(-1)!]!.toLane]!;
    // A car on a no-room link already goes on: held there, it would stand on it.
    if (!link.noRoom || compiled.lanes[movement.fromLane]!.noRoom) return null;
    const route = vehicles.route[id];
    const step = vehicles.routeStep[id]!;
    let plan: Plan | null = chain
      ? { route: chain.route, step: chain.step + path.length }
      : route && vehicles.movement[id] === movement.idx && route.roads[step + 1] === link.road
        ? { route, step: step + 1 }
        : null;
    // The car's destination is on the link itself.
    if (plan && plan.step >= plan.route.roads.length - 1) return null;
    const allowed = allowedLanes[vehicles.vclass[id]!]!;
    const planned = plan?.route.movements[plan.step] ?? -1;
    let candidates =
      compiled.movements[planned]?.fromLane === link.idx
        ? [planned]
        : link.out.filter(
            (m) =>
              allowed[compiled.movements[m]!.toLane] &&
              compiled.lanes[compiled.movements[m]!.toLane]!.road ===
                plan?.route.roads[plan.step + 1],
          );
    if (!candidates.length) {
      plan = null;
      candidates = link.out.filter((m) => allowed[compiled.movements[m]!.toLane]);
    }
    // Nor while a car ahead stands on the link, or beyond it closer than this car's body and gap.
    for (let car = vehicles.first(link.idx); car !== -1; car = vehicles.next[car]!)
      if (vehicles.speed[car]! < 0.1) return 'box';
    const body = profile(id).lengthM + params.idm.minGapM;
    for (const m of link.out)
      for (let car = vehicles.first(-m - 1); car !== -1; car = vehicles.next[car]!)
        if (vehicles.speed[car]! < 0.1 && vehicles.position[car]! - profile(car).lengthM < body)
          return 'box';
    let baseM = compiled.lanes[movement.fromLane]!.lengthM - vehicles.position[id]!;
    for (const m of path)
      baseM +=
        compiled.movements[m]!.lengthM + compiled.lanes[compiled.movements[m]!.toLane]!.lengthM;
    let reason: 'signal' | 'exit-full' | 'box' | null = 'signal';
    let cycleS = 0;
    for (const m of candidates) {
      const next = compiled.movements[m]!;
      cycleS = Math.max(cycleS, compiled.nodes[next.node]!.signal!.cycleS);
      if (next.neverGreen || colors[m] !== GREEN) continue;
      const blocked = blockedExit(id, next, { plan, baseM });
      if (blocked) {
        reason = blocked;
        continue;
      }
      admittedOnto = link.idx;
      admittedOnward = m;
      return null;
    }
    // Two controllers that have not shown the two greens together in a whole cycle of the far one
    // are not coordinated for this way (London City's groups 3 and 10 changing in step): the car
    // goes on its own green, as before, rather than wait for ever.
    return reason === 'signal' && vehicles.stopped[id]! >= cycleS ? null : reason;
  }

  function canGrant(id: number, movement: CMovement) {
    if (!signalAllows(id, movement)) return refuse(id, movement, 'signal');
    const full = blockedExit(id, movement);
    const blocked = full ?? (obstructsRailExit(id, movement) ? 'box' : null);
    if (blocked) {
      if (full && vehicles.stopped[id]! > 0) waitsForRoom(id, movement);
      return refuse(id, movement, blocked);
    }
    const onLink = linkRefusal(id, movement);
    if (onLink) return refuse(id, movement, onLink);
    if (roomTaken(id, movement)) return refuse(id, movement, 'exit-full');
    // TASK-490: a driver lets in a head that has waited long for this traffic or this room.
    const waiting = letWaitingHeadIn ? letsIn(id, movement) : null;
    if (waiting) return refuse(id, movement, 'let-in', waiting);
    const control = compiled.nodes[movement.node]!.control;
    for (let i = 0; i < movement.conflicts.length; i++) {
      const idx = movement.conflicts[i]!;
      const other = compiled.movements[idx]!;
      const [start, end] = opposingZones[movement.idx]![i]!;
      const entry = candidateTime(id, movement, movement.conflictZones[i]![0]);
      const exit = candidateTime(id, movement, movement.conflictZones[i]![1] + profile(id).lengthM);
      const overlaps = (car: number, remaining: number) => {
        const acceleration = options.acceleration?.(car) ?? profile(car).idm.aMps2;
        let speed = vehicles.speed[car]!;
        let approachTime = 0;
        if (vehicles.lane[car]! >= 0) {
          const cap = Math.min(
            compiled.lanes[other.fromLane]!.speedLimitMps,
            profile(car).maxSpeedMps,
          );
          approachTime = travelTime(remaining, speed, cap, acceleration);
          if (!Number.isFinite(approachTime)) return false;
          speed = Math.max(0, Math.min(cap, speed + acceleration * approachTime));
          remaining = 0;
        }
        const cap = movementSpeed(other, car);
        const arrival = approachTime + travelTime(remaining + start, speed, cap, acceleration);
        if (arrival >= exit + params.intersection.zoneMarginS) return false;
        const clearance =
          approachTime +
          travelTime(remaining + end + profile(car).lengthM, speed, cap, acceleration);
        return entry < clearance + params.intersection.zoneMarginS;
      };
      for (let car = vehicles.first(-idx - 1); car !== -1; car = vehicles.next[car]!) {
        if (vehicles.position[car]! >= end + profile(car).lengthM) continue;
        if (overlaps(car, -vehicles.position[car]!)) return refuse(id, movement, 'movement', other);
      }
      if (occupancy[idx]! > 0) {
        const lane = compiled.lanes[other.fromLane]!;
        for (let car = vehicles.first(lane.idx); car !== -1; car = vehicles.next[car]!) {
          if (grants[car] !== idx) continue;
          if (overlaps(car, lane.lengthM - vehicles.position[car]!))
            return refuse(id, movement, 'approach', other);
        }
      }
      // TASK-445: a car does not go before one that outranks it and waits for its stream. In a
      // jam they take turns: a standing car waits for a head its stream has already gone before.
      const head = waitingHeadKeepsClaim && !passed[id] ? heldHead(movement, other) : -1;
      if (
        head !== -1 &&
        (other.priority > movement.priority || (passed[head] && vehicles.stopped[id]! > 0))
      )
        return refuse(id, movement, 'gap', other);
      if (inner(movement) || (control !== 'yield' && control !== 'stop' && !onRed(movement)))
        continue;
      const higher = compiled.movements[idx]!;
      if (onRed(movement)) {
        if (colors[idx] === RED && !higher.turnOnRed) continue;
      } else if (higher.priority <= movement.priority) continue;
      // TASK-471: the gap is the rest of the lane to the junction, not to its (moved) line.
      const length = compiled.lanes[higher.fromLane]!.lengthM;
      for (
        let approaching = vehicles.first(higher.fromLane);
        approaching !== -1;
        approaching = vehicles.next[approaching]!
      ) {
        if (
          vehicles.state[approaching] === DRIVING &&
          vehicles.movement[approaching] === idx &&
          vehicles.speed[approaching]! > 0 &&
          length - vehicles.position[approaching]! + start <
            vehicles.speed[approaching]! * params.intersection.gapS
        ) {
          return refuse(id, movement, 'gap', higher);
        }
      }
    }
    return mergeAllows(id, movement) || refuse(id, movement, 'merge');
  }

  /** Car `id` leaves `movement` for the lane it ends in. */
  function exit(id: number, movement: number) {
    const before = earlier[id]!;
    if (exitedFrom[id] === -1) before.length = 0;
    else before.unshift(exitedFrom[id]!);
    exitedFrom[id] = movement;
    let newer = compiled.movements[movement]!;
    let coveredM = newer.lengthM;
    let kept = 0;
    for (; kept < before.length; kept++) {
      const older = compiled.movements[before[kept]!];
      coveredM += compiled.lanes[newer.fromLane]!.lengthM;
      if (older?.toLane !== newer.fromLane || coveredM >= profile(id).lengthM) break;
      coveredM += older.lengthM;
      newer = older;
    }
    before.length = kept;
  }

  const cameBy = (id: number, back: number) =>
    (back === 0 ? exitedFrom[id] : earlier[id]![back - 1]) ?? -1;

  /** The movement car `id` takes from `lane` at `step` of its route, as far as that is planned, or -1. */
  function plannedFrom(id: number, lane: number, step: number) {
    const cleared = groupPaths[id]?.movements.find((m) => compiled.movements[m]!.fromLane === lane);
    if (cleared !== undefined) return cleared;
    const planned = vehicles.route[id]?.movements[step] ?? -1;
    return compiled.movements[planned]?.fromLane === lane ? planned : -1;
  }

  let found = -1;
  let foundStartM = 0;
  let foundWay: number[] = [];
  const way: number[] = [];
  /** Takes the car that left a lane by movement `idx` (with `onIt`, or is on it) whose rear is the
   * least far past the movement's start, `startM` past the lane's end. A car on the movement counts
   * wherever its rear is, one farther on only if its rear is short of `rearM`: the search follows the
   * lanes until no body reaches back to there. */
  function findTail(idx: number, startM: number, rearM: number, onIt: boolean) {
    const movement = compiled.movements[idx]!;
    way.push(idx);
    let car = onIt ? vehicles.last(-idx - 1) : -1;
    let moves = way.length - 1;
    if (car === -1) {
      startM += movement.lengthM;
      car = vehicles.last(movement.toLane);
      moves++;
    }
    if (car === -1) {
      startM += compiled.lanes[movement.toLane]!.lengthM;
      if (startM < rearM + longestM)
        for (const next of compiled.lanes[movement.toLane]!.out)
          findTail(next, startM, rearM, true);
    } else {
      const carRearM = startM + vehicles.position[car]! - profile(car).lengthM;
      let came = moves === 0 || carRearM < rearM;
      for (let i = 0; came && i < moves; i++) came = cameBy(car, i) === way[moves - 1 - i];
      if (came && (found === -1 || carRearM < tailRearM())) {
        found = car;
        foundStartM = startM;
        foundWay = way.slice();
      }
    }
    way.pop();
  }
  const tailRearM = () => foundStartM + vehicles.position[found]! - profile(found).lengthM;

  /** TASK-460: of the cars on the movements out of `lane`, and those farther on with the rear less
   * than `rearM` past its end, the one with the rear nearest it, or -1; `tailStartM` is how far past
   * the end what its front is on starts, and `tailRearM` where its rear is. */
  function tailPast(lane: number, rearM: number) {
    found = -1;
    for (const idx of compiled.lanes[lane]!.out) findTail(idx, 0, rearM, true);
    return found;
  }

  /** Car `id`'s body with its front `frontM` past the start of the movement `moves[base]`, on the
   * lines of the movements it took or takes and of the lanes between them. */
  function bodyOn(id: number, moves: readonly number[], base: number, frontM: number): PlanBox {
    const { lengthM } = profile(id);
    const at = (distanceM: number) => {
      let i = base;
      let movement = compiled.movements[moves[i]!]!;
      let m = distanceM;
      for (;;) {
        if (m < 0) {
          const lane = compiled.lanes[movement.fromLane]!;
          if (lane.lengthM + m >= 0 || i === 0)
            return pointAtDistance(lane.polyline, lane.cumulative, lane.lengthM + m);
          movement = compiled.movements[moves[--i]!]!;
          m += lane.lengthM + movement.lengthM;
          if (m >= 0) return pointAtDistance(movement.polyline, movement.cumulative, m);
        } else {
          if (m < movement.lengthM)
            return pointAtDistance(movement.polyline, movement.cumulative, m);
          const lane = compiled.lanes[movement.toLane]!;
          m -= movement.lengthM;
          if (m <= lane.lengthM || i === moves.length - 1)
            return pointAtDistance(lane.polyline, lane.cumulative, m);
          m -= lane.lengthM;
          movement = compiled.movements[moves[++i]!]!;
        }
      }
    };
    const front = at(frontM);
    const rear = at(frontM - lengthM);
    const { widthM } = params.vehicleClasses[vehicleClasses[vehicles.vclass[id]!]!];
    return {
      x: (front.x + rear.x) / 2,
      y: (front.y + rear.y) / 2,
      heading: Math.atan2(front.y - rear.y, front.x - rear.x),
      lengthM,
      widthM: widthM + 2 * TAIL_MARGIN_M,
    };
  }

  /** The movements by which car `id` came to the lane `movement` leaves, the first first: those its
   * body may reach back over, less the last `skip` it took. */
  function wayBack(id: number, movement: number, skip: number) {
    const moves: number[] = [];
    let { fromLane } = compiled.movements[movement]!;
    for (let i = skip; i <= earlier[id]!.length; i++) {
      const came = compiled.movements[cameBy(id, i)];
      if (came?.toLane !== fromLane) break;
      moves.unshift(came.idx);
      fromLane = came.fromLane;
    }
    return moves;
  }

  let tailAt = Infinity;
  /** TASK-444: the car that left `movement`'s lane by another movement, is farther along than `id`
   * (whose front is `frontM` past the movement's start), still has its tail short of that movement's
   * end, wherever its front is (TASK-460), and whose body `id`'s own body would meet on `movement`; or
   * -1. `tailAtM` is how far past the start `id`'s front then is. Farther along is by the rears, so no
   * two cars wait for each other. A front still on a movement counts only once `id` is past the mouth:
   * until then the car is its leader anyway. */
  function tailInMouth(id: number, movement: CMovement, frontM: number) {
    const { lengthM } = profile(id);
    let nearest = -1;
    tailAt = Infinity;
    let own: number[] | undefined;
    let ownBase = 0;
    for (const idx of compiled.lanes[movement.fromLane]!.out) {
      if (idx === movement.idx) continue;
      const other = compiled.movements[idx]!;
      found = -1;
      findTail(idx, 0, other.lengthM, frontM > 0);
      const tail = found;
      if (tail === -1) continue;
      const tailRear = tailRearM();
      if (tailRear >= other.lengthM || tailRear <= frontM - lengthM) continue;
      const on = vehicles.lane[tail]! < 0 ? 1 : 0;
      const tailBack = wayBack(tail, idx, foundWay.length - on);
      const tailFront = foundStartM + vehicles.position[tail]!;
      const body = bodyOn(tail, [...tailBack, ...foundWay], tailBack.length, tailFront);
      if (!own) {
        own = wayBack(id, movement.idx, 0);
        ownBase = own.length;
        own.push(movement.idx);
        // As far on as its body reaches past the movement.
        let lane = movement.toLane;
        let coveredM = compiled.lanes[lane]!.lengthM;
        for (let step = vehicles.routeStep[id]! + 1; coveredM < lengthM; step++) {
          const next = plannedFrom(id, lane, step);
          if (next === -1) break;
          own.push(next);
          lane = compiled.movements[next]!.toLane;
          coveredM += compiled.movements[next]!.lengthM + compiled.lanes[lane]!.lengthM;
        }
      }
      // Short of both the mouth and the tail's rear it is still behind the tail on their lane.
      const until = Math.min(tailAt, movement.lengthM + lengthM);
      for (let at = Math.max(frontM, Math.min(0, tailRear)); at < until; at += 0.25)
        if (boxesOverlap(bodyOn(id, own, ownBase, at), body)) {
          nearest = tail;
          tailAt = at;
          break;
        }
    }
    return nearest;
  }

  function zoneStop(movement: CMovement, position: number) {
    let stop = Infinity;
    for (let i = 0; i < movement.conflicts.length; i++) {
      const start = movement.conflictZones[i]![0];
      if (position > start || start >= stop) continue;
      const [otherStart, otherEnd] = opposingZones[movement.idx]![i]!;
      const other = compiled.movements[movement.conflicts[i]!]!;
      const exitTail = vehicles.last(other.toLane);
      // A front on the exit lane can leave its rear in an end-reaching zone.
      if (
        exitTail !== -1 &&
        exitedFrom[exitTail] === other.idx &&
        other.lengthM + vehicles.position[exitTail]! > otherStart &&
        other.lengthM + vehicles.position[exitTail]! < otherEnd + profile(exitTail).lengthM
      ) {
        stop = start;
        continue;
      }
      for (
        let car = vehicles.first(-movement.conflicts[i]! - 1);
        car !== -1;
        car = vehicles.next[car]!
      ) {
        const front = vehicles.position[car]!;
        if (front <= otherStart) break;
        if (front < otherEnd + profile(car).lengthM) {
          stop = start;
          break;
        }
      }
    }
    return stop;
  }

  const movementOf = (id: number) => compiled.movements[vehicles.movement[id]!]!;
  const priority = (id: number) => (onRed(movementOf(id)) ? -1 : movementOf(id).priority);
  const clearingRails = (id: number) => {
    const movement = movementOf(id);
    return (
      onRail(id) &&
      signalAllows(id, movement) &&
      !blockedExit(id, movement) &&
      !obstructsRailExit(id, movement)
    );
  };
  const compare = (a: number, b: number) =>
    Number(onRed(movementOf(a))) - Number(onRed(movementOf(b))) ||
    Number(clearingRails(b)) - Number(clearingRails(a)) ||
    priority(b) - priority(a) ||
    vehicles.junctionWaiting[b]! - vehicles.junctionWaiting[a]! ||
    a - b;

  // Priority to the right among equal ranks. TASK-268 (D15): left-hand traffic has no mirrored
  // priority to the left (the UK gives way by the road hierarchy alone, which the rank holds), so
  // its equal ranks go by waiting time and id. TASK-269 (D4): on a mini-roundabout the favoured
  // side is the one the circulating traffic comes from (left under right-hand traffic, right under
  // left-hand), in either driving side.
  const mini = Uint8Array.from(compiled.nodes, (node) => Number(!!node.miniRoundabout));
  function yieldsTo(id: number, other: number) {
    const atMini = mini[movementOf(id).node] === 1;
    if (compiled.drivingSide === 'left' && !atMini) return false;
    const angle = headings[vehicles.lane[id]!]! - headings[vehicles.lane[other]!]!;
    const side = Math.sin(angle);
    const right = (compiled.drivingSide === 'right') !== atMini;
    return right ? side > 1e-9 : side < -1e-9;
  }

  function resolve() {
    resolves++;
    activeNodes.sort((a, b) => a - b);
    for (const node of activeNodes) {
      const queue = candidates[node]!;
      queue.sort(compare);
      awaited.length = 0;
      for (let start = 0; start < queue.length;) {
        const rank = priority(queue[start]!);
        let end = start + 1;
        while (end < queue.length && priority(queue[end]!) === rank) end++;
        // Give way to a contender on the right. A circular tie uses wait time and id.
        for (let remaining = end - start; remaining > 0; remaining--) {
          let first = -1;
          let winner = -1;
          for (let i = start; i < end; i++) {
            const id = queue[i]!;
            if (id === -1) continue;
            if (first === -1) first = i;
            let yields = false;
            for (let j = start; j < end; j++) {
              const other = queue[j]!;
              if (other !== -1 && i !== j && yieldsTo(id, other)) {
                yields = true;
                break;
              }
            }
            if (!yields) {
              winner = i;
              break;
            }
          }
          if (winner === -1) winner = first;
          const id = queue[winner]!;
          queue[winner] = -1;
          const movement = movementOf(id);
          if (!canGrant(id, movement)) continue;
          if (waitingHeadKeepsClaim) {
            waitsFor[id] = NOTHING;
            for (const idx of movement.conflicts) {
              const other = compiled.movements[idx]!;
              const head = other.priority > movement.priority ? -1 : heldHead(movement, other);
              if (head !== -1) passed[head] = 1;
            }
          }
          options.onDecision?.(id, movement, 'granted');
          if (admittedOnto !== -1 || throughLink[id] !== movement.fromLane) {
            throughLink[id] = admittedOnto;
            onward[id] = admittedOnward;
          } else onward[id] = -1;
          grants[id] = movement.idx;
          if (listed && grantedAt[id] === -1) grantedAt[id] = granted.push(id) - 1;
          redGrants[id] = Number(onRed(movement));
          occupancy[movement.idx] = occupancy[movement.idx]! + 1;
        }
        start = end;
      }
      queue.length = 0;
    }
    activeNodes.length = 0;
  }

  return {
    signals,
    blockedExit,
    reservedSpace,
    exitLane(id: number, movement: CMovement) {
      if (compiled.nodes[movement.node]!.group === undefined || inner(movement))
        return movement.toLane;
      const chain = entryChain(id, movement);
      return chain ? compiled.movements[chain.movements.at(-1)!]!.toLane : -1;
    },
    groupPaths,
    invalidatePlan(id: number) {
      chainCache[id] = undefined;
    },
    blocksEntry(id: number, requester: number, movement: CMovement) {
      const held = groupPaths[id];
      if (!held || grants[requester] !== -1 || inner(movement)) return false;
      const group = compiled.nodes[movement.node]!.group;
      if (
        group === undefined ||
        compiled.nodes[compiled.movements[held.movements[0]!]!.node]!.group !== group
      )
        return false;
      const path = entryChain(requester, movement);
      return !!path && conflictsWithClearance(path, id);
    },
    enterGroup(id: number, movement: CMovement) {
      if (compiled.nodes[movement.node]!.group === undefined || inner(movement)) return;
      const chain = entryChain(id, movement)!;
      const exit = compiled.movements[chain.movements.at(-1)!]!.toLane;
      groupPaths[id] = chain;
      groupOccupants[compiled.nodes[movement.node]!.group!]!.add(id);
      reservedSpace[exit] = reservedSpace[exit]! + profile(id).lengthM + params.idm.minGapM;
    },
    leaveGroup,
    /** TASK-077: the movement's signal does not show green (no movement, or no signal: false). */
    red: (movement: number) =>
      movement !== -1 &&
      !!compiled.nodes[compiled.movements[movement]!.node]!.signal &&
      colors[movement] !== GREEN,
    /** TASK-443: a minor movement at a stop sign. */
    stopSign: atStopSign,
    signalAllows,
    request,
    resolve,
    release,
    zoneStop,
    tailInMouth,
    tailAtM: () => tailAt,
    tailPast,
    tailStartM: () => foundStartM,
    tailRearM,
    plannedFrom,
    exit,
    earlier,
    grants,
    redGrants,
    exitedFrom,
    occupancy,
    continuations,
  };
}
