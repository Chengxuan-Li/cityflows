import { readFileSync } from 'node:fs';
import { BoxGeometry, Matrix4, MeshBasicMaterial, Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { grid3d } from '../../bench/tiles-build-3d';
import { importOsmCached } from '../../bench/city-cache';
import { compile } from '../../src/network';
import { TILE_M } from '../../src/render/focus';
import { paintedCity } from '../../src/render/road-paint';
import { mapPalettes } from '../../src/render/style';
import { cityHeights } from '../../src/render3d/heights';
import { finish } from '../../src/render3d/steps';
import { buildStreet } from '../../src/render3d/street';
import { placeDetailsSteps } from '../../src/render/street';
import { decodeLayerTile, encodeLayerTile } from '../../src/tiled/layers/format';
import { builders } from '../../src/tiled/layers/street/build';
import { InstanceSets, instancedFrom } from '../../src/tiled/layers/street/instances';
import { lightPlan, planColour } from '../../src/tiled/layers/street/plans';
import type { StreetExtra } from '../../src/tiled/layers/street/shared';
import type { LayerBuildContext, LayerTile } from '../../src/tiled/layers/types';
import { limit } from '../timeouts';

// Tiled region, phase D (street): Lübeck's old town (the fixture) built into the street layers'
// near tiles, their files read back.

const place = (() => {
  let cached: ReturnType<typeof load> | undefined;
  return () => (cached ??= load());
})();

function load() {
  const imported = importOsmCached(readFileSync('fixtures/osm/luebeck-altstadt.osm', 'utf8'), {
    importerVersion: 'test',
  });
  if (!imported.ok) throw new Error('Import failed');
  const result = compile(imported.city);
  if (!result.ok) throw new Error('Compile failed');
  const compiled = result.compiled,
    source = imported.city;
  const painted = paintedCity(compiled);
  const heights = cityHeights(painted, source);
  const { origin, cols, rows } = grid3d(compiled, source);
  const ctx: LayerBuildContext = {
    place: 'luebeck-altstadt',
    compiled,
    source,
    painted,
    heights,
    origin,
    cols,
    rows,
    tileM: TILE_M,
    farM: 2000,
    palette: mapPalettes.light,
  };
  const tiles: Record<string, Record<string, LayerTile>> = {};
  for (const builder of builders) {
    void builder.prepare?.(ctx);
    tiles[builder.name] = {};
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < cols; i++) {
        const content = builder.tile(ctx, i, j);
        const encoded =
          content &&
          encodeLayerTile(
            builder.name,
            `${i}_${j}`,
            { x: origin.x + i * TILE_M, z: origin.y + j * TILE_M },
            content,
          );
        if (encoded) tiles[builder.name]![`${i}_${j}`] = decodeLayerTile(encoded.bytes);
      }
  }
  return { ctx, tiles };
}

const count = (tiles: Record<string, LayerTile>, set: string) =>
  Object.values(tiles).reduce((n, t) => n + (t.instances[set]?.p!.array.length ?? 0) / 3, 0);

describe('tiled region, phase D: street layers', () => {
  it(
    'TASK-D4 a transform reads back as it was given',
    () => {
      const m = new Matrix4().compose(
        new Vector3(1234.5, 6.25, -987.75),
        new Quaternion().setFromAxisAngle(new Vector3(0.3, 1, 0.2).normalize(), 2.1),
        new Vector3(0.12, 7.5, 0.12),
      );
      const sets = new InstanceSets({ x: 1000, z: -1000 });
      sets.add('a', m, { k: 3 });
      const content = sets.content();
      expect(content.a!.k!.array).toBeInstanceOf(Uint8Array);
      expect([...content.a!.k!.array]).toEqual([3]);
      const mesh = instancedFrom(content.a!, new BoxGeometry(), new MeshBasicMaterial(), {
        x: 1000,
        z: -1000,
      });
      const back = new Matrix4();
      mesh.getMatrixAt(0, back);
      back.premultiply(mesh.matrix);
      for (let k = 0; k < 16; k++) expect(back.elements[k]).toBeCloseTo(m.elements[k]!, 3);
    },
    limit(10_000),
  );

  it(
    "TASK-D4 the old town's lamps, signs and curbs are those the scene places, each in one tile",
    () => {
      const { ctx, tiles } = place();
      const street = tiles.street!;
      expect(Object.keys(street).length).toBeGreaterThan(0);
      // The whole fixture placed at once, as the scene places a focus.
      const whole = finish(placeDetailsSteps(ctx.compiled, ctx.source)).street;
      const lamps = count(street, 'lampPoles');
      const signs = count(street, 'signPosts');
      expect(lamps).toBeGreaterThan(0.95 * whole.lamps.length);
      expect(lamps).toBeLessThan(1.05 * whole.lamps.length);
      expect(signs).toBeGreaterThan(0.9 * whole.signs.length);
      expect(signs).toBeLessThan(1.1 * whole.signs.length);
      expect(count(street, 'signFaces')).toBe(signs);
      expect(count(street, 'lampHeads')).toBe(lamps);
      const built = buildStreet({ ...whole, signs: [] }, ctx.compiled, ctx.heights);
      const curbTriangles = Object.values(street).reduce(
        (n, t) => n + (t.meshes.curbs?.index.length ?? 0) / 3,
        0,
      );
      const wholeTriangles = built.curbs.geometry.index!.count / 3;
      expect(curbTriangles).toBeGreaterThan(0.95 * wholeTriangles);
      expect(curbTriangles).toBeLessThan(1.05 * wholeTriangles);
      for (const t of Object.values(street)) {
        const extra = t.extra as StreetExtra;
        expect(extra.theme).toBe('de');
        const k = t.instances.signFaces?.k?.array ?? [];
        for (const v of k) expect(v).toBeLessThan(extra.signKinds.length);
      }
    },
    limit(240_000),
  );

  it(
    'TASK-D4 the signals and walk signals are all there, each lamp with a plan',
    () => {
      const { ctx, tiles } = place();
      const street = tiles.street!;
      const signalNodes = ctx.compiled.nodes.filter((n) => n.signal).length;
      if (!signalNodes) return;
      expect(count(street, 'signalBoxes')).toBeGreaterThan(0);
      expect(count(street, 'signalLamps')).toBe(count(street, 'signalBoxes'));
      expect(count(street, 'walkHeads')).toBe(count(street, 'walkPosts'));
      for (const t of Object.values(street)) {
        const plans = (t.extra as StreetExtra).plans;
        for (const set of ['signalLamps', 'walkHeads'])
          for (const p of t.instances[set]?.plan?.array ?? []) expect(p).toBeLessThan(plans.length);
      }
    },
    limit(240_000),
  );

  it('TASK-D4 a light plan gives the colour of each span of the cycle', () => {
    // Green for 30 s, amber 3, red the rest of a 60 s cycle, offset 10 s.
    const colourAt = (t: number) => {
      const e = (((t + 10) % 60) + 60) % 60;
      return e < 30 ? 1 : e < 33 ? 2 : 3;
    };
    const plan = lightPlan(60, 10, [30, 33], colourAt);
    expect(plan).toEqual([60, 10, 0, 1, 30, 2, 33, 3]);
    for (const t of [-5, 0, 19.9, 20, 22.5, 23, 49.9, 50, 1000.25])
      expect(planColour(plan, t)).toBe(colourAt(t));
  });
});
