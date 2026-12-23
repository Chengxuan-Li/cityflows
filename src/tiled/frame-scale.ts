import type { WebGLRenderer } from 'three';

/**
 * The tiled 3D view's resolution, opt-in (2026-12-23, A2 frame time): `&scale=<0.5 to 1>` draws
 * the frame at that share of the device's pixels; `&scale=auto` lowers it, to half at the least,
 * while the GPU's time a frame is over its budget, and raises it again once there is room. A lower
 * resolution is softer, so it is never the default. The GPU's time is read by timer queries where
 * the browser has them (EXT_disjoint_timer_query_webgl2), else the time between frames stands in.
 * Where a step down did not shorten the GPU's time (the frame is bound by its draws, not its
 * pixels, as on the lab server's GPU), it is undone and not tried again for a while.
 */

export type ScaleMode = { kind: 'fixed'; scale: number } | { kind: 'auto' } | null;

export function scaleMode(search: string): ScaleMode {
  const value = new URLSearchParams(search).get('scale');
  if (!value) return null;
  if (value === 'auto') return { kind: 'auto' };
  const scale = Number(value);
  return Number.isFinite(scale)
    ? { kind: 'fixed', scale: Math.min(1, Math.max(0.5, scale)) }
    : null;
}

/** Over this a frame the GPU is short of time; under the other it has room, ms. */
export const SCALE_HIGH_MS = 25;
export const SCALE_LOW_MS = 12;
export const SCALE_MIN = 0.5;
const STEP = 0.85;
/** A step down that left the time above this share of the time before it did not help. */
const HELPED = 0.92;
/** Frames between decisions, and decisions to wait after a step that did not help. */
const WINDOW = 30;
const HOLD = 30;

export interface ScaleState {
  scale: number;
  /** The median before the last step down (null: the last step was not down). */
  before: number | null;
  /** Decisions left to wait before trying a step down again. */
  hold: number;
}

/** The next decision from a window's median GPU time a frame, ms. */
export function nextScale(state: ScaleState, medianMs: number): ScaleState {
  if (state.before !== null && medianMs > state.before * HELPED)
    return { scale: Math.min(1, state.scale / STEP), before: null, hold: HOLD };
  if (medianMs > SCALE_HIGH_MS && state.scale > SCALE_MIN && state.hold <= 0)
    return { scale: Math.max(SCALE_MIN, state.scale * STEP), before: medianMs, hold: 0 };
  if (medianMs < SCALE_LOW_MS && state.scale < 1)
    return { scale: Math.min(1, state.scale / STEP), before: null, hold: state.hold - 1 };
  return { scale: state.scale, before: null, hold: state.hold - 1 };
}

/** Sets the renderer's pixel ratio by `mode`, given the device's (`base`); `around` draws a frame,
 * timed where the scale is automatic. */
export function createFrameScale(renderer: WebGLRenderer, mode: ScaleMode, base: number) {
  if (mode?.kind === 'fixed') renderer.setPixelRatio(base * mode.scale);
  if (mode?.kind !== 'auto') return { around: (draw: () => void) => draw(), scale: () => 1 };
  const gl = renderer.getContext() as WebGL2RenderingContext;
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2') as {
    TIME_ELAPSED_EXT: number;
    GPU_DISJOINT_EXT: number;
  } | null;
  let state: ScaleState = { scale: 1, before: null, hold: 0 };
  const times: number[] = [];
  const open: WebGLQuery[] = [];
  let last = 0;
  const take = (ms: number) => {
    times.push(ms);
    if (times.length < WINDOW) return;
    const median = [...times].sort((a, b) => a - b)[times.length >> 1]!;
    times.length = 0;
    const next = nextScale(state, median);
    if (next.scale !== state.scale) renderer.setPixelRatio(base * next.scale);
    state = next;
  };
  return {
    around(draw: () => void) {
      if (!ext) {
        const now = performance.now();
        if (last) take(now - last);
        last = now;
        draw();
        return;
      }
      const query = gl.createQuery()!;
      gl.beginQuery(ext.TIME_ELAPSED_EXT, query);
      try {
        draw();
      } finally {
        gl.endQuery(ext.TIME_ELAPSED_EXT);
        open.push(query);
      }
      const disjoint = gl.getParameter(ext.GPU_DISJOINT_EXT) as boolean;
      while (open.length && gl.getQueryParameter(open[0]!, gl.QUERY_RESULT_AVAILABLE)) {
        const done = open.shift()!;
        if (!disjoint) take((gl.getQueryParameter(done, gl.QUERY_RESULT) as number) / 1e6);
        gl.deleteQuery(done);
      }
    },
    scale: () => state.scale,
  };
}
