/** The light, the weather and the quality of the town in the app's scene: the app's own settings, which the
 * visitor has for both pages (src/ui/lighting-store.ts), within what the device allows. */
import type { LonLat } from '../../geo/projection';
import {
  firstVisual,
  lightPlace,
  parseVisual,
  zoneOffset,
  type VisualSettings,
} from '../../render/lighting';
import { useVisual } from '../../ui/lighting-store';
import type { SharedLight } from '../page/address';

/** What the page allows on this device. */
export interface SceneLimits {
  /** The visitor's settings, as far as the scenes are to know of them (switching.ts). */
  visual(): VisualSettings;
  /** The side of the shadows' picture: 128 MB on the graphics card at 4096, 32 at 2048. */
  shadowPx: VisualSettings['shadowResolution'];
  shadows(): boolean;
  /** There is room for a picture drawn larger than the window: at twice its size each of the two scenes
   * holds four times the pixels. */
  fine: boolean;
}

/** The visitor's settings within the limits; the same object while neither changes, as the scene compares
 * them by that. */
export function lightWithin(limits: SceneLimits) {
  let asked: VisualSettings | undefined, had: boolean | undefined, given: VisualSettings;
  return () => {
    const visual = limits.visual();
    const shadows = limits.shadows();
    if (visual === asked && shadows === had) return given;
    [asked, had] = [visual, shadows];
    const { shadowResolution, renderScale } = visual;
    return (given = {
      ...visual,
      shadows: visual.shadows && shadows,
      shadowResolution: shadowResolution > limits.shadowPx ? limits.shadowPx : shadowResolution,
      renderScale: limits.fine ? renderScale : 1,
    });
  };
}

/** Clock follows the simulation's clock in the app. Here none runs: it is the time of day at the place now,
 * in seconds, by whole minutes. */
export function clockS(visual: VisualSettings, origin: LonLat, now = Date.now()) {
  if (visual.mode !== 'clock') return 0;
  const minute = Math.floor(now / 60_000);
  const minutes = minute + zoneOffset(lightPlace(visual, origin).timeZone, now);
  return (((minutes % 1440) + 1440) % 1440) * 60;
}

/** Whether the scene looks as the map under it does, whose blocks and ground have one light, that of a clear
 * day, and the colours of the Model city. Only then may one be seen beside the other. The map's sky is without
 * a cloud: the few of a clear day come with the scene's own sky, once the town has risen, but the many of a
 * partly cloudy one with the town, in one picture. */
export const likeTheMap = ({ mode, weather, clouds, style, allWhite }: VisualSettings) =>
  style === 'model' &&
  !allWhite &&
  mode === 'day' &&
  (weather === 'clear' || (weather === 'partlyCloudy' && !clouds));

/** What the plain town's trees are planted and coloured by. */
export const treesKey = (visual: VisualSettings) =>
  JSON.stringify([
    visual.speciesMix,
    visual.speciesMix === 'custom' && visual.kitWeights,
    visual.foliageSeason,
    visual.foliageSeason === 'auto' && visual.date,
    visual.foliageColour,
    visual.colourVariation,
    visual.seasonalTrees,
    visual.location,
  ]);

/** The light of a link, for this visit: it is kept with the visitor's settings only once they change
 * something themselves. */
export function takeLight({ time, weather }: SharedLight) {
  const { visual } = useVisual.getState();
  const hour = time?.includes(':') ? { mode: 'fixed', time } : { mode: time ?? firstVisual.mode };
  useVisual.setState({
    visual: parseVisual({ ...visual, ...hour, weather: weather ?? firstVisual.weather }),
  });
}

/** What a link says of the light: nothing where it is as a new visitor has it. */
export function sharedLight(): SharedLight {
  const { mode, time, weather } = useVisual.getState().visual;
  return {
    ...(mode !== firstVisual.mode && { time: mode === 'fixed' ? time : mode }),
    ...(weather !== firstVisual.weather && { weather }),
  };
}
