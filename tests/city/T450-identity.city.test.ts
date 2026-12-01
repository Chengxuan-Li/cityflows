import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { openBundled, projectFile, realPlaceBuilds } from '../../bench/bundled-cities';
import { compile } from '../../src/network';
import { openProject } from '../../src/project/open';
import { saveProjectJson } from '../../src/project/save';
import type { City } from '../../src/schema';
import { limit } from '../timeouts';

/** Of plain data, maps and typed arrays, whatever the order of keys. */
function hash(value: unknown): string {
  const digest = createHash('sha256');
  let text = '';
  const add = (v: unknown) => {
    if (v instanceof Map) add([...v]);
    else if (ArrayBuffer.isView(v)) add(Array.from(v as Float64Array));
    else if (Array.isArray(v)) {
      text += `[${v.length}]`;
      v.forEach(add);
    } else if (typeof v === 'object' && v !== null)
      for (const key of Object.keys(v).sort()) {
        text += `${key}:`;
        add((v as Record<string, unknown>)[key]);
      }
    else text += `${typeof v}${String(v)};`;
    if (text.length < 1e6) return;
    digest.update(text);
    text = '';
  };
  add(value);
  return digest.update(text).digest('hex');
}

const compiled = (city: City) => {
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  expect('transit' in result.compiled).toBe(false);
  return hash(result);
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
    expect(hash(JSON.parse(saved).city)).toBe(hash(archive.city));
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
    expect(compiled({ ...project.city, transit })).toBe(compiled(project.city));
  });
});
