/** The globe turns slowly until the visitor does anything, once round at most. */
import type { Map as GlMap } from 'maplibre-gl';

const DEGREES_A_SECOND = 2.5;
/** One ease turns so far: the map goes the short way round, which a third of the globe always is. */
const LEG = 120;
const LEGS = 3;
const INPUTS = ['pointerdown', 'wheel', 'keydown', 'focusin'] as const;

export interface Turning {
  readonly on: boolean;
  stop(): void;
}

export function turnGlobe(map: GlMap, input: EventTarget = window): Turning {
  let legs = 0;
  const leg = () => {
    if (legs++ === LEGS) return stop();
    const { lng, lat } = map.getCenter();
    map.easeTo({
      center: [lng - LEG, lat],
      duration: (LEG / DEGREES_A_SECOND) * 1000,
      easing: (t) => t,
    });
  };
  const turning = { on: true, stop };
  function stop() {
    if (!turning.on) return;
    turning.on = false;
    map.off('moveend', leg);
    for (const name of INPUTS) input.removeEventListener(name, stop, true);
    map.stop();
  }
  for (const name of INPUTS) input.addEventListener(name, stop, true);
  map.on('moveend', leg);
  leg();
  return turning;
}
