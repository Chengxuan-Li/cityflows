import { describe, expect, it } from 'vitest';
import { dockedPose, JetBridgeStates, type JetBridge } from '../../src/render/apron';
import type { AircraftPose } from '../../src/render/types';
import { aircraftTypes } from '../../src/schema/aircraft';
import { aircraftStates } from '../../src/sim/aircraft';
import {
  bridgePoseAt,
  bridgeProgressAt,
  decodeBridges,
  dockBridges,
  encodeBridges,
} from '../../src/tiled/layers/aircraft/bridges';
import { aircraftAt, FLAG, type AircraftKey } from '../../src/tiled/layers/aircraft/format';

// TASK-586: the airport replay's jet bridges: docked from the day's keyframes alone, as the app's
// `JetBridgeStates` docks them from live snapshots; the bridges' file round trip.

const A20N = aircraftTypes.find((t) => t.id === 'A20N')!;
const state = (name: (typeof aircraftStates)[number]) => aircraftStates.indexOf(name);
// A stand facing north (heading -90 degrees: y is south) with its point (the nose) at (0, -20).
const stand = { pos: { x: 0, y: -20 }, heading: -Math.PI / 2 };
const centre = { x: 0, y: -20 + A20N.lengthM / 2 };
const door = dockedPose(stand, A20N);
// A bridge whose rotunda stands 20 m to port of the door, its cab parked 8 m back.
const rotunda = { x: door.cab.x - 20, y: door.cab.y };
const bridge: JetBridge = {
  stand: 'S1',
  index: 0,
  rotunda,
  link: [{ x: rotunda.x - 30, y: rotunda.y }, rotunda],
  segmentM: (20 - 2.2 - 1.7 + 3) / 2.4,
  rest: { cab: { x: door.cab.x - 8, y: door.cab.y }, facing: door.facing, floorM: 3.6 },
};

const key = (t: number, name: (typeof aircraftStates)[number], at = centre): AircraftKey => ({
  t,
  x: at.x,
  y: at.y,
  h: 0,
  heading: stand.heading,
  pitch: 0,
  roll: 0,
  steering: 0,
  gear: 1,
  speed: 0,
  state: state(name),
  flags: FLAG.gearDown,
});
// Taxis in, parks at 100 s, ready at 2,000 s, pushes back at 2,008 s; a second aircraft parks at
// 3,000 s and the day ends with it parked.
const away = { x: 0, y: 200 };
const tracks = [
  {
    id: 1,
    type: 'A20N',
    reg: 'D-AAAA',
    keys: [
      key(0, 'taxi', away),
      key(100, 'parked'),
      key(1999, 'parked'),
      key(2000, 'ready-for-pushback'),
      key(2008, 'pushback'),
      key(2100, 'taxi', away),
    ],
  },
  {
    id: 2,
    type: 'A20N',
    reg: 'D-AAAB',
    keys: [key(2900, 'taxi', away), key(3000, 'parked'), key(86_400, 'parked')],
  },
];

describe('jet bridges docked from the replay', () => {
  const { events, figures } = dockBridges([bridge], new Map([['S1', stand.pos]]), tracks);

  it('dock at parking, retract when ready, before the pushback', () => {
    expect(events[0]!.map((e) => [e.changedS, e.target])).toEqual([
      [100, 1],
      [2000, 0],
      [3000, 1],
    ]);
    expect(figures).toMatchObject({ dockings: 2, bridgesUsed: 1, bridgedStays: 2 });
    const at = (t: number) => bridgePoseAt(bridge, events[0]!, t);
    expect(at(50)).toEqual(bridge.rest);
    expect(at(145).cab.x).toBeCloseTo(door.cab.x, 6);
    expect(at(145).cab.y).toBeCloseTo(door.cab.y, 6);
    expect(at(145).floorM).toBeCloseTo(door.floorM, 6);
    // Halfway out after 22.5 s, and parked again 4 s after ready: before the push at 2,008 s.
    expect(bridgeProgressAt(events[0]!, 122.5)).toBeCloseTo(0.5, 6);
    expect(bridgeProgressAt(events[0]!, 2002)).toBeCloseTo(0.5, 6);
    expect(at(2004)).toEqual(bridge.rest);
  });

  it('match JetBridgeStates run on live snapshots every second', () => {
    const live = new JetBridgeStates([bridge]);
    for (let t = 0; t <= 4000; t++) {
      const poses = tracks.flatMap((track) => {
        const k = aircraftAt(track.keys, t);
        if (!k || (k.state !== state('parked') && k.state !== state('ready-for-pushback')))
          return [];
        const readyS = track.keys.find((q) => q.state === state('ready-for-pushback'))?.t;
        return [
          {
            id: track.id,
            typeId: track.type,
            x: k.x,
            y: k.y,
            heading: k.heading,
            state: aircraftStates[k.state]!,
            stand: 'S1',
            ...(k.state === state('ready-for-pushback') ? { pushbackReadySinceS: readyS } : {}),
          } as AircraftPose,
        ];
      });
      live.update(poses, t);
      const want = live.poseAt(0, t);
      const got = bridgePoseAt(bridge, events[0]!, t);
      expect(got.cab.x).toBeCloseTo(want.cab.x, 6);
      expect(got.cab.y).toBeCloseTo(want.cab.y, 6);
      expect(got.floorM).toBeCloseTo(want.floorM, 6);
    }
  });

  it('leave an aircraft parked under a minute (towed off at once) undocked', () => {
    const short = [
      {
        ...tracks[0]!,
        keys: [
          key(0, 'taxi', away),
          key(100, 'parked'),
          key(101, 'ready-for-pushback'),
          key(108, 'pushback'),
        ],
      },
    ];
    expect(dockBridges([bridge], new Map([['S1', stand.pos]]), short).events[0]).toEqual([]);
  });

  it('match no stand where the nose stands off its point', () => {
    const off = { x: centre.x + 5, y: centre.y };
    const moved = tracks.map((t) => ({ ...t, keys: t.keys.map((k) => ({ ...k, ...off })) }));
    const result = dockBridges([bridge], new Map([['S1', stand.pos]]), moved);
    expect(result.events[0]).toEqual([]);
  });

  it('round-trip through the bridges file to the centimetre', () => {
    const origin = { x: -100, y: 50 };
    const decoded = decodeBridges(encodeBridges(origin, [bridge], events));
    const b = decoded.bridges[0]!;
    expect(b.stand).toBe('S1');
    expect(b.rotunda.x).toBeCloseTo(bridge.rotunda.x, 2);
    expect(b.link).toHaveLength(2);
    expect(b.segmentM).toBeCloseTo(bridge.segmentM, 2);
    expect(b.rest.facing).toBeCloseTo(bridge.rest.facing, 3);
    expect(decoded.events[0]!.map((e) => [e.changedS, e.target, e.from])).toEqual(
      events[0]!.map((e) => [e.changedS, e.target, e.from]),
    );
    for (const t of [0, 120, 500, 2002, 3030, 50_000]) {
      const p = bridgePoseAt(b, decoded.events[0]!, t);
      const q = bridgePoseAt(bridge, events[0]!, t);
      expect(Math.hypot(p.cab.x - q.cab.x, p.cab.y - q.cab.y)).toBeLessThan(0.02);
      expect(Math.abs(p.floorM - q.floorM)).toBeLessThan(0.02);
    }
  });
});
