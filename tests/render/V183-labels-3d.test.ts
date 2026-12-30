import {
  PerspectiveCamera,
  Texture,
  Vector3,
  type InstancedBufferAttribute,
  type Mesh,
} from 'three';
import { expect } from 'vitest';
import { importOsmCached } from '../../bench/city-cache';
import { buildCity } from '../../src/fixtures/build-city';
import type { Vec2 } from '../../src/geo/vec2';
import { nearestOnPolyline } from '../../src/geo/polyline';
import { compile, type CompiledCity } from '../../src/network';
import {
  labelCandidates,
  labelFonts,
  labelRules,
  Occupancy,
  type Measure,
} from '../../src/render/labels';
import { iconCandidates, iconSize, placeIcons } from '../../src/render3d/map-icons';
import type { CityGeometry } from '../../src/render/types';
import { cityHeights } from '../../src/render3d/heights';
import type { ContextFeature } from '../../src/schema';
import {
  buildingPrisms,
  deckPrisms,
  glyphsOnGround,
  signedDistances,
  labelMetres,
  glyphsOnScreen,
  Labels3D,
  Occluders,
  placeLabels3D,
  pointAreas,
  sampleLines,
  settleFrames,
  settleMs,
  stillPxPerS,
  type LabelAtlas,
  type LabelView,
  type Placed3D,
} from '../../src/render3d/labels';
import { fixture } from '../importers/fixtures';
import { cityTest, unitTest } from '../tier';

// Fixed advances stand in for the browser's text metrics.
const measure: Measure = (text, style) => {
  const advance = labelFonts[style].sizePx * 0.6;
  const glyphs = Array.from(text);
  return {
    glyphs,
    offsets: glyphs.map((_, i) => i * advance),
    widths: glyphs.map(() => advance),
    width: glyphs.length * advance,
    height: labelFonts[style].sizePx * 1.2,
  };
};

/** A camera looking at `target` (on the ground at height `ground`) from `distance` metres,
 * `pitch` degrees above the ground, from `bearing` degrees clockwise from south (0: from the
 * south, looking north). */
function view(target: Vec2, distance: number, pitch: number, bearing = 0, ground = 0): LabelView {
  const width = 1200,
    height = 800;
  const camera = new PerspectiveCamera(45, width / height, Math.max(0.2, distance / 10), 50000);
  const a = (pitch * Math.PI) / 180,
    b = (bearing * Math.PI) / 180;
  camera.position.set(
    target.x + distance * Math.cos(a) * Math.sin(b),
    ground + distance * Math.sin(a),
    target.y + distance * Math.cos(a) * Math.cos(b),
  );
  camera.lookAt(target.x, ground, target.y);
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();
  return { camera, width, height };
}

function town() {
  const b = buildCity('labels', 1);
  // A primary street running west only, two-way residential streets and a place.
  const main = [0, 200, 400, 600, 800, 1000, 1200].map((x) => b.node(x, 0));
  for (let i = main.length - 1; i > 0; i--)
    b.road(main[i]!, main[i - 1]!, { lanes: 3, roadClass: 'primary' }).name = 'Hauptstraße';
  for (const x of [200, 600, 1000]) {
    const north = b.node(x, -300);
    for (const road of b.street(north, main[x / 200]!)) road.name = `Weg ${x}`;
  }
  b.place('Rathaus', 'work', { x: 400, y: 80 }, []);
  const result = compile(b.city);
  if (!result.ok) throw Error('compile');
  return { compiled: result.compiled, city: b.city };
}

/** The buildings and decks of a city, as the 3D view's labels see them. */
function occluders(city: CompiledCity, source: CityGeometry) {
  const heights = cityHeights(city, source);
  return [
    new Occluders(buildingPrisms(source.context?.features ?? [], heights.terrain)),
    new Occluders(deckPrisms(city, heights)),
  ];
}

function place(city: CompiledCity, source: CityGeometry, v: LabelView, hidden: Occluders[] = []) {
  const candidates = labelCandidates(city, source);
  const heights = cityHeights(city, source);
  const ground = (p: Vec2) => heights.terrain.groundAt(p.x, p.y);
  return placeLabels3D(
    candidates,
    sampleLines(candidates, ground),
    ground,
    v,
    measure,
    hidden,
    pointAreas(city, source, candidates),
  );
}

/** A flat-roofed block of `heightM` over the rectangle. */
function block(minX: number, minY: number, maxX: number, maxY: number, heightM: number) {
  return {
    kind: 'area',
    class: 'building',
    rings: [
      [
        { x: minX, y: minY },
        { x: maxX, y: minY },
        { x: maxX, y: maxY },
        { x: minX, y: maxY },
        { x: minX, y: minY },
      ],
    ],
    heightM,
  } satisfies ContextFeature;
}

const depth = (v: LabelView, p: { x: number; y: number; h: number }) =>
  -new Vector3(p.x, p.h, p.y).applyMatrix4(v.camera.matrixWorldInverse).z;

const toScreen = (v: LabelView, x: number, y: number, h: number) => {
  const p = new Vector3(x, h, y).project(v.camera);
  return { x: ((p.x + 1) * v.width) / 2, y: ((1 - p.y) * v.height) / 2 };
};

/** Each glyph's box on screen, as the four corners of its rotated rectangle. */
function glyphBoxes(placed: Placed3D): Vec2[][] {
  const { label } = placed;
  const m = measure(label.candidate.text, label.candidate.style);
  return label.glyphs.map((g, i) => {
    const a = (m.widths[i]! * label.scale) / 2,
      b = (m.height * label.scale) / 2;
    const cos = Math.cos(g.rotation),
      sin = Math.sin(g.rotation);
    return [
      [-a, -b],
      [a, -b],
      [a, b],
      [-a, b],
    ].map(([u, v]) => ({ x: g.x + u! * cos - v! * sin, y: g.y + u! * sin + v! * cos }));
  });
}

/** Separating-axis test of two convex quadrilaterals. */
function intersects(p: Vec2[], q: Vec2[]) {
  for (const shape of [p, q])
    for (let i = 0; i < 4; i++) {
      const a = shape[i]!,
        b = shape[(i + 1) % 4]!;
      const axis = { x: a.y - b.y, y: b.x - a.x };
      const project = (s: Vec2[]) => s.map((v) => v.x * axis.x + v.y * axis.y);
      const [pp, qq] = [project(p), project(q)];
      if (Math.max(...pp) <= Math.min(...qq) || Math.max(...qq) <= Math.min(...pp)) return false;
    }
  return true;
}

function expectGoodPlacement(
  city: CompiledCity,
  source: CityGeometry,
  v: LabelView,
  hidden: Occluders[] = [],
) {
  const placed = place(city, source, v, hidden);
  // Deterministic for a camera.
  expect(place(city, source, v, hidden)).toEqual(placed);
  // No two labels overlap on screen.
  const boxes = placed.map(glyphBoxes);
  const overlaps: string[] = [];
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++)
      if (boxes[i]!.some((p) => boxes[j]!.some((q) => intersects(p, q))))
        overlaps.push(`${placed[i]!.label.candidate.key} / ${placed[j]!.label.candidate.key}`);
  expect(overlaps).toEqual([]);
  // Upright on screen: every label reads left to right.
  const limit = Math.PI / 2 + labelRules.maxLabelTurn / 2;
  for (const { label, anchor, offsets } of placed) {
    expect(label.glyphs.at(-1)!.x - label.glyphs[0]!.x, label.candidate.key).toBeGreaterThan(-1e-9);
    for (const g of label.glyphs) expect(Math.abs(g.rotation)).toBeLessThanOrEqual(limit);
    // The anchor is in front of the camera, and a street's middle glyph sits on its projection.
    const p = v.camera.worldToLocal(v.camera.position.clone().set(anchor.x, anchor.h, anchor.y));
    expect(p.z).toBeLessThan(0);
    const middle = offsets[Math.floor(offsets.length / 2)]!;
    if (label.candidate.kind === 'street') expect(Math.hypot(middle.x, middle.y)).toBeLessThan(1);
  }
  return placed;
}

const names = (placed: Placed3D[], kind = 'street') =>
  placed.filter((p) => p.label.candidate.kind === kind).map((p) => p.label.candidate.text);

unitTest('V183 3D labels are deterministic, collision-free and upright for fixed cameras', () => {
  const { compiled, city } = town();
  for (const [distance, pitch, bearing] of [
    [300, 55, 0],
    [300, 55, 180],
    [500, 30, 90],
    [150, 20, 30],
    [700, 70, 0],
  ] as const) {
    const placed = expectGoodPlacement(
      compiled,
      city,
      view({ x: 600, y: -60 }, distance, pitch, bearing),
    );
    expect(names(placed).length, `${distance} m ${pitch} deg ${bearing} deg`).toBeGreaterThan(0);
  }
});

unitTest(
  'V183 a street reads left to right from either side, and fits where it is wide enough',
  () => {
    const { compiled, city } = town();
    // Hauptstraße runs west. From the south east is right on screen: the label reads against the
    // road's direction. From the north the screen is turned half a circle: it reads along it.
    for (const bearing of [0, 180]) {
      const placed = place(compiled, city, view({ x: 600, y: 0 }, 250, 50, bearing));
      const label = placed.find((p) => p.label.candidate.text === 'Hauptstraße')!;
      expect(label, `bearing ${bearing}`).toBeDefined();
      const { glyphs } = label.label;
      expect(glyphs.at(-1)!.x).toBeGreaterThan(glyphs[0]!.x);
      expect(Math.abs(glyphs[0]!.rotation)).toBeLessThan(0.05);
    }
    // Seen from 3 km, the 6 m residential streets are too narrow on screen for their names; the
    // 10.5 m primary still carries its own, and closer in both do.
    const far = place(compiled, city, view({ x: 600, y: -60 }, 3000, 80));
    expect(names(far).some((n) => n.startsWith('Weg'))).toBe(false);
    const near = place(compiled, city, view({ x: 600, y: -60 }, 400, 80));
    expect(names(near)).toContain('Hauptstraße');
    expect(names(near).some((n) => n.startsWith('Weg'))).toBe(true);
    // The place's name sits at its point.
    const rathaus = near.find((p) => p.label.candidate.text === 'Rathaus')!;
    expect(rathaus.anchor.x).toBe(400);
    expect(rathaus.anchor.y).toBe(80);
    // Labels on a camera looking away from the town: none.
    expect(place(compiled, city, view({ x: 600, y: 3000 }, 100, 10, 0))).toEqual([]);
  },
);

unitTest(
  'V183 a city whose labels were dropped half set leaves no names with the city given again',
  async () => {
    const { compiled, city } = town();
    // Another town, with other street names.
    const b = buildCity('labels-other', 1);
    const [west, east] = [b.node(0, 0), b.node(400, 0)];
    for (const road of b.street(west, east)) road.name = 'Andere Gasse';
    const other = compile(b.city);
    if (!other.ok) throw Error('compile');
    const atlas: LabelAtlas = {
      measure,
      glyph: () => ({ x: 0, y: 0, width: 10, height: 18 }),
      width: 1024,
      height: 256,
      texture: new Texture(),
      upload: () => {},
    };
    const loaded = Promise.resolve(atlas);
    const settled = (labels: Labels3D) => {
      const v = view({ x: 600, y: -60 }, 300, 55);
      labels.update(v, 0);
      for (let frame = 1; frame <= settleFrames; frame++) labels.update(v, settleMs + frame);
      return labels.counts;
    };
    const fresh = new Labels3D(loaded),
      disturbed = new Labels3D(loaded);
    await loaded;
    fresh.setCity(compiled, city, cityHeights(compiled, city));
    disturbed.setCity(compiled, city, cityHeights(compiled, city));
    // The other town's build stops at its first pause and is dropped, as when a build is replaced.
    disturbed.cityParts(other.compiled, b.city, cityHeights(other.compiled, b.city)).next();
    disturbed.setCity(compiled, city, cityHeights(compiled, city));
    const want = settled(fresh);
    expect(want.street).toBeGreaterThan(0);
    expect(settled(disturbed)).toEqual(want);
  },
);

unitTest(
  'V183 3D labels place once the camera settles, never while it is still, and hide with their layers',
  async () => {
    const { compiled, city } = town();
    const atlas: LabelAtlas = {
      measure,
      glyph: () => ({ x: 0, y: 0, width: 10, height: 18 }),
      width: 1024,
      height: 256,
      texture: new Texture(),
      upload: () => {},
    };
    const loaded = Promise.resolve(atlas);
    const labels = new Labels3D(loaded);
    await loaded;
    labels.setCity(compiled, city, cityHeights(compiled, city));
    const v = view({ x: 600, y: -60 }, 300, 55);
    // The first sight of a camera starts the wait; the camera then has to stay put for
    // `settleMs` and `settleFrames` frames.
    expect(labels.update(v, 0)).toBe(false);
    expect(labels.update(v, settleMs - 1)).toBe(false);
    for (let frame = 2; frame < settleFrames; frame++)
      expect(labels.update(v, settleMs + frame)).toBe(false);
    expect(labels.update(v, settleMs + settleFrames)).toBe(true);
    const counts = labels.counts;
    expect(counts.street).toBeGreaterThan(0);
    expect(counts.glyphs).toBeGreaterThan(counts.street);
    expect(labels.group.visible).toBe(true);
    // A still camera never places again.
    for (let t = 1; t <= 10; t++) expect(labels.update(v, settleMs + 100 * t)).toBe(false);
    // A moving camera waits until it stops, also when frames are slow: the frame after a
    // camera change keeps the labels as they were.
    const moved = view({ x: 650, y: -60 }, 300, 55);
    expect(labels.update(moved, 2000)).toBe(false);
    for (let frame = 1; frame < settleFrames; frame++)
      expect(labels.update(moved, 2000 + 500 * frame)).toBe(false);
    expect(labels.update(moved, 2000 + 500 * settleFrames)).toBe(true);
    // TASK-192: while the camera moves on, the glyphs lie on the ground without placing, street
    // glyphs on their roads.
    const orbit = view({ x: 650, y: -60 }, 260, 45, 40);
    expect(labels.update(orbit, 4000)).toBe(false);
    const attribute = (name: string) =>
      (labels.group.children[0] as Mesh).geometry.getAttribute(name) as InstancedBufferAttribute;
    const anchor = attribute('anchor'),
      box = attribute('box');
    let k = 0;
    for (const p of labels.labels) {
      const poses = glyphsOnGround(p, orbit);
      p.label.glyphs.forEach((g, i) => {
        if (g.char.trim() === '') return;
        expect(anchor.getX(k)).toBeCloseTo(poses[i]!.at.x, 2);
        expect(anchor.getZ(k)).toBeCloseTo(poses[i]!.at.y, 2);
        expect(anchor.getW(k)).toBeCloseTo(poses[i]!.angle, 5);
        // At the size in metres it was placed at.
        expect(poses[i]!.mpp).toBe(p.mpp);
        expect(box.getZ(k) / p.mpp).toBeLessThan(400);
        k++;
      });
    }
    expect(k).toBe(labels.counts.glyphs);
    // At the camera they were placed for, street glyphs lie on their placed road points.
    for (const p of labels.labels)
      glyphsOnGround(p, moved).forEach((g, i) => {
        expect(g.mpp).toBeCloseTo(p.mpp, 9);
        if (p.along) {
          expect(g.at.x).toBeCloseTo(p.along.placed[i]!.at.x, 6);
          expect(g.at.y).toBeCloseTo(p.along.placed[i]!.at.y, 6);
        }
      });
    // The label layers hide them and show them again as they were.
    const all = { roadNames: true, placeNames: true, stopNames: true, stationNames: true };
    const none = { roadNames: false, placeNames: false, stopNames: false, stationNames: false };
    const shown = labels.labels;
    expect(labels.setLayers(none)).toBe(true);
    expect(labels.group.visible).toBe(false);
    expect(labels.counts).toEqual({
      street: 0,
      station: 0,
      stop: 0,
      place: 0,
      landform: 0,
      glyphs: 0,
    });
    expect(labels.labels).toEqual([]);
    expect(labels.update(moved, 5000)).toBe(false);
    expect(labels.setLayers(all)).toBe(true);
    expect(labels.setLayers(all)).toBe(false);
    expect(labels.group.visible).toBe(true);
    expect(labels.labels).toBe(shown);
    // Each layer holds one kind: without road names the next placement has no street.
    expect(labels.setLayers({ ...all, roadNames: false })).toBe(true);
    expect(labels.update(orbit, 6000, true)).toBe(true);
    expect(labels.labels.some((p) => p.label.candidate.kind === 'street')).toBe(false);
    expect(labels.counts.street).toBe(0);
    labels.destroy();
  },
);

unitTest('V192 a street behind a building block carries no label until the camera sees it', () => {
  const { compiled, city } = town();
  // Weg 600 runs north from Hauptstraße (y = 0) to y = -300. A 30 m block stands just east of
  // it along its whole length.
  city.context = { features: [block(615, -315, 700, -8, 30)] };
  const hidden = occluders(compiled, city);
  const weg = (placed: Placed3D[]) => placed.filter((p) => p.label.candidate.text === 'Weg 600');
  // From the east at street level, the block hides the street.
  const east = view({ x: 600, y: -150 }, 150, 10, 90);
  expect(weg(place(compiled, city, east))).not.toEqual([]);
  expect(weg(place(compiled, city, east, hidden))).toEqual([]);
  // From the west, or from above, the camera sees it, and its name is back.
  for (const v of [view({ x: 600, y: -150 }, 150, 10, 270), view({ x: 600, y: -150 }, 400, 75, 90)])
    expect(weg(place(compiled, city, v, hidden))).not.toEqual([]);
  // Whatever is placed lies on visible road: every glyph's sight line is clear.
  for (const v of [east, view({ x: 600, y: -150 }, 400, 30, 60)]) {
    const eye = { x: v.camera.position.x, y: v.camera.position.z, h: v.camera.position.y };
    for (const p of place(compiled, city, v, hidden))
      for (const g of p.along?.placed ?? [])
        expect(hidden.some((o) => o.blocked(eye, g.at.x, g.at.y, g.at.h + 0.5))).toBe(false);
  }
  // A place inside its own building keeps its name; behind another one it loses it.
  city.context = { features: [block(380, 60, 420, 100, 20)] };
  const own = occluders(compiled, city);
  const rathaus = (v: LabelView, h: Occluders[]) =>
    place(compiled, city, v, h).some((p) => p.label.candidate.text === 'Rathaus');
  const south = view({ x: 400, y: 0 }, 300, 12, 0);
  expect(rathaus(south, own)).toBe(true);
  city.context = { features: [block(370, 120, 430, 160, 40)] };
  expect(rathaus(south, [])).toBe(true);
  expect(rathaus(south, occluders(compiled, city))).toBe(false);
});

unitTest('V192 street labels stay on their roads and upright through a scripted orbit', () => {
  const { compiled, city } = town();
  const candidates = labelCandidates(compiled, city);
  const target = { x: 600, y: -60 };
  const start = view(target, 300, 55, 0);
  const placed = place(compiled, city, start).filter((p) => p.along);
  expect(placed.length).toBeGreaterThan(2);
  // At the placement camera the glyphs are where placement put them.
  for (const p of placed)
    glyphsOnScreen(p, start).forEach((g, i) => {
      const q = p.label.glyphs[i]!;
      expect(Math.hypot(g.x - q.x, g.y - q.y)).toBeLessThan(0.01);
      expect(Math.abs(Math.sin(g.rotation - q.rotation))).toBeLessThan(1e-6);
      expect(Math.cos(g.rotation - q.rotation)).toBeGreaterThan(0);
      expect(g.scale).toBeCloseTo(1, 9);
    });
  // Half a turn round the target while pitching down and closing in, in 15 degree steps.
  for (let step = 1; step <= 12; step++) {
    const v = view(target, 300 - 10 * step, 55 - 2 * step, 15 * step);
    for (const p of placed) {
      const line = candidates.find((c) => c.key === p.label.candidate.key)!;
      if (line.kind !== 'street') throw Error('street');
      // The road on screen, in front of the camera.
      const road: Vec2[] = [];
      for (let k = 1; k < line.line.length; k++)
        for (let t = 0; t < 1; t += 0.01) {
          const a = line.line[k - 1]!,
            b = line.line[k]!;
          const q = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, h: 0 };
          if (depth(v, q) > v.camera.near) road.push(toScreen(v, q.x, q.y, 0));
        }
      const glyphs = glyphsOnScreen(p, v);
      if (glyphs.some((g) => g.scale === 0)) continue;
      for (const g of glyphs) {
        // On the road's line on screen, turned along it.
        const { away, direction } = nearestOnPolyline(road, g);
        expect(away, `${p.label.candidate.key} at ${15 * step} deg`).toBeLessThan(0.5);
        expect(
          Math.abs(Math.cos(g.rotation) * direction.y - Math.sin(g.rotation) * direction.x),
        ).toBeLessThan(0.02);
        // Sized for its distance: as placed, scaled by how much nearer it is.
        expect(g.scale).toBeCloseTo(depth(start, g.at) / depth(v, g.at), 6);
      }
      // Upright: it reads left to right, flipping once the road turns past upright.
      const first = glyphs[0]!,
        last = glyphs.at(-1)!;
      expect(last.x - first.x).toBeGreaterThan(
        -0.11 * Math.hypot(last.x - first.x, last.y - first.y),
      );
    }
  }
  // From the far side, Hauptstraße reads the other way round along the same road.
  const hauptstrasse = placed.find((p) => p.label.candidate.text === 'Hauptstraße')!;
  const turned = glyphsOnScreen(hauptstrasse, view(target, 180, 31, 180));
  expect(turned.at(-1)!.x).toBeGreaterThan(turned[0]!.x);
});

/** Whether every placed glyph, and every point label's point, has a clear sight line. */
function allSeen(placed: Placed3D[], v: LabelView, hidden: Occluders[]) {
  const eye = { x: v.camera.position.x, y: v.camera.position.z, h: v.camera.position.y };
  return placed.every((p) =>
    p.along
      ? p.along.placed.every(
          ({ at }) => !hidden.some((o) => o.blocked(eye, at.x, at.y, at.h + 0.5)),
        )
      : !hidden.some((o) => o.blocked(eye, p.anchor.x, p.anchor.y, p.anchor.h, true)),
  );
}

unitTest('V195 a street hidden for most of its length keeps its name where it shows', () => {
  const { compiled, city } = town();
  // Weg 600 runs north from Hauptstraße (y = 0) to y = -300, its anchors every 25 m from
  // y = -150. Two 30 m blocks east of it leave a gap between the anchors at y = -125 and -100.
  const gap = (from: number, to: number) => [
    block(615, -315, 700, from, 30),
    block(615, to, 700, -8, 30),
  ];
  const east = view({ x: 600, y: -112.5 }, 150, 10, 90);
  const weg = (features: ContextFeature[]) => {
    city.context = { features };
    const hidden = occluders(compiled, city);
    const placed = expectGoodPlacement(compiled, city, east, hidden);
    expect(allSeen(placed, east, hidden)).toBe(true);
    return placed.filter((p) => p.label.candidate.text === 'Weg 600' && p.inView);
  };
  // Through a 32 m gap the camera sees enough of the street for its name at its size in metres
  // (`labelMetres`): it runs there, on road the camera sees.
  const shown = weg(gap(-129, -97));
  expect(shown).toHaveLength(1);
  const { label, along, mpp } = shown[0]!;
  for (const { at } of along!.placed) {
    expect(at.y).toBeGreaterThan(-131);
    expect(at.y).toBeLessThan(-95);
  }
  // Its em is 0.8 of the 6 m carriageway, whatever the camera.
  expect(label.scale * labelFonts[label.candidate.style].sizePx * mpp).toBeCloseTo(
    labelMetres.street * 6,
    0,
  );
  // Through a 17 m gap it does not fit at its size, and no smaller size is tried; behind one
  // block it stays unnamed.
  expect(weg(gap(-121, -104))).toEqual([]);
  expect(weg([block(615, -315, 700, -8, 30)])).toEqual([]);
});

unitTest('V195 a hidden place moves to open ground of its own area that the camera sees', () => {
  const { city } = town();
  const rathaus = Object.values(city.places).find((p) => p.name === 'Rathaus')!;
  rathaus.shape = {
    kind: 'polygon',
    ring: [
      { x: 300, y: 60 },
      { x: 500, y: 60 },
      { x: 500, y: 140 },
      { x: 300, y: 140 },
      { x: 300, y: 60 },
    ],
  };
  const result = compile(city);
  if (!result.ok) throw Error('compile');
  const compiled = result.compiled;
  const candidates = labelCandidates(compiled, city);
  const areas = pointAreas(compiled, city, candidates);
  const heights = cityHeights(compiled, city);
  const ground = (p: Vec2) => heights.terrain.groundAt(p.x, p.y);
  const lines = sampleLines(candidates, ground);
  const south = view({ x: 400, y: 100 }, 300, 12, 0);
  const find = (features: ContextFeature[], withAreas = areas) => {
    city.context = { features };
    const hidden = occluders(compiled, city);
    const placed = placeLabels3D(candidates, lines, ground, south, measure, hidden, withAreas);
    expect(allSeen(placed, south, hidden)).toBe(true);
    return { hidden, label: placed.find((p) => p.label.candidate.text === 'Rathaus') };
  };
  // Seen, it stays at its point.
  expect(find([]).label!.anchor).toMatchObject({ x: 400, y: 100 });
  // A tower south of the area hides its point but not its ends: the name moves to the nearest
  // open ground of the area the camera sees, never inside a building.
  const tower = block(360, 150, 440, 170, 40);
  const hall = block(310, 70, 352, 130, 15);
  const { hidden, label } = find([tower, hall]);
  const { x, y, h } = label!.anchor;
  expect(x < 360 || x > 440).toBe(true);
  expect(x).toBeGreaterThanOrEqual(300);
  expect(x).toBeLessThanOrEqual(500);
  expect(y).toBeGreaterThanOrEqual(60);
  expect(y).toBeLessThanOrEqual(140);
  const eye = {
    x: south.camera.position.x,
    y: south.camera.position.z,
    h: south.camera.position.y,
  };
  expect(hidden.some((o) => o.blocked(eye, x, y, h))).toBe(false);
  expect(x >= 310 && x <= 352 && y >= 70 && y <= 130).toBe(false);
  // Without its area, or behind a wall as wide as the area, it stays hidden.
  expect(find([tower], new Map()).label).toBeUndefined();
  expect(find([block(280, 150, 520, 170, 40)]).label).toBeUndefined();
});

cityTest(
  'V183 Munich 3D labels are collision-free and upright at street level and overview',
  () => {
    const { xml, options } = fixture('munich-donnersberger');
    const imported = importOsmCached(xml, options);
    if (!imported.ok) throw Error('import');
    const result = compile(imported.city);
    if (!result.ok) throw Error('compile');
    const station = result.compiled.places.find((p) => p.kind === 'station')!.centroid;
    const { terrain } = cityHeights(result.compiled, imported.city);
    const hidden = occluders(result.compiled, imported.city);
    // TASK-183's street camera, then around the S-Bahn station.
    const counts = (
      [
        [{ x: 165, y: -330 }, 213, 20, 0],
        [station, 180, 35, 20],
        [station, 700, 55, 0],
        [station, 2500, 60, 200],
      ] as const
    ).map(([target, distance, pitch, bearing]) => {
      const v = view(target, distance, pitch, bearing, terrain.groundAt(target.x, target.y));
      const t0 = performance.now();
      place(result.compiled, imported.city, v);
      const t1 = performance.now();
      const placed = expectGoodPlacement(result.compiled, imported.city, v, hidden);
      const t2 = performance.now();
      console.log(
        'TIMING',
        distance,
        (t1 - t0).toFixed(1),
        ((t2 - t1) / 2).toFixed(1),
        placed.length,
        place(result.compiled, imported.city, v).length,
      );
      // Every street glyph stands on road the camera sees, every point label on a seen point.
      expect(allSeen(placed, v, hidden)).toBe(true);
      return placed.reduce<Record<string, number>>(
        (n, p) => ({ ...n, [p.label.candidate.kind]: (n[p.label.candidate.kind] ?? 0) + 1 }),
        {},
      );
    });
    // Names are a fixed size on the ground (plan v2): the streets read at street level and from
    // 700 m, and are too small to read from the overview, where none is placed.
    for (const n of counts.slice(0, 3)) expect(n.street).toBeGreaterThan(0);
    expect(counts[3]!.street).toBeUndefined();
    // There the station shows as its icon chip (plan v2 step 3): in 3D a station is an icon.
    const overview = view(station, 2500, 60, 200, terrain.groundAt(station.x, station.y));
    const stations = iconCandidates(result.compiled, imported.city).filter(
      (c) => c.kind === 'station',
    );
    const ground = (p: Vec2) => terrain.groundAt(p.x, p.y);
    expect(placeIcons(stations, overview, ground, hidden, new Occupancy())).toHaveLength(1);
  },
);

unitTest(
  'V183 a place name lies flat on an arc and turns half round rather than read upside down',
  () => {
    const placed = (kind: 'place' | 'station', angle: number) =>
      ({
        label: { candidate: { kind, text: 'Altstadt' } },
        anchor: { x: 100, y: 50, h: 4 },
        offsets: [-30, -10, 10, 30].map((x) => ({ x, y: 0 })),
        inView: true,
        mpp: 0.5,
        angle,
      }) as unknown as Parameters<typeof glyphsOnGround>[0];
    const camera = new PerspectiveCamera();
    camera.updateMatrixWorld();
    const v = { camera, width: 800, height: 600 };
    // The default camera's right axis is +x.
    const arc = glyphsOnGround(placed('place', 0), v);
    // Symmetric about the anchor, the ends lower (+y here) than the middle, turned along the arc.
    expect(arc[0]!.at.x).toBeCloseTo(200 - arc[3]!.at.x, 6);
    expect(arc[0]!.at.y).toBeCloseTo(arc[3]!.at.y, 6);
    expect(arc[0]!.at.y).toBeGreaterThan(arc[1]!.at.y);
    expect(arc[3]!.angle - arc[0]!.angle).toBeCloseTo(0.45, 6);
    expect(arc.every((g) => g.at.h === 4)).toBe(true);
    // A station reads straight, 0.5 m per pixel apart.
    const straight = glyphsOnGround(placed('station', 0), v);
    expect(straight.map((g) => g.at.x)).toEqual([85, 95, 105, 115]);
    expect(straight.every((g) => g.angle === 0 && g.at.y === 50)).toBe(true);
    // Placed facing the other way, it turns half round about its anchor.
    const turned = glyphsOnGround(placed('station', Math.PI), v);
    turned.forEach((g, i) => expect(g.at.x).toBeCloseTo(straight[i]!.at.x, 6));
    expect(Math.cos(turned[0]!.angle)).toBeCloseTo(1, 6);
  },
);

unitTest('V183 glyphs are stored as signed distance fields, 0.5 on their outline', () => {
  // A 10 px square in a 30 px cell, its edges half covered.
  const size = 30;
  const coverage = new Float64Array(size * size);
  for (let y = 10; y < 20; y++)
    for (let x = 10; x < 20; x++)
      coverage[y * size + x] = x === 10 || x === 19 || y === 10 || y === 19 ? 0.5 : 1;
  const field = signedDistances(coverage, size, size, 6);
  const at = (x: number, y: number) => field[y * size + x]!;
  // On the outline, inside by up to 4.5 px, and outside falling to 0 beyond the spread.
  expect(at(10, 15)).toBeCloseTo(0.5, 6);
  expect(at(15, 15)).toBeCloseTo(0.5 + 4.5 / 12, 1);
  expect(at(7, 15)).toBeCloseTo(0.5 - 3 / 12, 1);
  expect(at(0, 15)).toBe(0);
  // Symmetric, and falling steadily away from the middle.
  expect(at(15, 12)).toBeCloseTo(at(15, 17), 6);
  for (let x = 1; x < 15; x++) expect(at(x, 15)).toBeGreaterThanOrEqual(at(x - 1, 15));
});

unitTest('V183 a damped camera drifting below a pixel a frame lets the labels settle', async () => {
  const { compiled, city } = town();
  const atlas: LabelAtlas = {
    measure,
    glyph: () => ({ x: 0, y: 0, width: 10, height: 18 }),
    width: 1024,
    height: 256,
    texture: new Texture(),
    upload: () => {},
  };
  const loaded = Promise.resolve(atlas);
  const labels = new Labels3D(loaded);
  await loaded;
  labels.setCity(compiled, city, cityHeights(compiled, city));
  // The camera eases towards x = 600 like damped controls, by a tenth of the rest each frame.
  let x = 640;
  let placedAt = -1;
  for (let frame = 0; frame < 200 && placedAt < 0; frame++) {
    x += (600 - x) * 0.1;
    if (labels.update(view({ x, y: -60 }, 300, 55), frame * 16)) placedAt = frame;
  }
  // Placed once the drift falls below `stillPx`, long before it ends (below 1e-4 m after some
  // 120 frames).
  expect(placedAt).toBeGreaterThan(0);
  expect(placedAt).toBeLessThan(80);
  expect(labels.counts.street).toBeGreaterThan(0);
});

unitTest(
  'V183 stations and stops are icon chips: one per stop name, placed before the names, hidden zoomed out',
  async () => {
    const stop = (id: string, name: string, x: number, y: number) =>
      ({ id, name, kind: 'road', pos: { x, y } }) as const;
    const city = {
      places: [],
      rail: { platforms: [], tramStops: [] },
      transit: {
        stops: [
          // Both sides of the road, one name: one chip between them.
          stop('a1', 'Markt', 300, 10),
          stop('a2', 'Markt', 300, -10),
          // The same name across town is another stop.
          stop('b', 'Markt', 900, 0),
          stop('c', 'Rathaus', 600, 0),
        ],
      },
    } as unknown as CompiledCity;
    const icons = iconCandidates(city, { places: {} } as unknown as CityGeometry);
    expect(icons.map((c) => [c.name, c.pos.x, c.pos.y, c.glyphs.join()])).toEqual([
      ['Markt', 300, 0, 'bus'],
      ['Markt', 900, 0, 'bus'],
      ['Rathaus', 600, 0, 'bus'],
    ]);
    expect(iconSize({ glyphs: ['tram', 'bus'] }).width).toBeGreaterThan(iconSize(icons[0]!).width);
    // Icons go first on the shared grid; a stop too far away for its chip is not placed.
    const near = view({ x: 600, y: 0 }, 700, 55);
    const occupied = new Occupancy();
    const placed = placeIcons(icons, near, () => 0, [], occupied);
    expect(placed.map((p) => p.candidate.key)).toEqual(icons.map((c) => c.key));
    const at = near.width / 2;
    expect(occupied.free([at - 2, near.height / 2 - 2, at + 2, near.height / 2 + 2])).toBe(false);
    expect(
      placeIcons(icons, view({ x: 600, y: 0 }, 4000, 55), () => 0, [], new Occupancy()),
    ).toEqual([]);
    // Labels3D counts its icons as its stations and stops; names are text only.
    const { compiled, city: source } = town();
    const labels = new Labels3D(
      Promise.resolve({
        measure,
        glyph: () => ({ x: 0, y: 0, width: 10, height: 18 }),
        width: 1024,
        height: 256,
        texture: new Texture(),
        upload: () => {},
      }),
    );
    await Promise.resolve();
    labels.setCity(compiled, source, cityHeights(compiled, source));
    const v = view({ x: 600, y: -60 }, 300, 55);
    labels.update(v, 0, true);
    expect(
      labels.labels.every(
        (p) => p.label.candidate.kind === 'street' || p.label.candidate.kind === 'place',
      ),
    ).toBe(true);
    expect(labels.counts.station + labels.counts.stop).toBe(labels.icons.placed.length);
  },
);

unitTest(
  'V183 3D labels judge a moving camera by its speed, at any frame rate, and wait while it is held',
  async () => {
    const { compiled, city } = town();
    const atlas: LabelAtlas = {
      measure,
      glyph: () => ({ x: 0, y: 0, width: 10, height: 18 }),
      width: 1024,
      height: 256,
      texture: new Texture(),
      upload: () => {},
    };
    // The view moves `pxPerS` at the middle of the screen: at 300 m and 55 degrees the camera
    // stands about 246 m up, so a metre of travel is focal / height pixels.
    const distance = 300,
      pitch = 55;
    const height = distance * Math.sin((pitch * Math.PI) / 180);
    const focal = 800 / (2 * Math.tan((45 * Math.PI) / 360));
    /** How often the labels are placed while the camera travels at `pxPerS` for 2 s, stepped at
     * `fps`, after they were placed for the camera at rest (`held`: the user holds it). */
    async function placements(pxPerS: number, fps: number, held = false) {
      const loaded = Promise.resolve(atlas);
      const labels = new Labels3D(loaded);
      await loaded;
      labels.setCity(compiled, city, cityHeights(compiled, city));
      const start = { x: 600, y: -60 };
      let t = 0;
      while (!labels.update(view(start, distance, pitch), t)) t += 1000 / fps;
      labels.setInteracting(held);
      const metresPerS = (pxPerS * height) / focal;
      let placed = 0;
      for (let k = 1; k <= 2 * fps; k++) {
        t += 1000 / fps;
        const at = { x: start.x + (metresPerS * k) / fps, y: start.y };
        if (labels.update(view(at, distance, pitch), t)) placed++;
      }
      labels.setInteracting(false);
      // Released and still: placed once within the settling time.
      const end = { x: start.x + 2 * metresPerS, y: start.y };
      let after = 0;
      for (let k = 0; k < 20; k++) {
        t += 1000 / fps;
        if (labels.update(view(end, distance, pitch), t)) after++;
      }
      return { placed, after };
    }
    // Faster than still: no placement on the way at 60 fps nor at 240 (3 px a frame at 240 fps
    // is 720 px/s, which the old per-frame rule took for still and placed in the middle of).
    const fast = 2.2 * stillPxPerS;
    expect(await placements(fast, 60)).toEqual({ placed: 0, after: 1 });
    expect(await placements(fast, 240)).toEqual({ placed: 0, after: 1 });
    // Slower than still (the last of a glide): the labels may settle on the way, as before, the
    // same at both frame rates.
    const slow = 0.5 * stillPxPerS;
    const slow60 = await placements(slow, 60),
      slow240 = await placements(slow, 240);
    expect(slow240.placed).toBe(slow60.placed);
    // Held (a slow drag): never placed while held, placed once after the release.
    expect(await placements(slow, 60, true)).toEqual({ placed: 0, after: 1 });
    expect(await placements(slow, 240, true)).toEqual({ placed: 0, after: 1 });
  },
);
