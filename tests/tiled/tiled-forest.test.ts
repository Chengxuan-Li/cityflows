import { describe, expect, it } from 'vitest';
import { landCoverTypes } from '../../src/render/land-cover';
import { decodeLayerTile, encodeLayerTile } from '../../src/tiled/layers/format';
import {
  coverSpacing,
  forestCells,
  forestTrees,
  type Forest,
} from '../../src/tiled/layers/vegetation/forest';
import { groundByte, groundOver } from '../../src/tiled/layers/vegetation/pack';
import { tileTrees } from '../../src/tiled/layers/vegetation/view';

// Tiled region, the lighter trees (layer `vegetation-lite`): the forests' plants as the builder
// places them (forest.ts `forestTrees`) and as the page places them from the tile's bytes
// (view.ts `tileTrees`), on a made-up tile: a wood, scrub over part of it, an orchard in rows.

const tileM = 400;
const origin = { x: 1200, z: -800 };

function forest(keep = 255): Forest {
  const n = forestCells(tileM);
  const cells = new Uint16Array(n * n);
  for (let r = 0; r < n; r++)
    for (let q = 0; q < n; q++) {
      // The wood over the west two thirds but a track down its middle, scrub over its north
      // half's east, the orchard east of it.
      let v = 0;
      if (q < (n * 2) / 3 && Math.abs(q - n / 3) > 2) v = 1;
      if (v && r < n / 2 && q > n / 3) v |= 2 << 8;
      if (q >= (n * 2) / 3) v = 3;
      cells[r * n + q] = v;
    }
  const outer = landCoverTypes.orchard!.cover!;
  expect(outer.kind).toBe('rows');
  return {
    n,
    cells,
    layers: 2,
    areas: [
      { cover: 'forest', keep },
      { cover: 'scrub', keep },
      { cover: 'orchard', keep, rows: { angle: 0.4, u0: 913.3, v0: -1201.7 } },
    ],
  };
}

describe('tiled region: forests', () => {
  it('the page places from the tile the trees the builder made, to the bit', () => {
    const f = forest(200);
    const made = forestTrees(f, origin, tileM).trees;
    expect(made.length).toBeGreaterThan(2000);
    expect(new Set(made.map((t) => t.source))).toEqual(new Set(['wood', 'scrub', 'orchard']));
    const { cells, ...extra } = f;
    const g = Int8Array.from(made, (_, i) => (i % 7) - 3);
    const encoded = encodeLayerTile('vegetation-lite', '0_0', origin, {
      instances: {
        forest: { cells: { array: cells, itemSize: 1 } },
        'forest-ground': { g: { array: g, itemSize: 1 } },
      },
      extra: { forest: extra },
    })!;
    const tile = decodeLayerTile(encoded.bytes);
    tile.tileM = tileM;
    const page = tileTrees(tile, 'trees', () => 100)!;
    expect(page.trees).toEqual(made);
    made.forEach((_, i) =>
      expect(page.groundAt(page.trees[i]!.pos)).toBeCloseTo(100 + groundOver(g[i]!), 9),
    );
  });

  it('a ground byte holds the graded ground to 5 cm within 6.4 m, to 20 cm within 31.6 m', () => {
    for (let d = -31.6; d <= 31.6; d += 0.013) {
      const b = groundByte(100 + d, 100);
      expect(b).toBeGreaterThanOrEqual(-128);
      expect(b).toBeLessThanOrEqual(127);
      expect(Math.abs(groundOver(b) - d)).toBeLessThanOrEqual(Math.abs(d) <= 6.4 ? 0.0501 : 0.2001);
    }
  });

  it('a wood is the same across tiles, its plants mostly its spacing apart, thinned by its share', () => {
    const wood = (side: number, keep = 255): Forest => {
      const n = forestCells(side);
      return { n, cells: new Uint8Array(n * n).fill(1), areas: [{ cover: 'forest', keep }] };
    };
    const key = (t: { pos: { x: number; y: number } }) =>
      `${t.pos.x.toFixed(6)},${t.pos.y.toFixed(6)}`;
    const whole = forestTrees(wood(400), { x: 0, z: 0 }, 400).trees;
    const halves = [
      ...forestTrees(wood(200), { x: 0, z: 0 }, 200).trees,
      ...forestTrees(wood(200), { x: 200, z: 0 }, 200).trees,
      ...forestTrees(wood(200), { x: 0, z: 200 }, 200).trees,
      ...forestTrees(wood(200), { x: 200, z: 200 }, 200).trees,
    ];
    expect(new Set(halves.map(key))).toEqual(new Set(whole.map(key)));
    // About the app's density for a wood (a tree to 40 m²) and more, for the share to thin.
    const perHa = whole.length / 16;
    expect(perHa).toBeGreaterThan(250);
    expect(perHa).toBeLessThan(350);
    const spacing = coverSpacing(landCoverTypes.forest!.cover!);
    let close = 0;
    for (const a of whole)
      for (const b of whole)
        if (a !== b && Math.hypot(a.pos.x - b.pos.x, a.pos.y - b.pos.y) < spacing) close++;
    // Only where two of the pattern's squares meet, turned differently.
    expect(close / whole.length).toBeLessThan(0.05);
    const half = forestTrees(wood(400, 128), { x: 0, z: 0 }, 400).trees;
    expect(Math.abs(half.length / whole.length - 0.5)).toBeLessThan(0.03);
    const kept = new Set(whole.map(key));
    for (const t of half) expect(kept.has(key(t))).toBe(true);
  });
});
