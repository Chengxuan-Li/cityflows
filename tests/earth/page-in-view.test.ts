import { describe, expect, it } from 'vitest';
import { frameOf, tileAt, type Camera } from '../../src/earth/contract';
import { metresPerPixel } from '../../src/earth/page/footprint';
import { groundInView, middleOfRing } from '../../src/earth/page/in-view';

const straight = (lon: number, lat: number, more: Partial<Camera> = {}): Camera => ({
  ...{ lon, lat, zoom: 16, bearingDeg: 0, pitchDeg: 0 },
  ...{ widthPx: 1000, heightPx: 600, minZoom: 13.5 },
  ...more,
});

describe('the ground in view', () => {
  it('is what the picture shows from straight above, whatever tile it is in', () => {
    const { lon, lat, tile, sideM } = frameOf(tileAt(7.85, 47.996));
    const camera = straight(lon, lat);
    const side = 500 * metresPerPixel(camera);
    const seen = groundInView(camera);
    expect([seen(tile, { x: side - 3, y: 0 }), seen(tile, { x: side + 3, y: 0 })]).toEqual([
      true,
      false,
    ]);
    expect([
      seen(tile, { x: 0, y: 0.6 * side - 3 }),
      seen(tile, { x: 0, y: 0.6 * side + 3 }),
    ]).toEqual([true, false]);
    const next = { ...tile, x: tile.x + 1 };
    expect([seen(next, { x: -sideM + 3, y: 0 }), seen(next, { x: 0, y: 0 })]).toEqual([
      true,
      false,
    ]);
  });

  it('turns with the camera and reaches further ahead when it is tilted', () => {
    const { lon, lat, tile } = frameOf(tileAt(7.85, 47.996));
    const side = 500 * metresPerPixel(straight(lon, lat));
    const turned = groundInView(straight(lon, lat, { bearingDeg: 90 }));
    expect([turned(tile, { x: side - 3, y: 0 }), turned(tile, { x: 0, y: side - 3 })]).toEqual([
      false,
      true,
    ]);
    const tilted = groundInView(straight(lon, lat, { pitchDeg: 60 }));
    expect([tilted(tile, { x: 0, y: -side }), tilted(tile, { x: 0, y: side })]).toEqual([
      true,
      false,
    ]);
  });

  it('holds over the 180th meridian', () => {
    const { lon, lat, tile, sideM } = frameOf(tileAt(-179.9999, -17));
    const seen = groundInView(straight(179.9999, lat));
    expect(lon).toBeLessThan(-179.9);
    expect(seen(tile, { x: -sideM / 2 + 5, y: 0 })).toBe(true);
  });
});

it('takes the middle of what an outline spans', () => {
  expect(
    middleOfRing([
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 4 },
      { x: 9, y: 4 },
      { x: 0, y: 4 },
    ]),
  ).toEqual({ x: 5, y: 2 });
});
