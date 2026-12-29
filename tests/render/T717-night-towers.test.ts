import { ShaderLib } from 'three';
import { describe, expect, test } from 'vitest';
import { buildingMaterial, setBuildingLights } from '../../src/render3d/context';
import { fragmentTail, type Part } from '../../src/render3d/style-looks';

// TASK-717: the lit windows' patterns fade every value picked a window (lit or not, warm or cool,
// its brightness, the glass's tone) and a storey (busy or quiet floors) to its mean as the windows
// and storeys shrink on screen, so a tower seen from a district pose glows instead of speckling.

const walls: Part = { e: 'building', lambert: true, coloured: true, windowed: true };
const lines = (code: string, pattern: RegExp) =>
  code.split('\n').filter((line) => pattern.test(line));

describe('T717 the drawn styles fade what they pick a window', () => {
  test('the Model style: lit colour, tone and floors fade with the windows', () => {
    const code = fragmentTail('model', walls);
    // The plain facades: the tone, and the lit colour's warm or cool choice, by `far`.
    expect(code).toContain(
      'float farC = smoothstep(0.5, 1.0, far), tone0 = fract(cell * 97.13), tone = mix(tone0, 0.5, farC);',
    );
    expect(code).toContain('mix(step(0.86, tone), 0.14, farC)');
    // The glass keeps each window's own tone (seen by day): the day look is as before.
    expect(code).toContain('0.25 * smoothstep(3.0, 30.0, vWindowInfo.y) * tone0);');
    // The curtain walls: warm or cool a pane, by the bays' fade.
    expect(code).toContain(
      'mix(step(term ? 0.4 : 0.62, fract(cell * 31.7)), term ? 0.6 : 0.38, smoothstep(0.5, 1.0, farB))',
    );
    // The works' walls: cool or warm a window, by their fade.
    expect(code).toContain(
      'mix(step(0.7, cell), 0.3, smoothstep(0.5, 1.0, far))) * (0.8 + 0.3 * mix(cell, 0.5, smoothstep(0.5, 1.0, far)))',
    );
    // Every storey's share fades to its mean under two pixels a storey.
    expect(code).toContain('busy = mix(busy, 1.1, smoothstep(0.35, 0.8, rowPx));');
    expect(code).toContain('floorsFar = smoothstep(0.35, 0.8, rowPx)');
    expect(code).toContain(
      'mix(1.0, mix(floorU < 0.86 ? 0.6 + 0.5 * floorU : 2.14, 1.0, floorsFar), smoothstep(30.0, 45.0, wallH))',
    );
    // The near walls' far average meets the far layer's (CF_FAR): 14 % cool, a 1.1 busy mean.
    expect(code).toContain('litw = 1.1 * mix(0.06, 0.42, smoothstep(0.0, 0.6, styleNight));');
  });

  test('the floors keep their mean: the curtain walls lit as many windows as before', () => {
    // 0.6 + 0.5 u under 0.86 and 2.14 over, u uniform: its mean is 1 within half a percent.
    let sum = 0;
    const n = 100000;
    for (let i = 0; i < n; i++) {
      const u = (i + 0.5) / n;
      sum += u < 0.86 ? 0.6 + 0.5 * u : 2.14;
    }
    expect(sum / n).toBeCloseTo(1, 2);
  });

  test('the diorama: tone and lit colour fade with its windows', () => {
    const code = fragmentTail('diorama', walls);
    expect(code).toContain(
      'float farC = smoothstep(0.5, 1.0, far), tone0 = fract(cell * 97.13), tone = mix(tone0, 0.5, farC);',
    );
    expect(code).toContain('mix(step(0.95, tone), 0.05, farC)');
    expect(code).toContain('busy = mix(busy, 1.0, smoothstep(0.35, 0.8, rowPx));');
    // `far` is set before what reads it.
    expect(code.indexOf('float far = smoothstep(0.18, 0.42, max(rowPx, colPx));')).toBeLessThan(
      code.indexOf(
        'float farC = smoothstep(0.5, 1.0, far), tone0 = fract(cell * 97.13), tone = mix(tone0, 0.5, farC);',
      ),
    );
  });

  test('no lit colour picks warm or cool by a window without its fade', () => {
    for (const style of ['model', 'diorama'] as const)
      for (const line of lines(fragmentTail(style, walls), /litCol = mix\(.*((?<!p)tone|cell)/))
        expect(line, line).toMatch(/farC|smoothstep\(0\.5, 1\.0, farB?\)/);
    // The offices' pane tone is faded where it is set.
    expect(fragmentTail('model', walls)).toContain(
      'float ptone = mix(fract(cell * 97.13), 0.5, farB);',
    );
  });
});

describe('T717 the Standard look fades its lit windows by size as well as distance', () => {
  const compiled = () => {
    const material = buildingMaterial();
    setBuildingLights(material, 0.3, 1);
    const shader = {
      uniforms: {} as Record<string, { value: unknown }>,
      vertexShader: ShaderLib.lambert.vertexShader,
      fragmentShader: ShaderLib.lambert.fragmentShader,
      defines: {},
    };
    material.onBeforeCompile(shader as never, undefined as never);
    return shader.fragmentShader;
  };

  test('the fade takes the cells on screen, and the colour and tone fade with it', () => {
    const code = compiled();
    expect(code).toContain(
      'float cellPx = max(fwidth(vWindowInfo.y) / vWindowInfo.z, fwidth(vWindowInfo.x) / 2.8);',
    );
    expect(code).toMatch(
      /float far = max\(smoothstep\(700\.0, 1600\.0, length\(vViewPosition\)\),\s+smoothstep\(0\.18, 0\.42, cellPx\)\);/,
    );
    expect(code).toContain('mix(step(0.82, tone), 0.18, farC)');
    expect(code).toContain('(0.65 + 0.35 * mix(tone, 0.5, farC))');
  });

  test('near, the panes keep their edges', () => {
    // With cells over 7.5 px the edge is 0.025 each side: 0.28 to 0.33, 0.72 to 0.77 up the storey,
    // 0.16 to 0.21, 0.74 to 0.79 along, as before.
    const pe = Math.max(0.025, 0.75 * (1 / 8) - 0.075);
    expect([0.305 - pe, 0.305 + pe, 0.745 - pe, 0.745 + pe].map((v) => +v.toFixed(12))).toEqual([
      0.28, 0.33, 0.72, 0.77,
    ]);
    expect([0.185 - pe, 0.185 + pe, 0.765 - pe, 0.765 + pe].map((v) => +v.toFixed(12))).toEqual([
      0.16, 0.21, 0.74, 0.79,
    ]);
    const code = compiled();
    expect(code).toContain('float pe = max(0.025, 0.75 * cellPx - 0.075);');
  });
});
