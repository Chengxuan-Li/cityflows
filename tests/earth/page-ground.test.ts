import { BufferGeometry, Sphere, type Material, type WebGLRenderer } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { materialFor } from '../../src/earth/build/materials';
import { frameOf, tileAt, type TileMesh } from '../../src/earth/contract';
import { middleOf } from '../../src/earth/page/footprint';
import { boundsAbout, feetOf, footOfVertices, Ground, placeIn } from '../../src/earth/page/ground';
import { hasTerrainAt } from '../../src/earth/page/terrain';

vi.mock('maplibre-gl', () => ({ addProtocol: vi.fn() }));

const mesh = (positions: number[], owner?: number[]): TileMesh => ({
  material: 'walls',
  positions: Float32Array.from(positions),
  normals: new Float32Array(positions.length),
  colours: new Uint8Array(positions.length),
  index: Uint32Array.from({ length: positions.length / 3 }, (_, i) => i),
  ...(owner && { owner: Uint32Array.from(owner) }),
});

describe('where a building is lifted by', () => {
  // A house of 10 by 20 m in two meshes, and a shed.
  const walls = mesh([0, 0, 0, 10, 0, 0, 10, 5, 0, 100, 0, 100, 102, 0, 100, 102, 2, 104], [0, 1]);
  const roof = mesh([0, 5, 0, 10, 5, 20, 5, 8, 10], [0]);
  const feet = feetOf([walls, roof], 2);
  it('is the middle of its outline over all its meshes', () => {
    expect([...feet]).toEqual([5, 10, 101, 102]);
  });
  it('is one place for all its corners, so that no wall bends', () => {
    const of = [...footOfVertices(walls, feet)].map((part) => part / 16);
    expect(of).toEqual([5, 10, 5, 10, 5, 10, 101, 102, 101, 102, 101, 102]);
  });
  it('is a tree corner its own place', () => {
    const tree = mesh([-7.5, 0, 3, -6, 4, 3, -7, 8, 4.25]);
    expect([...footOfVertices(tree, feet)].map((part) => part / 16)).toEqual([
      -7.5, 3, -6, 3, -7, 4.25,
    ]);
  });
  it('fits its numbers over a whole tile at the equator', () => {
    const half = frameOf({ z: 14, x: 8192, y: 8192 }).sideM / 2;
    const [x] = footOfVertices(mesh([half, 0, -half, 0, 0, 0, 0, 0, 0]), feet);
    expect(x! / 16).toBeCloseTo(half, 0);
  });
});

describe('the pictures of the ground', () => {
  const place = { lon: 7.85, lat: 48 };
  const bounds = boundsAbout(place, 2000, 1000);
  it('lie about a place and are as wide as asked, or up to twice that', () => {
    const { x, y } = middleOf(place);
    expect((bounds[0] + bounds[2]) / 2).toBeCloseTo(x / 16384, 6);
    expect((bounds[1] + bounds[3]) / 2).toBeCloseTo(y / 16384, 6);
    const metres = (bounds[2] - bounds[0]) * 40_075_016 * Math.cos((48 * Math.PI) / 180);
    expect(metres).toBeGreaterThanOrEqual(2000);
    expect(metres).toBeLessThan(4000);
  });
  it('move by whole points', () => {
    const step = (bounds[2] - bounds[0]) / 1000;
    const moved = boundsAbout({ lon: 7.8613, lat: 48.0112 }, 2000, 1000);
    for (const i of [0, 1]) {
      const points = Math.abs(moved[i]! - bounds[i]!) / step;
      expect(points).toBeGreaterThan(10);
      expect(points).toBeCloseTo(Math.round(points), 3);
    }
  });
  it('have a place of the scene at its part of the picture', () => {
    const origin = tileAt(place.lon, place.lat);
    const at = placeIn(origin, bounds);
    // The middle of the picture is the place; the scene's origin is the middle of its tile.
    const { sideM } = frameOf(origin);
    const { x, y } = middleOf(place);
    const east = (x - origin.x - 0.5) * sideM;
    const south = (y - origin.y - 0.5) * sideM;
    expect((east - at.x) * at.z).toBeCloseTo(0.5, 2);
    expect((south - at.y) * at.z).toBeCloseTo(0.5, 2);
  });
  it('lie by a scene on the other side of the date line', () => {
    const at = placeIn(tileAt(-179.99, 0), boundsAbout({ lon: 179.99, lat: 0 }, 2000, 1000));
    expect(Math.abs(at.x)).toBeLessThan(5000);
  });
});

describe('what stands on the ground', () => {
  const slope = (lngLat: unknown) => (lngLat as { lng: number }).lng * 1000;
  const ground = () =>
    new Ground({
      getCenter: () => ({ lng: 0, lat: 0 }) as never,
      getZoom: () => 16,
      getCanvas: () => ({ clientWidth: 1600, clientHeight: 900 }) as HTMLCanvasElement,
      queryTerrainElevation: slope,
    });
  it('is held by its sphere wherever its ground may be, also while it rises', () => {
    const it_ = ground();
    const range = it_.rangeOf({ z: 14, x: 8192, y: 8192 });
    expect(range.least).toBeLessThanOrEqual(0);
    expect(range.most).toBeGreaterThanOrEqual((360 / 16384) * 1000);
    const sphere = new BufferGeometry().boundingSphere ?? new Sphere();
    it_.lift(sphere, 100, 0.5, range);
    expect(sphere.center.y * 0.5).toBeCloseTo((range.least + range.most) / 2);
    expect(sphere.radius).toBeCloseTo(100 + (range.most - range.least) / 2);
  });
  it('asks the map again when its ground has changed', () => {
    const it_ = ground();
    const tile = { z: 14, x: 8192, y: 8192 };
    const range = it_.rangeOf(tile);
    expect(it_.rangeOf(tile)).toBe(range);
    it_.changed();
    expect(it_.rangeOf(tile)).not.toBe(range);
    expect(it_.version).toBe(1);
  });
  it('is lifted in the shader of every material, once, and in none without terrain', () => {
    const it_ = ground();
    const shaderOf = (material: Material) => {
      const shader = {
        uniforms: {},
        vertexShader: '#include <color_vertex>\n#include <begin_vertex>\n#include <project_vertex>',
        fragmentShader: '#include <color_fragment>\n#include <alphamap_fragment>',
      };
      material.onBeforeCompile(shader as never, undefined as unknown as WebGLRenderer);
      return shader;
    };
    for (const name of ['facades', 'walls', 'glass', 'trees']) {
      expect(shaderOf(materialFor(name)).vertexShader).not.toContain('groundAt');
      it_.stand(materialFor(name), 'building', name);
      it_.stand(materialFor(name), 'building', name);
      const { vertexShader, uniforms } = shaderOf(materialFor(name));
      expect(vertexShader.split('float groundAt(')).toHaveLength(2);
      expect(vertexShader.split('attribute vec2 foot')).toHaveLength(2);
      expect(uniforms).toHaveProperty('groundNear');
    }
  });
});

it('has terrain from a zoom on, and keeps it a little longer on the way out', () => {
  expect(hasTerrainAt(8.9, false)).toBe(false);
  expect(hasTerrainAt(9, false)).toBe(true);
  expect(hasTerrainAt(8.9, true)).toBe(true);
  expect(hasTerrainAt(8.5, true)).toBe(false);
});
