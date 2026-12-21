import { useRef } from 'react';
import {
  lidarBudgets,
  lidarClasses,
  lidarColours,
  lidarSizes,
  only3D,
  overlayGroups,
  shadings,
  type DebugOverlay,
  type LidarColour,
} from '../render/debug-settings';
import { useDebug, useLidar } from './lighting-store';
import { useAppStore } from './store';

const count = (n: number) => n.toLocaleString('en');
const signed = (m: number) => `${m >= 0 ? '+' : '−'}${Math.abs(m).toFixed(2)} m`;

/** TASK-585: reads the chosen LAS files in a worker, placed in the open city's frame. */
async function openLidar(files: File[]) {
  const city = useAppStore.getState().session?.project.city;
  if (!city || !files.length) return;
  useLidar.setState({ loading: 'Reading', error: null });
  try {
    const { loadLidar } = await import('../render3d/lidar-points');
    const cloud = await loadLidar(files, city, (loading) => useLidar.setState({ loading }));
    if (!cloud.count) throw new Error('No point of these files lies in the city');
    useLidar.setState({ cloud, loading: null });
  } catch (error) {
    useLidar.setState({
      loading: null,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** TASK-585: survey points over the 3D scene, to compare roofs and canopy against them. */
function LidarGroup() {
  const lidar = useDebug((state) => state.debug.lidar);
  const setLidar = useDebug((state) => state.setLidar);
  const { cloud, loading, error, stats } = useLidar();
  const placed = useAppStore((state) => Boolean(state.session?.project.city.geo));
  const input = useRef<HTMLInputElement>(null);
  const present = cloud
    ? lidarClasses.filter((_, g) => cloud.tiles.some((t) => t.runs[g + 1]! > t.runs[g]!))
    : [];
  return (
    <fieldset className="debug-group">
      <legend>LiDAR</legend>
      <div className="debug-row">
        <button disabled={!placed || !!loading} onClick={() => input.current?.click()}>
          Open LiDAR (.las)…
        </button>
        {cloud && (
          <button onClick={() => useLidar.setState({ cloud: null, stats: null })}>Clear</button>
        )}
        <input
          ref={input}
          type="file"
          accept=".las"
          multiple
          hidden
          aria-label="LiDAR files"
          onChange={(event) => {
            const files = [...(event.currentTarget.files ?? [])];
            event.currentTarget.value = '';
            void openLidar(files);
          }}
        />
      </div>
      {!placed && <p className="muted">The city has no geographic reference.</p>}
      {loading && <p role="status">{loading}…</p>}
      {cloud && lidar.shown && !stats && <p role="status">Uploading…</p>}
      {error && <p role="alert">{error}</p>}
      {cloud && (
        <>
          <p className="muted">
            {count(cloud.count)} points in {cloud.files.length}{' '}
            {cloud.files.length === 1 ? 'file' : 'files'}
            {cloud.files.some((f) => f.kept < f.points) &&
              ` · ${count(cloud.files.reduce((n, f) => n + f.points - f.kept, 0))} outside the city`}
          </p>
          <label className="check-row">
            <input
              type="checkbox"
              checked={lidar.shown}
              onChange={(event) => setLidar({ shown: event.currentTarget.checked })}
            />
            LiDAR points
          </label>
          <div className="debug-row">
            Budget
            <select
              aria-label="Point budget"
              value={lidar.budget}
              onChange={(event) => setLidar({ budget: Number(event.currentTarget.value) })}
            >
              {lidarBudgets.map((n) => (
                <option key={n} value={n}>
                  {count(n)}
                </option>
              ))}
            </select>
          </div>
          <div className="debug-row">
            Size
            <select
              aria-label="Point size"
              value={lidar.size}
              onChange={(event) => setLidar({ size: Number(event.currentTarget.value) })}
            >
              {lidarSizes.map((n) => (
                <option key={n} value={n}>
                  {n} px
                </option>
              ))}
            </select>
          </div>
          <div className="debug-row">
            Colour
            <select
              aria-label="Point colour"
              value={lidar.colour}
              onChange={(event) => setLidar({ colour: event.currentTarget.value as LidarColour })}
            >
              {lidarColours.map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          {lidar.colour === 'height' && <p className="muted">Ground blue to 20 m red</p>}
          {lidar.colour === 'return' && (
            <p className="muted">Single blue · first green · last amber · between purple</p>
          )}
          {present.map(([key, label]) => (
            <label key={key} className="check-row">
              <input
                type="checkbox"
                checked={lidar.classes[key]}
                onChange={(event) =>
                  setLidar({ classes: { ...lidar.classes, [key]: event.currentTarget.checked } })
                }
              />
              {label}
            </label>
          ))}
          {stats && (
            <p className="muted" aria-label="LiDAR readout">
              Drawn {count(stats.drawn)}
              {Number.isFinite(stats.frameMs) && ` · frame ${stats.frameMs.toFixed(1)} ms`}
              <br />
              {stats.ground === 'survey'
                ? "Heights over the survey's own ground; waiting for the city's 3D build"
                : stats.ground === 'fitting'
                  ? 'Setting the points on the drawn ground…'
                  : `Survey heights ${signed(stats.offsetM)}${
                      stats.groundM === null
                        ? ''
                        : ` · its ground ${signed(stats.groundM)} from the drawn ground (median)`
                    }`}
            </p>
          )}
        </>
      )}
    </fieldset>
  );
}

/** TASK-400: the developer debug views, shown in the sidebar while developer tools are on. */
export function DebugSection() {
  const { debug, setDebug, setOverlay } = useDebug();
  const view3d = useAppStore((state) => state.viewMode === '3d');
  const hasRail = useAppStore((state) => Boolean(state.session?.compiled.rail));
  const hasAirside = useAppStore((state) => Boolean(state.session?.compiled.airside));
  const applies = (key: DebugOverlay) =>
    (view3d || !only3D.has(key)) &&
    (key !== 'railGraph' || hasRail) &&
    ((key !== 'airsideGraph' && key !== 'aircraft') || hasAirside);
  const shadingOptions = shadings.filter(([key]) => view3d || !only3D.has(key));
  return (
    <section className="debug-views" aria-label="Debug views">
      <div className="debug-rendered">
        <label className="check-row">
          <input
            type="checkbox"
            checked={debug.rendered}
            onChange={(event) => setDebug({ rendered: event.currentTarget.checked })}
          />
          Rendered view
        </label>
        <select
          aria-label="Shading"
          value={shadingOptions.some(([key]) => key === debug.shading) ? debug.shading : 'normal'}
          disabled={!debug.rendered}
          onChange={(event) =>
            setDebug({ shading: event.currentTarget.value as typeof debug.shading })
          }
        >
          {shadingOptions.map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </div>
      {debug.rendered && debug.shading === 'heights' && (
        <p className="muted">Low blue to high red · bridges cased, tunnels dashed</p>
      )}
      {debug.rendered && debug.shading === 'overdraw' && view3d && (
        <p className="muted">Blue: drawn once · red: 16 times or more</p>
      )}
      {overlayGroups.map(({ heading, overlays }) => {
        const shown = overlays.filter(([key]) => applies(key));
        if (!shown.length) return null;
        return (
          <fieldset key={heading} className="debug-group">
            <legend>{heading}</legend>
            {shown.map(([key, label]) => (
              <label key={key} className="check-row">
                <input
                  type="checkbox"
                  checked={debug.overlays[key]}
                  onChange={(event) => setOverlay(key, event.currentTarget.checked)}
                />
                {label}
              </label>
            ))}
          </fieldset>
        );
      })}
      {view3d && <LidarGroup />}
    </section>
  );
}
