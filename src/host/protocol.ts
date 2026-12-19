import type { CompiledCity, DetailArea, WalkGraph } from '../network';
import type { City, Disruption, Person, Scenario, TripRequest } from '../schema';
import type { Metrics, PatchResult, VehicleSnapshot } from '../sim/types';
import type { AirportWind } from '../sim/runway-configuration';
import type { DebugRequest } from '../sim/debug-snapshot';
import type { Bounds } from '../sim/focus';
import type { CellsCalibration } from '../sim/cells';

export interface HostPatchResult extends PatchResult {
  timeS: number;
}

export interface MetricsSample {
  timeS: number;
  driving: number;
  queued: number;
  completed: number;
  meanDelayS: number;
  parkingOccupancy?: Record<string, number>;
}

export interface TrajectoryStatus {
  enabled: boolean;
  count: number;
}

export interface HostSnapshot extends VehicleSnapshot {
  /** Included at most twice per wall second, alongside the matching vehicle positions. */
  roadSpeedRatio?: Float32Array;
  /** Occupied slots in compiled.parking order, included at most twice per wall second. */
  parkingOccupancy?: Uint32Array;
}

export interface HeadlessResult {
  series: MetricsSample[];
  metrics: Metrics;
  travelTime: {
    travelTimesS: number[];
    delaysS: number[];
    meanS: number;
    meanDelayS: number;
    p90DelayS: number;
  };
  /** Unique vehicles observed on each road, keyed by canonical road ID. */
  roadVehicleCounts: Record<string, number>;
}

export type HostRequest =
  | {
      id: number;
      type: 'load';
      compiled: CompiledCity;
      trips: TripRequest[];
      scenario: Scenario;
      population?: Person[];
      busService?: boolean;
      /** Traffic cells (phase 3, `farField: 'cells'` on the page): the place's fit of g. */
      cellsCalibration?: CellsCalibration;
    }
  | { id: number; type: 'patch'; compiled: CompiledCity }
  /** Traffic cells, Track 4: the channel an edit worker sends compiled cities over
   * (`src/ui/edit-worker.ts`), and a patch with the one it sent under `key` (as `patch`'s). The
   * worker answers requests after a `patchFrom` once that city is in. */
  | { id: number; type: 'editPort'; port: MessagePort }
  | { id: number; type: 'patchFrom'; key: number }
  /** TASK-489: a patch of the plan's disruptions alone, on the city of version `from`, the last
   * loaded or patched. */
  | { id: number; type: 'disrupt'; from: number; version: number; disruptions: Disruption[] }
  /** TASK-523: the walk graph on another detail area (`withWalkDetail`), on the city of version
   * `from`, with each signal's walk phases (by node index). */
  | {
      id: number;
      type: 'walkDetail';
      from: number;
      walk: WalkGraph;
      detail: DetailArea;
      phases: [number, number[][]][];
    }
  /** TASK-453: bus lines for the city; no run is needed and none is touched. */
  | {
      id: number;
      type: 'generateLines';
      city: City;
      compiled: CompiledCity;
      seed: number;
      demand: Scenario['demand'];
    }
  | { id: number; type: 'play' }
  | { id: number; type: 'pause' }
  | { id: number; type: 'releaseCaches' }
  | { id: number; type: 'setSpeed'; multiplier: number }
  /** TASK-523 (plan Task 8): the simulation's focus from the camera (`sim/focus.ts`). */
  | { id: number; type: 'setFocus'; bounds: Bounds | null }
  /** Traffic cells, phase 3: runs to `untilS` with no cell micro, then the focus's cells micro
   * (`engine.warmUp`; opening at a later time). */
  | { id: number; type: 'warmUp'; untilS: number }
  | { id: number; type: 'step'; steps: number }
  | { id: number; type: 'restart' }
  /** `view` (traffic cells, Track 3): the cell tier's records there are drawn too. */
  | { id: number; type: 'snapshot'; debug?: DebugRequest; view?: Bounds }
  | { id: number; type: 'metrics' }
  | { id: number; type: 'flightBoard' }
  | { id: number; type: 'setWind'; wind: AirportWind }
  | { id: number; type: 'metricsSeries' }
  | { id: number; type: 'runHeadless' }
  | { id: number; type: 'tripRecords' }
  | { id: number; type: 'roadStats' }
  | { id: number; type: 'trajectories'; enabled?: boolean }
  | { id: number; type: 'trajectoryStatus' }
  | { id: number; type: 'inspect'; vehicleId: number }
  | { id: number; type: 'inspectWalker'; walkerId: number }
  | { id: number; type: 'inspectPerson'; personId: string }
  | { id: number; type: 'signalTiming' }
  | { id: number; type: 'hash' };

export type HostReply =
  { id: number; ok: true; result: unknown } | { id: number; ok: false; error: string };

export type HostEvent =
  | { type: 'headlessProgress'; timeS: number }
  | { type: 'warmProgress'; timeS: number }
  | { type: 'tick'; timeS: number; achievedMultiplier: number; counts: Metrics['trips'] }
  | { type: 'finished'; timeS: number }
  | { type: 'error'; message: string };

// Flatbush instances contain constructors that structured clone cannot copy.
type LoadRequest = Extract<HostRequest, { type: 'load' | 'patch' | 'generateLines' }>;
type WireCity<Request> = Request extends LoadRequest
  ? Omit<Request, 'compiled'> & {
      compiled: Omit<CompiledCity, 'laneSpatial'> & {
        laneSpatial: Pick<CompiledCity['laneSpatial'], 'data' | 'byteOffset'>;
      };
    }
  : never;
export type HostWireRequest = Exclude<HostRequest, LoadRequest> | WireCity<LoadRequest>;
