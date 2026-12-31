import { isDeepStrictEqual } from 'node:util';
import { describe, expect, test } from 'vitest';
import {
  archiveDocument,
  localPlace,
  openBundled,
  realPlaceBuilds,
} from '../../bench/bundled-cities';
import { compile } from '../../src/network';
import { openProject } from '../../src/project/open';
import { saveProjectJson } from '../../src/project/save';
import type { City } from '../../src/schema';
import { limit } from '../timeouts';

const compiled = (city: City) => {
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  return result;
};

// Nothing is pinned to the importer or the geometry of the day: an archive is compared with its
// own saves, and its compile without its plan (TASK-453) with the same city given an empty plan and
// with its own: but for the compiled plan and the rail lines in it (TASK-454), the same. (Archives are written in the
// builder's key order, a save in the schema's, so the first save moves keys, as it always has.)
describe('ten archives without their plan compile and serialize as before', () => {
  test.for(Object.keys(realPlaceBuilds).filter(localPlace))(
    '%s',
    { timeout: limit(300_000) },
    async (id) => {
      const archive = await archiveDocument(id);
      const project = await openBundled(id);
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
      const { transit: plan, ...bare } = project.city;
      expect(Object.keys(plan!.stops).length).toBeGreaterThan(0);
      const [without, withEmpty] = [bare, { ...bare, transit }].map(compiled);
      expect('transit' in without!.compiled).toBe(false);
      expect(isDeepStrictEqual(withEmpty, without)).toBe(true);
      const { compiled: planned, ...rest } = compiled(project.city);
      expect(planned.transit!.linesOff).toBe(0);
      const same: Partial<typeof planned> = { ...planned };
      delete same.transit;
      expect(same.rail!.lines!.length).toBeGreaterThan(0);
      same.rail = { ...same.rail! };
      delete same.rail.lines;
      expect(isDeepStrictEqual({ ...rest, compiled: same }, without)).toBe(true);
    },
  );
});
