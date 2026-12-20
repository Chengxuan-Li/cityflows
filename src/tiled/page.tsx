import { StrictMode, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { Vec2 } from '../geo/vec2';
import { DEMO_CUTOFF_M, type DemoCameraPose } from '../render/demo-camera';
import { createTiledView, type TiledStats, type TiledView } from './view';

/**
 * Tiled region, phase B: the tiled page, `?city=<place>&tiled` (docs/decisions/
 * 2026-12-20-tiled-region.md). It opens without the project: the traffic's worker loads the core
 * from the tile host (`?tiles=<url>`), the view loads map tiles and cell packages from there, and
 * the page shows the clock, the speed, the counts, the demo camera and what is loaded.
 */

declare global {
  interface Window {
    cityflowsTiled?: {
      hash: () => Promise<number>;
      timeS: () => number | null;
      pauseAt: (timeS: number) => Promise<void>;
      setDemoCamera: (pose: DemoCameraPose | null) => void;
      setView: (centre: Vec2, zoom: number) => void;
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

export function TiledPage({ base, atS }: { base: string; atS: number }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewRef = useRef<TiledView | null>(null);
  const [stats, setStats] = useState<TiledStats | null>(null);

  useEffect(() => {
    const view = createTiledView(canvasRef.current!, base, atS);
    viewRef.current = view;
    window.cityflowsTiled = {
      hash: view.hash,
      timeS: () => view.stats().timeS,
      pauseAt: view.pauseAt,
      setDemoCamera: view.setDemoCamera,
      setView: view.setView,
      stats: () => ({ ...view.stats(), requestOrder: view.requestOrder() }),
    };
    const timer = setInterval(() => setStats(view.stats()), 100);
    return () => {
      clearInterval(timer);
      delete window.cityflowsTiled;
      view.destroy();
      viewRef.current = null;
    };
  }, [base, atS]);

  const send = (message: Parameters<TiledView['send']>[0]) => viewRef.current?.send(message);
  const s = stats;
  const camera = s?.camera;
  return (
    <div style={{ position: 'fixed', inset: 0, overflow: 'hidden' }}>
      <canvas
        ref={canvasRef}
        style={{ width: '100%', height: '100%', display: 'block', touchAction: 'none' }}
        aria-label="Road network map"
      />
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
            {s?.timeS != null ? clock(s.timeS) : 'Loading'}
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
          <div>JS heap {s?.heapMB != null ? `${count(s.heapMB)} MB` : '-'}</div>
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
    />
  </StrictMode>,
);
