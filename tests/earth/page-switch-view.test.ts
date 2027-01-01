import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lightOf, readAddress, wantsScene, writeAddress } from '../../src/earth/page/address';
import type { Address } from '../../src/earth/page/address';
import { keepSwitch, notShown, takeSwitch, wireSwitch } from '../../src/earth/page/switch-view';
import { encodeRules, named } from '../../src/earth/rules';
import { rulesFor } from '../../src/earth/rules/regional';
import { wireBar } from '../../src/earth/scene/bar';

const view = { lat: 47.9961, lon: 7.8494, zoom: 15.5, bearing: -20, pitch: 60 };
const own = rulesFor('DE', 'DE-BW');

describe('the address after a switch', () => {
  const here: Address = {
    view,
    place: { name: 'Freiburg im Breisgau', country: 'DE', subdivision: 'DE-BW', region: 'Baden' },
    rules: encodeRules(named({ ...own, name: 'mine', defaultHeightM: 20, roofPitchDeg: 50 })),
    light: { time: '17:30', weather: 'rain' },
    terrain: true,
  };
  const fieldsOf = (address: string) => address.split('&');

  it.each([
    ['all it can hold', here],
    ['a view alone', { view }],
  ])('differs by the scene only, there and back, with %s', (_, address) => {
    const editor = writeAddress(address);
    const detailed = writeAddress({ ...address, scene: 'app' });
    expect([wantsScene(editor), wantsScene(detailed)]).toEqual([false, true]);
    expect(fieldsOf(detailed).filter((field) => field !== 'scene=app')).toEqual(fieldsOf(editor));
    // A second browser reads the same place, camera, rules and light in either.
    expect(readAddress(detailed)).toEqual(readAddress(editor));
    expect(lightOf(detailed)).toEqual(lightOf(editor));
  });
});

describe('what goes along', () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    vi.stubGlobal('sessionStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, text: string) => store.set(key, text),
      removeItem: (key: string) => store.delete(key),
    });
  });
  afterEach(() => void vi.unstubAllGlobals());
  const kept = { hash: '#at=1', view: { ...view, bearing: -20.4 }, left: { comparing: true } };

  it('counts once, and for its own address alone', () => {
    keepSwitch(kept);
    expect(takeSwitch('#at=1')).toEqual(kept);
    expect(takeSwitch('#at=1')).toBeUndefined();
    keepSwitch(kept);
    expect(takeSwitch('#at=2')).toBeUndefined();
    expect(takeSwitch('#at=1')).toBeUndefined();
  });

  it('is nothing in a browser without a store', () => {
    vi.stubGlobal('sessionStorage', undefined);
    keepSwitch(kept);
    expect(takeSwitch('#at=1')).toBeUndefined();
  });
});

describe('the line after a switch', () => {
  it.each([
    ['comparing', /^Compare .*editor only\.$/],
    ['card', /^A click on a building .*editor only\.$/],
    ['model', /^Your model is not kept/],
    ['look', /^Look and Show .*detailed view only\.$/],
    ['plain', /^On this device the streets stay plain\.$/],
    ['white', /colours of your rules\.$/],
  ] as const)('names %s', (what, line) => expect(notShown({ [what]: true })).toMatch(line));

  it('is empty where nothing is missing, and one line for more', () => {
    expect(notShown({})).toBe('');
    expect(notShown({ comparing: false, look: false })).toBe('');
    expect(notShown({ plain: true, comparing: true })).toBe(
      'Compare works in the editor only. On this device the streets stay plain.',
    );
  });
});

describe('the buttons', () => {
  /** As much of an element as the two bars use. */
  class Part extends EventTarget {
    hidden = false;
    className = '';
    textContent = '';
    readonly parts: (Part | string)[] = [];
    append(...parts: (Part | string)[]) {
      this.parts.push(...parts);
    }
    setAttribute() {}
    get words(): string {
      return (
        this.textContent + this.parts.map((p) => (typeof p === 'string' ? p : p.words)).join('|')
      );
    }
    all(): Part[] {
      return [this, ...this.parts.flatMap((part) => (typeof part === 'string' ? [] : part.all()))];
    }
  }
  let page: Part;
  beforeEach(() => {
    page = new Part();
    vi.stubGlobal('document', {
      body: page,
      createElement: () => new Part(),
      querySelector: () => page,
    });
  });
  afterEach(() => void vi.unstubAllGlobals());
  const press = (words: string) =>
    page
      .all()
      .find((part) => part.words === words)!
      .dispatchEvent(new Event('click'));

  it('leads from the editor to the detailed view, and is not there beside the scene’s own', () => {
    const toOther = vi.fn();
    const { inEditor, say } = wireSwitch(toOther);
    press('Detailed view');
    expect(toOther).toHaveBeenCalledOnce();
    const button = page.all().find(({ className }) => className === 'switch-view')!;
    inEditor(false);
    expect(button.hidden).toBe(true);
    inEditor(true);
    expect(button.hidden).toBe(false);
    say('One line.');
    expect(page.words).toContain('One line.');
  });

  it('leads from the scene back to the rules', () => {
    const toEditor = vi.fn();
    const at = () => view;
    wireBar({ link: () => '', toGlobe() {}, toEditor, at, weak: () => false });
    press('Edit rules|Rules');
    expect(toEditor).toHaveBeenCalledOnce();
  });
});
