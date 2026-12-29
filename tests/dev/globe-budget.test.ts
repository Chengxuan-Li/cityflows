// Prototype (not for main): what the tiles may hold, and what joins the scene a frame
// (dev/globe/budget.ts).
import { describe, expect, it } from 'vitest';
import {
  BUDGET_BYTES,
  Budget,
  STAGE_GEOMETRY_BYTES,
  STAGE_TEXTURE_BYTES,
  Staging,
  textureBytes,
  type BudgetTile,
} from '../../dev/globe/budget';
import type { Level } from '../../dev/globe/select';

const MB = 1e6;
const tiles = (level: Level, ...names: (string | number)[]): BudgetTile[] =>
  names.map((name) => ({ key: `${level}/${name}`, level }));
const count = (n: number) => Array.from({ length: n }, (_, k) => k);

/** A seeded generator (mulberry32). */
function seeded(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('eviction', () => {
  it('has the budgets of the plan', () => {
    expect(BUDGET_BYTES).toEqual({ N: 300e6, L1: 300e6, coarse: 120e6 });
  });

  it('lets go of the least recently wanted first, and only as far as needed', () => {
    const budget = new Budget();
    const [a, b, c, d] = tiles('L1', 'a', 'b', 'c', 'd');
    budget.want([a!, b!, c!]);
    for (const t of [a!, b!, c!]) expect(budget.hold(t.key, t.level, 90 * MB)).toEqual([]);
    budget.want([b!]);
    budget.want([a!]);
    // 270 MB held; the fourth passes 300 MB. `c` was wanted longest ago, then `b`.
    budget.want([d!]);
    expect(budget.hold(d!.key, 'L1', 90 * MB)).toEqual([c!.key]);
    expect(budget.hold(d!.key, 'L1', 200 * MB)).toEqual([b!.key]);
    expect(budget.report().L1.held).toBe(290 * MB);
  });

  it('counts plain and full tiles together, and the other levels apart', () => {
    const budget = new Budget();
    budget.want([]);
    budget.hold('n', 'N', 290 * MB);
    budget.hold('c', 'L4', 110 * MB);
    budget.hold('full', 'L1', 200 * MB);
    expect(budget.hold('plain', 'L1-plain', 150 * MB)).toEqual(['full']);
    expect(budget.hold('c2', 'L2', 20 * MB)).toEqual(['c']);
  });

  it('never lets go of a wanted tile, nor of one still drawn', () => {
    const budget = new Budget();
    const wanted = tiles('L1', ...count(5));
    budget.want(wanted, ['parent']);
    budget.hold('parent', 'L2', 200 * MB);
    for (const t of wanted) expect(budget.hold(t.key, t.level, 100 * MB)).toEqual([]);
    expect(budget.want(wanted)).toEqual(['parent']);

    const random = seeded(7);
    const levels: Level[] = ['N', 'L1', 'L1-plain', 'L2', 'L5'];
    for (let round = 0; round < 40; round++) {
      const held = new Set<string>();
      const b = new Budget();
      for (let step = 0; step < 30; step++) {
        const pick = tiles(levels[Math.floor(random() * 5)]!, ...count(12)).filter(
          () => random() < 0.4,
        );
        const now = new Set(pick.map((t) => t.key));
        const gone = [...b.want(pick)];
        for (const t of pick) {
          held.add(t.key);
          gone.push(...b.hold(t.key, t.level, random() * 120 * MB));
        }
        for (const key of gone) {
          expect(now.has(key)).toBe(false);
          expect(held.delete(key)).toBe(true);
        }
        const report = b.report();
        for (const group of ['N', 'L1', 'coarse'] as const)
          if (report[group].held > BUDGET_BYTES[group])
            // Over only where the wanted ones alone fill it.
            expect(report[group].held).toBe(report[group].wantedHeld);
      }
    }
  });

  it('forgets a tile that was let go elsewhere', () => {
    const budget = new Budget();
    budget.hold('a', 'L1', 200 * MB);
    budget.release('a');
    expect(budget.report().L1.held).toBe(0);
    budget.release('a');
    expect(budget.hold('b', 'L1', 200 * MB)).toEqual([]);
  });
});

describe('what a tile is taken to hold', () => {
  it('is what it holds, though a thousand others came since', () => {
    const budget = new Budget();
    const [near] = tiles('N', 'near');
    budget.want([near!]);
    budget.hold(near!.key, 'N', 280 * MB);
    for (const k of count(1500)) {
      budget.hold(`${k}`, 'L5', MB);
      budget.release(`${k}`);
    }
    expect(budget.bytesOf(near!.key, 'N')).toBe(280 * MB);
    expect(budget.report().N.wanted).toBe(280 * MB);
    expect(budget.nearLimit([near!.key, 'next'])).toBe(1);
  });

  it('is no less than expected while it is being made, and no part of the mean', () => {
    const budget = new Budget();
    const [one, two, three] = ['one', 'two', 'three'];
    budget.hold(one!, 'N', 10 * MB, 10 * MB);
    expect(budget.bytesOf(one!, 'N')).toBe(150 * MB);
    expect(budget.bytesOf(two!, 'N')).toBe(150 * MB);
    // Its first parts let no more tiles in than there is room for.
    expect(budget.nearLimit([one!, two!, three!])).toBe(2);
    budget.hold(one!, 'N', 180 * MB, 180 * MB);
    expect(budget.bytesOf(one!, 'N')).toBe(180 * MB);
    expect(budget.bytesOf(two!, 'N')).toBe(150 * MB);
    // It came out lighter than was thought.
    budget.hold(one!, 'N', 40 * MB, 40 * MB);
    budget.hold(one!, 'N', 50 * MB);
    expect(budget.bytesOf(one!, 'N')).toBe(50 * MB);
    expect(budget.bytesOf(two!, 'N')).toBe(100 * MB);
  });

  it('is not remembered of one that was stopped, but for what was measured beyond that', () => {
    const budget = new Budget();
    budget.hold('stopped', 'N', 10 * MB, 10 * MB);
    budget.release('stopped');
    // Such tiles turn out light: nothing says that this one is not.
    for (const k of count(6)) budget.hold(`${k}`, 'N', 10 * MB);
    expect(budget.bytesOf('stopped', 'N')).toBe(30 * MB);
    // Stopped for its size it is known to be at least so large, or it would be begun again for ever.
    budget.hold('stopped', 'N', 200 * MB, 200 * MB);
    budget.release('stopped');
    expect(budget.bytesOf('stopped', 'N')).toBe(200 * MB);
  });
});

describe('the factor', () => {
  const after = (level: Level, n: number, each: number) => {
    const budget = new Budget();
    const wanted = tiles(level, ...count(n));
    for (const t of wanted) budget.hold(t.key, t.level, each);
    budget.want(wanted);
    return budget.factor;
  };

  it('is 1 within the budget and rises as the wanted bytes pass it, to 8', () => {
    expect(after('L1', 3, 100 * MB)).toBe(1);
    const rising = [4, 6, 12, 40].map((n) => after('L1', n, 100 * MB));
    expect(rising[0]).toBeGreaterThan(1);
    expect(rising).toEqual([...rising].sort((a, b) => a - b));
    expect(new Set(rising).size).toBe(4);
    expect(after('L1', 1000, 100 * MB)).toBe(8);
    expect(after('L3', 200, 1 * MB)).toBeGreaterThan(1);
  });

  it('counts wanted tiles that are not held yet by what such tiles have come to', () => {
    const budget = new Budget();
    budget.want(tiles('L1', ...count(60)));
    expect(budget.factor).toBeGreaterThan(1);
    const light = new Budget();
    for (const k of count(20)) light.hold(`seen${k}`, 'L1', 1 * MB);
    light.want(tiles('L1', ...count(60)));
    expect(light.factor).toBe(1);
  });

  it('settles where the selection it steers fits, and does not swing', () => {
    // The tiles wanted fall with the square of the threshold, as a view's area does.
    const steer = (full: number, budget = new Budget(), rounds = 60) => {
      const factors: number[] = [];
      for (let k = 0; k < rounds; k++) {
        const wanted = tiles('L1', ...count(Math.ceil(full / budget.factor ** 2)));
        for (const t of wanted) budget.hold(t.key, t.level, 20 * MB);
        budget.want(wanted);
        factors.push(budget.factor);
      }
      return { budget, factors };
    };
    const { budget, factors } = steer(90);
    const last = factors.slice(-20);
    expect(new Set(last).size).toBe(1);
    expect(budget.report().L1.wanted).toBeLessThanOrEqual(BUDGET_BYTES.L1);
    expect(budget.report().L1.wanted).toBeGreaterThan(BUDGET_BYTES.L1 / 2);
    // The view changes and the load goes: back to 1.
    budget.loosen(0);
    expect(steer(4, budget).factors.at(-1)).toBe(1);
  });

  it('does not go back to what proved too little, until the view changes', () => {
    const budget = new Budget();
    // Tiles go in one step from far too many to few: nothing between them fits the slack.
    const view = () => tiles('L1', ...count(budget.factor < 3 ? 10 : 3));
    for (const t of tiles('L1', ...count(10))) budget.hold(t.key, 'L1', 50 * MB);
    const run = () =>
      count(100).map(() => {
        budget.want(view());
        return budget.factor;
      });
    const first = run();
    expect(new Set(first.slice(-60)).size).toBe(1);
    expect(first.at(-1)).toBeGreaterThanOrEqual(3);
    budget.loosen(0);
    budget.want(view());
    expect(budget.factor).toBeLessThan(first.at(-1)!);
    expect(new Set(run().slice(-60)).size).toBe(1);
  });

  it('is not moved by near detail, whose count is limited instead', () => {
    expect(after('N', 4, 250 * MB)).toBe(1);
  });

  it('says how many of the nearest tiles fit the near budget, at least one', () => {
    const budget = new Budget();
    const near = tiles('N', ...count(4)).map((t) => t.key);
    // Nothing is known of them: two of a town's size.
    expect(budget.nearLimit(near)).toBe(2);
    budget.want(tiles('N', ...count(4)));
    for (const key of near) budget.hold(key, 'N', 40 * MB);
    expect(budget.nearLimit(near)).toBe(4);
    budget.hold(near[1]!, 'N', 280 * MB);
    expect(budget.nearLimit(near)).toBe(1);
    budget.hold(near[0]!, 'N', 900 * MB);
    expect(budget.nearLimit(near)).toBe(1);
  });

  it('builds each near tile once while the camera stands, whatever they come to', () => {
    const random = seeded(11);
    const cases = [[120, 200], ...count(200).map(() => count(6).map(() => 5 + random() * 300))];
    for (const sizes of cases) {
      const budget = new Budget();
      const nearest = tiles('N', ...count(sizes.length));
      const held = new Set<string>();
      const builds = new Map<string, number>();
      const limits: number[] = [];
      for (let selection = 0; selection < 30; selection++) {
        const limit = budget.nearLimit(nearest.map((t) => t.key));
        limits.push(limit);
        const wanted = nearest.slice(0, limit);
        for (const key of budget.want(wanted)) held.delete(key);
        for (const { key, level } of wanted) {
          if (held.has(key)) continue;
          held.add(key);
          builds.set(key, (builds.get(key) ?? 0) + 1);
          for (const gone of budget.hold(key, level, sizes[Number(key.slice(2))]! * MB))
            held.delete(gone);
        }
      }
      expect(new Set(limits.slice(-10)).size).toBe(1);
      expect(Math.max(...builds.values())).toBe(1);
      const { N } = budget.report();
      if (limits.at(-1)! > 1) expect(N.wanted).toBeLessThanOrEqual(BUDGET_BYTES.N);
    }
  });

  it('starts again with a new place', () => {
    const budget = new Budget();
    budget.want(tiles('L1', ...count(200)));
    budget.hold('a', 'L1', MB);
    budget.clear();
    expect(budget.factor).toBe(1);
    expect(budget.report().L1).toMatchObject({ held: 0, wanted: 0 });
  });
});

describe('Staging', () => {
  const piece = (key: string, geometry: number, textures = 0) => ({ key, geometry, textures });

  it('never lets more than the caps join in a frame, and keeps the order', () => {
    const random = seeded(3);
    const staging = new Staging();
    const all = count(300).map((k) => piece(`${k}`, random() * 3 * MB, random() * 4 * MB));
    all.forEach((p) => staging.add(p));
    const joined = [];
    while (staging.size) {
      const frame = staging.frame();
      expect(frame.length).toBeGreaterThan(0);
      expect(frame.reduce((sum, p) => sum + p.geometry, 0)).toBeLessThanOrEqual(6 * MB);
      expect(frame.reduce((sum, p) => sum + p.textures, 0)).toBeLessThanOrEqual(8 * MB);
      joined.push(...frame);
    }
    expect(joined).toEqual(all);
    expect(staging.frame()).toEqual([]);
    expect([STAGE_GEOMETRY_BYTES, STAGE_TEXTURE_BYTES]).toEqual([6 * MB, 8 * MB]);
  });

  it('lets a piece larger than a cap join alone', () => {
    const staging = new Staging();
    const [small, picture, last] = [piece('a', MB), piece('b', 0, 22 * MB), piece('c', MB)];
    [small, picture, last].forEach((p) => staging.add(p));
    expect(staging.frame()).toEqual([small]);
    expect(staging.frame()).toEqual([picture]);
    expect(staging.frame()).toEqual([last]);
  });

  it('gives back the pieces of a tile that is dropped', () => {
    const staging = new Staging();
    const [a1, b, a2] = [piece('a', 5 * MB), piece('b', 5 * MB), piece('a', 5 * MB)];
    [a1, b, a2].forEach((p) => staging.add(p));
    staging.frame();
    expect(staging.drop('a')).toEqual([a2]);
    expect(staging.frame()).toEqual([b]);
  });

  it('counts a texture with its smaller copies', () => {
    expect(textureBytes(1024, false)).toBe(1024 * 1024 * 4);
    expect(textureBytes(1024) / textureBytes(1024, false)).toBeCloseTo(4 / 3, 3);
  });
});
