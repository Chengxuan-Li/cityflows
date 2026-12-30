import { describe, expect, it } from 'vitest';
import { layerClass, priorityOf } from '../../src/tiled/release';

// TASK-726: the owner's order of the page's tile requests (release.ts `priorityOf`): in the view the
// buildings first (with what a coarse tile waits for before it gives way to them: the raster ground
// and the far water), then the streets, rail, footbridges and labels, then the ground's mesh,
// water, vegetation and the rest; each class after the one before across the near tier's reach;
// everything out of view after everything in it.

type Grid = Parameters<typeof layerClass>[1];
const at = (layer: string, grid: Grid, distanceM: number, seen = true) =>
  priorityOf(layerClass(layer, grid), seen, distanceM);

describe('T726: the view first, the buildings first in it', () => {
  it('ranks the buildings, then the streets, then the ground and the rest', () => {
    const first: [string, Grid][] = [
      ['3d', 'near'],
      ['roofs', 'near'],
      ['far', 'far'],
      ['ground-raster', 'ground'],
      ['water-far', 'ground'],
    ];
    const second: [string, Grid][] = [
      ['street', 'near'],
      ['rail-near', 'near'],
      ['footbridges', 'near'],
      ['labels', 'near'],
    ];
    const third: [string, Grid][] = [
      ['ground', 'ground'],
      ['water', 'near'],
      ['vegetation', 'near'],
      ['ground-near', 'near'],
    ];
    // Within the near tier's reach (2 km) a class waits for the whole of the one before.
    for (const [a, ga] of first)
      for (const [b, gb] of second) expect(at(a, ga, 1900)).toBeLessThan(at(b, gb, 0));
    for (const [a, ga] of second)
      for (const [b, gb] of third) expect(at(a, ga, 1900)).toBeLessThan(at(b, gb, 0));
    for (const [a, ga] of third) expect(at(a, ga, 1900)).toBeLessThan(at('rail', 'ground', 0));
    // The heights before all of it; the coarse stand-ins before the heights.
    expect(at('terrain-heights', 'ground', 0)).toBeLessThanOrEqual(at('3d', 'near', 0));
    expect(at('coarse', 'coarse', 50_000)).toBeLessThan(at('terrain-heights', 'ground', 0));
  });

  it('ranks what is out of view after all that is in it', () => {
    expect(at('vegetation-far', 'far', 60_000)).toBeLessThan(at('3d', 'near', 0, false));
  });
});
