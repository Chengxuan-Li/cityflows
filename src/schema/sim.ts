import type { VehicleClass } from './city';

/** Simulation parameters (architecture section 8). Defaults live in src/sim/params.ts. */
/** Traffic cells (phase 2): the cell tier's settings (docs/decisions/2026-12-17-traffic-cells.md). */
export interface CellParams {
  /** The cells' size (`partitionCells`' target), lane-km. */
  laneKm: number;
  /** Rings of queue-tier cells round the micro cells. */
  ring: number;
  /** The link costs' update (and the overlay's customization), and the share each cost moves
   * towards the new value at each. */
  updateS: number;
  alpha: number;
  /** The share of cars en route whose reroute check runs at each update. */
  rerouteShare: number;
  /** A cell's storage: its lane metres / 7.5 times this. */
  jamShare: number;
  /** How often the records' route steps move on along their roads, s. */
  clockS: number;
  /** Primary roads join the corridor layer (queues outside the focus). */
  arterials: boolean;
  /** The corridor layer outside the focus drives as queues (false: in the lanes). */
  corridorQueues: boolean;
  /** The share of the router's junction penalty a queue-tier car going on to a further queue or
   * a cell waits on top of its free-flow time (1: as the far field's queues; 0: its free-flow
   * time and the junction's discharge only). */
  queuePenalties: number;
  /** A cell exit road's capacity: its fitted discharge (the calibration's exits, else a generic
   * one a lane) times this. */
  exitShare: number;
  /** The queue tier's roads discharge at their fitted rate where the calibration has one, a
   * cell's road (not the corridor's) at this share of it (0: the far field's, by movement class,
   * on every road). */
  queueDischarge: number;
  /** Seconds of an exit road's capacity it banks while nobody waits there, to let a burst of
   * records straight on (0: one car). */
  exitBurstS: number;
  /** Traffic cells, phase 3: a cell the focus leaves keeps its finer tier this long, simulated
   * seconds (the tiers are those of the union of the focuses set in that time), so a camera that
   * moves back and forth does not hand the same cars over and back. */
  dwellS: number;
  /** Traffic cells, phase 3b: the cells of the focus moved on again by this multiple of the
   * camera's last move (one no longer than the focus is wide: a pan, not a jump) turn micro too,
   * for `dwellS`, so the jam is built where a panning camera arrives. 0: none. */
  lookahead: number;
  /** Traffic cells, phase 5: the guard on a car re-choosing parking en route (it gives up after 8
   * facilities without a route and keeps its target) also without cells, where the default engine
   * can stall when a cell's parking fills (phase 1's 07:57). Always on with cells; off by default. */
  parkingGuard: boolean;
  /** Traffic cells, step 3 of the owner's plan: cells micro whatever the focus (cell indices of
   * the layout), with the focus's micro cells; their ring as the focus's (`ring`). Default none. */
  pinned: number[];
  /** Traffic cells, Track 1 (note 12.7): spillback. A coarse cell takes cars in from another cell's
   * roads (or the corridor's) at most at its supply, the calibration's `supply` (cars a 5 minutes,
   * falling as the cell fills); a car it cannot take waits where it is, a record at its exit, and
   * counts there. Off by default (no supply: as before). */
  spillback: boolean;
  /** The supply's floor, a share of the cell's most: a full cell still takes a car now and then,
   * which releases a loop of full cells. */
  spillbackFloor: number;
  /** Track 2 (note 17): at most this many trips start a step (the persons' starts) and at most this
   * many cars leave their origins (the spawn's departures), each in a fixed order (the trips by
   * departure time then id; the origins in compiled order, the next step from where this one
   * stopped); the rest go on the following steps. A count, never a measured time. 0: no limit. */
  departuresPerStep: number;
  /** Track 2 (note 17): a car choosing its parking as it departs looks at most this many facilities
   * with room before it heads for the first with places at all (as when all are full), and stops
   * asking routes after `CELLS_PARKING_FAILURES` facilities without one (as a re-choice en route).
   * 0: no limit. */
  departureFacilities: number;
  /** Traffic cells, Track 3: the camera's focus (`setFocus`) changes the tiers, as in phases 3
   * and 3b (`dwellS`, `lookahead`). Off (default): the camera never changes traffic; the tiers
   * stand on the run's fixed focus (a headless run's `farFieldFocus`, else the place's opening
   * walk detail, else none) and `pinned`. */
  followCamera: boolean;
  /** Traffic cells, the demo camera (note section 20): no cell is micro from the load on, whatever
   * the place's opening walk detail, and the camera's focus changes nothing (as a focus box
   * outside the place, note 12.3). Off (default): the tiers stand as `followCamera` says. */
  allCoarse: boolean;
}

export interface SimParams {
  lotSpeedMps: number;
  stallChoiceSlackM: number;
  streetParkingShare: number;
  parkManoeuvreS: { parallel: number; angled: number; perpendicular: number };
  leaveManoeuvreS: number;
  parkingSearchRadiusM: number;
  /** TASK-129: a car going home parks within this distance of it while anything there admits it. */
  homeParkingRadiusM: number;
  dtS: number;
  vehicleClasses: Record<
    VehicleClass,
    {
      lengthM: number;
      widthM: number;
      maxSpeedMps: number;
      accelFactor: number;
      decelFactor: number;
    }
  >;
  idm: { aMps2: number; bMps2: number; headwayS: number; minGapM: number; desiredSpeedSd: number };
  /** TASK-443: how a driver approaches a line. `stopLineBraking`: the head at a stop sign brakes at
   * `bMps2` to its stand instead of keeping a headway to it. `signalLineBraking`: a car whose
   * signal does not let it enter also brakes for its line behind a leader still short of it. */
  driver: {
    stopLineBraking: boolean;
    signalLineBraking: boolean;
    /** TASK-523 (hard braking): a car plans its stops instead of braking at whatever it takes once
     * a stop is in front of it. A car braking only for its ungranted line that the junction grants
     * in the same step drives on as granted; on a movement or granted towards one, a car brakes
     * ahead for a red light at the end of a short next lane. Off by default. */
    anticipation: boolean;
    /** TASK-445: a car does not go before a waiting one that outranks it and, in a jam, streams
     * take turns at junctions without a signal. Off by default. */
    waitingHeadKeepsClaim: boolean;
    /** TASK-490: at junctions without a signal, drivers who can still stop let in the head of a
     * conflicting movement that has stood at its line for a minute, longer than they have, waiting
     * for their traffic or for room on the lane they both want. On by default (owner,
     * 2026-12-03). */
    letWaitingHeadIn: boolean;
  };
  mobil: { politeness: number; thresholdMps2: number; safeDecelMps2: number };
  laneChangeDistanceM: number;
  laneChangeDurationS: number;
  mandatoryUrgencyM: number; // extra margin before a required change becomes forced
  cooperativeYieldS: number; // TASK-076: a car held this long for a mandatory change gets a gap
  missedTurnAfterS: number; // TASK-076: then it gives up the change and takes a legal movement
  headDetourS: number;
  intersection: {
    decisionDistanceM: number;
    gapS: number;
    creepSpeedMps: number;
    zoneMarginS: number;
    boxWaitS: number;
  };
  spawnMinGapM: number;
  /** TASK-077: a car stalled this long at the head of a jam fades and its trip respawns. */
  gridlock: { respawnS: number; fadeS: number; maxRespawns: number };
  linkCostAlpha: number;
  linkCostIntervalS: number;
  rerouteIntervalS: number;
  rerouteHysteresis: number;
  maxReplans: number;
  routeNoise: number;
  /** TASK-111: walkers' speed, its factor on steps, the walk green a walker needs beyond its
   * crossing time to step out at a signal, and how far past a lane a walker must be before a car
   * held for it may go. */
  walkSpeedMps: number;
  walkStepsFactor: number;
  walkClearanceS: number;
  crossingClearM: number;
  /** TASK-454: trains on the timetable's clocks, or with blocks, braking and delays of their own. */
  trains: 'timetable' | 'stateful';
  /** TASK-523 (sim speed): cars outside a place's walk detail (`CompiledCity.detail`) drive
   * the roads between their first and last as point queues (`sim/meso.ts`) instead of lane by
   * lane. Places without a walk detail are always micro. */
  farField: 'micro' | 'meso' | 'cells';
  /** Traffic cells (phase 2, `farField: 'cells'`, src/sim/cells.ts): the cell tier's settings,
   * `DEFAULT_CELL_PARAMS` for those left out. Set in code only (no scenario file carries it). */
  cells?: Partial<CellParams>;
  /** TASK-523 (plan Task 8, option 5b, a prototype): `'core'` steps the cars on the far field's
   * roads round the opening walk detail every second step, 0.2 s at a time; `'off'`, every car
   * every step. Places without a walk detail are always `'off'`. */
  multiRate: 'off' | 'core';
  /** Traffic cells (phase 1): the road search of every route, A* over the road graph
   * (`'search'`) or over the cells' tables (`'overlay'`, src/routing/overlay.ts), which finds
   * routes of the same least cost without noise and draws one noise factor per cell it crosses. */
  router: 'search' | 'overlay';
}
