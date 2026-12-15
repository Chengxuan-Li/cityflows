import { describe, expect, it } from 'vitest';
import { MeshLambertMaterial } from 'three';
import { buildContext } from './context';
import { guessRoof, guessedRoofs, modelRoof, sawtoothOf } from './guessed-roofs';
import { Parts } from './roof-accessories';
import { finishes, roofFinish, roofRegion, type RoofRegion } from './roof-finish';
import { buildRoof } from './roofs';
import { rooftopProps } from './rooftops';

const box = (x: number, w: number, d: number) => [
  { x, y: 0 },
  { x: x + w, y: 0 },
  { x: x + w, y: d },
  { x, y: d },
];
const building = (x: number, w: number, d: number, extra: object = {}) =>
  ({ kind: 'area', class: 'building', rings: [box(x, w, d)], levels: 3, ...extra }) as never;
/** Houses of many sizes, in a grid of blocks 30 m apart. */
const houses = (n: number) =>
  Array.from({ length: n }, (_, i) =>
    building((i % 13) * 30, 6 + ((i * 7) % 13), 5 + ((i * 5) % 9), {
      levels: 2 + (i % 4),
      rings: [
        box(0, 6 + ((i * 7) % 13), 5 + ((i * 5) % 9)).map((p) => ({
          x: p.x + (i % 13) * 30,
          y: p.y + Math.floor(i / 13) * 30,
        })),
      ],
    }),
  );

describe('guessed roofs', () => {
  it('leaves tagged, large, tall and hall buildings flat', () => {
    expect(guessRoof(building(0, 10, 8, { roof: { shape: 'flat' } }))).toBeUndefined();
    expect(guessRoof(building(0, 40, 30))).toBeUndefined();
    expect(guessRoof(building(0, 10, 8, { levels: 9 }))).toBeUndefined();
    expect(guessRoof(building(0, 10, 8, { sub: 'warehouse' }))).toBeUndefined();
  });

  it('roofs most small untagged houses, the same way every time', () => {
    const houses = Array.from({ length: 200 }, (_, i) => building(i * 20, 10, 8));
    const guesses = houses.map((h) => guessRoof(h));
    const roofed = guesses.filter(Boolean);
    expect(roofed.length / houses.length).toBeGreaterThan(0.7);
    expect(roofed.length / houses.length).toBeLessThan(0.95);
    expect(houses.map((h) => guessRoof(h))).toEqual(guesses);
    for (const g of roofed) expect(g!.roofM).toBeGreaterThanOrEqual(2);
  });

  it('TASK-541: picks the shape by footprint, height and region', () => {
    const shapes = (region: RoofRegion, list: never[]) => {
      const count: Record<string, number> = {};
      for (const h of list) {
        const g = guessRoof(h, region);
        if (g) count[g.shape] = (count[g.shape] ?? 0) + 1;
      }
      return count;
    };
    // Narrow low annexes lean to; small square ones take a pyramid; tall deep ones a mansard.
    const annexes = Array.from({ length: 100 }, (_, i) => building(i * 20, 9, 4, { heightM: 4.5 }));
    expect(shapes('tile', annexes).skillion).toBeGreaterThan(30);
    const squares = Array.from({ length: 100 }, (_, i) => building(i * 20, 9, 8.5));
    expect(shapes('tile', squares).pyramidal).toBeGreaterThan(25);
    const blocks = Array.from({ length: 100 }, (_, i) => building(i * 30, 20, 12, { levels: 5 }));
    expect(shapes('tile', blocks).mansard).toBeGreaterThan(5);
    // The region's mix: half-hipped in central Europe, gambrels in North America.
    const rows = Array.from({ length: 300 }, (_, i) => building(i * 20, 12, 7));
    expect(shapes('tile', rows)['half-hipped']).toBeGreaterThan(20);
    expect(shapes('shingle', rows).gambrel).toBeGreaterThan(15);
    expect(shapes('slate', rows).hipped).toBeGreaterThan(shapes('tile', rows).hipped!);
  });

  it('TASK-541: finds the region by country, else by place', () => {
    expect(roofRegion('de', undefined)).toBe('tile');
    expect(roofRegion('gb', undefined)).toBe('slate');
    expect(roofRegion('us', undefined)).toBe('shingle');
    expect(roofRegion('jp', undefined)).toBe('neutral');
    expect(roofRegion(undefined, { lon: -0.03, lat: 51.5 })).toBe('slate');
    expect(roofRegion(undefined, { lon: -75.16, lat: 39.95 })).toBe('shingle');
    expect(roofRegion(undefined, { lon: 7.85, lat: 48 })).toBe('tile');
    expect(roofRegion(undefined, undefined)).toBe('neutral');
  });

  it("TASK-541: honours the map's roof material and colour, and weights the guess by region", () => {
    const mapped = roofFinish(
      { roof: { shape: 'gabled', material: 'slate' } },
      'gabled',
      'tile',
      1,
    );
    expect(mapped.finish).toBe('slate');
    const red = roofFinish({ roof: { shape: 'gabled', colour: '#ff0000' } }, 'gabled', 'tile', 1);
    expect(red.colour >> 16).toBeGreaterThan(red.colour & 0xff);
    expect(roofFinish({}, 'gabled', 'tile', 7)).toEqual(roofFinish({}, 'gabled', 'tile', 7));
    const share = (region: RoofRegion, finish: string, shape: 'gabled' | 'flat' = 'gabled') =>
      Array.from({ length: 600 }, (_, seed) => roofFinish({}, shape, region, seed * 13.7)).filter(
        (f) => f.finish === finish,
      ).length / 600;
    expect(share('tile', 'tile')).toBeGreaterThan(0.6);
    expect(share('slate', 'slate')).toBeGreaterThan(0.5);
    expect(share('shingle', 'shingle')).toBeGreaterThan(0.6);
    expect(share('tile', 'copper')).toBeLessThan(0.05);
    expect(share('tile', 'gravel', 'flat')).toBeGreaterThan(0.35);
    expect(share('tile', 'tile', 'flat')).toBe(0);
  });

  it('keeps the roofed buildings out of the roof props', () => {
    const list = Array.from({ length: 40 }, (_, i) => building(i * 20, 10, 8));
    const context = buildContext(list);
    const roofs = guessedRoofs(
      context.roofs,
      list,
      { x: 0, y: 0 },
      5000,
      new MeshLambertMaterial(),
    );
    expect(roofs.count).toBeGreaterThan(0);
    expect(roofs.kept.length + roofs.count).toBe(list.length);
    roofs.dispose();
  });
});

describe('TASK-541 roof accessories', () => {
  const context = buildContext(houses(160));
  const far = { x: 180, y: 180 };
  const placed = (region: RoofRegion) => {
    const parts = new Parts();
    for (const source of context.roofs) modelRoof(source, region, 1, parts, far);
    return parts;
  };

  it('are the same on every build', () => {
    const a = placed('tile'),
      b = placed('tile');
    expect(a.position.length).toBeGreaterThan(0);
    expect(b.position).toEqual(a.position);
    expect(b.facade).toEqual(a.facade);
  });

  it('stand within the outline and on the roof, never under its eaves', () => {
    for (const source of context.roofs) {
      const parts = new Parts();
      const guessed = modelRoof(source, 'tile', 1, parts, far);
      if (!guessed || !parts.position.length) continue;
      const ring = source.piece.rings[0]!;
      const xs = ring.map((p) => p.x),
        ys = ring.map((p) => p.y);
      const eaves = source.base + guessed.guess.heightM;
      for (let i = 0; i < parts.position.length; i += 3) {
        const [x, y, z] = parts.position.slice(i, i + 3) as [number, number, number];
        expect(x).toBeGreaterThan(Math.min(...xs) + 0.05);
        expect(x).toBeLessThan(Math.max(...xs) - 0.05);
        expect(z).toBeGreaterThan(Math.min(...ys) + 0.05);
        expect(z).toBeLessThan(Math.max(...ys) - 0.05);
        expect(y).toBeGreaterThan(eaves - 0.5);
      }
      guessed.built.roof.dispose();
      guessed.built.infill.dispose();
    }
  });

  it('sit on the roof plane: panels and roof windows a few centimetres over it', () => {
    let checked = 0;
    for (const source of context.roofs) {
      const parts = new Parts();
      const guessed = modelRoof(source, 'tile', 1, parts, far);
      if (!guessed) continue;
      const roof = guessed.built.roof.getAttribute('position').array;
      // The roof's height under a point, from the triangle over it.
      const under = (x: number, z: number) => {
        for (let t = 0; t < roof.length; t += 9) {
          const [ax, ay, az, bx, by, bz, cx, cy, cz] = Array.from(roof.slice(t, t + 9));
          const det = (bz! - cz!) * (ax! - cx!) + (cx! - bx!) * (az! - cz!);
          if (Math.abs(det) < 1e-9) continue;
          const l1 = ((bz! - cz!) * (x - cx!) + (cx! - bx!) * (z - cz!)) / det;
          const l2 = ((cz! - az!) * (x - cx!) + (ax! - cx!) * (z - cz!)) / det;
          const l3 = 1 - l1 - l2;
          if (l1 >= -1e-6 && l2 >= -1e-6 && l3 >= -1e-6) return l1 * ay! + l2 * by! + l3 * cy!;
        }
        return undefined;
      };
      for (let v = 0; v < parts.facade.length / 4; v++) {
        const finish = parts.facade[v * 4 + 1];
        if (finish !== finishes.solar && finish !== finishes.glass) continue;
        const [x, y, z] = parts.position.slice(v * 3, v * 3 + 3) as [number, number, number];
        const h = under(x, z);
        if (h === undefined) continue;
        expect(y - h).toBeGreaterThan(-0.12);
        expect(y - h).toBeLessThan(0.25);
        checked++;
      }
      guessed.built.roof.dispose();
      guessed.built.infill.dispose();
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('put chimneys on most homes, more in Britain, and dormers with windows on some', () => {
    const chimneys = (region: RoofRegion) => {
      let n = 0;
      for (const source of context.roofs) {
        const parts = new Parts();
        modelRoof(source, region, 1, parts, far);
        // A chimney's brick walls carry a storey of 100 m.
        if (parts.windowInfo.some((v, i) => i % 3 === 2 && v === 100)) n++;
      }
      return n;
    };
    expect(chimneys('slate')).toBeGreaterThan(chimneys('shingle'));
    const parts = placed('tile');
    // A dormer's front carries a window row in a 3 m storey.
    expect(parts.windowInfo.some((v, i) => i % 3 === 2 && v === 3)).toBe(true);
  });

  it('go on mapped pitched roofs too, not on churches', () => {
    const mapped = Array.from({ length: 30 }, (_, i) =>
      building(i * 30, 12, 9, { roof: { shape: 'gabled' } }),
    );
    const churches = mapped.map((_, i) =>
      building(i * 30, 12, 9, { roof: { shape: 'gabled' }, sub: 'church' }),
    );
    const count = (list: never[]) => {
      const parts = new Parts();
      for (const source of buildContext(list).roofs) modelRoof(source, 'tile', 1, parts, far);
      return parts.position.length;
    };
    expect(count(mapped)).toBeGreaterThan(0);
    expect(count(churches)).toBe(0);
  });

  it('build every roof shape the guesses use', () => {
    for (const shape of [
      'gabled',
      'hipped',
      'half-hipped',
      'pyramidal',
      'mansard',
      'gambrel',
      'skillion',
    ] as const) {
      const roof = buildRoof(building(0, 12, 9, { roof: { shape } }));
      expect(roof.shape).toBe(shape);
      expect(roof.fallbackReason).toBeUndefined();
      roof.roof.dispose();
      roof.infill.dispose();
    }
  });
});

describe('TASK-543 sheds', () => {
  /** Works halls of 60 by 40 m, 8 m tall, in a row. */
  const sheds = Array.from({ length: 30 }, (_, i) =>
    building(i * 80, 60, 40, { sub: 'industrial', levels: undefined, heightM: 8 }),
  );

  it('roof a third of the big rectangular sheds in sawtooth, the glazing away from the sun', () => {
    const saws = sheds.map((s) => sawtoothOf(s, 1)).filter((s) => !!s);
    expect(saws.length).toBeGreaterThan(4);
    expect(saws.length).toBeLessThan(18);
    for (const saw of saws) {
      // Poleward is -y where the sun is to the south (+y in the scene's z).
      expect(saw.s.y).toBeCloseTo(-1);
      expect(saw.pitch).toBeGreaterThan(6.5);
      expect(saw.pitch).toBeLessThan(10);
      expect(saw.t0).toBeLessThan(saw.t1);
    }
    expect(sawtoothOf(sheds[0]!, 1)).toEqual(sawtoothOf(sheds[0]!, 1));
    // Not on a house, a mapped pitched roof, a small or an L-shaped shed.
    expect(sawtoothOf(building(0, 60, 40, { heightM: 8 }))).toBeUndefined();
    expect(
      sheds.every(
        (s) =>
          !sawtoothOf({ ...(s as object), roof: { shape: 'gabled' } } as never) &&
          !sawtoothOf({ ...(s as object), rings: [box(0, 20, 20)] } as never),
      ),
    ).toBe(true);
  });

  it('faces the sawtooth outward: slopes up and toward the sun, glazing toward the pole', () => {
    const context = buildContext(sheds);
    const roofs = guessedRoofs(
      context.roofs,
      sheds,
      { x: 0, y: 0 },
      5000,
      new MeshLambertMaterial(),
    );
    const mesh = roofs.group.children[0] as import('three').Mesh;
    const normal = mesh.geometry.getAttribute('normal');
    const facade = mesh.geometry.getAttribute('facade');
    let up = 0,
      glass = 0;
    for (let i = 0; i < normal.count; i++) {
      if (facade.getY(i) === finishes.ribbed && normal.getY(i) > 0.5) {
        up++;
        expect(normal.getZ(i)).toBeGreaterThan(0);
      }
      if (facade.getY(i) === finishes.glass) {
        glass++;
        expect(normal.getZ(i)).toBeLessThan(-0.9);
      }
    }
    expect(up).toBeGreaterThan(0);
    expect(glass).toBeGreaterThan(0);
    expect(roofs.kept.length + roofs.count).toBe(sheds.length);
    roofs.dispose();
  });

  it('roofs sheds and retail boxes in ribbed metal mostly, the ribs along the long side', () => {
    const shed = (seed: number) =>
      roofFinish({ sub: 'warehouse', rings: [box(0, 60, 20)] }, 'flat', 'tile', seed);
    const ribbed = Array.from({ length: 400 }, (_, i) => shed(i * 13.7)).filter(
      (f) => f.finish === 'ribbed',
    );
    expect(ribbed.length / 400).toBeGreaterThan(0.6);
    // The long side runs along x: a tone of 0 (or 1), a half turn's fraction.
    for (const f of ribbed) expect(Math.min(f.tone, 1 - f.tone)).toBeLessThan(0.01);
    const boxRoof = (seed: number) =>
      roofFinish({ sub: 'retail', rings: [box(0, 80, 50)], heightM: 8 }, 'flat', 'tile', seed);
    expect(
      Array.from({ length: 400 }, (_, i) => boxRoof(i * 13.7)).filter((f) => f.finish === 'ribbed')
        .length / 400,
    ).toBeGreaterThan(0.4);
    // Mapped material wins; a small shop keeps the region's flat roofs.
    expect(
      roofFinish(
        { sub: 'warehouse', roof: { shape: 'flat', material: 'gravel' } },
        'flat',
        'tile',
        3,
      ).finish,
    ).toBe('gravel');
    expect(
      Array.from({ length: 200 }, (_, i) =>
        roofFinish({ sub: 'retail', rings: [box(0, 10, 10)] }, 'flat', 'tile', i * 13.7),
      ).some((f) => f.finish === 'ribbed'),
    ).toBe(false);
  });

  it('puts rooflights, air handlers and vents on sheds in the model city only, near the centre', () => {
    // The sign textures draw on a canvas: a stand-in that draws nothing (no DOM here).
    const pen = new Proxy({}, { get: () => () => undefined, set: () => true });
    (globalThis as { document?: unknown }).document ??= {
      createElement: () => ({ getContext: () => pen }),
    };
    const count = (model: boolean, focus = { x: 1000, y: 20 }) => {
      const props = rooftopProps(
        sheds,
        () => 0,
        focus,
        5000,
        false,
        model ? { region: 'tile', sun: 1 } : undefined,
      );
      let n = 0;
      props.group.traverse((o) => {
        if ((o as import('three').InstancedMesh).isInstancedMesh)
          n += (o as import('three').InstancedMesh).count;
      });
      props.dispose();
      return n;
    };
    expect(count(true)).toBeGreaterThan(count(false) + 60);
    expect(count(true, { x: 1e5, y: 0 })).toBe(count(false, { x: 1e5, y: 0 }));
  });
});
