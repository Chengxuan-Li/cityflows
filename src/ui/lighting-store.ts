import { create } from 'zustand';
import {
  debugFromUrl,
  defaultDebug,
  parseDebug,
  type DebugOverlay,
  type DebugSettings,
  type LidarSettings,
} from '../render/debug-settings';
import {
  firstVisual,
  parseVisual,
  qualityPresets,
  restyle,
  styleLooks,
  type QualityPreset,
  type VisualSettings,
} from '../render/lighting';
import type { LidarCloud, LidarStats } from '../render3d/lidar-points';
import type { City } from '../schema';
import { featureEnabled } from './features';

/** TASK-163, TASK-341: the scene lighting and render quality are a per-viewer view preference,
 * kept apart from the project. Lighting stored before TASK-341 under its own key migrates. */
export const visualKey = 'cityflows.visual';
export const lightingKey = 'cityflows.lighting';
type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>;
/** TASK-538: stored settings carry the version they were saved at; settings without one were saved
 * before it. tests/e2e/standard-look.ts writes it by hand. */
export const visualVersion = 2;

/** TASK-538 (owner 2026-12-14): settings saved before presets stayed within a style move to the
 * model city once, with its look (a viewer already in it keeps theirs) and the reflected scene of
 * their preset: on with reflective water, which is Balanced and up in every preset, off with flat
 * water (Low). Quality, light, time, date, place and weather stay the viewer's. */
export function toModelCity(settings: VisualSettings): VisualSettings {
  return {
    ...settings,
    ...(settings.style === 'model' ? {} : styleLooks.model),
    style: 'model',
    waterScene: settings.water === 'reflective',
  };
}

/** Owner 2026-12-18: the cloud layer is on from Balanced up. Settings saved before (version 1 or
 * none) take it once where their preset has the effects (reflective water: Balanced and up); Low
 * stays without, and a later choice to turn it off stays. */
export function withClouds(settings: VisualSettings): VisualSettings {
  return { ...settings, clouds: settings.clouds || settings.water === 'reflective' };
}

// Storage can be missing or throw (private windows, blocked site data): the settings then start
// at their defaults and last for this visit only.
export function loadVisual(storage: Storage | undefined): VisualSettings {
  try {
    const raw = storage?.getItem(visualKey) ?? storage?.getItem(lightingKey);
    if (!raw) return firstVisual;
    const stored: unknown = JSON.parse(raw);
    const settings = parseVisual(stored);
    const version = Number((stored as { version?: unknown } | null)?.version) || 0;
    if (version >= visualVersion) return settings;
    // Saved at once, so each move happens once and a later choice of Standard, or of no clouds,
    // stays.
    const moved = withClouds(version < 1 ? toModelCity(settings) : settings);
    saveVisual(storage, moved);
    return moved;
  } catch {
    return firstVisual;
  }
}

export function saveVisual(storage: Storage | undefined, settings: VisualSettings) {
  try {
    storage?.setItem(visualKey, JSON.stringify({ ...settings, version: visualVersion }));
  } catch {
    return;
  }
}

function browserStorage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

/** TASK-531: the quality preset the viewer chose last, so a changed setting reads as that preset,
 *  modified. A per-viewer preference beside the settings. */
export const qualityKey = 'cityflows.quality';

function loadQuality(storage: Storage | undefined): QualityPreset | null {
  try {
    const value = storage?.getItem(qualityKey);
    return value && value in qualityPresets ? (value as QualityPreset) : null;
  } catch {
    return null;
  }
}

export const useVisual = create<{
  visual: VisualSettings;
  /** An offline (category 4) value was confirmed in this session; not stored. */
  offlineConfirmed: boolean;
  setVisual: (next: Partial<VisualSettings>) => void;
  quality: QualityPreset | null;
  setQuality: (preset: QualityPreset) => void;
}>((set, get) => ({
  visual: loadVisual(browserStorage()),
  offlineConfirmed: false,
  quality: loadQuality(browserStorage()),
  setQuality: (quality) => {
    try {
      browserStorage()?.setItem(qualityKey, quality);
    } catch {
      // Storage blocked: the choice lasts for this visit.
    }
    set({ quality });
  },
  setVisual: (next) => {
    // A new style brings its look and the viewer's quality preset for it (TASK-538); what the same
    // change sets itself wins.
    const current = get().visual;
    const base =
      next.style && next.style !== current.style
        ? restyle(current, next.style, get().quality)
        : current;
    const visual = parseVisual({ ...base, ...next });
    saveVisual(browserStorage(), visual);
    set({ visual });
  },
}));

/** TASK-400: the debug views' choices, a per-viewer preference like the visual settings. */
export const debugKey = 'cityflows.debug';

export function loadDebug(storage: Storage | undefined): DebugSettings {
  try {
    const raw = storage?.getItem(debugKey);
    return raw ? parseDebug(JSON.parse(raw)) : defaultDebug;
  } catch {
    return defaultDebug;
  }
}

export const useDebug = create<{
  debug: DebugSettings;
  /** `?debug` in the address: developer tools are on for this visit, the switch aside (not on a
   *  build without developer tools, TASK-527). */
  fromUrl: boolean;
  setDebug: (next: Partial<DebugSettings>) => void;
  setOverlay: (key: DebugOverlay, on: boolean) => void;
  setLidar: (next: Partial<LidarSettings>) => void;
}>((set, get) => ({
  debug: loadDebug(browserStorage()),
  fromUrl:
    featureEnabled('debug') && typeof location !== 'undefined' && debugFromUrl(location.search),
  setDebug: (next) => {
    const debug = parseDebug({ ...get().debug, ...next });
    try {
      browserStorage()?.setItem(debugKey, JSON.stringify(debug));
    } catch {
      // Storage blocked: the choice lasts for this visit.
    }
    set({ debug });
  },
  setOverlay: (key, on) => get().setDebug({ overlays: { ...get().debug.overlays, [key]: on } }),
  setLidar: (next) => get().setDebug({ lidar: { ...get().debug.lidar, ...next } }),
}));

/** TASK-585: the survey opened in the LiDAR view, for this visit only (never saved), and what the
 * view last drew. */
export const useLidar = create<{
  cloud: LidarCloud | null;
  /** TASK-591: the surveys open, read again with the classes "Open classes" adds. */
  files: readonly File[];
  /** What the reader is doing, while it reads. */
  loading: string | null;
  error: string | null;
  stats: (LidarStats & { frameMs: number; fps: number }) | null;
  /** TASK-588: the 3D canvas shows the points alone, before its city is drawn: shown over the
   * map an opening shows meanwhile. */
  alone: boolean;
}>(() => ({ cloud: null, files: [], loading: null, error: null, stats: null, alone: false }));

/** TASK-585: reads LAS files in a worker, placed in the open city's frame; the Debug section's file
 * input and (TASK-589) the LiDAR link open them. TASK-591: each survey's class sidecars
 * (`<name>.classes.bin` and `.json`) among `files` come with it, coloured by "Our classes" for the
 * visit; TASK-592: and its crown ids (`<name>.crowns.bin`) where the `.json` declares them. */
export async function openLidar(files: readonly File[], city: City | undefined) {
  if (!city || !files.length) return;
  useLidar.setState({ loading: 'Reading', error: null });
  try {
    const { pairSidecars, parseSidecar, mergeTables, declaredCrowns } =
      await import('../importers/lidar/sidecar');
    const { las, classes } = pairSidecars(files);
    if (!las.length) throw new Error('Choose the surveys (.las) with their class files');
    const sidecars =
      classes &&
      (await Promise.all(
        classes.map(async ({ table, points, crowns }) => {
          const sidecar = parseSidecar(await table.text(), table.name);
          return {
            points,
            sidecar,
            file: table.name,
            crowns: declaredCrowns(sidecar, crowns, table.name),
          };
        }),
      ));
    const { loadLidar } = await import('../render3d/lidar-points');
    const cloud = await loadLidar(
      las,
      city,
      (loading) => useLidar.setState({ loading }),
      sidecars ? { classes: sidecars, table: mergeTables(sidecars) } : undefined,
    );
    if (!cloud.count) throw new Error('No point of these files lies in the city');
    if (cloud.cls) {
      const { debug } = useDebug.getState();
      useDebug.setState({ debug: { ...debug, lidar: { ...debug.lidar, colour: 'ours' } } });
    }
    useLidar.setState({ cloud, files: las, loading: null });
  } catch (error) {
    useLidar.setState({
      loading: null,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** Whether developer tools are on: the Visual quality switch, or `?debug`; never on a build without
 *  them (TASK-527), whatever a preview visit stored. */
export const developerTools = () =>
  featureEnabled('debug') &&
  (useVisual.getState().visual.developerTools || useDebug.getState().fromUrl);
