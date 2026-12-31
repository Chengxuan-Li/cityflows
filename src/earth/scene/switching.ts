/** What the visitor sets of the look, as the scenes take it: at once, but for the first switch from one
 * look to another. The graphics card's programs for it are compiled then and hold the page for seconds, so
 * that a word of it has to be painted before the scenes hear of the change. */
import type { LonLat } from '../../geo/projection';
import { foliageSeason, sceneLight, type VisualSettings } from '../../render/lighting';
import { useVisual } from '../../ui/lighting-store';
import { clockS } from './light';

interface Seen {
  /** The scene is on the page. */
  shown(): boolean;
  /** The place the light is for. */
  at(): LonLat;
  /** Ends when the scene draws in the style that was asked for last. */
  styled(): Promise<unknown>;
  /** Says what is on its way; nothing, that it is there. */
  say(what?: string): void;
}

/** The page answers again after so many frames in a row that took no longer, ms. */
const CALM = 4,
  CALM_MS = 100;

const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));

/** What the programs are made by: the settings that are no number, and what the light has at this hour. */
export function programsOf(visual: VisualSettings, origin: LonLat) {
  const { sunIntensity, windowGlow, lamps } = sceneLight(
    visual,
    clockS(visual, origin),
    undefined,
    origin,
  );
  const { style, allWhite, weather, shadows, shadowSoft, shadowResolution, casters } = visual;
  const { ambientOcclusion, bloom, water, waterScene, clouds, precipitation } = visual;
  const { surfaceWeather, seasonalTrees, sky, haze, focalBlur, toneMapping, renderScale } = visual;
  return JSON.stringify([
    ...[style, allWhite, weather, shadows, shadowSoft, shadowResolution, casters],
    ...[ambientOcclusion, bloom, water, waterScene, clouds, precipitation],
    ...[surfaceWeather, seasonalTrees, sky, haze, focalBlur, toneMapping, renderScale],
    ...[sunIntensity > 0, windowGlow > 0, lamps > 0, foliageSeason(visual, origin)],
  ]);
}

/** A look without a name of its own. */
const NEW = 'The new look';

/** What changed, as the panel names it. */
async function nameOf(from: VisualSettings, to: VisualSettings) {
  const fields = await import('../../ui/visual-fields');
  const { styleLabels, weatherLabels, seasonLabels } = fields;
  if (from.style !== to.style) return styleLabels[to.style];
  if (from.weather !== to.weather) return weatherLabels[to.weather];
  if (from.mode !== to.mode)
    return fields.modes('').find(({ value }) => value === to.mode)?.label ?? NEW;
  if (from.foliageSeason !== to.foliageSeason && to.foliageSeason !== 'auto')
    return seasonLabels[to.foliageSeason];
  const [was, is] = [from, to].map((visual) => fields.qualityState(visual, null));
  const quality = fields.presets.find(({ value }) => value === is!.preset);
  return was!.preset !== is!.preset && !is!.changed.length ? `${quality!.label} quality` : NEW;
}

export function switching({ shown, at, styled, say }: Seen) {
  let taken = useVisual.getState().visual;
  let waiting = false;
  /** The switch whose word stands. */
  let last = 0;
  const seen = new Set<string>();

  async function first(from: VisualSettings) {
    waiting = true;
    const id = ++last;
    say(await nameOf(from, useVisual.getState().visual).catch(() => NEW));
    // It is on the screen once the frame after its own begins.
    await frame();
    await frame();
    // More may have changed since.
    taken = useVisual.getState().visual;
    seen.add(programsOf(from, at()) + programsOf(taken, at()));
    waiting = false;
    // The scene has drawn in it by the frame after the next.
    await frame();
    await frame();
    await styled();
    for (let calm = 0, before = performance.now(); calm < CALM && id === last;) {
      await frame();
      const now = performance.now();
      calm = now - before < CALM_MS ? calm + 1 : 0;
      before = now;
    }
    if (id === last) say();
  }
  const stop = useVisual.subscribe(({ visual }) => {
    if (waiting) return;
    if (shown()) {
      const [from, to] = [programsOf(taken, at()), programsOf(visual, at())];
      if (from !== to && !seen.has(from + to)) return void first(taken);
    }
    taken = visual;
  });
  return { visual: () => taken, stop };
}
