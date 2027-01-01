import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { BufferGeometry, Mesh, Texture, type Object3D } from 'three';
import { station } from '../../src/fixtures/station';
import { town } from '../../src/fixtures/town';
import { compile, type CompiledCity } from '../../src/network';
import { firstVisual } from '../../src/render/lighting';
import type { Scene3D } from '../../src/render3d/scene';
import type { City } from '../../src/schema';

/** Three's renderer without a graphics card: it holds what the scene sets, and draws nothing. */
vi.mock('three', async (importOriginal) => {
  class FakeRenderer {
    readonly shadowMap = {};
    readonly info = { programs: [], render: {}, memory: {} };
    readonly capabilities = { getMaxAnisotropy: () => 1, maxTextureSize: 4096 };
    readonly extensions = { has: () => false, get: () => null };
    readonly renderLists = { dispose() {} };
    getContext = () => ({ getExtension: () => null, getParameter: () => '' });
    getPixelRatio = () => 1;
    getSize = (to: { set(x: number, y: number): unknown }) => to.set(800, 600);
    getDrawingBufferSize = this.getSize;
    getRenderTarget = () => null;
    compileAsync = () => Promise.resolve();
    setPixelRatio() {}
    setClearColor() {}
    setSize() {}
    setRenderTarget() {}
    dispose() {}
    forceContextLoss() {}
  }
  return { ...(await importOriginal<object>()), WebGLRenderer: FakeRenderer };
});

/** Takes whatever is asked of it: a canvas, and what is drawn on one. */
function anything(): unknown {
  const own: Record<string | symbol, unknown> = {
    ...{ dataset: {}, style: {}, clientWidth: 800, clientHeight: 600, width: 1, height: 1 },
  };
  return new Proxy(() => {}, {
    get: (_, key) => {
      if (key in own) return own[key];
      if (key === Symbol.toPrimitive || key === 'then') return undefined;
      if (key === 'measureText') return () => ({ width: 10, actualBoundingBoxAscent: 5 });
      if (key === 'getImageData' || key === 'createImageData')
        return (...sizes: number[]) => ({
          data: new Uint8ClampedArray(4 * (sizes.at(-1) ?? 1) * (sizes.at(-2) ?? 1)),
        });
      return (own[key] = anything());
    },
    set: (_, key, value) => ((own[key] = value), true),
    apply: () => anything(),
  });
}

const compiled = (city: City): [CompiledCity, City] => {
  const result = compile(city);
  if (!result.ok) throw new Error('it does not compile');
  return [result.compiled, city];
};
type Fields = Record<string, unknown>;
/** What a scene's own fields hold, and those of its names and overlays; clocks left out. */
function fieldsOf(scene: Scene3D) {
  const { labels, overlays } = scene as unknown as Record<string, Fields>;
  const kind = (value: unknown) => {
    if (value === null || value === undefined) return 'none';
    if (Array.isArray(value)) return `list of ${value.length}`;
    return typeof value === 'object' || typeof value === 'function' ? 'something' : String(value);
  };
  return Object.fromEntries(
    Object.entries({ ...scene, ...labels, ...overlays, icons: 0, ...(labels!.icons as Fields) })
      .filter(([name]) => !/Ms$|^(viewKey|calloutVersion)$/.test(name))
      .map(([name, value]) => [name, kind(value)]),
  );
}
/** Every mesh of the scene, in order, with its size, its first places and how it is drawn. */
function meshesOf(scene: Scene3D) {
  const found: unknown[] = [];
  (scene as unknown as { scene: Object3D }).scene.traverse((mesh) => {
    if (!(mesh instanceof Mesh)) return;
    const { attributes, index } = mesh.geometry as BufferGeometry;
    found.push([
      ...[mesh.name, mesh.visible, mesh.renderOrder, index?.count],
      ...Object.entries(attributes).map(([name, { count, array }]) => [
        ...[name, count],
        array.slice(0, 60).join(),
      ]),
      [mesh.material].flat().map((m) => [m.type, m.transparent, m.visible]),
    ]);
  });
  return found;
}

/** The ground's density grid that the styles read. */
const densityOf = (scene: Scene3D) =>
  (scene as unknown as { styles: { uniforms: { styleDensity: { value: unknown } } } }).styles
    .uniforms.styleDensity.value;

describe('a scene that is cleared', () => {
  let first: [CompiledCity, City], second: [CompiledCity, City];
  let made: () => Scene3D;
  beforeAll(async () => {
    vi.stubGlobal('window', {
      ...{ devicePixelRatio: 1, addEventListener() {}, matchMedia: () => ({ matches: false }) },
    });
    vi.stubGlobal('document', anything());
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      disconnect() {}
    }); // prettier-ignore
    first = compiled(station());
    second = compiled(town());
    const { Scene3D } = await import('../../src/render3d/scene');
    made = () => new Scene3D(anything() as HTMLCanvasElement);
    // The scene's module alone takes longer than a hook is given, on a machine that runs other tests.
  }, 60_000);
  afterAll(() => vi.unstubAllGlobals());

  it('keeps a density grid it was given when another style is chosen', () => {
    const [own, given] = [made(), made()];
    const grid = new Texture();
    const rings = [[0, 0], [40, 0], [40, 40], [0, 40]].map(([x, y]) => ({ x: x!, y: y! })); // prettier-ignore
    const features = [{ kind: 'area', class: 'building', sub: 'house', rings: [rings], ref: 'w1' }];
    const built = { ...second[1], context: { features } } as unknown as City;
    for (const scene of [own, given]) scene.setCity(second[0], built);
    given.setBuiltDensity(grid, [0, 0, 1, 1]);
    for (const scene of [own, given]) scene.setVisual({ ...firstVisual, style: 'model' }, 0);
    expect(densityOf(own)).not.toBe(grid);
    expect(densityOf(given)).toBe(grid);
  });

  it('has the snow of the scene it takes the place of, or none of its own', () => {
    const [gone, next] = [made(), made()];
    const lying = (scene: Scene3D) => (scene as unknown as Fields).surfaces;
    Object.assign(gone, { surfaces: { wet: 0, puddles: 0, snow: 0.4 } });
    Object.assign(next, { surfaces: { wet: 0, puddles: 0, snow: 1 } });
    next.takeSurfaces(gone);
    expect(lying(next)).toEqual(lying(gone));
    next.takeSurfaces();
    expect(lying(next)).toBeUndefined();
  });

  it.each(['clearCity', 'shelveCity'] as const)('holds nothing of its city (%s)', (clear) => {
    const [fresh, used] = [made(), made()];
    const before = fieldsOf(fresh);
    used.setCity(...first);
    expect(fieldsOf(used)).not.toEqual(before);
    used[clear]();
    const { shelf, ...after } = fieldsOf(used);
    const { shelf: none, ...expected } = before;
    expect(after).toEqual(expected);
    expect([none, shelf === none]).toEqual(['list of 0', clear === 'clearCity']);
  });

  it.each(['clearCity', 'shelveCity'] as const)(
    'has the next as a new one has it (%s)',
    (clear) => {
      const [fresh, used] = [made(), made()];
      used.setCity(...first);
      used[clear]();
      used.setCity(...second);
      fresh.setCity(...second);
      expect(fieldsOf(Object.assign(used, { shelf: [] }))).toEqual(fieldsOf(fresh));
      const meshes = meshesOf(fresh);
      expect(meshes.length).toBeGreaterThan(20);
      expect(meshesOf(used)).toEqual(meshes);
    },
  );
});
