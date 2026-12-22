import { expect, it } from 'vitest';
import { grid5x5 } from '../fixtures/grid5x5';
import { compile, detailAround, withWalkDetail } from '.';
import { keepRoads, roadBasis, sameRoads } from './road-basis';
import { parkingEgress } from './parking-egress';
import { zoneReach } from './zones';

function moved() {
  const city = grid5x5();
  const result = compile(city, undefined, { detail: detailAround({ x: 240, y: 240 }, 200, 100) });
  if (!result.ok) throw new Error('compile');
  const from = result.compiled;
  const next = withWalkDetail(city, from, detailAround({ x: 300, y: 300 }, 200, 100));
  return { from, next };
}

it('a moved walk detail keeps the roads, and the road work with them (TASK-523)', () => {
  const { from, next } = moved();
  expect(next.walk).not.toBe(from.walk);
  expect(sameRoads(next, from)).toBe(true);
  expect(roadBasis(from)).toBe(from);
  const egress = parkingEgress(from, 50);

  expect(keepRoads(next, from)).toBe(true);
  const basis = roadBasis(next);
  expect(roadBasis(from)).toBe(basis);
  expect(roadBasis(basis)).toBe(basis);
  expect(basis.lanes).toBe(from.lanes);
  expect(() => basis.walk).toThrow(/walk graph/);
  expect(Object.keys(basis)).not.toContain('walk');
  // The basis's work is shared from then on (the first city's own is not carried over).
  const kept = parkingEgress(next, 50);
  expect(parkingEgress(from, 50)).toBe(kept);
  expect(kept.connectors).toEqual(egress.connectors);
  expect(zoneReach(next, 0)).toBe(zoneReach(from, 0));
  // Asked again, the same answer.
  expect(keepRoads(next, from)).toBe(true);
});

it('a city with other roads gets no shared basis (TASK-523)', () => {
  const { from, next } = moved();
  const edited = { ...next, lanes: next.lanes.slice() };
  expect(sameRoads(edited, from)).toBe(false);
  expect(keepRoads(edited, from)).toBe(false);
  expect(roadBasis(edited)).toBe(edited);
  const retimed = {
    ...next,
    nodes: next.nodes.map((node) =>
      node.signal ? { ...node, signal: { ...node.signal, cycleS: node.signal.cycleS + 1 } } : node,
    ),
  };
  if (next.nodes.some((node) => node.signal)) expect(sameRoads(retimed, from)).toBe(false);
});
