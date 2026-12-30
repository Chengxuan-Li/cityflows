/** The before-and-after slider: its button in the rules panel, the divider over the map and the two
 * names. What it compares is in comparison.ts. */
import './compare.css';
import type { Map as GlMap } from 'maplibre-gl';
import type { Camera, Rules, Stream } from '../contract';
import { Comparison } from './comparison';
import { FIRST_NAMES } from './map-style';
import { titleOf } from './rules-wire';
import { TownLayer } from './town-layer';

/** The divider's handle stays this far from the edges, CSS pixels. */
const EDGE_PX = 28;
/** An arrow key's step, a part of the width. */
const STEP = 0.02;
/** A side narrower than this has no room for its name. */
const NAME_PX = 130;
/** Beside less than this the search box is in the way of the name at the left. */
const SEARCH_PX = 620;

interface Parts {
  map: GlMap;
  /** The town on screen. */
  town: TownLayer;
  /** The rules panel (rules-wire.ts), which has made its parts. */
  panel: HTMLElement;
  camera(): Camera;
  stream(own: Rules): Stream;
  /** The side of the second shadow map, and whether it has shadows now. */
  shadowPx: number;
  shadows(): boolean;
}

const markup = `
  <p class="compare-name compare-before"><strong>Before:</strong> <span></span></p>
  <p class="compare-name compare-after"><strong>After:</strong> your rules</p>
  <div class="compare-divider" role="slider" tabindex="0" aria-label="Before and after"
    aria-valuemin="0" aria-valuemax="100"><span class="compare-handle"></span></div>`;

export function wireCompare({ map, town, panel, camera, stream, shadowPx, shadows }: Parts) {
  const box = document.createElement('div');
  box.className = 'compare';
  box.hidden = true;
  box.innerHTML = markup;
  map.getContainer().after(box);
  const divider = box.querySelector<HTMLElement>('.compare-divider')!;
  const button = document.createElement('button');
  Object.assign(button, { type: 'button', className: 'side-compare', hidden: true });
  panel.querySelector('.side-head')!.prepend(button);

  let before: TownLayer | undefined;
  const comparison = new Comparison({
    town,
    camera,
    stream,
    open() {
      before = new TownLayer({ id: 'town-before', beside: town, shadowPx, shadows });
      map.addLayer(before, FIRST_NAMES);
      return before;
    },
    close() {
      map.removeLayer(before!.id);
      before = undefined;
    },
    onNews: show,
  });

  let at = 0.5;
  /** How far the divider goes: not under the panel, where that stands at the side. */
  function limits() {
    const { width, height, left } = box.getBoundingClientRect();
    const side = panel.getBoundingClientRect();
    const beside = side.height > 0 && side.left - left > width / 2 && side.top < height / 2;
    return [EDGE_PX / width, ((beside ? side.left - left : width) - EDGE_PX) / width] as const;
  }
  function divide(to: number) {
    const [least, most] = limits();
    at = Math.min(most, Math.max(least, to));
    box.style.setProperty('--at', `${at * 100}%`);
    const left = at * box.clientWidth;
    box.toggleAttribute('data-low', left < SEARCH_PX);
    for (const [name, wide] of [
      ['before', left],
      ['after', box.clientWidth - left],
    ] as const)
      box.querySelector<HTMLElement>(`.compare-${name}`)!.hidden = wide < NAME_PX;
    const percent = Math.round(at * 100);
    divider.ariaValueNow = `${percent}`;
    divider.ariaValueText = `Before on the left ${percent} percent of the view`;
    comparison.divide(at);
  }

  function show() {
    const { state, possible, own } = comparison;
    button.hidden = !possible;
    button.textContent =
      state === 'on' ? 'Stop comparing' : state === 'off' ? 'Compare' : 'Preparing to compare';
    button.ariaPressed = `${state !== 'off'}`;
    if (own) box.querySelector('.compare-before span')!.textContent = titleOf(own, true);
    const opens = state === 'on' && box.hidden;
    box.hidden = state !== 'on';
    if (opens) divide(0.5);
  }
  show();

  button.addEventListener('click', () => comparison.toggle());
  divider.addEventListener('pointerdown', (event) => {
    divider.setPointerCapture(event.pointerId);
    divider.focus({ preventScroll: true });
    event.preventDefault();
  });
  divider.addEventListener('pointermove', (event) => {
    if (!divider.hasPointerCapture(event.pointerId)) return;
    const { left, width } = box.getBoundingClientRect();
    divide((event.clientX - left) / width);
  });
  const steps: Record<string, () => number> = {
    ...{ ArrowLeft: () => at - STEP, ArrowRight: () => at + STEP },
    ...{ Home: () => 0, End: () => 1 },
  };
  divider.addEventListener('keydown', (event) => {
    const to = steps[event.key]?.();
    if (to === undefined) return;
    event.preventDefault();
    divide(to);
  });
  map.on('resize', () => comparison.state === 'on' && divide(at));

  return {
    setRules: comparison.setRules.bind(comparison),
    setView: comparison.setView.bind(comparison),
    heard: comparison.heard.bind(comparison),
    /** For the page's own numbers. */
    report: () => ({ state: comparison.state, bytes: before?.report().bytes ?? 0 }),
  };
}
