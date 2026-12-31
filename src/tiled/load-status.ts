import type { TiledStats } from './view';

/**
 * TASK-732: the tiled page's loading status, docked in the map's bottom-left corner (app.tsx
 * `LoadStatus`), from the page's own stats. The stages follow the page's request order (release.ts
 * `layerClass`, TASK-726): in the 3D view the buildings (with the heights, and what a coarse tile
 * waits for before it gives way to them), the streets, the ground and water (the other near layers,
 * the far and ground-grid ones); in the 2D map its streets; then the traffic (the core, the map
 * tiles round the camera, the worker's first snapshot). Done once the view is complete (TASK-726
 * `stats().view`) and the cars run (the clock's first time), or the view alone for a release
 * without traffic.
 *
 * The fraction counts the view's tiles shown, a tile whose bytes are in as half, and is held: it
 * never goes back (a tile wanted later, the camera moved, waits under the fraction shown).
 */

export type LoadStage = 'buildings' | 'streets' | 'ground' | 'traffic' | 'done';

export interface LoadStatus {
  stage: LoadStage;
  /** 0 to 1, never less than the last. */
  fraction: number;
  /** Nothing new (no tile, file or snapshot) for `STALL_MS`, not done. */
  stalled: boolean;
  /** An error in the stats, not done. */
  failed: boolean;
  /** The status is over: done a moment ago (`GONE_MS`). */
  gone: boolean;
  /** When the stats last changed, and when the load was done, ms (the caller's clock). */
  changedMs: number;
  doneMs: number | null;
  /** The stats' progress last seen (`signature`). */
  seen: string;
}

/** How long the stats may stand still before the status says the load stalled, ms. */
export const STALL_MS = 20_000;
/** How long "Done" shows before the status goes (app.css fades it out before), ms. */
export const GONE_MS = 2000;

/** The view's share of the bar where the traffic follows it. */
const VIEW_SHARE = 0.8;
/** The stages by the queue's classes (release.ts `layerClass`): 0 the heights, 1 the buildings,
 * 2 the streets, 3 the near layers, 4 the far and ground-grid ones, 5 the coarse stand-ins. */
const CLASS_STAGE: LoadStage[] = [
  'buildings',
  'buildings',
  'streets',
  'ground',
  'ground',
  'buildings',
];
const ORDER: LoadStage[] = ['buildings', 'streets', 'ground'];

/** The view's own progress: its stage (null once complete) and fraction. */
function viewProgress(s: TiledStats): { stage: LoadStage | null; fraction: number } {
  if (s.mode === '2d') {
    // A release without traffic has no map tiles: its 2D view is free at once.
    if (s.traffic === false) return { stage: null, fraction: 1 };
    const { wanted, wantedIn } = s.map;
    const fraction = wanted ? wantedIn / wanted : 0;
    return { stage: wanted && wantedIn === wanted ? null : 'streets', fraction };
  }
  const v = s.view3d?.view;
  if (!v?.tiles) return { stage: 'buildings', fraction: 0 };
  const { tiles, pending, arrived } = v.classes;
  let done = 0;
  let stage: LoadStage | null = null;
  for (let c = 0; c < tiles.length; c++) {
    done += tiles[c]! - pending[c]! + arrived[c]! / 2;
    const at = CLASS_STAGE[c]!;
    if (pending[c]! > 0 && (stage === null || ORDER.indexOf(at) < ORDER.indexOf(stage))) stage = at;
  }
  // A pack in view not open yet holds tiles the view does not know of yet.
  if (stage === null && v.packs > 0) stage = 'buildings';
  return { stage, fraction: done / v.tiles };
}

/** What moves while the page loads: a tile shown or in, a pack opened, a file or snapshot. */
function signature(s: TiledStats) {
  const v = s.view3d;
  return [
    v?.view.pending,
    v?.view.packs,
    v?.view.classes.arrived.join(),
    v?.joins.tiles,
    v?.decode.tiles,
    s.map.loaded,
    s.cells.loaded,
    s.day?.fetched,
    s.traffic,
    !!s.core,
    s.timeS !== null,
  ].join('|');
}

/** The status at `nowMs` from the stats and the status before (null at the start). */
export function loadStatus(s: TiledStats, was: LoadStatus | null, nowMs: number): LoadStatus {
  if (was?.doneMs != null)
    return was.gone || nowMs - was.doneMs < GONE_MS ? was : { ...was, gone: true };
  const view = viewProgress(s);
  const traffic = s.traffic !== false;
  const carsIn = !traffic || s.timeS !== null;
  let fraction = view.fraction;
  if (traffic) {
    // The traffic's own files: the core (most of what it waits for) and the map tiles in view.
    const map = s.map.wanted ? s.map.wantedIn / s.map.wanted : 0;
    const share = (s.core ? 0.6 : 0) + 0.4 * map;
    fraction = s.mode === '2d' ? 0.6 * fraction + 0.4 * share : VIEW_SHARE * fraction + 0.2 * share;
  }
  const done = view.stage === null && carsIn;
  const stage: LoadStage = done ? 'done' : (view.stage ?? 'traffic');
  const seen = signature(s);
  const changedMs = was && was.seen === seen ? was.changedMs : nowMs;
  return {
    stage,
    fraction: done ? 1 : Math.max(was?.fraction ?? 0, Math.min(fraction, 0.99)),
    stalled: !done && nowMs - changedMs >= STALL_MS,
    failed: !done && !!s.error,
    gone: false,
    changedMs,
    doneMs: done ? nowMs : null,
    seen,
  };
}

/** The status in words: the stage, or what went wrong. */
export function loadWords(status: LoadStatus): string {
  if (status.failed) return 'Loading failed';
  if (status.stalled) return `Loading stalled: nothing new for ${STALL_MS / 1000} s`;
  return status.stage === 'done'
    ? 'Done'
    : `Loading ${status.stage === 'ground' ? 'ground and water' : status.stage}`;
}
