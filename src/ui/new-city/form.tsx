import { useEffect, useMemo, useRef, useState } from 'react';
import { planStreets } from '../../citygen/streets';
import type { ImportResult } from '../../importers/types';
import type { ImportMessage } from '../../importers/worker';
import { SegmentedControl, Slider, Stepper, Switch } from '../controls';
import { DiagnosticsStep } from '../import/diagnostics-step';
import { useAppStore } from '../store';
import {
  cityName,
  COUNTRIES,
  defaultForm,
  DENSITIES,
  formError,
  formOf,
  formSummary,
  generatedProject,
  generatorOptions,
  PATTERNS,
  patternLabel,
  roadsForPlan,
  SEED_RANGE,
  sizeNote,
  sizeRange,
  type CityForm,
  type Country,
} from './options';
import { PlanPreview } from './preview';
import type { GenerateRequest } from './worker';

/** The form the sheet opens with: the last one used in this tab, or one filled from a city. */
let initial: CityForm | null = null;

/** TASK-464 phase 4: open the sheet with the form of a generated city, to make it again. */
function generateAgain(form: CityForm) {
  initial = form;
  useAppStore.getState().showSheet('generate');
}

type Step = 'form' | 'progress' | 'loading' | 'diagnostics';

/** TASK-464: the "Generate a city" form of the New-city sheet: options, a preview of the street
 *  skeleton, then generation and import in a worker. Nothing replaces the city before the
 *  replace question and a finished import; closing or Cancel leaves the old city as it was. */
export function GenerateCity({ onBack, onClose }: { onBack: () => void; onClose: () => void }) {
  const [form, setForm] = useState<CityForm>(() => initial ?? defaultForm());
  const [ownName, setOwnName] = useState(() => form.name !== cityName(form.seed));
  const [step, setStep] = useState<Step>('form');
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const [result, setResult] = useState<ImportResult | null>(null);
  const worker = useRef<Worker | null>(null);
  const busy = useAppStore((s) => s.busy);
  const { pattern, blocks, river, country, seed } = form;
  const range = sizeRange(pattern, river);
  const note = sizeNote(pattern, river);
  // The generator's own street plan: the river and the country's side change it too.
  const preview = useMemo(() => {
    try {
      return { plan: planStreets({ pattern, seed, blocks, river, country }) };
    } catch (failure) {
      return { error: failure instanceof Error ? failure.message : String(failure) };
    }
  }, [pattern, blocks, river, country, seed]);
  const reason = formError(form);
  const invalid = reason ?? preview.error ?? null;
  const bounds = preview.plan?.bounds;
  const size = preview.plan
    ? `${(((bounds!.east - bounds!.west) * (bounds!.north - bounds!.south)) / 1e6).toFixed(1)} km² · about ${roadsForPlan(preview.plan).toLocaleString('en')} roads`
    : 'no street plan';

  useEffect(() => {
    initial = form;
  }, [form]);
  useEffect(() => () => worker.current?.terminate(), []);

  const change = (next: Partial<CityForm>) =>
    setForm((current) => {
      const merged = { ...current, ...next };
      // A radial plan has a street name each, so its range ends earlier; with a river it starts later.
      const { min, max } = sizeRange(merged.pattern, merged.river);
      merged.blocks = Math.max(min, Math.min(merged.blocks, max));
      return ownName ? merged : { ...merged, name: cityName(merged.seed) };
    });

  async function create() {
    setError('');
    if (!(await useAppStore.getState().confirmReplace())) return;
    const made = { ...form };
    setStep('progress');
    setProgress('Starting…');
    const generator = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    worker.current = generator;
    generator.onerror = () => {
      generator.terminate();
      worker.current = null;
      setError('The generator failed. Try a smaller size.');
      setStep('form');
    };
    generator.onmessage = async (event: MessageEvent<ImportMessage>) => {
      if (event.data.type === 'progress') {
        setProgress(event.data.message);
        return;
      }
      generator.terminate();
      worker.current = null;
      const imported = event.data.result;
      if (!imported.ok || imported.diagnostics.some((d) => d.severity === 'error')) {
        setResult(imported);
        setStep('diagnostics');
        return;
      }
      setStep('loading');
      await useAppStore.getState().loadProject(generatedProject(imported.city, made));
      const failure = useAppStore.getState().error;
      if (!failure) return onClose();
      setError(failure);
      setStep('form');
    };
    generator.postMessage({
      options: generatorOptions(made),
      busPlan: made.busPlan,
    } satisfies GenerateRequest);
  }

  function cancel() {
    worker.current?.terminate();
    worker.current = null;
    setStep('form');
  }

  if (step === 'progress' || step === 'loading')
    return (
      <div className="generate-city">
        <p role="status">{step === 'loading' ? 'Opening the city…' : progress}</p>
        <progress aria-label="Generation progress" />
        <div className="sheet-actions">
          <button disabled={step === 'loading' || busy} onClick={cancel}>
            Cancel
          </button>
        </div>
      </div>
    );
  if (step === 'diagnostics' && result)
    return (
      <div className="generate-city">
        <DiagnosticsStep result={result} />
        <div className="sheet-actions">
          <button onClick={() => setStep('form')}>Back</button>
        </div>
      </div>
    );

  return (
    <div className="generate-city">
      <div className="edit-fields">
        <label className="edit-field">
          City name
          <input
            value={form.name}
            onChange={(event) => {
              setOwnName(true);
              setForm({ ...form, name: event.target.value });
            }}
          />
        </label>
        <div className="edit-field">
          Pattern
          <SegmentedControl
            label="Pattern"
            options={PATTERNS}
            value={pattern}
            onChange={(value) => change({ pattern: value })}
          />
        </div>
        <label className="edit-field">
          Size
          <Slider
            id="generate-size"
            min={range.min}
            max={range.max}
            step={1}
            value={blocks}
            aria-valuetext={size}
            aria-describedby={note ? 'generate-size-text generate-size-note' : 'generate-size-text'}
            onChange={(event) => change({ blocks: event.target.valueAsNumber })}
          />
        </label>
        <output id="generate-size-text" htmlFor="generate-size">
          {patternLabel(pattern)} · {size}
        </output>
        {note && (
          <p id="generate-size-note" className="muted">
            {note}
          </p>
        )}
        <div className="edit-field">
          Residents a hectare
          <SegmentedControl
            label="Residents a hectare"
            options={DENSITIES.map((d) => ({ value: String(d), label: String(d) }))}
            value={String(form.density)}
            onChange={(value) => change({ density: Number(value) as CityForm['density'] })}
          />
        </div>
        <label className="edit-field">
          Country
          <select
            value={country}
            onChange={(event) => change({ country: event.target.value as Country })}
          >
            {COUNTRIES.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
        <Switch
          label="River"
          checked={river}
          onChange={(event) => change({ river: event.currentTarget.checked })}
        />
        <Switch
          label="Bus plan"
          checked={form.busPlan}
          aria-describedby="generate-bus-text"
          onChange={(event) => change({ busPlan: event.currentTarget.checked })}
        />
        <p id="generate-bus-text" className="muted">
          Lines only: buses do not run yet.
        </p>
        <div className="generate-seed">
          <Stepper
            label="Seed"
            min={SEED_RANGE.min}
            max={SEED_RANGE.max}
            value={seed}
            onChange={(value) => change({ seed: value })}
          />
          <button
            onClick={() =>
              change({ seed: SEED_RANGE.min + Math.floor(Math.random() * SEED_RANGE.max) })
            }
          >
            Random seed
          </button>
        </div>
      </div>
      {preview.plan ? (
        <PlanPreview plan={preview.plan} label={`Street plan of seed ${seed}, ${size}`} />
      ) : (
        <p id="generate-plan-error" className="plan-preview">
          {preview.error}. Try another seed or size.
        </p>
      )}
      {reason && (
        <p id="generate-reason" className="muted">
          {reason}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="sheet-actions">
        <button onClick={onBack}>Back</button>
        <button
          className="primary"
          disabled={!!invalid || busy}
          aria-describedby={
            reason ? 'generate-reason' : preview.error ? 'generate-plan-error' : undefined
          }
          onClick={() => void create()}
        >
          Create city
        </button>
      </div>
    </div>
  );
}

/** TASK-464 phase 4: a generated city's options and seed, with no selection, and the way to make
 *  it again as a new project. */
export function GeneratedCityOptions() {
  const city = useAppStore((s) => s.session?.project.city);
  const form = city && formOf(city);
  if (!form) return null;
  return (
    <section className="generated-options" aria-label="Generated city">
      <p>{formSummary(form)}</p>
      <button onClick={() => generateAgain(form)}>Generate again…</button>
    </section>
  );
}
