import Flatbush from 'flatbush';
import type { DetailArea } from '../network/detail';
import { createEngine } from '../sim/engine';
import { DEFAULT_SIM_PARAMS } from '../sim/params';
import { generate } from '../transit/generate';
import { createPlayLoop } from './loop';
import { runHeadless } from './headless';
import { createExportRecorder, tripRecords } from './export-data';
import type { HostEvent, HostReply, HostWireRequest } from './protocol';
import type { CompiledCity } from '../network';
import type { Bounds } from '../sim/focus';

const engine = createEngine();
let inputs: Parameters<typeof engine.load>[0] | undefined;
let loop: ReturnType<typeof createPlayLoop> | undefined;
let multiplier = 1;
let lastOverlayMs = -Infinity;
let lastParkedRevision: number | undefined;
let recorder: ReturnType<typeof createExportRecorder> | undefined;
/** TASK-523 (sim speed): the walk detail the place opened with (a headless run's far field). */
let openingFocus: DetailArea | undefined;
/** TASK-523 (plan Task 8): the camera's focus since the load, kept over a restart. */
let cameraFocus: Bounds | null | undefined;

function loadedRecorder() {
  if (!recorder) throw new Error('Load a scenario before exporting traffic');
  return recorder;
}

function loadedLoop() {
  if (!loop) throw new Error('Load a scenario before using the traffic engine');
  return loop;
}

function load(input: Parameters<typeof engine.load>[0]) {
  const { scenario } = input;
  const dtS = scenario.simParams.dtS ?? DEFAULT_SIM_PARAMS.dtS;
  if (!Number.isFinite(dtS) || dtS <= 0) throw new Error('Simulation step must be positive');
  engine.load(input);
  if (cameraFocus !== undefined) engine.setFocus(cameraFocus);
  inputs = input;
  lastOverlayMs = -Infinity;
  lastParkedRevision = undefined;
  recorder = createExportRecorder(engine, input.compiled);
  startLoop();
}

/** The play loop from the engine's time now (a load, or the end of a warm-up). */
function startLoop() {
  const { scenario } = inputs!;
  const dtS = scenario.simParams.dtS ?? DEFAULT_SIM_PARAMS.dtS;
  loop?.pause();
  loop = createPlayLoop(engine, {
    dtS,
    endS: scenario.endS,
    now: () => performance.now(),
    emit: (event: HostEvent) => self.postMessage(event),
    afterStep: () => loadedRecorder().observe(),
  });
  loop.setSpeed(multiplier);
}

/** Traffic cells, Track 4: compiled cities an edit worker sent (`editPort`), by key, and those
 * awaited. */
const editCities = new Map<number, WireCompiled>();
const awaited = new Map<number, (compiled: WireCompiled) => void>();
type WireCompiled = Extract<HostWireRequest, { type: 'patch' }>['compiled'];
function editCity(key: number) {
  const compiled = editCities.get(key);
  editCities.delete(key);
  return compiled
    ? Promise.resolve(compiled)
    : new Promise<WireCompiled>((resolve) => awaited.set(key, resolve));
}

function handle(
  request: Exclude<HostWireRequest, { type: 'snapshot' | 'editPort' | 'patchFrom' }>,
) {
  switch (request.type) {
    case 'patch':
    case 'walkDetail':
    case 'disrupt': {
      if (!inputs) throw new Error('Load a scenario before using the traffic engine');
      let compiled: CompiledCity;
      if (request.type === 'walkDetail') {
        const { compiled: current } = inputs;
        if (current.version !== request.from)
          throw new Error(`Walk detail for city version ${request.from}, not ${current.version}`);
        const phases = new Map(request.phases);
        compiled = {
          ...current,
          walk: request.walk,
          detail: request.detail,
          nodes: current.nodes.map((node) =>
            node.signal
              ? {
                  ...node,
                  signal: {
                    ...node.signal,
                    phases: node.signal.phases.map((phase, p) => ({
                      ...phase,
                      walk: phases.get(node.idx)?.[p] ?? [],
                    })),
                  },
                }
              : node,
          ),
        };
      } else if (request.type === 'disrupt') {
        const { compiled: current } = inputs;
        if (current.version !== request.from || !current.transit)
          throw new Error(`Disruptions for city version ${request.from}, not ${current.version}`);
        compiled = {
          ...current,
          version: request.version,
          transit: { ...current.transit, disruptions: request.disruptions },
        };
      } else {
        const { data, byteOffset } = request.compiled.laneSpatial;
        compiled = { ...request.compiled, laneSpatial: Flatbush.from(data, byteOffset) };
      }
      const started = performance.now();
      const result = engine.patch(compiled);
      inputs = { ...inputs, compiled };
      loadedRecorder().patch(compiled);
      lastOverlayMs = -Infinity;
      performance.clearMeasures('cityflows.patch');
      performance.measure('cityflows.patch', { start: started, end: performance.now() });
      return { ...result, timeS: engine.timeS };
    }
    case 'load': {
      const { compiled, trips, scenario, population, busService, cellsCalibration } = request;
      openingFocus = compiled.detail;
      cameraFocus = undefined;
      const { data, byteOffset } = compiled.laneSpatial;
      return load({
        compiled: { ...compiled, laneSpatial: Flatbush.from(data, byteOffset) },
        trips,
        scenario,
        population,
        ...(busService && { busService }),
        ...(cellsCalibration && { cellsCalibration }),
      });
    }
    case 'warmUp':
      loadedLoop();
      engine.warmUp(request.untilS, (timeS) =>
        self.postMessage({ type: 'warmProgress', timeS } satisfies HostEvent),
      );
      return startLoop();
    case 'generateLines': {
      const { city, seed, demand } = request;
      const { data, byteOffset } = request.compiled.laneSpatial;
      const compiled = { ...request.compiled, laneSpatial: Flatbush.from(data, byteOffset) };
      return generate(city, seed, { compiled, demand });
    }
    case 'play':
      return loadedLoop().play();
    case 'pause':
      return loadedLoop().pause();
    case 'releaseCaches':
      // TASK-523: the paused engine's rebuildable caches give their room back while the 3D view
      // is built in the same tab's heap (a user's pause keeps them: they refill at a cost).
      return engine.releaseCaches();
    case 'setFocus':
      cameraFocus = request.bounds;
      return engine.setFocus(request.bounds);
    case 'setSpeed':
      if (!Number.isFinite(request.multiplier) || request.multiplier <= 0) {
        throw new Error('Speed multiplier must be positive');
      }
      multiplier = request.multiplier;
      return loop?.setSpeed(multiplier);
    case 'step':
      if (!Number.isSafeInteger(request.steps) || request.steps < 0) {
        throw new Error('Step count must be a nonnegative integer');
      }
      return loadedLoop().step(request.steps);
    case 'restart':
      if (!inputs) throw new Error('Load a scenario before using the traffic engine');
      return load(inputs);
    case 'metrics':
      return {
        ...engine.metrics(),
        stepsPerSecond: loadedLoop().stepsPerSecond,
        farField: engine.farFieldCounts(),
        cells: engine.cellCounts(),
      };
    case 'flightBoard':
      return engine.flightBoard();
    case 'setWind':
      return engine.setAirportWind(request.wind);
    case 'metricsSeries':
      return loadedLoop().metricsSeries();
    case 'runHeadless':
      if (!inputs) throw new Error('Load a scenario before using the traffic engine');
      // TASK-523 (sim speed): the far field round the place's opening detail, wherever the
      // view has moved the walk detail since.
      return runHeadless({ ...inputs, farFieldFocus: openingFocus }, (timeS) =>
        self.postMessage({ type: 'headlessProgress', timeS } satisfies HostEvent),
      );
    case 'tripRecords':
      loadedLoop();
      return tripRecords(engine, inputs!.trips);
    case 'roadStats':
      return loadedRecorder().roadStats();
    case 'trajectories':
      return request.enabled === undefined
        ? loadedRecorder().trajectories()
        : loadedRecorder().setTrajectories(request.enabled);
    case 'trajectoryStatus':
      return loadedRecorder().trajectoryStatus();
    case 'inspect':
      return engine.inspect(request.vehicleId);
    case 'inspectWalker':
      return engine.inspectWalker(request.walkerId);
    case 'inspectPerson':
      return engine.inspectPerson(request.personId);
    case 'signalTiming':
      return engine.signalTiming();
    case 'hash':
      return engine.stateHash();
  }
}

/** Requests after a `patchFrom` wait for its city, in order. */
let queue: Promise<void> | null = null;
let queued = 0;
self.addEventListener('message', ({ data: request }: MessageEvent<HostWireRequest>) => {
  if (request.type === 'editPort') {
    request.port.onmessage = ({ data }: MessageEvent<{ key: number; compiled: WireCompiled }>) => {
      const waiter = awaited.get(data.key);
      awaited.delete(data.key);
      if (waiter) waiter(data.compiled);
      else {
        // Edits come one at a time: an earlier city was not wanted (its edit left the run stale).
        editCities.clear();
        editCities.set(data.key, data.compiled);
      }
    };
    self.postMessage({ id: request.id, ok: true, result: undefined } satisfies HostReply);
    return;
  }
  if (request.type !== 'patchFrom' && !queue) return respond(request);
  queued++;
  queue = (queue ?? Promise.resolve())
    .then(async () => {
      if (request.type !== 'patchFrom') return respond(request);
      const compiled = await editCity(request.key);
      respond({ id: request.id, type: 'patch', compiled });
    })
    .finally(() => {
      if (--queued === 0) queue = null;
    });
});

function respond(request: Exclude<HostWireRequest, { type: 'editPort' | 'patchFrom' }>) {
  const { id } = request;
  try {
    if (request.type === 'snapshot') {
      const {
        timeS,
        count,
        parkingOccupancy: occupancy,
        parkingClaims,
        parkedCars: stock,
        walkers,
        rail,
        transit,
        signals,
        aircraft,
        airfield,
        groundVehicles,
        debug,
        ...arrays
      } = engine.snapshot(request.debug, {
        parkedRevision: lastParkedRevision,
        // Traffic cells, Track 3: the coarse cars in the page's view, drawn along their routes.
        ...(request.view && { coarseView: request.view }),
      });
      const transfer = Object.values(arrays).map((array) => array.buffer);
      if (parkingClaims)
        for (const array of Object.values(parkingClaims)) transfer.push(array.buffer);
      if (walkers)
        for (const array of Object.values(walkers))
          if (typeof array !== 'number') transfer.push(array.buffer);
      if (rail) transfer.push(rail.crossings.buffer, rail.railReady.buffer);
      if (signals)
        transfer.push(
          signals.phase.buffer,
          signals.state.buffer,
          signals.next.buffer,
          signals.walk.buffer,
        );
      const now = performance.now();
      const updateOverlays = now - lastOverlayMs >= 500;
      const roadSpeedRatio = updateOverlays ? engine.metrics().roadSpeedRatio : undefined;
      const parkingOccupancy = updateOverlays ? occupancy : undefined;
      const parkedCars = stock && stock.revision !== lastParkedRevision ? stock : undefined;
      if (parkedCars) {
        lastParkedRevision = parkedCars.revision;
        for (const array of [
          parkedCars.occupied,
          parkedCars.vclass,
          parkedCars.id,
          parkedCars.hues,
        ])
          transfer.push(array.buffer);
      }
      if (roadSpeedRatio) {
        lastOverlayMs = now;
        transfer.push(roadSpeedRatio.buffer);
      }
      if (parkingOccupancy) transfer.push(parkingOccupancy.buffer);
      const reply: HostReply = {
        id,
        ok: true,
        result: {
          timeS,
          count,
          ...arrays,
          roadSpeedRatio,
          parkingOccupancy,
          parkingClaims,
          parkedCars,
          walkers,
          rail,
          transit,
          signals,
          aircraft,
          airfield,
          groundVehicles,
          ...(debug && { debug }),
        },
      };
      self.postMessage(reply, { transfer });
    } else {
      self.postMessage({ id, ok: true, result: handle(request) } satisfies HostReply);
    }
  } catch (error) {
    self.postMessage({
      id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    } satisfies HostReply);
  }
}
