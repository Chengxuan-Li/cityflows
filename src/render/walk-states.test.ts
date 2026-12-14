import { expect, it } from 'vitest';
import { grid5x5 } from '../fixtures/grid5x5';
import { compile, detailAround, withWalkDetail } from '../network';
import { walkStatesOn } from './walk-states';

it('reads walk lights for the moved detail by link id until the map draws it (TASK-523)', () => {
  const city = grid5x5();
  const result = compile(city, undefined, { detail: detailAround({ x: 240, y: 240 }, 200, 100) });
  if (!result.ok) throw new Error('compile');
  const drawn = result.compiled.walk;
  const moved = withWalkDetail(
    city,
    result.compiled,
    detailAround({ x: 300, y: 300 }, 200, 100),
  ).walk;
  const shared = moved.links.filter((link) => drawn.links.some((l) => l.id === link.id));
  expect(shared.length).toBeGreaterThan(0);
  expect(shared.length).toBeLessThan(moved.links.length);
  const states = {
    phase: new Int16Array(0),
    state: new Uint8Array(0),
    next: new Int16Array(0),
    walk: Uint8Array.from(moved.links, (link) => (link.idx % 2) + 1),
  };
  const onDrawn = walkStatesOn(moved, drawn, states);
  expect(onDrawn.walk).toHaveLength(drawn.links.length);
  for (const link of drawn.links) {
    const there = moved.links.find((l) => l.id === link.id);
    expect(onDrawn.walk[link.idx]).toBe(there ? states.walk[there.idx] : 0);
  }
  expect(walkStatesOn(drawn, drawn, states)).toBe(states);
  // Remapped once for every light that asks with the same states, again for new states.
  expect(walkStatesOn(moved, drawn, states)).toBe(onDrawn);
  const later = { ...states, walk: Uint8Array.from(states.walk, (s) => 3 - s) };
  const onLater = walkStatesOn(moved, drawn, later);
  expect(onLater).not.toBe(onDrawn);
  for (const link of drawn.links) {
    const there = moved.links.find((l) => l.id === link.id);
    expect(onLater.walk[link.idx]).toBe(there ? later.walk[there.idx] : 0);
  }
});
