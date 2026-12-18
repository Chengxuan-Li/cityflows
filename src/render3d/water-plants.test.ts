import { describe, expect, test } from 'vitest';
import type { Vec2 } from '../geo/vec2';
import type { WaterLevel } from './water';
import {
  buildWaterPlants,
  stillWater,
  waterKind,
  waterPlantSpots,
  willowGeometry,
} from './water-plants';

const square = (x: number, y: number, w: number, h: number): Vec2[] => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
];
const level = (ring: Vec2[]): WaterLevel => ({
  minX: Math.min(...ring.map((p) => p.x)),
  maxX: Math.max(...ring.map((p) => p.x)),
  minY: Math.min(...ring.map((p) => p.y)),
  maxY: Math.max(...ring.map((p) => p.y)),
  y: 0,
  ring,
  holes: [],
});

describe('water plants', () => {
  test('a pond is still water; a river and a fountain are not', () => {
    const pond = square(0, 0, 60, 40),
      river = square(0, 0, 1000, 25);
    expect(stillWater(pond)).toBe(true);
    expect(stillWater(river)).toBe(false);
    expect(waterKind(level(pond), [])).toBe('still');
    expect(waterKind(level(pond), [{ class: 'water', sub: 'fountain', rings: [pond] }])).toBe(
      'none',
    );
    expect(waterKind(level(pond), [{ class: 'water', sub: 'river', rings: [pond] }])).toBe(
      'flowing',
    );
    expect(waterKind(level(river), [])).toBe('flowing');
  });

  test('lilies float on a pond, reeds stand at its edge, willows on its bank; none on a river', () => {
    const pond = level(square(0, 0, 120, 90));
    const spots = waterPlantSpots(
      [pond],
      { x: 60, y: 45 },
      500,
      () => true,
      () => 0,
    );
    expect(spots.pads.length).toBeGreaterThan(20);
    expect(spots.reeds.length).toBeGreaterThan(5);
    for (const pad of spots.pads) {
      expect(pad.pos.x).toBeGreaterThan(1);
      expect(pad.pos.x).toBeLessThan(119);
      expect(pad.pos.y).toBeGreaterThan(1);
      expect(pad.pos.y).toBeLessThan(89);
    }
    // Reeds within a couple of metres of the edge, on either side of it.
    for (const reed of spots.reeds) {
      const edge = Math.min(reed.pos.x, 120 - reed.pos.x, reed.pos.y, 90 - reed.pos.y);
      expect(Math.abs(edge)).toBeLessThan(2);
    }
    // Willows on land.
    for (const w of spots.willows)
      expect(w.pos.x < 0 || w.pos.x > 120 || w.pos.y < 0 || w.pos.y > 90).toBe(true);
    // The same spots on a rebuild.
    expect(
      waterPlantSpots(
        [pond],
        { x: 60, y: 45 },
        500,
        () => true,
        () => 0,
      ),
    ).toEqual(spots);
    const river = waterPlantSpots(
      [level(square(0, 0, 2000, 30))],
      { x: 1000, y: 15 },
      800,
      () => true,
      () => 0,
    );
    expect(river.pads).toHaveLength(0);
    expect(river.reeds.length).toBeGreaterThan(0);
  });

  test('no reeds off a quay or under a pier; no pads under a pier', () => {
    const pond = level(square(0, 0, 120, 90));
    const quay = waterPlantSpots(
      [pond],
      { x: 60, y: 45 },
      500,
      () => false,
      () => 0,
    );
    expect(quay.reeds).toHaveLength(0);
    expect(quay.willows).toHaveLength(0);
    const pier = { class: 'landuse', sub: 'pier', rings: [square(-5, -5, 130, 100)] };
    const decked = waterPlantSpots(
      [pond],
      { x: 60, y: 45 },
      500,
      () => true,
      () => 0,
      [pier],
    );
    expect(decked.pads).toHaveLength(0);
    expect(decked.reeds).toHaveLength(0);
  });

  test('builds instanced meshes, and lilies die back in winter', () => {
    const pond = level(square(0, 0, 120, 90));
    const spots = waterPlantSpots(
      [pond],
      { x: 60, y: 45 },
      500,
      () => true,
      () => 0,
    );
    spots.willows.push({ pos: { x: -4, y: 10 }, y: 0, heightM: 10, crownM: 12 });
    const summer = buildWaterPlants(spots, 'summer');
    expect(summer.counts.pads).toBe(spots.pads.length);
    expect(summer.group.getObjectByName('willows')).toBeDefined();
    const winter = buildWaterPlants(spots, 'winter');
    expect(winter.counts.pads).toBe(0);
    expect(winter.group.getObjectByName('lily pads')).toBeUndefined();
    summer.dispose();
    winter.dispose();
    const willow = willowGeometry();
    willow.computeBoundingBox();
    expect(willow.boundingBox!.max.y).toBeLessThanOrEqual(1.01);
    expect(willow.boundingBox!.max.x).toBeGreaterThan(0.9);
  });
});
