// Prototype (not for main): the half of a near detail that is made where it is looked at
// (dev/globe/near-local.ts): what it is made of, and that it needs no import.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { town } from './globe-town';
import { assembleBuildings } from '../../dev/globe/assemble';
import { packTile } from '../../dev/globe/cache';
import {
  buildDetail,
  detailLayers,
  type Core,
  type Cores,
  type DetailLayer,
  type DetailPart,
} from '../../dev/globe/detail';
import { housesOf } from '../../dev/globe/houses';
import { keptOf } from '../../dev/globe/job-detail';
import { furnished } from '../../dev/globe/near-buildings';
import { cityOf } from '../../dev/globe/near-city';
import { localLayers, localParts, localSeconds } from '../../dev/globe/near-local';
import { placeOf } from '../../dev/globe/near-part';
import { limits } from '../../dev/globe/near-limits';
import {
  readOwnSummary,
  readSummary,
  summaryBytes,
  type Summary,
} from '../../dev/globe/near-summary';
import { checkFile, readSummaryFile, summaryFile } from '../../dev/globe/pack-file';
import {
  EXTENT,
  lonLatToUnit,
  tileFrame,
  type RawFeature,
  type Unit,
} from '../../dev/globe/overture';
import { worldSheet, type Sheets } from '../../dev/globe/sheets';
import { polylineLength } from '../../src/geo/polyline';
import type { Vec2 } from '../../src/geo/vec2';
import type { CompiledCity } from '../../src/network';
import { elevatorLandings, elevatorPoints } from '../../src/render3d/elevators';
import { structureInstances } from '../../src/render3d/structures';
import type { WalkGraph } from '../../src/network/walk';

const calls = vi.hoisted(() => ({ imports: 0, compiles: 0 }));
/** What fails: the import, or the compile of a city with streets; or the next import alone, with `once`. */
const fails = vi.hoisted(() => ({
  at: undefined as 'import' | 'compile' | undefined,
  once: undefined as Error | undefined,
}));
/** Whether each road's surface gets a corner more on either side: in the middle of a piece of the first, and
 * 4 mm from another corner on the second. */
const twins = vi.hoisted(() => ({ on: false }));
vi.mock('../../src/importers/osm', async (original) => {
  const real = await original<typeof import('../../src/importers/osm')>();
  return {
    ...real,
    importOsmData: (...asked: Parameters<typeof real.importOsmData>) => {
      calls.imports++;
      const { once } = fails;
      fails.once = undefined;
      if (once) throw once;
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
      const made = real.compile(...asked);
      if (twins.on && made.ok)
        for (const road of made.compiled.roads) {
          const { surface } = road,
            half = surface.length / 2;
          if (half < 2) continue;
          const [a, b, c, d] = [0, 1, half, half + 1].map((i) => surface[i]!);
          const part = 0.004 / Math.hypot(d!.x - c!.x, d!.y - c!.y);
          const near = { x: c!.x + (d!.x - c!.x) * part, y: c!.y + (d!.y - c!.y) * part };
          surface.splice(half + 1, 0, near);
          surface.splice(1, 0, { x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2 });
        }
      return made;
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
    const files = reach('dev/globe/near-local.ts');
    expect(files).toEqual(
      expect.arrayContaining(['src/render3d/context.ts', 'src/render3d/footbridges.ts']),
    );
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

/** How far from the place of an elevator two of its levels meet: the app draws it 1.6 m wide, and asks for paths
 * to 0.3 m round that. */
const BESIDE_M = 1.05;

/** The town, with a house over the tile's east edge, and what the two halves share: a covered footbridge
 * under a roof on posts, a row of garages that the map does not call so, a mast on a roof, a cliff by a
 * house and the pond, a power line that goes on far past the tile, two elevators with paths on more than one level
 * (one that is mapped as a place, and one that is mapped as a building), a city wall that runs far past the
 * tile's edge and one that runs far into the next quarter, and past the edge a tall house with a tall mast. */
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
  /** A footway with the nodes `n<number>0` and `n<number>1` at its ends, a bridge above the ground. */
  const footway = (number: number, level: number, ends: Unit[], covered: string[] = []) => {
    const flags = [...(level ? ['is_bridge'] : []), ...covered];
    made.facts.segments.push({
      ...{ id: `gers-w${number}`, type: 2, crosses: false, geometry: [ends] },
      props: {
        ...{ sources: osm(`w${number}`), subtype: 'road', class: 'footway' },
        ...(flags.length && { road_flags: JSON.stringify([{ values: flags }]) }),
        ...(level && { level_rules: JSON.stringify([{ value: level }]) }),
        connectors: JSON.stringify(
          ends.map((_, i) => ({ connector_id: `gers-n${number}${i}`, at: i })),
        ),
      },
    });
    ends.forEach((end, i) =>
      made.facts.connectors.push({
        ...{ id: `gers-n${number}${i}`, type: 1, crosses: false, geometry: [[end]] },
        props: { sources: osm(`n${number}${i}`) },
      }),
    );
  };
  footway(910, 1, [at(2100, 1716), at(2340, 1716)], ['is_covered']);
  // Two levels meet at the place, and two more beside it, within the shaft that is drawn there.
  const lift = { x: 3000, y: 800 },
    side = lift.x + BESIDE_M / frame.mPerUnit;
  footway(941, 0, [at(lift.x, lift.y), at(lift.x, lift.y + 60)]);
  footway(942, 1, [at(lift.x, lift.y), at(lift.x + 60, lift.y)]);
  footway(943, 2, [at(side, lift.y), at(lift.x + 60, lift.y - 40)]);
  footway(944, 3, [at(side, lift.y), at(lift.x + 60, lift.y + 40)]);
  // And two in the middle of the building.
  made.own.buildings.push(box('w950', 3400, 796, 8, 8, { class: 'elevator' }));
  footway(951, 0, [at(3404, 800), at(3404, 860)]);
  footway(952, 1, [at(3404, 800), at(3464, 800)]);
  const tagged = (type: number, record: string, geometry: Unit[], tags: Record<string, string>) =>
    ({
      ...{ id: `gers-${record}`, type, crosses: false, geometry: [geometry] },
      props: { sources: osm(record), source_tags: JSON.stringify(tags) },
    }) as RawFeature;
  made.facts.land.push(
    tagged(2, 'w920', [at(1250, 2690), at(1750, 2720)], { natural: 'cliff', height: '12' }),
  );
  /** So many metres past the tile's east edge. */
  const past = (m: number) => EXTENT + Math.round(m / frame.mPerUnit);
  const walls = [
    [at(3750, 1200), at(past(110), 1210)],
    [at(1500, 1250), at(2700, 1240)],
  ];
  const towers = [at(3700, 1000), at(4050, 1000), at(4390, 1010)];
  made.facts.infrastructure.push(
    tagged(1, 'n940', [at(lift.x, lift.y)], { highway: 'elevator' }),
    tagged(1, 'n921', [at(2250, 1716)], { man_made: 'mast', height: '6' }),
    tagged(2, 'w922', towers, { power: 'line', voltage: '110000' }),
    ...towers.map((tower, i) => tagged(1, `n93${i}`, [tower], { power: 'tower' })),
    ...walls.map((wall, i) => tagged(2, `w97${i}`, wall, { barrier: 'city_wall' })),
    tagged(1, 'n961', [at(past(95) + 20, 3020)], { man_made: 'mast', height: '120' }),
  );
  const beside = [box('w960', past(95), 3000, 40, 40, { class: 'apartments', height: 130 })];
  return { ...made, beside };
}
const { own, facts, heightAt, beside: besideRaw } = place();
const housesBy = (sheets: Sheets) => assembleBuildings(frame, own, [], sheets).features;
const houses = housesBy(world);
const beside = assembleBuildings(frame, { buildings: besideRaw, parts: [] }, [], world).features;

const build = (
  layers: readonly DetailLayer[],
  features = houses,
  quarters?: readonly number[],
  cores?: Cores,
  round = beside,
) =>
  buildDetail(
    frame,
    // A job that is given what it needs has no facts, and no heights.
    cores?.given ? undefined : facts,
    features,
    cores?.given ? () => NaN : heightAt,
    {
      ...{ layers, cells: 80, landCover: false, crowns: 'kit', quarters },
      ...(layers.length < detailLayers.length && { seconds: localSeconds }),
    },
    round,
    cores,
  );
const bytesOf = async (parts: readonly DetailPart[]) =>
  Buffer.from(
    await packTile(here, {
      parts: parts.map(({ transfer, ...part }) => (void transfer, keptOf(part))),
    }),
  ).toString('base64');
/** The parts of the local half. */
const localOf = (parts: readonly DetailPart[], block = 0) =>
  parts.filter(
    ({ name, rest, ...part }) =>
      part.block === block &&
      localLayers.includes(name) &&
      (rest === true || !localSeconds.includes(name)),
  );
const local = localLayers;
const raised = () => houses.map((house) => ({ ...house, heightM: (house.heightM ?? 3) + 7 }));

/** The whole near detail, and what its streets told the rest, by block; and all paths of the first. */
function whole(quarters?: readonly number[]) {
  const summaries = new Map<number, Summary>();
  let walk: WalkGraph | undefined;
  const made = build(detailLayers, houses, quarters, {
    handOver: (block, summary) => void summaries.set(block, summary),
    keep: (_, { compiled }) => void (walk ??= compiled.walk),
  });
  expect(made.stats).toMatchObject({ ok: true, errors: [] });
  return { ...made, summaries, walk: walk! };
}

describe('from a summary', () => {
  const { parts, summaries, walk } = whole();

  it('has what the two halves share', () => {
    const summary = summaries.get(0)!;
    const { land, terrain, ground, streets, cuts, walkLinks, paths } = summary;
    const { all } = housesOf(frame, summary.region.read, placeOf(frame, summary.geo), houses, []);
    const features = furnished(summary, { all } as Parameters<typeof furnished>[1]);
    // The roof on posts stands over the footbridge; of that the summary says nothing.
    expect([...cityOf(summary, features).canopies().keys()]).toEqual([
      houses.find(({ sub }) => sub === 'roof')!.ref,
    ]);
    expect(walkLinks.length).toBeGreaterThan(0);
    expect(walkLinks.length).toBeLessThan(walk.links.length);
    expect(paths.length).toBeGreaterThan(5);
    const classes = new Set(land.map((feature) => feature.class));
    for (const name of ['structure', 'landform', 'power_line', 'water', 'green'])
      expect(classes).toContain(name);
    expect(classes).not.toContain('building');
    expect(streets.length).toBeGreaterThan(2);
    // The pond, by the cliff.
    expect(cuts).toHaveLength(1);
    const { cols, rows, raw, graded } = ground;
    expect(raw).toHaveLength(cols * rows);
    expect(graded.at.length).toBeGreaterThan(0);
    const ends = land.flatMap((f) => (f.class === 'power_line' && f.kind === 'line' ? f.line : []));
    expect(ends).toHaveLength(3);
    for (const { x, y } of ends) expect(terrain.groundAt(x, y)).toBeGreaterThan(200);
  });

  it('has each road with its two sides, also where two corners of one are nearly the same', () => {
    twins.on = true;
    let roads: CompiledCity['roads'] = [];
    let summary: Summary | undefined;
    build(detailLayers, houses, undefined, {
      handOver: (_, one) => void (summary = one),
      keep: (_, { compiled }) => void (roads = compiled.roads),
    });
    twins.on = false;
    // The app finds the sides by the number of corners (src/render/vegetation.ts).
    const sidesOf = ({ surface }: { surface: Vec2[] }) =>
      [surface.slice(0, surface.length / 2), surface.slice(surface.length / 2)].map(polylineLength);
    expect(roads.length).toBeGreaterThan(2);
    let short = 0;
    summary!.roads.forEach((road, i) => {
      expect(road.surface).toHaveLength(roads[i]!.surface.length);
      sidesOf(road).forEach((m, side) => expect(m).toBeCloseTo(sidesOf(roads[i]!)[side]!, 1));
      short += Number(road.surface.some((p, k) => k && isDeepStrictEqual(p, road.surface[k - 1])));
    });
    // Else it is not this that is tested: some lie by no path, and are to the centimetre.
    expect(short).toBeGreaterThan(0);
  });

  it('has the paths by which an elevator is as high, and has its doors', () => {
    const { land, lifts } = summaries.get(0)!;
    const near = { nodes: [], links: lifts } as unknown as WalkGraph;
    const { shafts } = elevatorPoints(land, walk);
    expect(shafts).toHaveLength(1);
    expect(shafts[0]).toMatchObject({ topM: 18, landings: { length: 4 } });
    expect(elevatorPoints(land, near).shafts).toEqual(shafts);
    // The same block's own frame.
    const { x, y, scale } = placeOf(frame, summaries.get(0)!.geo);
    const lift = houses.find(({ sub }) => sub === 'elevator')!;
    const rings = lift.rings.map((ring) =>
      ring.map((p) => ({ x: (p.x - x) / scale, y: (p.y - y) / scale })),
    );
    const landings = elevatorLandings(rings, walk);
    expect(landings).toHaveLength(2);
    expect(elevatorLandings(rings, near)).toEqual(landings);
    expect(lifts.length).toBeLessThan(walk.links.length);
  });

  it.each([
    ['over its edge', -5, 1],
    ['up to its edge', 5, 0],
  ])('a house on ground %s: its tile is to be built whole, and it says so', (_, from, past) => {
    const summary = summaries.get(0)!;
    const { ground, geo } = summary;
    const { x, y, scale } = placeOf(frame, geo);
    // By the west edge of the ground, half way down it.
    const west = ground.originM.x * scale + x + from,
      north = (ground.originM.y + (ground.rows / 2) * ground.cellM) * scale + y;
    // It begins on ground that is read.
    const [a, b, c, d] = [
      ...[
        { x: west, y: north },
        { x: west + 200, y: north },
      ],
      ...[
        { x: west + 200, y: north + 10 },
        { x: west, y: north + 10 },
      ],
    ];
    const far = { ...houses[0]!, ref: 'way/999', rings: [[a!, b!, c!, d!, a!]] };
    const given = new Map([[0, summary]]);
    const { stats, parts } = build(['buildings'], [...houses, far], undefined, { given });
    expect(stats.ok).toBe(!past);
    expect(stats.errors).toEqual(
      past ? ['core: 1 houses reach past the ground of the summary'] : [],
    );
    expect(parts).toHaveLength(past ? 0 : 1);
    // Beside the tile it is not drawn, and costs nothing.
    const round = build(['buildings'], houses, undefined, { given }, [...beside, far]);
    expect(round.stats.errors).toEqual([]);
  });

  it('has the ground of what a block draws past its edge: its city walls, whole', async () => {
    const { land } = summaries.get(0)!;
    const ends = land.flatMap((f) => (f.kind === 'line' && f.class === 'city_wall' ? f.line : []));
    const { x, scale } = placeOf(frame, summaries.get(0)!.geo);
    expect(Math.max(...ends.map((p) => p.x * scale + x))).toBeGreaterThan(frame.sideM / 2 + 100);
    // Each quarter has a wall that ends far from it; and the whole tile has both.
    for (const quarters of [undefined, [1, 0]]) {
      const all = whole(quarters);
      const given = new Map(
        [...all.summaries].map(([block, one]) => [block, readSummary(summaryBytes(one))]),
      );
      const { parts, stats } = build(local, houses, quarters, { given });
      expect(stats).toMatchObject({ ok: true, errors: [] });
      for (const block of given.keys())
        expect(await bytesOf(localOf(parts, block))).toBe(await bytesOf(localOf(all.parts, block)));
    }
  });

  it('has the ground of a part of a house that reaches far out of its outline', async () => {
    const long = houses.map((house) => {
      if (!house.ref?.endsWith('900')) return house;
      const [a, b, c, d] = house.rings[0]!;
      const out = { x: frame.sideM / 2 + 110, y: 0 };
      const ring = [a!, { ...b!, x: out.x }, { ...c!, x: out.x }, d!, a!];
      return { ...house, parts: [{ heightM: 5, rings: [ring] }] };
    });
    const told = new Map<number, Summary>();
    const all = build(detailLayers, long, undefined, {
      handOver: (b, one) => void told.set(b, one),
    });
    const again = build(local, long, undefined, { given: told });
    expect(again.stats.errors).toEqual([]);
    expect(await bytesOf(again.parts)).toBe(await bytesOf(localOf(all.parts)));
  });

  it('has the ground round a mast on a roof, for when an edit lowers the house', async () => {
    const given = new Map([[0, readSummary(summaryBytes(summaries.get(0)!))]]);
    const low = beside.map((house) => ({ ...house, heightM: 5, levels: 1 }));
    const live = build(local, houses, undefined, undefined, low);
    const again = build(local, houses, undefined, { given }, low);
    expect(again.stats.errors).toEqual([]);
    expect(await bytesOf(again.parts)).toBe(await bytesOf(live.parts));
    // It stands past the edge, where the tile does not draw it; but one that cannot be placed costs them all.
    const { land, geo, region, terrain } = given.get(0)!;
    const isLifted = (list: typeof beside) => {
      const { all } = housesOf(frame, region.read, placeOf(frame, geo), houses, list);
      const masts = structureInstances([...land, ...all], terrain);
      return masts.find(({ structure }) => structure.heightM === 120)!.lifted;
    };
    expect([isLifted(beside), isLifted(low)]).toEqual([true, false]);
  });

  it('a job makes the same buildings, and neither imports nor compiles', async () => {
    const again = build(local, houses, undefined, { given: summaries });
    expect(again.stats).toMatchObject({ ok: true, errors: [], counts: { structures: 1 } });
    expect(calls).toEqual({ imports: 0, compiles: 0 });
    expect(again.parts.map(({ name }) => name)).toEqual([
      ...['buildings', 'decor', 'water', 'trees', 'bridges', 'greenery', 'airport', 'decor'],
    ]);
    expect(await bytesOf(again.parts)).toBe(await bytesOf(localOf(parts)));
    // Anything else needs the city.
    for (const name of ['streets', 'ground', 'rail'] as const)
      expect(() => build([name], houses, undefined, { given: summaries })).toThrow(/nothing to/);
  });

  it('and nothing that is to be hosted is made of one', () => {
    const cores = new Map<number, Core>();
    const hosted = (layers: readonly DetailLayer[], from: Cores) =>
      buildDetail(
        ...([frame, facts, houses, heightAt] as const),
        { layers, cells: 80, landCover: false, crowns: 'kit', hostedOnly: true },
        beside,
        from,
      );
    const { parts } = hosted(['ground', 'water'], {
      keep: (block, core) => cores.set(block, core),
    });
    expect(parts.map(({ name }) => name)).toEqual(['ground']);
    expect(cores.get(0)!.left).toBeDefined();
    for (const from of [{ given: summaries }, { kept: cores }])
      expect(() => hosted(['water'], from)).toThrow('and not of a summary');
  });

  it('they come out the same of its bytes, a house over the edge of the tile too', async () => {
    const bytes = summaryBytes(summaries.get(0)!);
    const back = readSummary(bytes);
    expect(Buffer.from(summaryBytes(back)).equals(Buffer.from(bytes))).toBe(true);
    expect(back.ground).toEqual(summaries.get(0)!.ground);
    const limits = frame.sideM / 2;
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
      const steps = localParts(frame, back, raised(), beside, { quarter, crowns: 'kit' });
      const made: DetailPart[] = [];
      let step = steps.next();
      for (; !step.done; step = steps.next()) if (step.value) made.push(step.value);
      expect(step.value).toMatchObject({ ok: true, errors: [] });
      expect(made).toHaveLength(8);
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

  it('is not handed over either where the car parks are left out for want of room', () => {
    const handed: string[] = [];
    for (const [name, error] of [
      ['stopped', new TypeError('no ring')],
      ['full', new RangeError('Array buffer allocation failed')],
    ] as const) {
      fails.once = error;
      const { stats } = build(detailLayers, houses, undefined, {
        handOver: () => void handed.push(name),
      });
      expect(stats.errors).toEqual([expect.stringMatching(/^import: car parks left out/)]);
      expect(stats.lasting).toBe(name === 'full' ? undefined : 1);
    }
    expect(handed).toEqual(['stopped']);
  });

  describe('that is past a limit for those of a host', () => {
    const { all, one } = limits.roads!;
    const { allM } = limits['tracks[].line']!;
    beforeEach(() => {
      Object.assign(limits.roads!, { all: 1, one: 1 });
      limits['tracks[].line']!.allM = 1;
    });
    afterEach(() => {
      Object.assign(limits.roads!, { all, one });
      limits['tracks[].line']!.allM = allM;
    });
    const roads = summaries.get(0)!.roads.length;
    const past = [
      `its roads of ${roads}, of 1 at most`,
      `its roads: ${roads}, of 1 at most`,
      expect.stringMatching(/^its tracks\[\]\.line: \d+ m, of 1 m at most$/) as string,
    ];

    it('the job that made it builds all the same, and says so once', async () => {
      const again = build(detailLayers);
      expect(again.stats).toMatchObject({ ok: true, errors: [], past });
      expect(await bytesOf(again.parts)).toBe(await bytesOf(parts));
      // As it says of no other.
      expect(whole().stats.past).toEqual(past);
      Object.assign(limits.roads!, { all, one });
      limits['tracks[].line']!.allM = allM;
      expect(whole().stats).not.toHaveProperty('past');
    });

    it('in quarters too, each with all its layers', async () => {
      const quarters = build(detailLayers, houses, [1, 0]);
      expect(quarters.stats).toMatchObject({ ok: true, errors: [] });
      expect(new Set(quarters.stats.past).size).toBe(quarters.stats.past!.length);
      Object.assign(limits.roads!, { all, one });
      limits['tracks[].line']!.allM = allM;
      const without = build(detailLayers, houses, [1, 0]);
      expect(await bytesOf(quarters.parts)).toBe(await bytesOf(without.parts));
    });

    it('an edit works from what is kept of it', async () => {
      const cores = new Map<number, Core>();
      build(detailLayers, houses, undefined, { keep: (block, core) => cores.set(block, core) });
      expect(cores.get(0)!.left).toBeDefined();
      Object.assign(calls, { imports: 0, compiles: 0 });
      const edited = build(local, raised(), undefined, { kept: cores });
      expect(calls).toEqual({ imports: 0, compiles: 0 });
      expect(edited.stats).toMatchObject({ ok: true, errors: [], past });
      const anew = build(detailLayers, raised());
      expect(await bytesOf(edited.parts)).toBe(await bytesOf(localOf(anew.parts)));
    });

    it('as in the far north, where the cells of the ground are small', () => {
      Object.assign(limits.roads!, { all, one });
      limits['tracks[].line']!.allM = allM;
      // Longyearbyen.
      const [x, y] = lonLatToUnit(15.63, 78.22).map((unit) => Math.floor(unit / EXTENT));
      const north = { z: 14, x: x!, y: y! };
      const made = town(north);
      const { features } = assembleBuildings(tileFrame(north), made.own, [], world);
      const { stats, parts } = buildDetail(
        ...([tileFrame(north), made.facts, features, heightAt] as const),
        { layers: detailLayers, cells: 160, landCover: false, crowns: 'kit' },
      );
      expect(stats).toMatchObject({ ok: true, errors: [] });
      expect(stats.past).toEqual(['its ground, cells to a kilometre: 321, of 200 at most']);
      expect(parts.map(({ name }) => name)).toContain('buildings');
    });

    it('and from a host it is none', async () => {
      const file = await summaryFile(summaries.get(0)!);
      const why = `not a summary of a near detail: its roads of ${roads}, of 1 at most`;
      await expect(readSummaryFile(file)).rejects.toThrow(why);
      await expect(checkFile('summary', file)).rejects.toThrow(why);
    });
  });

  it('that cannot be taken is an error, and the near detail is made all the same', async () => {
    const { parts: made, stats } = build(detailLayers, houses, undefined, {
      handOver: () => {
        throw new Error('no room for it');
      },
    });
    expect(stats).toMatchObject({ ok: true, errors: ['core: hand over summary: no room for it'] });
    expect(await bytesOf(made)).toBe(await bytesOf(parts));
  });

  it('bytes that are no summary of this form are refused', () => {
    const bytes = summaryBytes(summaries.get(0)!);
    const changed = (at: number) => {
      const other = bytes.slice();
      other[at]!++;
      return other;
    };
    expect(() => readSummary(changed(0))).toThrow('other bytes');
    expect(() => readSummary(changed(4))).toThrow('form 3');
    expect(() => readSummary(bytes.subarray(0, 9))).toThrow('too short');
    expect(() => readSummary(bytes.subarray(0, bytes.length - 8))).toThrow('cut off');
    expect(() => readSummary(new Uint8Array([...bytes, 0]))).toThrow('too long');
    // Wherever it lies in what was read.
    const within = new Uint8Array(bytes.length + 3);
    within.set(bytes, 3);
    expect(readSummary(within.subarray(3)).streets).toEqual(summaries.get(0)!.streets);
  });

  describe('bytes that are damaged are refused, before room is made for what they say', () => {
    const kinds = {
      ...{ f64: Float64Array, i32: Int32Array, u32: Uint32Array },
      ...{ i16: Int16Array, u8: Uint8Array },
    };
    type Kind = keyof typeof kinds;
    type Columns = Record<string, InstanceType<(typeof kinds)[Kind]>>;
    const NOTHING = Symbol('no header');
    /** The bytes with something else in them, laid out as near-summary.ts says. */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a header that says what it should not
    const damaged = (change: (header: any, columns: Columns) => unknown) => {
      const bytes = summaryBytes(summaries.get(0)!);
      const size = new Uint32Array(bytes.slice(8, 12).buffer)[0]!;
      const eights = (n: number) => Math.ceil(n / 8) * 8;
      const header = JSON.parse(new TextDecoder().decode(bytes.subarray(16, 16 + size))) as {
        columns: [string, Kind, number][];
      };
      const columns: Columns = {};
      let from = 16 + eights(size);
      for (const [name, kind, length] of header.columns) {
        const end = from + length * kinds[kind].BYTES_PER_ELEMENT;
        columns[name] = new kinds[kind](bytes.slice(from, end).buffer);
        from = eights(end);
      }
      const said = change(header, columns) === NOTHING ? null : header;
      const text = new TextEncoder().encode(JSON.stringify(said));
      const numbers = Object.values(columns).map(
        ({ buffer, byteOffset, byteLength }) => new Uint8Array(buffer, byteOffset, byteLength),
      );
      const all = new Uint8Array(
        16 + eights(text.length) + numbers.reduce((sum, { length }) => sum + eights(length), 0),
      );
      all.set(bytes.subarray(0, 8));
      all.set(new Uint8Array(Uint32Array.of(text.length, 0).buffer), 8);
      all.set(text, 16);
      from = 16 + eights(text.length);
      for (const column of numbers) {
        all.set(column, from);
        from += eights(column.length);
      }
      return all;
    };
    /** One entry of a column. */
    const at = (name: string, i: number, value: number) => (_: unknown, columns: Columns) => {
      expect(columns[name]!.length, name).toBeGreaterThan(i);
      columns[name]![i] = value;
    };
    /** A column with other numbers in it, as many as it then says. */
    const other =
      (name: string, change: (column: Columns[string]) => Columns[string]) =>
      ({ columns: told }: { columns: [string, Kind, number][] }, columns: Columns) => {
        columns[name] = change(columns[name]!);
        told.find(([is]) => is === name)![2] = columns[name].length;
      };
    /** What is said of a kind of land, by the number of its text. */
    const said =
      (change: object) =>
      ({ texts }: { texts: string[] }, columns: Columns) => {
        const n = columns['land[].about']![0]!;
        texts[n] = JSON.stringify({ ...(JSON.parse(texts[n]!) as object), ...change });
      };

    it('and are the same bytes if nothing is', () => {
      const same = damaged(() => undefined);
      expect(Buffer.from(same).equals(Buffer.from(summaryBytes(summaries.get(0)!)))).toBe(true);
    });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- as above
    it.each<[string, (header: any, columns: Columns) => unknown]>([
      ['a line longer than all points', at('streets[].line#', 0, 0xffffffff)],
      ['a feature with more rings than there are', at('land[].rings#', 0, 0xffffffff)],
      ['a feature of no text', at('land[].about', 0, 0xffffffff)],
      ['more roads than there are', at('roads#', 0, 4e9)],
      ['a cut with more rings than there are', at('cuts[]#', 0, 4e9)],
      ['a feature too few', at('land#', 0, 1)],
      ['a feature of no kind', said({ kind: 'cloud' })],
      ['a feature of too many words', said(Object.fromEntries([...Array(65).keys()].entries()))],
      ['things in a row that stand on each other', said({ spacingM: 1e-9 })],
      ['a feature of endless size', said({ heightM: 1e300 })],
      ['a feature that nothing is said of', ({ texts }) => texts.fill('')],
      ['a text that is none', ({ texts }) => (texts[0] = 7)],
      [
        'a place of no point',
        ({ texts }, columns) => {
          const isPoint = (n: number) => /"kind":"point"/.test(texts[n]);
          columns['land[].rings[]#']![columns['land[].about']!.findIndex(isPoint)] = 0;
        },
      ],
      ['a place at the end of the world', at('nodes[].pos', 0, 1e12)],
      ['a place that is no number', at('nodes[].pos', 0, NaN)],
      ['an outline that runs off', other('strips[]~x', (column) => column.fill(2 ** 31 - 1))],
      ['an outline longer than its places', at('roads[].surface~#', 0, 0xffffffff)],
      ['plots on no site', at('plots[].site', 0, 0xffffffff)],
      ['plots on another feature than a site', other('plots[].site', (column) => column.fill(0))],
      ['plots that are none', other('plots[].layout', (column) => column.fill(0x20))],
      ['a node of no height', at('nodes[].heightM', 0, Infinity)],
      ['a road from no node', at('roads[].from', 0, 0xffffffff)],
      ['a path without an end', at('walkLinks[].lengthM', 0, 1e15)],
      [
        'a drive from no road',
        (header, columns) => {
          other('entrances#', () => Uint32Array.of(1))(header, columns);
          other('entrances[].pos', () => new Float64Array(2))(header, columns);
          other('entrances[].road', () => Uint32Array.of(1e6))(header, columns);
        },
      ],
      ['a path to no node', at('walkLinks[].to', 0, 0xffffffff)],
      ['a node of no path', at('walkNodes[].links[]', 0, 0xffffffff)],
      ['a path of one point', other('walkLinks[].line#', (column) => column.map(() => 1))],
      ['paths on no level', other('lifts[].layer', (column) => column.slice(1))],
      ['a grid without end', (header) => (header.grid.cols = 1e9)],
      ['a grid that is too large', (header) => (header.grid.cols = header.grid.rows = 1e5)],
      ['part of a column of the grid', (header) => (header.grid.cols += 0.5)],
      ['a grid of one row', (header) => (header.grid.rows = 1)],
      ['cells of no size', (header) => (header.grid.cellM = 0)],
      ['a grid that lies nowhere', (header) => (header.grid.originM = null)],
      ['ground without a height', other('raw', (column) => column.slice(1))],
      ['a height past the grid', at('gradedAt', 0, 0xffffffff)],
      ['two heights at one place', at('gradedAt', 1, 0)],
      ['heights that run off the grid', other('gradedAt', (column) => column.fill(1e6))],
      ['a height without end', at('graded', 0, Infinity)],
      ['a column of less than nothing', (header) => (header.columns[0][2] = -8)],
      ['a column of parts', (header) => (header.columns[0][2] -= 0.5)],
      ['a column of other numbers', (header) => (header.columns[0][1] = 'f32')],
      ['a column of no numbers', (header) => (header.columns[0][1] = 'toString')],
      ['a column missing', (header) => (header.columns[2][0] = 'other')],
      ['a column twice', (header) => (header.columns[2][0] = header.columns[3][0])],
      ['a column more', (header) => header.columns.push(['other', 'u8', 0])],
      ['a column that is none', (header) => (header.columns = [null])],
      ['a header without its columns', (header) => delete header.columns],
      ['a header that says nothing', () => NOTHING],
      ['a frame that lies nowhere', (header) => delete header.geo.origin],
      ['ground read nowhere', (header) => delete header.region.read],
    ])('%s', (_, change) => {
      const started = process.memoryUsage().rss;
      const bytes = damaged(change);
      // Whoever reads them: what the job itself made is held to its form as well.
      for (const read of [readSummary, readOwnSummary])
        expect(() => read(bytes)).toThrow(/^not a summary of a near detail: /);
      expect(process.memoryUsage().rss - started).toBeLessThan(200e6);
    });

    it('a header that is no JSON', () => {
      const bytes = summaryBytes(summaries.get(0)!);
      bytes[16] = 0;
      expect(() => readSummary(bytes)).toThrow(/^not a summary of a near detail: /);
    });
  });
});
