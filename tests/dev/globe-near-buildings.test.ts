// Prototype (not for main): the half of a near detail's work that its buildings decide
// (dev/globe/near-buildings.ts): what it is made of, and that it needs no import.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import ts from 'typescript';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { town } from './globe-town';
import { assembleBuildings } from '../../dev/globe/assemble';
import { packTile } from '../../dev/globe/cache';
import {
  buildDetail,
  detailLayers,
  type Cores,
  type DetailLayer,
  type DetailPart,
} from '../../dev/globe/detail';
import { keptOf } from '../../dev/globe/job-detail';
import { buildingParts } from '../../dev/globe/near-buildings';
import type { Summary } from '../../dev/globe/near-summary';
import { EXTENT, tileFrame, type RawFeature, type Unit } from '../../dev/globe/overture';
import { worldSheet, type Sheets } from '../../dev/globe/sheets';

const calls = vi.hoisted(() => ({ imports: 0, compiles: 0 }));
vi.mock('../../src/importers/osm', async (original) => {
  const real = await original<typeof import('../../src/importers/osm')>();
  return {
    ...real,
    importOsmData: (...asked: Parameters<typeof real.importOsmData>) => {
      calls.imports++;
      return real.importOsmData(...asked);
    },
  };
});
vi.mock('../../src/network/compile', async (original) => {
  const real = await original<typeof import('../../src/network/compile')>();
  return {
    ...real,
    compile: (...asked: Parameters<typeof real.compile>) => {
      calls.compiles++;
      return real.compile(...asked);
    },
  };
});
beforeEach(() => void Object.assign(calls, { imports: 0, compiles: 0 }));

// --- What the module imports ----------------------------------------------------------------------

/** The files of the repository that a module runs with: it and all it imports, but for types. */
function reach(start: string) {
  const found = new Set<string>();
  const isType = (clause: ts.ImportClause | undefined) => {
    if (!clause) return false;
    if (clause.isTypeOnly) return true;
    const { name, namedBindings: names } = clause;
    return (
      !name &&
      !!names &&
      ts.isNamedImports(names) &&
      names.elements.length > 0 &&
      names.elements.every(({ isTypeOnly }) => isTypeOnly)
    );
  };
  const visit = (file: string) => {
    if (found.has(file)) return;
    found.add(file);
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest);
    const follow = (name: ts.Node | undefined) => {
      if (!name || !ts.isStringLiteral(name) || !name.text.startsWith('.')) return;
      const path = resolve(dirname(file), name.text);
      const module = [`${path}.ts`, `${path}/index.ts`].find((name) => existsSync(name));
      if (module) visit(module);
      // What is no module of ours must at least be a file, or a line of this walk is wrong.
      else expect(existsSync(path.replace(/\?.*$/, '')), `${file}: ${name.text}`).toBe(true);
    };
    const walk = (node: ts.Node) => {
      if (ts.isImportDeclaration(node) && !isType(node.importClause)) follow(node.moduleSpecifier);
      if (ts.isExportDeclaration(node) && !node.isTypeOnly) follow(node.moduleSpecifier);
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)
        follow(node.arguments[0]);
      ts.forEachChild(node, walk);
    };
    walk(source);
  };
  const root = resolve(__dirname, '../..');
  visit(resolve(root, start));
  return [...found].map((file) => relative(root, file).replaceAll('\\', '/'));
}
const heavy = (files: readonly string[]) =>
  files.filter((file) =>
    /^src\/importers\/|^src\/network\/(compile|index)\.ts$|^dev\/globe\/detail\.ts$/.test(file),
  );

describe('the module', () => {
  it('runs without the importer, the compiler and detail.ts', () => {
    const files = reach('dev/globe/near-buildings.ts');
    expect(files).toContain('src/render3d/context.ts');
    expect(files.length).toBeGreaterThan(50);
    expect(heavy(files)).toEqual([]);
    // The walk finds them where they are.
    expect(heavy(reach('dev/globe/detail.ts'))).toEqual(
      expect.arrayContaining([
        'dev/globe/detail.ts',
        'src/importers/osm/index.ts',
        'src/network/compile.ts',
      ]),
    );
  });
});

// --- What it makes --------------------------------------------------------------------------------

const here = { z: 14, x: 8549, y: 5695 };
const frame = tileFrame(here);
const at = (x: number, y: number): Unit => [here.x * EXTENT + x, here.y * EXTENT + y];
const osm = (record: string) =>
  JSON.stringify([{ property: '', dataset: 'OpenStreetMap', record_id: `${record}@1` }]);
const world: Sheets = { world: worldSheet };

/** The town, with a house over the tile's east edge, and what the two halves share: a covered footbridge
 * under a roof on posts, and a row of garages that the map does not call so. */
function place() {
  const made = town(here);
  const box = (record: string, x: number, y: number, w: number, h: number, props: object) =>
    ({
      ...{ id: `gers-${record}`, type: 3, crosses: false },
      geometry: [[at(x, y), at(x + w, y), at(x + w, y + h), at(x, y + h)]],
      props: { ...props, sources: osm(record) },
    }) as RawFeature;
  made.own.buildings.push(
    box('w900', 4070, 1900, 40, 40, { class: 'house', height: 8 }),
    box('w901', 2300, 1846, 16, 44, { height: 3, roof_shape: 'flat' }),
    box('w902', 2110, 1711, 80, 10, { class: 'roof' }),
  );
  const ends = [at(2100, 1716), at(2340, 1716)];
  made.facts.segments.push({
    ...{ id: 'gers-w910', type: 2, crosses: false, geometry: [ends] },
    props: {
      ...{ sources: osm('w910'), subtype: 'road', class: 'footway' },
      road_flags: JSON.stringify([{ values: ['is_bridge', 'is_covered'] }]),
      level_rules: JSON.stringify([{ value: 1 }]),
      connectors: JSON.stringify(ends.map((_, i) => ({ connector_id: `gers-n91${i}`, at: i }))),
    },
  });
  ends.forEach((end, i) =>
    made.facts.connectors.push({
      ...{ id: `gers-n91${i}`, type: 1, crosses: false, geometry: [[end]] },
      props: { sources: osm(`n91${i}`) },
    }),
  );
  return made;
}
const { own, facts, heightAt } = place();
const housesBy = (sheets: Sheets) => assembleBuildings(frame, own, [], sheets).features;
const houses = housesBy(world);

const build = (
  layers: readonly DetailLayer[],
  features = houses,
  quarters?: readonly number[],
  cores?: Cores,
) =>
  buildDetail(
    frame,
    // A job that is given what it needs has no facts.
    cores?.given ? undefined : facts,
    features,
    heightAt,
    { layers, cells: 80, landCover: false, crowns: 'kit', quarters },
    [],
    cores,
  );
const bytesOf = async (parts: readonly DetailPart[]) =>
  Buffer.from(
    await packTile(here, {
      parts: parts.map(({ transfer, ...part }) => (void transfer, keptOf(part))),
    }),
  ).toString('base64');
const named = (parts: readonly DetailPart[], name: DetailLayer, block = 0) =>
  parts.filter((part) => part.name === name && part.block === block);

/** The whole near detail, and what its streets told its buildings, by block. */
function whole(quarters?: readonly number[]) {
  const summaries = new Map<number, Summary>();
  const made = build(detailLayers, houses, quarters, {
    handOver: (block, summary) => void summaries.set(block, summary),
  });
  expect(made.stats).toMatchObject({ ok: true, errors: [] });
  return { ...made, summaries };
}

describe('from a summary', () => {
  it('a job makes the same buildings, and neither imports nor compiles', async () => {
    const { parts, summaries } = whole();
    expect(calls).toEqual({ imports: 1, compiles: 1 });
    expect(summaries.get(0)!.canopies.size).toBe(1);
    const again = build(['buildings'], houses, undefined, { given: summaries });
    expect(again.stats).toMatchObject({ ok: true, errors: [] });
    expect(calls).toEqual({ imports: 1, compiles: 1 });
    expect(again.parts.map(({ name }) => name)).toEqual(['buildings']);
    expect(await bytesOf(again.parts)).toBe(await bytesOf(named(parts, 'buildings')));
  });

  it('they are made without a job too, in quarters, with other rules', async () => {
    const { summaries } = whole([2, 1]);
    const higher = housesBy({ world: { ...worldSheet, 'height.default': 22 } });
    const { parts } = build(['buildings'], higher, [2, 1]);
    calls.imports = 0;
    for (const quarter of [2, 1]) {
      const steps = buildingParts(frame, summaries.get(quarter)!, higher, [], {
        layers: ['buildings'],
        quarter,
      });
      const made: DetailPart[] = [];
      let step = steps.next();
      for (; !step.done; step = steps.next()) if (step.value) made.push(step.value);
      expect(step.value).toMatchObject({ ok: true, errors: [] });
      expect(made).toHaveLength(1);
      expect(await bytesOf(made)).toBe(await bytesOf(named(parts, 'buildings', quarter)));
    }
    expect(calls.imports).toBe(0);
  });
});
