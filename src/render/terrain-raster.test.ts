import { Container, Graphics } from 'pixi.js';
import { describe, expect, it } from 'vitest';
import {
  coarserStep,
  drawnExtent,
  rasterSignature,
  rasterStamp,
  rasterStep,
  TerrainRaster,
  tiledLayersOf,
} from './terrain-raster';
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

// TASK-523 (bug, 15 Dec): the scene lists its tiled layers again as details are drawn; a terrain
// waiting off the stage behind its raster dropped out, and back above the raster zooms it never
// built a tile (a blank map on the Lübeck region at 0.3 px/m).
describe('a terrain behind its raster', () => {
  const everywhere = { minX: -1e6, minY: -1e6, maxX: 1e6, maxY: 1e6 };
  const stage = () => {
    const map = new Container();
    const group = new Container();
    const terrain = new Container();
    const surfaces = new TiledGraphics();
    surfaces.poly([0, 0, 100, 0, 100, 100], true).fill(0x808080);
    surfaces.poly([5000, 5000, 5100, 5000, 5100, 5100], true).fill(0x808080);
    terrain.addChild(surfaces);
    group.addChild(terrain, new Container());
    map.addChild(group);
    return { map, group, terrain, surfaces };
  };

  it('keeps its layers listed while off the stage, and builds them again once back', () => {
    const { map, group, terrain, surfaces } = stage();
    const raster = new TerrainRaster(terrain);
    raster.show();
    expect(terrain.parent).not.toBe(group);
    // The list made while the raster shows (the details drawn at overview zoom).
    const listed = tiledLayersOf(map, [raster]);
    expect(listed).toContain(surfaces);
    raster.hide();
    expect(terrain.parent).toBe(group);
    expect(group.getChildIndex(terrain)).toBe(0);
    // Above the raster zooms the scene updates the layers it listed: the terrain's tiles build.
    for (const layer of listed) layer.update(everywhere, everywhere);
    expect(surfaces.counts.built).toBe(2);
    expect(surfaces.children.some((phase) => phase.children.length > 0)).toBe(true);
    raster.destroy();
  });

  it('lists no layer twice once the terrain is back', () => {
    const { map, terrain, surfaces } = stage();
    const raster = new TerrainRaster(terrain);
    raster.show();
    raster.hide();
    expect(tiledLayersOf(map, [raster]).filter((layer) => layer === surfaces)).toHaveLength(1);
    raster.destroy();
  });
});

// TASK-523 (bug, 15 Dec): a grade's terrain drawn only in tiled layers (the roads, rails and
// junctions of grade 0 on the Lübeck region) had no extent while none of its tiles was built, so
// its raster drew no cell and the overview lost its roads.
describe('drawnExtent', () => {
  it('counts tiled layers by their records, none of their tiles built', () => {
    const terrain = new Container();
    const roads = new TiledGraphics();
    roads.poly([1000, 2000, 5000, 2000, 5000, 2100], true).fill(0x808080);
    terrain.addChild(roads);
    expect(roads.counts.built).toBe(0);
    expect(drawnExtent(terrain)).toEqual({ minX: 1000, minY: 2000, maxX: 5000, maxY: 2100 });
  });

  it('joins what is drawn otherwise and the records', () => {
    const terrain = new Container();
    terrain.addChild(new Graphics().rect(-500, -500, 100, 100).fill(0xffffff));
    const roads = new TiledGraphics();
    roads.poly([1000, 2000, 5000, 2000, 5000, 2100], true).fill(0x808080);
    terrain.addChild(roads);
    expect(drawnExtent(terrain)).toEqual({ minX: -500, minY: -500, maxX: 5000, maxY: 2100 });
  });

  it('is null for a terrain drawing nothing', () => {
    const terrain = new Container();
    terrain.addChild(new TiledGraphics());
    expect(drawnExtent(terrain)).toBeNull();
  });
});

// TASK-523 (coordinator, 15 Dec): resolutions in quarter octaves, the step at or above the device
// zoom, so a cell shows at most 2^(1/4) smaller than drawn, with no mipmaps.
describe('rasterStep', () => {
  it('is the quarter-octave step at or above the zoom', () => {
    expect(rasterStep(0.25)).toBeCloseTo(0.25, 12);
    expect(rasterStep(0.2)).toBeCloseTo(2 ** -2.25, 12);
    expect(rasterStep(0.035)).toBeCloseTo(2 ** -4.75, 12);
    for (const zoom of [0.011, 0.035, 0.07, 0.12, 0.2, 0.249]) {
      expect(rasterStep(zoom)).toBeGreaterThanOrEqual(zoom);
      expect(rasterStep(zoom) / zoom).toBeLessThanOrEqual(2 ** 0.25 + 1e-9);
    }
  });

  it('counts the steps from an anchor, which is a step itself', () => {
    const fit = 0.0351;
    expect(rasterStep(fit, fit)).toBeCloseTo(fit, 15);
    expect(rasterStep(fit * 1.1, fit)).toBeCloseTo(fit * 2 ** 0.25, 15);
    expect(rasterStep(fit * 0.9, fit)).toBeCloseTo(fit, 15);
    expect(rasterStep(fit * 0.8, fit)).toBeCloseTo(fit * 2 ** -0.25, 15);
  });

  it('steps down a quarter octave', () => {
    expect(coarserStep(0.25)).toBeCloseTo(2 ** -2.25, 12);
    expect(rasterStep(coarserStep(rasterStep(0.2)))).toBeCloseTo(coarserStep(rasterStep(0.2)), 12);
  });
});
