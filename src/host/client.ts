import type { Metrics, PersonDetail, VehicleDetail, WalkerDetail } from '../sim/types';
import type { FlightBoard } from '../sim/flight-operations';
import type { AirportWind } from '../sim/runway-configuration';
import type { DebugRequest } from '../sim/debug-snapshot';
import type { Bounds } from '../sim/focus';
import type { CompiledCity } from '../network';
import { disruptionsOnly, walkDetailOnly } from '../sim/patch';
import type { City, Scenario } from '../schema';
import type { GeneratedLines } from '../transit/generate';
import type { RoadStats, TrajectoryRecord, TripRecord } from '../project/export-csv';
import { simView, simWalk } from './sim-view';
import type {
  HostEvent,
  HostReply,
  HostRequest,
  HostWireRequest,
  HostSnapshot,
  MetricsSample,
  HeadlessResult,
  TrajectoryStatus,
  HostPatchResult,
} from './protocol';

type LoadInput = Omit<Extract<HostRequest, { type: 'load' }>, 'id' | 'type'>;
type WithoutId<T> = T extends HostWireRequest ? Omit<T, 'id'> : never;

export interface EngineClient {
  load(input: LoadInput): Promise<void>;
  patch(compiled: CompiledCity): Promise<HostPatchResult>;
  /** Traffic cells, Track 4: the channel an edit worker sends compiled cities over... */
  attachEditPort(port: MessagePort): Promise<void>;
  /** ...and `patch` with `compiled` as that worker sent it under `key`. */
  patchFrom(key: number, compiled: CompiledCity): Promise<HostPatchResult>;
  /** TASK-453: bus lines for the city, without a run. */
  generateLines(input: {
    city: City;
    compiled: CompiledCity;
    seed: number;
    demand: Scenario['demand'];
  }): Promise<GeneratedLines>;
  play(): Promise<void>;
  pause(): Promise<void>;
  /** TASK-523: the engine's rebuildable caches dropped (paused, before a 3D build). */
  releaseCaches(): Promise<void>;
  setSpeed(multiplier: number): Promise<void>;
  /** TASK-523 (plan Task 8): the camera's focus on the ground (`sim/focus.ts`); null: none. */
  setFocus(bounds: Bounds | null): Promise<void>;
  /** Traffic cells, phase 3: runs to `untilS` with no cell micro, then the focus's cells micro
   * (opening at a later time); progress comes as `warmProgress` events. */
  warmUp(untilS: number): Promise<void>;
  step(steps: number): Promise<void>;
  restart(): Promise<void>;
  /** `debug` (TASK-400): also the debug views' sim state; it changes nothing in the run.
   * `view` (traffic cells, Track 3): the cell tier's records in it are drawn too, along their
   * routes; read only. */
  snapshot(debug?: DebugRequest, view?: Bounds): Promise<HostSnapshot>;
  metrics(): Promise<Metrics>;
  flightBoard(): Promise<FlightBoard | null>;
  /** TASK-300: sets the airport's wind; a change past the runway limits reconfigures. */
  setWind(wind: AirportWind): Promise<void>;
  metricsSeries(): Promise<MetricsSample[]>;
  runHeadless(): Promise<HeadlessResult>;
  tripRecords(): Promise<TripRecord[]>;
  roadStats(): Promise<RoadStats[]>;
  trajectories(): Promise<TrajectoryRecord[]>;
  setTrajectories(enabled: boolean): Promise<TrajectoryStatus>;
  trajectoryStatus(): Promise<TrajectoryStatus>;
  inspect(id: number): Promise<VehicleDetail | null>;
  inspectWalker(id: number): Promise<WalkerDetail | null>;
  inspectPerson(id: string): Promise<PersonDetail | null>;
  /** TASK-170: the run's demand-split phase greens, by junction group or node id. */
  signalTiming(): Promise<Record<string, number[]>>;
  hash(): Promise<number>;
  onEvent(listener: (event: HostEvent) => void): () => void;
  terminate(): void;
  /** Refuses new requests and terminates once the requests already sent have their replies: the
   *  engine of a project being replaced answers what it was asked (TASK-200). */
  retire(): void;
}

export function createEngineClient(worker: Worker): EngineClient {
  const pending = new Map<number, (reply: HostReply) => void>();
  const listeners = new Set<(event: HostEvent) => void>();
  let nextId = 1;
  // Concurrent requests asking for the same debug state share one reply.
  const snapshotsInFlight = new Map<string, Promise<HostSnapshot>>();
  /** The city of the last load or patch sent. */
  let sent: CompiledCity | undefined;
  let closed: string | undefined;
  let retired = false;

  function emit(event: HostEvent) {
    for (const listener of listeners) listener(event);
  }

  function onMessage({ data }: MessageEvent<HostReply | HostEvent>) {
    if (!('id' in data)) {
      emit(data);
      return;
    }
    const match = pending.get(data.id);
    pending.delete(data.id);
    match?.(data);
    if (retired && !pending.size) close('Traffic worker terminated');
  }

  function close(reason: string) {
    if (closed) return;
    closed = reason;
    worker.removeEventListener('message', onMessage);
    worker.removeEventListener('error', onError);
    worker.terminate();
    for (const [id, match] of pending) match({ id, ok: false, error: reason });
    pending.clear();
    listeners.clear();
  }

  function onError(event: ErrorEvent) {
    const message = event.message || 'Traffic worker failed';
    try {
      emit({ type: 'error', message });
    } finally {
      close(message);
    }
  }

  worker.addEventListener('message', onMessage);
  worker.addEventListener('error', onError);

  function send<T>(request: WithoutId<HostWireRequest>, transfer: Transferable[] = []): Promise<T> {
    if (closed || retired) return Promise.reject(new Error(closed ?? 'Traffic worker retired'));
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, (reply) => {
        if (reply.ok) resolve(reply.result as T);
        else reject(new Error(reply.error));
      });
      try {
        worker.postMessage({ id, ...request } satisfies HostWireRequest, transfer);
      } catch (error) {
        pending.delete(id);
        reject(error);
      }
    });
  }

  const client: EngineClient = {
    patch(compiled) {
      const before = sent;
      sent = compiled;
      // TASK-523: a snapshot asked for before this patch is answered on the city before it; one
      // asked for after must not share that reply.
      snapshotsInFlight.clear();
      // TASK-489: the worker's copy keeps its parts, so the engine leaves the roads as they are.
      if (before && disruptionsOnly(before, compiled))
        return send({
          type: 'disrupt',
          from: before.version,
          version: compiled.version,
          disruptions: compiled.transit!.disruptions,
        });
      if (before && walkDetailOnly(before, compiled))
        return send({
          type: 'walkDetail',
          from: before.version,
          walk: simWalk(compiled.walk),
          detail: compiled.detail!,
          phases: compiled.nodes.flatMap((node) =>
            node.signal
              ? [[node.idx, node.signal.phases.map((phase) => phase.walk)] as [number, number[][]]]
              : [],
          ),
        });
      const { data, byteOffset } = compiled.laneSpatial;
      return send({
        type: 'patch',
        compiled: { ...simView(compiled), laneSpatial: { data, byteOffset } },
      });
    },
    attachEditPort: (port) => send({ type: 'editPort', port }, [port]),
    patchFrom(key, compiled) {
      // A patch the engine takes in short (none an edit compiles) goes as before.
      if (sent && (disruptionsOnly(sent, compiled) || walkDetailOnly(sent, compiled)))
        return client.patch(compiled);
      sent = compiled;
      snapshotsInFlight.clear();
      return send({ type: 'patchFrom', key });
    },
    generateLines({ compiled, ...input }) {
      const { data, byteOffset } = compiled.laneSpatial;
      return send({
        type: 'generateLines',
        ...input,
        compiled: { ...compiled, laneSpatial: { data, byteOffset } },
      });
    },
    load({ compiled, trips, scenario, population, busService, cellsCalibration }) {
      sent = compiled;
      const { data, byteOffset } = compiled.laneSpatial;
      return send({
        type: 'load',
        compiled: { ...simView(compiled), laneSpatial: { data, byteOffset } },
        trips,
        scenario,
        population,
        ...(busService && { busService }),
        ...(cellsCalibration && { cellsCalibration }),
      });
    },
    play: () => send({ type: 'play' }),
    pause: () => send({ type: 'pause' }),
    releaseCaches: () => send({ type: 'releaseCaches' }),
    setSpeed: (multiplier) => send({ type: 'setSpeed', multiplier }),
    setFocus: (bounds) => send({ type: 'setFocus', bounds }),
    warmUp: (untilS) => send({ type: 'warmUp', untilS }),
    step: (steps) => send({ type: 'step', steps }),
    restart: () => send({ type: 'restart' }),
    snapshot(debug, view) {
      const wanted =
        debug && (debug.vehicles || debug.aircraft || debug.gridlock || debug.cells) ? debug : null;
      // A request shares the reply of one in flight for the same debug views and view.
      const key = (wanted ? JSON.stringify(wanted) : '') + (view ? JSON.stringify(view) : '');
      let reply = snapshotsInFlight.get(key);
      if (!reply) {
        reply = send<HostSnapshot>({
          type: 'snapshot',
          ...(wanted && { debug: wanted }),
          ...(view && { view }),
        }).finally(() => snapshotsInFlight.delete(key));
        snapshotsInFlight.set(key, reply);
      }
      return reply;
    },
    metrics: () => send({ type: 'metrics' }),
    flightBoard: () => send({ type: 'flightBoard' }),
    setWind: (wind) => send({ type: 'setWind', wind }),
    metricsSeries: () => send({ type: 'metricsSeries' }),
    runHeadless: () => send({ type: 'runHeadless' }),
    tripRecords: () => send({ type: 'tripRecords' }),
    roadStats: () => send({ type: 'roadStats' }),
    trajectories: () => send({ type: 'trajectories' }),
    setTrajectories: (enabled) => send({ type: 'trajectories', enabled }),
    trajectoryStatus: () => send({ type: 'trajectoryStatus' }),
    inspect: (vehicleId) => send({ type: 'inspect', vehicleId }),
    inspectWalker: (walkerId) => send({ type: 'inspectWalker', walkerId }),
    inspectPerson: (personId) => send({ type: 'inspectPerson', personId }),
    signalTiming: () => send({ type: 'signalTiming' }),
    hash: () => send({ type: 'hash' }),
    onEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    terminate: () => close('Traffic worker terminated'),
    retire() {
      retired = true;
      listeners.clear();
      if (!pending.size) close('Traffic worker terminated');
    },
  };
  return client;
}
