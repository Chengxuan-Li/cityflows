import { Container, Graphics } from 'pixi.js';
import { describe, expect, it } from 'vitest';
import { rasterSignature, rasterStamp } from './terrain-raster';
import { TiledGraphics } from './tiled-graphics';

// TASK-523: what makes a terrain's overview rasters stale (coordinator, 15 Dec).
describe('rasterSignature', () => {
  const terrain = () => {
    const root = new Container();
    const tiled = new TiledGraphics();
    tiled.poly([0, 0, 10, 0, 10, 10], true).fill(0x336699);
    const lots = new Graphics().rect(0, 0, 5, 5).fill(0x999999);
    root.addChild(tiled, lots);
    return { root, tiled, lots };
  };

  it('is the same for the same drawing and inputs', () => {
    const { root } = terrain();
    expect(rasterSignature(root, rasterStamp(0, 1))).toBe(rasterSignature(root, rasterStamp(0, 1)));
  });

  it('changes with the theme (the palette stamp) and the pixel ratio', () => {
    const { root } = terrain();
    const before = rasterSignature(root, rasterStamp(0, 1));
    expect(rasterSignature(root, rasterStamp(1, 1))).not.toBe(before);
    expect(rasterSignature(root, rasterStamp(0, 2))).not.toBe(before);
  });

  it('changes with a tile drawn, a layer cleared, and a part shown or hidden', () => {
    const { root, tiled, lots } = terrain();
    const stamp = rasterStamp(0, 1);
    let before = rasterSignature(root, stamp);
    tiled.circle(50, 50, 3).fill(0xff0000);
    expect(rasterSignature(root, stamp)).not.toBe(before);
    before = rasterSignature(root, stamp);
    tiled.clear();
    expect(rasterSignature(root, stamp)).not.toBe(before);
    before = rasterSignature(root, stamp);
    lots.visible = false;
    expect(rasterSignature(root, stamp)).not.toBe(before);
    before = rasterSignature(root, stamp);
    lots.visible = true;
    lots.rect(10, 10, 5, 5).fill(0x999999);
    expect(rasterSignature(root, stamp)).not.toBe(before);
  });

  it('does not change with a tint (the night tint applies over the raster), a fade or a hidden layer drawn', () => {
    const { root, tiled } = terrain();
    const stamp = rasterStamp(0, 1);
    const before = rasterSignature(root, stamp);
    root.tint = 0x334466;
    tiled.tint = 0x808080;
    expect(rasterSignature(root, stamp)).toBe(before);
    // The stall ticks fade with the zoom: within the raster zooms the raster stays.
    tiled.alpha = 0.1;
    expect(rasterSignature(root, stamp)).toBe(before);
    tiled.visible = false;
    const hidden = rasterSignature(root, stamp);
    // A walk-detail move redraws the paving, hidden at overview zoom: no raster goes stale.
    tiled.poly([0, 0, 5, 0, 5, 5], true).fill(0x00ff00);
    expect(rasterSignature(root, stamp)).toBe(hidden);
  });
});
