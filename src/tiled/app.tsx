import { StrictMode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { tiledRegions } from '../site/pages';
import { resolveAppearance, useAppearance } from '../ui/appearance-store';
import { CommandMenu, ShortcutSheet } from '../ui/command-menu';
import { installShortcuts } from '../ui/commands';
import { Slider } from '../ui/controls';
import { isPreview } from '../ui/features';
import { Icon } from '../ui/icons';
import { pageLight, useVisual } from '../ui/lighting-store';
import { usePhone } from '../ui/phone';
import { withShortcut } from '../ui/shortcuts';
import { SidePanel } from '../ui/side-panel';
import { followedOf, useAppStore } from '../ui/store';
import { followTargetOf, type FollowTarget } from '../render/follow';
import { CloseButton } from '../ui/controls';
import {
  followEndWords,
  plainLabel,
  speedWords,
  type VehicleWords,
} from '../render/vehicle-describe';
import { FollowWhat } from '../ui/follow-panel';
import { TopBar } from '../ui/top-bar';
import { shownVehicleLabels } from '../render/vehicle-labels';
import type { Credit } from './release';
import { VALUE_FIELDS, type BuildingPick, type ValueSource } from './building-pick';
import { loadStatus, loadWords, type LoadStatus } from './load-status';
import {
  createTiledView,
  exposeTiled,
  type TiledStats,
  type TiledView,
  type ViewMode,
} from './view';
import '../ui/app.css';

/**
 * Tiled region in the app's interface: `?city=<region>&tiled` (src/site/entry.ts). The app's top
 * bar, run controls, 2D and 3D switch, Look page, command menu and shortcuts round the tiled view
 * (view.ts, `demo: false`): no demo camera, the owner's camera activating the cells it looks at.
 * There is no project, so the store has no session; the run controls reach the traffic's worker
 * through the store's own actions (`control`, `setSpeed`, `toggleView`), set here, and the store's
 * `run` follows the worker's snapshots. features.ts `tiledRegion` hides what needs a project. The
 * tiles come from `&tiles=<url>`, else the build's `VITE_CITYFLOWS_TILED_TILES`, else
 * `tiles/a2-lite/` on the same host (the Cloudflare site's layout). `&debug` opens the tiled page
 * (page.tsx) instead, with its counters and the demo camera.
 *
 * TASK-577: the run controls drive the day clock (day-clock.ts), which the top bar's clock shows;
 * the car traffic runs a window of it (the morning peak), or the whole day (TASK-587, a day's
 * traffic). `&day=HH:MM` starts the day there, and the Time of day slider in the map's corner
 * moves it.
 */

type State = ReturnType<typeof useAppStore.getState>;

/** The core's step: Step advances the traffic by one. */
const STEP_S = 0.1;

/** `7:50` or `07:50:30` as seconds of the day. */
function parseClock(text: string | null, fallbackS: number) {
  const parts = text?.split(':').map(Number);
  if (!parts?.length || parts.some((n) => !Number.isFinite(n))) return fallbackS;
  return (parts[0] ?? 0) * 3600 + (parts[1] ?? 0) * 60 + (parts[2] ?? 0);
}

/** The store's run: the day clock, with the car run's counts (null until the traffic is in). */
function runOf(s: TiledStats): State['run'] {
  if (s.timeS === null && s.traffic !== false) return null;
  return {
    stale: false,
    cityVersion: 0,
    status: s.playing ? 'playing' : 'paused',
    timeS: s.dayTimeS,
    counts: {
      pending: Math.max(0, s.trips - s.departed),
      queuedOrigin: 0,
      driving: s.cars ? s.onRoad : 0,
      queuedDestination: 0,
      completed: s.done,
      failed: 0,
    },
    speed: s.speed,
    achieved: s.speed,
  };
}

/** The interface's light or dark (App.tsx `useDocumentAppearance`, at the day clock). The top
 * bar's switch is the interface's alone; following the city's light, it follows the light the view
 * is drawn in (TASK-583: the Clock until the viewer picks a time of day). */
function useDocumentAppearance() {
  const { settings, theme, systemDark } = useAppearance();
  const lighting = pageLight(useVisual((state) => state.visual));
  const dark = useAppStore((state) =>
    resolveAppearance(settings, theme, systemDark, lighting, state.run?.timeS),
  );
  useLayoutEffect(() => {
    document.documentElement.dataset.appearance = dark ? 'dark' : 'light';
  }, [dark]);
}

const two = (n: number) => String(n).padStart(2, '0');
/** Seconds of the day as HH:MM. */
const hhmm = (s: number) => `${two(Math.floor(s / 3600) % 24)}:${two(Math.floor(s / 60) % 60)}`;

/** TASK-577: the day clock's time over 00:00-24:00, by the minute. */
function DayTime({ view }: { view: TiledView | null }) {
  const timeS = useAppStore((state) => state.run?.timeS ?? null);
  const minute = timeS === null ? 0 : Math.floor(timeS / 60);
  return (
    <label className="chip day-time">
      <span>Time of day</span>
      <Slider
        min={0}
        max={24 * 60 - 1}
        step={1}
        value={minute}
        disabled={timeS === null || !view}
        aria-valuetext={timeS === null ? undefined : hhmm(timeS)}
        onChange={(e) => view?.setDayTime(Number(e.currentTarget.value) * 60)}
      />
    </label>
  );
}

export function TiledMap({
  base,
  atS,
  dayS,
  initialMode,
}: {
  base: string;
  atS: number;
  dayS: number;
  initialMode: ViewMode;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const canvas3dRef = useRef<HTMLCanvasElement>(null);
  const vehicleLabelsRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<TiledView | null>(null);
  /** While the cars are not shown: why (outside their window, or a seek running). */
  const [carsOff, setCarsOff] = useState<string | null>(null);
  const mode = useAppStore((state) => state.viewMode);
  const phone = usePhone();
  const [credits, setCredits] = useState<Credit[]>([]);
  /** TASK-710: the selected vehicle as the view last drew it. */
  const [ridden, setRidden] = useState<VehicleWords | null>(null);
  /** TASK-712: the building picked in the 3D view, with its facts. */
  const [building, setBuilding] = useState<BuildingPick | null>(null);
  const [status, setStatus] = useState<{ loading: boolean; error: string | null }>({
    loading: true,
    error: null,
  });
  /** TASK-732: the loading status as last drawn (`loadRef`: as last worked out). */
  const [load, setLoad] = useState<LoadStatus | null>(null);
  const loadRef = useRef<LoadStatus | null>(null);

  useEffect(() => {
    const view = createTiledView(canvasRef.current!, canvas3dRef.current!, base, atS, initialMode, {
      demo: false,
      dayS,
      vehicleLabels: vehicleLabelsRef.current!,
      // TASK-710: a click on a vehicle selects it (the follow panel offers to follow it).
      onPick: (target) => useAppStore.getState().select(target),
      // TASK-712: a click on a building shows what it is; on the ground, closes that.
      onBuilding: setBuilding,
    });
    setView(view);
    loadRef.current = null;
    let live = true;
    void view.credits.then((list) => live && setCredits(list));
    const setMode = (next: ViewMode) => {
      view.setMode(next);
      useAppStore.setState({ viewMode: next });
    };
    const unexpose = exposeTiled(view, setMode);
    const { getState, setState, subscribe } = useAppStore;
    const own: Pick<State, 'control' | 'setSpeed' | 'toggleView'> = {
      control: async (command) => {
        if (command === 'play' || command === 'pause' || command === 'restart')
          view.send({ type: command });
        else await view.step(STEP_S);
      },
      setSpeed: async (speed) => view.send({ type: 'speed', speed }),
      toggleView: () => setMode(getState().viewMode === '2d' ? '3d' : '2d'),
    };
    setState({ ...own, viewMode: initialMode });
    // TASK-583: the light follows the day clock until the viewer picks a time of day.
    view.setVisual(pageLight(useVisual.getState().visual));
    const unVisual = useVisual.subscribe((state) => view.setVisual(pageLight(state.visual)));
    // Fit region (the F key, the corner's button): the store counts the requests. TASK-711: the
    // vehicle labels' switches (Show).
    view.setVehicleLabels(shownVehicleLabels(getState().layers));
    const unFit = subscribe((state, before) => {
      if (state.fitRequest !== before.fitRequest) view.fit();
      if (state.layers !== before.layers) view.setVehicleLabels(shownVehicleLabels(state.layers));
      // TASK-710: trains and aircraft are drawn (and followed) in the 3D view only.
      const followed = followedOf(state);
      if (
        state.viewMode === '2d' &&
        before.viewMode === '3d' &&
        followed &&
        followed.kind !== 'vehicle'
      )
        state.stopFollow('Trains and aircraft are followed in the 3D view');
      // TASK-710: the selected vehicle, followed or not, and the chase view.
      if (
        state.selection !== before.selection ||
        state.follow !== before.follow ||
        state.followChase !== before.followChase
      )
        view.follow(followTargetOf(state.selection), followedOf(state) !== null, state.followChase);
    });
    const timer = setInterval(() => {
      // TASK-710: what the selected vehicle is, its speed, and the end of a follow.
      const { ridden, ended } = view.followState();
      const selected = followTargetOf(getState().selection);
      if (ended === 'gone' && selected) {
        // A car's trip in the replay ends where it arrives.
        const note = followEndWords(ridden?.name ?? 'The vehicle', selected, 'completed');
        getState().select(null);
        setState({ followNote: note });
      } else if (ended === 'panned' && followedOf(getState())) getState().stopFollow();
      // TASK-711: in its label's words.
      const words = ridden?.words ?? null;
      setRidden((was) =>
        was && words && plainLabel(was) === plainLabel(words) && was.more === words.more
          ? was
          : words,
      );
      if (ridden && getState().followSpeed !== ridden.speedMps)
        setState({ followSpeed: ridden.speedMps });
      const s = view.stats();
      setState({ run: runOf(s), gpu: s.view3d?.gpu ?? null });
      // TASK-587: a day's traffic shows at every time; a seek there reads the time's slice.
      // TASK-746: outside a window's hours the page says nothing (the owner hid the
      // "Car traffic runs … only" chip); only a seek's progress shows.
      const off =
        s.cars || s.startS === null || s.endS === null || !s.seeking
          ? null
          : s.day
            ? `Loading the car traffic at ${hhmm(s.dayTimeS)}…`
            : `Running the car traffic to ${hhmm(s.dayTimeS)}…`;
      setCarsOff((was) => (was === off ? was : off));
      // A release without traffic (its geometry alone) has no clock to wait for.
      const loading = s.timeS === null && s.traffic !== false;
      setStatus((was) =>
        was.loading === loading && was.error === s.error ? was : { loading, error: s.error },
      );
      const next = loadStatus(s, loadRef.current, performance.now());
      loadRef.current = next;
      setLoad((was) => (was && sameLoad(was, next) ? was : next));
    }, 100);
    return () => {
      live = false;
      clearInterval(timer);
      unFit();
      unVisual();
      unexpose();
      view.destroy();
      setView(null);
    };
  }, [base, atS, dayS, initialMode]);

  return (
    <>
      <canvas
        ref={canvasRef}
        className="map"
        data-view="2d"
        aria-label="Region map"
        aria-hidden={mode === '3d'}
        tabIndex={mode === '2d' ? 0 : -1}
      />
      <canvas
        ref={canvas3dRef}
        className="map"
        data-view="3d"
        aria-label="3D region view"
        aria-hidden={mode !== '3d'}
        tabIndex={mode === '3d' ? 0 : -1}
        style={{ position: 'absolute', inset: 0 }}
      />
      <div ref={vehicleLabelsRef} className="map-vehicle-labels" hidden={mode !== '3d'} />
      {status.error && (
        <div className="map-error" role="alert">
          {status.error}
        </div>
      )}
      <TiledFollowPanel ridden={ridden} />
      {building && view && <BuildingPanel picked={building} onClose={() => view.closeBuilding()} />}
      <div className="map-corner start">
        <DayTime view={view} />
        {carsOff && (
          <small className="chip cars-off" role="status">
            {carsOff}
          </small>
        )}
        <small className="chip traffic-notice">Synthetic traffic, not observed traffic</small>
        {isPreview && (
          <small className="chip preview-note">Preview: unreleased features from main</small>
        )}
        {load && !load.gone && <LoadStatusChip status={load} />}
      </div>
      <div className="map-corner end">
        <button
          className="map-button"
          title={withShortcut('Fit region in view', 'fit')}
          aria-label={phone ? 'Fit region' : undefined}
          disabled={status.loading}
          onClick={() => useAppStore.getState().fitCity()}
        >
          <Icon name="fit" />
          {!phone && 'Fit region'}
        </button>
        {/* The notices the data ask for, together (owner, 2026-12-21): OSM and each terrain model. */}
        {credits.length > 0 && (
          <small
            className="chip attribution region-credits"
            title={credits.map((c) => c.text).join(' · ')}
          >
            {credits.map((c, k) => (
              <span key={c.text}>
                {k > 0 && ' · '}
                {c.url ? (
                  <a href={c.url} target="_blank" rel="noreferrer">
                    {c.text}
                  </a>
                ) : (
                  c.text
                )}
              </span>
            ))}
          </small>
        )}
      </div>
    </>
  );
}

/** Whether two loading statuses draw the same. */
const sameLoad = (a: LoadStatus, b: LoadStatus) =>
  a.stage === b.stage &&
  Math.round(a.fraction * 100) === Math.round(b.fraction * 100) &&
  a.stalled === b.stalled &&
  a.failed === b.failed &&
  a.gone === b.gone;

/** TASK-732: the loading status, docked over the map's bottom-left corner (not over the view): the
 * stage in words, announced politely, and a thin bar; "Done" for a moment once the view is complete
 * and the cars run, then gone. A stall or an error stays and says so. */
function LoadStatusChip({ status }: { status: LoadStatus }) {
  const state = status.failed ? 'failed' : status.stalled ? 'stalled' : status.stage;
  return (
    <div className="chip load-status" data-stage={status.stage} data-state={state}>
      <span role="status">{loadWords(status)}</span>
      <span
        className="load-bar"
        role="progressbar"
        aria-label="Loading the region"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(status.fraction * 100)}
      >
        <span style={{ transform: `scaleX(${status.fraction})` }} />
      </span>
    </div>
  );
}

/** TASK-712: a value's words (metres to the decimetre, a roof by its shape and what is mapped of
 * it). */
function valueWords(field: string, value: unknown): string {
  if (typeof value === 'number')
    return field === 'levels' ? String(value) : `${Math.round(value * 10) / 10} m`;
  if (field === 'roof' && value && typeof value === 'object') {
    const roof = value as NonNullable<BuildingPick['values']['roof']>;
    const parts: string[] = [roof.shape];
    if (roof.heightM !== undefined) parts.push(`${Math.round(roof.heightM * 10) / 10} m`);
    if (roof.levels !== undefined)
      parts.push(`${roof.levels} ${roof.levels === 1 ? 'level' : 'levels'}`);
    if (roof.orientation) parts.push(roof.orientation);
    if (roof.directionDeg !== undefined) parts.push(`${roof.directionDeg}°`);
    return parts.join(', ');
  }
  return String(value);
}

const FIELD_NAMES: Record<string, string> = {
  name: 'Name',
  sub: 'Type',
  heightM: 'Height',
  levels: 'Levels',
  minHeightM: 'Starts at',
  roof: 'Roof',
  'roof.colour': 'Roof colour',
  'roof.material': 'Roof material',
  colour: 'Colour',
  material: 'Material',
};

/** A value's source in a line: its name, how it was got and its date; the licence and the
 * attribution on hover. */
function SourceWords({ source }: { source: ValueSource | undefined }) {
  if (!source) return null;
  const words = [source.name, source.how, source.date].filter(Boolean).join(' · ');
  const title = [source.attribution, source.licence].filter(Boolean).join(' · ');
  return (
    <span className="facts-source" title={title} data-source={source.key}>
      {words}
      {source.confidence !== undefined && ` (${Math.round(source.confidence * 100)} %)`}
    </span>
  );
}

/** TASK-712: over the map's top while a building is picked in the 3D view: its name or ref, each
 * value the map stores and where each came from, as the follow panel; Close or Escape closes it. */
function BuildingPanel({ picked, onClose }: { picked: BuildingPick; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const { values, sources } = picked;
  const rows: [string, unknown][] = [];
  for (const field of VALUE_FIELDS) {
    if (field === 'name' || values[field] === undefined) continue;
    rows.push([field, values[field]]);
    if (field === 'roof') {
      if (values.roof?.colour) rows.push(['roof.colour', values.roof.colour]);
      if (values.roof?.material) rows.push(['roof.material', values.roof.material]);
    }
  }
  const osm = /^osm:(node|way|relation)\/(\d+)/.exec(picked.ref);
  return (
    <div
      className="map-follow map-facts"
      role="region"
      aria-label="Building"
      data-ref={picked.ref}
      data-tile={picked.tile ?? ''}
    >
      <div className="facts-head">
        <strong>{values.name ?? (picked.parent ? 'Building part' : 'Building')}</strong>{' '}
        {osm ? (
          <a
            className="facts-ref"
            href={`https://www.openstreetmap.org/${osm[1]}/${osm[2]}`}
            target="_blank"
            rel="noreferrer"
          >
            {picked.ref}
          </a>
        ) : (
          <span className="facts-ref">{picked.ref}</span>
        )}
        <CloseButton label="Close" onClick={onClose} />
      </div>
      {values.name && (
        <div className="facts-note">
          <SourceWords source={sources.name} />
        </div>
      )}
      {picked.parent && (
        <div className="facts-note">
          Part of {picked.parent.values.name ?? 'a building'}{' '}
          <span className="facts-ref">{picked.parent.ref}</span>
        </div>
      )}
      {rows.length > 0 ? (
        <dl className="facts-values">
          {rows.map(([field, value]) => (
            <div key={field} data-field={field}>
              <dt>{FIELD_NAMES[field] ?? field}</dt>
              <dd>
                {field.endsWith('colour') && (
                  <span className="facts-swatch" style={{ background: String(value) }} />
                )}
                {valueWords(field, value)} <SourceWords source={sources[field]} />
              </dd>
            </div>
          ))}
        </dl>
      ) : (
        <div className="facts-note">
          {picked.missing === 'no-facts'
            ? 'This release has no building facts.'
            : picked.missing === 'not-found'
              ? 'No facts for this building in its tile.'
              : 'Nothing mapped beyond its outline: the map draws it by rule.'}
        </div>
      )}
    </div>
  );
}

/** A selected vehicle's words before the view drew it. */
const before = (selected: FollowTarget): VehicleWords => {
  const text =
    selected.kind === 'aircraft'
      ? 'Aircraft'
      : selected.kind === 'train'
        ? 'Train'
        : `Car ${selected.id}`;
  return { text, name: text };
};

/** TASK-710: over the map's top while a vehicle is selected in the 3D view: what it is, where it
 * goes and its speed, Follow (or Chase and Stop while followed) and Close; after a followed
 * vehicle left the day's service, why, for a moment. As the app's follow panel (ui/follow-panel.tsx),
 * with the words the tiled layers give. */
function TiledFollowPanel({ ridden }: { ridden: VehicleWords | null }) {
  const selected = useAppStore((s) => followTargetOf(s.selection));
  const following = useAppStore((s) => followedOf(s) !== null);
  const chase = useAppStore((s) => s.followChase);
  const speedMps = useAppStore((s) => s.followSpeed);
  const note = useAppStore((s) => s.followNote);
  const view3D = useAppStore((s) => s.viewMode === '3d');
  useEffect(() => {
    if (!note) return;
    const timer = setTimeout(() => {
      if (useAppStore.getState().followNote === note) useAppStore.setState({ followNote: null });
    }, 6000);
    return () => clearTimeout(timer);
  }, [note]);
  const { getState } = useAppStore;
  if (!selected) {
    if (!note) return null;
    return (
      <div className="map-follow" role="status">
        <span>{note}</span>
        <CloseButton label="Dismiss" onClick={() => useAppStore.setState({ followNote: null })} />
      </div>
    );
  }
  return (
    <div className="map-follow" role="region" aria-label={following ? 'Following' : 'Vehicle'}>
      <FollowWhat words={ridden ?? before(selected)} />
      {note ? (
        <span className="follow-speed">{note}</span>
      ) : (
        speedMps !== null &&
        ridden && <span className="follow-speed">{speedWords(selected, speedMps)}</span>
      )}
      {following ? (
        <>
          {view3D && (
            <button
              className="map-button"
              aria-pressed={chase}
              title="Keep the camera behind the vehicle"
              onClick={() => getState().setFollowChase(!chase)}
            >
              Chase
            </button>
          )}
          <button
            className="map-button"
            title="Stop following · Escape"
            onClick={() => getState().stopFollow()}
          >
            Stop
          </button>
        </>
      ) : (
        <>
          {(view3D || selected.kind === 'vehicle') && (
            <button
              className="map-button"
              title="Follow with the camera"
              onClick={() => getState().startFollow(selected)}
            >
              Follow
            </button>
          )}
          <CloseButton label="Close" onClick={() => getState().select(null)} />
        </>
      )}
    </div>
  );
}

export function TiledApp(props: {
  name: string;
  base: string;
  atS: number;
  dayS: number;
  initialMode: ViewMode;
}) {
  useDocumentAppearance();
  useEffect(installShortcuts, []);
  useEffect(() => {
    document.title = `${props.name} · CityFlows`;
    void Promise.all([document.fonts.load('13px Arimo'), document.fonts.load('bold 13px Arimo')]);
  }, [props.name]);
  return (
    <div className="app">
      <TopBar title={props.name} />
      <main className="map-view" aria-label="Map">
        <TiledMap
          base={props.base}
          atS={props.atS}
          dayS={props.dayS}
          initialMode={props.initialMode}
        />
        <SidePanel />
      </main>
      <CommandMenu />
      <ShortcutSheet />
    </div>
  );
}

// Mounted on import (src/site/entry.ts imports this file for `?tiled`).
const query = new URLSearchParams(location.search);
const id = query.get('city') ?? 'a2';
const tiles =
  query.get('tiles') ||
  (import.meta.env.VITE_CITYFLOWS_TILED_TILES as string | undefined) ||
  'tiles/a2-lite/';
const view = query.get('view');
const atS = parseClock(query.get('at'), 7 * 3600 + 50 * 60);
// TASK-577: `&day=HH:MM` starts the day clock there; it is also the cars' start where they run
// then (the worker opens a time outside their window at the window's start).
const dayS = parseClock(query.get('day'), atS);
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <TiledApp
      name={tiledRegions.find((region) => region.id === id)?.name ?? id}
      base={new URL(tiles, location.href).href}
      atS={query.get('day') ? dayS : atS}
      dayS={dayS}
      initialMode={view === '2d' || view === '3d' ? view : useAppStore.getState().viewMode}
    />
  </StrictMode>,
);
