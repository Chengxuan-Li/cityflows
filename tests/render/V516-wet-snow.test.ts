import {
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  ShaderLib,
} from 'three';
import { describe, expect, test } from 'vitest';
import {
  currentPreset,
  defaultVisual,
  parseVisual,
  qualityPresets,
  type VisualSettings,
} from '../../src/render/lighting';
import { buildContext, buildingMaterial, groundMaterial } from '../../src/render3d/context';
import { drainCorner, drainMap } from '../../src/render3d/drain-map';
import {
  bankGeometry,
  bankLamps,
  bankPools,
  pileEdges,
  pileGround,
  pileHeight,
  pileShape,
  samplePiles,
} from '../../src/render3d/snow-banks';
import { fairWeather } from '../../src/render3d/effects';
import { buildPools } from '../../src/render3d/lights';
import { fragmentTail } from '../../src/render3d/style-looks';
import { weatherOf } from '../../src/render3d/weather';
import {
  drySurfaces,
  snowDepthM,
  standing,
  stepSurfaces,
  surfaceRules,
  surfaceKinds,
  surfaceTarget,
  surfaceTimes,
  surfaceUniforms,
  weatherKind,
  weatherMaterial,
  type SurfaceState,
} from '../../src/render3d/wet-snow';

// TASK-516: wet and snowy surfaces while rain or snow falls.

/** The surfaces after `seconds` of `weather` from `from`, in steps of a frame at 30 Hz. */
const after = (from: SurfaceState, weather: keyof typeof weatherOf, seconds: number) => {
  let s = from;
  for (let t = 0; t < seconds; t += 1 / 30) s = stepSurfaces(s, weatherOf[weather], 1 / 30);
  return s;
};

/** `source` as the GLSL preprocessor leaves it with CF_WEATHER undefined: the conditionals on
 * CF_WEATHER and CF_DRAWN resolved, every other line as it is, without its indentation. */
function withoutWeather(source: string) {
  const out: string[] = [];
  // Per open conditional: whether it is ours, and whether its lines are kept.
  const stack: { ours: boolean; keep: boolean }[] = [];
  const kept = () => stack.every((s) => s.keep);
  for (const line of source.split('\n')) {
    const t = line.trim();
    const ours = /CF_WEATHER|CF_DRAWN/.test(t);
    if (/^#if/.test(t)) {
      if (ours) {
        // Only CF_WEATHER's own conditionals decide: undefined, they keep their #ifndef side.
        const keep = t.startsWith('#ifndef') && t.includes('CF_WEATHER');
        stack.push({ ours: true, keep: t.includes('CF_WEATHER') ? keep : true });
      } else {
        stack.push({ ours: false, keep: true });
        if (kept()) out.push(line);
      }
    } else if (/^#else/.test(t)) {
      const top = stack.at(-1)!;
      if (top.ours) top.keep = !top.keep;
      else if (kept()) out.push(line);
    } else if (/^#endif/.test(t)) {
      const top = stack.pop()!;
      if (!top.ours && kept()) out.push(line);
    } else if (kept()) out.push(line);
  }
  return out.map((l) => l.trim()).join('\n');
}

const lambertShader = () => ({
  uniforms: {} as Record<string, { value: unknown }>,
  vertexShader: ShaderLib.lambert.vertexShader,
  fragmentShader: ShaderLib.lambert.fragmentShader,
  defines: {},
});

describe('V516 build-up and fade', () => {
  test('clear weather leaves everything dry, exactly', () => {
    const s = after(drySurfaces, 'clear', 120);
    expect(s).toEqual(drySurfaces);
    for (const w of ['clear', 'partlyCloudy', 'overcast', 'fog'] as const)
      expect(surfaceTarget(weatherOf[w])).toEqual(drySurfaces);
  });

  test('rain wets the paving first, then fills the puddles; both fade after, the puddles last', () => {
    const wetS = surfaceTimes.wetS;
    const early = after(drySurfaces, 'rain', wetS / 2);
    expect(early.wet).toBeCloseTo(0.5, 1);
    expect(early.puddles).toBeLessThan(early.wet);
    const wet = after(drySurfaces, 'rain', wetS + 0.1);
    expect(wet.wet).toBe(1);
    expect(wet.puddles).toBeLessThan(1);
    const full = after(drySurfaces, 'rain', surfaceTimes.puddlesS + 0.1);
    expect(full).toEqual({ wet: 1, puddles: 1, snow: 0 });
    // The sky clears: the paving dries before the puddles drain.
    const drying = after(full, 'clear', surfaceTimes.dryS + 0.1);
    expect(drying.wet).toBe(0);
    expect(drying.puddles).toBeGreaterThan(0);
    expect(after(full, 'clear', surfaceTimes.drainS + 0.1)).toEqual(drySurfaces);
  });

  test('snow lies by the weather’s snowCover, melts slower than it falls, and rain melts it', () => {
    expect(weatherOf.snow.snowCover).toBe(1);
    expect(surfaceTarget(weatherOf.snow)).toEqual({ wet: 0, puddles: 0, snow: 1 });
    expect(surfaceTarget({ ...fairWeather, snowCover: 0.4 }).snow).toBe(0.4);
    const lying = after(drySurfaces, 'snow', surfaceTimes.snowS + 0.1);
    expect(lying.snow).toBe(1);
    const thawing = after(lying, 'clear', surfaceTimes.snowS);
    expect(thawing.snow).toBeGreaterThan(0.4);
    // Rain melts it in a third of the time it takes to thaw.
    const raining = after(lying, 'rain', surfaceTimes.meltS / 3 + 0.1);
    expect(raining.snow).toBe(0);
    expect(raining.wet).toBe(1);
  });

  test('a jump of any length settles on the weather’s surfaces', () => {
    expect(stepSurfaces(drySurfaces, weatherOf.rain, Infinity)).toEqual(
      surfaceTarget(weatherOf.rain),
    );
  });
});

/** The share of a field of points where water stands, with the drainage map's `hollow`. */
const standingShare = (hollow: number, fill = 1, pool = surfaceRules.road.pool) => {
  let wet = 0,
    all = 0;
  for (let i = 0; i < 250; i++)
    for (let j = 0; j < 250; j++, all++)
      if (standing(hollow, i * 1.37 - 40, j * 1.41 + 25, fill, pool)) wet++;
  return wet / all;
};

describe('V516 puddles', () => {
  test('water stands along the gutters and in corners, rarely in the open carriageway', () => {
    // The drainage map's hollow: 0 in the open, a half at the kerb, three quarters in a corner.
    const open = standingShare(0),
      kerb = standingShare(0.5),
      corner = standingShare(0.75);
    expect(open).toBeGreaterThan(0.005);
    expect(open).toBeLessThan(0.05);
    expect(kerb).toBeGreaterThan(0.6);
    expect(kerb).toBeLessThan(0.9);
    expect(corner).toBeGreaterThan(0.9);
    // A metre into the carriageway (sigma 1.6 m: a hollow of about 0.27) about a third.
    expect(standingShare(0.27)).toBeGreaterThan(0.2);
    expect(standingShare(0.27)).toBeLessThan(0.5);
  });

  test('the puddles fill with the rain and need flat paving that drains somewhere', () => {
    expect(standingShare(0.5, 0)).toBe(0);
    expect(standingShare(0.5, 0.5)).toBeLessThan(standingShare(0.5, 1));
    expect(standingShare(0.5, 1, 0)).toBe(0);
    for (const kind of ['ground', 'place', 'tree', 'vehicle'] as const)
      expect(surfaceRules[kind].pool).toBe(0);
    expect(surfaceRules.road.drain).toBe('gutter');
    expect(surfaceRules.walk.drain).toBe('wall');
    expect(surfaceRules.building.drain).toBe('roof');
  });

  test('the drainage map keeps its square while the view stays in its middle', () => {
    const first = drainCorner({ x: 10, z: -20 });
    expect(first.x % drainMap.stepM).toBe((-drainMap.sizeM / 2) % drainMap.stepM);
    expect(first.x + drainMap.sizeM / 2).toBe(0);
    expect(drainCorner({ x: 80, z: 60 }, first)).toBe(first);
    const moved = drainCorner({ x: 300, z: -20 }, first);
    expect(moved).not.toBe(first);
    expect(moved.x + drainMap.sizeM / 2).toBe(320);
  });
});

/** A mesh of the triangles `[x, z][][]`, flat at height `y`. */
function flat(triangles: [number, number][][], y = 0) {
  const position: number[] = [];
  for (const t of triangles) for (const [x, z] of t) position.push(x, y, z);
  return new Mesh(
    new BufferGeometry().setAttribute('position', new Float32BufferAttribute(position, 3)),
  );
}
const quad = (x0: number, z0: number, x1: number, z1: number): [number, number][][] => [
  [
    [x0, z0],
    [x1, z0],
    [x1, z1],
  ],
  [
    [x0, z0],
    [x1, z1],
    [x0, z1],
  ],
];

describe('V516 snow', () => {
  test('snow covers evenly and clears off roads and walks', () => {
    for (const kind of ['road', 'marking', 'walk', 'deck'] as const)
      expect(surfaceRules[kind].cleared).toBe(true);
    for (const kind of [
      'ground',
      'place',
      'surroundings',
      'building',
      'tree',
      'vehicle',
      'prop',
    ] as const)
      expect(surfaceRules[kind].cleared).toBe(false);
  });

  test('in the model city the ground, grass, squares, roofs, crowns, shrubs and props take snow', () => {
    // The ground and grass (surroundings), paved squares (place), roofs (building), the crowns:
    // each weathers as itself and is covered, not cleared.
    const covered = ['ground', 'surroundings', 'place', 'building', 'tree'] as const;
    const part = { lambert: true, coloured: false, windowed: false };
    for (const e of covered) {
      expect(weatherKind(e)).toBe(e);
      expect(surfaceRules[e].cleared).toBe(false);
      const tail = fragmentTail('model', { ...part, e });
      expect(tail).toContain('#ifdef CF_WEATHER');
      expect(tail).toMatch(/base = cfwSurface\(base, wp, sw, /);
    }
    // What the model city draws beside its surfaces: the greenery's shrubs, a tram's grass bed,
    // the roofs' props and the street furniture.
    expect(weatherKind('other', 'shrub')).toBe('tree');
    expect(weatherKind('rail', 'grass-bed')).toBe('ground');
    expect(weatherKind('other', 'prop')).toBe('prop');
    expect(weatherKind('furniture')).toBe('prop');
    expect(weatherKind('rail')).toBeUndefined();
    expect(weatherKind('water')).toBeUndefined();
    for (const weather of ['tree', 'prop'] as const)
      expect(fragmentTail('model', { ...part, e: 'other', weather })).toContain(
        '#ifdef CF_WEATHER',
      );
    expect(fragmentTail('model', { ...part, e: 'other' })).not.toContain('CF_WEATHER');
    // Snow lies whole on what faces up: flat ground and roofs, a crown's and a prop's steeper sides.
    for (const kind of surfaceKinds)
      expect(surfaceRules[kind].holds ?? 0.85).toBeLessThanOrEqual(0.85);
    expect(surfaceRules.tree.holds).toBeLessThan(0.6);
  });

  // A road 0 to 7 m across and a walk 7 to 10 m beside it, each 40 m long, the walk in two
  // overlapping pieces as walk links overlap at their joins; a building from 10.7 to 20 m beside
  // the walk's second half, and a crossing road (-10 to 30 m, z 40 to 46) at its end.
  const road = flat([...quad(0, 0, 7, 40), ...quad(-10, 40, 30, 46)]);
  const walk = flat([...quad(7, 0, 10, 22), ...quad(7, 20, 10, 40)], 0.12);
  const building = (x: number, z: number) => x > 10.7 && x < 20 && z > 20 && z < 40;
  const onRoad = (x: number, z: number) =>
    (x > 0 && x < 7 && z > 0 && z < 40) || (x > -10 && x < 30 && z > 40 && z < 46);
  const onWalk = (x: number, z: number) => x > 7 && x < 10 && z > 0 && z < 40;
  // On the carriageway within `m` of a kerb with free ground behind it (the road's far kerb at
  // x 0, the crossing road's at z 40 and 46), and not by the junction, where the road and the walk
  // meet the crossing road, or by a road's open end.
  const spiltOver = (x: number, z: number, m: number) =>
    (x < m && z > 1.5 && z < 38.5) ||
    (x > -8.5 && x < 28.5 && (z > 46 - m || (z < 40 + m && (x < -1.5 || x > 11.5))));
  const pileGrounds = () =>
    pileGround(
      [walk],
      [road],
      (x, z) => !building(x, z),
      () => 0,
    );

  test('snow piles lie on free ground beside the walks and roads, never on them', () => {
    const ground = pileGrounds();
    const edges = pileEdges(ground);
    const piles = samplePiles(ground, edges);
    expect(piles.length).toBeGreaterThan(40);
    for (const p of piles) {
      // Its foot's rim, all round, on free ground: not on the walk or the building, and on the
      // road only where it spills over the kerb, by no more than it says.
      for (let k = 0; k < 16; k++) {
        const a = (k / 16) * Math.PI * 2;
        const u = Math.cos(a) * 0.95,
          v = Math.sin(a) * 0.95;
        const x = p.x + p.along[0] * u * p.rAlong + p.out[0] * v * p.rAcross,
          z = p.z + p.along[1] * u * p.rAlong + p.out[1] * v * p.rAcross;
        expect(onWalk(x, z) || building(x, z), `pile at ${p.x}, ${p.z}`).toBe(false);
        if (onRoad(x, z)) {
          expect(p.spillM, `pile at ${p.x}, ${p.z}`).toBeGreaterThan(0);
          expect(spiltOver(x, z, p.spillM + 0.01), `pile at ${p.x}, ${p.z}`).toBe(true);
        }
      }
      expect(p.spillM).toBeLessThanOrEqual(pileShape.spillM);
      expect(p.h).toBeGreaterThan(0);
      expect(p.h).toBeLessThanOrEqual(pileShape.capM);
      // Along, up and out right-handed, for the mound's winding.
      expect(-p.along[1] * p.out[0] + p.along[0] * p.out[1]).toBeGreaterThan(0.99);
    }
    // None between the road and the walk (the kerb); rows behind the walk and beyond the road's
    // far edge (and past the open end at z 0).
    expect(piles.filter((p) => p.x > 0 && p.x < 10 && p.z > 0 && p.z < 40)).toEqual([]);
    // The road's banks spill over its kerb along the straight, not at the junction or the open
    // end; the walk's never.
    const spilt = piles.filter((p) => p.spillM > 0);
    expect(spilt.filter((p) => p.x < 0 && p.z > 6 && p.z < 32).length).toBeGreaterThan(10);
    expect(
      spilt.filter((p) => (p.x > -2.5 && p.x < 12.5 && p.z > 37 && p.z < 40) || p.z < 2),
    ).toEqual([]);
    expect(spilt.filter((p) => p.x > 10 && p.z < 37)).toEqual([]);
    expect(piles.filter((p) => p.x > 10 && p.z < 18).length).toBeGreaterThan(10);
    expect(piles.filter((p) => p.x < 0 && p.z < 38).length).toBeGreaterThan(20);
    // Before the building, on its narrow strip (0.7 m free), the bank is lower than on open ground.
    const mean = (list: typeof piles) => list.reduce((sum, p) => sum + p.h, 0) / list.length;
    const narrow = piles.filter((p) => p.x > 10 && p.z > 24 && p.z < 36);
    const open = piles.filter((p) => p.x > 10 && p.z > 2 && p.z < 16);
    expect(narrow.length).toBeGreaterThan(5);
    expect(mean(narrow)).toBeLessThan(mean(open) * 0.8);
    // Seeded: the same piles every time.
    expect(samplePiles(ground, edges)).toEqual(piles);
  });

  test('a pile grows with the free ground and the cleared paving, up to a cap', () => {
    expect(pileHeight(0.3, 10)).toBe(0);
    let last = 0;
    for (const free of [0.5, 0.8, 1.2, 1.6, 2.4]) {
      const h = pileHeight(free, 12);
      expect(h).toBeGreaterThan(last);
      last = h;
    }
    expect(pileHeight(2.4, 2)).toBeLessThan(pileHeight(2.4, 10));
    for (const free of [0.5, 1, 2, 2.4, 10])
      for (const cleared of [0, 2, 7, 12, 40])
        expect(pileHeight(free, cleared)).toBeLessThanOrEqual(pileShape.capM);
    // A wide road with a wide verge reaches nearly the cap; a footway's bank stays low.
    expect(pileHeight(2.4, 12)).toBeGreaterThan(0.9);
    expect(pileHeight(3, 12)).toBeGreaterThan(1.05);
    expect(pileHeight(2.4, 2)).toBeLessThan(0.3);
  });

  test('a bank is one smooth surface over its piles, and the lamps light it as the ground', () => {
    const ground = pileGrounds();
    const piles = samplePiles(ground, pileEdges(ground));
    const geometry = bankGeometry(piles, () => 0)!;
    const p = geometry.getAttribute('position'),
      n = geometry.getAttribute('normal'),
      h = geometry.getAttribute('pileH');
    let snow = 0;
    for (let k = 0; k < p.count; k++) {
      const x = p.getX(k),
        z = p.getZ(k),
        lies = h.getX(k);
      expect(lies).toBeLessThanOrEqual(pileShape.capM);
      // Where it shows above the ground (its foot is 3 cm under it): never on the walk or the
      // building; on the road only over the far kerb, along the straight.
      if (lies <= 0.03) continue;
      snow++;
      expect(onWalk(x, z) || building(x, z), `snow at ${x}, ${z}`).toBe(false);
      if (onRoad(x, z)) expect(spiltOver(x, z, pileShape.spillM), `snow at ${x}, ${z}`).toBe(true);
    }
    expect(snow).toBeGreaterThan(500);
    // No seams: along the straight banks (beyond the road's far kerb, behind the walk's first
    // half) the normals of points 0.25 m apart turn by a few degrees at most. Separate mounds
    // turned by up to 18° where they met (their highest, with the same piles), besides the
    // intersection lines between their meshes.
    const at = new Map<string, number>();
    for (let k = 0; k < p.count; k++)
      at.set(
        `${Math.round(p.getX(k) / pileShape.cellM)},${Math.round(p.getZ(k) / pileShape.cellM)}`,
        k,
      );
    let turns = 0,
      worst = 0;
    for (const [key, k] of at) {
      const [i, j] = key.split(',').map(Number) as [number, number];
      const x = i * pileShape.cellM,
        z = j * pileShape.cellM;
      if (!((x < 0 && z > 6 && z < 34) || (x > 10 && z > 3 && z < 17))) continue;
      const next = at.get(`${i},${j + 1}`);
      if (next === undefined) continue;
      const cos = n.getX(k) * n.getX(next) + n.getY(k) * n.getY(next) + n.getZ(k) * n.getZ(next);
      worst = Math.max(worst, (Math.acos(Math.min(1, cos)) * 180) / Math.PI);
      turns++;
    }
    expect(turns).toBeGreaterThan(500);
    expect(worst).toBeLessThan(9);
    // A lamp's pool on the bank as on the ground: its colour, full at its foot, gone at its rim.
    const lamp = { x: -1.5, y: 20, z: 0, radiusM: 4, color: 0xffcc88 };
    const light = bankPools(geometry, bankLamps([lamp], 1.5))!;
    const colour = new Color().setHex(lamp.color);
    for (let k = 0; k < p.count; k++) {
      const d = Math.hypot(p.getX(k) - lamp.x, p.getZ(k) - lamp.y) / (lamp.radiusM * 1.5);
      const s = Math.max(0, 1 - d);
      expect(light[k * 3]).toBeCloseTo(colour.r * s * s * (3 - 2 * s), 5);
    }
    expect(Math.max(...light)).toBeGreaterThan(0.5);
  });

  test('a roof rises with its snow and the walls under a flat one show its lip', () => {
    const context = buildContext([
      {
        kind: 'area',
        class: 'building',
        sub: 'apartments',
        rings: [
          [
            { x: 0, y: 0 },
            { x: 20, y: 0 },
            { x: 20, y: 12 },
            { x: 0, y: 12 },
          ],
        ],
        heightM: 15,
      },
    ]);
    for (const geometry of [context.detailedBuildings, context.buildings]) {
      const lip = geometry.getAttribute('snowLip');
      const position = geometry.getAttribute('position');
      const normal = geometry.getAttribute('normal');
      expect(lip.count).toBe(position.count);
      for (let i = 0; i < lip.count; i++) {
        const v = lip.getX(i);
        if (Math.abs(normal.getY(i)) > 0.5) {
          if (normal.getY(i) > 0) expect(v).toBe(-1);
        } else expect(v).toBe(15 + 1000);
      }
    }
    expect(snowDepthM).toBeGreaterThan(0.2);
    context.buildings.dispose();
    context.detailedBuildings.dispose();
    context.ground.dispose();
  });
});

describe('V516 settings', () => {
  const surfaceWeather = (v: VisualSettings) => v.surfaceWeather;
  test('on from Balanced, off at Low; a quality switch, not the weather', () => {
    expect(surfaceWeather({ ...defaultVisual, ...qualityPresets.low })).toBe(false);
    for (const name of ['balanced', 'high', 'ultra', 'cinematic'] as const)
      expect(surfaceWeather({ ...defaultVisual, ...qualityPresets[name] })).toBe(true);
    expect(currentPreset(defaultVisual)).toBe('balanced');
    expect(currentPreset({ ...defaultVisual, surfaceWeather: false })).toBe('custom');
  });

  test('settings stored before TASK-516 take their preset’s, so Low stays Low', () => {
    const stored = (v: VisualSettings): Partial<VisualSettings> => {
      const rest: Partial<VisualSettings> = { ...v };
      delete rest.surfaceWeather;
      return rest;
    };
    const low = parseVisual(stored({ ...defaultVisual, ...qualityPresets.low }));
    expect(currentPreset(low)).toBe('low');
    expect(low.surfaceWeather).toBe(false);
    const balanced = parseVisual(stored(defaultVisual));
    expect(currentPreset(balanced)).toBe('balanced');
    expect(balanced.surfaceWeather).toBe(true);
  });
});

describe('V516 shaders', () => {
  test('a weathered material draws its old program while CF_WEATHER is off', () => {
    for (const make of [
      () => new MeshLambertMaterial({ color: 0xacb0b3 }),
      () => buildingMaterial(),
      () => groundMaterial(),
    ]) {
      const plain = lambertShader();
      make().onBeforeCompile(plain as never, undefined as never);
      for (const kind of surfaceKinds) {
        const material = make();
        expect(weatherMaterial(material, kind, true)).toBe(true);
        expect(material.defines).toEqual({ CF_WEATHER: '' });
        const shader = lambertShader();
        material.onBeforeCompile(shader as never, undefined as never);
        expect(shader.fragmentShader).not.toBe(plain.fragmentShader);
        expect(shader.fragmentShader).toContain('#define RE_Direct RE_Direct_Wet');
        expect(withoutWeather(shader.fragmentShader)).toBe(withoutWeather(plain.fragmentShader));
        // A building's roof rises under snow (snowLip), in its vertex code: out with CF_WEATHER too.
        if (kind === 'building') expect(shader.vertexShader).toContain('snowLip');
        expect(withoutWeather(shader.vertexShader)).toBe(withoutWeather(plain.vertexShader));
        expect(shader.uniforms.surfWet).toBe(surfaceUniforms.surfWet);
        expect(weatherMaterial(material, kind, false)).toBe(true);
        expect(material.defines).toEqual({});
        expect(weatherMaterial(material, kind, false)).toBe(false);
      }
    }
  });

  test('a clear sky leaves a material as it was, so nothing recompiles', () => {
    const material = new MeshLambertMaterial();
    const [hook, key, version] = [
      material.onBeforeCompile,
      material.customProgramCacheKey(),
      material.version,
    ];
    expect(weatherMaterial(material, 'road', false)).toBe(false);
    expect(material.onBeforeCompile).toBe(hook);
    expect(material.customProgramCacheKey()).toBe(key);
    expect(material.version).toBe(version);
    expect(material.userData.surfaceKind).toBeUndefined();
  });

  test('each kind compiles its own program', () => {
    const keys = surfaceKinds.map((kind) => {
      const material = new MeshLambertMaterial();
      weatherMaterial(material, kind, true);
      return material.customProgramCacheKey();
    });
    expect(new Set(keys).size).toBe(surfaceKinds.length);
    expect(keys).not.toContain(new MeshLambertMaterial().customProgramCacheKey());
  });

  test('the lamp pools draw their reflections only while CF_WEATHER is on', () => {
    const pools = buildPools([{ x: 0, y: 0, z: 0, radiusM: 8, color: 0xffcc88 }]);
    const material = pools.material as MeshBasicMaterial;
    const shader = {
      uniforms: {} as Record<string, { value: unknown }>,
      vertexShader: ShaderLib.basic.vertexShader,
      fragmentShader: ShaderLib.basic.fragmentShader,
    };
    material.onBeforeCompile(shader as never, undefined as never);
    expect(shader.fragmentShader).toContain('cfwSpecular(n, l, v, cfwRoughness())');
    expect(withoutWeather(shader.fragmentShader)).toBe(
      withoutWeather(ShaderLib.basic.fragmentShader),
    );
    expect(shader.uniforms.poolReach).toBe(surfaceUniforms.poolReach);
  });

  test('the drawn styles colour it their own way, but the line style and the water', () => {
    const part = { lambert: true, coloured: false, windowed: false };
    for (const style of ['model', 'diorama', 'lowpoly', 'cartoon'] as const) {
      expect(fragmentTail(style, { ...part, e: 'road' })).toContain('#ifdef CF_WEATHER');
      expect(fragmentTail(style, { ...part, e: 'water' })).not.toContain('CF_WEATHER');
      expect(fragmentTail(style, { ...part, e: 'rail' })).not.toContain('CF_WEATHER');
    }
    expect(fragmentTail('line', { ...part, e: 'road' })).not.toContain('CF_WEATHER');
  });
});
