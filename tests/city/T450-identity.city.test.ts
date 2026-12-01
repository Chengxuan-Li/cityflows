import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, test } from 'vitest';
import { openBundled, projectFile, realPlaceBuilds } from '../../bench/bundled-cities';
import { compile } from '../../src/network';
import { openProject } from '../../src/project/open';
import { saveProjectJson } from '../../src/project/save';
import type { City } from '../../src/schema';
import { limit } from '../timeouts';

const compiled = (city: City) => {
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  expect('transit' in result.compiled).toBe(false);
  return result;
};

// Nothing is pinned to the importer or the geometry of the day: an archive is compared with its
// own saves, and its compile with the same city given an empty plan. (Archives are written in the
// builder's key order, a save in the schema's, so the first save moves keys, as it always has.)
describe('ten archives without a plan compile and serialize as before', () => {
  test.for(Object.keys(realPlaceBuilds))('%s', { timeout: limit(300_000) }, async (id) => {
    const archive = JSON.parse(readFileSync(projectFile(id), 'utf8'));
    const project = await openBundled(id);
    expect('transit' in project.city).toBe(false);
    const { projectId, savedAt, licenses } = archive.manifest;
    const saved = await saveProjectJson(project, { projectId, savedAt, licenses });
    expect(isDeepStrictEqual(JSON.parse(saved).city, archive.city)).toBe(true);
    const reopened = await openProject(saved);
    if (!reopened.ok) throw new Error(reopened.error);
    const again = await saveProjectJson(reopened.project, { projectId, savedAt, licenses });
    expect(again === saved).toBe(true);

    const transit = {
      stops: {},
      lines: {},
      vehicleTypes: {},
      depots: {},
      source: 'imported',
    } as const;
    const [without, withEmpty] = [project.city, { ...project.city, transit }].map(compiled);
    expect(isDeepStrictEqual(withEmpty, without)).toBe(true);
  });
});
