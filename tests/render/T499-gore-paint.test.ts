import { expect, test } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import { compile, type CompiledCity } from '../../src/network';
import { nodeMarkingGeometry, paintedGores } from '../../src/render/marking-geometry';
import { markingThemes } from '../../src/render/style';

// TASK-499: a gore is hatched only where its piece holds a whole chevron stride, between
// carriageways of one level. Its pavement is drawn either way.

/** T494's diverge: a three-lane road splits into a two-lane road and a one-lane ramp, each ending
 * at a signal. `stopM` moves the branches' stop lines (TASK-494 rule 5 ends the gore there);
 * `rampLayer` puts the ramp's far end on another level. */
function diverge(stopM?: number, rampLayer = 0) {
  const { city, node, road, signal } = buildCity('Gore', 499);
  const split = node(0, 0);
  road(node(-120, 0), split, { roadClass: 'primary', lanes: 3 });
  const ends = [node(100, -2), node(100, 6, rampLayer)];
  const main = road(split, ends[0]!, { roadClass: 'primary', lanes: 2, via: [{ x: 20, y: -2 }] });
  const ramp = road(split, ends[1]!, { roadClass: 'ramp', lanes: 1, via: [{ x: 20, y: 6 }] });
  [main, ramp].forEach((branch, i) => {
    const end = ends[i]!;
    const arms = [
      road(end, node(100, end.pos.y - 60, end.layer), { roadClass: 'primary', lanes: 2 - i }),
      road(end, node(160, end.pos.y, end.layer), { roadClass: 'primary', lanes: 2 - i }),
    ];
    signal(end, [
      [branch, arms[0]!],
      [branch, arms[1]!],
    ]);
  });
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const net: CompiledCity = result.compiled;
  const at = net.nodes[net.roads[net.index.road.get(main.id)!]!.from]!;
  if (stopM !== undefined)
    for (const branch of net.roads.filter((r) => r.from === at.idx))
      for (const i of branch.lanes) net.lanes[i]!.stopM = stopM;
  const hatch = (theme: keyof typeof markingThemes) =>
    nodeMarkingGeometry(net, at, markingThemes[theme]).filter((s) => s.gore);
  return { net, at, hatch };
}

const lengthOf = (ring: { x: number }[]) =>
  Math.max(...ring.map((p) => p.x)) - Math.min(...ring.map((p) => p.x));

test('T499: a gore hatch cut to less than a chevron stride is dropped, its pavement kept', () => {
  // The lanes part about 18 m from the split. Stop lines 30 m out leave a 12 m gore: hatched.
  const kept = diverge(30);
  expect(paintedGores(kept.net, kept.at)).toHaveLength(1);
  for (const theme of ['de', 'uk', 'us'] as const)
    expect(kept.hatch(theme).length).toBeGreaterThan(0);
  // At 24 m the cut leaves a 5.7 m stub whose room for chevrons inside its outline is 1.8 m long,
  // under one stride (York `n:1211`, Boston `n:585`); at 22 m a sliver with no room for a stripe
  // inside its outline. Neither is hatched; the gore's pavement stays.
  for (const [stopM, length] of [
    [24, 5.7],
    [22, 3.6],
  ]) {
    const cut = diverge(stopM);
    const pieces = paintedGores(cut.net, cut.at);
    expect(pieces).toHaveLength(1);
    expect(lengthOf(pieces[0]!.ring)).toBeCloseTo(length!, 0);
    for (const theme of ['de', 'uk', 'us'] as const) expect(cut.hatch(theme)).toHaveLength(0);
  }
});

test('T499: no gore hatch between carriageways of two levels', () => {
  // The whole gore, ramp and road on the ground: hatched.
  const ground = diverge();
  expect(ground.hatch('uk').length).toBeGreaterThan(0);
  // The same gore where the ramp goes down a level: its side is a wall, not pavement.
  const down = diverge(undefined, -1);
  const pieces = paintedGores(down.net, down.at);
  expect(pieces).toHaveLength(1);
  expect(pieces[0]!.surface.roads.map((i) => down.net.roads[i]!.grade).sort()).toEqual([-1, 0]);
  for (const theme of ['de', 'uk', 'us'] as const) expect(down.hatch(theme)).toHaveLength(0);
});
