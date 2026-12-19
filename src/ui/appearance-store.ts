import { create } from 'zustand';
import type { LonLat } from '../geo/projection';
import { sceneLight, type VisualSettings } from '../render/lighting';
import { setUiTheme, storedTheme, type UiTheme } from '../site/theme';

/** TASK-166, TASK-531: the interface's appearance, a per-viewer view preference kept apart from the
 *  project. Light or dark is the top bar's switch, shared with the front page and the docs
 *  (`citywright.ui-theme`, src/site/theme.ts); a first visit follows the system. It changes the
 *  bars and panels only, never the city. */
export interface AppearanceSettings {
  /** Advanced › Interface "Follow the city's light instead": dark while the scene lighting is
   *  Evening or Night, or the clock is past dusk, whatever the switch says. Off by default. */
  matchLighting: boolean;
}
export const appearanceKey = 'cityflows.appearance';
export const defaultAppearance: AppearanceSettings = { matchLighting: false };
type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>;

export function parseAppearance(value: unknown): AppearanceSettings {
  if (typeof value !== 'object' || value === null) return defaultAppearance;
  return { matchLighting: (value as Record<string, unknown>).matchLighting === true };
}

// Storage can be missing or throw (private windows, blocked site data): the appearance then
// follows the system and lasts for this visit only.
export function loadAppearance(storage: Storage | undefined): AppearanceSettings {
  try {
    const raw = storage?.getItem(appearanceKey);
    return raw ? parseAppearance(JSON.parse(raw)) : defaultAppearance;
  } catch {
    return defaultAppearance;
  }
}

export function saveAppearance(storage: Storage | undefined, settings: AppearanceSettings) {
  try {
    storage?.setItem(appearanceKey, JSON.stringify(settings));
  } catch {
    return;
  }
}

/** Night lighting: the street lamps are on (Evening, Night, or the clock from about the sun's
 * setting, 2° above the horizon, to its rising). Before a run starts the clock reads as day. */
export function nightLighting(
  lighting: VisualSettings,
  timeS: number | undefined,
  origin?: LonLat,
) {
  if (lighting.mode === 'clock' && timeS === undefined) return false;
  return sceneLight(lighting, timeS ?? 0, undefined, origin).artificial >= 0.5;
}

/** Whether the interface is dark: the switch's choice (or the system's, before any choice), or
 *  the city's light when the viewer asked the interface to follow it. The map never follows. */
export function resolveAppearance(
  settings: AppearanceSettings,
  theme: UiTheme | null,
  systemDark: boolean,
  lighting: VisualSettings,
  timeS: number | undefined,
  origin?: LonLat,
) {
  if (settings.matchLighting) return nightLighting(lighting, timeS, origin);
  return theme ? theme === 'dark' : systemDark;
}

function browserStorage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

const scheme =
  typeof window === 'undefined' ? undefined : window.matchMedia('(prefers-color-scheme: dark)');

export const useAppearance = create<{
  settings: AppearanceSettings;
  theme: UiTheme | null;
  systemDark: boolean;
  setAppearance: (next: Partial<AppearanceSettings>) => void;
  /** The top bar's switch: a choice made there stops following the city's light. */
  setTheme: (next: UiTheme) => void;
}>((set, get) => ({
  settings: loadAppearance(browserStorage()),
  theme: storedTheme(browserStorage()),
  systemDark: scheme?.matches ?? false,
  setAppearance: (next) => {
    const settings = parseAppearance({ ...get().settings, ...next });
    saveAppearance(browserStorage(), settings);
    set({ settings });
  },
  setTheme: (theme) => {
    setUiTheme(theme);
    if (get().settings.matchLighting) get().setAppearance({ matchLighting: false });
    set({ theme });
  },
}));
scheme?.addEventListener('change', (event) =>
  useAppearance.setState({ systemDark: event.matches }),
);
