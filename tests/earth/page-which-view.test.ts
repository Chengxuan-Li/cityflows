import { describe, expect, it } from 'vitest';
import { readAddress, writeAddress } from '../../src/earth/page/address';
import {
  WEAK_DAYS,
  chooseView,
  chosenView,
  foundWeak,
  rememberWeak,
  sceneIn,
  whichView,
} from '../../src/earth/page/which-view';

const computer = { small: false, weak: false };
const phone = { small: true, weak: false };
const slow = { small: false, weak: true };

/** A store as a browser has it. */
function store(broken = false) {
  const kept = new Map<string, string>();
  const fail = () => {
    throw new Error('no store');
  };
  return {
    getItem: (key: string) => (broken ? fail() : (kept.get(key) ?? null)),
    setItem: (key: string, value: string) => (broken ? fail() : void kept.set(key, value)),
    removeItem: (key: string) => (broken ? fail() : void kept.delete(key)),
  };
}

describe('which view opens', () => {
  it('is the detailed one on a computer and the lighter one on a phone', () => {
    expect(whichView(undefined, undefined, computer)).toEqual({ scene: 'app', by: 'device' });
    expect(whichView(undefined, undefined, phone)).toEqual({ scene: 'light', by: 'device' });
  });

  it('is the lighter one on a computer that cannot run the detailed one well', () => {
    expect(whichView(undefined, undefined, slow)).toEqual({ scene: 'light', by: 'device' });
  });

  it("is the visitor's own choice on any device", () => {
    for (const device of [computer, phone, slow]) {
      expect(whichView(undefined, 'app', device)).toEqual({ scene: 'app', by: 'visitor' });
      expect(whichView(undefined, 'light', device)).toEqual({ scene: 'light', by: 'visitor' });
    }
  });

  it('is the one the address names, whatever was chosen', () => {
    expect(whichView('app', 'light', phone)).toEqual({ scene: 'app', by: 'address' });
    expect(whichView('light', 'app', computer)).toEqual({ scene: 'light', by: 'address' });
  });
});

describe('the view in an address', () => {
  const view = { lat: 48.8665, lon: 2.3345, zoom: 16.5, bearing: 40, pitch: 60 };

  it('is read by its name, and no other word names one', () => {
    expect(sceneIn('#at=1,2,3,4,5&scene=app')).toBe('app');
    expect(sceneIn('#scene=light')).toBe('light');
    for (const hash of ['', '#at=1,2,3,4,5', '#scene=1', '#scene=editor', '#scene=APP'])
      expect(sceneIn(hash)).toBeUndefined();
  });

  it('is written only where one is named, so that a link opens what suits its reader', () => {
    const place = { name: 'Paris', country: 'FR' };
    const link = writeAddress({ view, place, rules: 'plain' });
    expect(sceneIn(link)).toBeUndefined();
    expect(sceneIn(writeAddress({ view, scene: 'light' }))).toBe('light');
    expect(sceneIn(writeAddress({ view, scene: 'app' }))).toBe('app');
    // The place, the camera and the rules are the same with a view named or not.
    expect(readAddress(writeAddress({ view, place, rules: 'plain', scene: 'light' }))).toEqual(
      readAddress(link),
    );
  });
});

describe("the visitor's choice and the device's record", () => {
  it('keeps a choice from visit to visit', () => {
    const kept = store();
    expect(chosenView(kept)).toBeUndefined();
    chooseView('light', kept);
    expect(chosenView(kept)).toBe('light');
    chooseView('app', kept);
    expect(chosenView(kept)).toBe('app');
  });

  it('counts a device as too slow for thirty days, and no longer once the visitor chooses', () => {
    const kept = store();
    const day = 86_400_000;
    expect(foundWeak(day, kept)).toBe(false);
    rememberWeak(day, kept);
    expect(foundWeak(day * 2, kept)).toBe(true);
    expect(foundWeak(day * (WEAK_DAYS + 2), kept)).toBe(false);
    chooseView('app', kept);
    expect(foundWeak(day * 2, kept)).toBe(false);
  });

  it('goes on without a store', () => {
    const none = store(true);
    chooseView('app', none);
    rememberWeak(1, none);
    expect(chosenView(none)).toBeUndefined();
    expect(foundWeak(2, none)).toBe(false);
  });
});
