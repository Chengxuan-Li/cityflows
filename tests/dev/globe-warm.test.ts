// Prototype (not for main): shader programs asked for once, tiles that wait for them, and the
// stand-ins of those that waited too long. The compiler is a fake one.
import {
  BoxGeometry,
  DoubleSide,
  FrontSide,
  Group,
  InstancedMesh,
  Mesh,
  MeshBasicMaterial,
  MeshDepthMaterial,
  MeshLambertMaterial,
  ShaderLib,
  ShaderMaterial,
  Texture,
  type Material,
  type Object3D,
} from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Packer } from '../../dev/globe/pack';
import { TileLayers } from '../../dev/globe/tile-layer';
import { unpack } from '../../dev/globe/unpack';
import {
  nearSamples,
  programKey,
  Registry,
  tileSamples,
  WAIT_MS,
  Warm,
  type Part,
  type Stage,
} from '../../dev/globe/warm';
import { buildingMaterial } from '../../src/render3d/context';
import type { Element } from '../../src/render3d/style-looks';

/** A compiler that finishes a program when told to. */
class Compiler {
  readonly asked: string[] = [];
  private readonly open = new Map<string, { done: () => void; fail: (why: Error) => void }>();
  compile = (key: string) => {
    this.asked.push(key);
    return new Promise<void>((done, fail) => this.open.set(key, { done, fail }));
  };
  async finish(key: string) {
    this.open.get(key)!.done();
    await vi.advanceTimersByTimeAsync(0);
  }
  async fail(key: string) {
    this.open.get(key)!.fail(new Error('no program'));
    await vi.advanceTimersByTimeAsync(0);
  }
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('the registry', () => {
  const setup = () => {
    const compiler = new Compiler();
    const registry = new Registry();
    const drawn: Record<string, string> = {};
    const part = (name: string, key: string): Part => ({
      key,
      compile: () => compiler.compile(key),
      standIn: () => (drawn[name] = 'stand-in'),
      own: () => (drawn[name] = 'own'),
    });
    /** What a join came to, once it did. */
    const join = (owner: object, parts: Part[]) => {
      const at: { joined?: string } = {};
      void registry.whenReady(owner, parts).then((joined) => (at.joined = joined));
      return at;
    };
    return { compiler, registry, drawn, part, join };
  };

  it('compiles a kind once, however many ask for it', async () => {
    const { compiler, registry, part, join } = setup();
    void registry.ask('walls', () => compiler.compile('walls'));
    join({}, [part('a', 'walls'), part('b', 'walls')]);
    join({}, [part('c', 'walls'), part('d', 'road')]);
    await vi.advanceTimersByTimeAsync(100);
    expect(compiler.asked).toEqual(['walls', 'road']);
    await compiler.finish('walls');
    join({}, [part('e', 'walls')]);
    await vi.advanceTimersByTimeAsync(100);
    expect(compiler.asked).toEqual(['walls', 'road']);
    expect(registry.report()).toMatchObject({ kinds: 2, ready: 1 });
  });

  it('asks for one kind a turn, so that a frame fits between', () => {
    const { compiler, registry } = setup();
    for (const key of ['a', 'b', 'c']) void registry.ask(key, () => compiler.compile(key));
    expect(compiler.asked).toEqual([]);
    vi.advanceTimersToNextTimer();
    expect(compiler.asked).toEqual(['a']);
    vi.advanceTimersToNextTimer();
    expect(compiler.asked).toEqual(['a', 'b']);
  });

  it('lets a tile join when all its programs are ready, and not before', async () => {
    const { compiler, drawn, part, join } = setup();
    const tile = join({}, [part('a', 'walls'), part('b', 'road')]);
    await vi.advanceTimersByTimeAsync(500);
    await compiler.finish('walls');
    expect(tile.joined).toBeUndefined();
    await compiler.finish('road');
    expect(tile.joined).toBe('ready');
    await vi.advanceTimersByTimeAsync(WAIT_MS * 2);
    expect(drawn).toEqual({});
  });

  it('lets a tile join at once when its programs are ready already', async () => {
    const { compiler, registry, part, join } = setup();
    void registry.ask('walls', () => compiler.compile('walls'));
    await vi.advanceTimersByTimeAsync(0);
    await compiler.finish('walls');
    const tile = join({}, [part('a', 'walls')]);
    const empty = join({}, []);
    await Promise.resolve();
    expect([tile.joined, empty.joined]).toEqual(['ready', 'ready']);
  });

  it('joins with stand-ins after 2 s, only for the programs still missing, and swaps back', async () => {
    const { compiler, registry, drawn, part, join } = setup();
    expect(WAIT_MS).toBe(2000);
    const tile = join({}, [part('a', 'walls'), part('b', 'road'), part('c', 'walls')]);
    await vi.advanceTimersByTimeAsync(10);
    await compiler.finish('road');
    await vi.advanceTimersByTimeAsync(WAIT_MS - 11);
    expect(tile.joined).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(tile.joined).toBe('stand-in');
    expect(drawn).toEqual({ a: 'stand-in', c: 'stand-in' });
    expect(registry.report().standIns).toBe(2);
    await compiler.finish('walls');
    expect(drawn).toEqual({ a: 'own', c: 'own' });
    expect(registry.report().standIns).toBe(0);
  });

  it('takes a program that fails as ready, and says so once', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { compiler, registry, part, join } = setup();
    const tile = join({}, [part('a', 'walls'), part('b', 'walls')]);
    // One that throws before anything is asked of the GPU.
    const thrown = new TypeError('no such map');
    const other = join({}, [
      {
        ...part('c', 'road'),
        compile: () => {
          throw thrown;
        },
      },
    ]);
    await vi.advanceTimersByTimeAsync(10);
    await compiler.fail('walls');
    expect([tile.joined, other.joined]).toEqual(['ready', 'ready']);
    join({}, [part('d', 'walls'), part('e', 'road')]);
    await vi.advanceTimersByTimeAsync(10);
    expect(said).toHaveBeenCalledTimes(2);
    expect(said).toHaveBeenCalledWith(expect.stringContaining('road'), thrown);
    expect(said).toHaveBeenCalledWith(expect.stringContaining('walls'), new Error('no program'));
    expect(registry.report()).toMatchObject({ kinds: 2, ready: 2, failed: 2 });
    said.mockRestore();
  });

  it('counts the joins whose stand-in has no program yet either', async () => {
    const { compiler, registry, part, join } = setup();
    void registry.ask('quick', () => compiler.compile('quick'));
    void registry.ask('flat', () => compiler.compile('flat'));
    await vi.advanceTimersByTimeAsync(10);
    await compiler.finish('quick');
    join({}, [{ ...part('a', 'walls'), standInKey: 'quick' }, part('b', 'shadow')]);
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    expect(registry.report().coldStandIns).toBe(0);
    join({}, [
      { ...part('c', 'road'), standInKey: 'flat' },
      { ...part('d', 'walk'), standInKey: 'flat' },
    ]);
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    expect(registry.report().coldStandIns).toBe(1);
  });

  it('lists the kinds first met when a tile asked to join', async () => {
    const { compiler, registry, part, join } = setup();
    void registry.ask('walls', () => compiler.compile('walls'));
    join({}, [part('a', 'walls'), part('b', 'cliff'), part('c', 'cliff')]);
    join({}, [part('d', 'cliff')]);
    await vi.advanceTimersByTimeAsync(10);
    expect(registry.report().notAhead).toEqual(['cliff']);
  });

  it('forgets a dropped tile: it never joins, and gets its own materials back', async () => {
    const { compiler, registry, drawn, part, join } = setup();
    const early = {},
      late = {};
    const first = join(early, [part('a', 'walls')]);
    await vi.advanceTimersByTimeAsync(100);
    registry.forget(early);
    await vi.advanceTimersByTimeAsync(0);
    expect(first.joined).toBe('dropped');
    join(late, [part('b', 'walls')]);
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    expect(drawn).toEqual({ b: 'stand-in' });
    registry.forget(late);
    expect(drawn).toEqual({ b: 'own' });
    drawn.b = 'disposed';
    await compiler.finish('walls');
    expect(drawn).toEqual({ b: 'disposed' });
  });
});

describe('the program key', () => {
  const box = new BoxGeometry();
  const key = (material: Material, element: Element = 'road') =>
    programKey(new Mesh(box, material), material, element);

  it('is one for materials that differ in uniforms only', () => {
    const a = new MeshLambertMaterial({ color: 0xff0000, map: new Texture(), polygonOffset: true });
    const b = new MeshLambertMaterial({ color: 0x00ff00, map: new Texture(), opacity: 0.5 });
    expect(key(a)).toBe(key(b));
  });

  it('tells apart what three.js and the style pass build another program for', () => {
    const plain = new MeshLambertMaterial();
    const hooked = new MeshLambertMaterial();
    hooked.onBeforeCompile = (shader) => void (shader.vertexShader += '//');
    const rock = new MeshLambertMaterial();
    rock.defines = { CF_ROCK: '' };
    const coloured = new InstancedMesh(box, plain, 1);
    coloured.setColorAt(0, new MeshLambertMaterial().color);
    const keys = [
      key(plain),
      key(plain, 'walk'),
      key(new MeshBasicMaterial()),
      key(new MeshLambertMaterial({ side: DoubleSide })),
      key(new MeshLambertMaterial({ vertexColors: true })),
      key(new MeshLambertMaterial({ map: new Texture() })),
      key(new MeshLambertMaterial({ transparent: true })),
      key(new MeshLambertMaterial({ alphaTest: 0.5 })),
      key(new ShaderMaterial({ fragmentShader: 'void main() {}' })),
      key(hooked),
      key(rock),
      programKey(new InstancedMesh(box, plain, 1), plain, 'road'),
      programKey(coloured, plain, 'road'),
    ];
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('is one for the walls of a tile and those of its near detail', () => {
    const own = buildingMaterial();
    const packed = new Packer().add('buildings', new Mesh(box, buildingMaterial(0x123456)));
    const mesh = unpack(packed.done().layer).layers.get('buildings')!.children[0] as Mesh;
    const near = mesh.material as Material;
    expect(near.customProgramCacheKey()).toBe(own.customProgramCacheKey());
    expect(key(near, 'building')).toBe(key(own, 'building'));
  });
});

describe('a tile in the scene', () => {
  /** `soon`: the samples whose programs are ready as soon as they are asked for. */
  const setup = (soon: (sample: Object3D) => boolean = () => false) => {
    const samples: Object3D[] = [];
    let finish: (() => void)[] = [];
    const parts = new Map<Object3D, Element>();
    const seen: (Element | undefined)[] = [];
    const stage: Stage = {
      parts,
      styled: () => true,
      programs: () => 7,
      prepare: (sample) => {
        samples.push(sample);
        seen.push(parts.get(sample));
        if (soon(sample)) return Promise.resolve();
        return new Promise((done) => finish.push(() => done(undefined)));
      },
    };
    const changed = vi.fn();
    const warm = new Warm(stage, changed);
    const settle = async () => {
      const now = finish;
      finish = [];
      for (const done of now) done();
      await vi.advanceTimersByTimeAsync(0);
    };
    return { warm, samples, seen, parts, changed, settle };
  };
  const tile = (parts: Map<Object3D, Element>) => {
    const texture = new Texture();
    const material = new MeshLambertMaterial({ color: 0x336699, map: texture, side: DoubleSide });
    const mesh = new Mesh(new BoxGeometry(), material);
    mesh.castShadow = true;
    parts.set(mesh, 'road');
    return { group: new Group().add(mesh), mesh, material, texture };
  };

  it('compiles a sample that keeps the program and holds nothing of the tile', async () => {
    const { warm, samples, seen, parts, settle } = setup();
    const { group, mesh, material, texture } = tile(parts);
    const joined = warm.whenReady(group);
    await vi.advanceTimersByTimeAsync(100);
    // The stand-in's program, in case; its surface's and its shadow's.
    expect(samples).toHaveLength(3);
    expect(seen).toEqual(['road', 'road', undefined]);
    expect(parts.size).toBe(1);
    const sample = samples[1] as Mesh<BoxGeometry, MeshLambertMaterial>;
    expect(sample.material).not.toBe(material);
    expect(sample.material.map).not.toBe(texture);
    expect(sample.geometry).not.toBe(mesh.geometry);
    expect(programKey(sample, sample.material, 'road')).toBe(programKey(mesh, material, 'road'));
    expect(mesh.customDepthMaterial).toBeInstanceOf(MeshDepthMaterial);
    await settle();
    expect(await joined).toBe('ready');
    expect(mesh.material).toBe(material);
    expect(warm.report()).toMatchObject({ kinds: 3, ready: 3, standIns: 0, programs: 7 });
    expect(warm.programsOf(group)).toBe(2);
  });

  it('draws a stand-in of the same colour and map after 2 s, then the material itself', async () => {
    const { warm, parts, changed, settle } = setup();
    const { group, mesh, material, texture } = tile(parts);
    const joined = warm.whenReady(group);
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    expect(await joined).toBe('stand-in');
    const standIn = mesh.material as Material as ShaderMaterial;
    expect(standIn).toBeInstanceOf(ShaderMaterial);
    expect(standIn.uniforms.cfColour!.value).toBe(material.color);
    expect(standIn.uniforms.cfMap!.value).toBe(texture);
    expect(mesh.castShadow).toBe(false);
    // A texture that arrives meanwhile goes to the tile's own material and shows at once.
    expect(warm.materialOf(mesh)).toBe(material);
    material.map = new Texture();
    expect(standIn.uniforms.cfMap!.value).toBe(material.map);
    expect(changed).not.toHaveBeenCalled();
    await settle();
    expect(mesh.material).toBe(material);
    expect(mesh.castShadow).toBe(true);
    expect(changed).toHaveBeenCalled();
  });

  it('casts no shadow while a stand-in draws the surface, though the shadow is ready', async () => {
    // three draws a shadow from the side and the map of the material in place: a stand-in's are
    // others, and would be another program.
    const isShadow = (sample: Object3D) =>
      (sample as Mesh).material instanceof MeshDepthMaterial ||
      (sample as Mesh).material instanceof ShaderMaterial;
    const { warm, parts, settle } = setup(isShadow);
    const { group, mesh, material } = tile(parts);
    material.side = FrontSide;
    const walls = new Mesh(new BoxGeometry(), buildingMaterial());
    walls.castShadow = true;
    parts.set(walls, 'building');
    group.add(walls);
    const plain = new Mesh(new BoxGeometry(), new MeshLambertMaterial());
    parts.set(plain, 'road');
    group.add(plain);
    const joined = warm.whenReady(group);
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    expect(await joined).toBe('stand-in');
    expect(mesh.material).not.toBe(material);
    expect([mesh.castShadow, walls.castShadow]).toEqual([false, false]);
    // Held back, the shadows still count among what the tile is drawn with.
    expect(warm.programsOf(group)).toBe(5);
    await settle();
    expect(mesh.material).toBe(material);
    expect([mesh.castShadow, walls.castShadow, plain.castShadow]).toEqual([true, true, false]);
  });

  it('casts again only when both the surface and the shadow are ready', async () => {
    const { warm, parts, samples } = setup();
    const done: (() => void)[] = [];
    warm.stage.prepare = (sample) => {
      samples.push(sample);
      return new Promise((resolve) => done.push(() => resolve(undefined)));
    };
    const { group, mesh, material } = tile(parts);
    void warm.whenReady(group);
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    const surface = samples.findIndex(
      (sample) => (sample as Mesh).material instanceof MeshLambertMaterial,
    );
    done[surface]!();
    await vi.advanceTimersByTimeAsync(0);
    expect(mesh.material).toBe(material);
    expect(mesh.castShadow).toBe(false);
    for (const finish of done) finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(mesh.castShadow).toBe(true);
  });

  it('counts the programs of an object without changing it', () => {
    const { warm, parts } = setup();
    const { group, mesh, material } = tile(parts);
    const own = new MeshDepthMaterial();
    const other = new Mesh(mesh.geometry, material);
    other.castShadow = true;
    other.customDepthMaterial = own;
    parts.set(other, 'road');
    group.add(other);
    expect(warm.programsOf(group)).toBe(2);
    expect(mesh.customDepthMaterial).toBeUndefined();
    expect(own.map).toBeNull();
    expect(own.side).toBe(new MeshDepthMaterial().side);
  });

  it('draws walls without their windows meanwhile, in the style they have', async () => {
    const { warm, parts, settle } = setup();
    const walls = buildingMaterial();
    const mesh = new Mesh(new BoxGeometry(), walls);
    parts.set(mesh, 'building');
    const joined = warm.whenReady(mesh);
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    expect(await joined).toBe('stand-in');
    const quick = mesh.material as Material as MeshLambertMaterial;
    expect(quick).toBeInstanceOf(MeshLambertMaterial);
    expect(quick).not.toBe(walls);
    const shader = { ...ShaderLib.lambert, uniforms: {} };
    quick.onBeforeCompile(shader as never, undefined as never);
    expect(shader.fragmentShader).toContain('#define vWindowInfo vec3(');
    expect(programKey(mesh, quick, 'building')).not.toBe(programKey(mesh, walls, 'building'));
    await settle();
    expect(mesh.material).toBe(walls);
  });

  it('draws the ground meanwhile in the colours of the look, by one program', async () => {
    const { warm, parts } = setup();
    const density = {
      texture: new Texture(),
      rect: [1, 2, 3, 4] as [number, number, number, number],
    };
    warm.stage.density = () => density;
    const material = new MeshLambertMaterial();
    const standIns = (['surroundings', 'place', 'road'] as const).map((element) => {
      const mesh = new Mesh(new BoxGeometry(), material);
      parts.set(mesh, element);
      void warm.whenReady(mesh);
      return mesh;
    });
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    const drawn = standIns.map((mesh) => mesh.material as Material as ShaderMaterial);
    expect(new Set(drawn.map(({ uniforms }) => uniforms.cfGround!.value)).size).toBe(3);
    expect(new Set(drawn.map((m) => m.vertexShader + m.fragmentShader)).size).toBe(1);
    expect(drawn[0]!.uniforms.cfDensity!.value).toBe(density.texture);
    expect(drawn[0]!.uniforms.cfDensityRect!.value.toArray()).toEqual(density.rect);
  });

  it('leaves out what only its own shader can place, until that is ready', async () => {
    const { warm, parts, settle } = setup();
    const mesh = new Mesh(new BoxGeometry(), new ShaderMaterial());
    parts.set(mesh, 'water');
    void warm.whenReady(mesh);
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    expect(mesh.layers.mask).toBe(0);
    await settle();
    expect(mesh.layers.mask).toBe(1);
  });

  it('puts the materials back when the tile is dropped', async () => {
    const { warm, parts, settle } = setup();
    const { group, mesh, material } = tile(parts);
    void warm.whenReady(group);
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    warm.forget(group);
    expect(mesh.material).toBe(material);
    expect(mesh.castShadow).toBe(true);
    await settle();
    expect(mesh.material).toBe(material);
  });

  it('knows the kinds of a tile and of the near detail before any arrives', async () => {
    const { warm, samples, parts, settle } = setup();
    const first = tileSamples((roots) => new TileLayers(roots));
    void warm.ahead(first);
    await vi.advanceTimersByTimeAsync(2000);
    await settle();
    expect(first.map(({ element }) => element)).toEqual(['other', 'building', 'tree']);
    const before = samples.length;
    void warm.ahead(nearSamples());
    await vi.advanceTimersByTimeAsync(5000);
    await settle();
    expect(samples.length).toBeGreaterThan(before + 25);
    // Near walls are the first view's kind: nothing left to compile for them.
    const mesh = new Mesh(new BoxGeometry(), buildingMaterial());
    (mesh.material as MeshLambertMaterial).side = DoubleSide;
    const count = samples.length;
    const packed = new Packer().add('buildings', mesh, undefined, 'building').done().layer;
    const near = unpack(packed);
    for (const [object, element] of near.elements) parts.set(object, element);
    expect(await warm.whenReady(near.layers.get('buildings')!)).toBe('ready');
    expect(samples.length).toBe(count);
  });
});
