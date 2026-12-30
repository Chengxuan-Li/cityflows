import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { frameOf, type Camera, type Rules, type TileBuilt } from '../../src/earth/contract';
import { tilesInView } from '../../src/earth/page/footprint';
import { wireRules } from '../../src/earth/page/rules-wire';
import { decodeRules, named } from '../../src/earth/rules';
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
async function setUp() {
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
  wire.choose(view, { name: 'Freiburg', country: 'DE', subdivision: 'DE-BW' });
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
