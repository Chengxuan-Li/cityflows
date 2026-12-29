import { expect, test } from 'vitest';
import { Occupancy } from '../../src/render/labels';
import { lineBadge } from '../../src/render/line-badges';
import {
  VehicleLabelLayout,
  vehicleLabelRules as rules,
  vehicleSlotBox,
  type PlacedVehicleLabel,
  type VehicleAnchor,
} from '../../src/render/vehicle-labels';

// TASK-719: the followed vehicle's label always shows while its vehicle is in view: at once, at
// any distance, while the camera is held, past the cap, over what is placed before it; the other
// labels give way.

const view = { width: 1600, height: 900 };
const frameMs = 1000 / 60;
const tram = (key: string, x: number, y: number, mpp = 1): VehicleAnchor => ({
  key,
  kind: 'tram',
  badge: lineBadge('tram', '17'),
  text: 'Sachsenhausen',
  x,
  y,
  mpp,
});
const boxOf = (l: PlacedVehicleLabel) => vehicleSlotBox(l.x, l.y, l.width, l.slot, l.height);
const overlaps = (a: number[], b: number[]) =>
  a[0]! < b[2]! && b[0]! < a[2]! && a[1]! < b[3]! && b[1]! < a[3]!;

test('T719 the followed label shows at once, far, held, and over a taken box', () => {
  const layout = new VehicleLabelLayout();
  // Too far for a tram's label, the camera held, and every slot over a name placed before it.
  const taken = () => {
    const o = new Occupancy();
    o.add([0, 0, 1600, 795]);
    return o;
  };
  const far = tram('f', 800, 800, rules.maxMpp.tram * 3);
  const [label] = layout.place([far], taken(), view, 0, true, 'f');
  expect(label?.key).toBe('f');
  // Without the follow it would not show.
  expect(new VehicleLabelLayout().place([far], taken(), view, 0, true)).toEqual([]);
  // It keeps its slot frame after frame.
  for (let i = 1; i < 30; i++) {
    const [next] = layout.place([far], taken(), view, i * frameMs, true, 'f');
    expect(next!.slot).toEqual(label!.slot);
  }
});

test('T719 the others give way to the followed label; it never blinks', () => {
  const layout = new VehicleLabelLayout();
  // Eight trams round the followed one, crossing it, labels shown before the follow began.
  const others = (i: number) =>
    Array.from({ length: 8 }, (_, k) =>
      tram(String(k), 800 + 60 * Math.cos(i / 30 + k), 450 + 40 * Math.sin(i / 20 + k)),
    );
  for (let i = 0; i < 60; i++) layout.place(others(i), new Occupancy(), view, i * frameMs);
  let followedShown = 0;
  const frames = 600;
  for (let i = 60; i < 60 + frames; i++) {
    const placed = layout.place(
      [...others(i), tram('f', 800, 450)],
      new Occupancy(),
      view,
      i * frameMs,
      false,
      'f',
    );
    expect(placed[0]!.key).toBe('f');
    followedShown++;
    const boxes = placed.map(boxOf);
    for (let a = 0; a < boxes.length; a++)
      for (let b = a + 1; b < boxes.length; b++) expect(overlaps(boxes[a]!, boxes[b]!)).toBe(false);
  }
  expect(followedShown).toBe(frames);
});
