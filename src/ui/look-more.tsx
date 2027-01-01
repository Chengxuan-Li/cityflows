import { useMemo } from 'react';
import type { LonLat } from '../geo/projection';
import {
  blurRange,
  shadowSoftnessRange,
  occlusionStrengthRange,
  buildingSaturationRange,
  buildingHueRange,
  fogDistanceRange,
  fogHeightRange,
  climateZone,
  exposureRange,
  intensityRange,
  lightPlace,
  toneMappings,
  treeKits,
  weatherVisibilityM,
  type FoliageColour,
  type LampMode,
  type SpeciesMix,
  type ToneMapping,
  type TreeKit,
  type VisualSettings,
} from '../render/lighting';
import { Slider, Stepper, Switch } from './controls';
import { useVisual } from './lighting-store';
import { Field, TimeFields } from './look-blocks';
import { styleLabels } from './visual-fields';

// Look › More, apart from the app's store as look-blocks.tsx is: the globe's page shows it too
// (src/earth/scene/look-panel.tsx).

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
const colourLabels: Record<FoliageColour, string> = {
  natural: 'Natural',
  vivid: 'Vivid',
  muted: 'Muted',
  map: 'Map',
};
const toneLabels: Record<ToneMapping, string> = {
  off: 'Off',
  highlights: 'Highlights only',
  neutral: 'Neutral',
  agx: 'AgX',
  aces: 'ACES filmic',
};
const kelvins = [2000, 2500, 3500, 4500, 5500, 6500, 8000, 10000];
const capital = (text: string) => text[0]!.toUpperCase() + text.slice(1);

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

export interface MoreLookProps {
  view3d: boolean;
  /** Where the light is, unless the viewer set a place. */
  origin: LonLat | undefined;
  hasAirside: boolean;
  hasRail: boolean;
  /** Cars and trains move, with their lights. */
  hasVehicles?: boolean;
  update: (next: Partial<VisualSettings>) => void;
}

/** Look › More: each part of the light and the look that is not a matter of quality. */
export function MoreLook({
  view3d,
  origin,
  hasAirside,
  hasRail,
  hasVehicles = true,
  update,
}: MoreLookProps) {
  const visual = useVisual((state) => state.visual);
  // Standard and the model city take TASK-510's tone curve, sky and haze; the other styles keep
  // their own.
  const ownEffects = visual.style === 'standard' || visual.style === 'model';
  const zones = useMemo(() => Intl.supportedValuesOf('timeZone'), []);
  const place = lightPlace(visual, origin);
  const derivedZone = lightPlace({ ...visual, timeZone: null }, origin).timeZone;
  const timed = visual.mode === 'clock' || visual.mode === 'fixed';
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
            label={visual.mode === 'night' ? 'Moon' : 'Sun'}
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
          {hasVehicles && (
            <Level
              label="Vehicle lights"
              value={visual.vehicleLights}
              onChange={(vehicleLights) => update({ vehicleLights })}
            />
          )}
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
      <TimeFields dated={timed || view3d} update={update} />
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
