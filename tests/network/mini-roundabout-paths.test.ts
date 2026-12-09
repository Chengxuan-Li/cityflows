import { expect, test } from 'vitest';
import { segmentDistance, segmentsIntersect } from '../../src/geo/polyline';
import type { Vec2 } from '../../src/geo/vec2';
import { createEditor } from '../../src/editor';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import { compile, type CMovement } from '../../src/network';
import { BODY_M, PART_M, PART_TOLERANCE_M } from '../../src/network/conflicts';
import { miniRoundaboutCircle } from '../../src/network/junctions';
import type { City } from '../../src/schema';

// TASK-397: at a mini-roundabout cars pass the island on the circulating side (anticlockwise
// under right-hand traffic, clockwise under left-hand), and the conflicts follow the new paths.

/** The grid's centre made a mini-roundabout; under left-hand traffic its lanes mirrored. */
function mini(side: 'left' | 'right') {
  const editor = createEditor(grid5x5());
  expect(editor.apply({ kind: 'addMiniRoundabout', nodeId: 'n:13' }).ok).toBe(true);
  const city: City = structuredClone({ ...editor.city, drivingSide: side });
  if (side === 'left') for (const road of Object.values(city.roads)) road.lateralOffsetM *= -1;
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  const { compiled } = result;
  return { compiled, node: compiled.nodes[compiled.index.node.get('n:13')!]! };
}

/** The signed angle a path sweeps round `centre` (positive: clockwise on the map, y south). */
function sweep(points: { x: number; y: number }[], centre: { x: number; y: number }) {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const a = Math.atan2(points[i - 1]!.y - centre.y, points[i - 1]!.x - centre.x);
    const b = Math.atan2(points[i]!.y - centre.y, points[i]!.x - centre.x);
    total += Math.atan2(Math.sin(b - a), Math.cos(b - a));
  }
  return total;
}

test.each(['right', 'left'] as const)(
  '%s-hand traffic: every car path stays outside the island, going round it in the circulating sense',
  (side) => {
    const { compiled, node } = mini(side);
    const circle = miniRoundaboutCircle(compiled, node);
    const island = circle.islandM === null ? circle.discM : circle.islandM / 2;
    expect(island).toBeGreaterThan(1);
    const sense = side === 'left' ? 1 : -1;
    const movements = node.movements.map((i) => compiled.movements[i]!);
    expect(movements.length).toBe(16);
    for (const m of movements) {
      expect(compiled.lanes[m.fromLane]!.allowed).toContain('car');
      const nearest = Math.min(
        ...m.polyline.slice(1).map((p, i) => segmentDistance(node.pos, m.polyline[i]!, p)),
      );
      // Half a car's width (1.8 m) off the island at least.
      expect(nearest, m.id).toBeGreaterThanOrEqual(island + 0.9);
      expect(sweep(m.polyline, node.pos) * sense, m.id).toBeGreaterThan(0);
      // The lane ends stay.
      expect(m.polyline[0]).toEqual(compiled.lanes[m.fromLane]!.polyline.at(-1));
      expect(m.polyline.at(-1)).toEqual(compiled.lanes[m.toLane]!.polyline[0]);
    }
    // Through traffic swings round the island, the turn across the flow goes three quarters round.
    const across = side === 'right' ? 'left' : 'right';
    for (const m of movements.filter((m) => m.turn === 'through'))
      expect(Math.abs(sweep(m.polyline, node.pos))).toBeGreaterThan(Math.PI / 2);
    for (const m of movements.filter((m) => m.turn === across))
      expect(Math.abs(sweep(m.polyline, node.pos))).toBeGreaterThan(Math.PI);

    // Conflicts are those of the new paths: crossing or ending in the same lane, never from one lane.
    const near = (a: Vec2[], b: Vec2[]) =>
      Math.min(
        ...a.flatMap((p) => b.slice(1).map((q, j) => segmentDistance(p, b[j]!, q))),
        ...b.flatMap((p) => a.slice(1).map((q, j) => segmentDistance(p, a[j]!, q))),
      );
    const crosses = (a: CMovement, b: CMovement) =>
      a.polyline.some(
        (p, i) =>
          i > 0 &&
          b.polyline.some(
            (q, j) => j > 0 && segmentsIntersect(a.polyline[i - 1]!, p, b.polyline[j - 1]!, q),
          ),
      );
    for (const a of movements)
      for (const b of movements) {
        if (a === b) continue;
        // TASK-447 C: and where two bodies following them meet; TASK-502: two of one road where
        // they keep less than a body and its margin apart.
        const oneRoad = compiled.lanes[a.fromLane]!.road === compiled.lanes[b.fromLane]!.road;
        const meet = near(a.polyline, b.polyline) < (oneRoad ? PART_M - PART_TOLERANCE_M : BODY_M);
        const expected =
          a.fromLane !== b.fromLane && (a.toLane === b.toLane || crosses(a, b) || meet);
        expect(a.conflicts.includes(b.idx), `${a.id} / ${b.id}`).toBe(expected);
      }
    for (const m of movements) {
      expect(m.conflictZones).toHaveLength(m.conflicts.length);
      expect(new Set(m.conflicts).size).toBe(m.conflicts.length);
      for (const [from, to] of m.conflictZones) {
        expect(from).toBeGreaterThanOrEqual(0);
        expect(to).toBeLessThanOrEqual(m.lengthM + 1e-9);
      }
    }
  },
);
