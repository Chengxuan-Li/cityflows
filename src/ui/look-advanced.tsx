import {
  casters,
  category,
  type Caster,
  waterLooks,
  type RenderScale,
  type ShadowRange,
  type ShadowResolution,
  type VisualSettings,
  type WaterLook,
} from '../render/lighting';
import { SegmentedControl, Switch } from './controls';
import { useVisual } from './lighting-store';
import { Field, Note } from './look-blocks';
import {
  casterLabels,
  presets,
  qualityState,
  ranges,
  waterLabels,
  type Cost,
  type Preset,
} from './visual-fields';

// The Advanced page's rendering settings, apart from the app's store as look-blocks.tsx is: the
// globe's page shows them too (src/earth/scene/look-panel.tsx).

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
const isMoving = (caster: Caster) => caster === 'vehicles' || caster === 'people';

/** The tag beside a setting that its quality preset set otherwise. */
function Modified({ field }: { field: keyof Preset }) {
  const { visual, quality } = useVisual();
  const { changed } = qualityState(visual, quality);
  return changed.includes(field) ? <span className="tag">Modified</span> : null;
}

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

/** Every rendering setting a quality preset sets, each tagged where it differs from the preset. */
export function RenderingSettings({
  view3d,
  hasAirside,
  hasVehicles = true,
  update,
}: {
  view3d: boolean;
  hasAirside: boolean;
  /** Cars and people move. */
  hasVehicles?: boolean;
  update: (next: Partial<VisualSettings>) => void;
}) {
  const { visual, quality } = useVisual();
  const { preset, changed } = qualityState(visual, quality);
  const levels = category(visual);
  const presetLabel = presets.find((p) => p.value === preset)!.label;
  return (
    <>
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
            .filter((c) => (c !== 'aircraft' || hasAirside) && (hasVehicles || !isMoving(c)))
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
    </>
  );
}
