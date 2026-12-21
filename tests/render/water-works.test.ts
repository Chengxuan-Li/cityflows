import { expect, test } from 'vitest';
import { drawContext } from '../../src/render/layers/context';
import type { ContextFeature } from '../../src/schema';

test('weirs, dams and lock gates draw as bands on the walls layer, not as context strokes', () => {
  const across = (cls: 'weir' | 'dam' | 'lock_gate', x: number): ContextFeature => ({
    kind: 'line',
    class: cls,
    line: [
      { x, y: 0 },
      { x, y: 30 },
    ],
  });
  const layer = drawContext([across('weir', 0), across('dam', 20), across('lock_gate', 40)]);
  for (const x of [0, 20, 40]) expect(layer.walls.containsPoint({ x, y: 15 })).toBe(true);
  // A weir 1.2 m wide, a dam 4 m.
  expect(layer.walls.containsPoint({ x: 1.5, y: 15 })).toBe(false);
  expect(layer.walls.containsPoint({ x: 21.5, y: 15 })).toBe(true);
  expect(layer.walls.containsPoint({ x: 10, y: 15 })).toBe(false);
  layer.container.destroy({ children: true, context: true });
});
