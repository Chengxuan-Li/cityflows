import { Color } from 'three';
import { describe, expect, it } from 'vitest';
import type { CityGeometry } from '../render/types';
import { buildingUse, colourOfUse, speedColour, speedStops } from '../render/overlays';
import { airportRefs } from './map-icons';
import { Builder, buildingUseMesh, Overlays3D, ribbon, speedMesh } from './overlays';
import type { CompiledCity } from '../network';

const square = (x: number, side: number) => [
  { x, y: 0 },
  { x: x + side, y: 0 },
  { x: x + side, y: side },
  { x, y: side },
];

describe('overlay rules', () => {
  it('colour a road by its speed over the limit, and leave a road without traffic out', () => {
    expect(speedColour(NaN)).toBeNull();
    expect(speedColour(0)).toBe(speedStops[0].colour);
    expect(speedColour(1.2)).toBe(speedStops[2].colour);
    expect(speedColour(speedStops[1].ratio)).toBe(speedStops[1].colour);
    const between = speedColour((speedStops[1].ratio + speedStops[2].ratio) / 2)!;
    expect([speedStops[1].colour, speedStops[2].colour]).not.toContain(between);
  });

  it('group OSM building values into uses', () => {
    expect(buildingUse('apartments')).toBe('residential');
    expect(buildingUse('supermarket')).toBe('retail');
    expect(buildingUse('church')).toBe('religious');
    expect(buildingUse('train_station')).toBe('civic');
    expect(buildingUse('yes')).toBe('other');
    expect(buildingUse(undefined)).toBe('other');
  });
});

describe('overlay meshes', () => {
  it('cover each road surface, transparent until its speed is known', () => {
    const city = {
      roads: [{ surface: square(0, 10) }, { surface: square(20, 10) }],
    } as unknown as CompiledCity;
    const { geometry, ranges } = speedMesh(city, () => 3);
    expect(ranges).toEqual([
      [0, 6],
      [6, 6],
    ]);
    const position = geometry.getAttribute('position');
    expect(position.getY(0)).toBeCloseTo(3.12);
    expect(geometry.getAttribute('color').getW(0)).toBe(0);
  });

  it('colour each building by its use, walls and roof', () => {
    const source = {
      context: {
        features: [
          { kind: 'area', class: 'building', sub: 'church', rings: [square(0, 10)], heightM: 12 },
          { kind: 'area', class: 'water', rings: [square(20, 10)] },
          { kind: 'area', class: 'building', sub: 'yes', rings: [square(40, 10)] },
        ],
      },
    } as unknown as CityGeometry;
    const terrain = { grid: null, groundAt: () => 0 };
    const geometry = buildingUseMesh(source, { terrain } as never);
    // A roof of two triangles and four walls of two each; the water and the untagged building are
    // left to the white model.
    expect(geometry.getAttribute('position').count).toBe(6 + 4 * 6);
    const tint = geometry.getAttribute('color');
    expect(tint.getX(0)).toBeCloseTo(new Color(colourOfUse('religious')).r);
    expect(geometry.getAttribute('position').getY(0)).toBe(12);
  });
});

describe('bus line ribbons', () => {
  it('stay in one piece round a corner, mitred, and follow the surface along long spans', () => {
    const b = new Builder();
    // East 8 m, then north 8 m: two spans of 4 m each way.
    const path = [
      { x: 0, y: 0 },
      { x: 8, y: 0 },
      { x: 8, y: 8 },
    ];
    ribbon(path, 1, (p) => p.x / 10, [1, 0, 0, 1], b);
    const g = b.build().getAttribute('position');
    // Four quads, two triangles each.
    expect(g.count).toBe(4 * 6);
    const key = (k: number) => `${g.getX(k).toFixed(3)},${g.getZ(k).toFixed(3)}`;
    // Each quad starts where the one before ended: no gap at the corner or along the way.
    for (let q = 1; q < 4; q++) {
      expect(key(q * 6)).toBe(key((q - 1) * 6 + 2));
      expect(key(q * 6 + 1)).toBe(key((q - 1) * 6 + 5));
    }
    // The corner's outer point is mitred: sqrt(2) times the half width from the path.
    const corner = [key(2 * 6), key(2 * 6 + 1)].map((k) => k.split(',').map(Number));
    const far = Math.max(...corner.map(([x, z]) => Math.hypot(x! - 8, z!)));
    expect(far).toBeCloseTo(Math.SQRT2);
    // A point halfway along the first span takes the surface's height there.
    expect(g.getY(2)).toBeCloseTo(0.4);
  });
});

describe('Overlays3D', () => {
  it('draws only the overlays that are on, whatever other layers the switches carry', () => {
    const source = {
      context: {
        features: [{ kind: 'area', class: 'building', sub: 'house', rings: [square(0, 10)] }],
      },
    } as unknown as CityGeometry;
    const city = { roads: [], walk: undefined } as unknown as CompiledCity;
    const terrain = { grid: null, groundAt: () => 0 };
    const overlays = new Overlays3D();
    overlays.setCity(city, source, { terrain, roads: [] } as never);
    const layers = { lineOverlay: false, speedOverlay: false, useOverlay: false, roadNames: true };
    overlays.setShown(layers);
    expect(overlays.group.children).toHaveLength(0);
    expect(overlays.setShown({ ...layers, useOverlay: true })).toBe(true);
    expect(overlays.group.children.map((m) => m.name)).toEqual(['useOverlay']);
    expect(overlays.counts.uses).toBeGreaterThan(0);
    overlays.setShown(layers);
    expect(overlays.counts).toEqual({ lines: 0, speeds: 0, uses: 0 });
  });
});

describe('airport refs', () => {
  it('are the runway designators at their thresholds, then the gate and stand refs', () => {
    const end = (designator: string, x: number) => ({
      designator,
      threshold: { pos: { x, y: 0 } },
    });
    const source = {
      airport: {
        runways: { r1: { ref: '09/27', ends: [end('09', 0), end('27', 2000)] } },
        gates: { g1: { ref: 'A12', pos: { x: 10, y: 10 } }, g2: { pos: { x: 0, y: 0 } } },
        stands: { s1: { ref: '101', pos: { x: 20, y: 20 } } },
      },
    } as unknown as CityGeometry;
    const refs = airportRefs(source);
    expect(refs.map((r) => r.text)).toEqual(['09', '27', 'A12', '101']);
    expect(refs.every((r) => r.layer === 'airportOverlay' && r.kind === 'airport')).toBe(true);
    expect(refs[1]!.pos).toEqual({ x: 2000, y: 0 });
  });
});
