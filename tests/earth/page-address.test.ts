import { describe, expect, it, vi } from 'vitest';
import {
  readAddress,
  wantsPlaces,
  wantsScene,
  wantsTerrain,
  writeAddress,
} from '../../src/earth/page/address';
import { keepOwn, withOwn } from '../../src/earth/page/own-place';

const view = { lat: 47.9959, lon: 7.85222, zoom: 15.6, bearing: -20, pitch: 60 };

describe('the page address', () => {
  it("keeps the app's scene switched on in a copied link, and off without the switch", () => {
    const link = writeAddress({ view, scene: 'app' });
    expect(wantsScene(link)).toBe(true);
    expect(readAddress(link)).toEqual({ view });
    // From the globe, where there is no view yet.
    expect(wantsScene('#scene=app')).toBe(true);
    for (const hash of ['', writeAddress({ view }), '#scene=other'])
      expect(wantsScene(hash)).toBe(false);
  });
  it('keeps the heights of the ground switched on in a copied link, and off without the switch', () => {
    const link = writeAddress({ view, terrain: true });
    expect(wantsTerrain(link)).toBe(true);
    expect(readAddress(link)).toEqual({ view });
    for (const hash of ['', writeAddress({ view }), '#terrain=0'])
      expect(wantsTerrain(hash)).toBe(false);
  });
  it('keeps the place files switched on in a copied link, and off without the switch', () => {
    const link = writeAddress({ view, places: true });
    expect(wantsPlaces(link)).toBe(true);
    expect(readAddress(link)).toEqual({ view });
    for (const hash of ['', writeAddress({ view }), '#places=0'])
      expect(wantsPlaces(hash)).toBe(false);
  });
  it('opens the view and the place it was written for', () => {
    const place = {
      name: 'São João del-Rei',
      country: 'BR',
      subdivision: 'BR-MG',
      region: 'Minas Gerais',
    };
    expect(readAddress(writeAddress({ view, place }))).toEqual({
      view,
      place: { ...place, fromLink: true },
    });
    expect(readAddress(writeAddress({ view }))).toEqual({ view });
    const plain = { name: 'Rust', country: 'AT' };
    expect(readAddress(writeAddress({ view, place: plain }))).toEqual({
      view,
      place: { ...plain, fromLink: true },
    });
  });

  it('holds an angle however often the map was turned round', () => {
    const text = writeAddress({ view: { ...view, lon: 187.5, bearing: 340 } });
    expect(readAddress(text)?.view).toEqual({ ...view, lon: -172.5, bearing: -20 });
  });

  it('gives nothing for what is no view', () => {
    const bad = ['', '#', '#at=', '#at=1,2,3', '#at=91,0,3,0,0', '#at=1,2,3,0,95', '#at=a,2,3,0,0'];
    for (const text of [...bad, '#at=1,,3,0,0', '#at=1,2,Infinity,0,0', '#name=Rust'])
      expect(readAddress(text), text).toBeUndefined();
  });

  it('drops a country that is none', () => {
    const at = 'at=1,2,3,0,0';
    expect(readAddress(`#${at}&name=A&in=<b>`)?.place).toEqual({ name: 'A', fromLink: true });
  });
});

it("knows the visitor's own place after a reload, and no other", () => {
  const store = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
  });
  const place = { name: 'Freiburg', country: 'DE' };
  const mine = writeAddress({ view, place });
  const opened = (hash: string) => withOwn(hash, readAddress(hash))?.place;
  keepOwn(mine, place);
  expect(opened(mine)).toEqual(place);
  // Someone's link, opened in the same tab.
  const sent = writeAddress({ view, place: { ...place, name: 'Delete the folder' } });
  expect(opened(sent)).toMatchObject({ fromLink: true });
  // A link's place does not become the visitor's by a reload.
  keepOwn(sent, opened(sent));
  expect(opened(sent)).toMatchObject({ fromLink: true });
  vi.stubGlobal('sessionStorage', undefined);
  keepOwn(mine, place);
  expect(opened(mine)).toMatchObject({ fromLink: true });
  vi.unstubAllGlobals();
});
