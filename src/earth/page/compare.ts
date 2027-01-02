/** The before-and-after slider: its button in the rules panel, the divider over the map and the two
 * names. What it compares is in comparison.ts. */
import './compare.css';
import type { Map as GlMap } from 'maplibre-gl';
import type { Camera, Rules, Stream } from '../contract';
import type { PlacesOnPage } from '../places/on-page';
import { Comparison } from './comparison';
import { FIRST_NAMES } from './map-style';
import { TownLayer, type BuildingAt } from './town-layer';
import { regionOf } from './whose';

/** The divider's handle stays this far from the edges, CSS pixels. */
const EDGE_PX = 28;
/** An arrow key's step, a part of the width. */
const STEP = 0.02;
/** Between a name and the divider, the edge of the view or the other name. */
const GAP_PX = 10;
/** Beside less than this the search box is in the way of the name at the left. */
const SEARCH_PX = 620;

interface Parts {
  map: GlMap;
  /** The town on screen. */
  town: TownLayer;
  /** The rules panel (rules-wire.ts), which has made its parts. */
  panel: HTMLElement;
  camera(): Camera;
  stream(own: Rules, hold: () => boolean): Stream;
  /** Whether "before" may be built before it is asked for, now. */
  ahead(): boolean;
  /** The side of the second shadow map, and whether it has shadows now. */
  shadowPx: number;
  shadows(): boolean;
  /** What draws the models of the place files (../places), once it is there. */
  dressed(): PlacesOnPage | undefined;
  /** The comparison or its rules are others. */
  onNews(): void;
}

const markup = `
  <p class="compare-name"></p>
  <p class="compare-name"></p>
  <div class="compare-divider" role="slider" tabindex="0" aria-label="Before and after"
    aria-valuemin="0" aria-valuemax="100"><span class="compare-handle"></span></div>`;

export function wireCompare({
  map,
  town,
  panel,
  camera,
  stream,
  ahead,
  shadowPx,
  shadows,
  onNews,
  dressed,
}: Parts) {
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
  let chosen: BuildingAt | undefined;
  const comparison = new Comparison({
    town,
    camera,
    stream,
    ahead,
    open() {
      before = new TownLayer({ id: 'town-before', beside: town, shadowPx, shadows });
      before.choose(chosen);
      map.addLayer(before, FIRST_NAMES);
      const [layer, places] = [before, dressed()];
      if (!places) return layer;
      return {
        add: (built) => void places.add(layer, built),
        remove: (tile) => places.remove(layer, tile),
        clipTo: (from, to) => layer.clipTo(from, to),
      };
    },
    close() {
      map.removeLayer(before!.id);
      before = undefined;
    },
    onNews() {
      show();
      onNews();
    },
  });

  /** The names at the top of the sides, each as long as its side has room for, and never cut. */
  const names = [...box.querySelectorAll<HTMLElement>('.compare-name')] as [
    HTMLElement,
    HTMLElement,
  ];
  let wordings: { text: string; width: number }[][] = [[], []];
  const write = (name: HTMLElement, text: string) => {
    const [side = '', of] = text.split(': ');
    const strong = document.createElement('strong');
    strong.textContent = of ? `${side}:` : side;
    name.replaceChildren(strong, of ? ` ${of}` : '');
  };
  function measure(own: Rules) {
    const whole = regionOf(own);
    wordings = [
      // The region without its country, then no name at all.
      [`Before: ${whole}`, `Before: ${whole.replace(/, [^,]*$/, '')}`, 'Before'],
      ['After: your rules', 'After'],
    ].map((texts, i) =>
      texts.map((text) => {
        write(names[i]!, text);
        return { text, width: Math.ceil(names[i]!.getBoundingClientRect().width) };
      }),
    );
  }
  function label(left: number, end: number) {
    const [before, after] = [left - 2 * GAP_PX, end - left - 2 * GAP_PX].map((room, i) => {
      const fits = wordings[i]!.find(({ width }) => width <= room) ?? wordings[i]!.at(-1)!;
      if (names[i]!.textContent !== fits.text) write(names[i]!, fits.text);
      return fits.width;
    }) as [number, number];
    // Beside a side that is narrower than its word, the other name makes room.
    const first = Math.max(GAP_PX, left - GAP_PX - before);
    const second = Math.min(end - GAP_PX - after, Math.max(left + GAP_PX, first + before + GAP_PX));
    names[0].style.left = `${Math.min(first, second - GAP_PX - before)}px`;
    names[1].style.left = `${second}px`;
  }

  let at = 0.5;
  /** Where the panel begins, where that stands at the side, else the width. */
  function besidePanel() {
    const { width, height, left } = box.getBoundingClientRect();
    const side = panel.getBoundingClientRect();
    const beside = side.height > 0 && side.left - left > width / 2 && side.top < height / 2;
    return beside ? side.left - left : width;
  }
  function divide(to: number) {
    const width = box.clientWidth,
      end = besidePanel();
    // Not under the panel.
    at = Math.min((end - EDGE_PX) / width, Math.max(EDGE_PX / width, to));
    box.style.setProperty('--at', `${at * 100}%`);
    const low = at * width < SEARCH_PX;
    box.toggleAttribute('data-low', low);
    // Up in the corner the names have the room above the panel too.
    label(at * width, low ? end : width);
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
    const opens = state === 'on' && box.hidden;
    box.hidden = state !== 'on';
    if (opens && own) {
      measure(own);
      divide(0.5);
    }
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
    get on() {
      return comparison.state === 'on';
    },
    /** The town "before", where it is what is seen at this part of the view's width. */
    beforeAt: (part: number) => (comparison.state === 'on' && part < at ? before : undefined),
    /** Tints a building in the town "before" as well. */
    choose(building?: BuildingAt) {
      chosen = building;
      before?.choose(building);
    },
    /** For the page's own numbers. */
    report: () => ({ state: comparison.state, bytes: before?.report().bytes ?? 0 }),
  };
}
