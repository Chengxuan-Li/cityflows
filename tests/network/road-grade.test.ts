import { expect, test } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { compile } from '../../src/network';
import {
  gradeProfiles,
  laneHeightAt,
  profileHeightAt,
  roadStation,
} from '../../src/network/heights';
import { cityGrades } from '../../src/render/grades';
import { cityHeights, heightAt, waterUnder } from '../../src/render3d/heights';
import { pickLane3D } from '../../src/render3d/picking';
import { walkHeight } from '../../src/render3d/walk';
import { soffitM } from '../../src/network/navigation';
import { allocateId, type City, type ContextFeature, type TripRequest } from '../../src/schema';
import { createEngine } from '../../src/sim/engine';
import {
  bodyClearLane,
  bodyClearOf,
  holdProgress,
  laneCrossings,
  lotHold,
  manoeuvrePath,
  motionPath,
  pathPose,
} from '../../src/sim/manoeuvre';
import { DEFAULT_SIM_PARAMS } from '../../src/sim/params';

const { lengthM: L, widthM: W } = DEFAULT_SIM_PARAMS.vehicleClasses.car;
const north = -Math.PI / 2;

/**
 * A two-way street along y = 0 and, crossing over it at x = 150, a layer-2 bridge from ground
 * node A (y = 150) up a 90 m ramp to its deck (B to C, y = 60 to -60) and down to ground node D.
 */
function bridgeWorld() {
  const { city, node, road, street } = buildCity('Road grade', 175);
  const [east, west] = street(node(0, 0), node(300, 0));
  const [a, b, c, d] = [node(150, 150), node(150, 60, 2), node(150, -60, 2), node(150, -150)];
  const parts = [road(a!, b!), road(b!, c!), road(c!, d!)];
  for (const part of parts) part.layer = 2;
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  const net = result.compiled;
  const lane = (id: string) => net.lanes[net.roads[net.index.road.get(id)!]!.lanes[0]!]!;
  return {
    city,
    net,
    near: lane(east!.id),
    far: lane(west!.id),
    up: lane(parts[0]!.id),
    deck: lane(parts[1]!.id),
  };
}

test('compiled roads, lanes and nodes carry the grade the 3D heights are drawn at', () => {
  const { city, net, near, up, deck } = bridgeWorld();
  expect(net.nodes.map((n) => n.grade)).toEqual(net.nodes.map((n) => city.nodes[n.id]!.layer));
  const layers = net.roads.map((r) => city.roads[r.id]!.layer ?? 0);
  expect(net.roads.map((r) => r.grade)).toEqual(layers);
  expect([near.grade, up.grade, deck.grade]).toEqual([0, 2, 2]);
  expect(net.lanes.map((l) => l.grade)).toEqual(net.lanes.map((l) => net.roads[l.road]!.grade));
  expect(cityGrades(net).roadGrades).toEqual(layers);

  expect(laneHeightAt(net, near, { x: 150, y: 0 })).toBe(0);
  expect(laneHeightAt(net, deck, { x: 150, y: 0 })).toBeCloseTo(10, 6);
  // The ramp meets the ground at A and the deck at B.
  expect(laneHeightAt(net, up, { x: 150, y: 148 })).toBeLessThan(0.1);
  expect(laneHeightAt(net, up, { x: 150, y: 62 })).toBeGreaterThan(9.9);

  // Without terrain the 3D road profiles are the compiled ones.
  const heights = cityHeights(net, city);
  for (const road of net.roads)
    for (const p of road.reference) {
      const s = roadStation(road, p);
      expect(heightAt(heights.roads[road.idx]!, s)).toBe(
        profileHeightAt(gradeProfiles(net).roads[road.idx]!, s),
      );
    }
});

test('a lot exit holds clear of lanes at its level and ignores the bridge above it', () => {
  const { net, near, far, up, deck } = bridgeWorld();
  const level = { city: net, heightM: 0 };
  // A body under the deck: overlapping in plan, 10 m below.
  const under = { x: 148, y: 5, heading: north };
  expect(bodyClearLane(under, deck, L, W)).toBe(false);
  expect(bodyClearLane(under, deck, L, W, level)).toBe(true);
  // On the ramp's ground end the bridge's own lane is at the lot's level.
  expect(bodyClearOf({ x: 149, y: 146, heading: north }, up, L, W, level)).toBe(false);
  expect(bodyClearOf({ x: 149, y: 70, heading: north }, up, L, W, level)).toBe(true);

  // A drive-out north under the deck to the far (westbound) lane, across the near lane.
  const path = motionPath([
    { x: 148, y: 40 },
    { x: 148, y: 2 },
  ]);
  const street = [near, far, deck];
  const holdM = lotHold(path, far, street, L, W, level);
  const hold = pathPose(path, holdM);
  expect(bodyClearOf(hold, near, L, W)).toBe(true);
  expect(hold.y).toBeLessThan(near.widthM + 1);
  // Counting the deck as a lane at grade, no pose is clear and it keeps the exit-only hold.
  expect(lotHold(path, far, street, L, W)).toBe(holdProgress(path, far, L, W));

  const join = { x: hold.x - 8, y: -1.5, heading: Math.PI };
  const merge = manoeuvrePath(hold, join, false);
  expect(laneCrossings(merge, far, street, L, W, level).map((c) => c.lane)).toEqual([near.idx]);
  expect(laneCrossings(merge, far, street, L, W).map((c) => c.lane)).toEqual([near.idx, deck.idx]);
});

test('3D picking takes the highest grade where lanes overlap on screen', () => {
  const { net, near, deck } = bridgeWorld();
  // An oblique view: a point h metres up is drawn h pixels higher.
  const project = (p: { x: number; y: number }, h: number) => ({ x: p.x, y: p.y - h });
  // The deck over the street (150, 0) is drawn at (150, -10), where the street also lies.
  expect(pickLane3D(net, { x: 150, y: -10 }, project)).toEqual({
    kind: 'lane',
    lane: deck.idx,
    road: deck.road,
  });
  expect(pickLane3D(net, { x: 100, y: 1 }, project)).toEqual({
    kind: 'lane',
    lane: near.idx,
    road: near.road,
  });
  expect(pickLane3D(net, { x: 100, y: 40 }, project)).toBeNull();
});

/**
 * TASK-157's far-lane exit (a lot south of a two-way street, leaving across the near lane to the
 * far one) under a bridge at `layer` along x = 150, over the lot and the mouth, carrying a car
 * every 2 s from 100 s. Returns when the lot car was granted its merge and when it arrived.
 */
function exitUnderBridge(layer: number) {
  const { city, node, road, street, place } = buildCity('Exit under a bridge', 175);
  const [east, west] = street(node(0, 0), node(400, 0));
  const bridge = road(node(150, -150, layer), node(150, 150, layer));
  bridge.layer = layer;
  place('Shop', 'retail', { x: 160, y: 30 }, []);
  place('West end', 'gateway', { x: -10, y: -10 }, [
    { road: west!, positionM: 390, direction: 'in' },
  ]);
  place('North', 'gateway', { x: 150, y: -160 }, [
    { road: bridge, positionM: 5, direction: 'out' },
  ]);
  place('South', 'gateway', { x: 150, y: 160 }, [
    { road: bridge, positionM: 295, direction: 'in' },
  ]);
  const [shop, westEnd, northEnd, southEnd] = Object.values(city.places);
  for (const p of Object.values(city.places)) p.population = p.jobs = 0;
  const id = allocateId(city, 'pk');
  const connector = (roadId: string, positionM: number, direction: 'in' | 'out') => ({
    id: allocateId(city, 'c'),
    roadId,
    lane: 0,
    positionM,
    direction,
    throughputPerMin: 60,
  });
  city.parking = {
    [id]: {
      id,
      kind: 'lot',
      name: null,
      capacity: 10,
      access: 'public',
      placeId: shop!.id,
      connectors: [connector(east!.id, 150, 'in'), connector(west!.id, 250, 'out')],
      shape: {
        kind: 'polygon',
        ring: [
          { x: 80, y: 8 },
          { x: 240, y: 8 },
          { x: 240, y: 50 },
          { x: 80, y: 50 },
        ],
      },
      occupancyAtStart: 0.1,
      provenance: { source: 'authored', inferred: ['driveway'] },
    },
  };
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  const trip = (name: string, origin: string, destination: string, departS: number) =>
    ({
      id: name,
      personId: null,
      originPlaceId: origin,
      destinationPlaceId: destination,
      departS,
      mode: 'car',
      vehicleClass: 'car',
      purpose: 'private',
      legs: [],
    }) satisfies TripRequest;
  const trips = [
    ...Array.from({ length: 60 }, (_, i) =>
      trip(`bridge:${i}`, northEnd!.id, southEnd!.id, 100 + 2 * i),
    ),
    trip('leaving', shop!.id, westEnd!.id, 110),
  ];
  const engine = createEngine();
  engine.load({
    compiled: result.compiled,
    trips,
    scenario: {
      ...defaultScenario('grid5x5', 175),
      startS: 100,
      endS: 1500,
      simParams: { streetParkingShare: 0 },
    },
  });
  let mergeS = NaN;
  for (let step = 0; step < 14000; step++) {
    engine.step();
    const detail = engine.inspect(trips.length);
    if (detail?.parkingPhase === 'merge' && Number.isNaN(mergeS)) mergeS = engine.timeS;
    if (detail?.state === 'completed' || detail?.state === 'failed') break;
  }
  return { mergeS, state: engine.inspect(trips.length)!.state, doneS: engine.timeS };
}

test('bridge traffic overhead does not hold a lot exit; the same road at grade does', () => {
  const above = exitUnderBridge(2),
    atGrade = exitUnderBridge(0);
  expect(above.state).toBe('completed');
  expect(atGrade.state).toBe('completed');
  console.info('exit under a bridge', { above, atGrade });
  expect(atGrade.mergeS).toBeGreaterThan(above.mergeS);
});

test('TASK-190 a lot under a ramp keeps its bays where the road overhead clears 4.5 m and drops the rest', () => {
  const { city, node, road } = buildCity('Ramp bays', 190);
  const aisle = road(node(0, 0), node(100, 0), { roadClass: 'service', speedKmh: 10 });
  aisle.layer = 0;
  // Rises 5 m over 100 m along the north bays: 4.5 m at about x = 80.
  const ramp = road(node(0, -6), node(100, -6, 1));
  ramp.layer = 1;
  const id = allocateId(city, 'pk');
  city.parking = {
    [id]: {
      id,
      kind: 'lot',
      name: 'Under the ramp',
      capacity: 0,
      access: 'public',
      placeId: null,
      connectors: [],
      shape: {
        kind: 'polygon',
        ring: [
          { x: 0, y: -12 },
          { x: 100, y: -12 },
          { x: 100, y: 12 },
          { x: 0, y: 12 },
        ],
      },
      aisles: [aisle.id],
      provenance: { source: 'generated' },
    },
  };
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  const net = result.compiled;
  const lot = net.lots![0]!;
  const overRamp = lot.stalls.filter((s) => s.position.y < 0);
  const heightAbove = (p: { x: number; y: number }) =>
    laneHeightAt(net, { road: net.index.road.get(ramp.id)! }, p);
  expect(overRamp.length).toBeGreaterThan(0);
  for (const stall of overRamp)
    expect(Math.min(...stall.corners.map(heightAbove))).toBeGreaterThanOrEqual(4.5);
  const open = lot.stalls.filter((s) => s.position.y > 0);
  expect(open.length).toBeGreaterThan(overRamp.length * 2);
  // The south bays are the lot's layout without the ramp: the north bays are their mirror
  // images that clear it (the ramp's height depends on x alone here).
  const clear = open.filter((s) => s.corners.every((c) => heightAbove({ x: c.x, y: -6 }) >= 4.5));
  expect(overRamp.map((s) => s.position.x)).toEqual(clear.map((s) => s.position.x));
});

/** A CEMT class IV canal along x = 0 (5.25 m under its bridges). */
const canal: ContextFeature[] = [
  {
    kind: 'line',
    class: 'waterway',
    sub: 'canal',
    cemt: 'IV',
    line: [
      { x: 0, y: -100 },
      { x: 0, y: 100 },
    ],
  },
];

test('TASK-515 a road bridge over a waterway clears its navigation class, its ramps at most 8%', () => {
  // A two-way street from A to D, its middle (B to C, 40 m) a layer-1 bridge over the canal, the
  // approaches running `approach` metres to dead ends.
  const crossing = (approach: number) => {
    const { city, node, street } = buildCity('Canal bridge', 515);
    const [a, b, c, d] = [
      node(-20 - approach, 0),
      node(-20, 0),
      node(20, 0),
      node(20 + approach, 0),
    ];
    street(a!, b!);
    for (const deck of street(b!, c!)) deck.layer = 1;
    street(c!, d!);
    city.context = { features: canal };
    const result = compile(city);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
    const net = result.compiled;
    const heights = cityHeights(net, city);
    const surface = (x: number) => {
      const road = net.roads.find((r) => {
        const xs = r.reference.map((p) => p.x);
        return (
          r.lanes.length &&
          Math.min(...xs) <= x &&
          x <= Math.max(...xs) &&
          r.reference[0]!.x < r.reference.at(-1)!.x
        );
      })!;
      const s = roadStation(road, { x, y: 0 });
      return {
        raised: heightAt(heights.roads[road.idx]!, s),
        grade: profileHeightAt(gradeProfiles(net).roads[road.idx]!, s),
      };
    };
    return { net, heights, surface };
  };

  // TASK-518: the canal's ribbon (its drawn 8 m width) lies below its banks, and its 5.25 m are
  // measured from the water: the deck's surface stands 5.25 m + 0.8 m deck over the water.
  const water = waterUnder(canal, true).at({ x: 0, y: 0 })!;
  expect(water.levelM).toBeLessThan(-0.5);
  const need = soffitM(water.levelM, 5.25) + 0.8;
  // Room for the ramps: the deck clears it over the canal and falls away at no more than 8%,
  // onto the approaches; the dead ends stay on the ground.
  const open = crossing(300);
  for (const x of [-3, 0, 3]) expect(open.surface(x).raised).toBeCloseTo(need, 6);
  expect(open.heights.clearance).toEqual([
    expect.objectContaining({ needM: expect.closeTo(need, 6), heightM: expect.closeTo(need, 6) }),
    expect.objectContaining({ needM: expect.closeTo(need, 6), heightM: expect.closeTo(need, 6) }),
  ]);
  expect(open.heights.clearance.every((c) => !c.heldBy && !c.steepBy)).toBe(true);
  let steepest = 0;
  for (let x = -319; x <= 320; x++)
    steepest = Math.max(steepest, Math.abs(open.surface(x).raised - open.surface(x - 1).raised));
  expect(steepest).toBeLessThanOrEqual(0.08 + 1e-6);
  expect(steepest).toBeGreaterThan(0.079);
  // The ramp reaches past the bridge's ends onto the approaches, and ends on the ground.
  expect(open.surface(-40).raised).toBeGreaterThan(1);
  expect(open.surface(-110).raised).toBe(0);
  // Render only: the network profile, which the simulation reads, keeps its 5 m deck.
  expect(open.surface(0).grade).toBeCloseTo(5, 6);

  // No room at 8%: dead ends 30 m from the bridge. The deck still clears the canal, its ramps as
  // steep as that asks, and the end that made them steeper is reported.
  const tight = crossing(30);
  for (const c of tight.heights.clearance) {
    expect(c.heldBy).toBeUndefined();
    expect(c.steepBy).toBe('end');
    expect(c.heightM).toBeGreaterThanOrEqual(c.needM - 1e-6);
  }
  expect(tight.surface(-50).raised).toBe(0);
});

test('TASK-515 attempt 2: a road bridge and its footways rise as one, at the footway grade', () => {
  // The canal bridge of the test above (approaches 300 m), with a layer-1 footway 1.5 m off each
  // kerb. `reach` is how far the footway stays a bridge from the canal: past it, it lands on
  // ground walks at a junction. `over`, when set, is a footbridge across the west approach there.
  const bridge = (reach: number, footways = true, over?: number) => {
    const { city, node, street } = buildCity('Canal bridge with footways', 5152);
    const [a, b, c, d] = [node(-320, 0), node(-20, 0), node(20, 0), node(320, 0)];
    // The footways are mapped (`sidewalk=separate`), as at the Rehderbrücke.
    for (const r of [...street(a!, b!), ...street(b!, c!), ...street(c!, d!)]) {
      r.sidewalk = { left: 'separate', right: 'separate' };
      if (Math.abs(city.nodes[r.from]!.pos.x) === 20 && Math.abs(city.nodes[r.to]!.pos.x) === 20)
        r.layer = 1;
    }
    const nodes: NonNullable<City['walk']>['nodes'] = {},
      links: NonNullable<City['walk']>['links'] = {};
    const walkNode = (id: string, x: number, y: number, layer: number) =>
      (nodes[id] = { id, pos: { x, y }, layer, provenance: { source: 'osm' } });
    const link = (id: string, from: string, to: string, layer: number) =>
      (links[id] = {
        id,
        from,
        to,
        line: [nodes[from]!.pos, nodes[to]!.pos],
        kind: 'footway',
        layer,
        widthM: 1.5,
        provenance: { source: 'osm' },
      } as NonNullable<City['walk']>['links'][string]);
    for (const [side, y] of footways
      ? ([
          ['n', 5.25],
          ['s', -5.25],
        ] as const)
      : []) {
      // Ground walks meet at a junction at each landing.
      walkNode(`wn:${side}w`, -reach, y, 0);
      walkNode(`wn:${side}1`, -20, y, 1);
      walkNode(`wn:${side}2`, 20, y, 1);
      walkNode(`wn:${side}e`, reach, y, 0);
      link(`wl:${side}1`, `wn:${side}w`, `wn:${side}1`, 1);
      link(`wl:${side}2`, `wn:${side}1`, `wn:${side}2`, 1);
      link(`wl:${side}3`, `wn:${side}2`, `wn:${side}e`, 1);
      for (const [end, x] of [
        ['w', -reach],
        ['e', reach],
      ] as const)
        for (const [k, dy] of [
          [1, 20],
          [2, -20],
        ] as const) {
          walkNode(`wn:${side}${end}${k}`, x + (end === 'w' ? -20 : 20), y + dy, 0);
          link(`wl:${side}${end}${k}`, `wn:${side}${end}`, `wn:${side}${end}${k}`, 0);
        }
    }
    if (over !== undefined) {
      walkNode('wn:o1', over, -40, 1);
      walkNode('wn:o2', over, 40, 1);
      link('wl:o', 'wn:o1', 'wn:o2', 1);
    }
    city.walk = { nodes, links };
    city.context = { features: canal };
    const result = compile(city);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
    const net = result.compiled;
    const heights = cityHeights(net, city);
    const road = (x: number) => {
      const r = net.roads.find((r) => {
        const xs = r.reference.map((p) => p.x);
        return (
          Math.min(...xs) <= x && x <= Math.max(...xs) && r.reference[0]!.x < r.reference.at(-1)!.x
        );
      })!;
      return heightAt(heights.roads[r.idx]!, roadStation(r, { x, y: 0 }));
    };
    const grade = (x: number) => {
      const r = net.roads.find((r) => {
        const xs = r.reference.map((p) => p.x);
        return (
          Math.min(...xs) <= x && x <= Math.max(...xs) && r.reference[0]!.x < r.reference.at(-1)!.x
        );
      })!;
      return profileHeightAt(gradeProfiles(net).roads[r.idx]!, roadStation(r, { x, y: 0 }));
    };
    const footway = (x: number, y = 5.25) => {
      const l = net.walk.links.find((l) => {
        const xs = l.line.map((p) => p.x);
        return (
          l.kind === 'footway' &&
          l.line[0]!.y === y &&
          l.line.at(-1)!.y === y &&
          Math.min(...xs) <= x &&
          x <= Math.max(...xs)
        );
      })!;
      return walkHeight(net, heights, l)({ x, y }) - 0.14;
    };
    return { net, heights, road, grade, footway };
  };
  const steepest = (at: (x: number) => number, from: number, to: number) => {
    let most = 0;
    for (let x = from + 1; x <= to; x++) most = Math.max(most, Math.abs(at(x) - at(x - 1)));
    return most;
  };

  const water = waterUnder(canal, true).at({ x: 0, y: 0 })!;
  const need = soffitM(water.levelM, 5.25) + 0.8;

  // Room: the footways stay bridges 120 m out. Road and footways clear the canal together, and
  // both ramp at the footway's 6% (DIN 18040), the road on its approaches too.
  const open = bridge(120);
  // Each direction's carriageway has the footway at its own kerb; the bridge is all four.
  expect(open.heights.clearance.map((c) => [c.footways.length, c.heldBy, c.steepBy])).toEqual([
    [1, undefined, undefined],
    [1, undefined, undefined],
  ]);
  for (const x of [-3, 0, 3]) {
    expect(open.road(x)).toBeCloseTo(need, 6);
    expect(open.footway(x)).toBeCloseTo(need, 6);
    expect(open.footway(x, -5.25)).toBeCloseTo(need, 6);
  }
  expect(open.heights.walks.filter(Boolean).length).toBeGreaterThan(0);
  expect(steepest(open.road, -200, 200)).toBeLessThanOrEqual(0.06 + 1e-6);
  expect(steepest(open.road, -200, 200)).toBeGreaterThan(0.059);
  expect(steepest(open.footway, -119, 119)).toBeLessThanOrEqual(0.06 + 1e-6);
  // Abreast of the road the footway is as high as the road.
  for (const x of [-12, -8, 8, 12]) expect(open.footway(x)).toBeCloseTo(open.road(x), 6);

  // No room for the footways: they land at junctions 25 m out. Level with the road abreast, they
  // would drop to their landings at over 1 in 2 (`wallGrade`), a wall, so they keep their grade
  // profile, and the road with them: one deck is re-made as a whole or not at all.
  const tight = bridge(25);
  for (const c of tight.heights.clearance) {
    expect(c.heldBy).toBe('junction');
    expect(c.heightM).toBe(c.baseM);
  }
  expect(tight.heights.roads.some((r) => r.lift)).toBe(false);
  expect(tight.heights.walks.some(Boolean)).toBe(false);

  // A footbridge over the west approach, 60 m out, holds the road at its grade profile there. The
  // deck still clears the canal; its west ramp is as steep as that asks from the footbridge (5.28 m
  // over 53 m, about 10%), and the footbridge is reported.
  const alone = bridge(0, false);
  expect(alone.heights.clearance.every((c) => !c.heldBy && !c.steepBy)).toBe(true);
  const under = bridge(0, false, -60);
  for (const c of under.heights.clearance) {
    expect(c.heldBy).toBeUndefined();
    expect(c.steepBy).toBe('footbridge');
    expect(c.heightM).toBeCloseTo(need, 6);
  }
  expect(under.road(-60)).toBeCloseTo(under.grade(-60), 6);
  expect(steepest(under.road, -200, 200)).toBeLessThanOrEqual(need / 53 + 1e-3);
  expect(steepest(under.road, 0, 200)).toBeLessThanOrEqual(0.08 + 1e-6);
});
