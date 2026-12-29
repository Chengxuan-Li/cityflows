// Prototype (not for main): the lamps of a near detail are placed as if there were neither houses nor trees,
// and give way to them after (dev/globe/houses.ts `lampsLeft`): the app must leave the same.
import { describe, expect, it } from 'vitest';
import { town } from './globe-town';
import { buildDetail, type Core } from '../../dev/globe/detail';
import { lampsLeft } from '../../dev/globe/houses';
import { tileFrame } from '../../dev/globe/overture';
import { createRandom } from '../../src/geo/random';
import type { Vec2 } from '../../src/geo/vec2';
import { placeStreet } from '../../src/render/street';
import type { Tree } from '../../src/render/vegetation';
import type { ContextAreaFeature } from '../../src/schema/city';

const tile = { z: 14, x: 8549, y: 5695 };
const { facts, heightAt } = town(tile);
let core: Core | undefined;
buildDetail(
  ...([tileFrame(tile), facts, [], heightAt] as const),
  { layers: ['streets'], cells: 40, landCover: false, crowns: 'kit' },
  [],
  { keep: (_, made) => void (core = made) },
);
const { city, compiled } = core!;
const bare = placeStreet(compiled, city, []).lamps;

const box = ({ x, y }: Vec2, w: number, h: number) => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
  { x, y },
];

describe('lamps that give way after they are placed', () => {
  it('are there, mapped ones and the app’s own', () => {
    for (const kind of ['osm', 'generated'])
      expect(bare.filter(({ source }) => source === kind).length).toBeGreaterThan(5);
  });

  it.each([1, 2, 3, 4, 5, 6])('are those that the app leaves, by houses and trees no. %i', (no) => {
    const rng = createRandom(no);
    /** Near a lamp, so that many are struck, and many missed by a hair. */
    const near = (by: number) => {
      const { pos } = bare[Math.floor(rng.next() * bare.length)]!;
      return { x: pos.x + rng.uniform(-by, by), y: pos.y + rng.uniform(-by, by) };
    };
    const houses = Array.from({ length: 25 }, (): ContextAreaFeature => {
      const at = near(12),
        [w, h] = [rng.uniform(4, 16), rng.uniform(4, 16)];
      const yard = box({ x: at.x + 1, y: at.y + 1 }, w - 2, h - 2);
      return {
        ...{ kind: 'area', class: 'building' },
        rings: [box(at, w, h), ...(rng.next() < 0.4 ? [yard] : [])],
      };
    });
    // One whose wall stands at just less than the app's 15 cm from a lamp, and one at just more.
    const own = bare.filter(({ source }) => source === 'generated');
    for (const [i, off] of [0.1499, 0.1501].entries())
      houses.push({
        ...{ kind: 'area', class: 'building' },
        rings: [box({ x: own[i]!.pos.x + off, y: own[i]!.pos.y - 5 }, 9, 10)],
      });
    const trees = Array.from({ length: 6 }, () => ({ pos: near(12) }) as Tree);
    const built = { ...city, context: { features: [...city.context!.features, ...houses] } };
    const app = placeStreet(compiled, built, trees).lamps;
    expect(app.length).toBeLessThan(bare.length);
    expect(app.some(({ source }) => source === 'generated')).toBe(true);
    expect(lampsLeft(bare, houses, trees)).toEqual(app);
  });
});
