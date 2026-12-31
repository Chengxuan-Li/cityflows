import { ShaderLib, type WebGLProgramParametersWithUniforms } from 'three';
import { describe, expect, it } from 'vitest';
import { groundMaterial } from '../../../render3d/context';
import { groundMode, MESH_GROUND_SHARE, predictHeights, unpredictHeights } from './raster-format';
import type { ContextFeature } from '../../../schema';
import {
  BAND_STEPS,
  bandRaster,
  EDGE_PX,
  EDGE_STEPS,
  edgeDistances,
  groundRaster,
  rasterBox,
  scanRings,
} from './raster';
import { decodeLayerTile, encodeLayerTile } from '../format';
import { layerCacheName, type LayerTile } from '../types';
import type { RasterExtra } from './raster-format';
import { classTexture, rasterShader, shapeOf } from './raster-view';

describe('ground-raster', () => {
  it('keys the build cache by its format, so a new format is built again', () => {
    expect(layerCacheName(groundRaster)).toBe(`ground-raster@${groundRaster.format}`);
    expect(groundRaster.format).toBeGreaterThanOrEqual(2);
    // A layer without a format keeps the key it had.
    expect(layerCacheName({ name: 'vegetation' })).toBe('vegetation');
  });

  it('fills the pixels whose middle lies inside, holes left out', () => {
    // A 10 by 10 raster of 1 m pixels; a square from 2 to 8 with a hole from 4 to 6.
    const square = (a: number, b: number) => [
      { x: a, y: a },
      { x: b, y: a },
      { x: b, y: b },
      { x: a, y: b },
    ];
    const cells = new Uint8Array(100);
    scanRings([square(2, 8), square(4, 6)], 0, 0, 1, 10, (row, first, last) => {
      for (let i = first; i <= last; i++) cells[row * 10 + i]!++;
    });
    let filled = 0;
    for (let j = 0; j < 10; j++)
      for (let i = 0; i < 10; i++) {
        const inside = i >= 2 && i < 8 && j >= 2 && j < 8 && !(i >= 4 && i < 6 && j >= 4 && j < 6);
        expect(cells[j * 10 + i], `${i}, ${j}`).toBe(inside ? 1 : 0);
        filled += cells[j * 10 + i]!;
      }
    expect(filled).toBe(32);
  });

  it("keeps each pixel's distance to the nearest edge, not one hidden under a later area", () => {
    // 10 by 10 pixels of 1 m: area 0 over x < 4.3, area 1 over x < 2 (on top), all rows.
    const strip = (x: number) => [
      [
        { x: 0, y: 0 },
        { x, y: 0 },
        { x, y: 10 },
        { x: 0, y: 10 },
      ],
    ];
    const level = new Int32Array(100).fill(-1);
    for (let j = 0; j < 10; j++)
      for (let i = 0; i < 10; i++) level[j * 10 + i] = i + 0.5 < 2 ? 1 : i + 0.5 < 4.3 ? 0 : -1;
    const classes = Array.from(level, (l) => l + 2);
    const d = edgeDistances(
      [
        { rings: strip(4.3), level: 0 },
        { rings: strip(2), level: 1 },
      ],
      level,
      classes,
      0,
      0,
      1,
      10,
    );
    const at = (i: number) => (d[50 + i]! / EDGE_STEPS) * EDGE_PX;
    // Pixel 3 (middle 3.5) is 0.8 from the edge at 4.3, pixel 4 (4.5) 0.2.
    expect(at(3)).toBeCloseTo(0.8, 1);
    expect(at(4)).toBeCloseTo(0.2, 1);
    expect(at(8)).toBe(EDGE_PX);
    // Pixel 5 is 1.2 from the edge, but its neighbours are all of its class: none kept.
    expect(at(5)).toBe(EDGE_PX);
    // Pixel 1 (1.5) is in area 1: 0.5 from its edge at 2, and area 0's edges under it not taken.
    expect(at(1)).toBeCloseTo(0.5, 1);
    expect(at(2)).toBeCloseTo(0.5, 1);
  });

  it('rasters a soft band over the area under it, from 1 at the edge to 2 across', () => {
    // A field (drawn first) and a wood over x 50 to 100: the wood's band lies over the field.
    const rect = (x0: number, x1: number) => [
      { x: x0, y: 0 },
      { x: x1, y: 0 },
      { x: x1, y: 100 },
      { x: x0, y: 100 },
      { x: x0, y: 0 },
    ];
    const areas = [
      { feature: { kind: 'area', class: 'landuse', sub: 'farmland', rings: [rect(0, 50)] } },
      { feature: { kind: 'area', class: 'landuse', sub: 'forest', rings: [rect(50, 100)] } },
    ] as { feature: ContextFeature }[];
    const n = 100;
    const level = new Int32Array(n * n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) level[j * n + i] = i < 50 ? 0 : 1;
    const bands = bandRaster(areas, [3, 7], level, 0, 0, 1, n)!;
    expect(bands).not.toBeNull();
    const m = n / 2;
    const row = 25 * m;
    const owner = (i: number) => bands[row + i]! & 0xfff;
    const edge = (i: number) => 1 + (bands[row + i]! >> 12) / BAND_STEPS;
    // Texel 24 (middle 49) is 1 m into the field, inside the wood's band; texel 25 is the wood's
    // own, at its edge; far into the field and the wood, none.
    expect(owner(24)).toBe(7);
    expect(edge(24)).toBeGreaterThan(1);
    expect(edge(24)).toBeLessThan(1.5);
    expect(owner(25)).toBe(7);
    expect(edge(25)).toBe(1);
    expect(bands[row + 5]).toBe(0);
    expect(bands[row + 40]).toBe(0);
    // Across the band, coverEdge grows away from the wood.
    for (let i = 20; i < 24; i++) if (owner(i) === 7) expect(edge(i)).toBeGreaterThan(edge(i + 1));
  });

  it('keeps the heights to the centimetre through the residuals', () => {
    const cols = 7,
      rows = 5;
    const cm = Int32Array.from({ length: cols * rows }, (_, i) => (i * 7919) % 30000);
    const back = unpredictHeights(predictHeights(cm, cols, rows), cols, rows, 100);
    for (let i = 0; i < cm.length; i++) expect(back[i]).toBeCloseTo(100 + cm[i]! / 100, 3);
  });

  it('boxes a tile over its square and heights, not over its earthworks alone', () => {
    // TASK-733: a tile whose box was its earthworks' counted as out of view where they were.
    const box = rasterBox(100, 200, 50, [12.5, 9, 30]);
    expect(box).toEqual({ min: [100, 9, 200], max: [150, 30, 250] });
    const earthworks = {
      attributes: {
        position: {
          array: new Float64Array([110, 10, 210, 112, 11, 210, 110, 10, 212]),
          itemSize: 3,
          normalized: false,
        },
      },
      index: { array: new Uint32Array([0, 1, 2]) },
    };
    const encoded = encodeLayerTile(
      'ground-raster',
      '0-0',
      { x: 100, z: 200 },
      {
        meshes: { earthworks },
        extra: {},
        box,
      },
    )!;
    expect(encoded.meta.box).toEqual(box);
    expect(decodeLayerTile(encoded.bytes).box).toEqual(box);
  });

  it('reads the mode from the address', () => {
    const share = MESH_GROUND_SHARE;
    expect(groundMode('')).toEqual({ mode: 'lod', meshM: Number.NaN, share });
    expect(groundMode('?ground=lod:2.5')).toEqual({ mode: 'lod', meshM: Number.NaN, share: 2.5 });
    expect(groundMode('?ground=mesh')).toEqual({ mode: 'mesh', meshM: Infinity, share });
    expect(groundMode('?ground=raster').mode).toBe('raster');
    expect(groundMode('?ground=hybrid')).toEqual({ mode: 'hybrid', meshM: 1000, share });
    expect(groundMode('?ground=hybrid:600')).toEqual({ mode: 'hybrid', meshM: 600, share });
  });

  it('gives the shared grid normals, so three does not draw it flat-shaded', () => {
    const shape = shapeOf(5, 4, 2);
    // Every second node and the last: 3 by 3 nodes.
    expect(shape.getAttribute('position').count).toBe(9);
    expect(shape.getAttribute('normal').count).toBe(9);
    expect(shape.getAttribute('normal').getY(4)).toBe(1);
  });

  it('packs class and edge distance, and keeps every second pixel for the coarse level', () => {
    // 5 by 5 pixels, class = 1 + column + 5 row; distances 0 to 15 by column.
    const n = 5;
    const c = Uint8Array.from({ length: n * n }, (_, i) => 1 + i);
    const d = Uint8Array.from({ length: n * n }, (_, i) => (i % n) * 3);
    const tile = {
      instances: { classes: { c: { array: c, itemSize: 1 }, d: { array: d, itemSize: 1 } } },
    };
    const extra = { n, version: 2 } as RasterExtra;
    const full = classTexture(tile as unknown as LayerTile, extra, false);
    expect(full.n).toBe(5);
    expect(full.edges).toBe(true);
    const texels = full.texture.image.data as Uint16Array;
    expect(texels[7]! & 4095).toBe(8);
    expect(texels[7]! >> 12).toBe(6);
    const coarse = classTexture(tile as unknown as LayerTile, extra, true);
    expect(coarse.n).toBe(3);
    expect(coarse.edges).toBe(false);
    // Texel (i, j) takes pixel (2i, 2j), the last one the last pixel.
    expect(Array.from(coarse.texture.image.data as Uint8Array)).toEqual([
      1, 3, 5, 11, 13, 15, 21, 23, 25,
    ]);
    // A format 1 tile has no distances: its classes as they are.
    const v1 = classTexture(tile as unknown as LayerTile, { n } as RasterExtra, false);
    expect(v1.edges).toBe(false);
    expect(v1.texture.image.data).toBe(c);
  });

  it("rewrites the ground material's shader", () => {
    const material = groundMaterial(true);
    const shader = {
      uniforms: {},
      vertexShader: ShaderLib.lambert.vertexShader,
      fragmentShader: ShaderLib.lambert.fragmentShader,
    } as unknown as WebGLProgramParametersWithUniforms;
    material.onBeforeCompile(shader, undefined as never);
    rasterShader(shader);
    expect(shader.vertexShader).not.toContain('attribute float surfaceIndex');
    expect(shader.vertexShader).toContain('cfrH - 0.025');
    expect(shader.fragmentShader).toContain('float vSurfaceIndex = 0.0');
    expect(shader.fragmentShader).toContain('vec2 grainUv = vGroundXZ / 2.56');
    // The ground's colour code twice: for a band's area (under CFR_BANDS), then for the point's.
    const fs = shader.fragmentShader;
    expect(fs.split('vec2 grainUv = vGroundXZ / 2.56').length - 1).toBe(2);
    expect(fs.indexOf('cfrUpperRgb = diffuseColor.rgb')).toBeGreaterThan(
      fs.indexOf('vec2 grainUv'),
    );
    expect(fs.indexOf('mix(diffuseColor.rgb, cfrUpperRgb, cfrBandA)')).toBeLessThan(
      fs.indexOf('#include <color_fragment>'),
    );
  });
});
