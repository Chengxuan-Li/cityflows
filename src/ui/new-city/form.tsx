import { useEffect, useMemo, useRef, useState } from 'react';
import { planStreets } from '../../citygen/streets';
import type { ImportResult } from '../../importers/types';
import type { ImportMessage } from '../../importers/worker';
import { Slider, Stepper } from '../controls';
import { DiagnosticsStep } from '../import/diagnostics-step';
import { useAppStore } from '../store';
import {
  cityName,
  defaultForm,
  formError,
  formOf,
  generatedProject,
  generatorOptions,
  roadsForBlocks,
  SEED_RANGE,
  SIZE_RANGE,
  type CityForm,
} from './options';
import { PlanPreview } from './preview';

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
  const { blocks, seed } = form;
  const preview = useMemo(() => {
    try {
      return { plan: planStreets({ pattern: 'organic', seed, blocks }) };
    } catch (failure) {
      return { error: failure instanceof Error ? failure.message : String(failure) };
    }
  }, [blocks, seed]);
  const invalid = formError(form) ?? preview.error ?? null;
  const area = preview.plan
    ? ((preview.plan.bounds.east - preview.plan.bounds.west) *
        (preview.plan.bounds.north - preview.plan.bounds.south)) /
      1e6
    : 0;
  const size = `${area.toFixed(1)} km² · about ${(Math.round(roadsForBlocks(blocks) / 10) * 10).toLocaleString('en')} roads`;

  useEffect(() => {
    initial = form;
  }, [form]);
  useEffect(() => () => worker.current?.terminate(), []);

  const change = (next: Partial<CityForm>) =>
    setForm((current) => {
      const merged = { ...current, ...next };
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
    generator.postMessage(generatorOptions(made));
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
        <label className="edit-field">
          Size
          <Slider
            id="generate-size"
            min={SIZE_RANGE.min}
            max={SIZE_RANGE.max}
            step={1}
            value={blocks}
            aria-valuetext={size}
            aria-describedby="generate-size-text"
            onChange={(event) => change({ blocks: event.target.valueAsNumber })}
          />
        </label>
        <output id="generate-size-text" htmlFor="generate-size">
          Organic grid · {size}
        </output>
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
        <p className="plan-preview">{preview.error}</p>
      )}
      {invalid && (
        <p id="generate-reason" className="muted">
          {invalid}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="sheet-actions">
        <button onClick={onBack}>Back</button>
        <button
          className="primary"
          disabled={!!invalid || busy}
          aria-describedby={invalid ? 'generate-reason' : undefined}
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
      <p>
        Organic grid · {form.blocks} × {form.blocks} blocks · seed {form.seed}
      </p>
      <button onClick={() => generateAgain(form)}>Generate again…</button>
    </section>
  );
}
