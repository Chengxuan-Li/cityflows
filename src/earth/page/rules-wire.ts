/** The rules on the page: the panel at the side, the count of what a change redrew, and what the
 * address holds of them. main.ts gives it the page's parts and tells it what happens. */
import './rules-wire.css';
import type { Map as GlMap } from 'maplibre-gl';
import { tileKey, type Camera, type FetchTile, type Rules, type StreamChange } from '../contract';
import { mountRulesPanel, type RulesPanel } from '../rules/panel';
import { countryAt } from '../tiles';
import type { Place } from './address';
import { ChangeCount } from './change-count';
import { tilesInView } from './footprint';
import { groundInView, middlesOf, type Middles } from './in-view';
import { mappedRoofs } from './mapped-roofs';
import { PlaceRules } from './place-rules';
import { sameValues, whose } from './whose';

/** The address follows a dragged slider when it rests: browsers refuse too many changes of it. */
const REST_MS = 300;
/** How long the button says that the link was copied. */
const COPIED_MS = 2500;

interface Parts {
  /** Where the panel goes. */
  element: HTMLElement;
  map: Pick<GlMap, 'on'>;
  /** The view, or the one a flight ends at. */
  camera(): Camera;
  setRules(rules: Rules): void;
  /** Writes the page's address anew. */
  keepAddress(): void;
  /** The address as it would be now, whole. */
  link(): string;
  /** Told the place's own rules, once known, and the visitor's while they differ. */
  onRules(own?: Rules, changed?: Rules): void;
}

const markup = `
  <div class="side-head">
    <button type="button" class="side-open" aria-expanded="false" aria-controls="side-body">
      Change the rules
    </button>
    <button type="button" class="side-link">Copy link</button>
    <p class="side-count" role="status"></p>
    <p class="side-mapped"></p>
    <p class="side-name"></p>
    <p class="side-credit"></p>
  </div>
  <div class="side-body" id="side-body">
    <button type="button" class="side-own">Reset to this place's own rules</button>
  </div>`;

const buildings = (n: number) => `${n.toLocaleString('en')} building${n === 1 ? '' : 's'}`;

export function wireRules({ element, map, camera, setRules, keepAddress, link, onRules }: Parts) {
  element.innerHTML = markup;
  const part = <T extends HTMLElement>(name: string) => element.querySelector<T>(`.side-${name}`)!;
  const count = new ChangeCount();
  let panel: RulesPanel | undefined;
  /** What the panel was last given: its own reset button goes back to that. */
  let given: Rules | undefined;
  /** Whether the next change is a new one, and not the next step of a dragged slider. */
  let fresh = true;
  let chosen = false;

  const regional = () => import('../rules/regional');
  // Its file is here before a place is chosen; what fails now is tried again then.
  regional().catch(() => {});
  const rules = new PlaceRules({ setRules, countryAt, regional, onNews: show });

  function show() {
    const { own, changed } = rules;
    onRules(own, changed);
    element.hidden = !own;
    if (!own) {
      given = undefined;
      return;
    }
    const now = changed ?? own;
    if (!given) {
      given = now;
      if (panel) panel.set(now);
      else panel = mountRulesPanel(part('body'), now, (next) => change(next));
      // An `r` that could not be read, or is the place's own, goes out of the address.
      keepAddress();
    }
    const { title, line = '' } = whose(now, rules.origin, own);
    part('name').textContent = title;
    part('credit').textContent = line;
    // Rules that came with the address are what the panel goes back to: this goes to the place's.
    part('own').hidden = sameValues(given, own);
  }

  /** Of each tile: where its buildings are, and which have a mapped roof. */
  const known = new Map<string, { middles: Middles; mapped: Set<string> }>();
  function tellMapped() {
    let [buildings, mapped] = [0, 0];
    const inView = groundInView(camera());
    for (const tile of tilesInView(camera())) {
      const of = known.get(tileKey(tile));
      for (const [ref, middle] of of?.middles ?? []) {
        if (!inView(tile, middle)) continue;
        buildings++;
        if (of!.mapped.has(ref)) mapped++;
      }
    }
    part('mapped').textContent = buildings
      ? `${mapped.toLocaleString('en')} of ${buildings.toLocaleString('en')} buildings in view have a mapped roof shape and keep it`
      : '';
  }

  const counted = () => {
    const inView = groundInView(camera());
    return count.in(tilesInView(camera()), (tile, id) => {
      const middle = known.get(tileKey(tile))?.middles.get(id);
      return !middle || inView(tile, middle);
    });
  };
  function tellCount() {
    tellMapped();
    const said = counted();
    const line = part('count');
    line.ariaBusy = `${!!said?.counting}`;
    line.textContent = !said
      ? ''
      : said.counting
        ? `Counting: ${buildings(said.changed)} changed in view so far`
        : `${said.atLeast ? 'At least ' : ''}${buildings(said.changed)} changed in view`;
  }

  let resting: ReturnType<typeof setTimeout> | undefined;
  function change(next: Rules, pasted = false) {
    if (fresh) count.begin();
    fresh = false;
    count.want(next.version);
    rules.change(next, pasted);
    tellCount();
    clearTimeout(resting);
    resting = setTimeout(keepAddress, REST_MS);
  }
  // A slider let go, a colour chosen, a button pressed: the panel has told of it by now.
  for (const type of ['change', 'click']) part('body').addEventListener(type, () => (fresh = true));

  /** Rules from elsewhere than the panel's controls: a change of its own, which the panel then
   * shows and its own reset goes back to. */
  function apply(next: Rules) {
    fresh = true;
    given = undefined;
    change(next, true);
    fresh = true;
  }
  part('own').addEventListener('click', () => rules.own && apply(rules.own));
  part('open').addEventListener('click', () => {
    const open = element.toggleAttribute('data-open');
    part('open').ariaExpanded = `${open}`;
    part('open').textContent = open ? 'Close' : 'Change the rules';
  });
  let saying: ReturnType<typeof setTimeout> | undefined;
  part('link').addEventListener('click', () => {
    void navigator.clipboard
      .writeText(link())
      .then(
        () => 'Link copied',
        () => 'Copy it from the address bar',
      )
      .then((said) => {
        part('link').textContent = said;
        clearTimeout(saying);
        saying = setTimeout(() => (part('link').textContent = 'Copy link'), COPIED_MS);
      });
  });

  /** The visitor chose a place, or an address names one. */
  function choose(at: { lon: number; lat: number }, place?: Place, inAddress?: string) {
    chosen = true;
    clearTimeout(resting);
    count.clear();
    rules.choose(at, place, inAddress);
    tellCount();
  }
  map.on('moveend', () => {
    const view = camera();
    // A town that was reached by hand, without a choice, has its region's rules too.
    if (!chosen && view.zoom >= view.minZoom) choose(view);
    tellCount();
  });

  return {
    choose,
    /** For the stream's `fetchTile`: see `PlaceRules.first`. */
    first(fetchTile: FetchTile): FetchTile {
      return rules.first(async (z, x, y, signal) => {
        const features = await fetchTile(z, x, y, signal);
        known.set(tileKey(features.tile), {
          middles: middlesOf(features),
          mapped: mappedRoofs(features),
        });
        return features;
      });
    },
    /** To be told of each change of the stream. */
    heard(change: StreamChange) {
      for (const tile of change.dropped) known.delete(tileKey(tile));
      count.heard(change);
      tellCount();
    },
    /** The address's `r`. */
    inAddress: () => rules.inAddress,
    /** The rules on screen; none before a place's are known. */
    shown: (): Rules | undefined => rules.changed ?? rules.own,
    /** The rules on screen, or the place's own, and whose they are. */
    told(this: void, before = false) {
      const { own, changed, origin } = rules;
      if (!own) return undefined;
      const now = before ? own : (changed ?? own);
      return { rules: now, whose: whose(now, now === own ? 'place' : origin, own) };
    },
    apply,
    /** What the last change did to the buildings in view; none before the first one here. */
    counted,
  };
}
