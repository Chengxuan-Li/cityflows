import { describe, expect, it } from 'vitest';
import { generateStreets, planStreets, type StreetOptions } from './streets';
import { MIN_SPACING_M, POLE_OFFSET_M } from './transit';

const organic = (seed: number, blocks = 7): StreetOptions => ({ pattern: 'organic', seed, blocks });
const radial = (seed: number, blocks = 7): StreetOptions => ({ pattern: 'radial', seed, blocks });
/** TASK-461: each pattern, with and without a river, and the least stop pairs at 7 and 16 blocks. */
const variants = [
  { options: organic, least: [8, 30] },
  { options: radial, least: [4, 12] },
  {
    options: (seed: number, blocks?: number) => ({ ...organic(seed, blocks), river: true }),
    least: [6, 24],
  },
  {
    options: (seed: number, blocks?: number) => ({ ...radial(seed, blocks), river: true }),
    least: [3, 8],
  },
];
const tag = (tags: [string, string][], key: string) => tags.find(([k]) => k === key)?.[1];

describe('TASK-463 bus stops in the street plan', () => {
  it('stops on both sides, not at a junction', () => {
    for (const { options, least } of variants)
      for (const blocks of [7, 16])
        for (let seed = 1; seed <= 10; seed++) {
          const plan = planStreets(options(seed, blocks));
          const at = JSON.stringify(options(seed, blocks));
          const byId = new Map(plan.nodes.map((node) => [node.id, node]));
          const ways = new Map(plan.ways.map((way) => [way.id, way]));
          const uses = new Map<number, number>();
          for (const way of plan.ways)
            for (const id of new Set(way.nodes)) uses.set(id, (uses.get(id) ?? 0) + 1);
          const junctions = [...uses].filter(([, n]) => n > 1).map(([id]) => byId.get(id)!);
          const poles = plan.nodes.filter((node) => tag(node.tags, 'highway') === 'bus_stop');
          expect(poles.length, at).toBe(2 * plan.busStops.length);
          expect(plan.busStops.length, at).toBeGreaterThanOrEqual(least[blocks === 7 ? 0 : 1]!);
          const streetNames = new Set(
            plan.ways.filter((w) => w.class === 'arterial').map((w) => tag(w.tags, 'name')),
          );
          for (const [k, pair] of plan.busStops.entries()) {
            const way = ways.get(pair.way)!;
            // On an arterial's link of two lanes a side, not on the run past the bounds.
            expect(way.class, at).toBe('arterial');
            expect(way.stub, at).toBe(false);
            expect(way.bridge, at).toBe(false);
            expect(tag(way.tags, 'lanes:forward'), at).toBe('2');
            expect(tag(way.tags, 'lanes:backward'), at).toBe('2');
            // One pole each side of the straight middle piece, the same distance off.
            const [p, q] = [byId.get(way.nodes[1]!)!, byId.get(way.nodes[2]!)!];
            const length = Math.sqrt((q.x - p.x) ** 2 + (q.y - p.y) ** 2);
            const sides = pair.poles.map((id) => {
              const pole = byId.get(id)!;
              const cross = ((q.x - p.x) * (pole.y - p.y) - (q.y - p.y) * (pole.x - p.x)) / length;
              const dot = ((q.x - p.x) * (pole.x - p.x) + (q.y - p.y) * (pole.y - p.y)) / length;
              expect(dot / length, at).toBeCloseTo(0.5, 6);
              expect(Math.abs(cross), at).toBeCloseTo(POLE_OFFSET_M, 6);
              // Clear of every junction.
              for (const j of junctions)
                expect(Math.sqrt((pole.x - j.x) ** 2 + (pole.y - j.y) ** 2), at).toBeGreaterThan(
                  45,
                );
              expect(tag(pole.tags, 'name'), at).toBe(pair.name);
              return Math.sign(cross);
            });
            expect(sides.sort(), at).toEqual([-1, 1]);
            // Named after a cross street, not the arterial itself.
            expect(pair.name, at).not.toBe(pair.street);
            expect(streetNames.has(pair.street), at).toBe(true);
            const before = plan.busStops[k - 1];
            if (before?.street === pair.street) {
              expect(pair.alongM - before.alongM, at).toBeGreaterThanOrEqual(MIN_SPACING_M);
              // A bridge or a street the river cut has no stop: the gap may be longer there.
              if (!plan.river) expect(pair.alongM - before.alongM, at).toBeLessThanOrEqual(500);
            }
          }
        }
  });

  it('same seed, same stops', () => {
    const plan = planStreets(organic(5, 12));
    expect(planStreets(organic(5, 12)).busStops).toEqual(plan.busStops);
    expect(generateStreets(organic(5, 12))).toBe(generateStreets(organic(5, 12)));
    expect(planStreets(organic(6, 12)).busStops).not.toEqual(plan.busStops);
  });
});
