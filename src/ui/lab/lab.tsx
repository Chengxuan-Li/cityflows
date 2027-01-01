import {
  Component,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { defaultScenario } from '../../fixtures/scenarios';
import { parseVisual, restyle } from '../../render/lighting';
import type { RoofRegion } from '../../render3d/roof-finish';
import { specimenPlaces } from '../../../dev/specimen/specimen';
import { siteName } from '../../site/pages';
import { themeLabel } from '../../site/theme';
import { useAppearance } from '../appearance-store';
import { PanelDisclosure, SegmentedControl, Slider, Stepper, Switch } from '../controls';
import { useVisual } from '../lighting-store';
import { LoadingScreen } from '../loading-screen';
import { Icon } from '../icons';
import { MapView } from '../map-view';
import { view3D } from '../view3d';
import { useAppStore } from '../store';
import { streetView } from './camera';
import { labFacts, stockSummary, type LabFacts, type Tally } from './facts';
import { shapeKinds, shapeNames, shapeRanges, type Outline, type ShapeParams } from './footprints';
import { drawReal, drawSize, realCities, realLabel, realMatches, realOutline } from './real';
import {
  colourValue,
  defaultSettings,
  realGroups,
  regions,
  roofMaterials,
  roofShapes,
  settingsFromQuery,
  settingsQuery,
  stockShapes,
  sweepParams,
  useIds,
  uses,
  wallMaterials,
  type BuildingInputs,
  type LabSettings,
  type RealGroup,
  type StockSettings,
  type SweepParam,
} from './settings';
import type { ImportResult } from '../../importers/types';
import type { ImportMessage } from '../../importers/worker';
import type { City } from '../../schema';
import {
  labCity,
  labTown,
  nudgeOf,
  sweepName,
  townFeatures,
  townImport,
  townXml,
  type LabTown,
} from './town';
import './lab.css';

// TASK-547: the Building lab (`?lab=buildings`): footprints from the generators or real cities,
// with the inputs a city's data carries, opened through the app's own importer and drawn by the
// app in the Model city style; the panel lists what the rules chose. A lazy chunk of every build,
// linked from nowhere.

type Patch = (change: (s: LabSettings) => LabSettings) => void;

const regionNames: Record<RoofRegion, string> = {
  tile: 'Tile',
  slate: 'Slate',
  shingle: 'Shingle',
  neutral: 'Neutral',
};

/** The interface's light or dark (the switch's choice, else the system's); never the city's. */
function useInterfaceAppearance() {
  const { theme, systemDark } = useAppearance();
  const dark = theme ? theme === 'dark' : systemDark;
  useLayoutEffect(() => {
    document.documentElement.dataset.appearance = dark ? 'dark' : 'light';
  }, [dark]);
}

/** The scene's light for this visit only: the viewer's stored settings stay as they were. */
function setLight(light: LabSettings['light']) {
  const { visual, quality } = useVisual.getState();
  const model = visual.style === 'model' ? visual : restyle(visual, 'model', quality);
  useVisual.setState({ visual: parseVisual({ ...model, style: 'model', mode: light }) });
}

/** The top bar's light and dark switch (src/ui/top-bar.tsx), not imported from there: the top bar
 *  would bring the whole of the app's chrome into the chunk the lab shares with the app. */
export function ThemeButton() {
  const { theme, systemDark, setTheme } = useAppearance();
  const current = theme ?? (systemDark ? 'dark' : 'light');
  const label = themeLabel(current);
  return (
    <button
      className="toolbar-button ui-theme"
      aria-label={label}
      title={label}
      onClick={() => setTheme(current === 'dark' ? 'light' : 'dark')}
    >
      <Icon name={current === 'dark' ? 'sun' : 'moon'} />
    </button>
  );
}

/** The app's OSM importer in its worker, as the import wizard reads an extract; one worker for the
 *  visit (TASK-548), which reads the towns one at a time, in order. */
function townReader() {
  let worker: Worker | null = null;
  const waiting: { resolve: (result: ImportResult) => void; reject: (error: Error) => void }[] = [];
  return {
    read(town: LabTown) {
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
      worker.postMessage({ xml: townXml(town), options: townImport });
      return reading.then((result) => labCity(town, result));
    },
    terminate() {
      worker?.terminate();
      worker = null;
    },
  };
}

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));

/** Opens the lab's city in the app: the first behind the loading screen, every later one in place
 *  of the one before (`replaceProject`), drawn behind it; resolves once the 3D view draws it. */
async function openTown(city: City, town: LabTown) {
  const store = useAppStore;
  while (store.getState().busy) await new Promise((r) => setTimeout(r, 30));
  const scenario = defaultScenario('grid5x5');
  scenario.id = 'building-lab';
  scenario.name = city.name;
  // No residents: the streets stay empty.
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
    aim('overview', town);
    return;
  }
  const before = store.getState().session;
  await store.getState().replaceProject(project);
  const { session } = store.getState();
  if (session === before) throw new Error(store.getState().error ?? 'The town did not open.');
  while (view3D.drawn !== session!.editor) {
    if (store.getState().error !== error) throw new Error(store.getState().error ?? '');
    await frame();
  }
}

type Preset = 'overview' | 'street' | 'top';

/** Frames the lab's own buildings from above (overview, top), or shows them from the street
 *  (TASK-553, ./camera.ts). */
function aim(preset: Preset, town: LabTown | null) {
  const scene = view3D.scene;
  if (!scene || !town) return;
  const area = view3D.area();
  if (preset === 'street') {
    const aspect = (area.maxX - area.minX) / Math.max(1, area.maxY - area.minY);
    const view = streetView(town, aspect);
    scene.lookFrom(view.eye, view.eyeHeightM, view.target, view.targetHeightM);
    return;
  }
  const own = town.buildings.filter((b) => !b.neighbour);
  const points = own.flatMap((b) => b.outline.outer);
  // A margin round them, 8 m.
  const xs = points.map((p) => p.x),
    ys = points.map((p) => p.y);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const m = 8;
  const box = [
    { x: x0 - m, y: y0 - m },
    { x: x1 + m, y: y0 - m },
    { x: x1 + m, y: y1 + m },
    { x: x0 - m, y: y1 + m },
  ];
  const [pitch, bearing] = preset === 'overview' ? [38, 32] : [85, 0];
  scene.frame(box, area, pitch, bearing);
}

interface Result {
  mode: LabSettings['mode'];
  town: LabTown;
  facts: LabFacts[];
}

/** TASK-548: a render error shows itself instead of a white page. */
class LabBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="lab-failed" role="alert">
        <h1>The Building lab stopped</h1>
        <p>{error.message}</p>
        <div className="lab-row">
          <button onClick={() => location.reload()}>Reload</button>
          <a href={`${import.meta.env.BASE_URL}?lab=buildings`}>Open with the defaults</a>
        </div>
      </div>
    );
  }
}

export default function BuildingLabPage() {
  return (
    <LabBoundary>
      <BuildingLab />
    </LabBoundary>
  );
}

interface Job {
  key: string;
  settings: LabSettings;
}

function BuildingLab() {
  const [settings, setSettings] = useState(() => settingsFromQuery(location.search));
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  // While the app opens the first town it shows the 2D map; a cover keeps it from flashing up
  // before the 3D view.
  const opening = useAppStore((state) => state.opening !== null);
  const reader = useRef<ReturnType<typeof townReader> | null>(null);
  /** The town wanted (the settings as they are now, once their debounce is over), the one being
   *  built and the last one built: one is built at a time, and a town superseded while it is read
   *  is not opened (TASK-548). */
  const wanted = useRef<Job | null>(null);
  const building = useRef(false);
  const built = useRef<string | null>(null);
  const [builtKey, setBuiltKey] = useState<string | null>(null);
  useInterfaceAppearance();
  const patch: Patch = (change) => setSettings((s) => change(s));

  useEffect(() => {
    document.title = `Building lab · ${siteName}`;
    useAppStore.setState({ viewMode: '3d' });
    const own = townReader();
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
          const town = labTown(job.settings);
          const city = await reader.current!.read(town);
          if (wanted.current !== job) continue;
          const facts = labFacts(city, townFeatures(city, town));
          await openTown(city, town);
          setResult({ mode: job.settings.mode, town, facts });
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

  // Everything but the light and the trees makes a new town: generated, imported and opened. A
  // slider or a field waits until it rests for 250 ms; a menu, switch or button builds at once.
  // It is pending until the town of the settings as they are now is drawn.
  const townKey = JSON.stringify({ ...settings, light: undefined, trees: undefined });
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

  const copy = () => {
    const url = `${location.origin}${location.pathname}${settingsQuery(settings)}`;
    void navigator.clipboard.writeText(url).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    });
  };

  return (
    <div className="app lab">
      <header className="toolbar">
        <a className="back-link" href={import.meta.env.BASE_URL} title="All cities">
          {siteName}
        </a>
        <div className="toolbar-title">
          <h1>Building lab</h1>
          <small>Model city rules</small>
        </div>
        <SegmentedControl
          label="Mode"
          value={settings.mode}
          options={[
            { value: 'single', label: 'Single' },
            { value: 'stock', label: 'Stock' },
          ]}
          onChange={(mode) => patch((s) => ({ ...s, mode }))}
        />
        <a
          className="toolbar-button lab-switch"
          href={`${import.meta.env.BASE_URL}?lab=generation`}
        >
          Generation lab
        </a>
        <div className="toolbar-spacer" />
        <SegmentedControl
          label="Camera"
          value={'' as Preset}
          options={[
            { value: 'overview', label: 'Overview' },
            { value: 'street', label: 'Street' },
            { value: 'top', label: 'Top' },
          ]}
          onChange={(preset) => aim(preset, result?.town ?? null)}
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
            // Read now: the event's target is gone by the time the update runs (TASK-548).
            const trees = e.currentTarget.checked;
            patch((s) => ({ ...s, trees }));
          }}
        />
        <button className="lab-copy" onClick={copy} title="Copy a link to these settings">
          {copied ? 'Copied' : 'Copy link'}
        </button>
        <button
          className="lab-reset"
          onClick={() => setSettings({ ...defaultSettings, mode: settings.mode })}
          title="Every setting of this mode back to its default"
        >
          Reset
        </button>
        <ThemeButton />
      </header>
      <div className="lab-body">
        <aside className="lab-controls" aria-label="Building lab settings">
          {settings.mode === 'single' ? (
            <SingleControls settings={settings} patch={patch} />
          ) : (
            <StockControls settings={settings} patch={patch} />
          )}
        </aside>
        <main className="map-view lab-map" aria-label="Map" aria-busy={pending}>
          <MapView />
          <LoadingScreen />
          {opening && <div className="lab-cover" />}
          {pending && <div className="lab-pending">Updating</div>}
          {error && (
            <div className="map-error" role="alert">
              {error}
            </div>
          )}
        </main>
        <aside className="lab-results" aria-label="What the rules chose" aria-busy={pending}>
          {result &&
            (result.mode === 'single' ? (
              <SingleReport result={result} />
            ) : (
              <StockReport result={result} />
            ))}
        </aside>
      </div>
    </div>
  );
}

// ---- Controls ---------------------------------------------------------------------------------

export function Group({
  title,
  note,
  children,
  initiallyOpen = true,
}: {
  title: string;
  note?: ReactNode;
  children: ReactNode;
  initiallyOpen?: boolean;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  return (
    <PanelDisclosure title={title} note={note} open={open} onToggle={() => setOpen(!open)}>
      {children}
    </PanelDisclosure>
  );
}

export function Range({
  label,
  value,
  onChange,
  min,
  max,
  step = 1,
  unit = '',
  digits = 0,
  log = false,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  digits?: number;
  log?: boolean;
}) {
  const text = `${value.toFixed(digits)}${unit}`;
  return (
    <label className="edit-field lab-range">
      <span>
        {label} <output>{text}</output>
      </span>
      {log ? (
        <Slider
          aria-label={label}
          aria-valuetext={text}
          min={Math.log10(min)}
          max={Math.log10(max)}
          step={0.01}
          value={Math.log10(Math.max(min, value))}
          onChange={(e) => onChange(Number((10 ** e.currentTarget.valueAsNumber).toPrecision(2)))}
        />
      ) : (
        <Slider
          aria-label={label}
          aria-valuetext={text}
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(e) => onChange(e.currentTarget.valueAsNumber)}
        />
      )}
    </label>
  );
}

export function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <label className="edit-field">
      {label}
      <select value={value} onChange={(e) => onChange(e.currentTarget.value as T)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

const unset = 'unset';
/** A tag that may be unset: a choice of its values. */
function TagChoice<T extends string>({
  label,
  value,
  values,
  onChange,
}: {
  label: string;
  value: T | null;
  values: readonly T[];
  onChange: (v: T | null) => void;
}) {
  return (
    <Choice
      label={label}
      value={value ?? unset}
      options={[{ value: unset, label: 'Unset' }, ...values.map((v) => ({ value: v, label: v }))]}
      onChange={(v) => onChange(v === unset ? null : (v as T))}
    />
  );
}

/** A colour tag: `#rrggbb` or a colour word; empty is unset. */
function ColourTag({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string | null;
  onChange: (v: string | null) => void;
}) {
  // What is typed, while it is typed: it may not be a colour yet.
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <label className="edit-field">
      {label}
      <span className="lab-colour">
        <input
          type="text"
          value={draft ?? value ?? ''}
          placeholder="Unset"
          spellCheck={false}
          onBlur={() => setDraft(null)}
          onChange={(e) => {
            const next = e.currentTarget.value;
            setDraft(next);
            if (!next.trim()) onChange(null);
            else if (colourValue(next)) onChange(colourValue(next));
          }}
        />
        <input
          type="color"
          aria-label={`${label}, pick`}
          value={/^#[0-9a-f]{6}$/i.test(value ?? '') ? value! : '#888888'}
          onChange={(e) => onChange(e.currentTarget.value)}
        />
      </span>
    </label>
  );
}

const shapeControls: Record<
  ShapeParams['shape'],
  { key: keyof typeof shapeRanges; label: string; step?: number; unit?: string; digits?: number }[]
> = {
  rect: [],
  L: [{ key: 'arm', label: 'Wing width', unit: ' m', step: 0.5, digits: 1 }],
  T: [{ key: 'arm', label: 'Wing width', unit: ' m', step: 0.5, digits: 1 }],
  U: [{ key: 'arm', label: 'Wing width', unit: ' m', step: 0.5, digits: 1 }],
  H: [{ key: 'arm', label: 'Wing width', unit: ' m', step: 0.5, digits: 1 }],
  courtyard: [{ key: 'arm', label: 'Ring depth', unit: ' m', step: 0.5, digits: 1 }],
  trapezoid: [
    { key: 'taper', label: 'Taper', step: 0.01, digits: 2 },
    { key: 'skew', label: 'Skew', step: 0.01, digits: 2 },
  ],
  wedge: [{ key: 'skew', label: 'Apex', step: 0.01, digits: 2 }],
  irregular: [
    { key: 'vertices', label: 'Corners' },
    { key: 'radiusJitter', label: 'Radius jitter', step: 0.01, digits: 2 },
    { key: 'angleJitter', label: 'Angle jitter', step: 0.01, digits: 2 },
  ],
  terrace: [
    { key: 'units', label: 'Units' },
    { key: 'unitJitter', label: 'Unit jitter', step: 0.01, digits: 2 },
  ],
  curved: [{ key: 'arc', label: 'Sweep', unit: '°' }],
};

function SingleControls({ settings, patch }: { settings: LabSettings; patch: Patch }) {
  const { shape, real, inputs } = settings;
  const setShape = (change: Partial<ShapeParams>) =>
    patch((s) => ({ ...s, shape: { ...s.shape, ...change } }));
  const setReal = (change: Partial<LabSettings['real']>) =>
    patch((s) => ({ ...s, real: { ...s.real, ...change } }));
  const drawn = useMemo(() => drawReal(real), [real]);
  const matches = useMemo(() => realMatches(real).length, [real]);
  const nudge = nudgeOf(settings.nudge);
  return (
    <>
      <Group title="Footprint">
        <SegmentedControl
          label="Footprint source"
          value={settings.source}
          options={[
            { value: 'generated', label: 'Generated' },
            { value: 'real', label: 'Real' },
          ]}
          onChange={(source) => patch((s) => ({ ...s, source }))}
        />
        {settings.source === 'generated' ? (
          <>
            <Choice
              label="Shape"
              value={shape.shape}
              options={shapeKinds.map((k) => ({ value: k, label: shapeNames[k] }))}
              onChange={(k) => setShape({ shape: k })}
            />
            <Range
              label="Width"
              value={shape.w}
              min={4}
              max={120}
              step={0.5}
              unit=" m"
              digits={1}
              onChange={(w) => setShape({ w })}
            />
            <Range
              label="Depth"
              value={shape.d}
              min={4}
              max={120}
              step={0.5}
              unit=" m"
              digits={1}
              onChange={(d) => setShape({ d })}
            />
            {shapeControls[shape.shape].map(({ key, label, step = 1, unit, digits }) => (
              <Range
                key={key}
                label={label}
                value={shape[key] as number}
                min={shapeRanges[key][0]}
                max={shapeRanges[key][1]}
                step={step}
                unit={unit}
                digits={digits}
                onChange={(v) => setShape({ [key]: v })}
              />
            ))}
            <Range
              label="Rotation"
              value={shape.rotation}
              min={-180}
              max={180}
              unit="°"
              onChange={(rotation) => setShape({ rotation })}
            />
            <Range
              label="Free angles"
              value={shape.free}
              min={0}
              max={1}
              step={0.01}
              digits={2}
              onChange={(free) => setShape({ free })}
            />
            <Choice
              label="Corner cut"
              value={shape.corner}
              options={[
                { value: 'none', label: 'None' },
                { value: 'notch', label: 'Notch' },
                { value: 'chamfer', label: 'Chamfer' },
              ]}
              onChange={(corner) => setShape({ corner })}
            />
            {shape.corner !== 'none' && (
              <Range
                label="Cut size"
                value={shape.cornerM}
                min={0.5}
                max={12}
                step={0.5}
                unit=" m"
                digits={1}
                onChange={(cornerM) => setShape({ cornerM })}
              />
            )}
            <Stepper
              label="Shape seed"
              value={shape.seed}
              min={0}
              max={99999}
              onChange={(seed) => setShape({ seed })}
            />
          </>
        ) : (
          <>
            <Choice
              label="City"
              value={real.city}
              options={[
                { value: 'all', label: 'Any' },
                ...Object.entries(realCities).map(([value, label]) => ({ value, label })),
              ]}
              onChange={(city) => setReal({ city, index: 0 })}
            />
            <Choice
              label="Building"
              value={real.group}
              options={(Object.keys(realGroups) as RealGroup[]).map((g) => ({
                value: g,
                label: realGroups[g].name,
              }))}
              onChange={(group) => setReal({ group, index: 0 })}
            />
            <Range
              label="Area from"
              value={real.minM2}
              min={20}
              max={20000}
              log
              unit=" m²"
              onChange={(minM2) => setReal({ minM2, index: 0 })}
            />
            <Range
              label="Area to"
              value={real.maxM2}
              min={20}
              max={20000}
              log
              unit=" m²"
              onChange={(maxM2) => setReal({ maxM2, index: 0 })}
            />
            <div className="lab-row">
              <span className="count">
                {Math.min(drawSize, matches)} of {matches}
              </span>
              <button onClick={() => setReal({ draw: real.draw + 1, index: 0 })}>Shuffle</button>
            </div>
            <ul className="lab-real" aria-label="Real footprints">
              {drawn.map((f, i) => (
                <li key={`${f.city}:${f.id}`}>
                  <button
                    aria-pressed={i === Math.min(real.index, drawn.length - 1)}
                    title={`${realLabel(f)} · building=${f.building} · ${f.areaM2} m²`}
                    onClick={() => setReal({ index: i })}
                  >
                    <OutlineThumb outline={realOutline(f)} />
                    <small>{realCities[f.city]}</small>
                  </button>
                </li>
              ))}
            </ul>
            {!drawn.length && <p className="panel-hint">No footprint meets these filters.</p>}
            <Range
              label="Rotation"
              value={shape.rotation}
              min={-180}
              max={180}
              unit="°"
              onChange={(rotation) => setShape({ rotation })}
            />
            <Switch
              label="Its mapped building, levels and height"
              checked={real.mapped}
              onChange={(e) => setReal({ mapped: e.currentTarget.checked })}
            />
          </>
        )}
      </Group>
      <Group title="Building">
        <Inputs inputs={inputs} mapped={settings.source === 'real' && real.mapped} patch={patch} />
        <Stepper
          label="Position seed"
          value={settings.nudge}
          min={0}
          max={99999}
          onChange={(n) => patch((s) => ({ ...s, nudge: n }))}
        />
        <p className="panel-hint">
          Moves the building by {nudge.x.toFixed(1)}, {nudge.y.toFixed(1)} m: the rules draw from a
          hash of its outline.
        </p>
      </Group>
      <Group title="Place">
        <Region settings={settings} patch={patch} />
        <SegmentedControl
          label="Surroundings"
          value={settings.surround}
          options={[
            { value: 'open', label: 'Open' },
            { value: 'dense', label: 'Dense centre' },
          ]}
          onChange={(surround) => patch((s) => ({ ...s, surround }))}
        />
      </Group>
    </>
  );
}

function Inputs({
  inputs,
  mapped,
  patch,
}: {
  inputs: BuildingInputs;
  mapped: boolean;
  patch: Patch;
}) {
  const set = (change: Partial<BuildingInputs>) =>
    patch((s) => ({ ...s, inputs: { ...s.inputs, ...change } }));
  return (
    <>
      {!mapped && (
        <>
          <Choice
            label="Use"
            value={inputs.use}
            options={useIds.map((id) => ({
              value: id,
              label: `${uses[id].name} · ${uses[id].building}`,
            }))}
            onChange={(use) => set({ use })}
          />
          <Stepper
            label="Storeys"
            value={inputs.levels}
            min={1}
            max={60}
            onChange={(levels) => set({ levels })}
          />
          <Switch
            label="Mapped height"
            checked={inputs.heightM !== null}
            onChange={(e) => set({ heightM: e.currentTarget.checked ? inputs.levels * 3 : null })}
          />
          {inputs.heightM !== null && (
            <Stepper
              label="Height, m"
              value={inputs.heightM}
              min={2}
              max={250}
              step={0.5}
              onChange={(heightM) => set({ heightM })}
            />
          )}
          <TagChoice
            label="roof:shape"
            value={inputs.roofShape}
            values={roofShapes}
            onChange={(roofShape) => set({ roofShape })}
          />
        </>
      )}
      <TagChoice
        label="roof:material"
        value={inputs.roofMaterial}
        values={roofMaterials}
        onChange={(roofMaterial) => set({ roofMaterial })}
      />
      <ColourTag
        label="roof:colour"
        value={inputs.roofColour}
        onChange={(roofColour) => set({ roofColour })}
      />
      <TagChoice
        label="building:material"
        value={inputs.wallMaterial}
        values={wallMaterials}
        onChange={(wallMaterial) => set({ wallMaterial })}
      />
      <ColourTag
        label="building:colour"
        value={inputs.wallColour}
        onChange={(wallColour) => set({ wallColour })}
      />
    </>
  );
}

function Region({ settings, patch }: { settings: LabSettings; patch: Patch }) {
  return (
    <>
      <SegmentedControl
        label="Region package"
        value={settings.region}
        options={regions.map((r) => ({ value: r, label: regionNames[r] }))}
        onChange={(region) => patch((s) => ({ ...s, region }))}
      />
      <p className="panel-hint">{specimenPlaces[settings.region].name}</p>
    </>
  );
}

export function Weights<K extends string>({
  weights,
  names,
  onChange,
}: {
  weights: Record<K, number>;
  names: Record<K, string>;
  onChange: (k: K, v: number) => void;
}) {
  return (
    <div className="lab-weights">
      {(Object.keys(weights) as K[]).map((k) => (
        <label key={k} className="lab-weight">
          <span>{names[k]}</span>
          <Slider
            aria-label={`${names[k]} weight`}
            min={0}
            max={10}
            step={1}
            value={weights[k]}
            onChange={(e) => onChange(k, e.currentTarget.valueAsNumber)}
          />
          <output>{weights[k]}</output>
        </label>
      ))}
    </div>
  );
}

const sweepOptions = sweepParams.map((p) => ({
  value: p,
  label: p === 'none' ? 'None' : sweepName(p),
}));

function StockControls({ settings, patch }: { settings: LabSettings; patch: Patch }) {
  const s = settings.stock;
  const set = (change: Partial<StockSettings>) =>
    patch((v) => ({ ...v, stock: { ...v.stock, ...change } }));
  const shapeLabels = Object.fromEntries(
    stockShapes.map((k) => [k, k === 'real' ? 'Real footprints' : shapeNames[k]]),
  ) as Record<(typeof stockShapes)[number], string>;
  const useLabels = Object.fromEntries(useIds.map((k) => [k, uses[k].name])) as Record<
    (typeof useIds)[number],
    string
  >;
  return (
    <>
      <Group title="Grid" note={`${s.rows * s.cols} buildings`}>
        <Stepper label="Rows" value={s.rows} min={1} max={12} onChange={(rows) => set({ rows })} />
        <Stepper
          label="Columns"
          value={s.cols}
          min={1}
          max={12}
          onChange={(cols) => set({ cols })}
        />
        <Range
          label="Spacing"
          value={s.spacingM}
          min={0}
          max={60}
          step={1}
          unit=" m"
          onChange={(spacingM) => set({ spacingM })}
        />
        <Stepper
          label="Seed"
          value={s.seed}
          min={0}
          max={99999}
          onChange={(seed) => set({ seed })}
        />
      </Group>
      <Group title="Sweep">
        <Choice<SweepParam>
          label="Across (columns)"
          value={s.sweepX}
          options={sweepOptions}
          onChange={(sweepX) => set({ sweepX })}
        />
        <Choice<SweepParam>
          label="Down (rows)"
          value={s.sweepY}
          options={sweepOptions}
          onChange={(sweepY) => set({ sweepY })}
        />
      </Group>
      <Group title="Size and height">
        <Range
          label="Area from"
          value={s.minM2}
          min={20}
          max={6000}
          log
          unit=" m²"
          onChange={(minM2) => set({ minM2 })}
        />
        <Range
          label="Area to"
          value={s.maxM2}
          min={20}
          max={6000}
          log
          unit=" m²"
          onChange={(maxM2) => set({ maxM2 })}
        />
        <Stepper
          label="Storeys from"
          value={s.minLevels}
          min={1}
          max={30}
          onChange={(minLevels) => set({ minLevels })}
        />
        <Stepper
          label="Storeys to"
          value={s.maxLevels}
          min={1}
          max={30}
          onChange={(maxLevels) => set({ maxLevels })}
        />
        <Range
          label="Irregularity"
          value={s.irregularity}
          min={0}
          max={1}
          step={0.01}
          digits={2}
          onChange={(irregularity) => set({ irregularity })}
        />
      </Group>
      <Group title="Shape mix">
        <Weights
          weights={s.shapes}
          names={shapeLabels}
          onChange={(k, v) => set({ shapes: { ...s.shapes, [k]: v } })}
        />
      </Group>
      <Group title="Use mix">
        <Weights
          weights={s.uses}
          names={useLabels}
          onChange={(k, v) => set({ uses: { ...s.uses, [k]: v } })}
        />
      </Group>
      <Group title="Place">
        <Region settings={settings} patch={patch} />
      </Group>
    </>
  );
}

// ---- Results ----------------------------------------------------------------------------------

/** An outline drawn small, its holes cut out. */
function OutlineThumb({ outline }: { outline: Outline }) {
  const all = outline.outer;
  const xs = all.map((p) => p.x),
    ys = all.map((p) => p.y);
  const [x0, y0] = [Math.min(...xs), Math.min(...ys)];
  const side = Math.max(Math.max(...xs) - x0, Math.max(...ys) - y0, 1);
  const pad = side * 0.08;
  const d = [outline.outer, ...outline.holes]
    .map((r) => `M${r.map((p) => `${(p.x - x0).toFixed(2)} ${(p.y - y0).toFixed(2)}`).join('L')}Z`)
    .join('');
  return (
    <svg viewBox={`${-pad} ${-pad} ${side + 2 * pad} ${side + 2 * pad}`} aria-hidden="true">
      <path d={d} fillRule="evenodd" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

const hex = (colour: number) => `#${colour.toString(16).padStart(6, '0')}`;
const Swatch = ({ colour }: { colour: number }) => (
  <i className="lab-swatch" style={{ background: hex(colour) }} title={hex(colour)} />
);

export function Row({ term, children }: { term: string; children: ReactNode }) {
  return (
    <>
      <dt>{term}</dt>
      <dd>{children}</dd>
    </>
  );
}

const counts = (table: Record<string, number>) =>
  Object.entries(table)
    .map(([k, n]) => `${n} ${k}${n > 1 && !k.endsWith('s') ? 's' : ''}`)
    .join(', ');

function SingleReport({ result }: { result: Result }) {
  const building = result.town.buildings[0]!;
  const { facts, roof, balconies } = result.facts[0]!;
  const o = facts.outline;
  const tags = building.tags.filter(([k]) => k !== 'building');
  return (
    <div className="lab-report">
      <div className="panel-head">
        <span className="ui-label">What the rules chose</span>
      </div>
      <div className="lab-report-body">
        <figure className="lab-figure">
          <OutlineThumb outline={building.outline} />
          <figcaption>
            {building.real ? (
              <>
                <strong>{realCities[building.real.city]}</strong>{' '}
                <a
                  href={`https://www.openstreetmap.org/${building.real.id}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  {building.real.id}
                </a>
                <small>building={building.real.building} · © OpenStreetMap contributors</small>
              </>
            ) : (
              <strong>{building.source}</strong>
            )}
          </figcaption>
        </figure>
        <h4 className="section-label">Inputs, as imported</h4>
        <dl className="lab-facts">
          <Row term="building">{o.sub ?? 'yes'}</Row>
          {tags.map(([k, v]) => (
            <Row key={k} term={k}>
              {v}
            </Row>
          ))}
          <Row term="Area">{Math.round(o.areaM2).toLocaleString()} m²</Row>
          <Row term="Height">{o.heightM} m</Row>
          <Row term="Built share">
            {o.built.toFixed(2)}
            {o.built >= 0.4 ? ' (dense centre)' : ''}
          </Row>
          <Row term="Commercial land">{o.commercialLand ? 'yes' : 'no'}</Row>
          <Row term="Region">{specimenPlaces[facts.region].name}</Row>
          <Row term="Seed">{o.seed}</Row>
        </dl>
        <h4 className="section-label">Walls</h4>
        <dl className="lab-facts">
          <Row term="Age band">
            {facts.age}
            <small>guessed; the rules do not read start_date</small>
          </Row>
          <Row term="Facade">
            {facts.kind}
            {facts.flats && `, new flats ${facts.flats.variant}`}
            {facts.flats?.allTall && ', tall windows throughout'}
          </Row>
          <Row term="Street storey">{facts.ground}</Row>
          <Row term="Wall finish">
            <Swatch colour={facts.wall.colour} /> {facts.wall.material}
            {facts.wall.mapped ? ' (mapped)' : ''}
          </Row>
          <Row term="Shutters">{facts.shutters ? 'yes' : 'no'}</Row>
          <Row term="Balconies">
            {balconies
              ? `${balconies.count} ${balconies.kind}, ${balconies.railing} railing${balconies.staggered ? ', staggered' : ''}`
              : 'none'}
          </Row>
        </dl>
        <h4 className="section-label">Roof</h4>
        <dl className="lab-facts">
          <Row term="Shape">
            {roof.shape} ({roof.source}){roof.fallback && <small>{roof.fallback}</small>}
          </Row>
          <Row term="Finish">
            <Swatch colour={roof.colour} /> {roof.finish}
          </Row>
          <Row term="Penthouse">
            {roof.penthouse
              ? `${roof.penthouse.w} × ${roof.penthouse.d} m`
              : facts.flats?.penthouse
                ? 'wanted, not placed'
                : 'none'}
          </Row>
          <Row term="PV">
            {roof.solar
              ? `${Math.round(roof.solar.share * 100)} % chance; ${roof.solar.drawn ? 'drawn' : 'not drawn'}`
              : roof.accessories.solar
                ? `${roof.accessories.solar} array${roof.accessories.solar > 1 ? 's' : ''}`
                : 'none'}
          </Row>
          <Row term="Green roof">{roof.green ?? 'none'}</Row>
          <Row term="Rooftop items">
            {[
              counts(roof.accessories),
              roof.props > 0 ? `${roof.props} props` : '',
              roof.plant
                ? [
                    roof.plant.plantRoom ? 'plant room' : '',
                    roof.plant.handlers ? `${roof.plant.handlers} air handlers` : '',
                    roof.plant.towers ? `${roof.plant.towers} cooling towers` : '',
                  ]
                    .filter(Boolean)
                    .join(', ')
                : '',
            ]
              .filter(Boolean)
              .join('; ') || 'none'}
          </Row>
        </dl>
      </div>
    </div>
  );
}

function Bars({ title, tally, n }: { title: string; tally: Tally; n: number }) {
  return (
    <figure className="lab-bars" aria-label={title}>
      <figcaption className="section-label">{title}</figcaption>
      {tally.map(([name, count]) => (
        <div key={name} className="lab-bar">
          <span>{name}</span>
          <span className="lab-bar-track">
            <i style={{ width: `${(100 * count) / n}%` }} />
          </span>
          <output>
            {count} · {Math.round((100 * count) / n)}%
          </output>
        </div>
      ))}
    </figure>
  );
}

function StockReport({ result }: { result: Result }) {
  const own = result.facts.filter((_, i) => !result.town.buildings[i]!.neighbour);
  const summary = stockSummary(own);
  const { x, y } = result.town.axes;
  const real = result.town.buildings.filter((b) => b.real).length;
  return (
    <div className="lab-report">
      <div className="panel-head">
        <span className="ui-label">The stock</span>
        <span className="count">{summary.n} buildings</span>
      </div>
      <div className="lab-report-body">
        {(x || y) && (
          <dl className="lab-facts">
            {x && <Row term={`${sweepName(x.param)}, west to east`}>{x.values.join(' → ')}</Row>}
            {y && <Row term={`${sweepName(y.param)}, north to south`}>{y.values.join(' → ')}</Row>}
          </dl>
        )}
        <p className="panel-hint">
          {summary.dense} of {summary.n} stand in a dense centre (built share 0.4 or more).
          {real > 0 && ` ${real} real outlines, © OpenStreetMap contributors.`}
        </p>
        <Bars title="Roof shape" tally={summary.roof} n={summary.n} />
        <Bars title="Facade" tally={summary.facade} n={summary.n} />
        <Bars title="Age band" tally={summary.age} n={summary.n} />
        <Bars title="Roof finish" tally={summary.finish} n={summary.n} />
        <Bars title="Street storey" tally={summary.ground} n={summary.n} />
      </div>
    </div>
  );
}
