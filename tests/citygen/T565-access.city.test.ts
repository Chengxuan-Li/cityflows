import { expect, test } from 'vitest';
import { generate, generatedXml, morphologyOf } from '../../src/citygen/morphology/generate';
import { importerAccess } from '../../src/citygen/morphology/greenery';
import { builtMorphologies } from '../../src/citygen/morphology/registry';
import { cumulativeLengths, pointAtDistance } from '../../src/geo/polyline';
import { importOsm } from '../../src/importers/osm';
import { compile } from '../../src/network';
import { treeContext } from '../../src/render/street';
import { placeTrees } from '../../src/render/vegetation';
import { limit } from '../timeouts';

// TASK-565: greenery keeps street trees off the ways the importer will make onto the streets
// (`importerAccess`, a copy of the importer's rule: src/citygen may import nothing of the
// importer's). The real importer, run on every generated town, must agree: the same number of
// places (homes and workplaces by street block and use, car parks mapped as areas), and their
// connectors at the predicted points within a lane's offset. The few that stay off are on the other
// carriageway of a wide street, or where the importer's connector repair moves one.

const OPTIONS = { importerVersion: '1', context: true, terrain: false } as const;
const NEAR_M = 6;

test(
  "the greenery's access points are the importer's",
  () => {
    let near = 0,
      all = 0;
    for (const id of builtMorphologies().map((m) => m.id))
      for (const seed of [1, 2]) {
        const g = generate({ morphology: id, seed, styleSeed: 1, sizeM: morphologyOf(id).sizeM });
        const result = importOsm(generatedXml(g), OPTIONS);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        const compiled = compile(result.city);
        expect(compiled.ok).toBe(true);
        if (!compiled.ok) return;
        const city = compiled.compiled;
        // The city's y runs south, the plan's north.
        const predicted = importerAccess({ ...g, yards: [] }).map(([p]) => ({ x: p.x, y: -p.y }));
        const places = Object.values(result.city.places).filter(
          (p) => p.provenance.inferred?.includes('blockAggregation') || p.kind === 'parking',
        );
        expect(predicted.length, `${id} seed ${seed}`).toBe(places.length);
        for (const place of places)
          for (const c of place.connectors) {
            const lane = city.lanes[city.index.lane.get(`${c.roadId}#${c.lane}`)!]!;
            const at = pointAtDistance(
              lane.polyline,
              cumulativeLengths(lane.polyline),
              c.positionM,
            );
            const d = Math.min(...predicted.map((p) => Math.hypot(p.x - at.x, p.y - at.y)));
            all++;
            if (d <= NEAR_M) near++;
          }
      }
    expect(near / all).toBeGreaterThanOrEqual(0.88);
  },
  limit(600_000),
);

// TASK-565: a generated town maps every street tree it plants; with `context.streetTrees:
// 'mapped'` (the lab sets it) the renderer adds none of its own beside them.
test('a town whose street trees are mapped gets no street trees of the renderer', () => {
  const g = generate({ morphology: 'grid', seed: 1, styleSeed: 1, sizeM: 400 });
  const result = importOsm(generatedXml(g), OPTIONS);
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  const compiled = compile(result.city);
  expect(compiled.ok).toBe(true);
  if (!compiled.ok) return;
  const features = result.city.context?.features ?? [];
  const plain = placeTrees(compiled.compiled, treeContext(result.city)).counts;
  const mapped = placeTrees(
    compiled.compiled,
    treeContext({ ...result.city, context: { features, streetTrees: 'mapped' } }),
  ).counts;
  expect(plain.street).toBeGreaterThan(0);
  expect(mapped.street).toBe(0);
  expect(mapped.osm).toBe(plain.osm);
});
