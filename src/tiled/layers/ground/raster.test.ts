import { ShaderLib, type WebGLProgramParametersWithUniforms } from 'three';
import { describe, expect, it } from 'vitest';
import { groundMaterial } from '../../../render3d/context';
import { groundMode, predictHeights, unpredictHeights } from './raster-format';
import { scanRings } from './raster';
import { rasterShader, shapeOf } from './raster-view';

describe('ground-raster', () => {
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

  it('keeps the heights to the centimetre through the residuals', () => {
    const cols = 7,
      rows = 5;
    const cm = Int32Array.from({ length: cols * rows }, (_, i) => (i * 7919) % 30000);
    const back = unpredictHeights(predictHeights(cm, cols, rows), cols, rows, 100);
    for (let i = 0; i < cm.length; i++) expect(back[i]).toBeCloseTo(100 + cm[i]! / 100, 3);
  });

  it('reads the mode from the address', () => {
    expect(groundMode('')).toEqual({ mode: 'mesh', meshM: Infinity });
    expect(groundMode('?ground=raster').mode).toBe('raster');
    expect(groundMode('?ground=hybrid')).toEqual({ mode: 'hybrid', meshM: 1000 });
    expect(groundMode('?ground=hybrid:600')).toEqual({ mode: 'hybrid', meshM: 600 });
  });

  it('gives the shared grid normals, so three does not draw it flat-shaded', () => {
    const shape = shapeOf(5, 4, 2);
    // Every second node and the last: 3 by 3 nodes.
    expect(shape.getAttribute('position').count).toBe(9);
    expect(shape.getAttribute('normal').count).toBe(9);
    expect(shape.getAttribute('normal').getY(4)).toBe(1);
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
  });
});
