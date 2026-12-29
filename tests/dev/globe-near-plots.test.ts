// Prototype (not for main): the plots of allotments in a near detail. The ground, which knows no house, lays
// them out; the greenery stands by the same, and leaves out the shed where a mapped building stands
// (dev/globe/near-city.ts `plotsWith`).
import { describe, expect, it, vi } from 'vitest';
import { assembleBuildings } from '../../dev/globe/assemble';
import { buildDetail } from '../../dev/globe/detail';
import { laidOutBy, plotsWith } from '../../dev/globe/near-city';
import type { Summary } from '../../dev/globe/near-summary';
import { EXTENT, tileFrame, type RawFeature, type Unit } from '../../dev/globe/overture';
import { worldSheet } from '../../dev/globe/sheets';
import { allotmentLayouts, type AllotmentLayout } from '../../src/render/allotments';
import type { ContextAreaFeature, ContextFeature } from '../../src/schema/city';
import { town } from './globe-town';

const drawn = vi.hoisted(() => ({
  /** The areas that the ground was cut by. */
  ground: [] as ContextFeature[],
  /** What the greenery was given to build. */
  greenery: [] as AllotmentLayout[],
}));
/** Whether the app hands out a copy of the layouts that it keeps. */
const copies = vi.hoisted(() => ({ on: false }));
vi.mock('../../src/render/allotments', async (original) => {
  const real = await original<typeof import('../../src/render/allotments')>();
  return {
    ...real,
    allotmentLayouts: (...asked: Parameters<typeof real.allotmentLayouts>) => {
      const kept = real.allotmentLayouts(...asked);
      return copies.on ? new Map(kept) : kept;
    },
  };
});
vi.mock('../../src/render3d/context', async (original) => {
  const real = await original<typeof import('../../src/render3d/context')>();
  return {
    ...real,
    buildTerrainGround: (...args: Parameters<typeof real.buildTerrainGround>) => {
      drawn.ground.push(...args[1]);
      return real.buildTerrainGround(...args);
    },
  };
});
vi.mock('../../src/render3d/allotments', async (original) => {
  const real = await original<typeof import('../../src/render3d/allotments')>();
  return {
    ...real,
    buildAllotments: (...[layouts, ...rest]: Parameters<typeof real.buildAllotments>) => {
      drawn.greenery.push(...layouts);
      return real.buildAllotments(layouts, ...rest);
    },
  };
});

const here = { z: 14, x: 8549, y: 5695 };
const frame = tileFrame(here);
const at = (x: number, y: number): Unit => [here.x * EXTENT + x, here.y * EXTENT + y];
const box = (record: string, x: number, y: number, w: number, h: number, props: object) =>
  ({
    ...{ id: `gers-${record}`, type: 3, crosses: false },
    geometry: [[at(x, y), at(x + w, y), at(x + w, y + h), at(x, y + h)]],
    props: {
      ...props,
      sources: JSON.stringify([
        { property: '', dataset: 'OpenStreetMap', record_id: `${record}@1` },
      ]),
    },
  }) as RawFeature;

/** The plots of the ground and of the greenery, with these houses in the site. */
function plotsOf(houses: RawFeature[]) {
  const { own, facts, heightAt } = town(here);
  own.buildings = houses;
  own.parts = [];
  Object.assign(drawn, { ground: [], greenery: [] });
  const { stats } = buildDetail(
    frame,
    facts,
    assembleBuildings(frame, own, [], { world: worldSheet }).features,
    heightAt,
    { layers: ['ground', 'greenery'], cells: 80, landCover: false, crowns: 'kit' },
    [],
  );
  expect(stats.errors).toEqual([]);
  return { ground: drawn.ground, plots: drawn.greenery.flatMap(({ plots }) => plots) };
}
const shedsOf = ({ sheds }: { sheds: { kind: string }[] }) =>
  sheds.filter(({ kind }) => kind !== 'greenhouse').length;

describe('the plots of allotments', () => {
  const bare = plotsOf([]);

  it('are those of the ground, for the greenery too', () => {
    const lawns = bare.ground.flatMap((f) =>
      f.kind === 'area' && f.sub === 'allotments:plot' ? [f.rings[0]!] : [],
    );
    expect(lawns.length).toBeGreaterThan(20);
    expect(bare.plots).toHaveLength(lawns.length);
    bare.plots.forEach(({ ring }, i) =>
      ring.forEach(({ x, y }, k) => {
        expect(Math.abs(x - lawns[i]![k]!.x)).toBeLessThan(0.0051);
        expect(Math.abs(y - lawns[i]![k]!.y)).toBeLessThan(0.0051);
      }),
    );
  });

  it('stay where houses stand on them, and only their sheds go', () => {
    // A mapped shed in one plot, and a house over some others.
    const built = plotsOf([
      box('w991', 650, 640, 8, 8, { class: 'shed', height: 2.5 }),
      box('w992', 850, 720, 60, 60, { class: 'house', height: 7 }),
    ]);
    expect(built.ground).toEqual(bare.ground);
    const all = built.plots.map((plot, i) => ({ ...plot, sheds: bare.plots[i]!.sheds }));
    expect(all).toEqual(bare.plots);
    const struck = bare.plots.filter((plot, i) => shedsOf(plot) > shedsOf(built.plots[i]!));
    expect(struck.length).toBeGreaterThan(1);
    expect(struck.length).toBeLessThan(bare.plots.length / 2);
  });
});

it('a mapped building in a plot stands in for its shed, and not for a greenhouse', () => {
  const ring = (x: number, w: number) => [
    ...[
      { x, y: 0 },
      { x: x + w, y: 0 },
    ],
    ...[
      { x: x + w, y: w },
      { x, y: w },
      { x, y: 0 },
    ],
  ];
  const plot = (x: number) => ({
    ring: ring(x, 10),
    sheds: [{ kind: 'den' }, { kind: 'greenhouse' }],
  });
  const site: ContextFeature = {
    kind: 'area',
    class: 'green',
    sub: 'allotments',
    rings: [ring(0, 40)],
  };
  const layout = { plots: [plot(0), plot(11), plot(22)], fences: [] } as unknown as AllotmentLayout;
  const summary = { land: [site], plots: [{ site: 0, layout }] } as unknown as Summary;
  const building = (x: number, w: number): ContextAreaFeature => ({
    ...{ kind: 'area', class: 'building', rings: [ring(x, w)] },
  });
  const kinds = (features: ContextFeature[]) =>
    plotsWith(summary, features)
      .get(site)!
      .plots.map(({ sheds }) => sheds.map(({ kind }) => kind));
  const [both, one] = [['den', 'greenhouse'], ['greenhouse']];
  expect(kinds([])).toEqual([both, both, both]);
  // One within a plot, one over a whole plot and what is beside it, and one between two plots.
  expect(kinds([building(3, 2)])).toEqual([one, both, both]);
  expect(kinds([building(10.5, 11)])).toEqual([both, one, both]);
  expect(kinds([building(10.2, 0.6)])).toEqual([both, both, both]);
  // Water is no building.
  expect(kinds([{ ...building(3, 2), class: 'water' }])).toEqual([both, both, both]);
  // The app has them for a list of the same features, and lays out nothing of its own.
  const plots = plotsWith(summary, []);
  const list = laidOutBy(plots, [site, building(3, 2)]);
  expect(list).toEqual([site, building(3, 2)]);
  const its = allotmentLayouts({ context: { features: list } } as Parameters<
    typeof allotmentLayouts
  >[0]);
  expect(its.get(site as ContextAreaFeature)).toBe(plots.get(site));
  // If the app came to copy them, the plots would be laid out round the houses again, without a word.
  copies.on = true;
  expect(() => laidOutBy(plots, [site])).toThrow('the app does not keep the layouts');
  copies.on = false;
});
