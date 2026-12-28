import { BufferAttribute, BufferGeometry } from 'three';
import { describe, expect, test } from 'vitest';
import { syntheticAirport } from '../../src/fixtures/synthetic-airport';
import {
  airfieldColors,
  airfieldLightColors,
  placeAirfieldLights,
} from '../../src/render/airfield-lights';
import { lightSlots, stateOf } from '../../src/tiled/layers/airfield/build';
import { slotAt, taxiwaysOf, LIGHT_KINDS } from '../../src/tiled/layers/airfield/tile';
import {
  airfieldView,
  designatorGlyphs,
  runwayGeometry,
  taxiwayGeometry,
  tintsOf,
} from '../../src/tiled/layers/airfield/view';
import { liftOntoGround } from '../../src/tiled/layers/transit/prepare';
import { layerViews } from '../../src/tiled/layers/views';
import { EVERY_LEVEL, EVERY_LEVEL_GROUP } from '../../src/tiled/extensions';
import { archiveGroup } from '../../src/tiled/pack-open';
import { setup } from '../sim/fixtures';

// TASK-589: the airfield layer, drawn at every level: its archive opens with the coarse levels,
// its lights' colours follow the runways in use through the day, its ribbons carry the paint's
// inputs, and the airport layer's paint stands on the terrain.

const H = 3600;

/** Whether every triangle of `g` faces up (counter-clockwise seen from above: drawn front side). */
function facesUp(g: BufferGeometry) {
  const p = g.getAttribute('position'),
    index = g.index!;
  for (let i = 0; i < index.count; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => index.getX(i + k));
    const ux = p.getX(b!) - p.getX(a!),
      uz = p.getZ(b!) - p.getZ(a!),
      vx = p.getX(c!) - p.getX(a!),
      vz = p.getZ(c!) - p.getZ(a!);
    // y of u x v.
    if (uz * vx - ux * vz <= 0) return false;
  }
  return true;
}

describe('the airfield layer reaches every level', () => {
  test('its archive opens with the coarse levels; the others as before', () => {
    // TASK-709: the set the packer and the page pass to the shared core (extensions.ts).
    expect(archiveGroup('airfield', 'ground', EVERY_LEVEL_GROUP)).toBe('coarse');
    expect(archiveGroup('coarse', undefined, EVERY_LEVEL_GROUP)).toBe('coarse');
    expect(archiveGroup('airport', 'ground', EVERY_LEVEL_GROUP)).toBe('detail');
    expect(archiveGroup('rail-near', 'near', EVERY_LEVEL_GROUP)).toBe('near');
  });
  test('its view is wanted at every level and is one of the views', () => {
    expect(airfieldView.everyLevel).toBe(true);
    expect(airfieldView.grid).toBe('ground');
    expect(layerViews).toContain(airfieldView);
    expect(layerViews.filter((v) => v.everyLevel)).toEqual([airfieldView]);
    // The packer's and the page's set names the views drawn at every level.
    expect(EVERY_LEVEL).toEqual(layerViews.filter((v) => v.everyLevel).map((v) => v.name));
  });
});

describe('the lights follow the runways in use through the day', () => {
  // Runway 09/27 along y = 0 from x = 0 to 2,800 m.
  const compiled = setup(syntheticAirport(1));
  const graph = compiled.airside!;
  const lights = placeAirfieldLights(graph);
  const runwayLit = (state: ReturnType<typeof stateOf>) =>
    airfieldLightColors(graph, lights, state, new Map()).filter(
      (c, i) => c && lights[i]!.runway >= 0 && lights[i]!.kind !== 'stop-bar',
    ).length;

  test('an airport with its own table: its configurations, closed in its curfew', () => {
    const own = {
      ...graph,
      runwayOperations: {
        configurations: [
          { id: 'west', arrivalEnds: ['27'], departureEnds: ['27'] },
          { id: 'east', arrivalEnds: ['09'], departureEnds: ['09'] },
        ],
        concepts: [
          { startS: 5 * H, endS: 23 * H, configurationId: 'west' },
          { startS: 23 * H, endS: 5 * H, configurationId: null },
        ],
      },
    };
    const { slots, timeline } = lightSlots(own);
    expect(slots.map((s) => s.id)).toEqual(['west', 'closed']);
    expect(timeline).toEqual([
      [0, 1],
      [5 * H, 0],
      [23 * H, 1],
    ]);
    expect(slotAt(timeline, 4 * H)).toBe(1);
    expect(slotAt(timeline, 12 * H)).toBe(0);
    expect(slotAt(timeline, 22.5 * H)).toBe(0);
    expect(slotAt(timeline, 23.5 * H)).toBe(1);
    expect(slotAt(timeline, 28 * H)).toBe(1);
    expect(slotAt(timeline, 30 * H)).toBe(0);
    // West: arrivals and departures on 27, end 1 of runway 0.
    const west = stateOf(own, slots[0]!.configuration);
    expect(west.arrivalEnds).toEqual([1]);
    expect(west.departureEnds).toEqual([1]);
    expect(stateOf(own, null).arrivalEnds).toEqual([-1]);
    expect(runwayLit(west)).toBeGreaterThan(50);
    expect(runwayLit(stateOf(own, null))).toBe(0);
  });

  test('an airport without one: the configuration the prevailing wind (240 degrees) picks', () => {
    const { slots, timeline } = lightSlots({
      ...graph,
      icao: undefined,
      runwayOperations: undefined,
    });
    expect(slots.map((s) => s.id)).toEqual(['27', 'closed']);
    expect(timeline).toEqual([[0, 0]]);
    // The threshold lights are green at 27's end, the end lights red at 09's.
    const colours = airfieldLightColors(
      graph,
      lights,
      stateOf(graph, slots[0]!.configuration),
      new Map(),
    );
    const at = (kind: string) =>
      lights.flatMap((l, i) => (l.kind === kind && colours[i] ? [l] : []));
    expect(at('threshold').every((l) => l.end === 1)).toBe(true);
    expect(at('threshold').length).toBeGreaterThan(0);
    expect(
      colours
        .filter((c, i) => lights[i]!.kind === 'threshold' && c)
        .every((c) => c === airfieldColors.green),
    ).toBe(true);
  });

  test('a tile keeps a colour a slot; the page takes the slot in use, linear', () => {
    // Two lights, two slots: white then off; green then green.
    const t = Uint8Array.from([255, 244, 220, 0, 0, 0, 43, 255, 122, 43, 255, 122]);
    const out = tintsOf(t, 2, 1, new Float32Array(6));
    expect([...out.slice(0, 3)]).toEqual([0, 0, 0]);
    expect(out[4]).toBeCloseTo(1, 5);
    expect(out[3]).toBeCloseTo(0.0242, 3);
    expect(tintsOf(t, 2, 0, new Float32Array(6))[0]).toBeCloseTo(1, 5);
    expect(LIGHT_KINDS).toContain('runway-edge');
  });
});

describe('the ribbons carry the paint', () => {
  test('designators as glyphs: two digits and the letter', () => {
    expect(designatorGlyphs('07C')).toEqual([0, 7, 11]);
    expect(designatorGlyphs('25L')).toEqual([2, 5, 10]);
    expect(designatorGlyphs('18')).toEqual([1, 8, -1]);
    expect(designatorGlyphs('7R')).toEqual([0, 7, 12]);
    expect(designatorGlyphs('H01')).toEqual([-1, -1, -1]);
  });

  test("a runway's ribbon: its stations along, its offset right of the way to ends[1]", () => {
    const g = runwayGeometry([
      {
        ref: '09/27',
        widthM: 60,
        points: [0, 100, 0, 1000, 101, 0, 2000, 102, 0],
        ends: [
          { designator: '09', thresholdM: 100 },
          { designator: '27', thresholdM: 1900 },
        ],
      },
    ])!;
    const p = g.getAttribute('position'),
      st = g.getAttribute('rwSt'),
      a = g.getAttribute('rwA');
    expect(p.count).toBe(6);
    expect(g.index!.count).toBe(12);
    // Eastward, the right is south (+z).
    expect([p.getX(1), p.getY(1), p.getZ(1)]).toEqual([0, 100, 30]);
    expect([st.getX(1), st.getY(1)]).toEqual([0, 30]);
    expect([p.getZ(0), st.getY(0)]).toEqual([-30, -30]);
    expect(st.getX(4)).toBeCloseTo(2000, 6);
    expect([a.getX(0), a.getY(0), a.getZ(0), a.getW(0)]).toEqual([60, 100, 1900, 2000]);
    expect([...g.getAttribute('rwG1').array.slice(0, 3)]).toEqual([2, 7, -1]);
    expect(facesUp(g)).toBe(true);
  });

  test("taxiways: a quad a segment, half the width past each end; a tile's sets read back", () => {
    const points = Float32Array.from([0, 0, 0, 100, 0, 0, 100, 0, 100, 500, 0, 500, 600, 0, 500]);
    const taxiways = taxiwaysOf({ first: [0, 3], w: [20, 30] }, points);
    expect(taxiways.map((t) => [t.widthM, t.points.length])).toEqual([
      [20, 9],
      [30, 6],
    ]);
    const g = taxiwayGeometry(taxiways)!;
    expect(g.getAttribute('position').count).toBe(12);
    expect(g.getAttribute('position').getX(0)).toBe(-10);
    expect(facesUp(g)).toBe(true);
  });
});

test("the airport layer's paint stands on the terrain, as its paving", () => {
  const g = new BufferGeometry();
  g.setAttribute(
    'position',
    new BufferAttribute(Float32Array.from([0, -0.002, 0, 100, -0.002, 50]), 3),
  );
  const heights = {
    terrain: { surfaceAt: (x: number, y: number) => 100 + x * 0.01 + y * 0.02 },
  } as unknown as Parameters<typeof liftOntoGround>[1];
  liftOntoGround(g, heights);
  const p = g.getAttribute('position');
  expect(p.getY(0)).toBeCloseTo(99.998, 4);
  expect(p.getY(1)).toBeCloseTo(101.998, 4);
});
