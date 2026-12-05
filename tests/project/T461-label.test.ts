import { expect, it } from 'vitest';
import { createGeoReference } from '../../src/geo/projection';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { labelGenerated } from '../../src/importers/generated';
import { createManifest } from '../../src/project/manifest';
import { openProject } from '../../src/project/open';
import { saveProject, saveProjectJson } from '../../src/project/save';
import { scenarioSchema, type City } from '../../src/schema';

const options = { pattern: 'organic' as const, seed: 7, blocks: 8 };

/** A hand-made city as the importer leaves it: OpenStreetMap's source and name. */
function imported(): City {
  return {
    ...grid5x5(),
    name: 'OpenStreetMap import',
    geo: {
      ...createGeoReference({ lon: 6.5, lat: 54.5 }),
      bbox: [6.49, 54.49, 6.51, 54.51],
      source: {
        kind: 'osm',
        snapshotDate: null,
        attribution:
          '© OpenStreetMap contributors, ODbL 1.0 (https://www.openstreetmap.org/copyright)',
        importerVersion: '1',
        inferredCount: 3,
      },
    },
  };
}

it('T461 no ODbL, says generated', () => {
  expect(createManifest(imported(), {}).licenses).toEqual(['ODbL-1.0']);
  const city = labelGenerated(imported(), { version: 1, options });
  expect(city.geo!.source).toMatchObject({ kind: 'generated', attribution: 'Generated city' });
  expect(city.geo!.source.inferredCount).toBe(3);
  expect(city.name).toBe('Generated city 7');
  const manifest = createManifest(city, {});
  expect(manifest.licenses).toEqual([]);
  expect(manifest.attribution).toBe('Generated city');
});

it.each([saveProject, saveProjectJson])(
  'T461 save, reopen: the options are there',
  async (save) => {
    const city = labelGenerated(imported(), { version: 1, options });
    const project = { city, scenarios: [scenarioSchema.parse(defaultScenario('grid5x5'))] };
    const opened = await openProject(await save(project));
    expect(opened).toEqual({ ok: true, project });
    if (!opened.ok) return;
    expect(opened.project.city.geo!.source.generator).toEqual({ version: 1, options });
  },
);
