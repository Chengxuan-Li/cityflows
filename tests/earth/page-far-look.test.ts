import { describe, expect, it, vi } from 'vitest';
import type { Map as GlMap } from 'maplibre-gl';
import { farLook, inTheApp, SIZES } from '../../src/earth/page/far-look';
import { Region } from '../../src/earth/page/region';
import { warmPrograms } from '../../src/earth/page/warm-programs';
import type { Rules } from '../../src/earth/contract';
import { plain } from '../../src/earth/rules';
import { rulesFor } from '../../src/earth/rules/regional';

const red = (hex: number) => (hex >> 16) - (hex & 255);

describe('a town from afar', () => {
  const [freiburg, tokyo] = [
    rulesFor('DE', 'DE-BW', undefined, { lon: 7.85, lat: 48 }),
    rulesFor('JP', 'JP-13', undefined, { lon: 139.8, lat: 35.7 }),
  ];
  /** How much of the roofs is red. */
  const reds = (rules: Rules) =>
    SIZES.map((size) =>
      farLook(rules).roofs[size].reduce(
        (sum, [colour, share]) => sum + (red(colour) > 48 ? share : 0),
        0,
      ),
    );
  it('has the roofs of its rules, in shares that add up', () => {
    for (const rules of [freiburg, tokyo, plain, { ...plain, roofColours: [] }])
      for (const size of SIZES)
        expect(farLook(rules).roofs[size].reduce((sum, [, share]) => sum + share, 0)).toBeCloseTo(
          1,
        );
    const flatRoofColours = [{ colour: '#112233', share: 3 }];
    const only = farLook({ ...plain, roofShapes: { flat: 1 }, flatRoofColours }).roofs.houses;
    const seen = only.filter(([, share]) => share > 0);
    expect(seen).toHaveLength(1);
    expect(seen[0]![1]).toBeCloseTo(1);
  });
  it('has as many red roofs as the app draws, fewer the larger they are, and none where the rules have none', () => {
    // By area, of the buildings of seven tiles of Freiburg as built: 48, 37 and 24 %.
    const [houses, large, halls] = reds(freiburg) as [number, number, number];
    expect(Math.abs(houses - 0.46)).toBeLessThan(0.06);
    expect(Math.abs(large - 0.37)).toBeLessThan(0.06);
    expect(halls).toBeLessThan(0.24);
    expect(reds(tokyo)).toEqual([0, 0, 0]);
  });
  it('is in the warm light of the app, a red less strong and a grey not cool', () => {
    const [grey, roof] = [inTheApp(0xa9a798), inTheApp(0xb85032)];
    expect(red(grey)).toBeGreaterThan(red(0xa9a798));
    expect(red(roof)).toBeLessThan(red(0xb85032));
    expect(red(roof)).toBeGreaterThan(80);
  });
  it('is red where the roofs are, and grey where they are', () => {
    expect(red(farLook(freiburg).ground)).toBeGreaterThan(red(farLook(tokyo).ground) + 10);
  });
  it('is as high as the rules say', () => {
    const look = farLook({ ...plain, defaultHeightM: 7, apartmentHeightM: undefined });
    expect([look.houseM, look.largeM]).toEqual([7, 7]);
  });
});

describe('the region under the view', () => {
  const view = { lon: 7.85, lat: 48, zoom: 9 };
  it('is that of the place a flight goes to, without asking where its country is known', async () => {
    const countryAt = vi.fn(() => Promise.resolve({ country: 'DE', subdivision: 'DE-BW' }));
    const onRules = vi.fn();
    const regional = () => Promise.resolve({ rulesFor });
    const region = new Region({ countryAt, regional, onRules });
    const there = { lon: 139.8, lat: 35.7 };
    region.goTo(there, { country: 'JP', subdivision: 'JP-13' });
    await vi.waitFor(() => expect(onRules).toHaveBeenCalledTimes(1));
    expect(onRules).toHaveBeenCalledWith(rulesFor('JP', 'JP-13', undefined, there));
    expect(countryAt).not.toHaveBeenCalled();
    region.goTo(view);
    await vi.waitFor(() => expect(onRules).toHaveBeenCalledTimes(2));
  });
  it('is asked for once near enough, and again only further on or after a failure', async () => {
    const countryAt = vi.fn(() => Promise.resolve({ country: 'DE', subdivision: 'DE-BW' }));
    const onRules = vi.fn();
    const region = new Region({
      countryAt,
      regional: () => Promise.resolve({ rulesFor }),
      onRules,
    });
    region.look({ ...view, zoom: 6 });
    expect(countryAt).not.toHaveBeenCalled();
    region.look(view);
    region.look({ ...view, lon: 7.9 });
    await vi.waitFor(() => expect(onRules).toHaveBeenCalledTimes(1));
    expect(countryAt).toHaveBeenCalledTimes(1);
    // The same region: no news.
    region.look({ ...view, lon: 8.8 });
    await vi.waitFor(() => expect(countryAt).toHaveBeenCalledTimes(2));
    countryAt.mockRejectedValueOnce(new Error('offline'));
    region.look({ ...view, lon: 9.6 });
    await vi.waitFor(() => expect(countryAt).toHaveBeenCalledTimes(3));
    await new Promise((done) => setTimeout(done, 0));
    region.look({ ...view, lon: 9.6 });
    expect(countryAt).toHaveBeenCalledTimes(4);
    expect(onRules).toHaveBeenCalledTimes(1);
  });
});

describe('the map’s shaders', () => {
  const globe = { name: 'globe', define: '#define GLOBE', prelude: 1 };
  const flat = { shaderVariantName: 'mercator', shaderDefine: '', shaderPreludeCode: 2 };
  const round = { shaderVariantName: 'globe', shaderDefine: '#define GLOBE', shaderPreludeCode: 1 };
  const ask = { name: 'fill', showOverdrawInspector: false, useTerrain: false, defines: [] };
  /** One for each name and form, as maplibre keeps them. */
  const programs = () =>
    vi.fn(
      (asked: { name: string; projectionShaderVariant: { name: string } }) =>
        `${asked.name} ${asked.projectionShaderVariant.name}`,
    );
  let moving = false;
  let still = () => {};
  const made = (getProgram: (variant: never) => unknown, projection: object = flat) =>
    ({
      isMoving: () => moving,
      once: (_: string, then: () => void) => void (still = then),
      painter: { programCache: { getProgram } },
      style: {
        projection: { _mercatorProjection: projection, _verticalPerspectiveProjection: round },
      },
    }) as unknown as GlMap & { painter: { programCache: { getProgram(v: object): unknown } } };

  it('are compiled for the flat map too, each once, after those of the globe', async () => {
    vi.stubGlobal('window', {});
    const compiled = programs();
    const map = made(compiled);
    const count = warmPrograms(map);
    const { getProgram } = map.painter.programCache;
    for (let i = 0; i < 3; i++)
      expect(getProgram({ ...ask, projectionShaderVariant: globe })).toBe('fill globe');
    getProgram({ ...ask, name: 'line', projectionShaderVariant: globe });
    expect(count()).toBe(0);
    await vi.waitFor(() => expect(count()).toBe(2));
    const variant = { name: 'mercator', define: '', prelude: 2 };
    expect(compiled).toHaveBeenCalledWith({ ...ask, projectionShaderVariant: variant });
    vi.unstubAllGlobals();
  });

  it('are compiled for the globe too where the visitor begins in a town', async () => {
    vi.stubGlobal('window', {});
    const compiled = programs();
    const map = made(compiled);
    const count = warmPrograms(map);
    const variant = { name: 'mercator', define: '', prelude: 2 };
    moving = true;
    map.painter.programCache.getProgram({ ...ask, projectionShaderVariant: variant });
    await new Promise((done) => setTimeout(done, 80));
    // Not while the map moves: each stops the picture.
    expect(count()).toBe(0);
    moving = false;
    still();
    await vi.waitFor(() => expect(count()).toBe(3));
    expect(compiled).toHaveBeenLastCalledWith({ ...ask, projectionShaderVariant: globe });
    for (const name of ['depth', 'atmosphere'])
      expect(compiled).toHaveBeenCalledWith({ ...ask, name, projectionShaderVariant: globe });
    // Asked for in the other form now: it is there.
    map.painter.programCache.getProgram({ ...ask, projectionShaderVariant: globe });
    await new Promise((done) => setTimeout(done, 80));
    expect(count()).toBe(3);
    vi.unstubAllGlobals();
  });

  it('are compiled for terrain too where the page has it, also while the map moves', async () => {
    vi.stubGlobal('window', {});
    const compiled = programs();
    const map = made(compiled);
    moving = true;
    const count = warmPrograms(map, true);
    map.painter.programCache.getProgram({ ...ask, projectionShaderVariant: globe });
    // The one asked for in both forms and the terrain's own five in both, and the flat map's.
    await vi.waitFor(() => expect(count()).toBe(13), 3000);
    const over = { ...ask, useTerrain: true, projectionShaderVariant: globe };
    expect(compiled).toHaveBeenCalledWith(over);
    expect(compiled).toHaveBeenCalledWith({ ...over, name: 'terrain' });
    moving = false;
    vi.unstubAllGlobals();
  });

  it('are left alone where maplibre is not as expected', () => {
    const compiled = vi.fn();
    const map = made(compiled, {});
    expect(warmPrograms(map)()).toBe(0);
    expect(map.painter.programCache.getProgram).toBe(compiled);
    expect(warmPrograms({} as GlMap)()).toBe(0);
  });
});
