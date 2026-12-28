// Prototype (not for main): the anchor that follows the camera (dev/globe/scene-frame.ts) and the
// hand-over between the 3D view and the globe (dev/globe/handover.ts).
import { describe, expect, it } from 'vitest';
import { Flight, flightPath } from '../../dev/globe/flight';
import {
  FADE_MS,
  GLOBE_ABOVE_M,
  Handover,
  VIEW_BELOW_M,
  WAIT_MS,
  Crossing,
  poseOfMap,
  mapOfPose,
  type GeoPose,
  type Mode,
} from '../../dev/globe/handover';
import {
  WORLD,
  lonLatToUnit,
  tileFrame,
  tileOfUnit,
  unitToLonLat,
  type TileId,
  type Unit,
} from '../../dev/globe/overture';
import {
  ANCHOR_RANGE_M,
  PATTERN_WRAP_M,
  SceneFrame,
  geoOf,
  sceneOf,
  shiftCamera,
  shiftPattern,
  shiftPoint,
  sightOf,
} from '../../dev/globe/scene-frame';

const MM = 0.001;
const anchored = (lon: number, lat: number) => {
  const scene = new SceneFrame();
  scene.anchor(lon, lat);
  return scene;
};
const gap = (a: { x: number; z: number }, b: { x: number; z: number }) =>
  Math.hypot(a.x - b.x, a.z - b.z);

describe('the anchor follows the camera', () => {
  it('stays while the target is within 20 km', () => {
    const scene = anchored(7.8522, 47.9959);
    const before = scene.toScene(...lonLatToUnit(7.9, 48));
    expect(scene.follow(0, 0)).toBeUndefined();
    expect(scene.follow(ANCHOR_RANGE_M * 0.7, -ANCHOR_RANGE_M * 0.7)).toBeUndefined();
    expect(scene.toScene(...lonLatToUnit(7.9, 48))).toEqual(before);
  });

  it('moves to the target beyond 20 km, and true metres with it', () => {
    const scene = anchored(7.8522, 47.9959);
    const target = { x: 3000, z: -20500 };
    const unit = scene.toUnit(target.x, target.z);
    const shift = scene.follow(target.x, target.z)!;
    expect(shift.x).toBeCloseTo(target.x, 6);
    expect(shift.z).toBeCloseTo(target.z, 6);
    // North of the old anchor a unit is fewer metres.
    expect(shift.scale).toBeLessThan(1);
    expect(shift.scale).toBeGreaterThan(0.99);
    expect(gap(scene.toScene(...unit), { x: 0, z: 0 })).toBeLessThan(MM);
    const { lon, lat } = unitToLonLat(...unit);
    const fresh = anchored(lon, lat);
    const near = lonLatToUnit(lon + 0.1, lat - 0.1);
    expect(gap(scene.toScene(...near), fresh.toScene(...near))).toBeLessThan(MM);
    // Now it is at the anchor.
    expect(scene.follow(0, 0)).toBeUndefined();
  });

  it('moves every fixed point of the world with the camera, to 1 mm at 20 km', () => {
    for (const [lon, lat] of [
      [7.8522, 47.9959],
      [-71.9785, -13.5167],
      [18.9553, 69.6492],
    ] as const) {
      const scene = anchored(lon, lat);
      const target = { x: 14500, y: 270, z: -14500 };
      const camera = { x: target.x + 300, y: 820, z: target.z + 650 };
      const points: Unit[] = [
        [0, 0],
        [20000, 0],
        [0, -20000],
        [34500, -14500],
        [-20000, 20000],
      ].map(([x, z]) => scene.toUnit(x!, z!));
      const before = points.map((p) => scene.toScene(...p));
      const shift = scene.follow(target.x, target.z)!;
      const moved = shiftCamera(shift, target, camera);
      points.forEach((p, i) => {
        const now = scene.toScene(...p);
        // The point goes where the shift sends it,
        expect(gap(now, shiftPoint(shift, before[i]!))).toBeLessThan(MM);
        // and from the camera it lies as it lay, all of it larger or smaller by the scale.
        const was = { x: before[i]!.x - camera.x, z: before[i]!.z - camera.z };
        const is = { x: now.x - moved.camera.x, z: now.z - moved.camera.z };
        expect(gap(is, { x: was.x * shift.scale, z: was.z * shift.scale })).toBeLessThan(MM);
      });
      expect(gap(moved.target, { x: 0, z: 0 })).toBeLessThan(MM);
    }
  });

  it('is a plain offset when the camera went east or west', () => {
    const scene = anchored(7.8522, 47.9959);
    const point = scene.toUnit(1000, 2000);
    const shift = scene.follow(25000, 0)!;
    expect(shift.scale).toBeCloseTo(1, 12);
    const now = scene.toScene(...point);
    expect(gap(now, { x: 1000 - 25000, z: 2000 })).toBeLessThan(MM);
  });

  it('keeps the ground under the target and the direction of view', () => {
    const shift = { x: 100, z: -21000, scale: 0.9964 };
    const target = { x: 140, y: 270, z: -21030 };
    const camera = { x: 440, y: 900, z: -20400 };
    const moved = shiftCamera(shift, target, camera);
    expect(moved.target.y).toBe(270);
    for (const axis of ['x', 'y', 'z'] as const)
      expect(moved.camera[axis] - moved.target[axis]).toBeCloseTo(
        (camera[axis] - target[axis]) * shift.scale,
        9,
      );
  });

  it('places neighbouring tiles without a seam, before and after', () => {
    const scene = anchored(7.8522, 47.9959);
    const corner = (tile: TileId, sx: number, sz: number) => {
      const frame = tileFrame(tile);
      const at = scene.place(frame);
      return {
        x: at.x + ((sx * frame.sideM) / 2) * at.scale,
        z: at.z + ((sz * frame.sideM) / 2) * at.scale,
      };
    };
    const seams = () => {
      for (const z of [14, 12, 10, 8, 6]) {
        const [ux, uy] = lonLatToUnit(8.1, 48.2);
        const span = WORLD / 2 ** z;
        const tile = { z, x: Math.floor(ux / span), y: Math.floor(uy / span) };
        const east = { ...tile, x: tile.x + 1 },
          south = { ...tile, y: tile.y + 1 };
        for (const s of [-1, 1]) {
          expect(gap(corner(tile, 1, s), corner(east, -1, s))).toBeLessThan(MM);
          expect(gap(corner(tile, s, 1), corner(south, s, -1))).toBeLessThan(MM);
        }
      }
    };
    seams();
    expect(scene.follow(18000, -24000)).toBeDefined();
    seams();
  });

  it('regenerates nothing: a tile’s own frame does not depend on the anchor', () => {
    const scene = anchored(7.8522, 47.9959);
    const frame = tileFrame(tileOfUnit(...lonLatToUnit(7.8522, 47.9959)));
    const before = structuredClone(frame);
    const first = scene.place(frame);
    const shift = scene.follow(0, 30000)!;
    const second = scene.place(frame);
    expect(frame).toEqual(before);
    expect(gap(second, shiftPoint(shift, first))).toBeLessThan(MM);
    expect(second.scale / first.scale).toBeCloseTo(shift.scale, 12);
  });
});

describe('scene metres and true metres at the target', () => {
  // On the ground: the great circle between two places, metres.
  const apart = (a: { lon: number; lat: number }, b: { lon: number; lat: number }) => {
    const rad = Math.PI / 180;
    const h =
      Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
      Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lon - a.lon) * rad) / 2) ** 2;
    return 2 * 6378137 * Math.asin(Math.sqrt(h));
  };

  it('states a distance in true metres, with the target north of the anchor', () => {
    const scene = anchored(7.8522, 47.9959);
    const [x, z] = [4000, -19000];
    const geo = geoOf(scene, x, z, 1000);
    const from = unitToLonLat(...scene.toUnit(x, z));
    expect(geo.lon).toBeCloseTo(from.lon, 12);
    expect(geo.lat).toBeCloseTo(from.lat, 12);
    // A scene metre is less than a true one there.
    expect(geo.distance).toBeLessThan(997);
    const beside = unitToLonLat(...scene.toUnit(x + 1000, z));
    expect(geo.distance).toBeCloseTo(apart(from, beside), 3);
  });

  it('goes back to the scene, north and south of the anchor', () => {
    const scene = anchored(7.8522, 47.9959);
    for (const z of [-19000, 0, 19000]) {
      const back = sceneOf(scene, geoOf(scene, 4000, z, 1000));
      expect(gap(back, { x: 4000, z })).toBeLessThan(MM);
      expect(back.distance).toBeCloseTo(1000, 6);
    }
  });

  it('gives the same distance over the Earth after the anchor moved', () => {
    const scene = anchored(7.8522, 47.9959);
    const before = geoOf(scene, 4000, -21000, 1000);
    const shift = scene.follow(4000, -21000)!;
    const after = geoOf(scene, 0, 0, 1000 * shift.scale);
    expect(after.lat).toBeCloseTo(before.lat, 10);
    expect(after.distance).toBeCloseTo(before.distance, 6);
  });
});

describe('the origin of the ground’s patterns', () => {
  const wrapped = (d: number) => Math.abs(d - Math.round(d / PATTERN_WRAP_M) * PATTERN_WRAP_M);

  it('keeps the pattern at the target when the anchor moves', () => {
    const scene = anchored(7.8522, 47.9959);
    const target = { x: 9000, z: -20000 };
    const origin = { x: 120, z: -340 };
    const point = scene.toUnit(target.x + 500, target.z - 500);
    const was = scene.toScene(...point);
    const shift = scene.follow(target.x, target.z)!;
    const now = scene.toScene(...point);
    const next = shiftPattern(shift, origin);
    expect(next.x).toBeCloseTo(9120, 6);
    expect(next.z).toBeCloseTo(-20340, 6);
    // 700 m from the target it slides by the change of scale alone.
    const slide = { x: now.x + next.x - was.x - origin.x, z: now.z + next.z - was.z - origin.z };
    expect(Math.hypot(slide.x, slide.z)).toBeLessThan(3);
  });

  it('stays small however far the camera goes', () => {
    let origin = { x: 0, z: 0 };
    let sum = 0;
    for (let i = 0; i < 200; i++) {
      origin = shiftPattern({ x: 21000, z: -23000, scale: 1 }, origin);
      sum += 21000;
      expect(Math.abs(origin.x)).toBeLessThanOrEqual(PATTERN_WRAP_M / 2);
      expect(Math.abs(origin.z)).toBeLessThanOrEqual(PATTERN_WRAP_M / 2);
      expect(wrapped(origin.x - sum)).toBeLessThan(MM);
    }
  });
});

describe('what the camera sees to', () => {
  it('leaves a street view as it was', () => {
    expect(sightOf(900)).toEqual({ near: 4, far: 90000, air: 1 });
  });
  it('follows the distance beyond', () => {
    let last = sightOf(30);
    for (const distance of [500, 2000, 9000, 30000, 150000, 300000]) {
      const sight = sightOf(distance);
      expect(sight.near).toBeLessThan(distance / 50 + 4);
      expect(sight.far).toBeGreaterThanOrEqual(distance * 10);
      expect(sight.near).toBeGreaterThanOrEqual(last.near);
      expect(sight.far).toBeGreaterThanOrEqual(last.far);
      expect(sight.air).toBeGreaterThanOrEqual(last.air);
      last = sight;
    }
  });
});

describe('the camera of the 3D view and of MapLibre', () => {
  const pose = { lon: 7.8522, lat: 47.9959, distance: 150000, pitch: 38, bearing: 20 };

  it('states the same view in MapLibre’s terms', () => {
    const map = mapOfPose(pose, 900);
    expect(map).toMatchObject({ lon: 7.8522, lat: 47.9959, pitch: 52, bearing: -20 });
    // At the centre a pixel is as many metres in both: 2 d tan(fov / 2) / height.
    const metres = (2 * 150000 * Math.tan((21 * Math.PI) / 180)) / 900;
    const mapMetres =
      (2 * Math.PI * 6378137 * Math.cos((47.9959 * Math.PI) / 180)) / (512 * 2 ** map.zoom);
    expect(mapMetres).toBeCloseTo(metres, 6);
  });

  it('is one zoom nearer at half the distance', () => {
    const near = mapOfPose({ ...pose, distance: 75000 }, 900);
    expect(near.zoom - mapOfPose(pose, 900).zoom).toBeCloseTo(1, 12);
  });

  it('round-trips', () => {
    for (const lat of [0, 47.9959, -54.8, 78.2])
      for (const distance of [900, 120000, 6e6])
        for (const pitch of [5.4, 38, 90])
          for (const bearing of [-179, 0, 20, 180]) {
            const from = { lon: -68.3, lat, distance, pitch, bearing };
            const back = poseOfMap(mapOfPose(from, 733), 733);
            expect(back.lon).toBe(from.lon);
            expect(back.lat).toBe(lat);
            expect(back.distance / distance).toBeCloseTo(1, 9);
            expect(back.pitch).toBeCloseTo(pitch, 9);
            expect(Math.cos(((back.bearing - bearing) * Math.PI) / 180)).toBeCloseTo(1, 12);
          }
  });
});

describe('when one gives way to the other', () => {
  it('goes to the globe above 150 km and comes back below 120 km', () => {
    const crossing = new Crossing();
    expect(crossing.next('view', 900)).toBeUndefined();
    expect(crossing.next('view', 149_000)).toBeUndefined();
    expect(crossing.next('view', 151_000)).toBe('globe');
    crossing.arm('globe');
    expect(crossing.next('globe', 151_000)).toBeUndefined();
    expect(crossing.next('globe', 130_000)).toBeUndefined();
    expect(crossing.next('globe', 119_000)).toBe('view');
    crossing.arm('view');
    expect(crossing.next('view', 119_000)).toBeUndefined();
    expect(crossing.next('view', 140_000)).toBeUndefined();
  });

  it('does not flip while the camera swings between the two', () => {
    const crossing = new Crossing();
    let mode: Mode = 'view',
      changes = 0;
    crossing.next(mode, 900);
    for (let i = 0; i < 400; i++) {
      const to = crossing.next(mode, 136_000 + 15_500 * Math.sin(i / 5));
      if (!to) continue;
      crossing.arm(to);
      mode = to;
      changes++;
    }
    expect(mode).toBe('globe');
    expect(changes).toBe(1);
  });

  it('leaves a view that a button opened until the camera crosses', () => {
    const crossing = new Crossing();
    crossing.next('view', 900);
    // The button: the globe opens where it was last, close to the ground.
    expect(crossing.next('globe', 5_000)).toBeUndefined();
    expect(crossing.next('globe', 3_000)).toBeUndefined();
    expect(crossing.next('globe', 200_000)).toBeUndefined();
    expect(crossing.next('globe', 100_000)).toBe('view');
  });

  it('stays while it is held, and until the next crossing', () => {
    const crossing = new Crossing();
    crossing.next('globe', 9e6);
    expect(crossing.next('globe', 20_000, true)).toBeUndefined();
    expect(crossing.next('globe', 20_000)).toBeUndefined();
    crossing.next('globe', 130_000);
    expect(crossing.next('globe', 110_000)).toBe('view');
  });
});

describe('a flight over the globe', () => {
  const freiburg = { lon: 7.8522, lat: 47.9959 };
  const places = {
    freiburg,
    basel: { lon: 7.5886, lat: 47.5596 },
    frankfurt: { lon: 8.6821, lat: 50.1109 },
    saintMalo: { lon: -2.0257, lat: 48.6493 },
    zanzibar: { lon: 39.1921, lat: -6.1622 },
    nepal: { lon: 85.4279, lat: 27.6722 },
    cusco: { lon: -71.9785, lat: -13.5167 },
  };
  /** The page's frames (main.ts `view.onFrame`) from a globe that a button opened, with a 3D view
   * that is ready at once and goes no farther out than 300 km, and a globe that takes its full 2 s. */
  const fly = (
    from: number,
    to: { lon: number; lat: number },
    /** While the page is hidden it draws no frames. */
    hidden: readonly [from: number, to: number] = [0, 0],
  ) => {
    const side = (ready: boolean, most: number) => {
      const made = {
        element: { style: { display: '', opacity: '', pointerEvents: '' } },
        ready,
        pose: { ...freiburg, distance: from, pitch: 60, bearing: 0 } as GeoPose,
        at: () => made.pose,
        goTo: (pose: GeoPose) =>
          void (made.pose = { ...pose, distance: Math.min(most, pose.distance) }),
      };
      return made;
    };
    const view = side(true, 300_000),
      globe = side(false, Infinity);
    const shown: Mode[] = ['globe'];
    const handover = new Handover({
      view,
      globe,
      mode: () => shown.at(-1)!,
      show: (next) => shown.push(next),
    });
    handover.update(0);
    const path = flightPath(globe.at(), { ...to, distance: 900, pitch: 38, bearing: 20 });
    /** How far what shows is from where the path is, as a ratio of distances. */
    let off = 1;
    const end = Math.max(path.ms, hidden[1]) + WAIT_MS + FADE_MS + 100;
    for (let now = 16; now < end; now += 16) {
      if (now > hidden[0] && now < hidden[1]) continue;
      const share = (now - 16) / path.ms;
      const pose = path.at(share);
      const shows = shown.at(-1) === 'view' ? view : globe;
      shows.goTo(pose);
      off = Math.max(off, pose.distance / shows.at().distance);
      handover.follow(path, share);
      handover.update(now);
    }
    return { shown, off, moving: handover.moving };
  };

  it('changes to the 3D view once, wherever a button opened the globe', () => {
    for (const [name, to] of Object.entries(places))
      for (const from of [900, 20_000, 62_000, 100_000, 119_000, 140_000, 200_000, 9e6])
        expect({ name, from, ...fly(from, to) }).toEqual({
          name,
          from,
          shown: ['globe', 'view'],
          off: 1,
          moving: false,
        });
  });

  it('ends in the 3D view when the page was hidden on the way', () => {
    for (const [name, to] of Object.entries(places))
      for (const from of [900, 62_000, 100_000])
        for (const hidden of [
          [500, 12_000],
          [500, 5000],
          [30, 60_000],
        ] as const)
          expect({ name, from, hidden, ...fly(from, to, hidden) }).toMatchObject({
            shown: ['globe', 'view'],
            moving: false,
          });
  });

  it('knows its highest point', () => {
    const at = { pitch: 38, bearing: 0 };
    for (const to of Object.values(places))
      for (const [from, end] of [
        [900, 900],
        [62_000, 900],
        [900, 80_000],
        [9e6, 900],
      ] as const) {
        const path = flightPath(
          { ...freiburg, ...at, distance: from },
          { ...to, ...at, distance: end },
        );
        const heights = Array.from({ length: 2001 }, (_, i) => path.at(i / 2000).distance);
        const most = Math.max(...heights);
        expect(path.highestM / most).toBeCloseTo(1, 4);
        const past = heights.findIndex((_, i) => path.pastTop(i / 2000));
        expect(Math.abs(past - heights.indexOf(most))).toBeLessThanOrEqual(1);
      }
  });

  it('is armed by the hand-over, which says while it moves', () => {
    const at = { ...freiburg, distance: 62_000, pitch: 38, bearing: 20 };
    const side = {
      element: { style: { display: '', opacity: '', pointerEvents: '' } },
      ready: true,
      at: () => at,
      goTo: () => {},
    };
    let mode: Mode = 'globe';
    const handover = new Handover({
      view: side,
      globe: side,
      mode: () => mode,
      show: (next) => (mode = next),
    });
    handover.update(0);
    expect(handover.moving).toBe(false);
    // One that will rise past the globe's height is armed there, on its way.
    const path = { highestM: GLOBE_ABOVE_M + 1, pastTop: (share: number) => share >= 0.5 };
    handover.follow(path, 0.4);
    handover.update(8);
    expect(handover.moving).toBe(false);
    handover.follow({ ...path, highestM: GLOBE_ABOVE_M }, 0.4);
    handover.update(16);
    expect(handover.moving).toBe(true);
    handover.update(16 + FADE_MS);
    expect(handover.moving).toBe(false);
    expect(mode).toBe('view');
  });
});

describe('a button during a flight', () => {
  const freiburg = { lon: 7.8522, lat: 47.9959 };
  const paris = { lon: 2.35, lat: 48.85, distance: 900, pitch: 38, bearing: 20 };
  /** The page as main.ts has it, with sides that are ready at once. */
  const page = (from: number, mode: Mode) => {
    const side = () => {
      const made = {
        element: { style: { display: '', opacity: '', pointerEvents: '' } },
        ready: true,
        pose: { ...freiburg, distance: from, pitch: 38, bearing: 0 } as GeoPose,
        at: () => made.pose,
        goTo: (pose: GeoPose) => void (made.pose = { ...pose }),
      };
      return made;
    };
    const sides = { view: side(), globe: side() };
    const state = { mode, shown: [] as Mode[] };
    const show = (next: Mode) => {
      state.mode = next;
      state.shown.push(next);
    };
    const handover = new Handover({ ...sides, mode: () => state.mode, show });
    const flight = new Flight({ ...sides, mode: () => state.mode, show, handover });
    let now = 0;
    const run = (ms: number) => {
      for (const end = now + ms; now < end; now += 16) {
        flight.follow(now);
        handover.update(now);
        flight.settle();
      }
    };
    run(32);
    return { sides, state, flight, run };
  };

  it('ends it, and shows the side it names from then on', () => {
    // On the way up, and on the way down to the place.
    for (const share of [0.2, 0.8]) {
      const { sides, state, flight, run } = page(900, 'view');
      flight.begin(paris);
      run(flightPath(sides.view.at(), paris).ms * share);
      expect(flight.on).toBe(true);
      flight.press('globe');
      expect(flight.on).toBe(false);
      expect(state.mode).toBe('globe');
      const at = { ...sides.globe.pose };
      run(20_000);
      expect(state.mode).toBe('globe');
      expect(sides.globe.pose).toEqual(at);
    }
  });

  it('is not what the hand-over does: the flight goes on over both its changes', () => {
    const { sides, state, flight, run } = page(900, 'view');
    flight.begin(paris);
    run(20_000);
    expect(state.shown).toEqual(['globe', 'view']);
    expect(sides.view.pose).toEqual(paris);
    expect(flight.on).toBe(false);
  });
});

describe('the hand-over', () => {
  const side = (pose: GeoPose) => {
    const made = {
      element: { style: { display: '', opacity: '', pointerEvents: '' } },
      ready: false,
      pose,
      went: 0,
      at: () => made.pose,
      goTo: (to: GeoPose) => {
        made.pose = { ...to };
        made.went++;
      },
    };
    return made;
  };
  const setUp = (mode: Mode, distance: number) => {
    const here = { lon: 7.85, lat: 48, distance, pitch: 38, bearing: 20 };
    const view = side({ ...here }),
      globe = side({ ...here, lon: 0 });
    const state = { mode, shown: [] as Mode[], held: false };
    const handover = new Handover({
      view,
      globe,
      mode: () => state.mode,
      show: (next) => {
        state.mode = next;
        state.shown.push(next);
      },
      held: () => state.held,
    });
    return { view, globe, state, handover };
  };
  const clean = { display: '', opacity: '', pointerEvents: '' };

  it('sets the globe, waits for it, fades for 0.4 s and shows it', () => {
    const { view, globe, state, handover } = setUp('view', 140_000);
    handover.update(0);
    expect(globe.went).toBe(0);
    view.pose = { ...view.pose, distance: 151_000 };
    handover.update(100);
    expect(globe.pose).toEqual(view.pose);
    expect(globe.element.style.display).toBe('block');
    expect(view.element.style.opacity).toBe('1');
    // The camera still moves: the globe follows, and only then.
    view.pose = { ...view.pose, distance: 155_000 };
    handover.update(116);
    handover.update(132);
    expect(globe.pose.distance).toBe(155_000);
    expect(globe.went).toBe(2);
    globe.ready = true;
    handover.update(200);
    handover.update(200 + FADE_MS / 2);
    expect(Number(view.element.style.opacity)).toBeCloseTo(0.5, 9);
    expect(state.shown).toEqual([]);
    handover.update(200 + FADE_MS);
    expect(state.shown).toEqual(['globe']);
    expect(view.element.style).toEqual(clean);
    expect(globe.element.style).toEqual(clean);
    handover.update(700);
    expect(state.shown).toEqual(['globe']);
  });

  it('does the reverse on the way back', () => {
    const { view, globe, state, handover } = setUp('globe', 160_000);
    globe.pose = { ...globe.pose, lon: 11, distance: 160_000 };
    handover.update(0);
    globe.pose = { ...globe.pose, distance: 118_000 };
    view.ready = true;
    handover.update(10);
    expect(view.pose).toEqual(globe.pose);
    expect(view.element.style).toMatchObject({ display: 'block', opacity: '0' });
    // The globe under it still takes the pointer.
    expect(view.element.style.pointerEvents).toBe('none');
    handover.update(10 + FADE_MS);
    expect(state.shown).toEqual(['view']);
    expect(view.element.style).toEqual(clean);
  });

  it('is not kept waiting by the end of a damped pan', () => {
    const { view, globe, state, handover } = setUp('view', 1000);
    handover.update(0);
    // 5 km to the north, less by 12 % a frame, as the controls damp it.
    const at = (frame: number) => ({
      ...view.pose,
      distance: 160_000,
      lat: 48 - (5000 / 111_320) * 0.88 ** frame,
    });
    const last = { frame: 0, went: 0 };
    let shownAt = 0;
    for (let frame = 1; frame < 300 && !shownAt; frame++) {
      view.pose = at(frame);
      // The map is complete half a second after the last time it was set.
      if (globe.went !== last.went) Object.assign(last, { frame, went: globe.went });
      globe.ready = globe.went > 0 && frame - last.frame > 30;
      handover.update(frame * 16);
      if (state.shown.length) shownAt = frame * 16;
    }
    expect(shownAt).toBeGreaterThan(0);
    expect(shownAt).toBeLessThan(WAIT_MS);
    // What was set last is where the camera is, to a quarter of a pixel (0.0002 of the distance).
    expect(Math.abs(globe.pose.lat - view.pose.lat) * 111_320).toBeLessThan(0.0002 * 160_000);
  });

  it('follows a change that shows', () => {
    const changes = [
      { lon: 7.851 },
      { lat: 48.001 },
      { distance: 160_100 },
      { pitch: 38.05 },
      { bearing: 20.05 },
    ];
    for (const change of changes) {
      const { view, globe, handover } = setUp('view', 1000);
      handover.update(0);
      view.pose = { ...view.pose, distance: 160_000 };
      handover.update(16);
      view.pose = { ...view.pose, ...change };
      handover.update(32);
      expect(globe.pose).toEqual(view.pose);
    }
  });

  it('is called off by a place that is entered during the fade', () => {
    const { view, globe, state, handover } = setUp('view', 1000);
    handover.update(0);
    view.pose = { ...view.pose, distance: 160_000 };
    globe.ready = true;
    handover.update(1);
    handover.update(1 + FADE_MS / 2);
    view.pose = { ...view.pose, lon: 2.35, lat: 48.85, distance: 900 };
    handover.update(1 + FADE_MS / 2 + 16);
    expect(view.element.style).toEqual(clean);
    expect(globe.element.style).toEqual(clean);
    handover.update(5000);
    expect(state.shown).toEqual([]);
  });

  it('is called off by a region being drawn during the fade', () => {
    const { view, globe, state, handover } = setUp('globe', 160_000);
    handover.update(0);
    globe.pose = { ...globe.pose, distance: 100_000 };
    view.ready = true;
    handover.update(1);
    handover.update(1 + FADE_MS / 2);
    state.held = true;
    handover.update(1 + FADE_MS / 2 + 16);
    expect(view.element.style).toEqual(clean);
    handover.update(5000);
    expect(state.shown).toEqual([]);
  });

  it('does not wait for ever', () => {
    const { view, state, handover } = setUp('view', 1000);
    handover.update(0);
    view.pose = { ...view.pose, distance: 160_000 };
    handover.update(1);
    handover.update(1 + WAIT_MS);
    handover.update(1 + WAIT_MS + FADE_MS);
    expect(state.shown).toEqual(['globe']);
  });

  it('is called off when the camera turns back before the fade', () => {
    const { view, globe, state, handover } = setUp('view', 1000);
    handover.update(0);
    view.pose = { ...view.pose, distance: GLOBE_ABOVE_M + 1 };
    handover.update(1);
    view.pose = { ...view.pose, distance: VIEW_BELOW_M - 1 };
    handover.update(2);
    expect(globe.element.style).toEqual(clean);
    expect(view.element.style).toEqual(clean);
    handover.update(5000);
    expect(state.shown).toEqual([]);
  });

  it('is called off when the page holds the side it shows', () => {
    const { view, globe, state, handover } = setUp('globe', 160_000);
    handover.update(0);
    globe.pose = { ...globe.pose, distance: 100_000 };
    handover.update(1);
    expect(view.element.style.display).toBe('block');
    state.held = true;
    handover.update(2);
    expect(view.element.style).toEqual(clean);
    handover.update(5000);
    expect(state.shown).toEqual([]);
  });

  it('gives way to a button', () => {
    const { view, globe, state, handover } = setUp('view', 1000);
    handover.update(0);
    view.pose = { ...view.pose, distance: 160_000 };
    globe.ready = true;
    handover.update(1);
    handover.update(100);
    state.mode = 'globe';
    handover.update(116);
    expect(view.element.style).toEqual(clean);
    expect(globe.element.style).toEqual(clean);
    expect(state.shown).toEqual([]);
  });
});
