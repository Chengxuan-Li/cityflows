import {
  Color,
  InstancedMesh,
  SRGBColorSpace,
  Matrix4,
  MeshLambertMaterial,
  PerspectiveCamera,
  Scene,
  ShaderLib,
  SphereGeometry,
  UniformsUtils,
  Vector3,
  type Material,
  type Object3D,
} from 'three';
import { describe, expect, it } from 'vitest';
import type { Season } from '../../src/render/lighting';
import { firstVisual } from '../../src/render/lighting';
import type { Tree } from '../../src/render/vegetation';
import { mapPalettes } from '../../src/render/style';
import type { LayerTile, LayerViewContext } from '../../src/tiled/layers/types';
import { packPlaced, packTrees } from '../../src/tiled/layers/vegetation/pack';
import { views } from '../../src/tiled/layers/vegetation/view';
import {
  createSeasonBlend,
  FADE_MS,
  packTones,
  seasonalGround,
  seasonGround,
  seasons,
  SEASONS,
  seasonUniforms,
  setUniforms,
  stand,
  unpackTone,
  weightsOf,
} from '../../src/tiled/season';

// TASK-580: the tiled view's season at run time (src/tiled/season.ts).

const close = (a: readonly number[], b: readonly number[], eps = 1e-9) =>
  a.every((v, i) => Math.abs(v - b[i]!) < eps);

describe("T580 the tiled view's seasons", () => {
  it('fades from one season to the next over 2 s, eased, and from where it stands', () => {
    const blend = createSeasonBlend('summer');
    expect(blend.at(0)).toEqual(weightsOf('summer'));
    blend.set('autumn', 1000);
    expect(blend.at(1000)).toEqual(weightsOf('summer'));
    // Eased: a quarter in is less than a quarter of the way.
    const quarter = blend.at(1000 + FADE_MS / 4);
    expect(quarter[2]).toBeGreaterThan(0);
    expect(quarter[2]).toBeLessThan(0.25);
    expect(close(blend.at(1000 + FADE_MS / 2), [0, 0.5, 0.5, 0])).toBe(true);
    expect(blend.fading(1000 + FADE_MS - 1)).toBe(true);
    expect(blend.at(1000 + FADE_MS)).toEqual(weightsOf('autumn'));
    expect(blend.fading(1000 + FADE_MS)).toBe(false);
    // Changed again half way: from the blend as it stood, never a jump.
    blend.set('winter', 5000);
    blend.set('spring', 6000);
    const from = blend.at(6000);
    expect(close(from, [0, 0, 0.5, 0.5])).toBe(true);
    for (let t = 6000; t <= 6000 + FADE_MS; t += 100) {
      const w = blend.at(t);
      expect(w.reduce((a, b) => a + b)).toBeCloseTo(1, 9);
      for (const v of w) expect(v).toBeGreaterThanOrEqual(0);
    }
    expect(blend.at(6000 + FADE_MS)).toEqual(weightsOf('spring'));
    // At once on a snap (the page's first settings).
    blend.set('winter', 9000, true);
    expect(blend.at(9000)).toEqual(weightsOf('winter'));
  });

  it("takes the Look settings' season at the region, the first at once", () => {
    seasons.setVisual({ ...firstVisual, foliageSeason: 'summer' }, { lon: 8.68, lat: 50.11 }, 0);
    seasons.tick(0);
    expect(seasons.season).toBe('summer');
    expect(seasonUniforms.cfSeasonW.value.toArray()).toEqual(weightsOf('summer'));
    expect(seasons.leafed && !seasons.bare).toBe(true);
    // A date in late November (auto): winter, faded to.
    seasons.setVisual({ ...firstVisual, foliageSeason: 'auto', date: '2026-11-25' }, undefined, 0);
    expect(seasons.season).toBe('winter');
    seasons.tick(FADE_MS / 2);
    expect(seasons.leafed && seasons.bare).toBe(true);
    expect(seasonUniforms.cfLeaf.value).toBeCloseTo(0.5, 9);
    // Among the leafed seasons, summer alone: the leaves keep summer's tone as they go.
    expect(seasonUniforms.cfLeafW.value.toArray()).toEqual([0, 1, 0, 0]);
    seasons.tick(FADE_MS);
    expect(seasons.leafed).toBe(false);
    setUniforms(weightsOf('summer'));
  });

  it("packs a tree's four tones in one colour, which the shader decodes by season", () => {
    const tones = [0x8fbf5a, 0x4f7f34, 0xd08a3e, 0x5a4a3c].map((hex) => new Color(hex));
    const packed = packTones(tones);
    for (const [s, tone] of tones.entries()) {
      const back = unpackTone(packed, s);
      // 6 bits a channel in sRGB.
      for (const c of ['r', 'g', 'b'] as const)
        expect(
          Math.abs(back.clone().convertLinearToSRGB()[c] - tone.clone().convertLinearToSRGB()[c]),
        ).toBeLessThan(1 / 126 + 1e-6);
    }
    // The shader's arithmetic (season.ts `cfChannels`) on each channel, in float32.
    const channels = (v: number) => {
      const f = Math.fround;
      let x = f(v);
      const a = Math.floor(f(x / 262144));
      x = f(x - a * 262144);
      const b = Math.floor(f(x / 4096));
      x = f(x - b * 4096);
      const c = Math.floor(f(x / 64));
      return [a, b, c, x - c * 64].map((n) => n / 63);
    };
    for (const [s, tone] of tones.entries()) {
      const srgb = [packed.r, packed.g, packed.b].map((v) => channels(v)[s]!);
      const want = unpackTone(packed, s).convertLinearToSRGB();
      expect(close(srgb, [want.r, want.g, want.b], 1e-4)).toBe(true);
      expect(tone).toBeDefined();
    }
  });

  it("turns the ground's greens by season and leaves other colours", () => {
    const grass = new Color(0x6f9a45),
      road = new Color(0x8d8b86),
      water = new Color(0x587a88),
      field = new Color(0xd8c070);
    const at = (c: Color, s: Season) => seasonGround(c, weightsOf(s));
    for (const c of [grass, road, water, field])
      expect(close(at(c, 'summer').toArray(), c.toArray(), 1e-9)).toBe(true);
    for (const s of SEASONS) {
      expect(close(at(road, s).toArray(), road.toArray(), 1e-6)).toBe(true);
      expect(close(at(water, s).toArray(), water.toArray(), 1e-6)).toBe(true);
      expect(close(at(field, s).toArray(), field.toArray(), 1e-6)).toBe(true);
    }
    const hsl = (c: Color) => c.getHSL({ h: 0, s: 0, l: 0 });
    // Winter dulls the grass; a lawn stays green in autumn; spring is fresher and yellower.
    expect(hsl(at(grass, 'winter')).s).toBeLessThan(hsl(grass).s * 0.85);
    expect(close(at(grass, 'autumn').toArray(), grass.toArray(), 1e-9)).toBe(true);
    expect(at(grass, 'spring').g).toBeGreaterThan(grass.g);
    expect(at(grass, 'spring').r / at(grass, 'spring').g).toBeGreaterThan(grass.r / grass.g);
    // The weather's hook: snow whitens what faces up, wet darkens.
    const snowy = seasonGround(grass, weightsOf('winter'), 1, 1);
    expect(Math.min(snowy.r, snowy.g, snowy.b)).toBeGreaterThan(0.6);
    expect(seasonGround(road, weightsOf('summer'), 1, 0, 1).r).toBeLessThan(road.r);

    // The coarse levels' pictures: OSM's woods and fields by coarse-ground.ts's gains.
    const picture = (r: number, g: number, b: number) =>
      new Color().setRGB(r / 255, g / 255, b / 255, SRGBColorSpace);
    // (Colours of the pictures as the page has them: a dark, conifer-rich wood, a lighter
    // broadleaved one, a field of grain, a meadow.)
    const needleleaved = picture(88, 114, 38),
      broadleaved = picture(106, 134, 50),
      farmland = picture(183, 183, 75),
      meadow = picture(153, 171, 99);
    // A stand turned in autumn and one still green.
    let turned: [number, number] = [0, 0],
      green: [number, number] = [0, 0];
    for (let x = 0; x < 20_000; x += 37) {
      const [turn] = stand(x, 1234);
      if (turn === 1) turned = [x, 1234];
      if (turn === 0) green = [x, 1234];
    }
    expect(stand(...turned)[0]).toBe(1);
    expect(stand(...green)[0]).toBe(0);
    const coarse = (c: Color, s: Season, xz: [number, number] = [0, 0]) =>
      seasonGround(c, weightsOf(s), 1, 0, 0, true, xz);
    const rg = (c: Color) => c.r / c.g;
    // Fitted to the far clumps in winter: as they are in winter.
    for (const wood of [broadleaved, needleleaved])
      expect(close(coarse(wood, 'winter').toArray(), wood.toArray(), 1e-6)).toBe(true);
    // Autumn turns a broadleaved stand that has turned, not one still green, and a dark
    // (conifer-rich) wood less.
    expect(rg(coarse(broadleaved, 'autumn', turned))).toBeGreaterThan(rg(broadleaved) * 1.4);
    expect(
      close(
        coarse(broadleaved, 'autumn', green).toArray(),
        coarse(broadleaved, 'summer').toArray(),
        1e-6,
      ),
    ).toBe(true);
    expect(rg(coarse(needleleaved, 'autumn', turned))).toBeLessThan(
      rg(coarse(broadleaved, 'autumn', turned)) * 0.8,
    );
    // Spring yellower and lighter than summer's deeper green.
    const spring = coarse(broadleaved, 'spring'),
      summer = coarse(broadleaved, 'summer');
    expect(rg(spring)).toBeGreaterThan(rg(summer) * 1.2);
    expect(spring.g).toBeGreaterThan(summer.g * 1.3);
    // Fields: as they are in summer, ploughed or green in autumn (darker or greener, field by
    // field), green in spring where young crops stand; a meadow as the detailed ground's.
    expect(close(coarse(farmland, 'summer').toArray(), farmland.toArray(), 1e-9)).toBe(true);
    let ploughed = 0,
      crops = 0,
      young = 0;
    for (let x = 0; x < 6000; x += 53) {
      const autumn = coarse(farmland, 'autumn', [x, 77]);
      if (autumn.g < farmland.g * 0.9 && rg(autumn) >= rg(farmland) * 0.95) ploughed++;
      if (rg(autumn) < rg(farmland) * 0.9) crops++;
      if (rg(coarse(farmland, 'spring', [x, 77])) < rg(farmland) * 0.9) young++;
    }
    expect(ploughed).toBeGreaterThan(10);
    expect(crops).toBeGreaterThan(10);
    expect(young).toBeGreaterThan(10);
    for (const s of SEASONS)
      expect(close(coarse(meadow, s, turned).toArray(), at(meadow, s).toArray(), 1e-9)).toBe(true);
  });

  it("draws a tile's trees and shrubs by season with the same programs in every season", () => {
    const origin = { x: 1000, z: 2000 };
    const trees: Tree[] = [];
    for (let k = 0; k < 60; k++)
      trees.push({
        pos: { x: origin.x + 20 + (k % 10) * 45, y: origin.z + 20 + Math.floor(k / 10) * 70 },
        heightM: 12 + (k % 5),
        crownM: 6,
        leafType: k % 3 ? 'broadleaved' : 'needleleaved',
        source: k % 2 ? 'park' : 'wood',
      });
    // Shrubs: winter's evergreens and twigs, as a winter build bakes them.
    const shrubSet = (n: number, hex: number) => {
      const mesh = new InstancedMesh(new SphereGeometry(1), new MeshLambertMaterial(), n);
      for (let i = 0; i < n; i++) {
        mesh.setMatrixAt(
          i,
          new Matrix4().makeTranslation(origin.x + 30 + i * 7, 0, origin.z + 250),
        );
        mesh.setColorAt(i, new Color(hex));
      }
      return packPlaced([mesh], origin, () => true)!;
    };
    const tile: LayerTile = {
      layer: 'vegetation',
      key: '0_0',
      origin,
      tileM: 500,
      meshes: {},
      instances: {
        trees: packTrees(trees, () => 0, origin),
        'shrub-mound': shrubSet(20, 0x2f5536),
        'shrub-twigs': shrubSet(30, 0x7c6a58),
      },
      extra: undefined,
    };
    const ctx: LayerViewContext = {
      scene: new Scene(),
      renderer: undefined as never,
      camera: new PerspectiveCamera(),
      look: { style: 'model', palette: mapPalettes.light, sunDirection: new Vector3(0, 1, 0) },
      time: { value: 0 },
      ground: { at: () => 0, version: 0 },
    };
    const view = views.find((v) => v.name === 'vegetation')!.create(ctx);
    const roots = view.objects(tile);
    ctx.scene.add(...roots);
    const all: InstancedMesh[] = [];
    for (const r of roots) r.traverse((o) => o instanceof InstancedMesh && all.push(o));
    const shown = (o: Object3D) => {
      for (let x: Object3D | null = o; x; x = x.parent) if (!x.visible) return false;
      return true;
    };
    const target = new Vector3(origin.x + 250, 0, origin.z + 250);
    const at = (season: Season, nowMs: number, snap = true) => {
      seasons.blend.set(season, nowMs, snap);
      seasons.tick(nowMs);
      // Past a tile's first frames, in which all its trees are drawn.
      for (let k = 0; k < 3; k++) view.frame!({ nowMs, target, distance: 200, simTimeS: null });
    };
    const leafed = () =>
      all.filter(
        (m) =>
          /^(crowns|branched)-(round|spreading|columnar|umbrella)$/.test(m.name) &&
          shown(m) &&
          m.count > 0,
      );
    const bare = () =>
      all.filter((m) => /^(branched-)?bare-/.test(m.name) && shown(m) && m.count > 0);
    const twigs = () => all.filter((m) => m.name === 'shrub-twigs' && shown(m));
    const twins = () => all.filter((m) => m.name === 'shrub-twigs-leaves' && shown(m));

    /** Every material's program key and shader as three would compile it. */
    const programs = () => {
      const materials = new Set<Material>();
      for (const m of all) {
        materials.add(m.material as Material);
        if (m.customDepthMaterial) materials.add(m.customDepthMaterial);
      }
      return [...materials].map((material) => {
        const lib = material.type === 'MeshDepthMaterial' ? ShaderLib.depth : ShaderLib.lambert;
        const shader = {
          vertexShader: lib.vertexShader,
          fragmentShader: lib.fragmentShader,
          uniforms: UniformsUtils.clone(lib.uniforms),
        } as Parameters<Material['onBeforeCompile']>[0];
        material.onBeforeCompile(shader, undefined as never);
        return {
          depth: material.type === 'MeshDepthMaterial',
          key: material.customProgramCacheKey(),
          season: material.userData.season as string | undefined,
          vertex: shader.vertexShader,
          fragment: shader.fragmentShader,
        };
      });
    };

    // A tile's first frames draw its leafed and bare trees both (their programs' first draw), in
    // which the bare fold away in summer.
    seasons.blend.set('summer', 0, true);
    seasons.tick(0);
    view.frame!({ nowMs: 0, target, distance: 200, simTimeS: null });
    expect(leafed().length).toBeGreaterThan(0);
    expect(bare().length).toBeGreaterThan(0);
    at('summer', 0);
    expect(leafed().length).toBeGreaterThan(0);
    expect(bare()).toHaveLength(0);
    // The winter twigs and the leafy shrubs beside them stay shown (the instance pools holding
    // them stay as they are); their shaders fold the twigs away and grow the leaves.
    expect(twins()).toHaveLength(1);
    expect(twigs()).toHaveLength(1);
    const summer = programs();
    // Every tree and shrub material is seasonal, and its shader decodes the season (a shadow's
    // material only where its crown shrinks).
    for (const p of summer.filter((q) => !q.depth)) expect(p.season).toBeDefined();
    // Each directive on a line of its own (code put before the shader's own must end its line).
    for (const p of summer)
      for (const text of [p.vertex, p.fragment])
        expect(text).not.toMatch(/[^\s][ \t]*#(define|ifdef|ifndef|if|else|endif|include)\b/);
    for (const p of summer.filter((q) => !q.depth && q.season!.startsWith('tree-')))
      expect(p.vertex).toContain('cfTone(instanceColor.xyz');
    expect(summer.some((p) => p.season === 'tree-leafy' && p.vertex.includes('cfLeaf);'))).toBe(
      true,
    );
    expect(summer.find((p) => p.season === 'shrub-twigs')!.vertex).toContain('step(cfLeaf, 0.999)');
    expect(summer.find((p) => p.season === 'shrub-twin')!.vertex).toContain('cfLeaf);');
    // The trees stay out of the instance pools, which their shown and hidden meshes would remake.
    for (const m of all.filter((m) => m.name.startsWith('tree-') || m.name.startsWith('bare-')))
      expect(m.userData.unpooled).toBe(true);

    // Half way to winter: the leaves going over the bare trees.
    at('winter', 10_000, false);
    seasons.tick(10_000 + FADE_MS / 2);
    view.frame!({ nowMs: 0, target, distance: 200, simTimeS: null });
    expect(leafed().length).toBeGreaterThan(0);
    expect(bare().length).toBeGreaterThan(0);
    seasons.tick(10_000 + FADE_MS);
    view.frame!({ nowMs: 0, target, distance: 200, simTimeS: null });
    expect(leafed()).toHaveLength(0);
    expect(bare().length).toBeGreaterThan(0);
    expect(twins().length + twigs().length).toBe(2);

    for (const season of ['autumn', 'winter', 'spring'] as const) {
      at(season, 20_000);
      expect(programs()).toEqual(summer);
    }
    setUniforms(weightsOf('summer'));
    view.dispose!();
  });

  it('gives a ground material one program in every season', () => {
    const material = seasonalGround(new MeshLambertMaterial({ vertexColors: true }));
    const compiled = () => {
      const shader = {
        vertexShader: ShaderLib.lambert.vertexShader,
        fragmentShader: ShaderLib.lambert.fragmentShader,
        uniforms: UniformsUtils.clone(ShaderLib.lambert.uniforms),
      } as Parameters<Material['onBeforeCompile']>[0];
      material.onBeforeCompile(shader, undefined as never);
      return [material.customProgramCacheKey(), shader.fragmentShader, shader.uniforms.cfSeasonW];
    };
    setUniforms(weightsOf('summer'));
    const summer = compiled();
    expect(summer[1]).toContain('diffuseColor.rgb = cfSeasonGround(diffuseColor.rgb, cfUp, cfXz);');
    // The uniform is the shared one: a season changes its value, not the program.
    expect(summer[2]).toBe(seasonUniforms.cfSeasonW);
    setUniforms(weightsOf('winter'));
    expect(compiled()).toEqual(summer);
    setUniforms(weightsOf('summer'));
  });
});
