import { describe, expect, test } from 'vitest';
import { Color, Mesh, MeshBasicMaterial, DoubleSide, Raycaster, Vector3 } from 'three';
import type { Vec2 } from '../geo/vec2';
import { groundSurface, type Tree } from '../render/vegetation';
import { style } from '../render/style';
import type { City, ContextFeature } from '../schema';
import { buildTerrainGround } from './context';
import { groveTrees, yardChance } from './groves';
import { slopeCover, slopeTrees } from './slopes';
import { createTerrain, groundMesh } from './terrain';

/** A 400 m square of terrain: flat west of x = 200, a 40 degree bank east of it. */
function bankGrid(): NonNullable<City['terrain']> {
  const cols = 41,
    rows = 41,
    rise = Math.tan((40 * Math.PI) / 180) * 10;
  const bytes = Buffer.alloc(cols * rows * 2);
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++)
      bytes.writeInt16LE(Math.round(Math.max(0, c - 20) * rise * 10), (r * cols + c) * 2);
  return {
    source: 'Test elevations',
    originM: { x: 0, y: 0 },
    cellM: 10,
    cols,
    rows,
    baseM: 100,
    heights: bytes.toString('base64'),
  };
}
const square = (x: number, y: number, w: number, h = w) => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
];
const deg = (d: number) => Math.cos((d * Math.PI) / 180);

describe('wooded banks on terrain', () => {
  test('ground greens from 22 degrees and is wood from 30', () => {
    expect(slopeCover(deg(10))).toBe(0);
    expect(slopeCover(deg(22))).toBe(0);
    expect(slopeCover(deg(26))).toBeGreaterThan(0.3);
    expect(slopeCover(deg(26))).toBeLessThan(0.7);
    expect(slopeCover(deg(30))).toBeCloseTo(1, 6);
    expect(slopeCover(deg(60))).toBe(1);
  });

  test('trees stand on steep open ground only, off roads, hard land use and mapped woods', () => {
    const terrain = createTerrain(bankGrid());
    const features: ContextFeature[] = [
      { kind: 'area', class: 'landuse', sub: 'industrial', rings: [square(300, 0, 100, 100)] },
    ];
    // A road across the bank at y = 200.
    const clear = (p: Vec2, r: number) => Math.abs(p.y - 200) > 4 + r;
    const wood: Tree[] = [
      {
        pos: { x: 250, y: 350 },
        heightM: 12,
        crownM: 5,
        leafType: 'broadleaved',
        source: 'wood',
      },
    ];
    const trees = slopeTrees(terrain, features, clear, wood, 20000);
    // Deterministic: seeded by position.
    expect(slopeTrees(terrain, features, clear, wood, 20000)).toEqual(trees);
    // About one tree in 50 to 64 square metres of the bank, less the road and the industry.
    expect(trees.length).toBeGreaterThan((180 * 400 - 100 * 100) / 80);
    expect(trees.length).toBeLessThan((200 * 400) / 45);
    for (const t of trees) {
      expect(t.pos.x).toBeGreaterThan(195);
      expect(Math.abs(t.pos.y - 200)).toBeGreaterThan(4 + t.crownM / 2);
      expect(t.pos.x >= 300 && t.pos.y <= 100).toBe(false);
      expect(Math.floor(t.pos.x / 8) * 8 === 248 && Math.floor(t.pos.y / 8) * 8 === 344).toBe(
        false,
      );
      expect(t.source).toBe('wood');
    }
    // Inside the budget, and none without terrain.
    expect(slopeTrees(terrain, features, clear, [], 100)).toHaveLength(100);
    expect(slopeTrees(createTerrain(undefined), features, clear, [], 20000)).toEqual([]);
  });

  test('the terrain ground turns green on the bank, not on paving or the flat', () => {
    const terrain = createTerrain(bankGrid());
    const ground = groundMesh(terrain, { minX: 0, minY: 0, maxX: 400, maxY: 400 });
    const result = buildTerrainGround(ground, [
      { kind: 'area', class: 'parking', rings: [square(300, 300, 60)] },
      { kind: 'area', class: 'landuse', sub: 'residential', rings: [square(250, 0, 100, 60)] },
    ]);
    const mesh = new Mesh(result.opaque, new MeshBasicMaterial({ side: DoubleSide }));
    const colour = (x: number, y: number) => {
      const hit = new Raycaster(new Vector3(x, 1000, y), new Vector3(0, -1, 0)).intersectObject(
        mesh,
      )[0]!;
      const c = result.opaque.getAttribute('color');
      return new Color(c.getX(hit.face!.a), c.getY(hit.face!.a), c.getZ(hit.face!.a)).getHex();
    };
    expect(colour(100, 200)).toBe(style.background);
    expect(colour(280, 200)).toBe(style.context.green);
    expect(colour(280, 30)).toBe(style.context.green);
    expect(colour(330, 330)).toBe(style.context.parking);
    result.opaque.dispose();
    result.transparent.dispose();
    ground.dispose();
  });
});

describe('nature reserves and yards', () => {
  test('a nature reserve is wooded ground, kept from the groves and their lawns', () => {
    const reserve: Extract<ContextFeature, { kind: 'area' }> = {
      kind: 'area',
      class: 'green',
      sub: 'nature_reserve',
      rings: [square(0, 0, 200)],
    };
    expect(groundSurface(reserve)).toBe('forest');
    expect(groveTrees([reserve], { x: 100, y: 100 }, 500, () => true, undefined, [])).toEqual([]);
  });

  test('yard trees stand round houses on residential land, not in a dense block', () => {
    expect(yardChance(0)).toBe(0);
    expect(yardChance(0.2)).toBeCloseTo(0.14, 6);
    expect(yardChance(0.6)).toBe(0);
    const land: ContextFeature = {
      kind: 'area',
      class: 'landuse',
      sub: 'residential',
      rings: [square(0, 0, 300)],
    };
    // Houses in the west, a dense block in the east.
    const built = (x: number) => (x < 150 ? 0.2 : 0.7);
    const trees = groveTrees([land], { x: 150, y: 150 }, 1000, () => true, built, []);
    expect(groveTrees([land], { x: 150, y: 150 }, 1000, () => true, built, [])).toEqual(trees);
    const west = trees.filter((t) => t.pos.x < 150).length;
    expect(west).toBeGreaterThan((150 * 300 * 0.14 * 0.5) / 36);
    expect(trees.filter((t) => t.pos.x >= 150)).toHaveLength(0);
    // Untagged land round houses takes yard trees too; the budget keeps those nearest the focus.
    const open = groveTrees(
      [],
      { x: 0, y: 0 },
      200,
      () => true,
      () => 0.2,
      [],
    );
    expect(open.length).toBeGreaterThan((Math.PI * 200 * 200 * 0.14 * 0.5) / 36);
    const near = groveTrees(
      [],
      { x: 0, y: 0 },
      200,
      () => true,
      () => 0.2,
      [],
      50,
    );
    expect(near).toHaveLength(50);
    const reach = Math.max(...near.map((t) => Math.hypot(t.pos.x, t.pos.y)));
    expect(open.filter((t) => Math.hypot(t.pos.x, t.pos.y) < reach).length).toBeLessThanOrEqual(50);
  });
});
