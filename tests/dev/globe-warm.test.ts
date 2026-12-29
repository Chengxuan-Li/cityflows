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
  Scene,
  ShaderLib,
  ShaderMaterial,
  Texture,
  type BufferGeometry,
  type Material,
  type Object3D,
} from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Packer } from '../../dev/globe/pack';
import { paintedWalls, plainRow, rowTexture, townLook } from '../../dev/globe/palette';
import { HOUSE_SIDES, refined, sharesOf } from '../../dev/globe/coarse';
import { WORLD, type RawFeature } from '../../dev/globe/overture';
import { programRows } from '../../dev/globe/panel';
import { worldSheet } from '../../dev/globe/sheets';
import { TileLayers, globeTown } from '../../dev/globe/tile-layer';
import { unpack } from '../../dev/globe/unpack';
import {
  nearSamples,
  programKey,
  Registry,
  stageOf,
  tileSamples,
  WAIT_MS,
  Warm,
  type Part,
  type Stage,
} from '../../dev/globe/warm';
import { buildWires } from '../../src/render3d/power-wires';
import { buildingMaterial } from '../../src/render3d/context';
import { packStyleX, styleBits, wallMaterials } from '../../src/render3d/facade-style';
import { grassUniforms } from '../../src/render3d/grass';
import { COVER_SURFACE, coverUniforms } from '../../src/render3d/land-cover';
import { looks, type Element } from '../../src/render3d/style-looks';

type Value = number | boolean | number[];
type Scope = Record<string, Value | ((...args: never[]) => Value)>;

/** Reads a piece of the shaders' GLSL, to run on numbers: statements over floats, vectors and
 * booleans, with the names of a scope (uniforms, varyings, functions), which it changes. `defined`:
 * the names its `#ifdef`s find. Enough for the code that these tests compare; it throws at the
 * rest, but for a division of whole numbers, which it does not cut to one as GLSL does. */
function readGlsl(source: string, defined: readonly string[] = []) {
  const open: { on: boolean; taken: boolean }[] = [];
  const directives = [/^(ifdef)\s+(\w+)$/, /^(if|elif)\s+defined\((\w+)\)$/, /^(else|endif)$/];
  const lines = source.replace(/\/\/.*/g, '').split('\n');
  const code = lines.filter((line) => {
    const directive = /^\s*#\s*(.*?)\s*$/.exec(line)?.[1];
    const [, word, name = ''] =
      directives.map((at) => at.exec(directive ?? '')).find(Boolean) ?? [];
    if (directive !== undefined && !word) throw new Error(`#${directive} is not known`);
    const last = open.at(-1);
    if (word === 'ifdef' || word === 'if') {
      const on = defined.includes(name);
      open.push({ on, taken: on });
    } else if (word === 'elif' || word === 'else') {
      last!.on = !last!.taken && (word === 'else' || defined.includes(name));
      last!.taken ||= last!.on;
    } else if (word === 'endif') open.pop();
    return !word && open.every(({ on }) => on);
  });
  const tokens =
    code.join('\n').match(/[A-Za-z_]\w*|\d+\.?\d*(?:e-?\d+)?|[-+*/<>=!]=|&&|\|\||\S/g) ?? [];
  let at = 0;
  const is = (token: string) => tokens[at] === token && Boolean(++at);
  const need = (token: string) => {
    if (!is(token)) throw new Error(`"${token}" expected at ${tokens.slice(at, at + 8).join(' ')}`);
  };

  /** By components, a number standing for a vector of itself. */
  const each =
    (f: (...n: number[]) => number) =>
    (...args: Value[]): Value => {
      const size = Math.max(...args.map((a) => (Array.isArray(a) ? a.length : 0)));
      const part = (i: number) => f(...args.map((a) => Number(Array.isArray(a) ? a[i] : a)));
      return size ? Array.from({ length: size }, (_, i) => part(i)) : part(0);
    };
  const step01 = (a: number, b: number, x: number) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  const vector =
    (size: number) =>
    (...args: Value[]): Value => {
      const all = args.flat() as number[];
      return all.length === 1 ? new Array<number>(size).fill(all[0]!) : all.slice(0, size);
    };
  const builtIn: Scope = {
    vec2: vector(2),
    vec3: vector(3),
    vec4: vector(4),
    ivec2: vector(2),
    int: each(Math.trunc),
    min: each(Math.min),
    max: each(Math.max),
    abs: each(Math.abs),
    floor: each(Math.floor),
    fract: each((x) => x - Math.floor(x)),
    sin: each(Math.sin),
    cos: each(Math.cos),
    acos: each(Math.acos),
    exp: each(Math.exp),
    pow: each(Math.pow),
    mod: each((x, y) => x - y * Math.floor(x / y)),
    step: each((edge, x) => (x < edge ? 0 : 1)),
    clamp: each((x, low, high) => Math.min(high, Math.max(low, x))),
    mix: each((a, b, t) => a * (1 - t) + b * t),
    smoothstep: each(step01),
    dot: ((a: number[], b: number[]) => a.reduce((sum, x, i) => sum + x * b[i]!, 0)) as never,
    length: ((a: number[]) => Math.hypot(...a)) as never,
    normalize: ((a: number[]) => a.map((x) => x / Math.hypot(...a))) as never,
  };

  type Run<T> = (names: Scope) => T;
  const swizzle = (name: string) => [...name].map((c) => 'xyzwrgba'.indexOf(c) % 4);
  const atom = (): Run<Value> => {
    if (is('(')) {
      const inner = expression();
      need(')');
      return inner;
    }
    if (is('-')) {
      const of = postfix();
      return (names) => each((x) => -x)(of(names));
    }
    if (is('!')) {
      const of = postfix();
      return (names) => !of(names);
    }
    const token = tokens[at++]!;
    if (/^\d/.test(token)) return () => Number(token);
    if (token === 'true' || token === 'false') return () => token === 'true';
    if (!is('('))
      return (names) => {
        if (!(token in names)) throw new Error(`${token} is not known`);
        return names[token] as Value;
      };
    const args: Run<Value>[] = [];
    while (!is(')')) {
      args.push(expression());
      is(',');
    }
    return (names) => {
      const f = names[token] ?? builtIn[token];
      if (typeof f !== 'function') throw new Error(`${token}() is not known`);
      return f(...(args.map((arg) => arg(names)) as never[]));
    };
  };
  const postfix = (): Run<Value> => {
    let of = atom();
    while (is('.')) {
      const from = of;
      const parts = swizzle(tokens[at++]!);
      of = (names) => {
        const v = from(names) as number[];
        return parts.length > 1 ? parts.map((i) => v[i]!) : v[parts[0]!]!;
      };
    }
    return of;
  };
  const same = (a: Value, b: Value) => String(a) === String(b);
  const operators: Record<string, (a: Value, b: Value) => Value>[] = [
    { '==': same, '!=': (a, b) => !same(a, b) },
    { '<': (a, b) => a < b, '>': (a, b) => a > b, '<=': (a, b) => a <= b, '>=': (a, b) => a >= b },
    { '+': each((a, b) => a + b), '-': each((a, b) => a - b) },
    { '*': each((a, b) => a * b), '/': each((a, b) => a / b) },
  ];
  const binary = (level: number): Run<Value> => {
    if (level === operators.length) return postfix();
    let left = binary(level + 1);
    for (let f = operators[level]![tokens[at]!]; f; f = operators[level]![tokens[at]!]) {
      at++;
      const [a, b, apply] = [left, binary(level + 1), f];
      left = (names) => apply(a(names), b(names));
    }
    return left;
  };
  const and = (): Run<Value> => {
    const all = [binary(0)];
    while (is('&&')) all.push(binary(0));
    return all.length > 1 ? (names) => all.every((of) => of(names)) : all[0]!;
  };
  const or = (): Run<Value> => {
    const any = [and()];
    while (is('||')) any.push(and());
    return any.length > 1 ? (names) => any.some((of) => of(names)) : any[0]!;
  };
  const expression = (): Run<Value> => {
    const test = or();
    if (!is('?')) return test;
    const yes = expression();
    need(':');
    const no = expression();
    return (names) => (test(names) ? yes : no)(names);
  };

  /** What a function gives back; undefined goes on. */
  type Statement = Run<Value | undefined>;
  const block = (): Statement => {
    const all: Statement[] = [];
    while (!is('}')) all.push(statement());
    return (names) => {
      const inner = Object.create(names) as Scope;
      for (const run of all) {
        const value = run(inner);
        if (value !== undefined) return value;
      }
      return undefined;
    };
  };
  const statement = (): Statement => {
    if (is(';')) return () => undefined;
    if (is('{')) return block();
    if (is('return')) {
      const value = expression();
      need(';');
      return value;
    }
    if (is('if')) {
      need('(');
      const test = expression();
      need(')');
      const yes = statement();
      const no: Statement = is('else') ? statement() : () => undefined;
      return (names) => (test(names) ? yes : no)(names);
    }
    const sets: Statement[] = [];
    if (/^(float|bool|vec[234])$/.test(tokens[at]!)) {
      at++;
      do {
        const name = tokens[at++]!;
        if (is('(')) {
          need(')');
          need('{');
          const body = block();
          return (names) => void (names[name] = () => body(names)!);
        }
        const value: Run<Value> = is('=') ? expression() : () => 0;
        sets.push((names) => {
          const to = value(names);
          Object.defineProperty(names, name, { value: to, writable: true, enumerable: true });
          return undefined;
        });
      } while (is(','));
    } else {
      const name = tokens[at++]!;
      const parts = is('.') ? swizzle(tokens[at++]!) : undefined;
      const sign = tokens[at++]![0]!;
      const value = expression();
      const apply = { ...operators[2], ...operators[3] }[sign];
      sets.push((names) => {
        let owner = names;
        while (!Object.hasOwn(owner, name)) {
          owner = Object.getPrototypeOf(owner) as Scope;
          if (!owner) throw new Error(`${name} is not known`);
        }
        const old = owner[name] as Value;
        const from = parts ? parts.map((i) => (old as number[])[i]!) : old;
        const to = apply ? apply(from, value(names)) : value(names);
        owner[name] = parts
          ? (old as number[]).map((x, i) => {
              const k = parts.indexOf(i);
              return k < 0 ? x : Array.isArray(to) ? to[k]! : Number(to);
            })
          : to;
        return undefined;
      });
    }
    need(';');
    return (names) => {
      for (const set of sets) set(names);
      return undefined;
    };
  };
  const all: Statement[] = [];
  while (at < tokens.length) all.push(statement());
  return (scope: Scope) => {
    for (const run of all) run(scope);
    return scope;
  };
}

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

describe('the reader of these tests', () => {
  it('goes by the directives it knows, and throws at any other', () => {
    const read = (source: string) => readGlsl(source, ['A'])({ x: 0 }).x;
    expect(read('#ifdef A\nx = 1.0;\n#else\nx = 2.0;\n#endif')).toBe(1);
    expect(read('#if defined(B)\nx = 1.0;\n#elif defined(A)\nx = 2.0;\n#endif')).toBe(2);
    for (const line of ['ifndef A', 'if defined(A) && defined(B)', 'if A > 1', 'define A 1'])
      expect(() => read(`#${line}\nx = 1.0;\n#endif`)).toThrow('is not known');
  });
});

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

  it('waits no longer for a program that fails, and draws its stand-in for good', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { compiler, registry, drawn, part, join } = setup();
    const owner = {};
    const tile = join(owner, [part('a', 'walls'), part('b', 'walls')]);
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
    expect([tile.joined, other.joined]).toEqual(['stand-in', 'stand-in']);
    const later = join({}, [part('d', 'walls'), part('e', 'road')]);
    await vi.advanceTimersByTimeAsync(WAIT_MS * 2);
    expect(later.joined).toBe('stand-in');
    expect(new Set(Object.values(drawn))).toEqual(new Set(['stand-in']));
    expect(Object.keys(drawn).sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(said).toHaveBeenCalledTimes(2);
    expect(said).toHaveBeenCalledWith(expect.stringContaining('road'), thrown);
    expect(said).toHaveBeenCalledWith(expect.stringContaining('walls'), new Error('no program'));
    expect(registry.report()).toMatchObject({ kinds: 2, ready: 2, failed: 2, waiting: 0 });
    // It takes its own back to be let go of.
    registry.forget(owner);
    expect(drawn).toMatchObject({ a: 'own', b: 'own', c: 'stand-in' });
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

  it('is one for the walls of all tiles and another for those of a near detail', () => {
    const own = paintedWalls(buildingMaterial(), { value: rowTexture() });
    const packed = new Packer().add('buildings', new Mesh(box, buildingMaterial(0x123456)));
    const mesh = unpack(packed.done().layer).layers.get('buildings')!.children[0] as Mesh;
    const near = mesh.material as Material;
    const other = paintedWalls(buildingMaterial(), { value: rowTexture() });
    expect(key(other, 'building')).toBe(key(own, 'building'));
    expect(near.customProgramCacheKey()).toBe(buildingMaterial().customProgramCacheKey());
    expect(key(near, 'building')).not.toBe(key(own, 'building'));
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

  it('keeps a mesh of two owners as it is until the last lets go of it', async () => {
    const { warm, parts, settle } = setup();
    const { group, mesh, material } = tile(parts);
    // Drawn by its own shader: hidden meanwhile.
    const water = new Mesh(new BoxGeometry(), new ShaderMaterial());
    parts.set(water, 'water');
    group.add(water);
    void warm.whenReady(group);
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    void warm.whenReady(mesh);
    void warm.whenReady(water);
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    const standIn = mesh.material;
    expect(standIn).not.toBe(material);
    warm.forget(group);
    expect(mesh.material === standIn).toBe(true);
    expect([mesh.castShadow, water.layers.mask]).toEqual([false, 0]);
    await settle();
    expect(mesh.material === material).toBe(true);
    expect([mesh.castShadow, water.layers.mask]).toEqual([true, 1]);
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

  describe('beside the look', () => {
    const { palette, base } = looks.model;
    const part = { lambert: true, coloured: true, windowed: false };
    // The noises at their means, which the stand-ins leave out, and the patterns that vary about the
    // colour they are given.
    const own = (colour: Value) => colour;
    const flat: Scope = {
      patternXz: [0, 0],
      cfNoise: () => 0.5,
      cfHash2: () => 0.5,
      cfPavers: own,
      cfCoverGround: own,
      cfCoverGrass: () => 0,
      grassLush: grassUniforms.grassLush.value.toArray(),
      grassColour: () => grassUniforms.grassLush.value.toArray(),
    };
    const colours = [
      [0.9, 0.88, 0.85],
      [0.55, 0.7, 0.45],
      [0.3, 0.34, 0.3],
      [0.5, 0.65, 0.8],
      [0.97, 0.97, 0.97],
      [0.62, 0.6, 0.59],
    ];
    /** What draws `element` in `material` while it waits. */
    const standInFor = async (element: Element, material: Material) => {
      const { warm, parts } = setup();
      const mesh = new Mesh(new BoxGeometry(), material);
      parts.set(mesh, element);
      void warm.whenReady(mesh);
      await vi.advanceTimersByTimeAsync(WAIT_MS);
      return mesh.material as Material;
    };
    const { image } = coverUniforms().landCoverTable.value;
    /** `texelFetch` of the table. */
    const texel = (_table: Value, at: number[]) => {
      const i = 4 * (at[1]! * covers.width + at[0]!);
      return [...covers.data.slice(i, i + 4)];
    };
    const covers = image as { data: Float32Array; width: number; height: number };
    const cover = (surface: number) => {
      const row = 4 * (Math.floor(surface - COVER_SURFACE + 0.5) * covers.width + 1);
      return [...covers.data.slice(row, row + 3)];
    };

    /** The stand-in's own colour, before its light. */
    const drawnBy = (standIn: Material) => {
      const { vertexShader, fragmentShader, uniforms } = standIn as ShaderMaterial;
      const lawn = uniforms.cfLawn!.value as { toArray(): number[] };
      const cut = (text: string, from: string, to: string) =>
        readGlsl(text.slice(text.indexOf(from), text.indexOf(to)));
      const vertex = cut(vertexShader, 'if (cfGround', 'vFacing =');
      const fragment = cut(fragmentShader, 'vec3 c =', 'vec3 light =');
      return (colour: number[], surfaceIndex: number, built = 1) => {
        const scope: Scope = {
          ...flat,
          cfGround: uniforms.cfGround!.value as number,
          cfLawn: lawn.toArray(),
          surfaceIndex,
          landCoverTable: 0,
          texelFetch: texel,
          vColour: colour,
          vHomes: 0,
        };
        vertex(scope);
        Object.assign(scope, {
          vWorld: [0.5, 0.5],
          cfDensityRect: [0, 0, 1, 1],
          cfDensity: 0,
          cfMap: 0,
          vAt: [0, 0],
          texture2D: (_map: Value, at: number[]) => (at[0] === 0 ? [1, 1, 1, 1] : [built, 0, 0, 1]),
        });
        return fragment(scope).c as number[];
      };
    };
    const near = (a: number[], b: number[], name: string) =>
      a.forEach((x, i) => expect(x, name).toBeCloseTo(b[i]!, 4));

    it('gives the near ground and the places the colours of the look', async () => {
      for (const element of ['surroundings', 'place'] as const) {
        const drawn = drawnBy(await standInFor(element, new MeshLambertMaterial()));
        const look = readGlsl(base[element]!(palette, { ...part, e: element }), ['CF_SURFACES']);
        const surfaces = [0, 1, 2, 3, 4, 5, 6, 7];
        for (let i = 0; i < covers.height; i++) surfaces.push(COVER_SURFACE + i);
        for (const surface of element === 'place' ? [0] : surfaces)
          for (const built of [0.1, 0.5, 0.55, 0.9])
            for (const colour of colours) {
              const scope: Scope = {
                ...flat,
                base: colour,
                diffuseColor: [...colour, 1],
                vSurfaceIndex: surface,
                vCoverAxis: 0,
                wp: [0, 0, 0],
                cfBuilt: () => built,
                cfCoverModel: () => cover(surface),
              };
              look(scope);
              const name = `${element} ${surface}, built ${built}, ${colour.join(' ')}`;
              near(drawn(colour, surface, built), scope.base as number[], name);
            }
      }
    });

    it('grades the painted ground as the tile does', async () => {
      const [ground] = tileSamples((roots) => new TileLayers(roots));
      const material = (ground!.object as Mesh).material as Material;
      const shader = { vertexShader: '', fragmentShader: '#include <map_fragment>', uniforms: {} };
      material.onBeforeCompile(shader as never, undefined as never);
      const drawn = drawnBy(await standInFor('other', material));
      // Where a point lies matters to the noise alone.
      const grade = readGlsl(
        shader.fragmentShader
          .replace('#include <map_fragment>', '')
          .replace(/vec2 at = .*;/, 'vec2 at = vec2(0.0);'),
        ['CF_DRAWN'],
      );
      for (const colour of colours) {
        // Open ground: a tile's picture says nothing of what is built.
        const scope: Scope = { ...flat, diffuseColor: [...colour, 1] };
        grade(scope);
        const graded = (scope.diffuseColor as number[]).slice(0, 3);
        near(drawn(colour, 0), graded, colour.join(' '));
      }
    });

    describe('the towns of coarse ground', () => {
      const code = globeTown.slice(
        globeTown.indexOf('vec3 globeTown('),
        globeTown.indexOf('#endif'),
      );
      /** The page's sun, and an eye that looks down at 38 degrees. */
      const light: Scope = {
        styleCamera: 1,
        styleSunView: [-0.485, 0.728, -0.485],
        vViewPosition: [0.27, 0.62, 0.74],
        styleSkyFill: [1, 1, 1],
        styleSunColour: [1, 1, 1],
        styleHdr: 1,
      };

      it('are lit as the look lights the ground', () => {
        const lines = /vec3 sky =[\s\S]*?vec3 open = .*/.exec(code)![0];
        const shade = looks.model.shade!(palette, { ...part, e: 'other' });
        for (const styleHdr of [0, 1])
          for (const up of [0.3, 0.728, 0.95]) {
            const lit: Scope = {
              ...light,
              styleHdr,
              styleSkyFill: [0.7, 0.8, 0.9],
              styleSunColour: [1, 0.9, 0.8],
              sun: [Math.sqrt(1 - up * up), up, 0],
            };
            readGlsl(lines)(lit);
            const look: Scope = {
              ...lit,
              shade: 1,
              ndl: up,
              sw: [0, 1, 0],
              styleSunUp: 1,
              styleNight: 0,
              styleDark: 0,
              styleOvercast: 0,
              styleLow: 0,
              base: [1, 1, 1],
              col: [0, 0, 0],
              winCol: [0, 0, 0],
              pane: 0,
              litw: 0,
            };
            readGlsl(shade.slice(0, shade.indexOf('// Night: the day')))(look);
            near(lit.open as number[], look.col as number[], `sun ${up}, hdr ${styleHdr}`);
          }
        // A wall sees the sky's light half way between the look's below and above.
        const [, below, above] = /dome \* mix\(([\d.]+), ([\d.]+), skyward\)/.exec(shade)!;
        const [, half] = /globeWall \* \(([\d.]+) \* sky/.exec(code)!;
        expect(Number(half)).toBeCloseTo((Number(below) + Number(above)) / 2, 9);
      });

      it('meet in a faint line where one tile is refined and its neighbour is not', () => {
        const span = WORLD / 2 ** 12,
          px = span / 256;
        const box = (x: number, y: number, side: number, props = {}): RawFeature => {
          const ring: [number, number][] = [
            [x, y],
            [x + side, y],
            [x + side, y + side],
            [x, y + side],
          ];
          return { id: `${x}/${y}`, type: 3, props, geometry: [ring], crosses: false };
        };
        const share = worldSheet['urban.built-missing'];
        /** The missing shares of a town's tile, the same on both sides of the line. */
        const missing = (x: number, measured: (own: number) => number | undefined) => {
          const tile = { z: 12, x, y: 1423 };
          const at = (c: number, r: number) => [x * span + c * px, tile.y * span + r * px] as const;
          const halls = [8, 72, 136, 200].map((c) => box(...at(c, 100), 16));
          const facts = sharesOf(tile, halls, {
            landCover: [box(...at(0, 0), span, { subtype: 'urban' })],
            water: [],
          });
          const base = { ...facts, missing: new Array<number>(16).fill(share) };
          return refined(base, base.own.map(measured));
        };
        // The reader knows no parameters: they are names of the scope.
        const globe = readGlsl(code.replace(/globeTown\(.*?\)/, 'globeTown()'));
        const lab = (colour: number[]) => {
          const xyz = [
            [0.4124, 0.3576, 0.1805],
            [0.2126, 0.7152, 0.0722],
            [0.0193, 0.1192, 0.9505],
          ].map(
            (row, i) =>
              row.reduce((sum, k, ch) => sum + k * colour[ch]!, 0) / [0.9505, 1, 1.089][i]!,
          );
          const [x, y, z] = xyz.map((v) => (v > 0.008856 ? Math.cbrt(v) : 7.787 * v + 16 / 116));
          return [116 * y! - 16, 500 * (x! - y!), 200 * (y! - z!)];
        };
        const drawn = (amount: number) => {
          const scope: Scope = {
            ...light,
            globeRoof: [0.36, 0.35, 0.32],
            globeWall: [0.5, 0.46, 0.4],
            globeSides: 0.35,
            ground: [0.42, 0.38, 0.33],
            parts: [0, amount],
          };
          return lab((globe(scope).globeTown as () => number[])());
        };
        const apart = (one: number, other: number) => {
          const [a, b] = [drawn(one), drawn(other)];
          return Math.hypot(...a.map((v, i) => v - b[i]!));
        };
        /** West of the line the tile is measured, east of it is not. */
        const step = (found: number | undefined) => {
          const west = missing(2136, (own) => (found === undefined ? undefined : own + found))[7]!;
          const beside = missing(2137, () => undefined)[4]!;
          expect(beside).toBe(share);
          return apart(west, beside);
        };
        expect(step(undefined)).toBe(0);
        // The 53 squares that the sheets' share comes from (sheets.ts): what the least, the mean and
        // the most of them make of the line, and what each may at most. The aim, 3, is not met at
        // the two ends.
        const steps = [
          { of: 0.022, most: 6.6 },
          { of: 0.129, most: 0 },
          { of: 0.254, most: 3.8 },
        ];
        for (const { of, most } of steps) expect(step(of), `${of}`).toBeLessThanOrEqual(most);
        // It is met from 8 % to 22 %.
        for (const of of [0.08, 0.22]) expect(step(of), `${of}`).toBeLessThan(3);
        // As it was with nothing in place of what is not known.
        expect(apart(share, 0)).toBeGreaterThan(5);
        expect(HOUSE_SIDES).toBeGreaterThan(1);
      });
    });

    const walls = readGlsl(base.building!(palette, { ...part, windowed: true, e: 'building' }));
    /** A wall's own colour in the look, with the varyings that the look sees. */
    const colour = (seen: Scope) => {
      const scope: Scope = {
        ...flat,
        fwidth: () => 0.001,
        vColor: [0.8, 0.8, 0.8],
        vDioramaSeed: 12,
        sw: [1, 0, 0],
        wp: [3, 3, 3],
        q: [3, 3],
        styleNight: 0,
        styleBuildingSat: 1,
        styleBuildingHue: 0,
        cfHueSat: own,
        base: [0, 0, 0],
        litCol: [1, 1, 1],
        winCol: [0, 0, 0],
        ...Object.fromEntries(['sh', 'pane', 'litw', 'win'].map((name) => [name, 0])),
        ...seen,
      };
      return walls(scope).base as number[];
    };

    it('draws plain blocks of glass in the colour of their panes, and halls in their cladding', () => {
      const plain = readGlsl(plainRow);
      /** The colour of a plain block's wall, by its row (palette.ts), as the shader draws it. */
      const drawn = (row: number[], asPlain = true) => {
        const scope = plain({ cfRow: row });
        const [x, y, , kind] = asPlain ? (scope.cfPlainRow as () => number[])() : row;
        return colour({
          vStyle: [x!, y!],
          vFacade: [kind!, 0, 0, 0],
          vWindowInfo: [0, 12, 0],
        });
      };
      const light = ([r, g, b]: number[]) => 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
      const pane = new MeshLambertMaterial({ color: 0x6b7594 }).color;
      const grey = packStyleX(0x808080, 0, 0);
      const glass = styleBits.valid + styleBits.material * wallMaterials.glass;
      const glazed = {
        'a curtain wall': [0, 0, -1, 2],
        'a curtain wall of the other tone': [0, 0, -1, 2.8],
        'a glass finish': [grey, glass, -1, 0],
        'a glass finish of the map': [grey, glass + styleBits.mappedFinish, -1, 0],
      };
      for (const [name, row] of Object.entries(glazed)) {
        const [r, g, b] = drawn(row);
        for (const [is, of] of [
          [r, pane.r],
          [g, pane.g],
          [b, pane.b],
        ] as const)
          expect(Math.abs(is! / of - 1), name).toBeLessThan(0.1);
      }
      // From afar too, where the ground takes the walls' colour (`townLook`).
      for (const [name, row] of Object.entries(glazed)) {
        const texels = new Float32Array(16);
        texels.set([...row, 0, 0, 1, 0], 8);
        const buildings = [{ first: 2, pieces: [{}] }];
        const town = { painting: { buildings, texels }, weights: [1], sides: [1] };
        near(
          townLook(town as unknown as Parameters<typeof townLook>[0]).wall,
          pane.toArray(),
          name,
        );
      }
      // What it was: the frame between the panes.
      expect(light(drawn(glazed['a glass finish'], false))).toBeLessThan(light(pane.toArray()) / 4);
      const metal = styleBits.valid + styleBits.material * wallMaterials.metal;
      const clad = drawn([grey, metal, -1, 0]);
      for (const bits of [
        styleBits.bigBox,
        styleBits.bigBox + styleBits.accent,
        styleBits.industrial,
      ])
        expect(drawn([grey, metal + bits, -1, 0])).toEqual(clad);
      // The rest is as it was, roofs too.
      const brick = [grey, styleBits.valid + styleBits.material * wallMaterials.brick, -1, 0.3];
      expect(drawn(brick)).toEqual(drawn(brick, false));
      const roof = [3, 0x445566, 7, 0.5];
      expect((plain({ cfRow: roof }).cfPlainRow as () => number[])()).toEqual(roof);
    });

    it('draws a big box and a new hall in their cladding, not in their band', async () => {
      const quick = (await standInFor('building', buildingMaterial())) as MeshLambertMaterial;
      const shader = { ...ShaderLib.lambert, uniforms: {} };
      quick.onBeforeCompile(shader as never, undefined as never);
      const [windows] = /#ifdef CF_DRAWN[\s\S]*?#else/.exec(shader.fragmentShader)!;
      // The macros are taken apart below.
      const functions = readGlsl(windows.replace(/^\s*#define .*/gm, ''), ['CF_DRAWN']);
      const macros = [...windows.split('#else')[0]!.matchAll(/#define (\w+) (.*)/g)].map(
        ([, name, value]) => [name!, readGlsl(`vec4 seen = ${value};`)] as const,
      );
      const cladding = (25 << 11) | (50 << 5) | 24;
      const metal = 2 * wallMaterials.metal;
      const kinds = [styleBits.industrial + 3 * styleBits.age];
      for (let brand = 0; brand < 8; brand++)
        kinds.push(styleBits.bigBox + brand * styleBits.accent);
      for (const kind of kinds)
        for (let wall = 4.5; wall < 16; wall += 0.5) {
          // A run without the entrance.
          const raw: Scope = {
            vFacade: [0, wall, 40, 30],
            vStyle: [cladding, metal + kind],
            vWindowInfo: [47, 0, 3.5],
          };
          const heights = Array.from({ length: 4 * wall }, (_, i) => 0.1 + i / 4);
          const finished = heights.map((y) => colour({ ...raw, vWindowInfo: [47, y, 3.5] }));
          const usual = [0, 1, 2].map((i) => {
            const sorted = finished.map((c) => c[i]!).sort((a, b) => a - b);
            return sorted[sorted.length >> 1]!;
          });
          // The functions read the varyings; what the look sees are the macros over them.
          functions(raw);
          const seen: Scope = {};
          for (const [name, value] of macros) seen[name] = value({ ...raw }).seen!;
          colour({ ...raw, ...seen }).forEach((x, i) =>
            expect(Math.abs(x - usual[i]!), `kind ${kind}, ${wall} m`).toBeLessThan(0.06),
          );
        }
    });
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
    // Near walls are among the samples: nothing left to compile for them.
    const mesh = new Mesh(new BoxGeometry(), buildingMaterial());
    (mesh.material as MeshLambertMaterial).side = DoubleSide;
    const count = samples.length;
    const packed = new Packer().add('buildings', mesh, undefined, 'building').done().layer;
    const near = unpack(packed);
    for (const [object, element] of near.elements) parts.set(object, element);
    expect(await warm.whenReady(near.layers.get('buildings')!)).toBe('ready');
    expect(samples.length).toBe(count);
  });

  it('knows the kinds of cliffs and waterworks, as those of Burkheim have them', () => {
    const keys = new Set(
      nearSamples().map(({ object, element }) =>
        programKey(object, (object as Mesh<BufferGeometry, Material>).material, element),
      ),
    );
    for (const known of [
      'MeshLambert normals colour colour-alpha blended',
      'MeshLambert furniture normals colour CF_ROCK=',
      'MeshLambert furniture normals colour CF_ROCK= CF_SCREE=',
    ])
      expect(keys).toContain(known);
    // The part of a weir under the water, by the app's own shader.
    expect(
      [...keys].filter((name) => /^shader:\w+ colour blended no-fog$/.test(name)),
    ).toHaveLength(1);
  });

  it('knows the kind of the wires of a power line', () => {
    const { mesh } = buildWires([]);
    const keys = nearSamples().map(({ object, element }) =>
      programKey(object, (object as Mesh<BufferGeometry, Material>).material, element),
    );
    expect(keys).toContain(programKey(mesh, mesh.material, 'furniture'));
  });

  it('tells when the browser cannot say what is ready', () => {
    const { warm } = setup();
    expect(warm.report().parallel).toBe(true);
    for (const has of [true, false]) {
      const stage = stageOf({
        renderer: { info: { programs: [] }, extensions: { has: () => has } } as never,
        scene: new Scene(),
        styles: { prepare: () => Promise.resolve() } as never,
        parts: new Map(),
        styled: () => true,
      });
      const programs = new Warm(stage).report();
      expect(programs.parallel).toBe(has);
      const row = programRows(programs);
      expect(row.includes('readiness unknown: this browser cannot tell')).toBe(!has);
      expect(row.includes('kinds ready')).toBe(has);
    }
  });
});
