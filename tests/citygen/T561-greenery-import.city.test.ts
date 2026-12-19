import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { generate, generatedXml, morphologyOf } from '../../src/citygen/morphology/generate';
import { builtMorphologies } from '../../src/citygen/morphology/registry';
import { planLonLat } from '../../src/citygen/xml';
import { fingerprintXml } from '../../src/importers/reference/fingerprint';
import { importOsm } from '../../src/importers/osm';
import { compile } from '../../src/network';
import { distance, pointAtDistance, cumulativeLengths } from '../../src/geo/polyline';
import { placeTrees, vegetationClearance } from '../../src/render/vegetation';
import { treeContext } from '../../src/render/street';
import { limit } from '../timeouts';

// TASK-561: the generated greenery shows in the app. Every tree arrives as a context tree with its
// height, crown and leaf type; every garden, lawn, courtyard, park and playground as a green area;
// and the renderer's own clearance (render/vegetation.ts) keeps every tree but those at an
// entrance the importer infers (TASK-102 garages, TASK-560 driveway pads), which the generator
// cannot place, and TASK-560's own island trees.

const OPTIONS = { importerVersion: '1', context: true, terrain: false } as const;
/** Tags the importer reads as green areas (importers/osm/context.ts). */
const GREEN =
  /^(leisure=(park|garden|pitch|playground)|landuse=(grass|meadow|forest|village_green))$/;

test.each(builtMorphologies().map((m) => m.id))(
  '%s greenery imports and the renderer keeps it',
  (id) => {
    const g = generate({ morphology: id, seed: 1, styleSeed: 1, sizeM: morphologyOf(id).sizeM });
    const result = importOsm(generatedXml(g), OPTIONS);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const features = result.city.context?.features ?? [];
    const trees = features.filter((f) => f.kind === 'point' && f.class === 'tree');
    const generated = g.greenery.reduce((s, x) => s + (x.points?.length ?? 0), 0);
    // TASK-560's car park island trees are the parking stage's, written by it.
    // The city's y runs south, the plan's north.
    const key = (p: { x: number; y: number }) => `${Math.round(p.x)},${Math.round(p.y)}`;
    const islands = g.parking.flatMap((p) => p.trees ?? []);
    expect(trees.length).toBe(generated + islands.length);
    const island = new Set(islands.map((p) => key({ x: p.x, y: -p.y })));
    const ours = trees.filter((t) => t.kind === 'point' && !island.has(key(t.pos)));
    expect(ours.length).toBe(generated);
    for (const t of ours)
      if (t.kind === 'point') {
        expect(t.heightM).toBeGreaterThan(0);
        expect(t.crownM).toBeGreaterThan(0);
        expect(['broadleaved', 'needleleaved']).toContain(t.sub);
      }
    const rings = g.greenery.filter(
      (x) => x.ring && x.tags.some(([k, v]) => GREEN.test(`${k}=${v}`)),
    ).length;
    const greens = features.filter((f) => f.kind === 'area' && f.class === 'green').length;
    expect(greens).toBeGreaterThanOrEqual(rings);

    const compiled = compile(result.city);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    const city = compiled.compiled;
    const clear = vegetationClearance(city, treeContext(result.city));
    // The entrances the importer infers (its own garages, TASK-102; the way into a house's
    // driveway pad, TASK-560): the renderer keeps a road's width and 4 m round each, the trees
    // there stay mapped but are not drawn.
    const entrances = city.connectors
      .filter((c) => c.parking === undefined || city.parking[c.parking]!.kind !== 'roadside')
      .map((c) => {
        const lane = city.lanes[c.lane]!;
        const road = city.roads[lane.road]!;
        return {
          at: pointAtDistance(lane.polyline, cumulativeLengths(lane.polyline), c.positionM),
          radius: road.lanes.reduce((s, i) => s + city.lanes[i]!.widthM, 0) + 4,
        };
      });
    const lost = trees.filter(
      (t) => t.kind === 'point' && !clear(t.pos, (t.crownM ?? 4) / 2, true),
    );
    const unexplained = lost.filter(
      (t) =>
        t.kind === 'point' &&
        !island.has(key(t.pos)) &&
        !entrances.some((e) => distance(e.at, t.pos) < e.radius + (t.crownM ?? 4) / 2 + 0.5),
    );
    expect(unexplained.map((t) => (t.kind === 'point' ? t.pos : null))).toEqual([]);
    expect(lost.length).toBeLessThanOrEqual(Math.ceil(trees.length * 0.06));
    expect(placeTrees(city, treeContext(result.city)).counts.osm).toBe(trees.length - lost.length);
  },
  limit(120_000),
);

// TASK-561, reference-first: the generated town's green share falls in its morphology's target
// range (fixtures/reference/targets.json, TASK-562), and so do its trees a km² where the
// references map their trees (grid: Manhattan; medieval: Regensburg). Sprawl's references map
// none of their garden trees (west Plano none at all), so its trees follow researched numbers
// and are not held to that range (docs/tasks/TASK-561.md).
const TARGETS = JSON.parse(readFileSync('fixtures/reference/targets.json', 'utf8')) as Record<
  string,
  Record<string, { lo: number; hi: number }>
>;
// TASK-564 (lead's decision): the calibrated medieval core leaves 22 trees a km² against
// Regensburg's and Siena's 56-264, with these forms or its own; its one measure out of range, not held.
const TREES_HELD = new Set(['grid']);
const REFERENCE_SIZE: Record<string, number> = { grid: 600, medieval: 600, sprawl: 1000 };

test.each(builtMorphologies().map((m) => m.id))(
  '%s green share (and trees where mapped) in the reference range',
  (id) => {
    const target = TARGETS[id]!;
    for (const seed of [1, 2, 3]) {
      const g = generate({
        morphology: id,
        seed,
        styleSeed: seed,
        sizeM: REFERENCE_SIZE[id] ?? 600,
      });
      const half = g.options.sizeM / 2;
      const sw = planLonLat(g.country, { x: -half, y: -half });
      const ne = planLonLat(g.country, { x: half, y: half });
      const fp = fingerprintXml(generatedXml(g), [sw.lon, sw.lat, ne.lon, ne.lat]);
      const green = fp.scalars['green.areaShare']!;
      const range = target['green.areaShare']!;
      expect(green, `seed ${seed} green share`).toBeGreaterThanOrEqual(range.lo);
      expect(green, `seed ${seed} green share`).toBeLessThanOrEqual(range.hi);
      if (TREES_HELD.has(id)) {
        const trees = fp.scalars['tree.perKm2']!;
        expect(trees, `seed ${seed} trees a km²`).toBeGreaterThanOrEqual(target['tree.perKm2']!.lo);
        expect(trees, `seed ${seed} trees a km²`).toBeLessThanOrEqual(target['tree.perKm2']!.hi);
      }
    }
  },
  limit(180_000),
);
