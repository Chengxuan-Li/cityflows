import { expect, test } from 'vitest';
import { openBundled } from '../../bench/bundled-cities';
import { compile } from '../../src/network';
import { apronLayout, JetBridgeStates } from '../../src/render/apron';
import { Apron3D } from '../../src/render3d/apron';
import { aircraftStates, createAircraftFleet } from '../../src/sim/aircraft';
import { dockBridges } from '../../src/tiled/layers/aircraft/bridges';
import { FLAG, type AircraftKey } from '../../src/tiled/layers/aircraft/format';

// TASK-586: the replay's jet bridges at Zurich (21 bridged gates). An aircraft parked by the sim at
// the bridged gates (each its reference type, where its neighbours leave room) is matched to its stand from its keyframes alone and docked, as the app's
// `JetBridgeStates` docks it from the live snapshot; the tiled airport layer's apron leaves the
// bridges out and keeps the masts and boards.

test('zurich-airport: the replay docks every bridged gate as the app does', async () => {
  const { city } = await openBundled('zurich-airport');
  const result = compile(city);
  if (!result.ok) throw new Error('zurich-airport does not compile');
  const graph = result.compiled.airside!;
  const { bridges, masts, boards } = apronLayout(city.airport!, graph, city.context);
  expect(bridges).toHaveLength(21);
  const fleet = createAircraftFleet(graph, 1);
  // Each gate's reference aircraft, where the gates' neighbours leave room for it.
  let spawned = 0;
  for (const bridge of bridges) {
    const code = graph.stands[bridge.index]!.maxCode;
    const typeId = code >= 5 ? 'A388' : code === 4 ? 'B77W' : 'A20N';
    if (fleet.spawnParked({ typeId, stand: bridge.stand! }).ok) spawned++;
  }
  expect(spawned).toBeGreaterThanOrEqual(15);
  const poses = fleet.snapshot();
  const live = new JetBridgeStates(bridges);
  live.update(poses, 0);
  const parked = aircraftStates.indexOf('parked');
  const tracks = poses.map((p) => {
    const v = p.visual ?? { ...p, pitch: 0, roll: 0, steering: 0, gear: 1 };
    const key = (t: number): AircraftKey => ({
      t,
      x: v.x,
      y: v.y,
      h: 0,
      heading: v.heading,
      pitch: 0,
      roll: 0,
      steering: 0,
      gear: 1,
      speed: 0,
      state: parked,
      flags: FLAG.gearDown,
    });
    return { id: p.id, type: p.typeId, reg: p.registration, keys: [key(0), key(86_400)] };
  });
  const standPoints = new Map(graph.stands.map((s) => [s.id, s.pos]));
  const { events, figures } = dockBridges(bridges, standPoints, tracks);
  expect(figures.bridgedStays).toBe(spawned);
  expect(live.counts(0).docked).toBe(spawned);
  for (let i = 0; i < bridges.length; i++) {
    if (live.progress(i, 0) === 0) {
      expect(events[i]).toEqual([]);
      continue;
    }
    expect(events[i]).toHaveLength(1);
    const dock = events[i]![0]!.dock!;
    const want = live.poseAt(i, 0);
    expect(dock.cab.x).toBeCloseTo(want.cab.x, 6);
    expect(dock.cab.y).toBeCloseTo(want.cab.y, 6);
  }

  // The airport layer's apron: no bridge parts, the masts and boards as before.
  const apron = new Apron3D(city.airport!, graph, city.context, 0, () => 0, { bridges: false });
  const boxes = apron.group.getObjectByName('apron-boxes') as unknown as { count: number };
  const rounds = apron.group.getObjectByName('apron-rounds') as unknown as { count: number };
  expect(boxes.count).toBe(masts.length + boards.length);
  expect(rounds.count).toBe(masts.length);
  expect(apron.counts().bridges).toBe(0);
}, 120_000);
