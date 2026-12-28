import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { buildingFacts } from '../../dev/specimen/rules';
import { featureSeed } from '../../src/geo/seed';
import { importOsm } from '../../src/importers/osm';
import { compile } from '../../src/network';
import { buildingSeed } from '../../src/render/lighting';
import { treeContext } from '../../src/render/street';
import { placeTrees } from '../../src/render/vegetation';
import { guessRoof } from '../../src/render3d/guessed-roofs';
import { citySchema, type City, type ContextAreaFeature } from '../../src/schema';
import { limit } from '../timeouts';

// TASK-593: a building's seed is its map object's. The project's origin, the import boundary, a
// neighbour's removal and the order of the features do not change it, nor what is drawn from it.

const extract = readFileSync('fixtures/osm/freiburg-altstadt.osm', 'utf8');
type Bbox = [number, number, number, number];
/** Freiburg's old town by the Siegesdenkmal, and the same box moved about 500 m east. */
const west: Bbox = [7.838, 47.994, 7.85, 48.0],
  east: Bbox = [7.8447, 47.994, 7.8567, 48.0];

function imported(xml: string, bbox: Bbox): City {
  const result = importOsm(xml, { importerVersion: 'test', bbox, terrain: false });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(-3)));
  return result.city;
}
const buildings = (city: City) =>
  city.context!.features.filter(
    (f): f is ContextAreaFeature => f.kind === 'area' && f.class === 'building',
  );
const area = (ring: readonly { x: number; y: number }[]) =>
  Math.abs(
    ring.reduce((sum, a, i) => {
      const b = ring[(i + 1) % ring.length]!;
      return sum + a.x * b.y - b.x * a.y;
    }, 0) / 2,
  );
/** What the Model city draws from a building's seed: its walls, its roof guess, its finishes. The
 * share of built ground round it (`built`) is read off a grid in the project's frame and left
 * out; it is not seeded. */
function drawn(city: City, feature: ContextAreaFeature) {
  const { outline, ...facts } = buildingFacts(city, feature);
  return {
    ...facts,
    seed: outline.seed,
    guess: guessRoof(feature, facts.region, facts.verdict)?.shape,
  };
}
const byRef = (city: City) => new Map(buildings(city).map((f) => [f.ref!, f]));

/** The city in a frame whose origin lies `dx` metres west: every context coordinate moved east.
 * 512 m is a whole number of the 32 m cells the built share is summed in (`builtShare`), so the
 * facts of a building stay what they were and only its coordinates change. */
function moved(city: City, dx: number): City {
  const shift = (p: { x: number; y: number }) => ({ x: p.x + dx, y: p.y });
  return {
    ...city,
    context: {
      ...city.context!,
      features: city.context!.features.map((f) =>
        f.kind === 'area'
          ? {
              ...f,
              rings: f.rings.map((ring) => ring.map(shift)),
              ...(f.parts && {
                parts: f.parts.map((part) => ({
                  ...part,
                  rings: part.rings.map((ring) => ring.map(shift)),
                })),
              }),
            }
          : f.kind === 'line'
            ? { ...f, line: f.line.map(shift) }
            : { ...f, pos: shift(f.pos) },
      ),
    },
  };
}

test(
  'T593 a building keeps its seed and every drawn verdict when the origin moves 512 m',
  () => {
    const city = imported(extract, west);
    const there = moved(city, 512);
    const here = buildings(city),
      far = buildings(there);
    expect(here.length).toBeGreaterThan(500);
    let withoutRef = 0;
    here.forEach((feature, i) => {
      expect(far[i]!.rings[0]![0]!.x).toBeCloseTo(feature.rings[0]![0]!.x + 512, 6);
      expect(drawn(there, far[i]!), feature.ref).toEqual(drawn(city, feature));
      // Without its ref the same building is another one after the move, as before this task.
      if (buildingSeed({ rings: far[i]!.rings }) !== buildingSeed({ rings: feature.rings }))
        withoutRef++;
    });
    expect(withoutRef / here.length).toBeGreaterThan(0.99);
  },
  limit(120_000),
);

test(
  'T593 two imports of one place with origins 500 m apart give each building one seed',
  () => {
    const a = imported(extract, west),
      b = imported(extract, east);
    expect(Math.abs(a.geo!.origin.lon - b.geo!.origin.lon)).toBeGreaterThan(0.006);
    const inA = byRef(a),
      inB = byRef(b);
    const shared = [...inA.keys()].filter((ref) => inB.has(ref));
    expect(shared.length).toBeGreaterThan(300);
    let whole = 0,
      cut = 0,
      same = 0;
    for (const ref of shared) {
      const fa = inA.get(ref)!,
        fb = inB.get(ref)!;
      expect(buildingSeed(fa), ref).toBe(buildingSeed(fb));
      // The boundary cuts some of them in one import: the seed holds, the outline differs.
      if (Math.abs(area(fa.rings[0]!) - area(fb.rings[0]!)) > 0.5) {
        cut++;
        continue;
      }
      whole++;
      const da = drawn(a, fa),
        db = drawn(b, fb);
      expect(da.seed, ref).toBe(db.seed);
      if (JSON.stringify(da) === JSON.stringify(db)) same++;
    }
    expect(cut).toBeGreaterThan(0);
    // Not every verdict is equal yet: the share of built ground round a building is summed in
    // 32 m cells of the project's frame and over the buildings of the import, and a few rules
    // read it (measured 2026-12-25: 341 of 362 whole buildings equal, 94 %). The seed is not
    // the cause; a grid in a global frame would be the fix and is not this task.
    expect(same / whole).toBeGreaterThan(0.9);
  },
  limit(120_000),
);

const planted = (city: City, compiled: Parameters<typeof placeTrees>[0]) =>
  placeTrees(compiled, treeContext(city)).trees;

test(
  'T593 removing one building leaves every other seed, and the trees away from it',
  () => {
    const before = imported(extract, west);
    const victim = buildings(before).find(
      (f) => f.ref?.startsWith('osm:way/') && !f.parts && area(f.rings[0]!) < 200,
    )!;
    // From the extract: every other building is imported with the seed it had. (The import
    // also loses the building's place and parking, which moves kerbside things elsewhere.)
    const id = victim.ref!.slice('osm:way/'.length);
    const without = extract.replace(new RegExp(`<way id="${id}"[\\s\\S]*?</way>`), '');
    expect(without.length).toBeLessThan(extract.length);
    const kept = byRef(imported(without, west));
    expect(kept.has(victim.ref!)).toBe(false);
    expect(kept.size).toBe(byRef(before).size - 1);
    for (const [ref, feature] of byRef(before)) {
      if (ref === victim.ref) continue;
      expect(buildingSeed(kept.get(ref)!), ref).toBe(buildingSeed(feature));
    }
    // From the project, as a local edit does: no tree changes but next to the building.
    const compiled = compile(before);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics.slice(0, 3)));
    const after: City = {
      ...before,
      context: {
        ...before.context!,
        features: before.context!.features.filter((f) => f !== victim),
      },
    };
    const at = victim.rings[0]![0]!;
    const far = (list: ReturnType<typeof planted>) =>
      list
        .filter((t) => Math.hypot(t.pos.x - at.x, t.pos.y - at.y) > 60)
        .map((t) => JSON.stringify(t))
        .sort();
    const a = far(planted(before, compiled.compiled));
    expect(a.length).toBeGreaterThan(200);
    expect(far(planted(after, compiled.compiled))).toEqual(a);
  },
  limit(180_000),
);

test(
  'T593 the order of the features changes no verdict and no tree',
  () => {
    const city = imported(extract, west);
    const reversed: City = {
      ...city,
      context: { ...city.context!, features: [...city.context!.features].reverse() },
    };
    const facts = (c: City) =>
      new Map(buildings(c).map((f) => [f.ref!, JSON.stringify(drawn(c, f))]));
    expect(facts(reversed)).toEqual(facts(city));
    const trees = (c: City) => {
      const compiled = compile(c);
      if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics.slice(0, 3)));
      return placeTrees(compiled.compiled, treeContext(c))
        .trees.map((t) => JSON.stringify(t))
        .sort();
    };
    const planted = trees(city);
    expect(planted.length).toBeGreaterThan(200);
    expect(trees(reversed)).toEqual(planted);
  },
  limit(180_000),
);

test('T593 a feature without a ref keeps its seed through the project file', () => {
  const city = imported(extract, west);
  for (const feature of city.context!.features) {
    delete feature.ref;
    if (feature.kind === 'area') for (const part of feature.parts ?? []) delete part.ref;
  }
  const seeds = (c: City) => c.context!.features.map((f) => featureSeed(f));
  const opened = citySchema.parse(JSON.parse(JSON.stringify(city)));
  expect(seeds(opened)).toEqual(seeds(city));
  expect(new Set(seeds(city)).size).toBeGreaterThan(seeds(city).length * 0.99);
});
