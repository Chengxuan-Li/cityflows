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
import { useAppStore } from '../ui/store';
import { TopBar } from '../ui/top-bar';
import { shownVehicleLabels } from '../render/vehicle-labels';
import type { Credit } from './release';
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
  const [status, setStatus] = useState<{ loading: boolean; error: string | null }>({
    loading: true,
    error: null,
  });

  useEffect(() => {
    const view = createTiledView(canvasRef.current!, canvas3dRef.current!, base, atS, initialMode, {
      demo: false,
      dayS,
      vehicleLabels: vehicleLabelsRef.current!,
    });
    setView(view);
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
    // Fit region (the F key, the corner's button): the store counts the requests. TASK-594: the
    // vehicle labels' switches (Show).
    view.setVehicleLabels(shownVehicleLabels(getState().layers));
    const unFit = subscribe((state, before) => {
      if (state.fitRequest !== before.fitRequest) view.fit();
      if (state.layers !== before.layers) view.setVehicleLabels(shownVehicleLabels(state.layers));
    });
    const timer = setInterval(() => {
      const s = view.stats();
      setState({ run: runOf(s), gpu: s.view3d?.gpu ?? null });
      // TASK-587: a day's traffic shows at every time; a seek there reads the time's slice.
      const off =
        s.cars || s.startS === null || s.endS === null
          ? null
          : s.seeking
            ? s.day
              ? `Loading the car traffic at ${hhmm(s.dayTimeS)}…`
              : `Running the car traffic to ${hhmm(s.dayTimeS)}…`
            : `Car traffic runs ${hhmm(s.startS)}–${hhmm(s.endS)} only`;
      setCarsOff((was) => (was === off ? was : off));
      // A release without traffic (its geometry alone) has no clock to wait for.
      const loading = s.timeS === null && s.traffic !== false;
      setStatus((was) =>
        was.loading === loading && was.error === s.error ? was : { loading, error: s.error },
      );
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
      {status.loading && !status.error && (
        <p className="building-3d" role="status">
          Loading the region…
        </p>
      )}
      {status.error && (
        <div className="map-error" role="alert">
          {status.error}
        </div>
      )}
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
