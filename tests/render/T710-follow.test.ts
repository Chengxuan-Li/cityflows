import { expect, test } from 'vitest';
import {
  chaseAzimuth,
  chaseTurnS,
  FollowLabels,
  followLabelMs,
  followLabelPx,
  followStillMs,
  followTargetOf,
  glideLeft,
  sameFollow,
} from '../../src/render/follow';

// TASK-710: the rules the 2D and 3D views share while the camera follows a vehicle.

/** The glide's lag after `seconds` stepped at `fps`, from 1. */
function glide(seconds: number, fps: number) {
  let lag = 1;
  for (let k = 0; k < Math.round(seconds * fps); k++) lag *= glideLeft(1 / fps);
  return lag;
}

test('T710 the glide onto the vehicle is the same at any frame rate and never overshoots', () => {
  for (const seconds of [0.2, 0.5, 1]) {
    const at60 = glide(seconds, 60);
    expect(glide(seconds, 30)).toBeCloseTo(at60, 6);
    expect(glide(seconds, 240)).toBeCloseTo(at60, 6);
    expect(at60).toBeGreaterThan(0);
    expect(at60).toBeLessThan(1);
  }
  // After a second about 2 % of the way is left; a paused frame (no time) keeps it.
  expect(glide(1, 60)).toBeLessThan(0.025);
  expect(glideLeft(0)).toBe(1);
});

test('T710 the chase view turns behind the heading the short way round, at any frame rate', () => {
  const turn = (azimuth: number, heading: number, seconds: number, fps: number) => {
    for (let k = 0; k < Math.round(seconds * fps); k++)
      azimuth = chaseAzimuth(azimuth, heading, 1 / fps);
    return azimuth;
  };
  // Heading east: behind is west (pi). From just south of west it turns on through west, not
  // the long way round by east.
  const from = Math.PI - 0.5;
  const after = turn(from, 0, chaseTurnS, 60);
  expect(after).toBeGreaterThan(from);
  expect(after).toBeLessThan(Math.PI);
  expect(Math.PI - after).toBeCloseTo(0.5 * Math.exp(-1), 2);
  expect(turn(from, 0, chaseTurnS, 240)).toBeCloseTo(after, 6);
  // Across the wrap: heading -170 degrees, camera at 0.2 rad: behind is 10 degrees.
  const heading = (-170 * Math.PI) / 180;
  const settled = turn(0.2, heading, 10, 60);
  expect(Math.cos(settled - (10 * Math.PI) / 180)).toBeGreaterThan(0.9999);
});

/** How often the labels are placed while the view moves at `pxPerS` for `seconds` at `fps`, with
 * a placement whenever `FollowLabels` asks for one; `stopAfterS` stops the vehicle from then on. */
function placements(pxPerS: number, seconds: number, fps: number, stopAfterS = Infinity) {
  const labels = new FollowLabels();
  const metresPerPx = 0.5;
  labels.placed(0, 0, 0);
  let placed = 0,
    held = 0,
    x = 0;
  for (let k = 1; k <= seconds * fps; k++) {
    const now = (1000 * k) / fps,
      moving = now / 1000 < stopAfterS;
    if (moving) x += (pxPerS * metresPerPx) / fps;
    const { hold, place } = labels.frame(now, moving, x, 0, metresPerPx);
    if (hold) held++;
    if (place) {
      placed++;
      labels.placed(now, x, 0);
    }
  }
  return { placed, held };
}

test('T710 labels are placed now and then while a vehicle carries the camera, never per frame', () => {
  // Fast (600 px/s, faster than still): about once per followLabelMs over 9 s, at 60 and 240 fps.
  const expected = Math.floor(9000 / followLabelMs);
  for (const fps of [60, 240]) {
    const { placed, held } = placements(600, 9, fps);
    expect(placed).toBeGreaterThanOrEqual(expected - 1);
    expect(placed).toBeLessThanOrEqual(expected);
    expect(held).toBe(9 * fps);
  }
  // Slow (30 px/s): only once the view has moved followLabelPx, so every 4 s, not every 1.5 s.
  expect(placements(30, 9, 60).placed).toBe(Math.floor((9 * 30) / followLabelPx));
  // Stopped after 2 s: held while it moves and for followStillMs after, then not (the labels
  // settle as for a still camera), and nothing more is forced.
  const stopped = placements(600, 6, 60, 2);
  const stillFrames = ((2000 + followStillMs) * 60) / 1000;
  expect(stopped.held).toBeGreaterThanOrEqual(stillFrames - 2);
  expect(stopped.held).toBeLessThanOrEqual(stillFrames);
  expect(stopped.placed).toBe(Math.floor(2000 / followLabelMs));
});

test('T710 what can be followed, and the same vehicle across a copied selection', () => {
  expect(followTargetOf({ kind: 'vehicle', id: 3 })).toEqual({ kind: 'vehicle', id: 3 });
  expect(followTargetOf({ kind: 'train', id: 't:1', route: 2 })?.kind).toBe('train');
  expect(followTargetOf({ kind: 'aircraft', id: 7 })?.kind).toBe('aircraft');
  expect(followTargetOf({ kind: 'walker', id: 3 })).toBeNull();
  expect(followTargetOf({ kind: 'lane', lane: 1, road: 1 })).toBeNull();
  expect(followTargetOf(null)).toBeNull();
  const selection = { kind: 'vehicle' as const, id: 3 };
  expect(sameFollow(selection, { ...selection })).toBe(true);
  expect(sameFollow(selection, { kind: 'vehicle', id: 4 })).toBe(false);
  expect(sameFollow(selection, { kind: 'aircraft', id: 3 })).toBe(false);
  expect(sameFollow(selection, null)).toBe(false);
});
