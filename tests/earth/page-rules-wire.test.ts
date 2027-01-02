import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { frameOf, type Camera, type Rules, type TileBuilt } from '../../src/earth/contract';
import { tilesInView } from '../../src/earth/page/footprint';
import { groundInView } from '../../src/earth/page/in-view';
import { wireRules, type KeptRules } from '../../src/earth/page/rules-wire';
import { applyEdit, decodeRules, encodeRules, named, validateRules } from '../../src/earth/rules';
import { packTerms } from '../../src/earth/rules/credit';
import { rulesFor } from '../../src/earth/rules/regional';
import type { ContextAreaFeature } from '../../src/schema/city';

/** The panel's controls, without a page: what it was given, and a way to change a rule in it. */
const panel = vi.hoisted(() => ({
  given: [] as unknown[],
  change: undefined as ((rules: Rules) => void) | undefined,
}));
/** The borders, without the network. */
vi.mock('../../src/earth/tiles/remote', () => ({
  countryAt: (lon: number) =>
    Promise.resolve(
      lon > 100 ? { country: 'JP', subdivision: 'JP-13' } : { country: 'DE', subdivision: 'DE-BW' },
    ),
}));
vi.mock('../../src/earth/rules/panel', () => ({
  mountRulesPanel: (_: unknown, rules: Rules, onChange: (rules: Rules) => void) => {
    panel.given.push(rules);
    panel.change = onChange;
    return { set: (next: Rules) => panel.given.push(next), remove: () => {} };
  },
}));

/** As much of an element as the wire uses. */
class Part extends EventTarget {
  hidden = false;
  textContent = '';
  innerHTML = '';
  ariaBusy = '';
  ariaExpanded = '';
  disabled = false;
  private readonly parts = new Map<string, Part>();
  querySelector(name: string) {
    return this.parts.get(name) ?? this.parts.set(name, new Part()).get(name)!;
  }
  querySelectorAll() {
    return [];
  }
  private readonly attributes = new Set<string>();
  hasAttribute(name: string) {
    return this.attributes.has(name);
  }
  toggleAttribute(name: string, on = !this.attributes.has(name)) {
    if (on) this.attributes.add(name);
    else this.attributes.delete(name);
    return on;
  }
  focus() {}
}

beforeEach(() => {
  panel.given.length = 0;
  vi.useFakeTimers();
});
afterEach(() => void vi.useRealTimers());

const own = rulesFor('DE', 'DE-BW');
const view: Camera = {
  ...{ lon: 7.8494, lat: 47.9961, zoom: 14, bearingDeg: 0, pitchDeg: 0 },
  ...{ widthPx: 800, heightPx: 600, minZoom: 13.5 },
};

/** The rules of Freiburg on a page with one tile, which is built again at each change: three
 * buildings, of which two follow the height. */
async function setUp(link?: string, before?: KeptRules) {
  const element = new Part();
  const tiles = tilesInView(view);
  let now = view;
  const onLeft = vi.fn();
  const keys = new EventTarget();
  const page = { atTown: true };
  /** The map comes to rest there. */
  const move = async (to: Partial<Camera>) => {
    now = { ...now, ...to };
    wire.moved();
    await vi.advanceTimersByTimeAsync(0);
  };
  const built = (rules: Rules, at: TileBuilt['tile']): TileBuilt => ({
    ...{ tile: at, frame: frameOf(at), rules: rules.version, meshes: [], bytes: 0, transfer: [] },
    ...{ ids: ['a', 'b', 'c'] },
    drawn: new Uint32Array([1, rules.defaultHeightM * 10, rules.defaultHeightM * 10]),
  });
  const nothing = { added: [], rebuilt: [], dropped: [], failed: [] };
  const setRules = vi.fn<(rules: Rules) => void>();
  const addresses: (string | undefined)[] = [];
  const wire = wireRules({
    element: element as unknown as HTMLElement,
    camera: () => now,
    setRules,
    keepAddress: () => void addresses.push(wire.inAddress()),
    link: () => '',
    onRules: () => {},
    onLeft,
    keys,
    atTown: () => page.atTown,
  });
  wire.choose(view, { name: 'Freiburg', country: 'DE', subdivision: 'DE-BW' }, link, before);
  await vi.dynamicImportSettled();
  await vi.advanceTimersByTimeAsync(0);
  // The three stand in the west, in the middle and in the east of each tile.
  const fetchTile = wire.first((z, x, y) => {
    const tile = { z, x, y };
    const frame = frameOf(tile);
    const features = ['a', 'b', 'c'].map((ref, i): ContextAreaFeature => {
      const at = { x: (i - 1) * 0.3 * frame.sideM, y: 0 };
      return { kind: 'area', class: 'building', ref, rings: [[at, at, at]] } as const;
    });
    return Promise.resolve({ tile, frame, features, source: 'overture', release: 'test' });
  });
  await Promise.all(tiles.map(({ z, x, y }) => fetchTile(z, x, y)));
  const added = tiles.map((at) => built(own, at));
  wire.heard({ ...nothing, added, buildingsChanged: 0, pending: 0 });
  /** The stream has built all tiles again with the last rules it was given. */
  const rebuild = () => {
    const rebuilt = tiles.map((at) => built(setRules.mock.lastCall![0], at));
    wire.heard({ ...nothing, rebuilt, buildingsChanged: 0, pending: 0 });
  };
  /** Of `b` and `c`, those in view. */
  const changed = () => {
    const sees = groundInView(now);
    return tilesInView(now).flatMap((at) =>
      [0, 0.3].filter((east) => sees(at, { x: east * frameOf(at).sideM, y: 0 })),
    ).length;
  };
  return { wire, element, setRules, addresses, rebuild, move, onLeft, changed, keys, page };
}
const higher = (heightM: number) => named({ ...own, name: 'pasted', defaultHeightM: heightM });

it('applies rules from elsewhere as a change in the panel', async () => {
  const seen = [];
  for (const how of ['panel', 'apply'] as const) {
    const { wire, element, setRules, addresses, rebuild, changed } = await setUp();
    expect([wire.shown(), wire.counted()]).toEqual([own, undefined]);
    const next = higher(20);
    if (how === 'panel') panel.change!(next);
    else wire.apply(next);
    // As they are drawn: with what was changed of the place's own named.
    expect(setRules).toHaveBeenLastCalledWith(wire.drawn());
    expect(wire.drawn()).toMatchObject({ ...next, version: `${next.version}.0` });
    expect(wire.shown()).toEqual(next);
    expect(wire.counted()).toEqual({ changed: 0, counting: true });
    rebuild();
    expect(wire.counted()).toEqual({ changed: changed(), counting: false });
    await vi.advanceTimersByTimeAsync(1000);
    expect(decodeRules(addresses.at(-1)!)).toEqual({ ...next, credit: undefined });
    seen.push([element.querySelector('.side-count').textContent, addresses.at(-1)]);
    // The panel knows its own change already.
    expect(panel.given.at(-1)).toEqual(how === 'panel' ? own : next);
  }
  expect(seen[1]).toEqual(seen[0]);
});

it("goes back to the place's own rules afterwards, as a change of its own", async () => {
  const { wire, element, setRules, addresses, rebuild, changed } = await setUp();
  const reset = element.querySelector('.side-own');
  expect(reset.hidden).toBe(true);
  // In the middle of a dragged slider: what was dragged is no part of what is applied.
  panel.change!(higher(10));
  rebuild();
  wire.apply(higher(20));
  rebuild();
  expect(reset.hidden).toBe(false);
  panel.change!(higher(30));
  rebuild();
  reset.dispatchEvent(new Event('click'));
  expect(setRules).toHaveBeenLastCalledWith(own);
  rebuild();
  expect(wire.counted()).toEqual({ changed: changed(), counting: false });
  expect([wire.shown(), panel.given.at(-1), reset.hidden]).toEqual([own, own, true]);
  await vi.advanceTimersByTimeAsync(1000);
  expect(addresses.at(-1)).toBeUndefined();
});

it('counts what is in view, and anew when the view moves', async () => {
  const { wire, element, rebuild, move, changed } = await setUp();
  panel.change!(higher(20));
  rebuild();
  const far = changed();
  expect(far).toBeGreaterThan(1);
  // At street level, over one building's middle: whole tiles would still say two for each.
  const [tile] = tilesInView(view);
  const { lon, lat } = frameOf(tile!);
  await move({ lon, lat, zoom: 19 });
  expect(changed()).toBe(1);
  expect(wire.counted()).toEqual({ changed: 1, counting: false });
  expect(element.querySelector('.side-count').textContent).toBe('1 building changed in view');
  expect(element.querySelector('.side-mapped').textContent).toMatch(/^0 of 1 buildings in view/);
});

const tokyo = { lon: 139.7671, lat: 35.6812 };

it('leaves the place, and takes the rules of the new one, when moved far by hand', async () => {
  const { wire, element, setRules, move, onLeft } = await setUp();
  const said = () => element.querySelector('.side-name').textContent;
  // About town, and from far out, it stays.
  await move({ lon: view.lon + 0.1 });
  await move({ zoom: 5 });
  await move(tokyo);
  expect(onLeft).not.toHaveBeenCalled();
  expect(wire.isAway(tokyo)).toBe(true);
  expect(said()).toBe(regional);
  await move({ zoom: 16 });
  expect(onLeft).toHaveBeenCalledTimes(1);
  expect(wire.isAway(tokyo)).toBe(false);
  expect(setRules).toHaveBeenLastCalledWith(rulesFor('JP', 'JP-13'));
  expect(said()).toBe('Regional style: Kanto');
  await move({ zoom: 17 });
  expect(onLeft).toHaveBeenCalledTimes(1);
});

it("keeps the visitor's own rules when moved far by hand", async () => {
  const { wire, element, setRules, move, onLeft } = await setUp();
  const mine = higher(20);
  panel.change!(mine);
  await move(tokyo);
  expect(onLeft).toHaveBeenCalledTimes(1);
  expect(setRules.mock.lastCall![0]).toMatchObject({ defaultHeightM: 20 });
  expect(wire.shown()).toMatchObject({ defaultHeightM: 20 });
  expect(decodeRules(wire.inAddress()!)).toMatchObject({ defaultHeightM: 20 });
  element.querySelector('.side-own').dispatchEvent(new Event('click'));
  expect(wire.shown()).toEqual(rulesFor('JP', 'JP-13'));
});

it('says where the link is when the page has no clipboard', async () => {
  const { element } = await setUp();
  vi.stubGlobal('navigator', {});
  element.querySelector('.side-link').dispatchEvent(new Event('click'));
  await vi.advanceTimersByTimeAsync(0);
  expect(element.querySelector('.side-link').textContent).toBe('Copy it from the address bar');
  vi.unstubAllGlobals();
});

/** A file that says all that a regional set says of itself, with other values. */
const copied = () => {
  const read = validateRules({
    ...packTerms,
    name: own.name,
    defaultHeightM: 30,
    roofShapes: { pyramidal: 1 },
    roofColours: [{ colour: '#ff00ff' }],
    wallColours: [{ colour: '#00ff00' }],
  });
  if (!read.ok) throw new Error(read.errors.join());
  return read.rules;
};
const given = `source given: ${packTerms.source}, ${packTerms.licence}`;
const claim = `says: by ${packTerms.author}; ${given}`;
const theirs = `${own.name} (a visitor’s)`;
const regional = `Regional style: ${own.name}`;

it('opens and closes what a phone keeps behind "Details"', async () => {
  const { element } = await setUp();
  const details = element.querySelector('.side-details');
  for (const open of [true, false]) {
    details.dispatchEvent(new Event('click'));
    expect(element.hasAttribute('data-details')).toBe(open);
    expect(details.ariaExpanded).toBe(`${open}`);
  }
});

it('titles rules by where they came from, whatever they claim', async () => {
  const { wire, element } = await setUp();
  const said = () =>
    ['.side-name', '.side-credit'].map((n) => element.querySelector(n).textContent);
  expect(said()).toEqual([regional, packTerms.credit]);
  panel.change!(named({ ...own, name: `${own.name} (changed)`, roofPitchDeg: 60 }));
  expect(said()).toEqual([`${regional} (changed)`, packTerms.credit]);

  wire.apply(copied());
  expect(said()).toEqual([`Pasted rules: ${theirs}`, claim]);
  // For the building's card.
  expect(wire.told()!.whose.name).toBe(`${own.name} (a visitor’s rules)`);
  expect(wire.told(true)!.whose.name).toBe(own.name);
  // Even if a file got through with the library's credit and the set's very name.
  wire.apply({ ...copied(), ...packTerms, name: own.name, roofPitchDeg: 50 });
  expect(said()).toEqual([`Pasted rules: ${own.name}`, claim]);
  // Nor with its version, which is short enough to be matched.
  wire.apply({ ...copied(), ...packTerms, name: own.name, version: own.version });
  expect(said()).toEqual([`Pasted rules: ${own.name}`, claim]);
  // A slider moved in them makes them no more ours.
  panel.change!(
    named({ ...copied(), ...packTerms, name: `${theirs} (changed)`, roofPitchDeg: 60 }),
  );
  expect(said()).toEqual([`Pasted rules: ${theirs} (changed)`, claim]);

  element.querySelector('.side-own').dispatchEvent(new Event('click'));
  expect(said()).toEqual([regional, packTerms.credit]);
});

it('does so for the rules of a link, by their values', async () => {
  const said = async (rules: Rules) => {
    const { wire } = await setUp(encodeRules(rules));
    const { title, line } = wire.told()!.whose;
    return [title, line];
  };
  const moved = named({ ...own, name: `${own.name} (changed)`, defaultHeightM: 20 });
  // The source is told, as its licence asks.
  expect(await said(moved)).toEqual([`${regional} (changed)`, given]);
  // The place's name is not taken from the link.
  expect(await said({ ...moved, name: 'Official' })).toEqual([`${regional} (changed)`, given]);
  expect(await said(copied())).toEqual([`Rules from a visitor: ${theirs}`, claim]);
  const other = rulesFor('FR', 'FR-BRE');
  expect(await said(other)).toEqual([`Regional style: ${other.name}`, packTerms.credit]);
});

describe('undo and redo', () => {
  /** The page with what a visitor does there. */
  async function open(link?: string, before?: KeptRules) {
    const page = await setUp(link, before);
    const { wire, element, keys } = page;
    const body = element.querySelector('.side-body');
    const button = (way: string) => element.querySelector(`.side-${way}`);
    return {
      ...page,
      /** A slider dragged over these, let go at the last. */
      drag(...steps: Rules[]) {
        steps.forEach((rules) => panel.change!(rules));
        body.dispatchEvent(new Event('change'));
      },
      press: (way: string) => button(way).dispatchEvent(new Event('click')),
      /** Whether the page took the key for itself. */
      key(key: string, { at = {}, ...held }: Partial<KeyboardEvent> & { at?: object } = {}) {
        const event = new Event('keydown', { cancelable: true });
        Object.assign(event, { key, ctrlKey: false, metaKey: false, ...held });
        event.composedPath = () => [at as EventTarget];
        return !keys.dispatchEvent(event);
      },
      can: () => [!button('undo').disabled, !button('redo').disabled],
      said: () => element.querySelector('.side-done').textContent,
      /** All that the visitor and a shared link get of the state. */
      state: () => ({
        told: wire.told(),
        version: wire.shown()!.version,
        address: wire.inAddress(),
        drawn: page.setRules.mock.lastCall![0],
        title: element.querySelector('.side-name').textContent,
        line: element.querySelector('.side-credit').textContent,
      }),
    };
  }
  const moved = (values: Partial<Rules>, from = own) =>
    named({ ...from, name: `${from.name} (changed)`, ...values });

  const edited = (rules: Rules) =>
    applyEdit(rules, { set: { roofPitchDeg: 48 }, why: 'Snow', evidence: 'estimate' });

  it('takes ten mixed changes back and forth exactly', async () => {
    const page = await open();
    const { wire, element, addresses, drag, press, state, can } = page;
    const states = [state()];
    const answer = copied();
    const changes: (() => void)[] = [
      () => drag(...[11, 12, 13].map((defaultHeightM) => moved({ defaultHeightM }))),
      () => drag(moved({ defaultHeightM: 13, roofColours: [{ colour: '#ff8800', share: 1 }] })),
      () => drag(...[30, 40].map((roofPitchDeg) => moved({ defaultHeightM: 13, roofPitchDeg }))),
      () => wire.apply(answer),
      () => drag(moved({ defaultHeightM: 31 }, answer), moved({ defaultHeightM: 32 }, answer)),
      // The panel's own reset: to what it was last given.
      () => drag(answer),
      () => element.querySelector('.side-own').dispatchEvent(new Event('click')),
      () => drag(moved({ apartmentRoofShapes: { flat: 1 } })),
      () => wire.apply(rulesFor('FR', 'FR-BRE')),
      // An answer that changes some of the rules on screen, and says why.
      () => wire.apply(edited(wire.shown()!), true),
    ];
    for (const change of changes) {
      change();
      states.push(state());
    }
    expect(new Set(states.map(({ address }) => address)).size).toBe(9);
    for (const [way, order] of [
      ['undo', states.slice(0, -1).reverse()],
      ['redo', states.slice(1)],
      ['undo', states.slice(0, -1).reverse()],
    ] as const) {
      for (const before of order) {
        press(way);
        expect(state()).toEqual(before);
        expect(panel.given.at(-1)).toBe(wire.shown());
        await vi.advanceTimersByTimeAsync(1000);
        expect(addresses.at(-1)).toBe(before.address);
      }
      expect(can()).toEqual(way === 'undo' ? [false, true] : [true, false]);
    }
    expect(wire.inAddress()).toBeUndefined();
  });

  it('says what it did, and counts what that redrew', async () => {
    const { drag, press, said, can, rebuild, wire, changed } = await open();
    expect(can()).toEqual([false, false]);
    drag(higher(20));
    rebuild();
    expect([can(), said()]).toEqual([[true, false], '']);
    press('undo');
    expect(said()).toBe('Undone: house height');
    expect(wire.counted()).toEqual({ changed: 0, counting: true });
    rebuild();
    expect(wire.counted()).toEqual({ changed: changed(), counting: false });
    press('redo');
    expect(said()).toBe('Redone: house height');
    drag(higher(30));
    expect([can(), said()]).toEqual([[true, false], '']);
  });

  it('gives its buttons a row of a phone once there is something to take back', async () => {
    const { wire, element } = await setUp();
    const empty = () => element.querySelector('.side-history').hasAttribute('data-none');
    expect(empty()).toBe(true);
    panel.change!(higher(20));
    expect(empty()).toBe(false);
    element.querySelector('.side-undo').dispatchEvent(new Event('click'));
    expect(empty()).toBe(false);
    wire.choose({ lon: 139.7, lat: 35.7 });
    expect(empty()).toBe(true);
  });

  it('takes a key that is held on a slider for one change', async () => {
    const { element, press, wire, can } = await open();
    const body = element.querySelector('.side-body');
    const held = (height: number, repeat: boolean) => {
      // The body hears it from the slider.
      const event = new Event('keydown');
      Object.defineProperty(event, 'target', { value: { type: 'range' } });
      body.dispatchEvent(Object.assign(event, { key: 'ArrowRight', repeat }));
      panel.change!(higher(height));
      body.dispatchEvent(new Event('change'));
    };
    for (const height of [11, 12, 13]) held(height, height > 11);
    body.dispatchEvent(new Event('keyup'));
    held(14, false);
    press('undo');
    expect(wire.shown()).toMatchObject({ defaultHeightM: 13 });
    press('undo');
    expect([wire.shown(), can()]).toEqual([own, [false, true]]);
  });

  it('follows the keys, but not in a text field or from the globe', async () => {
    const { drag, key, wire, page } = await open();
    const height = () => wire.shown()!.defaultHeightM;
    expect(key('z', { ctrlKey: true })).toBe(false);
    drag(higher(20));
    drag(higher(30));
    for (const at of [
      { tagName: 'INPUT', type: 'search' },
      { tagName: 'TEXTAREA' },
      { tagName: 'DIV', isContentEditable: true },
    ])
      expect(key('z', { ctrlKey: true, at })).toBe(false);
    expect(key('z')).toBe(false);
    expect(key('z', { ctrlKey: true, altKey: true })).toBe(false);
    page.atTown = false;
    expect(key('z', { ctrlKey: true })).toBe(false);
    page.atTown = true;
    expect(height()).toBe(30);
    expect(key('z', { ctrlKey: true, at: { tagName: 'INPUT', type: 'range' } })).toBe(true);
    expect(height()).toBe(20);
    expect(key('z', { metaKey: true })).toBe(true);
    expect(height()).toBe(own.defaultHeightM);
    expect(key('Z', { ctrlKey: true, shiftKey: true })).toBe(true);
    expect(key('y', { ctrlKey: true })).toBe(true);
    expect(height()).toBe(30);
    expect(key('y', { ctrlKey: true })).toBe(false);
  });

  it('begins anew at another place, with the rules that came along', async () => {
    const { wire, drag, press, can, said, move } = await open();
    drag(higher(20));
    press('undo');
    wire.choose(tokyo, { name: 'Tokyo', country: 'JP', subdivision: 'JP-13' });
    expect([can(), said()]).toEqual([[false, false], '']);
    await vi.advanceTimersByTimeAsync(0);
    expect(can()).toEqual([false, false]);
    drag(higher(20));
    const mine = wire.inAddress();
    await move({ ...view });
    expect([can(), wire.inAddress()]).toEqual([[false, false], mine]);
  });

  it('goes back to the rules of a link, and whose they are', async () => {
    for (const [rules, origin] of [
      [copied(), 'link'],
      [moved({ defaultHeightM: 20 }), 'moved'],
    ] as const) {
      const { state, drag, press, can, element, wire } = await open(encodeRules(rules));
      const first = state();
      expect([first.told!.origin, can()]).toEqual([origin, [false, false]]);
      drag(moved({ roofPitchDeg: 5 }, rules));
      element.querySelector('.side-own').dispatchEvent(new Event('click'));
      expect(wire.inAddress()).toBeUndefined();
      press('undo');
      press('undo');
      expect([state(), can()]).toEqual([first, [false, true]]);
    }
  });

  it("takes an agent's edit for one change, which leaves the rules whose they were", async () => {
    const { wire, drag, press, state, said } = await open();
    drag(moved({ defaultHeightM: 20 }));
    const before = state();
    wire.apply(edited(wire.shown()!), true);
    const after = state();
    expect(after.told).toMatchObject({ origin: 'place', fromAgent: true });
    expect(after.told!.rules.reasons).toEqual({
      roofPitchDeg: { why: 'Snow', evidence: 'estimate' },
    });
    drag(moved({ defaultHeightM: 25 }, wire.shown()));
    // A change of the answer is still the agent's to propose; one before it is not.
    expect(wire.told()!.fromAgent).toBe(true);
    press('undo');
    expect(state()).toEqual(after);
    press('undo');
    expect([state(), said()]).toEqual([before, 'Undone: agent’s answer']);
    expect(wire.told()!.fromAgent).toBeUndefined();
    press('redo');
    expect(state()).toEqual(after);
  });

  it('goes on, on the page that opens next, where the one before ended', async () => {
    const first = await open();
    const states = [first.state()];
    const changes: (() => void)[] = [
      () => first.drag(moved({ defaultHeightM: 20 })),
      () => first.wire.apply(copied(), false, 'a basis'),
      () => first.drag(moved({ defaultHeightM: 25 }, copied())),
    ];
    for (const change of changes) {
      change();
      states.push(first.state());
    }
    first.press('undo');
    // Through the tab's store, and to the same address.
    const kept = JSON.parse(JSON.stringify(first.wire.keep())) as KeptRules;
    const next = await open(first.wire.inAddress(), kept);
    // Whose they are and what they were made from, which the address does not say.
    expect(next.state()).toEqual(states[2]);
    expect(next.wire.basis()).toBe('a basis');
    expect(next.can()).toEqual([true, true]);
    next.press('redo');
    expect(next.state()).toEqual(states[3]);
    for (const i of [2, 1, 0]) {
      next.press('undo');
      expect(next.state()).toEqual(states[i]);
    }
    expect(next.can()).toEqual([false, true]);
    // Another place begins anew.
    next.wire.choose(tokyo, { name: 'Tokyo', country: 'JP', subdivision: 'JP-13' });
    await vi.advanceTimersByTimeAsync(0);
    expect(next.can()).toEqual([false, false]);
  });

  it('makes an edit to what is on screen after an undo', async () => {
    const { wire, drag, press, can } = await open();
    drag(moved({ defaultHeightM: 20 }));
    drag(moved({ defaultHeightM: 30 }));
    press('undo');
    wire.apply(edited(wire.shown()!), true);
    expect(wire.shown()).toMatchObject({ defaultHeightM: 20, roofPitchDeg: 48 });
    expect(can()).toEqual([true, false]);
  });

  it('keeps what an answer was made from with its rules', async () => {
    const { wire, drag, press, element } = await open(encodeRules(copied()));
    expect(wire.basis()).toBeUndefined();
    element.querySelector('.side-own').dispatchEvent(new Event('click'));
    const basis = wire.basis();
    expect(basis).toContain(own.name);
    wire.apply({ ...copied(), defaultHeightM: 12 }, false, basis);
    drag(moved({ defaultHeightM: 13 }, copied()));
    expect(wire.basis()).toBe(basis);
    for (let i = 0; i < 3; i++) press('undo');
    // The link's own rules were made from nobody knows what.
    expect(wire.basis()).toBeUndefined();
    press('redo');
    press('redo');
    expect(wire.basis()).toBe(basis);
  });
});
