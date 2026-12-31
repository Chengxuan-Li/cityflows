import { create } from 'zustand';
import { version } from '../../package.json';
import { exportGeoJson } from '../project/geojson';
import { exportTripsCsv, exportRoadMetricsCsv, exportTrajectoriesCsv } from '../project/export-csv';
import { DEFAULT_SIM_PARAMS } from '../sim/params';
import { patchSignals } from '../sim/signals';
import { nextFocus, sameBounds, type Bounds } from '../sim/focus';
import type { Vec2 } from '../geo/vec2';
import { demandSummary, generatePopulation, scheduleTrips, type DemandSummary } from '../demand';
import { createEditor, type CommitResult, type Editor, type EditorWork } from '../editor';
import { editWorkerFits, startEditWorker, type EditWorker } from './edit-client';
import { createEngineClient, type EngineClient } from '../host/client';
import type { HostEvent } from '../host/protocol';
import {
  detailAround,
  detailCentre,
  openingDetail,
  type CompiledCity,
  type Diagnostic,
} from '../network';
import { railPlatformWarnings } from '../network/trains';
import { adoptWalk, deferredWalkSource } from '../network/compile';
import { compileOpened } from '../project/fit-connectors';
import { saveProject } from '../project/save';
import type { Project } from '../project/types';
import type { Pick as MapPick, VehicleSnapshot } from '../render/types';
import { defaultLayers, type LayerVisibility } from '../render/types';
import { placeHue } from '../render/style';
import { followTargetOf, sameFollow, type FollowTarget } from '../render/follow';
import type { VehicleWords } from '../render/vehicle-describe';
import type { VisualSettings } from '../render/lighting';
import type {
  Command,
  GeneratedCityOptions,
  ModeChoiceConfig,
  Person,
  Scenario,
  TripRequest,
} from '../schema';
import type { DrawRoadOptions } from '../editor/commands/topology';
import type { PaintKind } from './tools/place-paint';
import type { AirsideOptions } from './tools/airside';
import type { TransitOptions } from './tools/transit';
import type { NodeId, RoadId, TransitStopId } from '../schema';
import type {
  Metrics,
  ParkedCarsSnapshot,
  PatchResult,
  PersonDetail,
  VehicleDetail,
  WalkerDetail,
} from '../sim/types';
import {
  archiveUrl,
  generatedBundle,
  previewPlaces,
  realPlaces,
  cellArchive,
  tiledPlace,
  shardedBundle,
  openingSwitches,
  type CellArchiveReader,
  type OpeningSwitches,
} from './bundled-projects';
import { dayFact, largeCities, type Opening, type StageId, type StageState } from './loading';
import {
  openInWorker,
  compileByCellPlan,
  startWalkWorker,
  receiveCompiled,
  receiveWalk,
  withAirportDay,
  type OpenRequest,
} from './open-city';
import { selectionAfterEdit } from './edit-selection';
import { featureEnabled } from './features';
import { debugOverlaysFromUrl } from '../render/debug-settings';
import { restoreBaseline, saveBaseline, type Variant } from '../project/scenarios';
import type { HeadlessResult } from '../host/protocol';
import type { DemoCameraPose } from '../render/demo-camera';
import type { GeneratedLines } from '../transit/generate';
import type { RoadDifference } from '../render/types';

export interface Comparison {
  baseline: HeadlessResult;
  variant: HeadlessResult;
  reference: Variant;
  roads: RoadDifference[];
}

function demandKey(city: Project['city']) {
  return JSON.stringify(
    Object.values(city.places)
      .map(({ id, kind, population, jobs }) => [id, kind, population, jobs])
      .sort(),
  );
}

/** TASK-305: the flight day is built from the airside at load (stands, routes, runway table), so
 * an airport edit waits for a restart, as a scheduling change does. */
const airportChanged = (before: Project['city'], after: Project['city']) =>
  before.airport !== after.airport;

/** Trip scheduling inputs: a change here needs a restart, which reschedules the same population. */
function scheduleKey(city: Project['city']) {
  return JSON.stringify(
    Object.values(city.places)
      .map(({ id, profile, events, attraction }) => [id, profile, events, attraction])
      .sort(),
  );
}

export type TestWalkers = NonNullable<Scenario['walkers']>;
/** One undoable edit: a city command (the editor's history) or a change of the test pedestrians. */
type EditEntry = { kind: 'city' } | { kind: 'walkers'; before: TestWalkers; after: TestWalkers };

export interface Session {
  project: Project & { population: Person[] };
  /** The order of undoable edits across the editor's history and the scenario's test pedestrians. */
  undoStack: EditEntry[];
  redoStack: EditEntry[];
  editor: Editor;
  compiled: CompiledCity;
  loadedCompiled: CompiledCity;
  diagnostics: Diagnostic[];
  engine: EngineClient;
  vehicleHues: Uint32Array;
  /** TASK-129: the household car of each loaded trip, by one-based vehicle id less one. */
  vehicleCars: (string | null)[];
  /** Place demographics the population was generated from; restart regenerates when they change. */
  populationKey: string;
  demandSummary: DemandSummary;
  /** TASK-170: the loaded run's demand-split phase greens, by junction group or node id. */
  signalTiming: Record<string, number[]>;
  /** Traffic cells, Track 4: where the heap has room for a copy of the city, edits make their
   * patch and compile in a worker (`edit-client.ts`); without it they run on the page. */
  editWorker?: EditWorker;
  /** TASK-548: opened by `replaceProject`: the map keeps its camera. */
  keepView?: true;
}

interface Run {
  patch?: PatchResult;
  stale: boolean;
  cityVersion: number;
  status: 'paused' | 'playing' | 'finished';
  timeS: number;
  counts: Metrics['trips'];
  speed: number;
  achieved: number;
}

type RunCommand = 'play' | 'pause' | 'step' | 'restart';
export const speeds = [1, 2, 5, 10, 20];
/** The modal sheet that is open, if any: one at a time. */
/** TASK-531: the floating panel's pages; Develop is the preview build's (unfinished features). */
export type PanelPage = 'look' | 'show' | 'data' | 'advanced' | 'develop';
/** TASK-534: a phone's bottom sheets: the details and the floating panel's page. */
export type PhoneSheet = 'details' | 'panel';
export type SheetName = 'new' | 'generate' | 'import' | 'export' | 'commands' | 'shortcuts';
export type ExportFormat = 'geojson' | 'trips' | 'road-metrics' | 'trajectories';

/** TASK-453: what the last generation of bus lines said, for as long as `lines` are the city's. */
export interface LineReport extends Pick<GeneratedLines, 'hubs' | 'dropped' | 'reason'> {
  seed: number;
  lines: NonNullable<Project['city']['transit']>['lines'] | undefined;
}

interface AppState {
  viewMode: '2d' | '3d';
  /** The GPU the 3D view draws with (Scene3D `gpuName`), once it exists. */
  gpu: string | null;
  belowGround: boolean;
  buildings: boolean;
  toggleView: () => void;
  /** TASK-523: a place compiled by detail moves its walk detail to the cells round `centre` once
   * the view's centre leaves the middle of the cells it has. */
  moveDetail: (centre: Vec2) => void;
  /** TASK-523 (plan Task 8): a place compiled by detail takes the simulation's focus to the
   * camera's view on the ground (`sim/focus.ts`: the view plus 2 km, held while the view stays
   * inside it); the engine is told only when the focus moves. */
  setSimFocus: (view: Bounds) => void;
  toggleBelowGround: () => void;
  toggleBuildings: () => void;
  compareOpen: boolean;
  comparison: Comparison | null;
  comparisonProgress: { run: 'Baseline' | 'Variant'; fraction: number } | null;
  toggleCompare: () => void;
  saveBaseline: () => void;
  restoreBaseline: () => Promise<void>;
  runComparison: () => Promise<void>;
  cancelComparison: () => void;
  layers: LayerVisibility;
  demandOpen: boolean;
  transitOpen: boolean;
  toggleTransit: () => void;
  /** Bus lines over the city's stops in the place of those generated before (restart to apply). */
  generateLines: (seed: number) => Promise<void>;
  generatingLines: boolean;
  lineReport: LineReport | null;
  toggleLayer: (layer: keyof LayerVisibility) => void;
  /** TASK-531: a Show group's switch sets its layers together. */
  setLayers: (next: Partial<LayerVisibility>) => void;
  toggleDemand: () => void;
  /** TASK-531: the one floating panel's page, or null when it is closed. */
  panel: PanelPage | null;
  /** Opens a page; the open page's own button closes it. */
  togglePanel: (page: PanelPage) => void;
  /** Disclosures of the panel left open, by key, so a page reopens as it was left. */
  expanded: Record<string, boolean>;
  toggleExpanded: (key: string) => void;
  sheet: SheetName | null;
  showSheet: (sheet: SheetName | null) => void;
  /** Options of the drawing tools, shown in the sidebar while the tool is active. */
  roadOptions: DrawRoadOptions;
  placeKind: PaintKind;
  placeHint: string;
  /** TASK-389: the Roundabout tool's live size and limit while a ring is dragged. */
  roundaboutHint: string;
  /** TASK-395: after a refused ring, the junction and why, and whether a mini-roundabout fits
   * there instead (null) or why not. */
  roundaboutOffer: { nodeId: NodeId; reason: string; mini: string | null } | null;
  airsideOptions: AirsideOptions;
  transitOptions: TransitOptions;
  /** TASK-456: the stops of the line the Transit tool draws or changes, and what it says. */
  transitDraft: TransitStopId[];
  transitHint: string;
  /** TASK-534: the tour's step on screen, or null (onboarding.tsx). */
  tourStep: number | null;
  tool: 'select' | 'road' | 'place' | 'ramp' | 'roundabout' | 'airside' | 'transit';
  setTool: (tool: AppState['tool']) => void;
  selectionPoint: Vec2 | null;
  /** TASK-196, TASK-534: the settled height in px of each phone bottom sheet on screen (the
   *  details and the panel; phone.ts), absent while closed, dragged or moving. */
  sheets: Partial<Record<PhoneSheet, number>>;
  /** The map's lower part the phone sheets cover: the tallest settled sheet, null when none. The
   *  map keeps the selection, or the city or the view's centre, above it. */
  sheetHeight: number | null;
  reportSheet: (sheet: PhoneSheet, height: number | null) => void;
  /** TASK-203: counts the Fit city commands; the map frames the city again on each. */
  fitRequest: number;
  fitCity: () => void;
  session: Session | null;
  /** TASK-198: a city being opened, drawn before its demand and engine are ready (the landing
   *  view's first frame); null once its session is set or the open failed. */
  preview:
    | (Pick<Session, 'project' | 'compiled' | 'editor'> & {
        complete?: boolean;
        /** Traffic cells, phase 4: no map is drawn of it (a large place opening in 3D; the map
         * is built when 2D is asked for). */
        unmapped?: boolean;
        /** Traffic cells, phase 4: its tiles are still being read; neither view is built of it
         * until they are in (an open in 3D goes on to its walk graph, trips and engine meanwhile). */
        tilesPending?: boolean;
        /** Traffic cells, Track 4: its walk graph compiles in a worker; the map places its trees
         * and street furniture meanwhile. */
        walkPending?: boolean;
      })
    | null;
  /** Called by the map once it has drawn `preview` and, its walk graph compiled, its details. */
  previewShown: () => void;
  /** TASK-529: the city being opened and its stages (the loading screen); null once it plays,
   *  the viewer watches it in 2D while its 3D view finishes, or the viewer closes a failed open. */
  opening: Opening | null;
  /** The 3D view of the session builds on while it plays in 2D ("Watch in 2D"). */
  background3D: boolean;
  /** That 3D view is built: the map offers to switch to it. */
  ready3D: boolean;
  /** Plays the city in 2D while its 3D view finishes building (`background`), or in 2D alone
   *  after its 3D view failed. */
  watchIn2D: (background?: boolean) => void;
  /** After a failed open: the same open again, or (`dismissOpening`) back to the city before. */
  retryOpen: () => void;
  dismissOpening: () => void;
  /** The map's own stages (the 2D map, the 3D view): their counts, their end, their failure. */
  stageProgress: (stage: StageId, progress: StageState) => void;
  finishStage: (stage: StageId) => void;
  failStage: (stage: StageId, error: unknown) => void;
  /** A 3D view built for a session opened before, while 3D is shown: its stage alone. */
  beginView3D: () => void;
  run: Run | null;
  selection: MapPick | null;
  /** TASK-710 (TASK-301): the vehicle the camera follows while it stays selected (`followedOf`).
   * Selecting another vehicle moves the follow to it; selecting anything else ends it. */
  follow: FollowTarget | null;
  /** The chase view (3D): the camera turns behind the followed vehicle's heading. */
  followChase: boolean;
  /** Why the follow last ended by itself ("Car 12 arrived"), until the next selection. */
  followNote: string | null;
  /** The followed vehicle's speed as last drawn, in m/s; null before the first frame. */
  followSpeed: number | null;
  /** TASK-711: the followed vehicle in its label's words, from the snapshot last drawn; null
   * before the first. */
  followWords: VehicleWords | null;
  startFollow: (target: FollowTarget) => void;
  stopFollow: (note?: string) => void;
  setFollowChase: (chase: boolean) => void;
  selectedRoads: RoadId[];
  selectRoads: (roads: RoadId[]) => void;
  vehicle: VehicleDetail | null;
  walker: WalkerDetail | null;
  personId: string | null;
  person: PersonDetail | null;
  selectPerson: (id: string) => void;
  parkingOccupancy: Record<string, number>;
  parkedCars: ParkedCarsSnapshot | null;
  diagnosticsOpen: boolean;
  rejectedEdit: Diagnostic[];
  busy: boolean;
  /** Traffic cells, Track 4: busy with an edit whose patch and compile run in a worker; the map
   * keeps drawing the session as it is until the edit ends. */
  editInWorker: boolean;
  error: string | null;
  select: (selection: MapPick | null) => void;
  toggleDiagnostics: () => void;
  reportError: (error: unknown) => void;
  open: (source?: File | string) => Promise<void>;
  /** TASK-464 (decision 5): the answer of the replace question while it is on screen. */
  replaceQuestion: ((replace: boolean) => void) | null;
  /** Every path that replaces the session asks first: true at once while the undo stack is
   *  empty, else the user's answer. */
  confirmReplace: () => Promise<boolean>;
  loadProject: (project: Project) => Promise<void>;
  /** TASK-548: opens `project` in place of the open one, for the Building lab: no loading screen
   *  and no 2D map in between; the map keeps its camera and shows the city before until the new
   *  one is drawn. Resolves once the new session is set. */
  replaceProject: (project: Project) => Promise<void>;
  save: () => Promise<void>;
  exportData: (format: ExportFormat) => Promise<void>;
  /** `wait`: run once the store's action under way has ended, not dropped while it runs (the 3D
   * switch's heap guard, TASK-523). */
  control: (command: RunCommand, steps?: number, wait?: boolean) => Promise<void>;
  commit: (command: Command) => Promise<void>;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  setSpeed: (speed: number) => Promise<void>;
  regenerateDemand: (seed: number) => Promise<void>;
  /** TASK-113: change the mode choice's parameters (restart to apply). */
  setModeChoice: (change: Partial<ModeChoiceConfig>) => Promise<void>;
  /** TASK-111: replace the scenario's test pedestrians (undoable; restart to apply). */
  setTestWalkers: (walkers: TestWalkers) => Promise<void>;
  /** TASK-523 (sim speed): change the scenario's simulation parameters (restart to apply). */
  setSimParams: (change: Partial<Scenario['simParams']>) => Promise<void>;
}

/** What a session opens: the open worker's requests (TASK-529), or (TASK-523) a sharded place read
 * on the page, its tiles as they are asked for, and opened there. */
type SessionRequest =
  | OpenRequest
  | {
      kind: 'page';
      /** Traffic cells, phase 4: `later` gets the reading of the tiles where the place has a base
       * member (`openProject`). */
      read: (later?: (tiles: () => Promise<void>) => void) => Promise<Project>;
      airportDay?: boolean;
      /** Traffic cells, phase 4: the place's cell plan, by which it compiles when the plan was
       * made for the `city.json` the read gave (`cityHash`). */
      cells?: CellArchiveReader & { cityHash: () => string | undefined };
      /** Traffic cells, phase 4: a place with a walk detail (`openingDetail`), told before it is
       * read: in 3D it opens with no 2D map, and its stages are known from the start. */
      large?: boolean;
      /** Traffic cells, phase 3: `?cells` and `?at` (`openingSwitches`). */
      switches?: OpeningSwitches;
    };

/** TASK-523 (Phase E): the last calls of `setSimFocus` and what came of each, for the bench
 * (`window.cityflows.focusTrace`). */
export interface FocusTraceEntry {
  atMs: number;
  view: Bounds;
  outcome: 'no detail or run' | 'unchanged' | 'sent';
  bounds?: Bounds;
}
export const focusTrace: FocusTraceEntry[] = [];
function traceFocus(entry: FocusTraceEntry) {
  focusTrace.push(entry);
  if (focusTrace.length > 20) focusTrace.shift();
}

/** TASK-529: a city opens in 3D on a computer and in 2D on a phone or tablet, told by a coarse
 *  primary pointer (touch) or the phone layout's width (600 px or less). The test build, whose
 *  specs were written for it, opens in 2D. */
function initialView(): AppState['viewMode'] {
  if (import.meta.env.MODE === 'test' || typeof matchMedia === 'undefined') return '2d';
  // Traffic cells: `?debug=cellsmap` opens on the flat cells map.
  if (
    featureEnabled('debug') &&
    typeof location !== 'undefined' &&
    debugOverlaysFromUrl(location.search).includes('cellsMap')
  )
    return '2d';
  return matchMedia('(pointer: coarse), (max-width: 600px)').matches ? '2d' : '3d';
}

/** TASK-710: the vehicle the camera follows: the follow while its vehicle is selected. */
export const followedOf = (state: Pick<AppState, 'follow' | 'selection'>) =>
  state.follow && sameFollow(state.follow, state.selection) ? state.follow : null;

export const useAppStore = create<AppState>((set, get, store) => {
  const signalEpochs = new Map<string, number>();
  let comparisonWorker: EngineClient | null = null;
  function cancelComparison() {
    comparisonWorker?.terminate();
    comparisonWorker = null;
    set({ comparisonProgress: null });
  }
  /** Resolves once no action is under way. */
  function idle() {
    return new Promise<void>((resolve) => {
      const stop = store.subscribe(({ busy }) => {
        if (busy) return;
        stop();
        resolve();
      });
    });
  }
  /** Runs `action` as the store's one action at a time: dropped while another runs, or with
   * `wait` run after it (and after any others waiting first). */
  async function perform(action: () => Promise<void>, wait = false) {
    while (get().busy) {
      if (!wait) return;
      await idle();
    }
    set({ busy: true, error: null });
    try {
      await action();
    } catch (error) {
      get().reportError(error);
    } finally {
      set({ busy: false });
    }
  }

  function onEvent(engine: EngineClient, event: HostEvent) {
    if (event.type === 'headlessProgress' || event.type === 'warmProgress') return;
    const { session, run } = get();
    if (session?.engine !== engine || !run) return;
    if (event.type === 'tick') {
      const { timeS, counts, achievedMultiplier } = event;
      set({ run: { ...run, timeS, counts, achieved: achievedMultiplier } });
    } else if (event.type === 'finished') {
      set({ run: { ...run, status: 'finished', timeS: event.timeS, achieved: 0 } });
    } else {
      set({ run: { ...run, status: 'paused', achieved: 0 }, error: event.message });
    }
  }

  /** The edit stacks after a commit, undo or redo succeeded. */
  function stacks(session: Session, mode: 'commit' | 'undo' | 'redo', entry: EditEntry) {
    const { undoStack, redoStack } = session;
    if (mode === 'commit') return { undoStack: [...undoStack, entry], redoStack: [] };
    if (mode === 'undo')
      return { undoStack: undoStack.slice(0, -1), redoStack: [...redoStack, entry] };
    return { undoStack: [...undoStack, entry], redoStack: redoStack.slice(0, -1) };
  }
  const cityEdit: EditEntry = { kind: 'city' };

  /** An edit asked for while another action runs waits for it, in the order asked: an edit takes a
   * while where it runs in a worker, and the next one must not be lost. One whose city is gone
   * by then goes with it. */
  function queued(action: () => Promise<void>) {
    const editor = get().session?.editor;
    return perform(async () => {
      if (editor && get().session?.editor === editor) await action();
    }, true);
  }

  async function edit(
    apply: (
      editor: Editor,
      work: EditorWork | undefined,
    ) => CommitResult | null | Promise<CommitResult | null>,
    displayOnly = false,
    mode: 'commit' | 'undo' | 'redo' = 'commit',
  ) {
    const started = get();
    if (!started.session || !started.run || (get().viewMode === '3d' && !displayOnly)) return;
    const { editor } = started.session;
    const before = editor.history.at(-1);
    const editStarted = performance.now();
    // Traffic cells, Track 4: in a large place the patch and the compile run in a worker; the
    // page answers meanwhile (the run plays on, one edit at a time: `perform`).
    const work = started.session.editWorker?.work;
    if (work) set({ editInWorker: true });
    let result: CommitResult | null;
    try {
      result = await Promise.resolve(apply(editor, work)).finally(
        () => work && set({ editInWorker: false }),
      );
    } catch (error) {
      // A city opened meanwhile closed the worker: the edit went with its session.
      if (get().session?.editor !== editor) return;
      throw error;
    }
    performance.measure('cityflows:edit-apply', { start: editStarted, end: performance.now() });
    // The session the edit ends in: another city opened meanwhile drops it.
    const { session, run, selection } = get();
    if (!result || !session || !run || session.editor !== editor) return;
    const { engine, project } = session;
    const entry = mode === 'undo' ? before : editor.history.at(-1);
    if (!result.ok) {
      set({ rejectedEdit: result.diagnostics });
      return;
    }
    const { city, compiled, diagnostics } = result;
    if (compiled === session.compiled) {
      set({
        session: {
          ...session,
          ...stacks(session, mode, cityEdit),
          project: { ...project, city, history: editor.history },
        },
      });
      return;
    }
    cancelComparison();
    set({ comparison: null });
    const stale =
      run.stale ||
      session.populationKey !== demandKey(city) ||
      scheduleKey(project.city) !== scheduleKey(city) ||
      airportChanged(project.city, city) ||
      // TASK-453: new lines wait for a restart, as does taking them back.
      entry?.label === 'setTransit';
    set({
      session: {
        ...session,
        ...stacks(session, mode, cityEdit),
        project: { ...project, city, history: editor.history },
        compiled,
        diagnostics: compiled.rail
          ? [...diagnostics, ...railPlatformWarnings(compiled.rail)]
          : diagnostics,
      },
      run: stale ? { ...run, status: 'paused', achieved: 0, stale: true, patch: undefined } : run,
      selection: selectionAfterEdit(selection, session.compiled, compiled),
      selectedRoads: [
        ...new Set(
          get().selectedRoads.flatMap((id) => {
            if (city.roads[id]) return [id];
            const group = project.city.roads[id]?.streetGroupId;
            const survivor = group && compiled.roads.find((road) => road.streetGroupId === group);
            return survivor ? [survivor.id] : [];
          }),
        ),
      ],
      rejectedEdit: [],
    });
    if (!stale) {
      try {
        const patch = await (session.editWorker?.patchEngine(compiled) ?? engine.patch(compiled));
        const loadedCompiled = patchSignals(session.compiled, compiled, patch.timeS, signalEpochs);
        const { timeS, trips: counts } = await engine.metrics();
        const signalTiming = await engine.signalTiming();
        set(({ session, run, selection }) => ({
          session: { ...session!, loadedCompiled, signalTiming },
          run: { ...run!, cityVersion: patch.version, timeS, counts, patch },
          vehicle: null,
          walker: null,
          person: null,
          selection:
            selection?.kind === 'vehicle' || selection?.kind === 'walker'
              ? { ...selection }
              : selection,
        }));
        return;
      } catch (error) {
        set(({ run }) => ({
          run: { ...run!, stale: true, status: 'paused', achieved: 0, patch: undefined },
        }));
        await engine.pause();
        throw error;
      }
    }
    if (run.status === 'playing') {
      await engine.pause();
      const { timeS, trips: counts } = await engine.metrics();
      set(({ run }) => ({ run: { ...run!, status: 'paused', timeS, counts, achieved: 0 } }));
    }
  }

  /** TASK-111: test pedestrians are a scenario input like the demand seed: the run waits for a
   * restart. Undo restores `before`; commit and redo apply `after`. */
  async function changeWalkers(
    entry: Extract<EditEntry, { kind: 'walkers' }>,
    mode: 'commit' | 'undo' | 'redo',
  ) {
    const { session, run } = get();
    if (!session || !run) return;
    const { project, engine } = session;
    const walkers = mode === 'undo' ? entry.before : entry.after;
    const scenario: Scenario = { ...project.scenarios[0]!, walkers };
    if (!walkers.length) delete scenario.walkers;
    await engine.pause();
    const { timeS, trips: counts } = await engine.metrics();
    set({
      session: {
        ...session,
        ...stacks(session, mode, entry),
        project: { ...project, scenarios: [scenario, ...project.scenarios.slice(1)] },
      },
      run: { ...run, status: 'paused', stale: true, achieved: 0, timeS, counts },
    });
  }

  let previewDrawn: (() => void) | undefined;
  let movingDetail = false;
  /** TASK-523 (plan Task 8): the simulation focus last sent, and to which engine. */
  let simFocus: { engine: EngineClient; bounds: Bounds } | null = null;
  /** TASK-523: how far the view's centre goes from the walk detail's middle before it moves. */
  const DETAIL_MOVE_M = 1500;
  /** TASK-523: the milliseconds a frame the moved walk detail's compile takes. */
  const DETAIL_STEP_MS = 8;
  /** TASK-529: the stages of `opening`, timed (also as `cityflows:open:<stage>` measures). */
  function updateStage(id: StageId, change: StageState) {
    const { opening } = get();
    if (!opening) return;
    const stages = { ...opening.stages, [id]: { ...opening.stages[id], ...change } };
    set({ opening: { ...opening, stages } });
  }
  function startStage(id: StageId) {
    if (get().opening?.stages[id]?.startMs === undefined)
      updateStage(id, { startMs: performance.now() });
  }
  function endStage(id: StageId) {
    const stage = get().opening?.stages[id];
    if (stage?.startMs === undefined || stage.endMs !== undefined) return;
    const end = performance.now();
    performance.measure(`cityflows:open:${id}`, { start: stage.startMs, end });
    updateStage(id, { endMs: end });
  }
  /** Whether an open that succeeded starts playing (bundled cities, outside the test build). */
  let autoplay = false;
  let retry: (() => Promise<void>) | undefined;
  /** Whether the session of `opening` is set: its traffic is ready. */
  let loaded = false;
  /** Ends `opening` once its traffic is ready and its view drawn (the map in 2D, the 3D view in
   *  3D), or at once (`now`: the viewer watches in 2D). */
  function finishOpening(now = false) {
    const { opening, viewMode } = get();
    if (!opening || opening.failed || !loaded) return;
    const drawn = opening.stages[viewMode === '3d' ? 'view3d' : 'map']?.endMs !== undefined;
    if (!now && !drawn) return;
    performance.mark('cityflows:opened');
    set({ opening: null });
    if (autoplay && get().run?.status === 'paused') void get().control('play');
    autoplay = false;
  }

  async function loadSession(request: SessionRequest, transfer?: Transferable[], quiet = false) {
    // The engine's worker loads its code while the city compiles (TASK-198).
    const engine = createEngineClient(
      new Worker(new URL('../host/worker.ts', import.meta.url), { type: 'module' }),
    );
    let current: StageId = get().opening?.download ? 'download' : 'roads';
    startStage(current);
    let walkWorker: ReturnType<typeof startWalkWorker> | undefined;
    try {
      // TASK-529: the open worker parses and compiles the city, its walk graph and its trips; the
      // page draws the city (2D) while the walk graph and the trips are worked out. TASK-523: a
      // large place (a sharded archive, or a project wider than the walk detail) opens on the page
      // instead, compiling its walk graph by detail round its middle (`openingDetail`): the walk
      // detail moves with the view later, which needs the compile's signal programs on the page.
      let editor: Editor | undefined;
      let project: (Project & { population: Person[] }) | undefined;
      let diagnostics: Diagnostic[] = [];
      let trips: TripRequest[] = [];
      const moveTo = (stage: StageId) => {
        if (stage === current) return;
        endStage(current);
        current = stage;
        startStage(current);
      };
      /** Sets the opening's name, airport and day once the city is compiled. */
      const opened = (compiled: CompiledCity) => {
        const scenario = project!.scenarios[0]!;
        const opening = get().opening;
        if (opening)
          set({
            opening: {
              ...opening,
              ...(request.kind === 'bytes' && { name: project!.city.name }),
              airport: Boolean(compiled.airside),
              fact: dayFact(scenario.startS, scenario.endS, 0),
            },
          });
      };
      // Traffic cells, phase 4: a place's cell plan downloads beside its core.
      if (request.kind === 'page') request.cells?.prefetch();
      // Traffic cells, phase 4: a place whose archive has a base member opens with it, and its
      // tiles (buildings, land cover, the roadside car parks' exclusions) are read while its roads
      // compile; the city is drawn once they are in. A place compiled by cell reads them once its
      // workers run: their scripts came after the 121 tiles' requests on a slow network (10 Mbit/s:
      // the cells 17.5 s, not 5).
      let tiles: Promise<void> | undefined;
      let readTiles = () => {};
      const onPage =
        request.kind === 'page'
          ? await request.read((join) => {
              readTiles = () => {
                readTiles = () => {};
                const started = performance.now();
                tiles = join()
                  .then(() =>
                    performance.measure('cityflows:load-tiles', {
                      start: started,
                      end: performance.now(),
                    }),
                  )
                  .then(() => {});
                // Its failure surfaces where it is awaited.
                tiles.catch(() => {});
              };
              if (!request.cells) readTiles();
            })
          : request.kind === 'project' &&
              openingDetail(Object.values(request.project.city.nodes).map(({ pos }) => pos))
            ? request.project
            : undefined;
      if (onPage) {
        const source = request.airportDay ? withAirportDay(onPage) : onPage;
        moveTo('roads');
        // The editor exposes the compiled city but does not retain the initial diagnostics. The
        // pedestrian graph compiles once the city is on screen (TASK-198).
        let compileWalk = () => {};
        const detail = openingDetail(Object.values(source.city.nodes).map(({ pos }) => pos));
        // Traffic cells, Track 4: a large place's walk graph compiles in a worker (below).
        if (detail && typeof Worker !== 'undefined') walkWorker = startWalkWorker();
        const compileStarted = performance.now();
        const deferWalk = (finish: () => void) => (compileWalk = finish);
        // Traffic cells, phase 4: a place with a cell plan compiles a cell at a time, a task each.
        const byCells =
          request.kind === 'page' && request.cells
            ? await compileByCellPlan(
                source.city,
                request.cells,
                request.cells.cityHash(),
                detail ? { detail } : {},
                deferWalk,
                (done, total) =>
                  updateStage('roads', { detail: `${done} of ${total} cells`, done, total }),
                () => readTiles(),
              )
            : undefined;
        readTiles();
        const { city, validation } = byCells
          ? { city: source.city, validation: byCells }
          : compileOpened(source.city, deferWalk, detail && { detail });
        if (!validation.ok) {
          throw new Error(validation.diagnostics.map(({ message }) => message).join('\n'));
        }
        diagnostics = validation.diagnostics;
        editor = createEditor(city, validation);
        performance.measure('cityflows:load-compile', {
          start: compileStarted,
          end: performance.now(),
        });
        const scenario = source.scenarios[0]!;
        const populationStarted = performance.now();
        const population = source.population ?? generatePopulation(editor.city, scenario.demand);
        performance.measure('cityflows:load-population', {
          start: populationStarted,
          end: performance.now(),
        });
        project = { ...source, city: editor.city, population };
        opened(editor.compiled);
        // Draw the city before the trips and the engine: the map shows it while they load.
        // Traffic cells, phase 4: a large place opening in 3D draws none (the region's took 42 s
        // of its 89 s); its map is built when 2D is asked for (`MapView`).
        const unmapped = get().viewMode === '3d' && !!detail;
        // Traffic cells, phase 4: only the views read the tiles (the walk graph, the trips and the
        // engine read none of what they bring), so an open in 3D goes on without them; its views
        // are built once they are in, and its session waits for them (below).
        let tilesPending = false;
        if (tiles && unmapped) {
          const shown = editor;
          tilesPending = true;
          void tiles.then(
            () => {
              tilesPending = false;
              const { preview } = get();
              if (preview?.editor === shown) set({ preview: { ...preview, tilesPending: false } });
            },
            () => {},
          );
        } else if (tiles) {
          const waited = performance.now();
          await tiles;
          performance.measure('cityflows:load-tiles-wait', {
            start: waited,
            end: performance.now(),
          });
          tiles = undefined;
        }
        endStage('roads');
        if (!unmapped) startStage('map');
        if (!quiet)
          set({
            preview: {
              project,
              compiled: editor.compiled,
              editor,
              unmapped,
              ...(tilesPending && { tilesPending }),
            },
          });
        await new Promise<void>((resolve) => {
          // The 3D view draws no preview; a map that never draws it holds the load 2 s at most.
          if (quiet || get().viewMode !== '2d') return resolve();
          const timer = setTimeout(resolve, 2000);
          previewDrawn = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        previewDrawn = undefined;
        // Let the frame reach the screen before the walk graph, the trips and the engine.
        await new Promise((resolve) => setTimeout(resolve));
        // TASK-523: the load's stages, measured (bench/region-perf.ts reads them).
        const stage = (name: string, start: number) =>
          performance.measure(`cityflows:load-${name}`, { start, end: performance.now() });
        moveTo('walk');
        let started = performance.now();
        if (walkWorker) {
          // Traffic cells, Track 4: a large place's walk graph compiles in a worker while the page
          // schedules the trips (which read no walk graph) and the map places the trees and street
          // furniture (`MapView`); the page then adopts it, as compile's deferred step fills it.
          const walk = walkWorker.compile(
            deferredWalkSource(editor.compiled) ?? editor.city,
            editor.compiled,
          );
          stage('walk-post', started);
          const posted = get().preview;
          if (posted) set({ preview: { ...posted, walkPending: true } });
          const scheduled = performance.now();
          trips = scheduleTrips(editor.city, population, scenario, editor.compiled);
          stage('trips', scheduled);
          const waited = performance.now();
          const graph = await walk;
          stage('walk-wait', waited);
          adoptWalk(editor.compiled, graph);
          stage('walk', started);
          const { preview } = get();
          if (preview) set({ preview: { ...preview, complete: true, walkPending: false } });
          moveTo('trips');
        } else {
          compileWalk();
          stage('walk', started);
          // The walk graph is compiled: the map draws the city's details while the engine loads.
          const { preview } = get();
          if (preview) set({ preview: { ...preview, complete: true } });
          moveTo('trips');
          started = performance.now();
          trips = scheduleTrips(editor.city, population, scenario, editor.compiled);
          stage('trips', started);
        }
      } else {
        for await (const message of openInWorker(request as OpenRequest, transfer)) {
          if (message.type === 'download') {
            updateStage('download', { done: message.loaded, total: message.total || undefined });
          } else if (message.type === 'stage') {
            moveTo(message.stage);
            if (message.detail) updateStage(current, { detail: message.detail });
          } else if (message.type === 'compiled') {
            diagnostics = message.diagnostics;
            const compiled = receiveCompiled(message.compiled);
            editor = createEditor(message.project.city, { ok: true, compiled, diagnostics });
            project = { ...message.project, city: editor.city };
            opened(compiled);
            // Draw the city before the walk graph, the trips and the engine: the map shows it
            // while they load (behind the loading screen; a city opening in 3D builds its 3D view
            // after).
            endStage('roads');
            startStage('map');
            if (!quiet) set({ preview: { project, compiled: editor.compiled, editor } });
          } else if (message.type === 'walk') {
            receiveWalk(editor!.compiled, message);
            // The walk graph is compiled: the map draws the city's details while the engine loads.
            const { preview } = get();
            if (preview) set({ preview: { ...preview, complete: true } });
          } else {
            trips = message.trips;
            project = { ...project!, population: message.population };
          }
        }
      }
      // Traffic cells, phase 3: `?cells` runs a place with a walk detail on the cells.
      const switches = request.kind === 'page' ? request.switches : undefined;
      if (switches?.cells && editor!.compiled.detail) {
        const [first, ...rest] = project!.scenarios;
        project = {
          ...project!,
          scenarios: [
            {
              ...first!,
              simParams: {
                ...first!.simParams,
                farField: 'cells',
                // The demo camera: the run all coarse (note section 20).
                ...(switches.demo && {
                  cells: { ...first!.simParams.cells, allCoarse: true },
                }),
              },
            },
            ...rest,
          ],
        };
      }
      const cellsCalibration =
        project!.scenarios[0]!.simParams.farField === 'cells'
          ? await switches?.calibration?.()
          : undefined;
      const scenario = project!.scenarios[0]!;
      const { population } = project!;
      // TASK-523: the load's last stages, measured apart: posting the compiled city to the worker
      // (its structured clone, on the page) and the worker's load.
      const postStarted = performance.now();
      const loading = engine.load({
        compiled: editor!.compiled,
        trips,
        scenario,
        population,
        ...(cellsCalibration && { cellsCalibration }),
      });
      performance.measure('cityflows:load-post', { start: postStarted, end: performance.now() });
      const engineStarted = performance.now();
      await loading;
      performance.measure('cityflows:load-engine', {
        start: engineStarted,
        end: performance.now(),
      });
      // Traffic cells, phase 3: `?at` opens the run at a later time, warmed up to it with no cell
      // micro (without cells, all micro).
      if (switches?.atS !== undefined && switches.atS > scenario.startS) {
        const warmed = performance.now();
        const stop = engine.onEvent((event) => {
          if (event.type !== 'warmProgress') return;
          const minutes = Math.round(event.timeS / 60);
          const clock = `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
          updateStage(current, { detail: `running to ${clock}` });
        });
        await engine.warmUp(switches.atS).finally(stop);
        performance.measure('cityflows:load-warm-up', { start: warmed, end: performance.now() });
      }
      // Traffic cells, phase 4: the session's views read the tiles.
      if (tiles) {
        const waited = performance.now();
        await tiles;
        performance.measure('cityflows:load-tiles-wait', { start: waited, end: performance.now() });
      }
      const { timeS, trips: counts } = await engine.metrics();
      const signalTiming = await engine.signalTiming();
      engine.onEvent((event) => onEvent(engine, event));
      const flights = editor!.compiled.airside ? ((await engine.flightBoard())?.scheduled ?? 0) : 0;
      const replaced = get().session?.engine;
      get().session?.editWorker?.terminate();
      signalEpochs.clear();
      cancelComparison();
      endStage('trips');
      const opening = get().opening;
      set({
        comparison: null,
        compareOpen: false,
        ...(opening && {
          opening: {
            ...opening,
            fact: dayFact(scenario.startS, scenario.endS, flights, trips.length),
          },
        }),
      });
      set({
        session: {
          project: project!,
          undoStack: [],
          redoStack: [],
          populationKey: demandKey(project!.city),
          demandSummary: demandSummary(trips, project!.city),
          editor: editor!,
          compiled: editor!.compiled,
          loadedCompiled: editor!.compiled,
          signalTiming,
          diagnostics,
          engine,
          // Snapshot vehicle IDs are one-based indices into the loaded trip list.
          vehicleHues: Uint32Array.from(trips, ({ destinationPlaceId }) =>
            placeHue(destinationPlaceId),
          ),
          vehicleCars: trips.map(({ carId }) => carId ?? null),
          ...(quiet && { keepView: true as const }),
          ...(typeof Worker !== 'undefined' &&
            editWorkerFits() && { editWorker: startEditWorker(editor!, engine) }),
        },
        run: {
          status: 'paused',
          stale: false,
          cityVersion: editor!.city.version,
          timeS,
          counts,
          speed: 1,
          achieved: 0,
        },
        selection: null,
        parkingOccupancy: {},
        parkedCars: null,
        selectedRoads: [],
        vehicle: null,
        walker: null,
        personId: null,
        person: null,
        rejectedEdit: [],
        lineReport: null,
      });
      // Requests already sent to the replaced engine (the map, inspectors, panels, the test hook
      // reading `session.engine`) get its replies instead of a rejection (TASK-200).
      replaced?.retire();
      loaded = true;
    } catch (error) {
      engine.terminate();
      walkWorker?.terminate();
      const opening = get().opening;
      if (!opening) throw error;
      const message = error instanceof Error ? error.message : String(error);
      set({ opening: { ...opening, failed: { stage: current, message } } });
    } finally {
      set({ preview: null });
    }
  }

  /** Opens a city behind the loading screen; `name` and `note` head it. */
  async function openCity(
    request: SessionRequest,
    { name, note, id, play }: { name: string; note?: string; id?: string; play: boolean },
    transfer?: Transferable[],
  ) {
    retry = () => openCity(request, { name, note, id, play });
    loaded = false;
    // Traffic cells, phase 4: a large place opening in 3D lists no map stage, from the start.
    const large =
      request.kind === 'page'
        ? !!request.large
        : request.kind === 'project' &&
          !!openingDetail(Object.values(request.project.city.nodes).map(({ pos }) => pos));
    // TASK-529: a bundled city opens playing, except in the test build, whose specs start paused.
    autoplay = play && import.meta.env.MODE !== 'test';
    set({
      opening: {
        name,
        note,
        largeS: id ? largeCities[id] : undefined,
        view: get().viewMode,
        download: request.kind === 'url' || request.kind === 'page',
        unmapped: get().viewMode === '3d' && large,
        startMs: performance.now(),
        stages: {},
      },
      background3D: false,
      ready3D: false,
    });
    await perform(() => loadSession(request, transfer));
    finishOpening();
  }

  return {
    viewMode: initialView(),
    gpu: null,
    belowGround: false,
    buildings: true,
    setSimFocus: (view) => {
      const { session, run } = get();
      const atMs = performance.now();
      if (!session?.compiled.detail || !run) {
        traceFocus({ atMs, view, outcome: 'no detail or run' });
        return;
      }
      const current = simFocus?.engine === session.engine ? simFocus.bounds : null;
      const bounds = nextFocus(view, current);
      if (sameBounds(bounds, current)) {
        traceFocus({ atMs, view, outcome: 'unchanged', bounds });
        return;
      }
      traceFocus({ atMs, view, outcome: 'sent', bounds });
      simFocus = { engine: session.engine, bounds };
      void session.engine.setFocus(bounds).catch((error) => get().reportError(error));
    },
    moveDetail: (centre) => {
      const { session, run, busy } = get();
      const detail = session?.compiled.detail;
      if (!session || !run || !detail || busy || movingDetail) return;
      const middle = detailCentre(detail);
      if (Math.hypot(centre.x - middle.x, centre.y - middle.y) < DETAIL_MOVE_M) return;
      // A run on an edited city with retimed signals keeps its detail.
      if (!run.stale && session.loadedCompiled !== session.compiled) return;
      // Traffic cells, Track 3: unless the tiers follow the camera, the walk detail stays where
      // the run opened it, as the tiers do: its walkers meet cars at crossings, and the camera
      // never changes traffic.
      const { simParams } = session.project.scenarios[0]!;
      if (simParams.farField === 'cells' && !simParams.cells?.followCamera) return;
      movingDetail = true;
      const started = performance.now();
      // TASK-523: the new walk compiles a few milliseconds a frame; until it is done the page and
      // the worker both keep the old one. Then, in one step, the worker is sent the new walk and
      // the session takes it: snapshots asked for after that are answered behind the patch.
      const steps = session.editor.moveDetailSteps(detailAround(centre));
      // Track 4: an edit in a worker drops it, as an edit on the page does (`moveDetailSteps`).
      void inFrames(
        steps,
        DETAIL_STEP_MS,
        () => get().session?.editor !== session.editor || get().editInWorker,
      )
        .then((compiled) => {
          const now = get().session;
          const nowRun = get().run;
          if (!compiled || !now || !nowRun || now.compiled !== session.compiled) return;
          const moved = nowRun.stale ? Promise.resolve() : now.engine.patch(compiled);
          set({
            session: {
              ...now,
              compiled,
              loadedCompiled: nowRun.stale ? now.loadedCompiled : compiled,
            },
          });
          return moved.then(() => {
            performance.clearMeasures('cityflows:detail-move');
            performance.measure('cityflows:detail-move', {
              start: started,
              end: performance.now(),
            });
          });
        })
        .catch((error) => get().reportError(error))
        .finally(() => (movingDetail = false));
    },
    toggleView: () => {
      const { viewMode, selection, session, busy } = get();
      if (!session || busy) return;
      set({
        viewMode: viewMode === '2d' ? '3d' : '2d',
        tool: 'select',
        selectedRoads: [],
        selection:
          selection?.kind === 'vehicle' ||
          selection?.kind === 'walker' ||
          selection?.kind === 'track' ||
          selection?.kind === 'train' ||
          selection?.kind === 'aircraft' ||
          selection?.kind === 'stand' ||
          selection?.kind === 'taxiway' ||
          selection?.kind === 'hold' ||
          selection?.kind === 'flight-board' ||
          selection?.kind === 'platform' ||
          selection?.kind === 'busStop' ||
          selection?.kind === 'busLine' ||
          (selection?.kind === 'place' &&
            Boolean(
              get().session?.project.city.places[
                get().session!.compiled.places[selection.place]!.id
              ]?.station,
            )) ||
          selection?.kind === 'parking'
            ? selection
            : null,
        selectionPoint: null,
        vehicle: selection?.kind === 'vehicle' ? get().vehicle : null,
        walker: selection?.kind === 'walker' ? get().walker : null,
      });
    },
    toggleBelowGround: () => set(({ belowGround }) => ({ belowGround: !belowGround })),
    toggleBuildings: () => set(({ buildings }) => ({ buildings: !buildings })),
    compareOpen: false,
    comparison: null,
    comparisonProgress: null,
    toggleCompare: () => set(({ compareOpen }) => ({ compareOpen: !compareOpen })),
    cancelComparison,
    saveBaseline: () => {
      const { session, busy } = get();
      if (!session || busy) return;
      cancelComparison();
      const { editor, project } = session;
      const scenario = project.scenarios[0]!;
      const population =
        session.populationKey === demandKey(editor.city)
          ? project.population
          : generatePopulation(editor.city, scenario.demand);
      set({
        session: {
          ...session,
          project: { ...project, baseline: saveBaseline(editor.city, scenario, population) },
        },
        comparison: null,
      });
    },
    restoreBaseline: () =>
      queued(() =>
        edit((editor) => {
          const baseline = get().session?.project.baseline;
          return baseline ? restoreBaseline(editor, baseline) : null;
        }),
      ),
    runComparison: async () => {
      const session = get().session;
      const baseline = session?.project.baseline;
      if (!session || !baseline || get().busy || comparisonWorker) return;
      const worker = createEngineClient(
        new Worker(new URL('../host/worker.ts', import.meta.url), { type: 'module' }),
      );
      comparisonWorker = worker;
      set({ comparison: null, comparisonProgress: { run: 'Baseline', fraction: 0 }, error: null });
      try {
        // TASK-431: a saved baseline's connectors are fitted to their lanes as an opened city's are.
        const { city: baselineCity, validation: original } = compileOpened(baseline.city);
        if (!original.ok)
          throw new Error(original.diagnostics.map(({ message }) => message).join('\n'));
        const population = structuredClone(
          baseline.population ?? generatePopulation(baselineCity, baseline.scenario.demand),
        );
        const trips = scheduleTrips(baselineCity, population, baseline.scenario, original.compiled);
        for (const trip of trips) {
          if (
            !session.editor.city.places[trip.originPlaceId] ||
            !session.editor.city.places[trip.destinationPlaceId]
          ) {
            throw new Error(
              'Comparison needs the baseline trip places. Restore removed places or save a new baseline.',
            );
          }
        }
        let run: 'Baseline' | 'Variant' = 'Baseline';
        worker.onEvent((event) => {
          if (event.type === 'headlessProgress' && comparisonWorker === worker) {
            const duration = baseline.scenario.endS - baseline.scenario.startS;
            set({
              comparisonProgress: {
                run,
                fraction:
                  duration > 0
                    ? Math.min(1, (event.timeS - baseline.scenario.startS) / duration)
                    : 1,
              },
            });
          }
        });
        await worker.load({
          compiled: original.compiled,
          trips,
          scenario: baseline.scenario,
          population,
        });
        const baselineResult = await worker.runHeadless();
        run = 'Variant';
        set({ comparisonProgress: { run, fraction: 0 } });
        await worker.load({
          compiled: session.compiled,
          trips,
          scenario: baseline.scenario,
          population,
        });
        const variantResult = await worker.runHeadless();
        const roads = new Map(original.compiled.roads.map((road) => [road.id, road]));
        for (const road of session.compiled.roads) roads.set(road.id, road);
        if (comparisonWorker === worker)
          set({
            comparison: {
              baseline: baselineResult,
              variant: variantResult,
              reference: {
                cityVersion: session.editor.city.version,
                scenario: structuredClone(baseline.scenario),
              },
              roads: [...roads.values()].map(({ id, surface }) => ({
                id,
                surface,
                vehicles:
                  (variantResult.roadVehicleCounts[id] ?? 0) -
                  (baselineResult.roadVehicleCounts[id] ?? 0),
              })),
            },
            layers: { ...get().layers, difference: true },
          });
      } catch (error) {
        if (comparisonWorker === worker) get().reportError(error);
      } finally {
        worker.terminate();
        if (comparisonWorker === worker) {
          comparisonWorker = null;
          set({ comparisonProgress: null });
        }
      }
    },
    layers: { ...defaultLayers },
    demandOpen: false,
    toggleLayer: (layer) =>
      set(({ layers }) => ({ layers: { ...layers, [layer]: !layers[layer] } })),
    setLayers: (next) => set(({ layers }) => ({ layers: { ...layers, ...next } })),
    transitOpen: false,
    generatingLines: false,
    lineReport: null,
    toggleTransit: () => set(({ transitOpen }) => ({ transitOpen: !transitOpen })),
    generateLines: async (seed) => {
      let made: GeneratedLines | undefined;
      await perform(async () => {
        const { session } = get();
        if (!session) return;
        if (!Number.isSafeInteger(seed)) throw new Error('Seed must be a safe integer.');
        const { editor, project } = session;
        // Seconds in a large city: not on the main thread, and not in the running engine's.
        const worker = createEngineClient(
          new Worker(new URL('../host/worker.ts', import.meta.url), { type: 'module' }),
        );
        set({ generatingLines: true });
        try {
          made = await worker.generateLines({
            city: editor.city,
            compiled: editor.compiled,
            seed,
            demand: project.scenarios[0]!.demand,
          });
        } finally {
          worker.terminate();
          set({ generatingLines: false });
        }
      });
      if (!made) return;
      const { transit, nextId, hubs, dropped, reason } = made;
      if (Object.keys(transit.set).length || Object.keys(transit.remove).length) {
        const { version } = get().session!.editor.city;
        await get().commit({ kind: 'setTransit', transit, nextId });
        if (get().session!.editor.city.version === version) return;
      }
      const { session, layers } = get();
      const { lines } = session!.editor.city.transit ?? {};
      set({
        lineReport: { seed, hubs, dropped, reason, lines },
        layers: { ...layers, busLines: true },
      });
    },
    toggleDemand: () => set(({ demandOpen }) => ({ demandOpen: !demandOpen })),
    panel: null,
    togglePanel: (page) => set(({ panel }) => ({ panel: panel === page ? null : page })),
    expanded: {},
    toggleExpanded: (key) =>
      set(({ expanded }) => ({ expanded: { ...expanded, [key]: !expanded[key] } })),
    sheet: null,
    showSheet: (sheet) => set({ sheet }),
    roadOptions: { twoWay: true, lanes: 1, roadClass: 'residential', speedKph: 30 },
    placeKind: 'residential',
    placeHint: '',
    roundaboutHint: '',
    roundaboutOffer: null,
    airsideOptions: { mode: 'stand', standKind: 'remote' },
    transitOptions: { mode: 'line', thereAndBack: true, change: null, depotFor: null },
    transitDraft: [],
    transitHint: '',
    tourStep: null,
    tool: 'select',
    setTool: (tool) => {
      if (get().viewMode === '3d') return;
      set({
        tool,
        selection: null,
        selectedRoads: [],
        vehicle: null,
        walker: null,
        personId: null,
        person: null,
        selectionPoint: null,
      });
    },
    selectionPoint: null,
    sheets: {},
    sheetHeight: null,
    reportSheet: (sheet, height) =>
      set(({ sheets }) => {
        const next = { ...sheets };
        if (height === null) delete next[sheet];
        else next[sheet] = height;
        const heights = Object.values(next);
        return { sheets: next, sheetHeight: heights.length ? Math.max(...heights) : null };
      }),
    fitRequest: 0,
    fitCity: () => set(({ fitRequest }) => ({ fitRequest: fitRequest + 1 })),
    session: null,
    run: null,
    selection: null,
    follow: null,
    followChase: false,
    followNote: null,
    followSpeed: null,
    followWords: null,
    startFollow: (follow) => {
      if (!sameFollow(follow, get().selection)) get().select(follow);
      set({ follow, followNote: null, followSpeed: null, followWords: null });
    },
    stopFollow: (note) =>
      set({ follow: null, followNote: note ?? null, followSpeed: null, followWords: null }),
    setFollowChase: (followChase) => set({ followChase }),
    selectedRoads: [],
    selectRoads: (roads) => {
      const compiled = get().session?.compiled;
      const selectedRoads = [...new Set(roads)].filter((id) => compiled?.index.road.has(id));
      const road = selectedRoads.length ? compiled!.index.road.get(selectedRoads[0]!)! : undefined;
      set({
        selectedRoads,
        selection:
          road === undefined
            ? null
            : {
                kind: 'lane',
                road,
                lane: compiled!.roads[road]!.lanes[0]!,
              },
        vehicle: null,
        walker: null,
        personId: null,
        person: null,
        rejectedEdit: [],
      });
    },
    vehicle: null,
    walker: null,
    personId: null,
    person: null,
    selectPerson: (personId) => set({ personId, person: null }),
    parkingOccupancy: {},
    parkedCars: null,
    diagnosticsOpen: false,
    rejectedEdit: [],
    busy: false,
    editInWorker: false,
    preview: null,
    previewShown: () => {
      previewDrawn?.();
      endStage('map');
      finishOpening();
    },
    opening: null,
    background3D: false,
    ready3D: false,
    watchIn2D: (background = true) => {
      const { opening, viewMode, toggleView } = get();
      if (viewMode === '3d') toggleView();
      set({
        background3D: background,
        ...(opening && { opening: { ...opening, failed: undefined } }),
      });
      finishOpening(true);
    },
    retryOpen: () => void retry?.(),
    dismissOpening: () => set({ opening: null }),
    stageProgress: (stage, progress) => {
      startStage(stage);
      updateStage(stage, progress);
    },
    finishStage: (stage) => {
      endStage(stage);
      if (stage === 'view3d') {
        const { opening, viewMode, background3D } = get();
        set({ background3D: false, ready3D: background3D && viewMode === '2d' });
        if (opening?.stages.view3d) finishOpening();
      }
    },
    failStage: (stage, error) => {
      const message = error instanceof Error ? error.message : String(error);
      const { opening } = get();
      set({ background3D: false });
      if (opening) set({ opening: { ...opening, failed: { stage, message } } });
      else get().reportError(error);
    },
    beginView3D: () => {
      if (get().opening) return;
      set({
        opening: {
          name: get().session?.project.city.name ?? '',
          view: '3d',
          only3D: true,
          download: false,
          startMs: performance.now(),
          stages: {},
        },
      });
    },
    error: null,
    select: (selection) =>
      set((state) => ({
        // TASK-710: a follow moves on to another vehicle selected, and ends with anything else.
        follow: followedOf(state) && followTargetOf(selection),
        followNote: null,
        followSpeed: null,
        followWords: null,
        selection,
        selectedRoads: [],
        vehicle: null,
        walker: null,
        personId: null,
        person: null,
        rejectedEdit: [],
      })),
    toggleDiagnostics: () => set(({ diagnosticsOpen }) => ({ diagnosticsOpen: !diagnosticsOpen })),
    commit: (command) =>
      queued(() =>
        edit(
          (editor, work) => (work ? editor.applyWith(command, work) : editor.apply(command)),
          command.kind === 'setMarkingTheme',
        ),
      ),
    // What is undone or redone is the last edit once it is this one's turn.
    undo: () =>
      queued(() => {
        const last = get().session?.undoStack.at(-1);
        if (last?.kind === 'walkers') return changeWalkers(last, 'undo');
        return edit(
          (editor, work) => (work ? editor.undoWith(work) : editor.undo()),
          get().session?.editor.canUndoDisplayOnly,
          'undo',
        );
      }),
    redo: () =>
      queued(() => {
        const next = get().session?.redoStack.at(-1);
        if (next?.kind === 'walkers') return changeWalkers(next, 'redo');
        return edit(
          (editor, work) => (work ? editor.redoWith(work) : editor.redo()),
          get().session?.editor.canRedoDisplayOnly,
          'redo',
        );
      }),
    setTestWalkers: (walkers) =>
      queued(() => {
        const before = get().session?.project.scenarios[0]!.walkers ?? [];
        return changeWalkers({ kind: 'walkers', before, after: walkers }, 'commit');
      }),
    reportError: (error) => set({ error: error instanceof Error ? error.message : String(error) }),
    open: async (source = 'freiburg') => {
      if (get().busy) return;
      if (typeof source !== 'string') {
        const bytes = new Uint8Array(await source.arrayBuffer());
        const name = source.name.replace(/\.cityflows$/, '');
        return openCity({ kind: 'bytes', bytes }, { name, play: false });
      }
      const place = [...realPlaces, ...previewPlaces].find(({ id }) => id === source);
      const url = archiveUrl(source);
      let cityHash: string | undefined;
      const sharded = url
        ? undefined
        : shardedBundle(source, (manifest) => (cityHash = manifest.files['city.json']));
      const cells = sharded && cellArchive(source);
      const request: SessionRequest = url
        ? { kind: 'url', url: new URL(url, location.href).href, airportDay: true }
        : sharded
          ? {
              kind: 'page',
              read: sharded,
              airportDay: true,
              large: tiledPlace(source),
              switches: openingSwitches(source),
              ...(cells && { cells: { ...cells, cityHash: () => cityHash } }),
            }
          : { kind: 'project', project: generatedBundle(source), airportDay: true };
      const name = place?.name ?? (request.kind === 'project' ? request.project.city.name : source);
      return openCity(request, { name, note: place?.note, id: source, play: true });
    },
    replaceQuestion: null,
    confirmReplace: () => {
      if (!get().session?.undoStack.length) return Promise.resolve(true);
      return new Promise((resolve) =>
        set({
          replaceQuestion: (replace) => {
            set({ replaceQuestion: null });
            resolve(replace);
          },
        }),
      );
    },
    loadProject: (project) =>
      get().busy
        ? Promise.resolve()
        : openCity({ kind: 'project', project }, { name: project.city.name, play: false }),
    replaceProject: (project) =>
      perform(() => loadSession({ kind: 'project', project }, undefined, true)),
    save: () =>
      perform(async () => {
        const { session } = get();
        if (!session) return;
        const { project } = session;
        const bytes = await saveProject(project);
        const url = URL.createObjectURL(
          new Blob([new Uint8Array(bytes)], { type: 'application/zip' }),
        );
        const link = document.createElement('a');
        link.href = url;
        link.download = `${project.city.name.replace(/[<>:"/\\|?*]/g, '-')}.cityflows`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 0);
      }),
    regenerateDemand: (seed) =>
      perform(async () => {
        const { session, run } = get();
        if (!session || !run) return;
        if (!Number.isSafeInteger(seed)) throw new Error('Seed must be a safe integer.');
        const { project, engine } = session;
        const current = project.scenarios[0]!;
        const scenario = { ...current, seed, demand: { ...current.demand, seed } };
        const population = generatePopulation(project.city, scenario.demand);
        const trips = scheduleTrips(project.city, population, scenario, session.compiled);
        await engine.pause();
        const { timeS, trips: counts } = await engine.metrics();
        set({
          session: {
            ...session,
            project: {
              ...project,
              population,
              scenarios: [scenario, ...project.scenarios.slice(1)],
            },
            populationKey: demandKey(project.city),
            demandSummary: demandSummary(trips, project.city),
          },
          run: { ...run, status: 'paused', stale: true, achieved: 0, timeS, counts },
        });
      }),
    setModeChoice: (change) =>
      perform(async () => {
        const { session, run } = get();
        if (!session || !run) return;
        const { project, engine } = session;
        const current = project.scenarios[0]!;
        const scenario: Scenario = {
          ...current,
          demand: { ...current.demand, modeChoice: { ...current.demand.modeChoice, ...change } },
        };
        await engine.pause();
        const { timeS, trips: counts } = await engine.metrics();
        set({
          session: {
            ...session,
            project: { ...project, scenarios: [scenario, ...project.scenarios.slice(1)] },
          },
          run: { ...run, status: 'paused', stale: true, achieved: 0, timeS, counts },
        });
      }),
    setSimParams: (change) =>
      perform(async () => {
        const { session, run } = get();
        if (!session || !run) return;
        const { project, engine } = session;
        const current = project.scenarios[0]!;
        const scenario: Scenario = { ...current, simParams: { ...current.simParams, ...change } };
        await engine.pause();
        const { timeS, trips: counts } = await engine.metrics();
        set({
          session: {
            ...session,
            project: { ...project, scenarios: [scenario, ...project.scenarios.slice(1)] },
          },
          run: { ...run, status: 'paused', stale: true, achieved: 0, timeS, counts },
        });
      }),
    exportData: (format) =>
      perform(async () => {
        const { session, run } = get();
        if (!session || !run) return;
        if (format !== 'geojson' && run.stale)
          throw new Error('Restart to export the edited scenario');
        const { project, engine, loadedCompiled } = session;
        const scenario = project.scenarios[0]!;
        const provenance = {
          seed: scenario.seed,
          engineVersion: version,
          schemaVersion: project.city.schemaVersion,
          dtS: scenario.simParams.dtS ?? DEFAULT_SIM_PARAMS.dtS,
        };
        let content: string;
        if (format === 'geojson') {
          content = JSON.stringify({
            ...exportGeoJson(project.city),
            'cityflows:provenance': provenance,
          });
        } else if (format === 'trips') {
          content = exportTripsCsv(await engine.tripRecords(), provenance);
        } else if (format === 'road-metrics') {
          const stats = await engine.roadStats();
          content = exportRoadMetricsCsv(
            stats.map((stat) => {
              const road = project.city.roads[stat.id]!;
              return {
                ...stat,
                name: road.name,
                roadClass: road.roadClass,
                length: loadedCompiled.roads[loadedCompiled.index.road.get(stat.id)!]!.lengthM,
              };
            }),
            provenance,
          );
        } else {
          const records = await engine.trajectories();
          if (!records.length) throw new Error('Record trajectories before exporting');
          content = exportTrajectoriesCsv(records, provenance);
        }
        const extension = format === 'geojson' ? 'geojson' : 'csv';
        const type = format === 'geojson' ? 'application/geo+json' : 'text/csv;charset=utf-8';
        const url = URL.createObjectURL(new Blob([content], { type }));
        const link = document.createElement('a');
        link.href = url;
        link.download = `${project.city.name}-${scenario.id}-${format}.${extension}`.replace(
          /[<>:"/\\|?*]/g,
          '-',
        );
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 0);
      }),
    control: (command, steps = 1, wait = false) =>
      perform(async () => {
        const { session, run } = get();
        if (!session || !run) return;
        if (run.stale && command !== 'restart') return;
        const { engine, editor, project } = session;
        if (command === 'restart') {
          if (!run.stale) {
            await engine.restart();
            signalEpochs.clear();
            const { timeS, trips: counts } = await engine.metrics();
            const signalTiming = await engine.signalTiming();
            set({
              session: { ...session, loadedCompiled: session.compiled, signalTiming },
              run: { ...run, status: 'paused', achieved: 0, timeS, counts, patch: undefined },
              ...(['vehicle', 'walker'].includes(get().selection?.kind ?? '') && {
                selection: null,
                vehicle: null,
                walker: null,
                personId: null,
                person: null,
              }),
            });
            return;
          }
          const scenario = project.scenarios[0]!;
          const compiled = editor.compiled;
          const population =
            session.populationKey === demandKey(editor.city)
              ? project.population
              : generatePopulation(editor.city, scenario.demand);
          const trips = scheduleTrips(editor.city, population, scenario, compiled);
          await engine.load({ compiled, trips, scenario, population });
          // TASK-523: the worker forgets the camera's focus on a load; the next frame sends it.
          simFocus = null;
          signalEpochs.clear();
          const { timeS, trips: counts } = await engine.metrics();
          const signalTiming = await engine.signalTiming();
          set({
            session: {
              ...session,
              loadedCompiled: compiled,
              signalTiming,
              project: { ...project, population },
              populationKey: demandKey(editor.city),
              demandSummary: demandSummary(trips, editor.city),
              vehicleHues: Uint32Array.from(trips, ({ destinationPlaceId }) =>
                placeHue(destinationPlaceId),
              ),
              vehicleCars: trips.map(({ carId }) => carId ?? null),
            },
            run: {
              ...run,
              status: 'paused',
              stale: false,
              cityVersion: compiled.version,
              timeS,
              counts,
              achieved: 0,
              patch: undefined,
            },
            ...(['vehicle', 'walker'].includes(get().selection?.kind ?? '') && {
              selection: null,
              vehicle: null,
              walker: null,
              personId: null,
              person: null,
            }),
          });
          return;
        }
        if (command === 'play') {
          await engine.play();
          set(({ run }) =>
            run?.status === 'finished' ? {} : { run: { ...run!, status: 'playing' } },
          );
          return;
        }
        if (command === 'step') await engine.step(steps);
        else await engine.pause();
        const { timeS, trips: counts } = await engine.metrics();
        const status = get().run?.status === 'finished' ? 'finished' : 'paused';
        set({ run: { ...run, status, timeS, counts, achieved: 0 } });
      }, wait),
    setSpeed: (speed) =>
      perform(async () => {
        const { session, run } = get();
        if (!session || !run) return;
        await session.engine.setSpeed(speed);
        set(({ run }) => ({ run: { ...run!, speed } }));
      }),
  };
});

declare global {
  interface Window {
    cityflows?: Pick<EngineClient, 'metrics' | 'hash' | 'inspect' | 'step'> & {
      snapshot?: EngineClient['snapshot'];
      drawnSnapshot?: () => VehicleSnapshot | null;
      parkedCars?: () => ParkedCarsSnapshot | null;
      vehicleToScreen?: (id: number) => Vec2 | null;
      /** TASK-710: where the last frame drew the followed vehicle, in CSS pixels; null: none. */
      /** Whether the map takes a press: idle, and the city as last edited is drawn. */
      mapTakesPress?: () => boolean;
      followedToScreen?: () => Vec2 | null;
      /** TASK-301: where an aircraft is drawn in 3D, in CSS pixels. */
      aircraftToScreen?: (id: number) => Vec2 | null;
      capture3D?: () => Promise<string[]>;
      view3D?: () => { centre: Vec2; zoom: number; pitch: number; bearing: number } | null;
      setView3D?: (centre: Vec2, zoom: number, pitch?: number, bearing?: number) => void;
      /** TASK-562: the 2D map's view: `centre` in the middle of the map, at `zoom` pixels a metre
       *  (null: the zoom in force). */
      setView2D?: (centre: Vec2, zoom: number | null) => void;
      /** TASK-562: the 3D view from `eye`, `eyeHeightM` above the ground, at `target`. */
      lookFrom3D?: (eye: Vec2, eyeHeightM: number, target: Vec2, targetHeightM: number) => void;
      /** TASK-523: the 3D scene's geometry bytes and the GPU's resident counts. */
      memory3D?: () => {
        geometryMB: number;
        sceneGeometries: number;
        geometries: number;
        textures: number;
      } | null;
      worldToScreen?: (point: Vec2) => Vec2;
      selectionAnchor?: () => Vec2 | null;
      city?: () => Project['city'];
      commit?: (command: Command) => Promise<void>;
      /** TASK-510: change the visual settings, as the Visual quality panel does. */
      setVisual?: (next: Partial<VisualSettings>) => void;
      /** TASK-111: set the test pedestrians and restart the run with them. */
      setWalkers?: (walkers: TestWalkers) => Promise<void>;
      /** TASK-523 (sim speed): set simulation parameters and restart the run with them; what was
       * busy when it was called (a busy store drops a change), and the run's parameters after. */
      setSimParams?: (change: Partial<Scenario['simParams']>) => Promise<{
        busyAtCall: boolean;
        simParams: Scenario['simParams'];
        stale: boolean;
      }>;
      inspectWalker?: EngineClient['inspectWalker'];
      inspectPerson?: EngineClient['inspectPerson'];
      /** TASK-523 (Phase E): the last calls of the simulation focus (`focusTrace`). */
      focusTrace?: () => FocusTraceEntry[];
      /** Traffic cells, the demo camera (note section 20), for the browser checks: put it at a
       *  pose by hand (as its handles do), or back on its tour (null). */
      setDemoCamera?: (pose: DemoCameraPose | null) => void;
      movementId(index: number): string;
      resetTour?: () => void;
      /** TASK-461: SHA-256 of a generated plan's XML, of its imported `City`, and of the `City`
       * rounded to 0.1 mm (`roundedCityJson`). */
      generatedHashes(
        options: GeneratedCityOptions,
      ): Promise<{ xml: string; city: string; cityRounded: string }>;
      /** TASK-461: generate, import and open a city, as the dialog (TASK-464) will. */
      openGenerated(options: GeneratedCityOptions): Promise<void>;
      /** TASK-562: import OSM XML over `bbox` with its context, as the Generation lab does, and
       * open it with no residents. TASK-570: `themes`, a generated town's: the Model city draws
       * its buildings' design themes (`context.themes`), as the lab does. */
      openOsm(
        xml: string,
        bbox: [number, number, number, number],
        name: string,
        themes?: boolean,
      ): Promise<void>;
      /** TASK-562: the Model city style with these visual settings. */
      setModelStyle(fields: Partial<VisualSettings>): Promise<void>;
    };
  }
}

/** TASK-523: runs `steps` for up to `budgetMs` an animation frame (a task each, without one),
 * resolving with their result, or with undefined once `dropped()` says it is no longer wanted. */
export function inFrames<T>(
  steps: Generator<unknown, T, void>,
  budgetMs: number,
  dropped: () => boolean,
): Promise<T | undefined> {
  const frame =
    typeof requestAnimationFrame === 'function'
      ? (run: () => void) => requestAnimationFrame(run)
      : (run: () => void) => setTimeout(run, 0);
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (dropped()) return resolve(undefined);
      try {
        const start = performance.now();
        for (;;) {
          const step = steps.next();
          if (step.done) return resolve(step.value);
          if (performance.now() - start >= budgetMs) break;
        }
        frame(tick);
      } catch (error) {
        reject(error);
      }
    };
    frame(tick);
  });
}
