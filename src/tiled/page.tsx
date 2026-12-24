import { StrictMode, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { Vec2 } from '../geo/vec2';
import { DEMO_CUTOFF_M, type DemoCameraPose } from '../render/demo-camera';
import { integratedGpu } from '../ui/gpu';
import { hostStats, type Credit } from './release';
import { createTiledView, type TiledStats, type TiledView, type ViewMode } from './view';

/**
 * Tiled region, phase B: the tiled page, `?city=<place>&tiled` (docs/decisions/
 * 2026-12-20-tiled-region.md). It opens without the project: the traffic's worker loads the core
 * from the tile host (`?tiles=<url>`), the view loads map tiles and cell packages from there, and
 * the page shows the clock, the speed, the counts, the demo camera and what is loaded. Phase C2: a
 * 2D or 3D view (`&view=3d`), the 3D one streaming the region's 3D tiles from the same host.
 */

declare global {
  interface Window {
    cityflowsTiled?: {
      hash: () => Promise<number>;
      timeS: () => number | null;
      pauseAt: (timeS: number) => Promise<void>;
      setDemoCamera: (pose: DemoCameraPose | null) => void;
      setView: (centre: Vec2, zoom: number) => void;
      setView3D: (centre: Vec2, zoom: number, pitch?: number, bearing?: number) => void;
      setMode: (mode: ViewMode) => void;
      resetFrameTimes: () => void;
      stats: () => TiledStats & { requestOrder: { map: string[]; cells: string[] } };
    };
  }
}

const SPEEDS = [1, 2, 5, 10, 30, 60];
/** The tile host by default: bench/tiles-serve.mjs on port 5366. */
const DEFAULT_HOST = 'http://localhost:5366/';

/** `7:50` or `07:50:30` as seconds of the day. */
function parseClock(text: string | null, fallbackS: number) {
  const parts = text?.split(':').map(Number);
  if (!parts?.length || parts.some((n) => !Number.isFinite(n))) return fallbackS;
  return (parts[0] ?? 0) * 3600 + (parts[1] ?? 0) * 60 + (parts[2] ?? 0);
}

const two = (n: number) => String(n).padStart(2, '0');
/** HH:MM:SS.d. */
function clock(timeS: number) {
  const tenths = Math.round(timeS * 10);
  const s = Math.floor(tenths / 10);
  return `${two(Math.floor(s / 3600))}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}.${tenths % 10}`;
}
const mb = (bytes: number) => `${(bytes / 1e6).toFixed(2)} MB`;
const count = (n: number) => n.toLocaleString('en');

/** The address's `view` as the mode: `&view=3d` or not. */
function showMode(mode: ViewMode) {
  const url = new URL(location.href);
  if (mode === '3d') url.searchParams.set('view', '3d');
  else url.searchParams.delete('view');
  // `tiled` stays a bare word (URLSearchParams would write `tiled=`).
  url.search = url.search.replace(/([?&])tiled=(?=&|$)/, '$1tiled');
  history.replaceState(history.state, '', url);
}

export function TiledPage({
  base,
  atS,
  initialMode,
}: {
  base: string;
  atS: number;
  initialMode: ViewMode;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const canvas3dRef = useRef<HTMLCanvasElement>(null);
  const viewRef = useRef<TiledView | null>(null);
  const [stats, setStats] = useState<TiledStats | null>(null);
  const [credits, setCredits] = useState<Credit[]>([]);

  useEffect(() => {
    const view = createTiledView(canvasRef.current!, canvas3dRef.current!, base, atS, initialMode);
    viewRef.current = view;
    void view.credits.then((list) => {
      if (viewRef.current === view) setCredits(list);
    });
    window.cityflowsTiled = {
      hash: view.hash,
      timeS: () => view.stats().timeS,
      pauseAt: view.pauseAt,
      setDemoCamera: view.setDemoCamera,
      setView: view.setView,
      setView3D: view.setView3D,
      setMode: (mode) => {
        view.setMode(mode);
        showMode(mode);
      },
      resetFrameTimes: view.resetFrameTimes,
      stats: () => ({ ...view.stats(), requestOrder: view.requestOrder() }),
    };
    const timer = setInterval(() => setStats(view.stats()), 100);
    return () => {
      clearInterval(timer);
      delete window.cityflowsTiled;
      view.destroy();
      viewRef.current = null;
    };
  }, [base, atS, initialMode]);

  const send = (message: Parameters<TiledView['send']>[0]) => viewRef.current?.send(message);
  const s = stats;
  const camera = s?.camera;
  const mode = s?.mode ?? initialMode;
  const v3 = s?.view3d;
  const setMode = (next: ViewMode) => {
    viewRef.current?.setMode(next);
    showMode(next);
    if (viewRef.current) setStats(viewRef.current.stats());
  };
  return (
    <div style={{ position: 'fixed', inset: 0, overflow: 'hidden' }}>
      <canvas
        ref={canvasRef}
        style={{ width: '100%', height: '100%', display: 'block', touchAction: 'none' }}
        aria-label="Road network map"
      />
      <canvas
        ref={canvas3dRef}
        style={{ width: '100%', height: '100%', display: 'none', touchAction: 'none' }}
        aria-label="3D view"
      />
      {credits.length > 0 && (
        // The notices the data ask for, together (owner, 2026-12-21): OSM and each terrain model.
        <footer
          aria-label="Map data"
          style={{
            position: 'absolute',
            right: 8,
            bottom: 8,
            maxWidth: 'min(500px, calc(100% - 16px))',
            padding: '3px 8px',
            background: '#ffffff',
            border: '1px solid #c8c8c8',
            borderRadius: 6,
            font: '11px Arimo, Helvetica, Arial, sans-serif',
            color: '#1d1d1f',
            lineHeight: 1.4,
            zIndex: 7,
          }}
        >
          {credits.map((c) => (
            <div key={c.text}>
              {c.url ? (
                <a href={c.url} target="_blank" rel="noreferrer" style={{ color: 'inherit' }}>
                  {c.text}
                </a>
              ) : (
                c.text
              )}
            </div>
          ))}
        </footer>
      )}
      <section
        aria-label="Tiled traffic"
        style={{
          position: 'absolute',
          top: 12,
          left: 12,
          width: 250,
          padding: '8px 10px',
          background: '#ffffff',
          border: '1px solid #c8c8c8',
          borderRadius: 6,
          font: '12px Arimo, Helvetica, Arial, sans-serif',
          color: '#1d1d1f',
          lineHeight: 1.5,
          zIndex: 7,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <strong style={{ fontSize: 15, fontVariantNumeric: 'tabular-nums' }}>
            {s?.timeS != null ? clock(s.timeS) : s?.traffic === false ? 'No traffic' : 'Loading'}
          </strong>
          <button
            type="button"
            onClick={() => send({ type: s?.playing ? 'pause' : 'play' })}
            disabled={s?.timeS == null}
          >
            {s?.playing ? 'Pause' : 'Play'}
          </button>
          <select
            aria-label="Speed"
            value={s?.speed ?? 1}
            onChange={(e) => send({ type: 'speed', speed: Number(e.target.value) })}
          >
            {SPEEDS.map((x) => (
              <option key={x} value={x}>
                x{x}
              </option>
            ))}
          </select>
        </div>
        <div role="group" aria-label="View" style={{ display: 'flex', gap: 4, margin: '4px 0' }}>
          {(['2d', '3d'] as const).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={mode === m}
              onClick={() => setMode(m)}
              style={{
                flex: 1,
                font: 'inherit',
                padding: '2px 0',
                borderRadius: 6,
                border: '1px solid #c8c8c8',
                background: mode === m ? '#0064D1' : '#ffffff',
                color: mode === m ? '#ffffff' : '#1d1d1f',
              }}
            >
              {m.toUpperCase()}
            </button>
          ))}
        </div>
        {s?.error && <div style={{ color: '#c41e3a' }}>{s.error}</div>}
        <div>
          Cars on the road {count(s?.onRoad ?? 0)} · done {count(s?.done ?? 0)}
        </div>
        <div>
          Activated cells {s?.activated.length ? s.activated.map((c) => `C${c}`).join(' ') : 'none'}
        </div>
        <div>Puppets {count(s?.puppets ?? 0)}</div>
        <div>
          Camera {camera ? `${count(Math.round(camera.heightM))} m, ` : ''}
          {camera
            ? s?.aboveCutoff
              ? `above the ${count(DEMO_CUTOFF_M)} m cut-off`
              : `below the ${count(DEMO_CUTOFF_M)} m cut-off`
            : '-'}
          {camera && !s?.touring ? ' (by hand)' : ''}
        </div>
        <div style={{ marginTop: 6, borderTop: '1px solid #e0e0e0', paddingTop: 4 }}>
          <strong>Loaded</strong>
          <div>Core {s?.core ? mb(s.core.bytes) : '-'}</div>
          <div>Map tiles {s ? `${s.map.loaded} of ${s.map.total}, ${mb(s.map.bytes)}` : '-'}</div>
          <div>Cell packages {s ? `${s.cells.loaded}, ${mb(s.cells.bytes)}` : '-'}</div>
          {mode === '3d' && v3 && (
            <>
              <div>
                3D tiles {v3.near.shown} near, {v3.far.shown} far,{' '}
                {mb((v3.near.gzMB + v3.far.gzMB) * 1e6)}
              </div>
              {/* Whether the view is still coming in: a slow host's ground reads as loading, not
                  as missing. */}
              <div>
                {v3.packs && v3.packs.requests.active + v3.packs.requests.waiting > 0
                  ? `Loading ${count(v3.packs.requests.active + v3.packs.requests.waiting)} reads`
                  : 'Loaded for this view'}
              </div>
              <div>
                Geometry {count(Math.round(v3.geometryMB))} of {count(v3.budgetMB)} MB,{' '}
                {count(Math.round(v3.triangles / 1000))}k triangles
              </div>
              <div>
                Frame {v3.frameMs.median} ms (p95 {v3.frameMs.p95})
              </div>
            </>
          )}
          <div>JS heap {s?.heapMB != null ? `${count(s.heapMB)} MB` : '-'}</div>
          {v3 && integratedGpu(v3.gpu, navigator.userAgent) && (
            <div>
              Drawing on built-in graphics: if this computer has a graphics card, choose High
              performance for the browser in Windows Settings, System, Display, Graphics.
            </div>
          )}
          {/* What the tile host answered: a screenshot of the panel tells a host's refusals (rate
              limits), failures and missing byte ranges apart from a drawing fault. */}
          <div>
            Host {count(hostStats.requests)} requests, {count(hostStats.refused)} asked again,{' '}
            {count(hostStats.failed)} failed
            {hostStats.wholeFile ? `, ${count(hostStats.wholeFile)} without ranges` : ''}
          </div>
        </div>
        <div style={{ color: '#6e6e73', fontSize: 11 }}>
          Synthetic traffic, not observed traffic
        </div>
      </section>
    </div>
  );
}

// Mounted on import (src/site/entry.ts imports this file for `?tiled`).
const query = new URLSearchParams(location.search);
const base = query.get('tiles') ?? `${DEFAULT_HOST}${query.get('city') ?? 'luebeck-region'}/`;
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <TiledPage
      base={new URL(base, location.href).href}
      atS={parseClock(query.get('at'), 7 * 3600 + 50 * 60)}
      initialMode={query.get('view') === '3d' ? '3d' : '2d'}
    />
  </StrictMode>,
);
