import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { expect, it } from 'vitest';
import { layerAlone } from '../../src/earth/tiles/cover';
import { box, vectorTile } from './tiles-served';

it('takes one layer out of a vector tile as it is', () => {
  const data = vectorTile({
    water: [{ rings: [box(0, 0, 50, 50)] }],
    land_cover: [{ rings: [box(100, 100, 300, 300)], props: { subtype: 'urban' } }],
    land_use: [{ rings: [box(0, 0, 9, 9)] }],
  });
  const alone = new VectorTile(new PbfReader(layerAlone(new Uint8Array(data), 'land_cover')));
  expect(Object.keys(alone.layers)).toEqual(['land_cover']);
  const { land_cover: cover } = alone.layers;
  expect([cover!.length, cover!.feature(0).properties]).toEqual([1, { subtype: 'urban' }]);
  expect(layerAlone(new Uint8Array(data), 'none')).toHaveLength(0);
});
