import { describe, expect, it } from 'vitest';
import { readAddress, writeAddress } from '../../src/earth/page/address';

const view = { lat: 47.9959, lon: 7.85222, zoom: 15.6, bearing: -20, pitch: 60 };

describe('the page address', () => {
  it('opens the view and the place it was written for', () => {
    const place = {
      name: 'São João & Co, #1',
      country: 'BR',
      subdivision: 'BR-MG',
      region: 'Minas Gerais',
    };
    expect(readAddress(writeAddress({ view, place }))).toEqual({ view, place });
    expect(readAddress(writeAddress({ view }))).toEqual({ view });
    const plain = { name: 'Rust', country: 'AT' };
    expect(readAddress(writeAddress({ view, place: plain }))).toEqual({ view, place: plain });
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

  it('drops a country that is none and cuts a long name', () => {
    const at = 'at=1,2,3,0,0';
    expect(readAddress(`#${at}&name=A&in=<b>`)?.place).toEqual({ name: 'A' });
    expect(readAddress(`#${at}&name=${'x'.repeat(500)}`)?.place?.name).toHaveLength(80);
  });
});
