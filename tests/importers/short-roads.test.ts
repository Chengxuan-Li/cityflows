import { expect, test } from 'vitest';
import { createGeoReference, localToLonLat } from '../../src/geo/projection';
import { importOsm } from '../../src/importers/osm';

// The least of Shinjuku's tile, an underground car park's ramps: two one-way roads run side by side
// from A to B, and B leads back to A and out to C. At B two roads arrive and two leave, between two
// neighbours only, but both arrivals continue to C, so the way back has no partner and B stays.
test('a node where two parallel one-way roads meet the way back stays a junction', () => {
  const geo = createGeoReference({ lon: 0, lat: 0 });
  const nodes = [
    [0, 0], // A
    [20, 0], // B
    [40, 0], // C
    [10, 6],
    [10, -10],
  ]
    .map(([x, y], i) => {
      const p = localToLonLat(geo, { x: x!, y: y! });
      return `<node id="${i + 1}" lat="${p.lat}" lon="${p.lon}"/>`;
    })
    .join('');
  const way = (id: number, refs: number[]) =>
    `<way id="${id}">${refs.map((ref) => `<nd ref="${ref}"/>`).join('')}<tag k="highway" v="service"/><tag k="oneway" v="yes"/></way>`;
  const result = importOsm(
    `<osm>${nodes}${way(10, [1, 2, 3])}${way(11, [1, 4, 2])}${way(12, [2, 5, 1])}</osm>`,
    {
      importerVersion: 'test',
      bbox: [-0.001, -0.001, 0.001, 0.001],
      context: false,
      terrain: false,
    },
  );
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const { nodes: junctions, roads } = result.city;
  const osmOf = (id: string) => junctions[id]!.provenance.osmIds![0];
  expect(
    Object.values(roads)
      .map((r) => `way ${r.provenance.osmIds!.join('+')}: ${osmOf(r.from)} to ${osmOf(r.to)}`)
      .sort(),
  ).toEqual(['way 10: 1 to 2', 'way 10: 2 to 3', 'way 11: 1 to 2', 'way 12: 2 to 1']);
});
