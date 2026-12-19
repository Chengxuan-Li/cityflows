import { describe, expect, test } from 'vitest';
import { Mesh, MeshLambertMaterial, PlaneGeometry } from 'three';
import { mapPalettes, style } from '../../src/render/style';
import { mapStyles } from '../../src/render/lighting';
import type { DrawnStyle } from '../../src/render3d/style-looks';
import { elementOf } from '../../src/render3d/style-pass';

// The drawn styles told a parking lot by its colour: the light palette's matched the walks', the
// dark palette's matched nothing and drew the map's dark grey as it was, which the model city's
// filmic curve took to black. Lots are now a part of their own, drawn as each style says.
describe('drawn styles: parking lots', () => {
  const drawn = [...mapStyles, 'white' as const].filter((s): s is DrawnStyle => s !== 'standard');
  const lot = (colour: number) =>
    new Mesh(new PlaneGeometry(), new MeshLambertMaterial({ color: colour }));

  test('a lot is the same element in the light and dark appearances', () => {
    for (const s of drawn)
      for (const colour of [
        mapPalettes.light.context.parking,
        mapPalettes.dark.context.parking,
        style.context.parking,
      ]) {
        const mesh = lot(colour);
        expect(elementOf(mesh, s, { roots: new Map([[mesh, 'lot']]) })).toBe(
          s === 'model' ? 'road' : 'walk',
        );
      }
  });
});
