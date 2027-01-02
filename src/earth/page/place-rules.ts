/** Which rules the town is drawn with: the place's own, or what the visitor made of them. No page
 * here: rules-wire.ts shows it. */
import type { FetchTile, Rules } from '../contract';
import { decodeRules, encodeRules, plain, withChanged } from '../rules';
import { ruleNames } from '../rules/edit';
import type { rulesFor } from '../rules/regional';
import type { Place } from './address';
import { isChangeOf, sameValues, type Origin } from './whose';

/** Tiles of a place wait this long for the code of its region, ms from the choice. Most of it goes
 * by while the first tile is fetched and the camera flies. */
const PATIENCE_MS = 1000;

/** What the page knows of the rules on screen. */
export interface RulesState {
  /** The visitor's, while they differ from the place's. */
  changed?: Rules;
  /** Where the rules on screen came from; `link` until the place's own are known. */
  origin: Origin;
  /** What pasted rules were made from, where the visitor's agent was told of a set with a credit. */
  basis?: string;
  /** They are an agent's answer, or were made from one. */
  fromAgent?: boolean;
}

/** An agent's: the rules on screen with an edit made to them, or a whole set and its basis. */
export interface Answer {
  edited?: boolean;
  basis?: string;
}

type Codes = Pick<Place, 'country' | 'subdivision'>;

interface Options {
  /** The stream's. */
  setRules(rules: Rules): void;
  countryAt(lon: number, lat: number): Promise<Codes>;
  /** The regional sets, a file of their own. */
  regional(): Promise<{ rulesFor: typeof rulesFor }>;
  /** `own` or `changed` is another one now. */
  onNews(): void;
}

export class PlaceRules implements RulesState {
  /** The place's own rules, once its country and region are known, or known not to be found. */
  own?: Rules;
  changed?: Rules;
  origin: Origin = 'place';
  basis?: string;
  fromAgent?: boolean;
  /** The country and subdivision of the place, once found: the search's, or by the borders of the
   * building data. A view no one named has them too. */
  codes?: Codes;
  private choice = 0;
  /** Until this is done no tile is to be built. */
  private ready: Promise<void> = Promise.resolve();

  constructor(private readonly options: Options) {}

  /** What the address holds of them: nothing while they are the place's own. */
  get inAddress(): string | undefined {
    return this.changed && encodeRules(this.changed);
  }

  get state(): RulesState {
    const { changed, origin, basis, fromAgent } = this;
    return { changed, origin, basis, fromAgent };
  }

  /** The rules on screen as the town is drawn with them: the visitor's with what they changed of the
   * place's own named (`Rules.changed`, docs/building-types.md), since a changed rule goes before a
   * building's type. Two sets with the same values and other rules changed are drawn otherwise, so the
   * version, by which tiles are told apart, names them too. */
  get drawn(): Rules | undefined {
    const { changed, own } = this;
    if (!changed || !own) return changed ?? own;
    const next = withChanged(changed, own);
    if (!next.changed) return next;
    const which = next.changed.map((name) => ruleNames.indexOf(name).toString(36)).join('');
    return { ...next, version: `${next.version}.${which}` };
  }

  /** A place was chosen; `link` is what `inAddress` gave when the address was written, `known` the state
   * it was written of, where this tab still has it. */
  choose(at: { lon: number; lat: number }, place?: Place, link?: string, known?: RulesState) {
    const mine = ++this.choice;
    this.own = undefined;
    this.codes = undefined;
    this.changed = (link && decodeRules(link)) || undefined;
    this.origin = this.changed ? 'link' : 'place';
    this.basis = this.fromAgent = undefined;
    Object.assign(this, known);
    if (this.changed) this.options.setRules(this.changed);
    const settled = this.settle(mine, at, place);
    // Also with a link's rules: which of them count as changed is known with the place's own.
    this.ready = settled;
    this.options.onNews();
  }

  /** The visitor's rules now: a step of the panel or an edit, which leave them whose they were, or a
   * whole set that was pasted. */
  change(rules: Rules, answer?: Answer) {
    const { state } = this;
    if (this.own && sameValues(rules, this.own)) this.show({ origin: 'place' });
    else if (!answer) this.show({ ...state, changed: rules });
    else if (answer.edited) this.show({ ...state, changed: rules, fromAgent: true });
    else this.show({ changed: rules, origin: 'pasted', basis: answer.basis, fromAgent: true });
  }

  /** Exactly a state that was on screen at this place. */
  show({ changed, origin, basis, fromAgent }: RulesState) {
    Object.assign(this, { changed, origin, basis, fromAgent });
    this.options.setRules(this.drawn!);
    this.options.onNews();
  }

  /** The same fetch, whose tiles come when the place's rules are set: what is built from them stands
   * in the right look from the start. */
  first(fetchTile: FetchTile): FetchTile {
    return async (z, x, y, signal) => {
      const features = await fetchTile(z, x, y, signal);
      for (let waited; waited !== this.ready;) await (waited = this.ready);
      signal?.throwIfAborted();
      return features;
    };
  }

  /** Done when the rules are set; a region's code that comes later still changes them. */
  private async settle(mine: number, at: { lon: number; lat: number }, place?: Place) {
    const { countryAt, regional, setRules, onNews } = this.options;
    const found: Promise<Codes> = place?.subdivision
      ? Promise.resolve(place)
      : countryAt(at.lon, at.lat).catch(() => ({}));
    const late = new Promise<undefined>((done) => setTimeout(done, PATIENCE_MS));
    const choose = await regional().then(
      (sets) => sets.rulesFor,
      () => () => plain,
    );
    const take = (codes: Codes | undefined) => {
      if (mine !== this.choice) return;
      const { country, subdivision } = codes?.country ? codes : (place ?? {});
      const rules = choose(country, subdivision, place?.region, at);
      if (country) this.codes = { country, subdivision };
      if (!this.changed) setRules(rules);
      if (!codes) return;
      this.own = rules;
      if (this.changed && sameValues(this.changed, rules)) this.changed = undefined;
      if (!this.changed) this.origin = 'place';
      else {
        if (this.origin === 'link' && isChangeOf(this.changed, rules)) this.origin = 'moved';
        setRules(this.drawn!);
      }
      onNews();
    };
    const codes = await Promise.race([found, late]);
    take(codes);
    if (!codes) void found.then(take);
  }
}
