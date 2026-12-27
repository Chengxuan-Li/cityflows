import { create } from 'zustand';
import {
  debugFromUrl,
  debugOverlaysFromUrl,
  defaultDebug,
  parseDebug,
  type DebugOverlay,
  type DebugSettings,
} from '../render/debug-settings';
import {
  clockByDefault,
  firstVisual,
  parseVisual,
  qualityPresets,
  restyle,
  styleLooks,
  weatherPresets,
  type QualityPreset,
  type VisualSettings,
  type WeatherPreset,
} from '../render/lighting';
import { featureEnabled, tiledRegion } from './features';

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

/** TASK-595: the weather `&weather=` names in the address (a preset's name, in any case, with or
 * without hyphens: `afterRain`, `after-rain`), or null. */
export function weatherFromUrl(search: string): WeatherPreset | null {
  const name = new URLSearchParams(search).get('weather');
  if (!name) return null;
  const key = name.replace(/[-_\s]/g, '').toLowerCase();
  return weatherPresets.find((w) => w.toLowerCase() === key) ?? null;
}

/** The settings with the address's weather for this visit (stored with the viewer's next
 * change). */
function withUrlWeather(settings: VisualSettings): VisualSettings {
  if (typeof location === 'undefined') return settings;
  const weather = weatherFromUrl(location.search);
  return weather ? { ...settings, weather } : settings;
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
  visual: withUrlWeather(loadVisual(browserStorage())),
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

/** TASK-583: the settings this page lights its view by: in a tiled region the Clock until the
 * viewer picks a time of day, else the settings as they are. */
export const pageLight = (visual: VisualSettings) =>
  tiledRegion ? clockByDefault(visual) : visual;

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

/** The overlays `?debug=...` names, on for the visit (stored only with a later change). */
function withUrlOverlays(debug: DebugSettings): DebugSettings {
  if (!featureEnabled('debug') || typeof location === 'undefined') return debug;
  const named = debugOverlaysFromUrl(location.search);
  if (!named.length) return debug;
  return {
    ...debug,
    overlays: { ...debug.overlays, ...Object.fromEntries(named.map((key) => [key, true])) },
  };
}

export const useDebug = create<{
  debug: DebugSettings;
  /** `?debug` in the address: developer tools are on for this visit, the switch aside (not on a
   *  build without developer tools, TASK-527). */
  fromUrl: boolean;
  setDebug: (next: Partial<DebugSettings>) => void;
  setOverlay: (key: DebugOverlay, on: boolean) => void;
}>((set, get) => ({
  debug: withUrlOverlays(loadDebug(browserStorage())),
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
}));

/** Whether developer tools are on: the Visual quality switch, or `?debug`; never on a build without
 *  them (TASK-527), whatever a preview visit stored. */
export const developerTools = () =>
  featureEnabled('debug') &&
  (useVisual.getState().visual.developerTools || useDebug.getState().fromUrl);
