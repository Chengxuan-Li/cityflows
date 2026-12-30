import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { frameOf, type Camera, type Rules, type TileBuilt } from '../../src/earth/contract';
import { tilesInView } from '../../src/earth/page/footprint';
import { wireRules } from '../../src/earth/page/rules-wire';
import { decodeRules, encodeRules, named, validateRules } from '../../src/earth/rules';
import { packTerms } from '../../src/earth/rules/credit';
import { rulesFor } from '../../src/earth/rules/regional';

/** The panel's controls, without a page: what it was given, and a way to change a rule in it. */
const panel = vi.hoisted(() => ({
  given: [] as unknown[],
  change: undefined as ((rules: Rules) => void) | undefined,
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
  private readonly parts = new Map<string, Part>();
  querySelector(name: string) {
    return this.parts.get(name) ?? this.parts.set(name, new Part()).get(name)!;
  }
}

beforeEach(() => {
  panel.given.length = 0;
  vi.useFakeTimers();
});
afterEach(() => void vi.useRealTimers());

const own = rulesFor('DE', 'DE-BW');
const view: Camera = {
  ...{ lon: 7.8494, lat: 47.9961, zoom: 16, bearingDeg: 0, pitchDeg: 0 },
  ...{ widthPx: 800, heightPx: 600, minZoom: 13.5 },
};

/** The rules of Freiburg on a page with one tile, which is built again at each change: three
 * buildings, of which two follow the height. */
async function setUp(link?: string) {
  const element = new Part();
  const tiles = tilesInView(view);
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
    map: { on: vi.fn() },
    camera: () => view,
    setRules,
    keepAddress: () => void addresses.push(wire.inAddress()),
    link: () => '',
    onRules: () => {},
  });
  wire.choose(view, { name: 'Freiburg', country: 'DE', subdivision: 'DE-BW' }, link);
  await vi.dynamicImportSettled();
  await vi.advanceTimersByTimeAsync(0);
  const added = tiles.map((at) => built(own, at));
  wire.heard({ ...nothing, added, buildingsChanged: 0, pending: 0 });
  /** The stream has built all tiles again with the last rules it was given. */
  const rebuild = () => {
    const rebuilt = tiles.map((at) => built(setRules.mock.lastCall![0], at));
    wire.heard({ ...nothing, rebuilt, buildingsChanged: 0, pending: 0 });
  };
  return { wire, element, setRules, addresses, rebuild, changed: tiles.length * 2 };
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
    expect(setRules).toHaveBeenLastCalledWith(next);
    expect(wire.shown()).toEqual(next);
    expect(wire.counted()).toEqual({ changed: 0, counting: true });
    rebuild();
    expect(wire.counted()).toEqual({ changed, counting: false });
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
  expect(wire.counted()).toEqual({ changed, counting: false });
  expect([wire.shown(), panel.given.at(-1), reset.hidden]).toEqual([own, own, true]);
  await vi.advanceTimersByTimeAsync(1000);
  expect(addresses.at(-1)).toBeUndefined();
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
