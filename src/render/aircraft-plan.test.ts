import { describe, expect, it } from 'vitest';
import { aircraftTypes } from '../schema/aircraft';
import { aircraftFamily, aircraftPlan, planHolds } from './aircraft-plan';
import { pickAircraft } from './layers/aircraft';
import type { AircraftPose } from './types';

describe('aircraft plans (TASK-539)', () => {
  it.each(aircraftTypes)('$name stays within its length and span and reaches both', (type) => {
    const points = aircraftPlan(type).flatMap((part) => {
      if ('points' in part) return part.points;
      const { center, rx, ry } = part;
      return [
        { x: center.x - rx, y: center.y - ry },
        { x: center.x + rx, y: center.y + ry },
        ...part.blades.flat(),
      ];
    });
    const xs = points.map((p) => p.x),
      ys = points.map((p) => p.y);
    const eps = 1e-9;
    expect(Math.max(...xs)).toBeLessThanOrEqual(type.lengthM / 2 + eps);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(-type.lengthM / 2 - eps);
    expect(Math.max(...ys)).toBeLessThanOrEqual(type.spanM / 2 + eps);
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(-type.spanM / 2 - eps);
    expect(Math.max(...xs)).toBeCloseTo(type.lengthM / 2, 6);
    expect(Math.min(...xs)).toBeCloseTo(-type.lengthM / 2, 6);
    expect(Math.max(...ys)).toBeCloseTo(type.spanM / 2, 6);
    expect(Math.min(...ys)).toBeCloseTo(-type.spanM / 2, 6);
  });

  it('draws each family with its own parts', () => {
    const count = (id: string, kind: string) =>
      aircraftPlan(aircraftTypes.find((t) => t.id === id)!).filter((p) => p.kind === kind).length;
    const families = Object.fromEntries(aircraftTypes.map((t) => [t.id, aircraftFamily(t)]));
    expect(families).toMatchObject({
      A388: 'quad',
      B748: 'quad',
      B77W: 'widebody',
      A20N: 'narrowbody',
      E190: 'narrowbody',
      CRJ9: 'regional-rear',
      C25C: 'business',
      GLF6: 'business',
      AT76: 'turboprop',
      SF34: 'turboprop',
      EC45: 'helicopter',
    });
    expect(count('A388', 'engine')).toBe(4);
    expect(count('A20N', 'engine')).toBe(2);
    expect(count('AT76', 'propeller')).toBe(2);
    expect(count('EC45', 'rotor')).toBe(2);
    expect(count('EC45', 'wing')).toBe(0);
    // Rear engines hang from pylons, drawn as wing surface beside the fuselage.
    expect(count('CRJ9', 'wing')).toBe(3);
    // The high-wing turboprops' wing is drawn over the fuselage, the low wings' under it.
    const order = (id: string) =>
      aircraftPlan(aircraftTypes.find((t) => t.id === id)!).map((p) => p.kind);
    expect(order('AT76').indexOf('wing')).toBeGreaterThan(order('AT76').indexOf('fuselage'));
    expect(order('SF34').indexOf('wing')).toBeLessThan(order('SF34').indexOf('fuselage'));
    // A T-tail is drawn over the fin; a tailplane on the fuselage under it.
    expect(order('CRJ9').indexOf('tailplane')).toBeGreaterThan(order('CRJ9').indexOf('fin'));
    expect(order('A20N').indexOf('tailplane')).toBeLessThan(order('A20N').indexOf('fuselage'));
  });
});

describe('picking an aircraft by its plan', () => {
  // Heading north (-y), so the aircraft's starboard (+y local) is east (+x on the map).
  const pose = (typeId: string): AircraftPose =>
    ({ id: 7, typeId, x: 100, y: 200, heading: -Math.PI / 2 }) as AircraftPose;
  /** The map point of a local point (forward, starboard). */
  const at = (forward: number, starboard: number) => ({ x: 100 + starboard, y: 200 - forward });

  it.each(['A20N', 'B77W', 'A388', 'CRJ9', 'C25C', 'AT76'])(
    '%s: body, wings and tailplane pick it; between wing tip and tail does not',
    (id) => {
      const type = aircraftTypes.find((t) => t.id === id)!;
      const plan = aircraftPlan(type);
      const polygon = (kind: string) =>
        plan.find((p) => p.kind === kind && 'points' in p) as {
          points: { x: number; y: number }[];
        };
      const centroid = (points: { x: number; y: number }[], side: number) => {
        const half = points.filter((p) => p.y * side > 0);
        return {
          x: half.reduce((s, p) => s + p.x, 0) / half.length,
          y: half.reduce((s, p) => s + p.y, 0) / half.length,
        };
      };
      const pick = (local: { x: number; y: number }) =>
        pickAircraft([pose(id)], at(local.x, local.y), null);
      const hit = { kind: 'aircraft', id: 7 };
      expect(pick({ x: type.lengthM * 0.45, y: 0 })).toEqual(hit);
      expect(pick({ x: -type.lengthM * 0.45, y: 0 })).toEqual(hit);
      for (const side of [1, -1]) {
        expect(pick(centroid(polygon('wing').points, side))).toEqual(hit);
        expect(pick(centroid(polygon('tailplane').points, side))).toEqual(hit);
        // Outboard of the tailplane's tip, level with it, and behind the wing tip.
        const tailTip = Math.max(...polygon('tailplane').points.map((p) => p.y));
        expect(
          pick({ x: -type.lengthM * 0.42, y: side * (tailTip + 0.5 * (type.spanM / 2 - tailTip)) }),
        ).toBeNull();
      }
      expect(pick({ x: 0, y: type.spanM / 2 + 1 })).toBeNull();
      expect(pick({ x: type.lengthM / 2 + 1, y: 0 })).toBeNull();
      // A parked nose stops on its stand's point: a click there picks the aircraft.
      expect(pick({ x: type.lengthM / 2 + 0.2, y: 0 })).not.toBeNull();
    },
  );

  it('picks a helicopter on its body or under its rotor', () => {
    const type = aircraftTypes.find((t) => t.id === 'A139')!;
    expect(planHolds(type, { x: 0, y: 0 })).toBe(true);
    expect(planHolds(type, { x: type.lengthM / 2 - type.spanM / 2, y: type.spanM / 2 - 0.5 })).toBe(
      true,
    );
    expect(planHolds(type, { x: -type.lengthM / 2 + 0.5, y: type.spanM / 2 - 0.5 })).toBe(false);
  });
});
