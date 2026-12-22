import { Group, PerspectiveCamera, Scene, Vector3, type Object3D, type WebGLRenderer } from 'three';
import { describe, expect, it } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import { compile } from '../../src/network';
import { paintedCity } from '../../src/render/road-paint';
import { mapPalettes } from '../../src/render/style';
import { cityHeights } from '../../src/render3d/heights';
import { plumeEmitters } from '../../src/render3d/plumes';
import { buildStructures } from '../../src/render3d/structures';
import type { ContextFeature } from '../../src/schema';
import { decodeLayerTile, encodeLayerTile } from '../../src/tiled/layers/format';
import { plumesBuilder } from '../../src/tiled/layers/plumes/build';
import type { PlumesExtra } from '../../src/tiled/layers/plumes/tile';
import { plumesView } from '../../src/tiled/layers/plumes/view';
import type { LayerBuildContext, LayerTile } from '../../src/tiled/layers/types';

// Tiled region, step 3: the plumes by 2 km ground tile. Each emitter goes to the tile holding its
// outlet with its place in the whole list; the view makes one set of plumes of every tile shown.

const point = (x: number, y: number, sub: string, more: object = {}): ContextFeature => ({
  kind: 'point',
  class: 'structure',
  pos: { x, y },
  sub,
  ...more,
});

function context(): LayerBuildContext {
  const b = buildCity('Plumes', 1);
  b.road(b.node(-2000, -2000), b.node(-1900, -2000));
  b.city.context = {
    features: [
      // Towers and tall chimneys either side of the tiles' edge at x = 0, one idle.
      point(-30, 100, 'cooling_tower', { heightM: 141, diameterM: 100 }),
      point(60, 100, 'cooling_tower', { heightM: 141, diameterM: 100 }),
      point(1500, 2400, 'chimney', { heightM: 250 }),
      point(-1500, 300, 'chimney', { heightM: 180 }),
      point(-1400, 300, 'chimney:idle', { heightM: 180 }),
      point(300, 300, 'mast:communication:tube'),
    ],
  };
  const result = compile(b.city);
  if (!result.ok) throw Error('compile');
  const painted = paintedCity(result.compiled);
  return {
    place: 'plumes',
    compiled: result.compiled,
    source: b.city,
    painted,
    heights: cityHeights(painted, b.city),
    origin: { x: -2000, y: -2000 },
    cols: 8,
    rows: 12,
    tileM: 500,
    farM: 2000,
    palette: mapPalettes.light,
  };
}

describe('tiled region: the plumes', () => {
  const ctx = context();
  const features = ctx.source.context!.features;
  const whole = plumeEmitters(
    buildStructures(features, ctx.heights.terrain)!.instances,
    features,
    (x, y) => ctx.heights.terrain.groundAt(x, y),
  );
  plumesBuilder.prepare?.(ctx);
  const tiles: LayerTile[] = [];
  for (let r = 0; r < 3; r++)
    for (let c = 0; c < 2; c++) {
      const content = plumesBuilder.tile(ctx, c, r);
      const origin = { x: ctx.origin.x + c * 2000, z: ctx.origin.y + r * 2000 };
      if (content)
        tiles.push(decodeLayerTile(encodeLayerTile('plumes', `${c}-${r}`, origin, content)!.bytes));
    }

  it('puts each emitter in the tile of its outlet, with its place in the whole list', () => {
    expect(whole).toHaveLength(4);
    expect(tiles.map((t) => t.key)).toEqual(['0-1', '1-1', '1-2']);
    const got = tiles
      .flatMap((t) => (t.extra as PlumesExtra).emitters)
      .sort((a, b) => a.index - b.index);
    expect(got.map(({ index, seed, ...e }) => [index, seed, e])).toEqual(
      whole.map((e, i) => [i, (i * 0.618034) % 1, e]),
    );
    for (const t of tiles)
      for (const e of (t.extra as PlumesExtra).emitters) {
        expect(e.x).toBeGreaterThanOrEqual(t.origin.x);
        expect(e.x).toBeLessThan(t.origin.x + 2000);
        expect(e.z).toBeGreaterThanOrEqual(t.origin.z);
        expect(e.z).toBeLessThan(t.origin.z + 2000);
      }
  });

  it('draws one set of plumes over the tiles shown, made again as they change', () => {
    const scene = new Scene();
    const camera = new PerspectiveCamera(45, 1.6, 1, 50_000);
    camera.position.set(0, 400, 1500);
    camera.lookAt(0, 0, 0);
    const draws: unknown[] = [];
    const view = plumesView.create({
      scene,
      renderer: { domElement: { clientHeight: 900 } } as unknown as WebGLRenderer,
      camera,
      look: { style: 'model', palette: mapPalettes.light, sunDirection: new Vector3(0, 1, 0) },
      time: { value: 0 },
      ground: { at: () => 0, version: 0 },
      setPlumes: (draw) => draws.push(draw),
    });
    const frame = (nowMs: number) =>
      view.frame!({ nowMs, target: new Vector3(), distance: 1500, simTimeS: nowMs / 100 });
    const markers = new Map<string, Object3D[]>(tiles.map((t) => [t.key, view.objects(t)]));
    frame(0);
    expect(draws).toEqual([]);
    // Two tiles join: one set of plumes, their four emitters.
    for (const key of ['0-1', '1-1']) scene.add(...markers.get(key)!);
    frame(16);
    expect(draws).toHaveLength(2);
    expect(draws[0]).toBeNull();
    expect(typeof draws[1]).toBe('function');
    frame(32);
    expect(draws).toHaveLength(2);
    // One hidden: made again without it; dropped from the scene: none left of it.
    for (const o of markers.get('0-1')!) o.visible = false;
    frame(48);
    expect(draws).toHaveLength(4);
    for (const o of markers.get('0-1')!) o.removeFromParent();
    for (const o of markers.get('1-1')!) o.removeFromParent();
    frame(64);
    expect(draws.at(-1)).toBeNull();
    view.dispose?.();
    expect(markers.get('1-2')![0]).toBeInstanceOf(Group);
  });
});
