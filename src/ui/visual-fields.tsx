import { useState } from 'react';
import {
  addsOffline,
  casters,
  parseVisual,
  presetFor,
  presetKeys,
  samePresetValue,
  type Caster,
  type LightingMode,
  type MapStyle,
  type PresetFields,
  type QualityPreset,
  type Season,
  type ShadowRange,
  type VisualSettings,
  type WaterLook,
  type WeatherPreset,
} from '../render/lighting';
import { Sheet } from './controls';
import { useVisual } from './lighting-store';

// What the pages of the visual settings share (look-blocks.tsx, visual-quality.tsx): the names of the
// values, the quality preset the settings hold, and a change that asks before it is very slow.

export type Cost = 'Low' | 'Medium' | 'High';
export const modes = (
  clock: string,
): { value: LightingMode; label: string; tooltip?: string }[] => [
  { value: 'day', label: 'Day' },
  { value: 'evening', label: 'Evening' },
  { value: 'night', label: 'Night' },
  { value: 'clock', label: 'Clock', tooltip: `Follow ${clock}` },
];
export const presets: { value: QualityPreset; label: string; cost: Cost }[] = [
  { value: 'low', label: 'Low', cost: 'Low' },
  { value: 'balanced', label: 'Balanced', cost: 'Low' },
  { value: 'high', label: 'High', cost: 'Medium' },
  { value: 'ultra', label: 'Ultra', cost: 'High' },
  { value: 'cinematic', label: 'Cinematic', cost: 'High' },
];
export const ranges: { value: ShadowRange; label: string; cost: Cost }[] = [
  { value: 'near', label: 'Near', cost: 'Low' },
  { value: 'medium', label: 'Medium', cost: 'Medium' },
  { value: 'far', label: 'Far', cost: 'Medium' },
];

export const casterLabels: Record<Caster, string> = {
  buildings: 'Buildings',
  trees: 'Trees',
  vehicles: 'Vehicles',
  aircraft: 'Aircraft',
  people: 'People',
  furniture: 'Street furniture',
};

export const seasonLabels: Record<Season | 'auto', string> = {
  auto: 'Auto',
  spring: 'Spring',
  summer: 'Summer',
  autumn: 'Autumn',
  winter: 'Winter',
};

export const styleLabels: Record<MapStyle, string> = {
  standard: 'Standard',
  diorama: 'Diorama',
  line: 'Linework',
  model: 'Model city',
  lowpoly: 'Low poly',
  cartoon: 'Cartoon',
};

export const waterLabels: Record<WaterLook, string> = { flat: 'Flat', reflective: 'Reflective' };
export const weatherLabels: Record<WeatherPreset, string> = {
  clear: 'Clear',
  partlyCloudy: 'Partly cloudy',
  overcast: 'Overcast',
  rain: 'Rain',
  snow: 'Snow',
  fog: 'Fog',
};

/** TASK-531: the fields a quality preset sets (render/lighting.ts); choosing one sets them all, as
 *  before (TASK-510: Low keeps the look before the effects). TASK-538: always the preset for the
 *  current style (`presetFor`), which keeps the style's look. */
export type Preset = PresetFields;
/** The preset fields of the settings that differ from the style's preset. */
const differences = (visual: VisualSettings, preset: QualityPreset) => {
  const values = presetFor(visual.style, preset);
  return presetKeys.filter((key) => !samePresetValue(visual[key], values[key]));
};

/** The preset the settings match on every quality field; else the preset chosen last (or the
 *  nearest), modified, with the fields that differ. */
export function qualityState(visual: VisualSettings, chosen: QualityPreset | null) {
  const exact = presets.find(({ value }) => differences(visual, value).length === 0)?.value;
  if (exact) return { preset: exact, changed: [] as (keyof Preset)[] };
  const nearest = [...presets].sort(
    (a, b) => differences(visual, a.value).length - differences(visual, b.value).length,
  )[0]!.value;
  const preset = chosen ?? nearest;
  return { preset, changed: differences(visual, preset) };
}

const fieldLabels: Record<keyof Preset, string> = {
  shadows: 'Sun shadows',
  shadowRange: 'Shadow range',
  shadowResolution: 'Shadow resolution',
  shadowSoft: 'Edges',
  casters: 'Shadow casters',
  speciesMix: 'Species mix',
  foliageColour: 'Foliage colour',
  renderScale: 'Render scale',
  ambientOcclusion: 'Ambient occlusion',
  bloom: 'Bloom',
  toneMapping: 'Tone mapping',
  sky: 'Sky',
  haze: 'Distance haze',
  focalBlur: 'Focal blur',
  water: 'Water',
  waterScene: 'Reflected scene',
  clouds: 'Clouds',
  precipitation: 'Rain and snow',
  seasonalTrees: 'Seasonal trees',
  surfaceWeather: 'Wet and snowy surfaces',
  churchLights: 'Floodlit churches',
};

/** A field's value as the panel names it. */
function valueText(key: keyof Preset, value: unknown) {
  if (typeof value === 'boolean') return value ? 'on' : 'off';
  if (key === 'shadowRange') return ranges.find((r) => r.value === value)!.label;
  if (key === 'renderScale') return `${String(value)}×`;
  if (key === 'water') return waterLabels[value as WaterLook];
  if (key === 'casters')
    return casters
      .filter((c) => (value as Record<Caster, boolean>)[c])
      .map((c) => casterLabels[c].toLowerCase())
      .join(', ');
  return String(value);
}

/** "Shadow range Far instead of Medium." for each changed field. */
export function changeText(
  visual: VisualSettings,
  preset: QualityPreset,
  changed: (keyof Preset)[],
) {
  return changed
    .map((key) =>
      key === 'shadowSoft'
        ? `Edges ${visual.shadowSoft ? 'Soft' : 'Hard'} instead of ${visual.shadowSoft ? 'Hard' : 'Soft'}`
        : `${fieldLabels[key]} ${valueText(key, visual[key])} instead of ${valueText(key, presetFor(visual.style, preset)[key])}`,
    )
    .join('. ');
}

/** A change that turns on an offline (category 4) value asks first, once a session. */
export function useUpdate() {
  const [pending, setPending] = useState<Partial<VisualSettings> | null>(null);
  const { visual, setVisual } = useVisual();
  const update = (next: Partial<VisualSettings>) => {
    if (
      !useVisual.getState().offlineConfirmed &&
      addsOffline(visual, parseVisual({ ...visual, ...next }))
    )
      setPending(next);
    else setVisual(next);
  };
  const confirm = (
    <Sheet title="Offline rendering" open={pending !== null} onClose={() => setPending(null)}>
      <p>
        This setting is meant for rendering videos frame by frame. The view becomes very slow while
        it is on.
      </p>
      <div className="sheet-actions">
        <button onClick={() => setPending(null)}>Cancel</button>
        <button
          className="primary"
          onClick={() => {
            useVisual.setState({ offlineConfirmed: true });
            setVisual(pending!);
            setPending(null);
          }}
        >
          Use it
        </button>
      </div>
    </Sheet>
  );
  return { update, confirm };
}

/** What Look › More holds, for its header while it is closed. */
export const moreText = (view3d: boolean) =>
  view3d
    ? 'Light, lights in the city, colours and shading, trees, air and sky, camera, sun and place'
    : 'Light, sun and place';
