// Prototype (not for main): whatever an importer makes of a tile, the summary that is written of it
// (dev/globe/near-live.ts) is one that the job reads again (near-summary.ts `readOwnSummary`): else the tile
// would lose its houses, trees and water. The importer gives more than a summary may have.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fullFacts, west } from './globe-pack-fixture';
import { assembleBuildings } from '../../dev/globe/assemble';
import { packTile } from '../../dev/globe/cache';
import { buildDetail, detailLayers } from '../../dev/globe/detail';
import { keptOf } from '../../dev/globe/job-detail';
import type { Streets } from '../../dev/globe/near-live';
import type { Summary, Told } from '../../dev/globe/near-summary';
import type { TileFacts } from '../../dev/globe/osm';
import { EXTENT, tileFrame, type RawFeature, type Unit } from '../../dev/globe/overture';
import { worldSheet } from '../../dev/globe/sheets';
import type { ContextFeature } from '../../src/schema/city';

/** What the streets leave to a summary, and the summary, as a test changes them. */
const change = vi.hoisted(() => ({
  streets: undefined as ((streets: Streets) => Streets) | undefined,
  told: undefined as ((told: Told) => void) | undefined,
}));
vi.mock('../../dev/globe/near-live', async (original) => {
  const real = await original<typeof import('../../dev/globe/near-live')>();
  return {
    ...real,
    summaryOf: (streets: Streets, ...rest: [never, never]) => {
      const told = real.summaryOf(change.streets?.(streets) ?? streets, ...rest);
      change.told?.(told);
      return told;
    },
  };
});
afterEach(() => void Object.assign(change, { streets: undefined, told: undefined }));

const frame = tileFrame(west);
const at = (x: number, y: number): Unit => [west.x * EXTENT + x, west.y * EXTENT + y];
const box = (x: number, y: number, w: number, h: number) => [
  ...[at(x, y), at(x + w, y)],
  ...[at(x + w, y + h), at(x, y + h)],
];
const tagged = (
  type: 1 | 2 | 3,
  record: string,
  geometry: Unit[],
  tags: Record<string, string>,
): RawFeature => ({
  ...{ id: `gers-${record}`, type, crosses: false, geometry: [geometry] },
  props: {
    sources: JSON.stringify([{ property: '', dataset: 'OpenStreetMap', record_id: `${record}@1` }]),
    source_tags: JSON.stringify(tags),
  },
});

/** The town with an airport, bridges and all else, whole; and with more, by the theme that it comes in. */
function build(more: Partial<Record<keyof TileFacts, RawFeature[]>> = {}) {
  const { facts, own, deep } = fullFacts(west);
  for (const [theme, features] of Object.entries(more))
    (facts[theme as keyof typeof facts] as RawFeature[]).push(...features);
  const houses = assembleBuildings(frame, own, [], { world: worldSheet }).features;
  let summary: Summary | undefined;
  const { parts, stats } = buildDetail(
    frame,
    facts,
    houses,
    deep,
    { layers: detailLayers, cells: 80, landCover: false, crowns: 'kit' },
    [],
    { handOver: (_, made) => void (summary = made) },
  );
  return { parts, stats, summary };
}
const bytesOf = async (parts: ReturnType<typeof build>['parts']) =>
  Buffer.from(
    await packTile(west, {
      parts: parts.map(({ transfer, ...part }) => (void transfer, keptOf(part))),
    }),
  ).toString('base64');

/** What is a building and something else too, or has a class that a summary may lack. */
const odd: Record<string, string>[] = [
  { natural: 'water', building: 'yes' },
  { landuse: 'reservoir', building: 'yes' },
  { landuse: 'basin', building: 'roof', layer: '1' },
  { man_made: 'storage_tank', content: 'water' },
  { man_made: 'storage_tank', natural: 'water' },
  { man_made: 'silo' },
  { man_made: 'reservoir_covered', building: 'service' },
  { man_made: 'water_tower', building: 'water_tower', height: '30' },
  { natural: 'wood', building: 'yes' },
  { landuse: 'grass', building: 'greenhouse' },
  { leisure: 'pitch', building: 'sports_hall' },
  { leisure: 'swimming_pool', building: 'yes' },
  { landuse: 'allotments', building: 'allotment_house' },
  { railway: 'platform', public_transport: 'platform', building: 'train_station' },
  { aeroway: 'apron', building: 'yes' },
  { aeroway: 'terminal', building: 'yes' },
  { aeroway: 'hangar', building: 'hangar' },
  { amenity: 'parking', building: 'parking', parking: 'multi-storey' },
  { man_made: 'pier', building: 'yes' },
  { waterway: 'dam', building: 'yes' },
  { waterway: 'weir', building: 'yes' },
  { power: 'substation', building: 'yes' },
  { power: 'plant', building: 'yes', 'generator:source': 'wind' },
  { barrier: 'city_wall', building: 'yes', height: 'tall' },
  { natural: 'cliff', building: 'yes' },
  { natural: 'tree', building: 'yes', height: '-3', diameter_crown: 'NaN' },
  { highway: 'street_lamp', building: 'yes', height: '1e400' },
  { highway: 'elevator', building: 'yes' },
  { 'building:part': 'yes', natural: 'water' },
  { natural: 'glacier' },
  { natural: 'volcano', ele: 'high' },
  { waterway: 'waterfall', building: 'no' },
  { constructor: 'yes', natural: 'water', building: '' },
];
const themes = ['land', 'landUse', 'water', 'infrastructure', 'waterRound'] as const;

describe('a summary of what an importer made', () => {
  it.each(themes)('can be read, with a building that is something else among its %s', (theme) => {
    // Each as an area, a line and a point; and one outline that is hardly any.
    const features = odd.flatMap((tags, i) => {
      const [x, y] = [150 + (i % 12) * 330, 3790 + Math.floor(i / 12) * 90];
      return [
        tagged(3, `w${2000 + i}`, box(x, y, 60, 30), tags),
        tagged(2, `w${2100 + i}`, [at(x + 70, y), at(x + 90, y + 40)], tags),
        tagged(2, `w${2200 + i}`, [...box(x + 100, y, 20, 20), at(x + 100, y)], tags),
        tagged(1, `n${2300 + i}`, [at(x + 140, y)], tags),
        tagged(3, `w${2400 + i}`, box(x + 160, y, 1, 0), tags),
      ];
    });
    const { stats, summary, parts } = build({ [theme]: features });
    expect(stats.errors).toEqual([]);
    expect(new Set(parts.map(({ name }) => name))).toEqual(new Set(detailLayers));
    const { land, waters } = summary!;
    for (const feature of [...land, ...waters]) expect(feature.class).not.toBe('building');
    expect((theme === 'waterRound' ? waters : land).length).toBeGreaterThan(12);
  });

  it('goes without a covered reservoir beside the block, of which a whole build draws nothing either', async () => {
    const plain = build();
    const beside = tagged(3, 'w2500', box(4120, 1200, 90, 60), {
      ...{ landuse: 'reservoir', building: 'yes', height: '6' },
    });
    const covered = build({ waterRound: [beside] });
    expect(covered.stats).toMatchObject({ ok: true, errors: [] });
    expect(covered.summary!.waters).toEqual(plain.summary!.waters);
    expect(await bytesOf(covered.parts)).toBe(await bytesOf(plain.parts));
    // An open one is there.
    const tags = { landuse: 'reservoir' };
    const open = build({
      waterRound: [{ ...beside, ...tagged(3, 'w2500', box(4120, 1200, 90, 60), tags) }],
    });
    expect(open.summary!.waters).toHaveLength(plain.summary!.waters.length + 1);
  });

  it('goes without land of a kind that it does not know, and the plots stay with their site', () => {
    const { summary } = build();
    const pos = { x: 0, y: 0 };
    const others = [
      { kind: 'point', class: 'volcano', pos },
      { kind: 'cloud', class: 'water', pos },
      { kind: 'point', class: 'tree', pos, heightM: NaN },
      { kind: 'point', class: 'tree', pos: { x: NaN, y: 0 } },
      { kind: 'line', class: 'tree_row', line: [] },
      { kind: 'line', class: 'tree_row', line: [pos, { x: 9, y: 9 }], spacingM: 0 },
      { kind: 'area', class: 'green', rings: [] },
      { kind: 'area', class: 'building', rings: [[pos, { x: 9, y: 0 }, { x: 9, y: 9 }]] },
    ] as unknown as ContextFeature[];
    change.streets = (streets) => ({
      ...streets,
      land: {
        ...streets.land,
        context: { features: [...others, ...streets.land.context!.features] },
      },
      waters: [...others, ...streets.waters],
    });
    const { stats, summary: told } = build();
    expect(stats).toMatchObject({ ok: true, errors: [] });
    expect(told!.land).toEqual(summary!.land);
    expect(told!.waters).toEqual(summary!.waters);
    expect(told!.plots.length).toBeGreaterThan(0);
    expect(told!.plots).toEqual(summary!.plots);
  });

  it('goes without an airport or plots that are none, and the job says so', () => {
    change.streets = ({ city, land, ...streets }) => {
      const { airport } = land;
      const [id, runway] = Object.entries(airport!.runways)[0]!;
      const { edges, ...airside } = city.airside!;
      return {
        ...streets,
        land: { ...land, airport: { ...airport!, runways: { [id]: { ...runway, widthM: NaN } } } },
        city: {
          ...city,
          airside: { ...airside, edges: edges.map((edge) => ({ ...edge, lengthM: 1 })) },
        },
      };
    };
    const { stats, parts, summary } = build();
    expect(stats.errors).toEqual([
      'core: what the local half needs: its airport.runways{}.widthM is wrong: left out',
      'core: what the local half needs: its airside.edges[].line is wrong: left out',
    ]);
    expect(summary).not.toHaveProperty('airport');
    expect(summary).not.toHaveProperty('airside');
    // It costs nothing else.
    expect(new Set(parts.map(({ name }) => name))).toEqual(new Set(detailLayers));
  });

  it('is refused aloud all the same if it is of no form: the job names the list, and what it goes without', () => {
    change.told = ({ nodes }) => void (nodes[0]!.pos.x = NaN);
    const { stats, parts, summary } = build();
    expect(stats.errors[0]).toBe(
      'core: what the local half needs: not a summary of a near detail: its nodes[].pos',
    );
    expect(stats.errors.slice(1)).toContain('buildings: what it needs of the streets');
    expect(summary).toBeUndefined();
    expect(parts.map(({ name }) => name)).not.toContain('buildings');
  });
});
