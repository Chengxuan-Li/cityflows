import { morphologyOf, paramsOf, SIZE_RANGE } from '../../citygen/morphology/generate';
import { builtMorphologies } from '../../citygen/morphology/registry';
import {
  STYLE_TAGS,
  type BuildingRole,
  type MorphologyId,
  type Params,
  type StyleOverrides,
} from '../../citygen/morphology/types';
import { referencesOf } from './reference';

// TASK-556: the Generation lab's settings and their address, `?lab=generation&s=<base64url JSON>`
// of what differs from the defaults, read back field by field against the defaults (an address
// is untrusted).

export const LAYERS = ['streets', 'blocks', 'plots', 'footprints', 'parking', 'greenery'] as const;
export type Layer = (typeof LAYERS)[number];
export const LIGHTS = ['day', 'evening', 'night'] as const;

export interface GenSettings {
  morphology: MorphologyId;
  seed: number;
  styleSeed: number;
  sizeM: number;
  /** The morphology's parameters that differ from its defaults. */
  params: Params;
  /** Weights that differ from the morphology's style table, by role, tag and value. */
  styles: StyleOverrides;
  layers: Record<Layer, boolean>;
  light: (typeof LIGHTS)[number];
  trees: boolean;
  /** A reference area of the morphology shown in the view in place of the town (TASK-564). */
  reference: string | null;
}

export const builtIds = builtMorphologies().map((m) => m.id);

export const defaultSettings: GenSettings = {
  morphology: 'grid',
  seed: 1,
  styleSeed: 1,
  sizeM: morphologyOf('grid').sizeM,
  params: {},
  styles: {},
  layers: {
    streets: false,
    blocks: false,
    plots: true,
    footprints: false,
    parking: true,
    greenery: false,
  },
  light: 'day',
  trees: true,
  reference: null,
};

/** Settings for another morphology: its own size, defaults and styles; the rest kept. */
export function withMorphology(s: GenSettings, morphology: MorphologyId): GenSettings {
  return {
    ...s,
    morphology,
    sizeM: morphologyOf(morphology).sizeM,
    params: {},
    styles: {},
    reference: null,
  };
}

/** TASK-575: the preset the settings' parameters are, all of them as it sets them; null when
 * they are no preset's (the lab's Preset control reads "Custom"). */
export function presetOf(s: GenSettings): string | null {
  const m = morphologyOf(s.morphology);
  const params = paramsOf(m, s.params);
  const found = Object.entries(m.presets ?? {}).find(([, p]) =>
    Object.entries({ ...m.defaults, ...p }).every(([k, v]) => params[k] === v),
  );
  return found?.[0] ?? null;
}

/** The options of `generate` for these settings. */
export function generateOptions(s: GenSettings) {
  const m = morphologyOf(s.morphology);
  return {
    morphology: s.morphology,
    seed: s.seed,
    styleSeed: s.styleSeed,
    sizeM: s.sizeM,
    params: paramsOf(m, s.params),
    styleWeights: s.styles,
  };
}

function diff(value: unknown, base: unknown): unknown {
  if (typeof value === 'object' && value !== null && typeof base === 'object' && base !== null) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const d = diff(v, (base as Record<string, unknown>)[k]);
      if (d !== undefined) out[k] = d;
    }
    return Object.keys(out).length ? out : undefined;
  }
  return value === base ? undefined : value;
}

const toBase64Url = (text: string) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(text)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
const fromBase64Url = (text: string) =>
  new TextDecoder().decode(
    Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0)),
  );

/** The address's query: `lab=generation`, and `s` when any setting differs from the defaults. */
export function settingsQuery(settings: GenSettings) {
  const changed = diff(settings, defaultSettings);
  const query = new URLSearchParams({ lab: 'generation' });
  if (changed) query.set('s', toBase64Url(JSON.stringify(changed)));
  return `?${query}`;
}

type Raw = Record<string, unknown>;
const object = (v: unknown): Raw => (typeof v === 'object' && v !== null ? (v as Raw) : {});
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const clamp = (v: unknown, fallback: number, lo: number, hi: number) =>
  finite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;

/** Settings from untrusted JSON, each field checked. */
export function parseSettings(value: unknown): GenSettings {
  const v = object(value);
  const morphology = builtIds.includes(v.morphology as MorphologyId)
    ? (v.morphology as MorphologyId)
    : defaultSettings.morphology;
  const base =
    morphology === defaultSettings.morphology
      ? defaultSettings
      : withMorphology(defaultSettings, morphology);
  const m = morphologyOf(morphology);
  const rawParams = object(v.params);
  const params: Params = {};
  for (const spec of m.params) {
    const p = rawParams[spec.key];
    if (finite(p)) params[spec.key] = Math.min(spec.max, Math.max(spec.min, p));
  }
  const rawStyles = object(v.styles);
  const styles: StyleOverrides = {};
  for (const [role, style] of Object.entries(m.styles)) {
    const rawRole = object(rawStyles[role]);
    for (const tag of STYLE_TAGS) {
      const rawTag = object(rawRole[tag]);
      for (const value of Object.keys(style.tags[tag])) {
        const w = rawTag[value];
        if (!finite(w)) continue;
        const forRole = (styles[role as BuildingRole] ??= {});
        (forRole[tag] ??= {})[value] = Math.min(10, Math.max(0, Math.round(w)));
      }
    }
  }
  const rawLayers = object(v.layers);
  const layers = Object.fromEntries(
    LAYERS.map((k) => [
      k,
      typeof rawLayers[k] === 'boolean' ? rawLayers[k] : defaultSettings.layers[k],
    ]),
  ) as Record<Layer, boolean>;
  return {
    morphology,
    seed: Math.round(clamp(v.seed, base.seed, 1, 999_999)),
    styleSeed: Math.round(clamp(v.styleSeed, base.styleSeed, 1, 999_999)),
    sizeM: Math.round(clamp(v.sizeM, base.sizeM, SIZE_RANGE[0], SIZE_RANGE[1])),
    params,
    styles,
    layers,
    light: LIGHTS.includes(v.light as GenSettings['light'])
      ? (v.light as GenSettings['light'])
      : base.light,
    trees: typeof v.trees === 'boolean' ? v.trees : base.trees,
    reference: referencesOf(morphology).some((a) => a.id === v.reference)
      ? (v.reference as string)
      : null,
  };
}

export function settingsFromQuery(search: string): GenSettings {
  const s = new URLSearchParams(search).get('s');
  if (!s) return defaultSettings;
  try {
    return parseSettings(JSON.parse(fromBase64Url(s)));
  } catch {
    return defaultSettings;
  }
}
