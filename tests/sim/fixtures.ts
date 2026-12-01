import { expect } from 'vitest';
import type { Vec2 } from '../../src/geo/vec2';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { compile } from '../../src/network';
import type { City, TripRequest } from '../../src/schema';

export function setup(city: City) {
  const result = compile(city);
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  if (!result.ok) throw new Error('Fixture must compile');
  return result.compiled;
}

export function scenario(seed = 1) {
  return { ...defaultScenario('grid5x5', seed), startS: 100, endS: 7300 };
}

export function trips(city: City, count: number, spacingS = 0): TripRequest[] {
  const [origin, destination] = Object.values(city.places);
  return Array.from({ length: count }, (_, i) => ({
    id: `trip:${i}`,
    personId: null,
    originPlaceId: origin!.id,
    destinationPlaceId: destination!.id,
    departS: 100 + i * spacingS,
    mode: 'car',
    vehicleClass: 'car',
    purpose: 'private',
    legs: [],
  }));
}

/** A car's body with its rear where its front was one length before, as it drives its path, 0.1 m
 * less a side; a straight box along the front's heading swings out in a turn. */
export function bodyBox(trail: Vec2[], heading: number, size = { lengthM: 4.5, widthM: 1.8 }) {
  const front = trail.at(-1)!;
  let rear = {
    x: front.x - size.lengthM * Math.cos(heading),
    y: front.y - size.lengthM * Math.sin(heading),
  };
  let driven = 0;
  for (let i = trail.length - 1; i > 0; i--) {
    const [a, b] = [trail[i]!, trail[i - 1]!];
    const step = Math.hypot(a.x - b.x, a.y - b.y);
    if (driven + step >= size.lengthM) {
      const t = (size.lengthM - driven) / step;
      rear = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      break;
    }
    driven += step;
  }
  return {
    x: (front.x + rear.x) / 2,
    y: (front.y + rear.y) / 2,
    heading: Math.atan2(front.y - rear.y, front.x - rear.x),
    lengthM: size.lengthM - 0.2,
    widthM: size.widthM - 0.2,
  };
}
