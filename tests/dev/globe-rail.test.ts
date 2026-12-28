// Prototype (not for main): the rail structures of a tile and of a bundled city hold the same numbers
// as before their triangles were collected outside the JavaScript heap (src/render3d/rail.ts `Builder`).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import type { Mesh } from 'three';
import { assembleBuildings } from '../../dev/globe/assemble';
import { detailParts } from '../../dev/globe/detail';
import { tileFrame } from '../../dev/globe/overture';
import { worldSheet } from '../../dev/globe/sheets';
import { compile } from '../../src/network';
import { cityHeights } from '../../src/render3d/heights';
import { buildRail } from '../../src/render3d/rail';
import type { City } from '../../src/schema';
import { town } from './globe-town';

const hashOf = (arrays: readonly (ArrayBufferView | undefined)[]) => {
  const hash = createHash('sha256');
  for (const view of arrays)
    if (view) hash.update(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
  return hash.digest('hex').slice(0, 16);
};

it('a city with a main line: structures, tubes and earthworks', () => {
  const { city } = JSON.parse(readFileSync('fixtures/projects/munich.cityflows.json', 'utf8')) as {
    city: City;
  };
  const compiled = compile(city);
  if (!compiled.ok) throw new Error('compile');
  const { group, earthworks } = buildRail(
    compiled.compiled,
    city,
    cityHeights(compiled.compiled, city),
  );
  const geometries = [
    ...['rail-structures', 'rail-tubes'].map(
      (name) => (group.getObjectByName(name) as Mesh).geometry,
    ),
    earthworks,
  ];
  expect(geometries.map((geometry) => geometry?.getAttribute('position').count)).toEqual([
    179400, 13950, 1926,
  ]);
  expect(
    hashOf(
      geometries.flatMap((geometry) =>
        ['position', 'color', 'normal'].map((name) => geometry?.getAttribute(name)?.array),
      ),
    ),
  ).toBe('1e6976cade651fd5');
});

it('a tile with a railway that crosses a street on a bridge', () => {
  const tile = { z: 14, x: 8549, y: 5695 };
  const { own, facts, heightAt } = town(tile);
  const tram = facts.segments.at(-1)!;
  const [first, last] = facts.connectors.slice(-2).map(({ id }) => id);
  // The tram's line, as a main line: over the street in its middle, and under the ground at its end, where
  // nothing of it is drawn.
  const main = {
    ...tram,
    props: {
      ...tram.props,
      class: 'standard_gauge',
      connectors: JSON.stringify([
        { connector_id: first, at: 0 },
        { connector_id: last, at: 1 },
      ]),
      rail_flags: JSON.stringify([
        { values: ['is_bridge'], between: [0.45, 0.55] },
        { values: ['is_tunnel'], between: [0.85, 1] },
      ]),
      level_rules: JSON.stringify([
        { value: 1, between: [0.45, 0.55] },
        { value: -1, between: [0.85, 1] },
      ]),
    },
  };
  const frame = tileFrame(tile);
  const { features } = assembleBuildings(frame, own, [], { world: worldSheet });
  const steps = detailParts(
    frame,
    { ...facts, segments: [...facts.segments.slice(0, -1), main] },
    features,
    heightAt,
    { layers: ['rail', 'streets', 'ground'], cells: 160, landCover: true, crowns: 'kit' },
  );
  const made = [];
  let step = steps.next();
  for (; !step.done; step = steps.next())
    if (step.value?.name === 'rail') {
      const { layer, transfer } = step.value;
      made.push({
        names: layer.objects
          .map(({ name }) => name)
          .filter((name) => /structures|tubes/.test(name)),
        hash: hashOf(transfer.map((buffer) => new Uint8Array(buffer as ArrayBuffer))),
      });
    }
  expect(step.value.errors).toEqual([]);
  expect(made).toEqual([{ names: ['rail-structures'], hash: '920094004f3addd0' }]);
});
