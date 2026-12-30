import { expect, test } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import { compile } from '../../src/network';

// The edge of an import's box can leave a few centimetres of a way beside a junction.
test.each([0.02, 0.08, 0.099, 0.12])('a road of %f m keeps both ends of its lanes', (lengthM) => {
  const { city, node, road } = buildCity('Tiny road', 1);
  const middle = node(0, 0),
    end = node(lengthM, 0);
  road(node(-100, 0), middle);
  road(middle, node(0, 100));
  const tiny = [road(middle, end), road(end, middle)];
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  for (const { id } of tiny) {
    const compiled = result.compiled.roads[result.compiled.index.road.get(id)!]!;
    expect(compiled.stations.length).toBeGreaterThanOrEqual(2);
    for (const idx of compiled.lanes) {
      const lane = result.compiled.lanes[idx]!;
      expect(lane.polyline.length).toBeGreaterThanOrEqual(2);
      expect(lane.lengthM).toBeGreaterThan(0);
    }
  }
});
