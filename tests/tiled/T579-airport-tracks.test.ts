import { describe, expect, it } from 'vitest';
import {
  aircraftAt,
  decodeHour,
  encodeHour,
  FLAG,
  KeyframeRecorder,
  keysInHour,
  vehicleAt,
  type AircraftKey,
  type AircraftTrack,
  type VehicleKey,
  type VehicleTrack,
} from '../../src/tiled/layers/aircraft/format';

// TASK-579: the airport's replay files: keyframes from samples, an hour's file round trip, and the
// pose between keyframes.

const key = (t: number, x: number, y: number, more: Partial<AircraftKey> = {}): AircraftKey => ({
  t,
  x,
  y,
  h: 0,
  heading: 0,
  pitch: 0,
  roll: 0,
  steering: 0,
  gear: 1,
  speed: 0,
  state: 4,
  flags: FLAG.engines,
  ...more,
});
const tolerance = {
  positionM: 0.3,
  heightM: 0.3,
  headingRad: 0.01,
  attitudeRad: 0.005,
  gear: 0.02,
  speedMps: 0.5,
};

describe('keyframes', () => {
  it('keep a straight run as its ends and a turn as enough keys to stay within tolerance', () => {
    const recorder = new KeyframeRecorder<AircraftKey>(tolerance);
    const samples: AircraftKey[] = [];
    // 60 s straight east at 10 m/s, then a quarter circle of 50 m radius at the same speed.
    for (let t = 0; t <= 60; t++) samples.push(key(t, 10 * t, 0, { speed: 10 }));
    for (let t = 1; t <= 8; t++) {
      const a = (t * 10) / 50;
      samples.push(
        key(60 + t, 600 + 50 * Math.sin(a), 50 - 50 * Math.cos(a), { heading: a, speed: 10 }),
      );
    }
    for (const s of samples) recorder.add(s);
    const keys = recorder.finish();
    expect(keys[0]).toBe(samples[0]);
    expect(keys.at(-1)).toBe(samples.at(-1));
    // The straight run needs no key between its ends.
    expect(keys.filter((k) => k.t > 0 && k.t < 60)).toEqual([]);
    expect(keys.length).toBeLessThan(samples.length / 3);
    for (const s of samples) {
      const p = aircraftAt(keys, s.t)!;
      expect(Math.hypot(p.x - s.x, p.y - s.y)).toBeLessThanOrEqual(0.3 + 1e-9);
    }
  });

  it('keep the samples either side of a change of state', () => {
    const recorder = new KeyframeRecorder<AircraftKey>(tolerance);
    for (let t = 0; t < 10; t++) recorder.add(key(t, 0, 0, { state: 10 }));
    for (let t = 10; t < 20; t++) recorder.add(key(t, 0, 0, { state: 12 }));
    const keys = recorder.finish();
    expect(keys.map((k) => [k.t, k.state])).toEqual([
      [0, 10],
      [9, 10],
      [10, 12],
      [19, 12],
    ]);
    expect(aircraftAt(keys, 9.5)!.state).toBe(10);
    expect(aircraftAt(keys, 10)!.state).toBe(12);
  });

  it('keep a parked aircraft at least every span, without blending in between', () => {
    const recorder = new KeyframeRecorder<AircraftKey>(tolerance, 600);
    for (let t = 0; t <= 3600; t++) recorder.add(key(t, 5, 5, { state: 10, flags: 0 }));
    const keys = recorder.finish();
    expect(keys.length).toBeGreaterThanOrEqual(6);
    expect(keys.length).toBeLessThanOrEqual(8);
    for (let i = 1; i < keys.length; i++)
      expect(keys[i]!.t - keys[i - 1]!.t).toBeLessThanOrEqual(601);
  });
});

describe('poses between keyframes', () => {
  const keys = [
    key(100, 0, 0, { heading: 3.1, gear: 1, speed: 0 }),
    key(110, 100, 0, { heading: -3.1, gear: 0, speed: 20, state: 9 }),
  ];
  it('blend position, gear and speed, and turn the heading the short way round', () => {
    const p = aircraftAt(keys, 105)!;
    expect(p.x).toBeCloseTo(50);
    expect(p.gear).toBeCloseTo(0.5);
    expect(p.speed).toBeCloseTo(10);
    // From 3.1 to -3.1 the short way passes pi, not zero.
    expect(Math.abs(p.heading)).toBeCloseTo(Math.PI, 5);
    expect(p.state).toBe(4);
  });
  it('are absent before the first keyframe and after the last', () => {
    expect(aircraftAt(keys, 99.9)).toBeNull();
    expect(aircraftAt(keys, 110.1)).toBeNull();
    expect(aircraftAt(keys, 110)!.state).toBe(9);
    expect(vehicleAt([], 5)).toBeNull();
  });
});

describe('an hour file', () => {
  const origin = { x: -9000, y: 8000 };
  const aircraft: AircraftTrack[] = [
    {
      id: 7,
      type: 'A359',
      reg: 'D-AIXA',
      keys: [
        key(3500, -9100.123, 8200.456, { h: 400.37, heading: -2.5, pitch: 0.05, gear: 0 }),
        key(3700, -9000, 8000, { h: 0, heading: 2.9, roll: -0.02, steering: 0.3, speed: 70.12 }),
        key(7300, -8000, 8000, { state: 10, flags: 0 }),
        key(8000, -8000, 8000, { state: 13, flags: FLAG.engines | FLAG.gearDown }),
      ],
    },
    { id: 8, type: 'A20N', reg: 'D-AINA', keys: [key(9000, 0, 0)] },
  ];
  const vehicles: VehicleTrack[] = [
    {
      id: 3,
      kind: 'baggage',
      parent: -1,
      slot: 0,
      keys: [
        { t: 3610, x: -8500, y: 8100, heading: 1, speed: 5, attached: -1 },
        { t: 3620.5, x: -8450, y: 8100, heading: 1.2, speed: 0, attached: 7 },
      ],
    },
  ];

  it('holds the tracks seen in its hour with a keyframe either side', () => {
    expect(keysInHour(aircraft[0]!.keys, 1).map((k) => k.t)).toEqual([3500, 3700, 7300]);
    expect(keysInHour(aircraft[0]!.keys, 0).map((k) => k.t)).toEqual([3500, 3700]);
    expect(keysInHour(aircraft[1]!.keys, 1)).toEqual([]);
    expect(encodeHour(5, origin, aircraft, vehicles)).toBeNull();
  });

  it('decodes to the keyframes within the format quantisation', () => {
    const decoded = decodeHour(encodeHour(1, origin, aircraft, vehicles)!);
    expect(decoded.hour).toBe(1);
    expect(decoded.aircraft.map((a) => [a.id, a.type, a.reg])).toEqual([[7, 'A359', 'D-AIXA']]);
    const want = keysInHour(aircraft[0]!.keys, 1);
    const got = decoded.aircraft[0]!.keys;
    expect(got).toHaveLength(want.length);
    got.forEach((k, i) => {
      const w = want[i]!;
      expect(k.t).toBeCloseTo(w.t, 1);
      expect(k.x).toBeCloseTo(w.x, 1);
      expect(k.y).toBeCloseTo(w.y, 1);
      expect(k.h).toBeCloseTo(w.h, 1);
      expect(
        Math.abs(Math.atan2(Math.sin(k.heading - w.heading), Math.cos(k.heading - w.heading))),
      ).toBeLessThan(2e-4);
      expect(k.pitch).toBeCloseTo(w.pitch, 3);
      expect(k.roll).toBeCloseTo(w.roll, 3);
      expect(k.steering).toBeCloseTo(w.steering, 3);
      expect(Math.abs(k.gear - w.gear)).toBeLessThanOrEqual(1 / 255);
      expect(k.speed).toBeCloseTo(w.speed, 1);
      expect([k.state, k.flags]).toEqual([w.state, w.flags]);
    });
    const v: VehicleKey = decoded.vehicles[0]!.keys[1]!;
    expect(decoded.vehicles[0]!.kind).toBe('baggage');
    expect([v.t, v.x, v.attached]).toEqual([3620.5, -8450, 7]);
  });
});
