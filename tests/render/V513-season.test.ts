import { describe, expect, test } from 'vitest';
import {
  Color,
  Group,
  InstancedMesh,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  PlaneGeometry,
  Raycaster,
  Vector3,
} from 'three';
import {
  currentPreset,
  defaultVisual,
  foliageSeason,
  parseVisual,
  phenologyDays,
  phenologyLatitude,
  phenologySeason,
  qualityPresets,
  sceneLight,
  sunAt,
  type Season,
  type TreeKit,
  type VisualSettings,
} from '../../src/render/lighting';
import type { Tree } from '../../src/render/vegetation';
import { buildTerrainGround, groundMaterial } from '../../src/render3d/context';
import { setSnow, snowUniforms, snowy } from '../../src/render3d/snow';
import { createTerrain, groundMesh } from '../../src/render3d/terrain';
import {
  blossomShare,
  buildVegetation,
  mapLook,
  type TreeLook,
} from '../../src/render3d/vegetation';
import { weatherOf } from '../../src/render3d/weather';

// TASK-513: the season in the 3D view: the sun by date and place, the trees by the place's
// phenology, and the snow cover tied to the weather.
const munich = { lat: 48.137, lon: 11.575 },
  boston = { lat: 42.36, lon: -71.06 },
  sydney = { lat: -33.87, lon: 151.2 };

describe('V513 the sun follows the date and the place', () => {
  const fixed = (date: string, time = '12:00'): VisualSettings => ({
    ...defaultVisual,
    mode: 'fixed',
    date,
    time,
  });
  test('Munich at noon: low in winter, high in summer, to the south', () => {
    // Solar noon is about 12:20 CET in December, 13:20 CEST in June.
    const winter = sunAt(fixed('2026-12-21', '12:20'), 0, munich);
    const summer = sunAt(fixed('2026-06-21', '13:20'), 0, munich);
    // 90° − latitude ∓ the obliquity (23.44°), plus the upper limb's 0.833°.
    expect(winter.elevation).toBeCloseTo(90 - 48.137 - 23.44 + 0.833, 0);
    expect(summer.elevation).toBeCloseTo(90 - 48.137 + 23.44 + 0.833, 0);
    for (const sun of [winter, summer]) expect(Math.abs(sun.azimuth - 180)).toBeLessThan(3);
    // The 3D sun's vector points there (x east, y up, z south), so a 10 m post's noon shadow is
    // about 30 m long in winter and 5 m in summer.
    const shadow = (date: string, time: string) => {
      const [, y, z] = sceneLight(fixed(date, time), 0, undefined, munich).sun;
      expect(z).toBeGreaterThan(0);
      return (10 * Math.sqrt(1 - y * y)) / y;
    };
    expect(shadow('2026-12-21', '12:20')).toBeGreaterThan(28);
    expect(shadow('2026-06-21', '13:20')).toBeLessThan(5.5);
  });

  test('days are shorter in winter; the noon sun is to the north in the south', () => {
    const daylight = (date: string, place: typeof munich) => {
      let minutes = 0;
      for (let m = 0; m < 1440; m++)
        if (sunAt({ ...defaultVisual, mode: 'clock', date }, m * 60, place).elevation > 0)
          minutes++;
      return minutes / 60;
    };
    // NOAA's calculator: Munich 8 h 22 min on 21 December, 16 h 01 min on 21 June.
    expect(daylight('2026-12-21', munich)).toBeCloseTo(8.37, 0);
    expect(daylight('2026-06-21', munich)).toBeCloseTo(16.02, 0);
    expect(daylight('2026-06-21', sydney)).toBeCloseTo(9.9, 0);
    const noon = sunAt(fixed('2026-06-21', '11:58'), 0, sydney);
    expect(Math.min(noon.azimuth, 360 - noon.azimuth)).toBeLessThan(3);
  });
});

describe('V513 phenology by latitude', () => {
  const on = (date: string, place: { lat: number; lon: number }) =>
    foliageSeason({ ...defaultVisual, date }, place);

  test('the clock at 51°N: DWD lead phases', () => {
    const at = { lat: 51, lon: 10 };
    const day = (date: string) => phenologySeason(date, at);
    expect(phenologyDays).toEqual({ spring: 84, summer: 147, autumn: 290, winter: 309 });
    expect(day('2026-03-24')).toBe('winter');
    expect(day('2026-03-25')).toBe('spring');
    expect(day('2026-05-27')).toBe('summer');
    expect(day('2026-10-17')).toBe('autumn');
    expect(day('2026-11-05')).toBe('winter');
  });

  test('Munich and Boston on the same date can differ', () => {
    // Boston follows the clock 10° further north (its continental climate), Munich 3° south of it.
    expect(phenologyLatitude(boston)).toBeCloseTo(52.36, 2);
    expect(phenologyLatitude(munich)).toBeCloseTo(48.137, 3);
    const pairs: [string, Season, Season][] = [
      ['2026-03-20', 'spring', 'winter'],
      ['2026-10-20', 'summer', 'autumn'],
      ['2026-11-05', 'autumn', 'winter'],
      ['2026-07-01', 'summer', 'summer'],
      ['2026-01-15', 'winter', 'winter'],
    ];
    for (const [date, m, b] of pairs) {
      expect(on(date, munich), `Munich ${date}`).toBe(m);
      expect(on(date, boston), `Boston ${date}`).toBe(b);
    }
  });

  test('further poleward spring comes later and autumn earlier; the south is half a year on', () => {
    const helsinki = { lat: 60.17, lon: 24.94 };
    expect(on('2026-04-15', munich)).toBe('spring');
    expect(on('2026-04-15', helsinki)).toBe('winter');
    expect(on('2026-09-20', helsinki)).toBe('autumn');
    expect(on('2026-09-20', munich)).toBe('summer');
    expect(on('2026-07-01', sydney)).toBe('winter');
    expect(on('2026-01-15', sydney)).toBe('summer');
    // The tropics and dry belts keep their leaves.
    expect(on('2026-01-15', { lat: 1.29, lon: 103.85 })).toBe('summer');
  });

  test('without seasonal trees the season is TASK-341’s calendar month; the default date stays spring', () => {
    const calendar = { ...defaultVisual, seasonalTrees: false };
    expect(foliageSeason({ ...calendar, date: '2026-11-20' }, munich)).toBe('autumn');
    expect(foliageSeason({ ...defaultVisual, date: '2026-11-20' }, munich)).toBe('winter');
    expect(foliageSeason(defaultVisual, munich)).toBe('spring');
    expect(foliageSeason(calendar, munich)).toBe('spring');
  });
});

describe('V513 seasonal trees', () => {
  const kits = (season: Season, seasonal = true): TreeLook => ({
    ...mapLook,
    season,
    seasonal,
  });
  const trees: Tree[] = Array.from({ length: 400 }, (_, i) => ({
    pos: { x: (i % 20) * 9.3, y: Math.floor(i / 20) * 8.7 },
    heightM: 10,
    crownM: 5,
    leafType: i % 5 === 0 ? 'needleleaved' : 'broadleaved',
    source: 'osm',
  }));
  /** The near (kit) meshes by kit, in buildVegetation's order. */
  const meshes = (look: TreeLook) => {
    const built = buildVegetation(trees, () => 0, look);
    const near = built.natural.children[0]!.children as InstancedMesh[];
    const used = (['round', 'cone'] as TreeKit[]).filter((kit) => built.counts[kit] > 0);
    return Object.fromEntries(near.map((mesh, i) => [used[i]!, mesh])) as Record<
      string,
      InstancedMesh
    >;
  };
  const colours = (mesh: InstancedMesh) =>
    Array.from({ length: mesh.count }, (_, i) => {
      const c = new Color();
      mesh.getColorAt(i, c);
      return c.getHexString();
    });

  test('deciduous broadleaves are bare in winter; conifers keep their crowns', () => {
    const summer = meshes(kits('summer')),
      winter = meshes(kits('winter'));
    const triangles = (mesh: InstancedMesh) => mesh.geometry.index!.count / 3;
    expect(triangles(winter.round!)).not.toBe(triangles(summer.round!));
    // Branches reach the crown's envelope but leave it open: no vertex at the crown's sides
    // below its middle, where the leafed sphere is widest.
    const pos = winter.round!.geometry.getAttribute('position');
    let wide = 0;
    for (let i = 0; i < pos.count; i++)
      if (Math.hypot(pos.getX(i), pos.getZ(i)) > 0.9 && pos.getY(i) < 0.6) wide++;
    expect(wide).toBe(0);
    expect(triangles(winter.cone!)).toBe(triangles(summer.cone!));
    expect(colours(winter.cone!)).toEqual(colours(summer.cone!));
    // TASK-341's look is unchanged without the seasonal trees.
    const before = meshes(kits('winter', false));
    expect(triangles(before.round!)).toBe(triangles(summer.round!));
  });

  test('autumn colours vary per tree by a hash of its position', () => {
    const autumn = colours(meshes(kits('autumn')).round!);
    const hues = new Set(autumn);
    expect(hues.size).toBe(4);
    // Neighbours differ, and the same tree keeps its tone in a rebuild.
    expect(
      autumn.slice(0, 20).filter((c, i, all) => i > 0 && c !== all[i - 1]).length,
    ).toBeGreaterThan(8);
    expect(colours(meshes(kits('autumn')).round!)).toEqual(autumn);
    // Warm: red over green over blue in each, but one late yellow-green.
    const warm = [...hues].filter((hex) => {
      const c = new Color(`#${hex}`);
      return c.r > c.g && c.g > c.b;
    });
    expect(warm.length).toBe(3);
  });

  test('spring: about one round or spreading broadleaf in eight in blossom', () => {
    const spring = colours(meshes(kits('spring')).round!);
    const blossom = spring.filter((hex) => {
      const c = new Color(`#${hex}`);
      return c.r > 0.85 && c.r >= c.g;
    });
    expect(blossom.length / spring.length).toBeGreaterThan(blossomShare * 0.5);
    expect(blossom.length / spring.length).toBeLessThan(blossomShare * 1.6);
    // Woods and scrub do not blossom: their broadleaves flower inconspicuously.
    const wood = buildVegetation(
      trees.map((tree) => ({ ...tree, source: 'wood' as const })),
      () => 0,
      kits('spring'),
    );
    const woodRound = (wood.natural.children[0]!.children as InstancedMesh[])[0]!;
    expect(colours(woodRound).filter((hex) => new Color(`#${hex}`).r > 0.85)).toEqual([]);
  });
});

describe('V513 snow cover', () => {
  test('the snow preset lies 1; the term compiles in only while snow shows', () => {
    expect(weatherOf.snow.snowCover).toBe(1);
    const road = snowy(new MeshLambertMaterial(), 0.2),
      ground = snowy(new MeshLambertMaterial(), 1);
    const plain = new MeshLambertMaterial();
    const root = new Group().add(
      new Mesh(new PlaneGeometry(), road),
      new Mesh(new PlaneGeometry(), ground),
      new Mesh(new PlaneGeometry(), plain),
    );
    expect(setSnow(root, false)).toBe(false);
    expect(road.defines).toEqual({});
    const version = road.version;
    expect(setSnow(root, true)).toBe(true);
    expect(road.defines).toEqual({ CF_SNOW: '' });
    expect(road.version).toBe(version + 1);
    expect(plain.defines).toBeUndefined();
    expect(setSnow(root, true)).toBe(false);
    // Each material's own share, the weather's cover shared.
    const shader = {
      uniforms: {},
      fragmentShader: '#include <normal_fragment_maps>',
      vertexShader: '',
    };
    road.onBeforeCompile(shader as never, undefined as never);
    expect(shader.uniforms).toMatchObject({ snowLies: { value: 0.2 } });
    expect((shader.uniforms as Record<string, unknown>).snowCover).toBe(snowUniforms.snowCover);
    // EN 1991-1-3's shape coefficient: whole up to 30°, none from 60°.
    expect(shader.uniforms).toMatchObject({ snowSteep: { value: 60 } });
    expect(shader.fragmentShader).toContain('clamp((snowSteep - snowPitch) / 30.0, 0.0, 1.0)');
    expect(setSnow(root, false)).toBe(true);
    expect(road.defines).toEqual({});
  });

  test('wrapped materials keep their own program keys', () => {
    const a = new MeshLambertMaterial(),
      b = new MeshLambertMaterial();
    b.onBeforeCompile = (shader) => {
      shader.fragmentShader = `// b\n${shader.fragmentShader}`;
    };
    snowy(a, 1);
    snowy(b, 1);
    expect(a.customProgramCacheKey()).not.toBe(b.customProgramCacheKey());
  });
});

describe('V513 presets', () => {
  test('Low keeps TASK-341’s trees and no snow; Balanced and above turn both on', () => {
    expect(qualityPresets.low).toMatchObject({ seasonalTrees: false, snowCover: false });
    for (const preset of ['balanced', 'high', 'ultra', 'cinematic'] as const)
      expect(qualityPresets[preset]).toMatchObject({ seasonalTrees: true, snowCover: true });
    // Low stored before TASK-513 stays Low.
    const { seasonalTrees, snowCover, ...stored } = { ...defaultVisual, ...qualityPresets.low };
    void [seasonalTrees, snowCover];
    expect(currentPreset(parseVisual(stored))).toBe('low');
    expect(parseVisual({ ...stored, snowCover: true }).snowCover).toBe(true);
  });
});

describe('V513 no snow on open water', () => {
  test('context water carries the snow-free surface index, flat and on terrain', () => {
    expect(groundMaterial().defines?.CF_SNOW_HERE).toBe('step(vSurfaceIndex, 4.5)');
    const ring = (x: number, y: number, w: number, h: number) => [
      { x, y },
      { x: x + w, y },
      { x: x + w, y: y + h },
      { x, y: y + h },
    ];
    const terrain = createTerrain({
      source: 'Test elevations',
      originM: { x: 0, y: 0 },
      cellM: 10,
      cols: 2,
      rows: 2,
      baseM: 100,
      heights: Buffer.from([0, 0, 100, 0, 200, 0, 44, 1]).toString('base64'),
    });
    const ground = groundMesh(terrain, { minX: 0, minY: 0, maxX: 10, maxY: 10 });
    const result = buildTerrainGround(ground, [
      { kind: 'area', class: 'green', rings: [ring(0, 0, 5, 10)] },
      { kind: 'area', class: 'water', rings: [ring(5, 0, 5, 10)] },
    ]);
    const mesh = new Mesh(result.opaque, new MeshBasicMaterial());
    const surfaceAt = (x: number, y: number) => {
      const hit = new Raycaster(new Vector3(x, 500, y), new Vector3(0, -1, 0)).intersectObject(
        mesh,
      )[0]!;
      return result.opaque.getAttribute('surfaceIndex').getX(hit.face!.a);
    };
    expect(surfaceAt(2, 5)).toBe(0);
    expect(surfaceAt(8, 5)).toBe(5);
  });
});
