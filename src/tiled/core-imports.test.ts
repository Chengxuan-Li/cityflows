import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

/**
 * The tiled core is shared by the apps that draw tiles (docs/decisions/2026-12-28-shared-basis.md):
 * a file of it (`CORE`) imports only files of the core, and `geo/projection` for its types. A
 * package is allowed only where this list names it.
 */
const PACKAGES: Record<string, readonly string[]> = {
  // Cut 6: the formats are three-free; a view makes its geometries here.
  'three-adapter.ts': ['three'],
  // TASK-736: meshoptimizer's index codec (its decoder loaded by the decode worker; the encoder's
  // types only, a build gives it).
  'geometry3d.ts': ['meshoptimizer/decoder', 'meshoptimizer/encoder'],
};

/** The core's files, by name: on main every file of src/tiled. An app that keeps its own files
 * beside them (Frankfurt's line, TASK-709) checks the same list: a core file may not import one of
 * the app's. Each must exist; a new core file joins the list. */
const CORE = new Set([
  'coarse.ts',
  'far-roofs.ts',
  'file-cache.ts',
  'format.ts',
  'geometry3d.ts',
  'grid.ts',
  'layers/format.ts',
  'layers/terrain/heights.ts',
  'layers/terrain/view.ts',
  'layers/tile.ts',
  'lod.ts',
  'pack-open.ts',
  'place-names.ts',
  'pmtiles.ts',
  'release.ts',
  'stream3d.ts',
  'three-adapter.ts',
  'tile-decoder.ts',
  'tile-protocol.ts',
  'tile-worker.ts',
  'tiles.ts',
]);

const here = dirname(fileURLToPath(import.meta.url));
const projection = resolve(here, '../geo/projection');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.tsx?$/.test(name) && !name.endsWith('.test.ts') ? [path] : [];
  });
}

/** A file's imports and re-exports: the specifier, and whether only types come through it. */
function importsOf(source: string) {
  const out: { spec: string; typeOnly: boolean }[] = [];
  const statement =
    /(?:^|\n)\s*(?:import|export)\s+(type\s+)?([^'";]*?)\s*from\s*['"]([^'"]+)['"]|(?:^|\n)\s*import\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;
  for (const m of source.matchAll(statement)) {
    const named = /^\{([^}]*)\}$/.exec(m[2]?.trim() ?? '');
    const names =
      named?.[1]!
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean) ?? [];
    const typeOnly = !!m[1] || (names.length > 0 && names.every((n) => n.startsWith('type ')));
    out.push({ spec: (m[3] ?? m[4] ?? m[5])!, typeOnly });
  }
  return out;
}

test('a core file imports only core files, and the types of geo/projection', () => {
  const bad: string[] = [];
  const nameOf = (file: string) => relative(here, file).replaceAll('\\', '/');
  const core = files(here).filter((file) => CORE.has(nameOf(file)));
  expect(core.map(nameOf).sort()).toEqual([...CORE].sort());
  for (const file of core) {
    const name = nameOf(file);
    for (const { spec, typeOnly } of importsOf(readFileSync(file, 'utf8'))) {
      if (!spec.startsWith('.')) {
        if (!PACKAGES[name]?.includes(spec)) bad.push(`${name} imports the package ${spec}`);
        continue;
      }
      const target = resolve(dirname(file), spec);
      if (target === projection && typeOnly) continue;
      if (!CORE.has(`${nameOf(target)}.ts`)) bad.push(`${name} imports ${spec}`);
    }
  }
  expect(bad).toEqual([]);
});

test('the check sees value, type and package imports', () => {
  expect(
    importsOf(
      [
        "import type { A } from '../geo/projection';",
        "import { type B, type C } from './grid';",
        "import { D, type E } from '../render/style';",
        "export { F } from 'three';",
        "const g = import('./lazy');",
      ].join('\n'),
    ),
  ).toEqual([
    { spec: '../geo/projection', typeOnly: true },
    { spec: './grid', typeOnly: true },
    { spec: '../render/style', typeOnly: false },
    { spec: 'three', typeOnly: false },
    { spec: './lazy', typeOnly: false },
  ]);
});
