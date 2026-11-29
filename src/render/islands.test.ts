import { expect, test } from 'vitest';
import { createEditor } from '../editor';
import { grid5x5 } from '../fixtures/grid5x5';
import type { ContextFeature } from '../schema';
import { maskRoundaboutIslands } from './islands';

test('TASK-389 land use is cut away under a roundabout and its island, nothing else', () => {
  const square = (x: number, y: number, r: number) => [
    { x: x - r, y: y - r },
    { x: x + r, y: y - r },
    { x: x + r, y: y + r },
    { x: x - r, y: y + r },
  ];
  const features: ContextFeature[] = [
    { kind: 'area', class: 'landuse', sub: 'industrial', rings: [square(240, 240, 60)] },
    { kind: 'area', class: 'building', rings: [square(240, 240, 5)] },
    { kind: 'area', class: 'green', rings: [square(0, 0, 10)] },
  ];
  const plain = grid5x5();
  expect(maskRoundaboutIslands(features, plain)).toBe(features);
  const editor = createEditor(plain);
  expect(editor.apply({ kind: 'addRoundabout', nodeId: 'n:13', radiusM: 25 }).ok).toBe(true);
  const masked = maskRoundaboutIslands(features, editor.city);
  expect(masked).toHaveLength(3);
  const landuse = masked[0] as Extract<ContextFeature, { kind: 'area' }>;
  // The square keeps its outline with a hole to the ring's outer edge (25 m + 1.75 m).
  expect(landuse.rings).toHaveLength(2);
  const hole = landuse.rings[1]!;
  for (const p of hole) expect(Math.hypot(p.x - 240, p.y - 240)).toBeCloseTo(26.75, 0);
  expect(masked[1]).toBe(features[1]);
  expect(masked[2]).toBe(features[2]);
});
