import type { ReactNode } from 'react';
import type { LonLat } from '../geo/projection';
import {
  category,
  foliageSeason,
  mapStyles,
  presetFor,
  weatherPresets,
  type QualityPreset,
  type Season,
  type VisualSettings,
  type WeatherPreset,
} from '../render/lighting';
import { SegmentedControl, Switch } from './controls';
import { integratedGpu } from './gpu';
import { useVisual } from './lighting-store';
import {
  changeText,
  modes,
  presets,
  qualityState,
  seasonLabels,
  styleLabels,
  weatherLabels,
  type Cost,
} from './visual-fields';

// The first part of the Look page (visual-quality.tsx) and what it shares with the rest: style,
// quality, time of day, weather and season. It knows the per-viewer visual settings alone, not the
// app's store, so that the globe's page shows the same controls (src/earth/scene/look-panel.tsx).

/** A category 3 or 4 value's one-line note; categories 1 and 2 carry none. */
export function Note({ level }: { level: number }) {
  if (level === 3)
    return <p className="quality-note experimental">Experimental: lowers the frame rate</p>;
  if (level === 4) return <p className="quality-note offline">Offline rendering: very slow</p>;
  return null;
}

/** A labelled control, with its cost hint where the cost depends on the value and the tag that marks
 *  a setting its quality preset set otherwise. */
export function Field({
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

/** A small label over a block of the panel. */
function Block({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="block">
      <span className="flabel">{label}</span>
      {children}
    </div>
  );
}

/** Style, quality, time of day, weather and season. */
export function LookBlocks({
  view3d,
  gpu,
  origin,
  clock,
  where,
  update,
}: {
  view3d: boolean;
  gpu: string | null;
  origin: LonLat | undefined;
  /** What the time of day follows on Clock. */
  clock: string;
  /** Where a fixed time is set. */
  where: string;
  update: (next: Partial<VisualSettings>) => void;
}) {
  const { visual, quality, setQuality } = useVisual();
  const { preset, changed } = qualityState(visual, quality);
  const levels = category(visual);
  const choose = (next: QualityPreset) => {
    setQuality(next);
    update(presetFor(visual.style, next));
  };
  return (
    <>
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
          options={modes(clock)}
          value={visual.mode}
          onChange={(mode) => update({ mode })}
        />
        <p className="panel-hint">
          {visual.mode === 'fixed'
            ? `A fixed time: ${visual.time} on ${visual.date}, ${where}.`
            : `Clock follows ${clock}; a fixed date and time are ${where}.`}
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
    </>
  );
}

/** The day the light is taken from, and the hour of a fixed time. */
export function TimeFields({
  dated,
  update,
}: {
  /** The day counts. */
  dated: boolean;
  update: (next: Partial<VisualSettings>) => void;
}) {
  const visual = useVisual((state) => state.visual);
  return (
    <>
      {dated && (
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
        checked={visual.mode === 'fixed'}
        onChange={(event) => update({ mode: event.currentTarget.checked ? 'fixed' : 'clock' })}
      />
      {visual.mode === 'fixed' && (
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
    </>
  );
}
