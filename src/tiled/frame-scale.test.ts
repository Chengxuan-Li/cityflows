import { describe, expect, it } from 'vitest';
import { nextScale, scaleMode, SCALE_MIN, type ScaleState } from './frame-scale';

describe('the tiled view’s frame scale', () => {
  it('reads the page’s option', () => {
    expect(scaleMode('?scale=auto')).toEqual({ kind: 'auto' });
    expect(scaleMode('?scale=0.75')).toEqual({ kind: 'fixed', scale: 0.75 });
    expect(scaleMode('?scale=0.1')).toEqual({ kind: 'fixed', scale: 0.5 });
    expect(scaleMode('?look=1,2')).toBeNull();
  });

  it('steps down while the GPU is over its budget, to half at the least, and back up with room', () => {
    let state: ScaleState = { scale: 1, before: null, hold: 0 };
    // Each step shortens the GPU's time as the pixels go.
    for (let k = 0; k < 10; k++) state = nextScale(state, 120 * state.scale * state.scale);
    expect(state.scale).toBe(SCALE_MIN);
    for (let k = 0; k < 10; k++) state = nextScale(state, 8);
    expect(state.scale).toBe(1);
  });

  it('undoes a step that did not help, and waits before trying again', () => {
    let state: ScaleState = { scale: 1, before: null, hold: 0 };
    state = nextScale(state, 40);
    expect(state.scale).toBeLessThan(1);
    state = nextScale(state, 39);
    expect(state.scale).toBe(1);
    expect(state.hold).toBeGreaterThan(0);
    state = nextScale(state, 40);
    expect(state.scale).toBe(1);
  });
});
