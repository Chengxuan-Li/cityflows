// Prototype (not for main): the small town of globe-town.ts as tiles of Overture's archives, for the tests
// of the baker (dev/globe/bake.ts).
import { PbfWriter } from 'pbf';
import type { BakeReads } from '../../dev/globe/bake';
import { EXTENT, tileKey, type RawFeature, type TileId } from '../../dev/globe/overture';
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
