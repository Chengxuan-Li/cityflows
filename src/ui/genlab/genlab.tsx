import {
  Component,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  generate,
  generatedXml,
  morphologyOf,
  SIZE_RANGE,
} from '../../citygen/morphology/generate';
import { morphologies } from '../../citygen/morphology/registry';
import { UNSET, weightsOf } from '../../citygen/morphology/style';
import {
  STYLE_TAGS,
  type BuildingRole,
  type Generated,
  type Morphology,
  type StyleTag,
} from '../../citygen/morphology/types';
import { defaultScenario } from '../../fixtures/scenarios';
import { lonLatToLocal } from '../../geo/projection';
import type { Fingerprint } from '../../importers/reference/fingerprint';
import {
  compareFingerprint,
  readMetric,
  TARGET_METRICS,
  type Comparison,
} from '../../importers/reference/targets';
import { parseVisual, restyle } from '../../render/lighting';
import { siteName } from '../../site/pages';
import { useAppearance } from '../appearance-store';
import { useVisual } from '../lighting-store';
import type { ImportResult } from '../../importers/types';
import type { ImportMessage } from '../../importers/worker';
import type { City } from '../../schema';
import { SegmentedControl, Stepper, Switch } from '../controls';
import { Choice, Group, Range, Row, ThemeButton, Weights } from '../lab/lab';
import { LoadingScreen } from '../loading-screen';
import { MapView } from '../map-view';
import { useAppStore } from '../store';
import { view3D } from '../view3d';
import { CORE_METRICS, gatePasses } from './gate';
import type { MeasureReply, MeasureRequest } from './measure-worker';
import { PlanOverlay } from './overlay';
import { planShapes, type Picked } from './plan';
import {
  labTargetKey,
  REFERENCE_ATTRIBUTION,
  referenceFingerprint,
  referencesOf,
  referenceXml,
  shortPlace,
  targetsOf,
  type ReferenceArea,
} from './reference';
import {
  builtIds,
  defaultSettings,
  generateOptions,
  LAYERS,
  presetOf,
  settingsFromQuery,
  settingsQuery,
  withMorphology,
  type GenSettings,
  type Layer,
} from './settings';
import './genlab.css';

// TASK-556: the Generation lab (`?lab=generation`): a town of one urban morphology generated in
// the browser (src/citygen/morphology), written as OSM, read by the app's importer in its worker
// and drawn by the app in the Model city style; its plan drawn over the view, the rules and tags
// of a picked building or plot on the right. A lazy chunk of every build, linked from the
// Building lab.

/** The interface's light or dark (the switch's choice, else the system's), as the Building lab. */
function useInterfaceAppearance() {
  const { theme, systemDark } = useAppearance();
  const dark = theme ? theme === 'dark' : systemDark;
  useLayoutEffect(() => {
    document.documentElement.dataset.appearance = dark ? 'dark' : 'light';
  }, [dark]);
}

/** The scene's light for this visit only, in the Model city style. */
function setLight(light: GenSettings['light']) {
  const { visual, quality } = useVisual.getState();
  const model = visual.style === 'model' ? visual : restyle(visual, 'model', quality);
  useVisual.setState({ visual: parseVisual({ ...model, style: 'model', mode: light }) });
}

type Patch = (change: (s: GenSettings) => GenSettings) => void;

const LAYER_NAMES: Record<Layer, string> = {
  streets: 'Streets',
  blocks: 'Block lot lines',
  plots: 'Plots',
  footprints: 'Footprints',
  parking: 'Parking',
  greenery: 'Greenery',
};

const TAG_NAMES: Record<StyleTag, string> = {
  building: 'Building',
  'roof:shape': 'Roof shape',
  'roof:material': 'Roof material',
  'roof:colour': 'Roof colour',
  'building:material': 'Wall material',
  'building:colour': 'Wall colour',
};

/** The app's OSM importer in its worker: one for the visit, reading plans one at a time. */
function planReader() {
  let worker: Worker | null = null;
  const waiting: { resolve: (r: ImportResult) => void; reject: (e: Error) => void }[] = [];
  return {
    read(xml: string): Promise<City> {
      if (!worker) {
        const started = new Worker(new URL('../../importers/worker.ts', import.meta.url), {
          type: 'module',
        });
        started.onmessage = (event: MessageEvent<ImportMessage>) => {
          if (event.data.type === 'result') waiting.shift()!.resolve(event.data.result);
        };
        started.onerror = (event) => {
          started.terminate();
          worker = null;
          const error = new Error(event.message || 'The import worker failed.');
          for (const { reject } of waiting.splice(0)) reject(error);
        };
        worker = started;
      }
      const reading = new Promise<ImportResult>((resolve, reject) =>
        waiting.push({ resolve, reject }),
      );
      worker.postMessage({
        xml,
        options: { importerVersion: '1', context: true, terrain: false },
      });
      return reading.then((result) => {
        if (!result.ok) throw new Error(result.diagnostics.map((d) => d.message).join('\n'));
        return result.city;
      });
    },
    terminate() {
      worker?.terminate();
      worker = null;
    },
  };
}

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));

/** Opens the city in the app: the first behind the loading screen, every later one in place of
 *  the one before; resolves once the 3D view draws it. Returns whether it was the first. */
async function openCity(city: City): Promise<boolean> {
  const store = useAppStore;
  while (store.getState().busy) await new Promise((r) => setTimeout(r, 30));
  const scenario = defaultScenario('grid5x5');
  scenario.id = 'generation-lab';
  scenario.name = city.name;
  scenario.demand.personsPerResident = 0;
  const project = { city, scenarios: [scenario] };
  const error = store.getState().error;
  if (!store.getState().session) {
    await store.getState().loadProject(project);
    for (;;) {
      const { opening } = store.getState();
      if (opening?.failed) throw new Error(opening.failed.message);
      if (!opening) break;
      await frame();
    }
    await frame();
    return true;
  }
  const before = store.getState().session;
  await store.getState().replaceProject(project);
  const { session } = store.getState();
  if (session === before) throw new Error(store.getState().error ?? 'The town did not open.');
  while (view3D.drawn !== session!.editor) {
    if (store.getState().error !== error) throw new Error(store.getState().error ?? '');
    await frame();
  }
  return false;
}

type Preset = 'overview' | 'top';

/** Frames the plan's area: oblique or from above. */
function aim(preset: Preset, plan: Generated | null, city: City | null) {
  const scene = view3D.scene;
  if (!scene || !plan || !city) return;
  const shapes = planShapes(plan, city);
  const points = shapes.lots.flat();
  if (!points.length) return;
  const xs = points.map((p) => p.x),
    ys = points.map((p) => p.y);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const box = [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];
  const [pitch, bearing] = preset === 'overview' ? [45, 25] : [85, 0];
  scene.frame(box, view3D.area(), pitch, bearing);
}

/** Frames a reference area's square: oblique or from above. */
function aimReference(preset: Preset, area: ReferenceArea, city: City) {
  const scene = view3D.scene;
  if (!scene || !city.geo) return;
  const [w, s, e, n] = area.bbox;
  const box = [
    { lon: w, lat: s },
    { lon: e, lat: s },
    { lon: e, lat: n },
    { lon: w, lat: n },
  ].map((p) => lonLatToLocal(city.geo!, p));
  const [pitch, bearing] = preset === 'overview' ? [45, 25] : [85, 0];
  scene.frame(box, view3D.area(), pitch, bearing);
}

interface Result {
  plan: Generated;
  city: City;
}

/** A reference area open in the view in place of the town. */
interface Shown {
  area: ReferenceArea;
  city: City;
}

class GenBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="lab-failed" role="alert">
        <h1>The Generation lab stopped</h1>
        <p>{error.message}</p>
        <div className="lab-row">
          <button onClick={() => location.reload()}>Reload</button>
          <a href={`${import.meta.env.BASE_URL}?lab=generation`}>Open with the defaults</a>
        </div>
      </div>
    );
  }
}

export default function GenerationLabPage() {
  return (
    <GenBoundary>
      <GenerationLab />
    </GenBoundary>
  );
}

interface Job {
  key: string;
  settings: GenSettings;
}

function GenerationLab() {
  const [settings, setSettings] = useState(() => settingsFromQuery(location.search));
  const [result, setResult] = useState<Result | null>(null);
  const [shown, setShown] = useState<Shown | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Picked>(null);
  const [copied, setCopied] = useState(false);
  const opening = useAppStore((state) => state.opening !== null);
  const reader = useRef<ReturnType<typeof planReader> | null>(null);
  const wanted = useRef<Job | null>(null);
  const building = useRef(false);
  const shownRef = useRef<Shown | null>(null);
  const show = (next: Shown | null) => {
    shownRef.current = next;
    setShown(next);
  };
  const built = useRef<string | null>(null);
  const [builtKey, setBuiltKey] = useState<string | null>(null);
  useInterfaceAppearance();
  const patch: Patch = (change) => setSettings((s) => change(s));

  useEffect(() => {
    document.title = `Generation lab · ${siteName}`;
    useAppStore.setState({ viewMode: '3d' });
    const own = planReader();
    reader.current = own;
    return () => own.terminate();
  }, []);
  useEffect(() => setLight(settings.light), [settings.light]);
  useEffect(
    () =>
      useAppStore.getState().setLayers({
        roadNames: false,
        placeNames: false,
        stopNames: false,
        stationNames: false,
        callouts: false,
        trees: settings.trees,
        streetTrees: settings.trees,
      }),
    [settings.trees],
  );
  useEffect(() => {
    history.replaceState(null, '', settingsQuery(settings));
  }, [settings]);

  async function build() {
    if (building.current) return;
    building.current = true;
    try {
      for (let job = wanted.current; job && job.key !== built.current; job = wanted.current) {
        try {
          const area = referencesOf(job.settings.morphology).find(
            (a) => a.id === job.settings.reference,
          );
          if (area) {
            // TASK-564: a reference area, real OSM, read by the same importer into the same view.
            const read = await reader.current!.read(await referenceXml(area.id));
            if (wanted.current !== job) continue;
            const city: City = { ...read, name: `Reference: ${shortPlace(area)}` };
            await openCity(city);
            show({ area, city });
            requestAnimationFrame(() => aimReference('overview', area, city));
            setPicked(null);
            setError(null);
            built.current = job.key;
            setBuiltKey(job.key);
            continue;
          }
          const plan = generate(generateOptions(job.settings));
          const read = await reader.current!.read(generatedXml(plan));
          if (wanted.current !== job) continue;
          const m = morphologyOf(plan.options.morphology);
          const city: City = {
            ...read,
            name: `Generation lab: ${m.name}`,
            // TASK-565: the generator plants and maps every street tree it wants; the renderer
            // adds none of its own beside them. TASK-570: the Model city draws its buildings'
            // design themes.
            context: {
              features: read.context?.features ?? [],
              streetTrees: 'mapped',
              themes: 'tagged',
            },
            geo: read.geo && {
              ...read.geo,
              source: { ...read.geo.source, kind: 'file', attribution: 'Generated town' },
            },
          };
          const first = await openCity(city);
          const fromReference = shownRef.current !== null;
          show(null);
          setResult((before) => {
            // A new morphology or size frames the town again; a reroll keeps the view.
            const reframe =
              first ||
              fromReference ||
              before?.plan.options.morphology !== plan.options.morphology ||
              before?.plan.options.sizeM !== plan.options.sizeM;
            if (reframe) requestAnimationFrame(() => aim('overview', plan, city));
            return { plan, city };
          });
          setPicked(null);
          setError(null);
        } catch (e) {
          if (wanted.current === job) setError(e instanceof Error ? e.message : String(e));
        }
        built.current = job.key;
        setBuiltKey(job.key);
      }
    } finally {
      building.current = false;
    }
  }

  // Everything but the light, the trees and the layers makes a new town. A slider waits until it
  // rests for 250 ms; a menu, switch or button builds at once.
  // A reference area in the view stays there while the parameters change (TASK-564).
  const townKey = settings.reference
    ? JSON.stringify({ reference: settings.reference })
    : JSON.stringify({
        ...settings,
        light: undefined,
        trees: undefined,
        layers: undefined,
      });
  const pending = builtKey !== townKey;
  useEffect(() => {
    const active = document.activeElement;
    const resting =
      builtKey !== null && active instanceof HTMLInputElement && active.type !== 'checkbox';
    const timer = setTimeout(
      () => {
        wanted.current = { key: townKey, settings };
        void build();
      },
      resting ? 250 : 0,
    );
    return () => clearTimeout(timer);
    // The town depends on the settings through townKey alone.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [townKey]);

  const shapes = useMemo(
    () => (result && !shown ? planShapes(result.plan, result.city) : null),
    [result, shown],
  );
  const measured = useMeasure(settings);

  const copy = () => {
    const url = `${location.origin}${location.pathname}${settingsQuery(settings)}`;
    void navigator.clipboard.writeText(url).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    });
  };

  return (
    <div className="app lab genlab">
      <header className="toolbar">
        <a className="back-link" href={import.meta.env.BASE_URL} title="All cities">
          {siteName}
        </a>
        <div className="toolbar-title">
          <h1>Generation lab</h1>
          <small>Streets, plots and buildings</small>
        </div>
        <a className="toolbar-button lab-switch" href={`${import.meta.env.BASE_URL}?lab=buildings`}>
          Building lab
        </a>
        <div className="toolbar-spacer" />
        <SegmentedControl
          label="Camera"
          value={'' as Preset}
          options={[
            { value: 'overview', label: 'Overview' },
            { value: 'top', label: 'Top' },
          ]}
          onChange={(preset) =>
            shown
              ? aimReference(preset, shown.area, shown.city)
              : aim(preset, result?.plan ?? null, result?.city ?? null)
          }
        />
        <SegmentedControl
          label="Light"
          value={settings.light}
          options={[
            { value: 'day', label: 'Day' },
            { value: 'evening', label: 'Evening' },
            { value: 'night', label: 'Night' },
          ]}
          onChange={(light) => patch((s) => ({ ...s, light }))}
        />
        <Switch
          label="Trees"
          checked={settings.trees}
          onChange={(e) => {
            const trees = e.currentTarget.checked;
            patch((s) => ({ ...s, trees }));
          }}
        />
        <button className="lab-copy" onClick={copy} title="Copy a link to these settings">
          {copied ? 'Copied' : 'Copy link'}
        </button>
        <button
          className="lab-reset"
          onClick={() => setSettings(withMorphology(defaultSettings, settings.morphology))}
          title="Every setting of this morphology back to its default"
        >
          Reset
        </button>
        <ThemeButton />
      </header>
      <div className="lab-body">
        <aside className="lab-controls" aria-label="Generation lab settings">
          <Controls settings={settings} patch={patch} />
        </aside>
        <main className="map-view lab-map" aria-label="Map" aria-busy={pending}>
          <MapView />
          <PlanOverlay
            shapes={shapes}
            layers={settings.layers}
            selected={picked}
            onPick={setPicked}
          />
          {!shown && <Legend layers={settings.layers} />}
          {shown && (
            <div className="genlab-attribution">
              {shortPlace(shown.area)}: {REFERENCE_ATTRIBUTION}
            </div>
          )}
          <LoadingScreen />
          {opening && <div className="lab-cover" />}
          {pending && <div className="lab-pending">Updating</div>}
          {error && (
            <div className="map-error" role="alert">
              {error}
            </div>
          )}
        </main>
        <aside className="lab-results" aria-label="What the rules made" aria-busy={pending}>
          <FingerprintPanel
            morphology={settings.morphology}
            preset={presetOf(settings)}
            measured={measured}
            reference={shown?.area ?? null}
          />
          {shown ? (
            <ReferenceNote area={shown.area} />
          ) : (
            result && <Report plan={result.plan} picked={picked} onClear={() => setPicked(null)} />
          )}
        </aside>
      </div>
    </div>
  );
}

function Legend({ layers }: { layers: Record<Layer, boolean> }) {
  const shown = LAYERS.filter((k) => layers[k]);
  if (!shown.length) return null;
  return (
    <ul className="genlab-legend" aria-label="Plan layers">
      {shown.map((k) => (
        <li key={k}>
          <i className={`genlab-key genlab-key-${k}`} />
          {LAYER_NAMES[k]}
        </li>
      ))}
    </ul>
  );
}

// ---- Controls ---------------------------------------------------------------------------------

function Controls({ settings, patch }: { settings: GenSettings; patch: Patch }) {
  const m = morphologyOf(settings.morphology);
  const params = generateOptions(settings).params;
  const setParam = (key: string, value: number) =>
    patch((s) => ({ ...s, params: { ...s.params, [key]: value } }));
  const presets = m.presets ? Object.entries(m.presets) : [];
  return (
    <>
      <Group title="Morphology">
        <Choice
          label="Morphology"
          value={settings.morphology}
          options={morphologies.map((x) => ({
            value: x.id,
            label: builtIds.includes(x.id) ? x.name : `${x.name} (phase 2)`,
          }))}
          onChange={(id) => {
            if (builtIds.includes(id)) patch((s) => withMorphology(s, id));
          }}
        />
        {presets.length > 0 && (
          <Choice
            label="Preset"
            value={presetOf(settings) ?? ''}
            options={[
              { value: '', label: 'Custom' },
              ...presets.map(([name]) => ({ value: name, label: name })),
            ]}
            onChange={(name) => {
              const preset = m.presets?.[name];
              if (preset) patch((s) => ({ ...s, params: { ...preset } }));
            }}
          />
        )}
        <Stepper
          label="Seed"
          value={settings.seed}
          min={1}
          max={999_999}
          onChange={(seed) => patch((s) => ({ ...s, seed }))}
        />
        <Range
          label="Area"
          value={settings.sizeM}
          min={SIZE_RANGE[0]}
          max={SIZE_RANGE[1]}
          step={50}
          unit=" m"
          onChange={(sizeM) => patch((s) => ({ ...s, sizeM }))}
        />
      </Group>
      <Group title="Reference" note="Real OSM, the same view">
        <Choice
          label="Show"
          value={settings.reference ?? ''}
          options={[
            { value: '', label: 'Generated town' },
            ...referencesOf(settings.morphology).map((a) => ({
              value: a.id,
              label: shortPlace(a),
            })),
          ]}
          onChange={(id) => patch((s) => ({ ...s, reference: id || null }))}
        />
      </Group>
      <Group title="Streets, plots and buildings">
        {m.params.map((spec) =>
          spec.toggle ? (
            <Switch
              key={spec.key}
              label={spec.label}
              checked={params[spec.key] === 1}
              onChange={(e) => {
                const on = e.currentTarget.checked;
                setParam(spec.key, on ? 1 : 0);
              }}
            />
          ) : (
            <Range
              key={spec.key}
              label={spec.label}
              value={params[spec.key]!}
              min={spec.min}
              max={spec.max}
              step={spec.step}
              unit={spec.unit ?? ''}
              digits={spec.step < 0.1 ? 2 : spec.step < 1 ? 1 : 0}
              onChange={(v) => setParam(spec.key, v)}
            />
          ),
        )}
      </Group>
      <Group title="Plan layers" note="Drawn over the 3D view">
        {LAYERS.map((k) => (
          <Switch
            key={k}
            label={LAYER_NAMES[k]}
            checked={settings.layers[k]}
            onChange={(e) => {
              const on = e.currentTarget.checked;
              patch((s) => ({ ...s, layers: { ...s.layers, [k]: on } }));
            }}
          />
        ))}
      </Group>
      <StyleControls settings={settings} patch={patch} morphology={m} />
    </>
  );
}

function StyleControls({
  settings,
  patch,
  morphology: m,
}: {
  settings: GenSettings;
  patch: Patch;
  morphology: Morphology;
}) {
  const roles = Object.keys(m.styles) as BuildingRole[];
  const [role, setRole] = useState<BuildingRole>(roles[0]!);
  const current = roles.includes(role) ? role : roles[0]!;
  return (
    <Group title="Style mapping" note="By role">
      <p className="genlab-muted">
        Each building draws one value a tag by these weights; Unset leaves the tag to the Model
        city&apos;s rules. A reroll keeps every outline.
      </p>
      <div className="lab-row">
        <button onClick={() => patch((s) => ({ ...s, styleSeed: s.styleSeed + 1 }))}>
          Reroll styles
        </button>
        <span className="genlab-muted">style seed {settings.styleSeed}</span>
        <button onClick={() => patch((s) => ({ ...s, styles: {} }))}>Reset weights</button>
      </div>
      <Choice
        label="Building role"
        value={current}
        options={roles.map((r) => ({ value: r, label: r }))}
        onChange={setRole}
      />
      {STYLE_TAGS.map((tag) => {
        const weights = weightsOf(m.styles, settings.styles, current, tag);
        const names = Object.fromEntries(
          Object.keys(weights).map((v) => [v, v === UNSET ? 'Unset' : v]),
        );
        return (
          <div key={tag} className="genlab-tag">
            <h4 className="section-label">{TAG_NAMES[tag]}</h4>
            <Weights
              weights={weights}
              names={names}
              onChange={(value, w) =>
                patch((s) => ({
                  ...s,
                  styles: {
                    ...s.styles,
                    [current]: {
                      ...s.styles[current],
                      [tag]: { ...s.styles[current]?.[tag], [value]: w },
                    },
                  },
                }))
              }
            />
          </div>
        );
      })}
    </Group>
  );
}

// ---- Fingerprint (TASK-564) -------------------------------------------------------------------

interface Measured {
  /** The generate options the fingerprint is of; it is current when they are the settings'. */
  key: string;
  fingerprint: Fingerprint | null;
  error: string | null;
  pending: boolean;
}

/** The town's fingerprint (TASK-562), measured in a worker once the settings rest for 400 ms:
 *  the same town regenerated there, so a reference in the view does not stop it. */
function useMeasure(settings: GenSettings): Measured {
  const options = generateOptions(settings);
  const key = JSON.stringify({ ...options, styleSeed: undefined, styleWeights: undefined });
  const [done, setDone] = useState<Omit<Measured, 'pending'> | null>(null);
  const worker = useRef<Worker | null>(null);
  const asked = useRef<{ id: number; key: string } | null>(null);
  useEffect(() => {
    const started = new Worker(new URL('./measure-worker.ts', import.meta.url), {
      type: 'module',
    });
    started.onmessage = (event: MessageEvent<MeasureReply>) => {
      const reply = event.data;
      if (reply.id !== asked.current?.id) return;
      setDone({
        key: asked.current.key,
        fingerprint: reply.ok ? reply.fingerprint : null,
        error: reply.ok ? null : reply.message,
      });
    };
    worker.current = started;
    return () => started.terminate();
  }, []);
  useEffect(() => {
    const timer = setTimeout(() => {
      const id = (asked.current?.id ?? 0) + 1;
      asked.current = { id, key };
      const request: MeasureRequest = { id, options };
      worker.current?.postMessage(request);
    }, 400);
    return () => clearTimeout(timer);
    // The options matter through their key alone.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return {
    key,
    fingerprint: done?.fingerprint ?? null,
    error: done?.error ?? null,
    pending: done?.key !== key,
  };
}

const METRIC_INFO = new Map(TARGET_METRICS.map((m) => [m.key, m]));

/** A measure's value for the table: shares to two places, areas whole, the rest to one. */
function shown(key: string, value: number | null): string {
  if (value === null) return 'none';
  const m = METRIC_INFO.get(key);
  if (m?.share) return value.toFixed(2);
  if (Math.abs(value) >= 100) return Math.round(value).toLocaleString('en');
  return value.toFixed(1);
}

function FingerprintPanel({
  morphology,
  preset,
  measured,
  reference,
}: {
  morphology: Morphology['id'];
  /** The preset the settings are (TASK-575): its own targets where it has them. */
  preset: string | null;
  measured: Measured;
  reference: ReferenceArea | null;
}) {
  const targets = targetsOf(morphology, preset);
  const check: Comparison | null = useMemo(
    () =>
      measured.fingerprint && targets ? compareFingerprint(measured.fingerprint, targets) : null,
    [measured.fingerprint, targets],
  );
  const refPrint = reference ? referenceFingerprint(reference.id) : null;
  if (!targets) return null;
  const core = check?.metrics.filter((m) => CORE_METRICS.includes(m.key)) ?? [];
  return (
    <section className="genlab-fingerprint" aria-label="Fingerprint" aria-busy={measured.pending}>
      <div className="panel-head">
        <span className="ui-label">Against the references</span>
        {measured.pending && <span className="genlab-muted">Measuring</span>}
      </div>
      {measured.error && <p className="genlab-muted">{measured.error}</p>}
      {check && (
        <p className={`genlab-verdict ${gatePasses(check) ? 'is-pass' : 'is-fail'}`}>
          {check.passed} of {check.checked} in range, core {core.filter((m) => m.pass).length} of{' '}
          {core.length}: {gatePasses(check) ? 'passes' : 'fails'} the gate
        </p>
      )}
      <table className="genlab-metrics">
        <thead>
          <tr>
            <th scope="col">Measure</th>
            <th scope="col">Town</th>
            <th scope="col">Range</th>
            {refPrint && <th scope="col">{shortPlace(reference!).split(', ')[0]}</th>}
            <th scope="col" aria-label="In range" />
          </tr>
        </thead>
        <tbody>
          {TARGET_METRICS.filter((m) => targets[m.key]).map((m) => {
            const t = targets[m.key]!;
            const row = check?.metrics.find((x) => x.key === m.key);
            const isCore = CORE_METRICS.includes(m.key);
            return (
              <tr
                key={m.key}
                className={t.unreliable ? 'is-unchecked' : row && !row.pass ? 'is-fail' : undefined}
              >
                <th scope="row" title={`${m.key} (${m.unit})`}>
                  {m.label}
                  {isCore && <abbr title="Core: every core measure must be in range">*</abbr>}
                </th>
                <td className="genlab-town">{row ? shown(m.key, row.value) : '…'}</td>
                <td>
                  {shown(m.key, t.lo)} to {shown(m.key, t.hi)}
                </td>
                {refPrint && <td>{shown(m.key, readMetric(refPrint, m.key))}</td>}
                <td className="genlab-mark">
                  {t.unreliable ? (
                    <abbr title={`Not checked: ${t.unreliable}`}>n/a</abbr>
                  ) : row ? (
                    row.pass ? (
                      '✓'
                    ) : (
                      '✗'
                    )
                  ) : (
                    ''
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="genlab-muted">
        Ranges ({labTargetKey(morphology, preset)}): the references&apos; own values widened
        (TASK-562); the gate wants 85 % of them and every starred one (TASK-564). Measured over the
        town&apos;s square, as dev/reference/gate.ts.
      </p>
    </section>
  );
}

function ReferenceNote({ area }: { area: ReferenceArea }) {
  return (
    <div className="lab-report">
      <div className="panel-head">
        <span className="ui-label">Reference area</span>
      </div>
      <div className="lab-report-body">
        <h4 className="section-label">{shortPlace(area)}</h4>
        <dl className="lab-facts">
          <Row term="Place">{area.place}</Row>
          <Row term="Square">{area.sizeM} m</Row>
        </dl>
        <p className="genlab-muted">{area.notes}</p>
        <p className="genlab-muted">{REFERENCE_ATTRIBUTION}</p>
      </div>
    </div>
  );
}

// ---- Report -----------------------------------------------------------------------------------

const ringArea = (r: { x: number; y: number }[]) =>
  Math.abs(
    r.reduce((s, p, i) => s + p.x * r[(i + 1) % r.length]!.y - r[(i + 1) % r.length]!.x * p.y, 0),
  ) / 2;

const tally = (items: string[]) => {
  const out = new Map<string, number>();
  for (const k of items) out.set(k, (out.get(k) ?? 0) + 1);
  return [...out].map(([k, n]) => `${n} ${k}`).join(', ');
};

function Report({
  plan,
  picked,
  onClear,
}: {
  plan: Generated;
  picked: Picked;
  onClear: () => void;
}) {
  const building =
    picked?.kind === 'building' ? plan.buildings.find((b) => b.id === picked.id) : undefined;
  const plotId = building ? building.plot : picked?.kind === 'plot' ? picked.id : undefined;
  const plot = plotId !== undefined ? plan.plots.find((p) => p.id === plotId) : undefined;
  const block = plot ? plan.blocks.find((b) => b.id === plot.block) : undefined;
  const m = morphologyOf(plan.options.morphology);
  return (
    <div className="lab-report">
      <div className="panel-head">
        <span className="ui-label">
          {picked ? 'What the rules made here' : 'What the rules made'}
        </span>
        {picked && (
          <button className="lab-reset" onClick={onClear}>
            Back to the town
          </button>
        )}
      </div>
      <div className="lab-report-body">
        {picked ? (
          <>
            {building && (
              <>
                <h4 className="section-label">Building {building.id}</h4>
                <dl className="lab-facts">
                  <Row term="Role">{building.role}</Row>
                  <Row term="Area">{Math.round(ringArea(building.ring))} m²</Row>
                  <Row term="Attached">{building.attached ? 'yes' : 'no'}</Row>
                </dl>
                <h4 className="section-label">Rules</h4>
                <ul className="genlab-rules">
                  {building.rules.map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                </ul>
                <h4 className="section-label">Tags, as written</h4>
                <dl className="lab-facts">
                  {building.tags.map(([k, v]) => (
                    <Row key={k} term={k}>
                      {/^#[0-9a-f]{6}$/i.test(v) && (
                        <i className="lab-swatch" style={{ background: v }} />
                      )}
                      {v}
                    </Row>
                  ))}
                </dl>
              </>
            )}
            {plot && (
              <>
                <h4 className="section-label">Plot {plot.id}</h4>
                <dl className="lab-facts">
                  <Row term="Kind">{plot.kind}</Row>
                  <Row term="Area">{Math.round(ringArea(plot.ring))} m²</Row>
                  <Row term="Frontage">{plot.frontage.toFixed(1)} m</Row>
                  <Row term="Depth">{plot.depth.toFixed(1)} m</Row>
                  <Row term="Fronts">{plot.frontRole ?? 'no street'}</Row>
                  <Row term="Use">{plot.use}</Row>
                  <Row term="Buildings">
                    {tally(plan.buildings.filter((b) => b.plot === plot.id).map((b) => b.role)) ||
                      'none'}
                  </Row>
                </dl>
              </>
            )}
            {block && (
              <>
                <h4 className="section-label">Block {block.id}</h4>
                <dl className="lab-facts">
                  <Row term="Use">{block.use}</Row>
                  <Row term="Area">{Math.round(block.area).toLocaleString()} m²</Row>
                  <Row term="Streets">{[...new Set(block.edgeRoles)].join(', ')}</Row>
                  <Row term="Plots">{plan.plots.filter((p) => p.block === block.id).length}</Row>
                </dl>
              </>
            )}
          </>
        ) : (
          <Summary plan={plan} morphology={m} />
        )}
      </div>
    </div>
  );
}

function Summary({ plan, morphology: m }: { plan: Generated; morphology: Morphology }) {
  const lengths = new Map<string, number>();
  for (const s of plan.network.streets) {
    let l = 0;
    for (let k = 1; k < s.nodes.length; k++) {
      const a = plan.network.points[s.nodes[k - 1]!]!,
        b = plan.network.points[s.nodes[k]!]!;
      l += Math.sqrt((a.x - b.x) * (a.x - b.x) + (a.y - b.y) * (a.y - b.y));
    }
    lengths.set(s.role, (lengths.get(s.role) ?? 0) + l);
  }
  const plotArea = plan.plots.reduce((s, p) => s + ringArea(p.ring), 0);
  const built = plan.buildings.reduce((s, b) => s + ringArea(b.ring), 0);
  const frontages = plan.plots.filter((p) => p.kind !== 'whole').map((p) => p.frontage);
  const median = frontages.toSorted((a, b) => a - b)[Math.floor(frontages.length / 2)];
  const r = m.reference;
  return (
    <>
      <h4 className="section-label">{m.name}</h4>
      <dl className="lab-facts">
        <Row term="Streets">
          {[...lengths].map(([role, l]) => `${role} ${(l / 1000).toFixed(2)} km`).join(', ')}
        </Row>
        <Row term="Blocks">{plan.blocks.filter((b) => b.lot).length}</Row>
        <Row term="Plots">
          {plan.plots.length}
          {median !== undefined && <small>median frontage {median.toFixed(1)} m</small>}
        </Row>
        <Row term="Buildings">{tally(plan.buildings.map((b) => b.role))}</Row>
        <Row term="Coverage">
          {plotArea > 0 ? `${Math.round((100 * built) / plotArea)} % of the plots` : '-'}
        </Row>
        <Row term="Parking">{tally(plan.parking.map((p) => p.form)) || 'none'}</Row>
        <Row term="Greenery">
          {tally(
            plan.greenery.flatMap((g) => (g.points ? g.points.map(() => g.form) : [g.form])),
          ) || 'none'}
        </Row>
      </dl>
      <h4 className="section-label">Reference</h4>
      <dl className="lab-facts">
        <Row term="Blocks">{r.blockM}</Row>
        <Row term="Streets">{r.streetsM}</Row>
        <Row term="Plots">{r.plotM}</Row>
        <Row term="Setbacks">{r.setbackM}</Row>
        <Row term="Coverage">{r.coverage}</Row>
        <Row term="Storeys">{r.storeys}</Row>
        <Row term="Roofs">{r.roofs}</Row>
        <Row term="Parking">{r.parking}</Row>
        <Row term="Greenery">{r.greenery}</Row>
      </dl>
      <p className="genlab-muted">
        Metres; sources in docs/tasks/TASK-556.md. Click a building or plot for its rules.
      </p>
    </>
  );
}
