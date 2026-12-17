import { expect, test } from 'vitest';
import { generate, generatedXml, morphologyOf } from '../../src/citygen/morphology/generate';
import { builtMorphologies } from '../../src/citygen/morphology/registry';
import { importOsm } from '../../src/importers/osm';
import { compile } from '../../src/network';
import { distance, pointAtDistance, cumulativeLengths } from '../../src/geo/polyline';
import { placeTrees, vegetationClearance } from '../../src/render/vegetation';
import { treeContext } from '../../src/render/street';
import { limit } from '../timeouts';

// TASK-561: the generated greenery shows in the app. Every tree arrives as a context tree with its
// height, crown and leaf type; every garden, lawn, courtyard, park and playground as a green area;
// and the renderer's own clearance (render/vegetation.ts) keeps every tree but those at the
// entrance of a garage the importer adds by itself (TASK-102), which the generator cannot see.

const OPTIONS = { importerVersion: '1', context: true, terrain: false } as const;
/** Tags the importer reads as green areas (importers/osm/context.ts). */
const GREEN = /^(leisure=(park|garden|pitch|playground)|landuse=(grass|meadow|forest|village_green))$/;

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
    expect(trees.length).toBe(generated);
    for (const t of trees)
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
    // The importer's own garages' entrances: the renderer keeps a road's width and 4 m round each.
    const entrances = city.connectors
      .filter((c) => c.parking !== undefined && city.parking[c.parking]!.kind !== 'roadside')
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
        !entrances.some((e) => distance(e.at, t.pos) < e.radius + (t.crownM ?? 4) / 2 + 0.5),
    );
    expect(unexplained.map((t) => (t.kind === 'point' ? t.pos : null))).toEqual([]);
    expect(lost.length).toBeLessThanOrEqual(Math.ceil(trees.length * 0.06));
    expect(placeTrees(city, treeContext(result.city)).counts.osm).toBe(trees.length - lost.length);
  },
  limit(120_000),
);
