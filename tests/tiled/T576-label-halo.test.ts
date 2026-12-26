import { describe, expect, it } from 'vitest';
import { haloEdgeOf } from '../../src/render3d/labels';
import { style } from '../../src/render/style';

// The halo's edge in the label's distance field (0.5 is the glyph's outline, 0 is 12 atlas pixels
// out), for a halo of `px` screen pixels where the label is drawn at `scale` times its font size.
describe('T576 label halo', () => {
  it('the default halo is haloPx at the font size, as before', () => {
    expect(haloEdgeOf(style.label.haloPx, 1)).toBeCloseTo(0.5 - (2 * 4) / 24, 12);
  });

  it('a screen halo stays 1.25 px wide, so its edge reaches no further out as the label grows', () => {
    // pixels out from the outline = (0.5 - edge) * 2 * sdfSpread / atlasScale * scale
    const outPx = (scale: number) => ((0.5 - haloEdgeOf(1.25, scale)) * 24 * scale) / 4;
    for (const em of [15, 16, 19, 24, 40]) expect(outPx(em / 12)).toBeCloseTo(1.25, 9);
  });

  it('the edge stays inside the field for every label size drawn', () => {
    for (const scale of [0.5, 1, 2, 4]) {
      const edge = haloEdgeOf(1.25, scale);
      expect(edge).toBeGreaterThan(0);
      expect(edge).toBeLessThan(0.5);
    }
  });
});
