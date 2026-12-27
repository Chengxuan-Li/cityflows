import { useMemo, useState, type ReactNode } from 'react';
import {
  addsOffline,
  blurRange,
  shadowSoftnessRange,
  occlusionStrengthRange,
  buildingSaturationRange,
  buildingHueRange,
  fogDistanceRange,
  fogHeightRange,
  casters,
  category,
  climateZone,
  exposureRange,
  foliageSeason,
  intensityRange,
  lightPlace,
  mapStyles,
  parseVisual,
  presetFor,
  presetKeys,
  samePresetValue,
  toneMappings,
  treeKits,
  waterLooks,
  weatherPresets,
  weatherVisibilityM,
  type Caster,
  type FoliageColour,
  type LampMode,
  type LightingMode,
  type MapStyle,
  type PresetFields,
  type QualityPreset,
  type RenderScale,
  type Season,
  type ShadowRange,
  type ShadowResolution,
  type SpeciesMix,
  type ToneMapping,
  type TreeKit,
  type VisualSettings,
  type WaterLook,
  type WeatherPreset,
} from '../render/lighting';
import { PanelDisclosure, SegmentedControl, Sheet, Slider, Stepper, Switch } from './controls';
import { useAppearance } from './appearance-store';
import { pageLight, useVisual } from './lighting-store';
import { integratedGpu } from './gpu';
import { useAppStore } from './store';

// TASK-341: lighting by date, time and place, light by source, shadows, trees and render quality,
// with presets and cost hints; a per-viewer view preference. TASK-531: the panel's Look page (style,
// quality, time of day, weather, season, then More) and Advanced page (what quality sets, and the
// interface), after the TASK-526 inventory.

type Cost = 'Low' | 'Medium' | 'High';
const modes: { value: LightingMode; label: string; tooltip?: string }[] = [
  { value: 'day', label: 'Day' },
  { value: 'evening', label: 'Evening' },
  { value: 'night', label: 'Night' },
  { value: 'clock', label: 'Clock', tooltip: 'Follow the simulation clock' },
];
const presets: { value: QualityPreset; label: string; cost: Cost }[] = [
  { value: 'low', label: 'Low', cost: 'Low' },
  { value: 'balanced', label: 'Balanced', cost: 'Low' },
  { value: 'high', label: 'High', cost: 'Medium' },
  { value: 'ultra', label: 'Ultra', cost: 'High' },
  { value: 'cinematic', label: 'Cinematic', cost: 'High' },
];
const ranges: { value: ShadowRange; label: string; cost: Cost }[] = [
  { value: 'near', label: 'Near', cost: 'Low' },
  { value: 'medium', label: 'Medium', cost: 'Medium' },
  { value: 'far', label: 'Far', cost: 'Medium' },
];
const resolutions: { value: ShadowResolution; cost: Cost }[] = [
  { value: 1024, cost: 'Low' },
  { value: 2048, cost: 'Low' },
  { value: 4096, cost: 'Medium' },
  { value: 8192, cost: 'High' },
];
const scales: { value: RenderScale; cost: Cost }[] = [
  { value: 1, cost: 'Low' },
  { value: 1.5, cost: 'Medium' },
  { value: 2, cost: 'High' },
];
const casterLabels: Record<Caster, string> = {
  buildings: 'Buildings',
  trees: 'Trees',
  vehicles: 'Vehicles',
  aircraft: 'Aircraft',
  people: 'People',
  furniture: 'Street furniture',
};
const mixLabels: Record<SpeciesMix, string> = {
  map: 'Map',
  auto: 'Auto',
  temperate: 'Temperate broadleaf',
  boreal: 'Boreal conifer',
  mediterranean: 'Mediterranean',
  tropical: 'Tropical',
  arid: 'Arid',
  street: 'Street trees',
  custom: 'Custom',
};
const kitLabels: Record<TreeKit, string> = {
  round: 'Round broadleaf',
  spreading: 'Spreading broadleaf',
  columnar: 'Columnar broadleaf',
  palm: 'Palm',
  cone: 'Cone conifer',
  cypress: 'Narrow conifer',
  umbrella: 'Umbrella pine',
};
const seasonLabels: Record<Season | 'auto', string> = {
  auto: 'Auto',
  spring: 'Spring',
  summer: 'Summer',
  autumn: 'Autumn',
  winter: 'Winter',
};
const colourLabels: Record<FoliageColour, string> = {
  natural: 'Natural',
  vivid: 'Vivid',
  muted: 'Muted',
  map: 'Map',
};
const styleLabels: Record<MapStyle, string> = {
  standard: 'Standard',
  diorama: 'Diorama',
  line: 'Linework',
  model: 'Model city',
  lowpoly: 'Low poly',
  cartoon: 'Cartoon',
};
const toneLabels: Record<ToneMapping, string> = {
  off: 'Off',
  highlights: 'Highlights only',
  neutral: 'Neutral',
  agx: 'AgX',
  aces: 'ACES filmic',
};
const waterLabels: Record<WaterLook, string> = { flat: 'Flat', reflective: 'Reflective' };
const weatherLabels: Record<WeatherPreset, string> = {
  clear: 'Clear',
  partlyCloudy: 'Partly cloudy',
  overcast: 'Overcast',
  rain: 'Rain',
  afterRain: 'After rain',
  snow: 'Snow',
  afterSnow: 'After snow',
  fog: 'Fog',
};
const kelvins = [2000, 2500, 3500, 4500, 5500, 6500, 8000, 10000];
const capital = (text: string) => text[0]!.toUpperCase() + text.slice(1);

/** A category 3 or 4 value's one-line note; categories 1 and 2 carry none. */
function Note({ level }: { level: number }) {
  if (level === 3)
    return <p className="quality-note experimental">Experimental: lowers the frame rate</p>;
  if (level === 4) return <p className="quality-note offline">Offline rendering: very slow</p>;
  return null;
}

/** A labelled control, with its cost hint where the cost depends on the value and the tag that marks
 *  a setting its quality preset set otherwise. */
function Field({
  label,
  cost,
  tag,
  as: Element = 'label',
  children,
}: {
  label: string;
  cost?: Cost;
  tag?: ReactNode;
  as?: 'label' | 'div';
  children: ReactNode;
}) {
  return (
    <Element className="edit-field quality-field">
      <span>{label}</span>
      <span className="field-control">
        {children}
        {tag}
      </span>
      {cost && <small className="cost-hint">{cost}</small>}
    </Element>
  );
}

function Level({
  label,
  value,
  onChange,
  range = intensityRange,
  unit = '×',
  reset = 1,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  range?: { min: number; max: number; step: number };
  unit?: string;
  /** The value a double click puts back. */
  reset?: number;
}) {
  return (
    <label className="edit-field">
      <span>
        {label} <output>{`${value.toFixed(2)}${unit}`}</output>
      </span>
      <Slider
        aria-label={label}
        min={range.min}
        max={range.max}
        step={range.step}
        value={value}
        onChange={(event) => onChange(event.currentTarget.valueAsNumber)}
        onDoubleClick={() => onChange(reset)}
      />
    </label>
  );
}

/** A slider over a value's logarithm, for ranges that span orders of magnitude; `text` shows it. */
function LogLevel({
  label,
  value,
  range,
  text,
  reset,
  onChange,
}: {
  label: string;
  value: number;
  range: { min: number; max: number };
  text: string;
  reset: number;
  onChange: (value: number) => void;
}) {
  return (
    <label className="edit-field">
      <span>
        {label} <output>{text}</output>
      </span>
      <Slider
        aria-label={label}
        aria-valuetext={text}
        min={Math.log10(range.min)}
        max={Math.log10(range.max)}
        step={0.01}
        value={Math.log10(value)}
        onChange={(event) => {
          const v = 10 ** event.currentTarget.valueAsNumber;
          // Three significant figures, so the stored value reads as it is shown.
          onChange(Math.min(range.max, Math.max(range.min, Number(v.toPrecision(3)))));
        }}
        onDoubleClick={() => onChange(reset)}
      />
    </label>
  );
}

/** A distance for reading: metres to the nearest ten under 1 km, else kilometres. */
const metres = (m: number) =>
  m < 1000 ? `${Math.round(m / 10) * 10 || Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`;

const degrees = (value: number, positive: string, negative: string) =>
  `${Math.abs(value).toFixed(2)}° ${value >= 0 ? positive : negative}`;

/** TASK-531: the fields a quality preset sets (render/lighting.ts); choosing one sets them all, as
 *  before (TASK-510: Low keeps the look before the effects). TASK-538: always the preset for the
 *  current style (`presetFor`), which keeps the style's look. */
type Preset = PresetFields;
/** The preset fields of the settings that differ from the style's preset. */
const differences = (visual: VisualSettings, preset: QualityPreset) => {
  const values = presetFor(visual.style, preset);
  return presetKeys.filter((key) => !samePresetValue(visual[key], values[key]));
};

/** The preset the settings match on every quality field; else the preset chosen last (or the
 *  nearest), modified, with the fields that differ. */
function qualityState(visual: VisualSettings, chosen: QualityPreset | null) {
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
function changeText(visual: VisualSettings, preset: QualityPreset, changed: (keyof Preset)[]) {
  return changed
    .map((key) =>
      key === 'shadowSoft'
        ? `Edges ${visual.shadowSoft ? 'Soft' : 'Hard'} instead of ${visual.shadowSoft ? 'Hard' : 'Soft'}`
        : `${fieldLabels[key]} ${valueText(key, visual[key])} instead of ${valueText(key, presetFor(visual.style, preset)[key])}`,
    )
    .join('. ');
}

/** The tag beside a setting that its quality preset set otherwise. */
function Modified({ field }: { field: keyof Preset }) {
  const { visual, quality } = useVisual();
  const { changed } = qualityState(visual, quality);
  return changed.includes(field) ? <span className="tag">Modified</span> : null;
}

/** A change that turns on an offline (category 4) value asks first, once a session. */
function useUpdate() {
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

/** A small label over a block of the panel. */
function Block({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="block">
      <span className="flabel">{label}</span>
      {children}
    </div>
  );
}

/** The Look page: style and quality first, then the time of day, weather and season; everything
 *  else about the light and the look one level down, under More. */
export function LookPage() {
  const { visual, quality, setQuality } = useVisual();
  // TASK-583: a tiled region follows its clock until the viewer picks a time of day.
  const lit = pageLight(visual);
  const view3d = useAppStore((state) => state.viewMode === '3d');
  const gpu = useAppStore((state) => state.gpu);
  const origin = useAppStore((state) => state.session?.project.city.geo?.origin);
  const expanded = useAppStore((state) => state.expanded);
  const { toggleExpanded } = useAppStore.getState();
  const { update, confirm } = useUpdate();
  const { preset, changed } = qualityState(visual, quality);
  const levels = category(visual);
  const choose = (next: QualityPreset) => {
    setQuality(next);
    update(presetFor(visual.style, next));
  };
  return (
    <section className="look-page">
      <Block label="Style">
        <SegmentedControl
          label="Style"
          className="grid"
          options={mapStyles.map((value) => ({ value, label: styleLabels[value] }))}
          value={visual.style}
          disabled={!view3d}
          onChange={(style) => update({ style })}
        />
        {/* Plan v2 step 6: any style drawn all white, for the data overlays to colour. */}
        <Switch
          label="All white"
          checked={visual.allWhite}
          disabled={!view3d}
          onChange={(event) => update({ allWhite: event.currentTarget.checked })}
        />
      </Block>
      <Block label="Quality">
        <SegmentedControl
          label="Quality"
          className="full"
          options={presets.map(({ value, label, cost }) => ({
            value,
            label,
            tooltip: `${cost} cost`,
          }))}
          value={preset}
          disabled={!view3d}
          onChange={choose}
        />
        {changed.length > 0 && (
          <>
            <div className="modified">
              <span className="state">
                {presets.find((p) => p.value === preset)!.label}, <em>modified</em>
              </span>
              <button onClick={() => choose(preset)}>Reset</button>
            </div>
            <p className="panel-hint">{changeText(visual, preset, changed)}.</p>
          </>
        )}
        <Note level={Math.max(levels.shadowResolution, levels.renderScale)} />
        {view3d && integratedGpu(gpu, navigator.userAgent) && (
          <p className="panel-hint">
            The 3D view draws on built-in graphics. If this computer also has a graphics card,
            choose High performance for the browser in Windows Settings, System, Display, Graphics,
            then restart the browser.
          </p>
        )}
        <p className="panel-hint">
          {view3d
            ? 'Quality sets shadows, effects and detail: higher looks better and costs more.'
            : 'Style and quality draw in 3D.'}
        </p>
      </Block>
      <div className="sep" />
      <Block label="Time of day">
        <SegmentedControl
          label="Time of day"
          className="full"
          options={modes}
          value={lit.mode}
          onChange={(mode) => update({ mode, modeChosen: true })}
        />
        <p className="panel-hint">
          {lit.mode === 'fixed'
            ? `A fixed time: ${visual.time} on ${visual.date}, under More.`
            : 'Clock follows the simulation clock; a fixed date and time are under More.'}
        </p>
      </Block>
      {view3d && (
        <div className="block two">
          <label>
            <span className="flabel">Weather</span>
            <select
              aria-label="Weather"
              value={visual.weather}
              onChange={(event) => update({ weather: event.currentTarget.value as WeatherPreset })}
            >
              {weatherPresets.map((value) => (
                <option key={value} value={value}>
                  {weatherLabels[value]}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span className="flabel">Season</span>
            <select
              aria-label="Foliage season"
              value={visual.foliageSeason}
              onChange={(event) =>
                update({ foliageSeason: event.currentTarget.value as Season | 'auto' })
              }
            >
              {(Object.keys(seasonLabels) as (Season | 'auto')[]).map((season) => (
                <option key={season} value={season}>
                  {season === 'auto'
                    ? `Auto: ${seasonLabels[foliageSeason(visual, origin)].toLowerCase()}`
                    : seasonLabels[season]}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      <div className="sep" />
      <PanelDisclosure
        title="More"
        open={Boolean(expanded['look.more'])}
        onToggle={() => toggleExpanded('look.more')}
        sub={
          view3d
            ? 'Light, lights in the city, colours and shading, trees, air and sky, camera, sun and place'
            : 'Light, sun and place'
        }
      >
        <MoreLook update={update} />
      </PanelDisclosure>
      {confirm}
    </section>
  );
}

/** Look › More: each part of the light and the look that is not a matter of quality. */
function MoreLook({ update }: { update: (next: Partial<VisualSettings>) => void }) {
  const visual = useVisual((state) => state.visual);
  const view3d = useAppStore((state) => state.viewMode === '3d');
  // Standard and the model city take TASK-510's tone curve, sky and haze; the other styles keep
  // their own.
  const ownEffects = visual.style === 'standard' || visual.style === 'model';
  const origin = useAppStore((state) => state.session?.project.city.geo?.origin);
  const hasAirside = useAppStore((state) => Boolean(state.session?.compiled.airside));
  const hasRail = useAppStore((state) => Boolean(state.session?.compiled.rail));
  const zones = useMemo(() => Intl.supportedValuesOf('timeZone'), []);
  const place = lightPlace(visual, origin);
  const derivedZone = lightPlace({ ...visual, timeZone: null }, origin).timeZone;
  const lit = pageLight(visual);
  const timed = lit.mode === 'clock' || lit.mode === 'fixed';
  return (
    <div className="more-look">
      <h4 className="section-label">Light</h4>
      <Level
        label="Exposure"
        value={visual.exposure}
        range={exposureRange}
        onChange={(exposure) => update({ exposure })}
      />
      {view3d && (
        <>
          <Level
            label={lit.mode === 'night' ? 'Moon' : 'Sun'}
            value={visual.sunIntensity}
            onChange={(sunIntensity) => update({ sunIntensity })}
          />
          <Field label="Colour">
            <select
              aria-label="Sun colour"
              value={visual.sunKelvin ?? ''}
              onChange={(event) =>
                update({
                  sunKelvin: event.currentTarget.value ? Number(event.currentTarget.value) : null,
                })
              }
            >
              <option value="">Preset</option>
              {kelvins.map((k) => (
                <option key={k} value={k}>
                  {k} K
                </option>
              ))}
            </select>
          </Field>
          <Level
            label="Sky fill"
            value={visual.skyIntensity}
            onChange={(skyIntensity) => update({ skyIntensity })}
          />
          {visual.shadows && visual.shadowSoft && (
            <Level
              label="Edge width"
              value={visual.shadowSoftness}
              range={shadowSoftnessRange}
              onChange={(shadowSoftness) => update({ shadowSoftness })}
            />
          )}
          <h4 className="section-label">Lights in the city</h4>
          <Level
            label="Street lamps"
            value={visual.lampIntensity}
            onChange={(lampIntensity) => update({ lampIntensity })}
          />
          <Field label="Lamps on">
            <select
              aria-label="Street lamps on"
              value={visual.lampMode}
              onChange={(event) => update({ lampMode: event.currentTarget.value as LampMode })}
            >
              <option value="auto">At dusk</option>
              <option value="always">Always</option>
              <option value="off">Off</option>
            </select>
          </Field>
          <Switch
            label="Floodlit churches"
            checked={visual.churchLights}
            onChange={(event) => update({ churchLights: event.currentTarget.checked })}
          />
          {/* One "Lit windows" slider sets both how many windows light up and how bright they
              glow (TASK-526 inventory row 92); a stored pair that differs shows the share. */}
          <Level
            label="Lit windows"
            value={visual.windowShare}
            onChange={(level) => update({ windowShare: level, windowBrightness: level })}
          />
          <Level
            label="Vehicle lights"
            value={visual.vehicleLights}
            onChange={(vehicleLights) => update({ vehicleLights })}
          />
          {hasAirside && (
            <Level
              label="Airfield lights"
              value={visual.airfieldLights}
              onChange={(airfieldLights) => update({ airfieldLights })}
            />
          )}
          <Level
            label={hasRail ? 'Rail lights and signals' : 'Signals'}
            value={visual.railLights}
            onChange={(railLights) => update({ railLights })}
          />
          {visual.style === 'model' && (
            <>
              <h4 className="section-label">Colours and shading</h4>
              {visual.ambientOcclusion && (
                <Level
                  label="Occlusion strength"
                  value={visual.occlusionStrength}
                  range={occlusionStrengthRange}
                  onChange={(occlusionStrength) => update({ occlusionStrength })}
                />
              )}
              <Level
                label="Building saturation"
                value={visual.buildingSaturation}
                range={buildingSaturationRange}
                onChange={(buildingSaturation) => update({ buildingSaturation })}
              />
              <Level
                label="Building hue"
                value={visual.buildingHue}
                range={buildingHueRange}
                unit="°"
                reset={0}
                onChange={(buildingHue) => update({ buildingHue })}
              />
            </>
          )}
          <h4 className="section-label">Trees</h4>
          <Field label="Species mix">
            <select
              aria-label="Species mix"
              value={visual.speciesMix}
              onChange={(event) => update({ speciesMix: event.currentTarget.value as SpeciesMix })}
            >
              {(Object.keys(mixLabels) as SpeciesMix[]).map((mix) => (
                <option key={mix} value={mix}>
                  {mixLabels[mix]}
                </option>
              ))}
            </select>
          </Field>
          {visual.speciesMix === 'auto' && (
            <p className="panel-hint">{capital(climateZone(place))} climate</p>
          )}
          {visual.speciesMix === 'custom' &&
            treeKits.map(({ kit }) => (
              <Level
                key={kit}
                label={kitLabels[kit]}
                value={visual.kitWeights[kit]}
                range={{ min: 0, max: 1, step: 0.05 }}
                unit=""
                onChange={(weight) =>
                  update({ kitWeights: { ...visual.kitWeights, [kit]: weight } })
                }
              />
            ))}
          <Field label="Foliage colour">
            <select
              aria-label="Foliage colour"
              value={visual.foliageColour}
              onChange={(event) =>
                update({ foliageColour: event.currentTarget.value as FoliageColour })
              }
            >
              {(Object.keys(colourLabels) as FoliageColour[]).map((colour) => (
                <option key={colour} value={colour}>
                  {colourLabels[colour]}
                </option>
              ))}
            </select>
          </Field>
          <Level
            label="Colour variation"
            value={visual.colourVariation}
            range={{ min: 0, max: 1, step: 0.05 }}
            unit=""
            onChange={(colourVariation) => update({ colourVariation })}
          />
          <h4 className="section-label">Air and sky</h4>
          {!ownEffects && (
            <p className="panel-hint">{styleLabels[visual.style]} keeps its own sky and tones.</p>
          )}
          <Switch
            label="Sky"
            checked={visual.sky}
            disabled={!ownEffects}
            onChange={(event) => update({ sky: event.currentTarget.checked })}
          />
          <Switch
            label="Distance haze"
            checked={visual.haze}
            disabled={!ownEffects}
            onChange={(event) => update({ haze: event.currentTarget.checked })}
          />
          {visual.style === 'model' && visual.haze && (
            <>
              <LogLevel
                label="Fog distance"
                value={visual.fogDistance}
                range={fogDistanceRange}
                text={metres(weatherVisibilityM[visual.weather] * visual.fogDistance)}
                reset={1}
                onChange={(fogDistance) => update({ fogDistance })}
              />
              <LogLevel
                label="Fog height"
                value={visual.fogHeight}
                range={fogHeightRange}
                text={metres(visual.fogHeight)}
                reset={600}
                onChange={(fogHeight) => update({ fogHeight })}
              />
            </>
          )}
          <h4 className="section-label">Camera</h4>
          <Field label="Tone mapping">
            <select
              aria-label="Tone mapping"
              value={visual.toneMapping}
              disabled={!ownEffects}
              onChange={(event) =>
                update({ toneMapping: event.currentTarget.value as ToneMapping })
              }
            >
              {toneMappings.map((value) => (
                <option key={value} value={value}>
                  {toneLabels[value]}
                </option>
              ))}
            </select>
          </Field>
          <Switch
            label="Focal blur"
            checked={visual.focalBlur}
            onChange={(event) => update({ focalBlur: event.currentTarget.checked })}
          />
          {/* Cheap since TASK-517, but thin lines in focus lose their antialiasing (its README). */}
          <small className="cost-hint">Low: off in every preset</small>
          {visual.focalBlur && (
            <Level
              label="Blur strength"
              value={visual.blurStrength}
              range={blurRange}
              onChange={(blurStrength) => update({ blurStrength })}
            />
          )}
        </>
      )}
      <h4 className="section-label">Sun and place</h4>
      {(timed || view3d) && (
        <Field label="Date">
          <input
            type="date"
            aria-label="Date"
            value={visual.date}
            required
            onChange={(event) => {
              if (event.currentTarget.value) update({ date: event.currentTarget.value });
            }}
          />
        </Field>
      )}
      <Switch
        label="Fixed time"
        checked={lit.mode === 'fixed'}
        onChange={(event) =>
          update({ mode: event.currentTarget.checked ? 'fixed' : 'clock', modeChosen: true })
        }
      />
      {lit.mode === 'fixed' && (
        <Field label="Time">
          <input
            type="time"
            aria-label="Time"
            value={visual.time}
            required
            onChange={(event) => {
              if (event.currentTarget.value) update({ time: event.currentTarget.value });
            }}
          />
        </Field>
      )}
      {timed && (
        <>
          <Switch
            label="Override location"
            checked={visual.location !== null}
            onChange={(event) =>
              update({
                location: event.currentTarget.checked ? { lat: place.lat, lon: place.lon } : null,
              })
            }
          />
          {visual.location ? (
            <>
              <Stepper
                label="Latitude"
                min={-90}
                max={90}
                step={0.01}
                value={visual.location.lat}
                onChange={(lat) => update({ location: { ...visual.location!, lat } })}
              />
              <Stepper
                label="Longitude"
                min={-180}
                max={180}
                step={0.01}
                value={visual.location.lon}
                onChange={(lon) => update({ location: { ...visual.location!, lon } })}
              />
            </>
          ) : (
            <p className="panel-hint">
              {degrees(place.lat, 'N', 'S')}, {degrees(place.lon, 'E', 'W')}
              {origin ? '' : ' (no project location)'}
            </p>
          )}
          <Field label="Time zone">
            <select
              aria-label="Time zone"
              value={visual.timeZone ?? ''}
              onChange={(event) => update({ timeZone: event.currentTarget.value || null })}
            >
              <option value="">Auto: {derivedZone}</option>
              {zones.map((zone) => (
                <option key={zone} value={zone}>
                  {zone}
                </option>
              ))}
            </select>
          </Field>
        </>
      )}
    </div>
  );
}

/** The Advanced page: every rendering setting a quality preset sets, each tagged where it differs
 *  from the preset, and the interface's appearance. */
/** A switch a quality preset sets, with its tag. */
function QualitySwitch({
  field,
  label,
  disabled,
  update,
}: {
  field: keyof Preset;
  label: string;
  disabled?: boolean;
  update: (next: Partial<VisualSettings>) => void;
}) {
  const on = useVisual((state) => state.visual[field] === true);
  return (
    <div className="tagged">
      <Switch
        label={label}
        checked={on}
        disabled={disabled}
        onChange={(event) => update({ [field]: event.currentTarget.checked })}
      />
      <Modified field={field} />
    </div>
  );
}

export function AdvancedPage() {
  const { visual, quality } = useVisual();
  const view3d = useAppStore((state) => state.viewMode === '3d');
  const hasAirside = useAppStore((state) => Boolean(state.session?.compiled.airside));
  const { settings, setAppearance } = useAppearance();
  const { update, confirm } = useUpdate();
  const { preset, changed } = qualityState(visual, quality);
  const levels = category(visual);
  const presetLabel = presets.find((p) => p.value === preset)!.label;
  return (
    <section className="advanced-page">
      <div className="section-label">
        <span>Rendering</span>
        <span>
          Set by quality: {presetLabel}
          {changed.length ? ', modified' : ''}
        </span>
      </div>
      {!view3d && <p className="panel-hint">These settings draw in 3D.</p>}
      <QualitySwitch field="shadows" label="Sun shadows" update={update} />
      <Field label="Shadow range" tag={<Modified field="shadowRange" />}>
        <select
          aria-label="Shadow range"
          value={visual.shadowRange}
          disabled={!visual.shadows}
          onChange={(event) => update({ shadowRange: event.currentTarget.value as ShadowRange })}
        >
          {ranges.map(({ value, label, cost }) => (
            <option key={value} value={value}>
              {label} · {cost.toLowerCase()} cost
            </option>
          ))}
        </select>
      </Field>
      <Field label="Resolution" tag={<Modified field="shadowResolution" />}>
        <select
          aria-label="Shadow resolution"
          value={visual.shadowResolution}
          disabled={!visual.shadows}
          onChange={(event) =>
            update({ shadowResolution: Number(event.currentTarget.value) as ShadowResolution })
          }
        >
          {resolutions.map(({ value, cost }) => (
            <option key={value} value={value}>
              {value} · {cost.toLowerCase()} cost
            </option>
          ))}
        </select>
      </Field>
      <Note level={levels.shadowResolution} />
      <Field label="Edges" tag={<Modified field="shadowSoft" />} as="div">
        <SegmentedControl
          label="Edges"
          options={[
            { value: 'hard', label: 'Hard' },
            { value: 'soft', label: 'Soft' },
          ]}
          value={visual.shadowSoft ? 'soft' : 'hard'}
          disabled={!visual.shadows}
          onChange={(value) => update({ shadowSoft: value === 'soft' })}
        />
      </Field>
      <fieldset className="quality-casters" disabled={!visual.shadows} aria-label="Shadow casters">
        <span className="field-control">
          Casters <Modified field="casters" />
        </span>
        <div>
          {casters
            .filter((c) => c !== 'aircraft' || hasAirside)
            .map((c) => (
              <label key={c} className="check-row">
                <input
                  type="checkbox"
                  checked={visual.casters[c]}
                  onChange={(event) =>
                    update({ casters: { ...visual.casters, [c]: event.currentTarget.checked } })
                  }
                />
                {casterLabels[c]}
                {c === 'trees' && <small>Medium cost</small>}
              </label>
            ))}
        </div>
      </fieldset>
      {visual.style === 'model' && (
        <>
          <QualitySwitch field="ambientOcclusion" label="Ambient occlusion" update={update} />
          <QualitySwitch field="bloom" label="Bloom" update={update} />
        </>
      )}
      <Field label="Water" tag={<Modified field="water" />}>
        <select
          aria-label="Water"
          value={visual.water}
          disabled={visual.style === 'line'}
          onChange={(event) => update({ water: event.currentTarget.value as WaterLook })}
        >
          {waterLooks.map((value) => (
            <option key={value} value={value}>
              {waterLabels[value]}
            </option>
          ))}
        </select>
      </Field>
      <QualitySwitch
        field="waterScene"
        label="Reflected scene"
        disabled={visual.style === 'line' || visual.water !== 'reflective'}
        update={update}
      />
      {/* On from Balanced despite its cost while the camera moves (TASK-512's README; owner
      2026-12-14, TASK-538). */}
      <small className="cost-hint">Costs more while moving: on from Balanced</small>
      <QualitySwitch field="clouds" label="Clouds" update={update} />
      {/* Its cost with rain (TASK-511's README) keeps it out of every preset (owner 2026-12-11:
      the model-city-style branch's presets win). */}
      <small className="cost-hint">Medium: off in every preset</small>
      <QualitySwitch field="precipitation" label="Rain and snow" update={update} />
      <QualitySwitch field="surfaceWeather" label="Wet and snowy surfaces" update={update} />
      <QualitySwitch field="seasonalTrees" label="Seasonal trees" update={update} />
      <Field label="Render scale" tag={<Modified field="renderScale" />}>
        <select
          aria-label="Render scale"
          value={visual.renderScale}
          onChange={(event) =>
            update({ renderScale: Number(event.currentTarget.value) as RenderScale })
          }
        >
          {scales.map(({ value, cost }) => (
            <option key={value} value={value}>
              {value}× · {cost.toLowerCase()} cost
            </option>
          ))}
        </select>
      </Field>
      <Note level={levels.renderScale} />
      <div className="sep" />
      <div className="section-label">
        <span>Interface</span>
      </div>
      <p className="panel-hint">
        Light or dark: the switch in the top bar. It changes the bars and panels only; the city
        keeps its own light.
      </p>
      <label className="check-row">
        <input
          type="checkbox"
          checked={settings.matchLighting}
          onChange={(event) => setAppearance({ matchLighting: event.currentTarget.checked })}
        />
        Follow the city&apos;s light instead
      </label>
      {confirm}
    </section>
  );
}
