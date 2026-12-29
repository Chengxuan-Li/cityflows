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
import { readSummary, summaryBytes, type CutSummary } from '../../dev/globe/near-summary';
import { EXTENT, tileFrame, type RawFeature, type Unit } from '../../dev/globe/overture';
import { worldSheet, type Sheets } from '../../dev/globe/sheets';

const calls = vi.hoisted(() => ({ imports: 0, compiles: 0 }));
/** What fails: the import, or the compile of a city with streets. */
const fails = vi.hoisted(() => ({ at: undefined as 'import' | 'compile' | undefined }));
vi.mock('../../src/importers/osm', async (original) => {
  const real = await original<typeof import('../../src/importers/osm')>();
  return {
    ...real,
    importOsmData: (...asked: Parameters<typeof real.importOsmData>) => {
      calls.imports++;
      if (fails.at === 'import') throw new TypeError('no import');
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
      if (fails.at === 'compile' && Object.keys(asked[0].roads).length)
        return { ok: false, diagnostics: [{ severity: 'error', code: 'no_compile', message: '' }] };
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
 * under a roof on posts, a row of garages that the map does not call so, a mast on a roof, a cliff by a
 * house and the pond, and a power line that goes on far past the tile. */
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
    box('w903', 1450, 2660, 40, 45, { class: 'house', height: 7 }),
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
  const tagged = (type: number, record: string, geometry: Unit[], tags: Record<string, string>) =>
    ({
      ...{ id: `gers-${record}`, type, crosses: false, geometry: [geometry] },
      props: { sources: osm(record), source_tags: JSON.stringify(tags) },
    }) as RawFeature;
  made.facts.land.push(
    tagged(2, 'w920', [at(1250, 2690), at(1750, 2720)], { natural: 'cliff', height: '12' }),
  );
  const towers = [at(3700, 1000), at(4050, 1000), at(4390, 1010)];
  made.facts.infrastructure.push(
    tagged(1, 'n921', [at(2250, 1716)], { man_made: 'mast', height: '6' }),
    tagged(2, 'w922', towers, { power: 'line', voltage: '110000' }),
    ...towers.map((tower, i) => tagged(1, `n93${i}`, [tower], { power: 'tower' })),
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
    // A job that is given what it needs has no facts, and no heights.
    cores?.given ? undefined : facts,
    features,
    cores?.given ? () => NaN : heightAt,
    {
      ...{ layers, cells: 80, landCover: false, crowns: 'kit', quarters },
      ...(layers.length < detailLayers.length && { seconds: ['decor'] }),
    },
    [],
    cores,
  );
const bytesOf = async (parts: readonly DetailPart[]) =>
  Buffer.from(
    await packTile(here, {
      parts: parts.map(({ transfer, ...part }) => (void transfer, keptOf(part))),
    }),
  ).toString('base64');
/** The parts of the buildings' half. */
const localOf = (parts: readonly DetailPart[], block = 0) =>
  parts.filter(
    ({ name, rest, ...part }) =>
      part.block === block && (name === 'buildings' || (name === 'decor' && rest)),
  );
const local: DetailLayer[] = ['buildings', 'decor'];
const raised = () => houses.map((house) => ({ ...house, heightM: house.heightM! + 7 }));

/** The whole near detail, and what its streets told its buildings, by block. */
function whole(quarters?: readonly number[]) {
  const summaries = new Map<number, CutSummary>();
  const made = build(detailLayers, houses, quarters, {
    handOver: (block, summary) => void summaries.set(block, summary),
  });
  expect(made.stats).toMatchObject({ ok: true, errors: [] });
  return { ...made, summaries };
}

describe('from a summary', () => {
  const { parts, summaries } = whole();

  it('has what the two halves share', () => {
    const { canopies, land, terrain, ground, lines, cuts } = summaries.get(0)!;
    expect(canopies.size).toBe(1);
    const classes = new Set(land.map((feature) => feature.class));
    for (const name of ['structure', 'landform', 'power_line', 'water', 'green'])
      expect(classes).toContain(name);
    expect(lines.length).toBeGreaterThan(2);
    // The pond, by the cliff.
    expect(cuts).toHaveLength(1);
    // Past what is read there is no ground, and no number that could pass for one.
    const { originM, cols, rows, box, more } = ground;
    expect(box[2] - box[0] + 1).toBeLessThan(cols);
    expect(terrain.groundAt(originM.x, originM.y)).toBeNaN();
    // The line's last support stands out there.
    expect(more.at.length).toBeGreaterThan(0);
    expect([...more.at].every((at) => at < cols * rows)).toBe(true);
    const ends = land.flatMap((f) => (f.class === 'power_line' && f.kind === 'line' ? f.line : []));
    expect(ends).toHaveLength(3);
    for (const { x, y } of ends) expect(terrain.groundAt(x, y)).toBeGreaterThan(200);
  });

  it('a job makes the same buildings, and neither imports nor compiles', async () => {
    const again = build(local, houses, undefined, { given: summaries });
    expect(again.stats).toMatchObject({ ok: true, errors: [], counts: { structures: 1 } });
    expect(calls).toEqual({ imports: 0, compiles: 0 });
    expect(again.parts.map(({ name }) => name)).toEqual(local);
    expect(await bytesOf(again.parts)).toBe(await bytesOf(localOf(parts)));
    // Anything else needs the city.
    expect(() => build(['ground'], houses, undefined, { given: summaries })).toThrow(/nothing to/);
  });

  it('they come out the same of its bytes, a house over the edge of the tile too', async () => {
    const bytes = summaryBytes(summaries.get(0)!);
    const back = readSummary(bytes);
    expect(Buffer.from(summaryBytes(back)).equals(Buffer.from(bytes))).toBe(true);
    const { limits } = { limits: frame.sideM / 2 };
    const over = houses.find(({ ref }) => ref?.endsWith('w900') || ref?.endsWith('way/900'))!;
    const xs = over.rings[0]!.map(({ x }) => x);
    expect(Math.min(...xs)).toBeLessThan(limits);
    expect(Math.max(...xs)).toBeGreaterThan(limits);
    const given = new Map([[0, back]]);
    const again = build(local, houses, undefined, { given });
    expect(await bytesOf(again.parts)).toBe(await bytesOf(localOf(parts)));
    // And with higher houses, on one of which the mast stands.
    const now = await bytesOf(build(local, raised(), undefined, { given }).parts);
    expect(now).toBe(await bytesOf(build(local, raised()).parts));
    expect(now).not.toBe(await bytesOf(again.parts));
    expect(calls.imports).toBe(1);
  });

  it('they are made without a job too, in quarters, with higher houses', async () => {
    const { summaries } = whole([2, 1]);
    const { parts } = build(local, raised(), [2, 1]);
    calls.imports = 0;
    for (const quarter of [2, 1]) {
      const back = readSummary(summaryBytes(summaries.get(quarter)!));
      const steps = buildingParts(frame, back, raised(), [], { quarter });
      const made: DetailPart[] = [];
      let step = steps.next();
      for (; !step.done; step = steps.next()) if (step.value) made.push(step.value);
      expect(step.value).toMatchObject({ ok: true, errors: [] });
      expect(made).toHaveLength(2);
      expect(await bytesOf(made)).toBe(await bytesOf(localOf(parts, quarter)));
    }
    expect(calls.imports).toBe(0);
  });

  it.each(['import', 'compile'] as const)(
    'is not handed over where the streets are left out after the %s, and the job says so',
    (at) => {
      fails.at = at;
      let handed = 0;
      const all = build(detailLayers, houses, undefined, { handOver: () => void handed++ });
      const some = build(local);
      fails.at = undefined;
      for (const { stats, parts } of [all, some]) {
        expect(stats.errors).toEqual([
          expect.stringMatching(/^import: streets and rails left out/),
        ]);
        expect(stats.errors[0]).toContain(`no${at === 'import' ? ' ' : '_'}${at}`);
        expect(stats.counts.streetless).toBe(1);
        expect(parts.some(({ name }) => name === 'buildings')).toBe(true);
      }
      expect(handed).toBe(0);
    },
  );

  it('bytes that are no summary of this form are refused', () => {
    const bytes = summaryBytes(summaries.get(0)!);
    const changed = (at: number) => {
      const other = bytes.slice();
      other[at]!++;
      return other;
    };
    expect(() => readSummary(changed(0))).toThrow('other bytes');
    expect(() => readSummary(changed(4))).toThrow('form 2');
    expect(() => readSummary(bytes.subarray(0, 9))).toThrow('too short');
    expect(() => readSummary(bytes.subarray(0, bytes.length - 8))).toThrow('cut off');
    expect(() => readSummary(new Uint8Array([...bytes, 0]))).toThrow('too long');
    // Wherever it lies in what was read.
    const within = new Uint8Array(bytes.length + 3);
    within.set(bytes, 3);
    expect(readSummary(within.subarray(3)).lines).toEqual(summaries.get(0)!.lines);
  });
});
