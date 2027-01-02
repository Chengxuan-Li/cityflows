/** The rules on the page: the panel at the side, the count of what a change redrew, the way back to
 * the states before, and what the address holds of them. main.ts gives it the page's parts and tells
 * it what happens. */
import './rules-wire.css';
import {
  tileKey,
  type Buildings,
  type Camera,
  type FetchTile,
  type Rules,
  type StreamChange,
} from '../contract';
import type { Mapped } from '../rules';
import { basisOf } from '../rules/origin';
import { mountRulesPanel, type RulesPanel } from '../rules/panel';
import { isPacked } from '../tiles/packed';
import { countryAt } from '../tiles/remote';
import type { Place } from './address';
import { AWAY_KM, awayKm } from './arrival';
import { ChangeCount } from './change-count';
import { copied } from './copy';
import { tilesInView } from './footprint';
import { buildingsOf, groundInView } from './in-view';
import { PlaceRules, type Answer } from './place-rules';
import { RulesHistory, type KeptHistory } from './rules-history';
import { undoKey } from './undo-keys';
import { sameValues, whose } from './whose';

/** The address follows a dragged slider when it rests: browsers refuse too many changes of it. */
const REST_MS = 300;
/** While tiles come the counts are told this often. */
const TELL_MS = 250;
/** Whoever comes this near by hand gets the rules of the place. */
export const RULES_ZOOM = 13;
/** How long the button says that the link was copied. */
const COPIED_MS = 2500;

interface Parts {
  /** Where the panel goes. */
  element: HTMLElement;
  /** The view, or the one a flight ends at. */
  camera(): Camera;
  setRules(rules: Rules): void;
  /** Writes the page's address anew. */
  keepAddress(): void;
  /** The address as it would be now, whole. */
  link(): string;
  /** Told the place's own rules, once known, and the visitor's while they differ. */
  onRules(own?: Rules, changed?: Rules): void;
  /** The visitor has moved away from the place by hand: it is not the page's any more. */
  onLeft(): void;
  /** Where the page's keys are heard. */
  keys: EventTarget;
  /** Whether the page shows a town: from the globe a change would not be seen. */
  atTown(): boolean;
}

/** What an address does not say of the rules on screen, for the page that opens next in this tab. */
export interface KeptRules extends KeptHistory {
  /** Where their place was chosen. */
  chosenAt: { lon: number; lat: number };
}

const markup = `
  <div class="side-head">
    <button type="button" class="side-open" aria-expanded="false" aria-controls="side-body">
      Change the rules
    </button>
    <button type="button" class="side-link">Copy link</button>
    <div class="side-says">
      <div class="side-history">
        <button type="button" class="side-undo" aria-keyshortcuts="Control+Z Meta+Z" disabled>Undo</button>
        <button type="button" class="side-redo" aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z Control+Y" disabled>Redo</button>
        <p class="side-done" role="status"></p>
      </div>
      <p class="side-count" role="status"></p>
      <p class="side-mapped"></p>
      <p class="side-name"></p>
      <button type="button" class="side-details" aria-expanded="false">Details</button>
      <p class="side-credit"></p>
    </div>
  </div>
  <div class="side-body" id="side-body">
    <button type="button" class="side-own">Reset to this place's own rules</button>
  </div>`;

const middleAt = ({ middles }: Buildings, i: number) => ({
  x: middles[2 * i]!,
  y: middles[2 * i + 1]!,
});

const buildings = (n: number) => `${n.toLocaleString('en')} building${n === 1 ? '' : 's'}`;

export function wireRules(parts: Parts) {
  const { element, camera, setRules, keepAddress, link, onRules, onLeft, keys, atTown } = parts;
  element.innerHTML = markup;
  const part = <T extends HTMLElement>(name: string) => element.querySelector<T>(`.side-${name}`)!;
  const count = new ChangeCount();
  let panel: RulesPanel | undefined;
  /** What the panel was last given: its own reset button goes back to that. */
  let given: Rules | undefined;
  /** Whether the next change is a new one, and not the next step of a dragged slider. */
  let fresh = true;
  /** The changes at this place, once its own rules are known. */
  let history: RulesHistory | undefined;
  let kept: KeptHistory | undefined;
  /** Where the rules' place was chosen. */
  let chosenAt: { lon: number; lat: number } | undefined;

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
    if (!history) {
      history = new RulesHistory(rules.state, own, kept);
      tellHistory();
    }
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

  /** Of each tile: where its buildings are, and what is mapped of them. */
  const known = new Map<string, Buildings & { at?: Map<string, number> }>();
  function mappedInView(): Mapped {
    const sum = { buildings: 0, height: 0, roof: 0, colour: 0 };
    const inView = groundInView(camera());
    for (const tile of tilesInView(camera())) {
      const of = known.get(tileKey(tile));
      for (let i = 0; i < (of?.refs.length ?? 0); i++) {
        if (!inView(tile, middleAt(of!, i))) continue;
        const bits = of!.mapped[i]!;
        sum.buildings++;
        if (bits & 1) sum.roof++;
        if (bits & 2) sum.height++;
        if (bits & 4) sum.colour++;
      }
    }
    return sum;
  }
  function tellMapped() {
    const { buildings, roof } = mappedInView();
    part('mapped').textContent = buildings
      ? `${roof.toLocaleString('en')} of ${buildings.toLocaleString('en')} buildings in view have a mapped roof shape and keep it`
      : '';
  }

  const counted = () => {
    const inView = groundInView(camera());
    return count.in(tilesInView(camera()), (tile, id) => {
      const of = known.get(tileKey(tile));
      if (!of) return true;
      of.at ??= new Map(of.refs.map((ref, i) => [ref, i]));
      const i = of.at.get(id);
      return i === undefined || inView(tile, middleAt(of, i));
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

  /** Once for all that comes in a moment: it goes through every building in view. */
  let telling: ReturnType<typeof setTimeout> | undefined;
  function tellSoon() {
    telling ??= setTimeout(() => {
      telling = undefined;
      tellCount();
    }, TELL_MS);
  }

  let resting: ReturnType<typeof setTimeout> | undefined;
  /** `did` is what the step is called; else it is called by what it changed. */
  function change(next: Rules, answer?: Answer, did?: string) {
    const more = !fresh;
    if (fresh) count.begin();
    fresh = false;
    rules.change(next, answer);
    // The version that the tiles are built with.
    count.want(rules.drawn!.version);
    history?.add(rules.state, { more, did });
    tellHistory();
    tellCount();
    keepSoon();
  }
  function keepSoon() {
    clearTimeout(resting);
    resting = setTimeout(keepAddress, REST_MS);
  }
  // A slider let go, a colour chosen, a button pressed: the panel has told of it by now.
  for (const type of ['change', 'click', 'keyup'])
    part('body').addEventListener(type, () => (fresh = true));
  // A slider tells of a change at each repeat of a key that is held: together they are one, like a drag.
  part('body').addEventListener('keydown', (event) => {
    const { repeat, key, target } = event as KeyboardEvent;
    if (repeat && /^(Arrow|Page)/.test(key) && (target as HTMLInputElement).type === 'range')
      fresh = false;
  });

  const undo = part<HTMLButtonElement>('undo');
  const redo = part<HTMLButtonElement>('redo');
  function tellHistory(done = '') {
    undo.disabled = !history?.canUndo;
    redo.disabled = !history?.canRedo;
    part('history').toggleAttribute('data-none', undo.disabled && redo.disabled);
    part('done').textContent = done;
  }
  /** One step back or forth: a change like any other for the count, the town and the address. */
  function go(way: 'undo' | 'redo') {
    const step = history?.[way]();
    if (!step) return false;
    fresh = true;
    given = step.state.changed ?? rules.own!;
    count.begin();
    setPanel(given);
    rules.show(step.state);
    count.want(rules.drawn!.version);
    tellHistory(`${way === 'undo' ? 'Undone' : 'Redone'}: ${step.did}`);
    tellCount();
    keepSoon();
    return true;
  }
  /** The panel makes its controls anew: the keyboard stays at the one it was at. */
  function setPanel(next: Rules) {
    const controls = () => [
      ...part('body').querySelectorAll<HTMLElement>('input, button, summary'),
    ];
    const at = controls().findIndex((control) => control.matches(':focus'));
    panel!.set(next);
    if (at >= 0) controls()[at]?.focus({ preventScroll: true });
  }
  for (const [way, button, other] of [
    ['undo', undo, redo],
    ['redo', redo, undo],
  ] as const)
    button.addEventListener('click', () => {
      // At the end of the way the keyboard goes on from the other button, not from nowhere.
      if (go(way) && button.disabled) other.focus();
    });
  keys.addEventListener('keydown', (event) => {
    const way = undoKey(event as KeyboardEvent);
    if (way && atTown() && go(way)) event.preventDefault();
  });

  /** Rules from elsewhere than the panel's controls: a change of its own, which the panel then
   * shows and its own reset goes back to. */
  function apply(next: Rules, answer: Answer | undefined, did: string) {
    fresh = true;
    given = undefined;
    change(next, answer, did);
    fresh = true;
  }
  part('own').addEventListener(
    'click',
    () => rules.own && apply(rules.own, undefined, 'reset to the place’s rules'),
  );
  part('open').addEventListener('click', () => {
    const open = element.toggleAttribute('data-open');
    part('open').ariaExpanded = `${open}`;
    part('open').textContent = open ? 'Close' : 'Change the rules';
  });
  // Only a phone has this button: the rest of what the head says of the rules.
  part('details').addEventListener('click', () => {
    part('details').ariaExpanded = `${element.toggleAttribute('data-details')}`;
  });
  let saying: ReturnType<typeof setTimeout> | undefined;
  part('link').addEventListener('click', () => {
    void copied(link()).then((done) => {
      part('link').textContent = done ? 'Link copied' : 'Copy it from the address bar';
      clearTimeout(saying);
      saying = setTimeout(() => (part('link').textContent = 'Copy link'), COPIED_MS);
    });
  });

  /** The visitor chose a place, or an address names one; `before`: as it was in this tab. */
  function choose(
    at: { lon: number; lat: number },
    place?: Place,
    inAddress?: string,
    before?: KeptRules,
  ) {
    kept = before;
    chosenAt = before?.chosenAt ?? at;
    clearTimeout(resting);
    count.clear();
    history = undefined;
    fresh = true;
    rules.choose(chosenAt, place, inAddress, before?.steps[before.at]?.state);
    tellHistory();
    tellCount();
  }
  const isAway = (view: { lon: number; lat: number }) =>
    chosenAt !== undefined && awayKm(chosenAt, view) > AWAY_KM;
  /** The map has come to rest. */
  function moved() {
    const view = camera();
    if (view.zoom >= RULES_ZOOM && (!chosenAt || isAway(view))) {
      if (chosenAt) onLeft();
      // A town that was reached by hand has its region's rules too; the visitor's own stay.
      choose(view, undefined, rules.inAddress);
    }
    tellCount();
  }

  return {
    choose,
    moved,
    /** Whether a view is of another place than the one chosen. */
    isAway,
    /** For the stream's `fetchTile`: see `PlaceRules.first`. */
    first(fetchTile: FetchTile): FetchTile {
      return rules.first(async (z, x, y, signal) => {
        const features = await fetchTile(z, x, y, signal);
        const buildings = isPacked(features) ? features.buildings : buildingsOf(features);
        known.set(tileKey(features.tile), { ...buildings });
        return features;
      });
    },
    /** To be told of each change of the stream. */
    heard(change: StreamChange) {
      for (const tile of change.dropped) known.delete(tileKey(tile));
      count.heard(change);
      tellSoon();
    },
    /** The address's `r`. */
    inAddress: () => rules.inAddress,
    /** The country and subdivision found for the place chosen, named or not. */
    codes: () => rules.codes,
    /** The rules on screen; none before a place's are known. */
    shown: (): Rules | undefined => rules.changed ?? rules.own,
    /** Those, as the town is drawn with them (`PlaceRules.drawn`). */
    drawn: (): Rules | undefined => rules.drawn,
    /** The rules on screen, or the place's own, and whose they are. */
    told(this: void, before = false) {
      const { own, changed, origin: from } = rules;
      if (!own) return undefined;
      const now = before ? own : (changed ?? own);
      const origin = now === own ? 'place' : from;
      const { fromAgent } = rules;
      return { rules: now, origin, fromAgent, whose: whose(now, origin, own) };
    },
    /** What the rules on screen were made from, for a proposal of them. */
    basis() {
      const now = rules.changed ?? rules.own;
      return now && (basisOf(now) ?? rules.basis);
    },
    /** For `choose` on the page that opens next; none before the place's own rules are known. */
    keep: (): KeptRules | undefined =>
      history &&
      chosenAt && { ...history.kept, chosenAt: { lon: chosenAt.lon, lat: chosenAt.lat } },
    /** Takes the last change back. */
    undo: () => void go('undo'),
    /** An agent's answer. `edited`: they are those on screen with an edit made to them, and stay whose
     * they were; else a whole set, made from `basis`. */
    apply: (next: Rules, edited = false, basis?: string) =>
      apply(next, { edited, basis }, 'agent’s answer'),
    /** How many buildings in view have what mapped. */
    mappedInView,
    /** What the last change did to the buildings in view; none before the first one here. */
    counted,
  };
}
