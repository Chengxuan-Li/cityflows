// Prototype (not for main): the small town of globe-town.ts as tiles of Overture's archives, for the tests
// of the baker (dev/globe/bake.ts).
import { PbfWriter } from 'pbf';
import type { BakeReads } from '../../dev/globe/bake';
import { EXTENT, tileKey, type RawFeature, type TileId, type Unit } from '../../dev/globe/overture';
import { town } from './globe-town';

/** A vector tile, a unit to a step of its grid. */
export function vectorTile(tile: TileId, layers: Record<string, RawFeature[]>): ArrayBuffer {
  const extent = EXTENT * 2 ** (14 - tile.z);
  const pbf = new PbfWriter();
  for (const [name, features] of Object.entries(layers))
    pbf.writeMessage(
      3,
      (_, layer) => {
        const keys: string[] = [],
          values: (string | number | boolean)[] = [];
        const numberIn = <T>(list: T[], item: T) =>
          list.includes(item) ? list.indexOf(item) : list.push(item) - 1;
        layer.writeVarintField(15, 2);
        layer.writeStringField(1, name);
        layer.writeVarintField(5, extent);
        for (const { id, type, props, geometry } of features) {
          const tags = Object.entries({ id, ...props }).flatMap(([key, value]) => [
            numberIn(keys, key),
            numberIn(values, value),
          ]);
          let x = tile.x * extent,
            y = tile.y * extent;
          const step = (to: number, from: number) => ((to - from) << 1) ^ ((to - from) >> 31);
          const commands = geometry.flatMap((points) => [
            ...points.flatMap(([toX, toY], i) => {
              const move = [step(toX, x), step(toY, y)];
              [x, y] = [toX, toY];
              return [...(i ? (i === 1 ? [2 | ((points.length - 1) << 3)] : []) : [9]), ...move];
            }),
            ...(type === 3 ? [15] : []),
          ]);
          layer.writeMessage(
            2,
            (_, feature) => {
              feature.writePackedVarint(2, tags);
              feature.writeVarintField(3, type);
              feature.writePackedVarint(4, commands);
            },
            null,
          );
        }
        for (const key of keys) layer.writeStringField(3, key);
        for (const value of values)
          layer.writeMessage(
            4,
            (_, of) => {
              if (typeof value === 'string') of.writeStringField(1, value);
              else if (typeof value === 'number') of.writeDoubleField(3, value);
              else of.writeBooleanField(7, value);
            },
            null,
          );
      },
      null,
    );
  return pbf.finish().slice().buffer as ArrayBuffer;
}

/** The archives, which have the town on one tile and nothing round it. */
export const townReads = (home: TileId, made = town(home)): BakeReads => {
  const { own, facts } = made;
  const parent = { z: 13, x: home.x >> 1, y: home.y >> 1 };
  const archive: Record<string, ArrayBuffer> = {
    [`buildings/${tileKey(home)}`]: vectorTile(home, {
      building: own.buildings,
      building_part: own.parts,
    }),
    [`transportation/${tileKey(home)}`]: vectorTile(home, {
      segment: facts.segments,
      connector: facts.connectors,
    }),
    [`base/${tileKey(parent)}`]: vectorTile(parent, {
      land_cover: facts.landCover,
      land: facts.land,
      land_use: facts.landUse,
      water: facts.water,
      infrastructure: facts.infrastructure,
    }),
  };
  return {
    facts: (theme, tile) => Promise.resolve(archive[`${theme}/${tileKey(tile)}`]),
    heights: () => Promise.reject(new Error('no network in a test')),
  };
};

/** The town with a bridge and a tunnel, and with a tile east of it that has something: a street that goes on
 * from the town's, and houses by it, the first two so near the edge that the town's own detail reads them. */
export function neighbourhood(home: TileId): BakeReads {
  const made = town(home),
    next = { ...home, x: home.x + 1 };
  const beside = town(next);
  const at = (x: number, y: number): Unit => [home.x * EXTENT + x, home.y * EXTENT + y];
  const [road] = made.facts.segments as [RawFeature];
  const osm = (record: string) =>
    JSON.stringify([{ property: '', dataset: 'OpenStreetMap', record_id: `${record}@1` }]);
  const street = (
    number: number,
    line: Unit[],
    nodes: number[],
    more: RawFeature['props'] = {},
  ) => ({
    ...{ ...road, id: `gers-w${number}`, geometry: [line] },
    props: {
      ...{ ...road.props, sources: osm(`w${number}`) },
      connectors: JSON.stringify(
        nodes.map((node, i) => ({ connector_id: `gers-n${node}`, at: i / (nodes.length - 1) })),
      ),
      ...more,
    },
  });
  const over = (flag: string, level: number) => ({
    road_flags: JSON.stringify([{ values: [flag] }]),
    level_rules: JSON.stringify([{ value: level }]),
  });
  made.facts.segments.push(
    street(900, [at(2500, 2300), at(3300, 2300)], [901, 902], over('is_bridge', 1)),
    street(910, [at(2500, 2700), at(3300, 2700)], [911, 912], over('is_tunnel', -1)),
  );
  const house = (number: number, x: number, y: number, heightM: number): RawFeature => ({
    ...{ ...beside.own.buildings[0]!, id: `gers-w${number}` },
    geometry: [[at(x, y), at(x + 40, y), at(x + 40, y + 30), at(x, y + 30)]],
    props: { class: 'house', height: heightM, sources: osm(`w${number}`) },
  });
  const [joint] = made.facts.connectors as [RawFeature];
  const node = (number: number, place: Unit): RawFeature => ({
    ...{ ...joint, id: `gers-n${number}`, geometry: [[place]] },
    props: { sources: osm(`n${number}`) },
  });
  beside.own.buildings = [
    house(960, EXTENT + 20, 1950, 9),
    house(961, EXTENT + 30, 2040, 12),
    house(962, EXTENT + 400, 1950, 7),
  ];
  beside.own.parts = [];
  beside.facts = {
    ...beside.facts,
    ...{ land: [], landUse: [], water: [], infrastructure: [], landCover: [] },
    segments: [
      street(920, [at(4150, 2000), at(EXTENT + 700, 2010)], [102, 922]),
      street(921, [at(4150, 2000), at(4160, 2300)], [102, 923]),
    ],
    connectors: [
      node(102, at(4150, 2000)),
      node(922, at(EXTENT + 700, 2010)),
      node(923, at(4160, 2300)),
    ],
  };
  const [own, theirs] = [townReads(home, made), townReads(next, beside)];
  return {
    ...own,
    facts: async (theme, tile) => (await own.facts(theme, tile)) ?? theirs.facts(theme, tile),
  };
}
