import { PerspectiveCamera, Texture } from 'three';
import { expect, test } from 'vitest';
import type { Vec2 } from '../../src/geo/vec2';
import { labelFonts, type LabelCandidate, type Measure } from '../../src/render/labels';
import {
  Labels3D,
  Occluders,
  settleFrames,
  settleMs,
  type LabelAtlas,
  type LabelView,
  type PreparedLabels,
} from '../../src/render3d/labels';
import { placeNameCandidates, placeNameNear, type PlaceName } from '../../src/tiled/place-names';

// TASK-719: after a camera jump the tiles change before the labels are placed again; the labels
// of the old camera must not be kept (with that camera's screen boxes) beside the new placement,
// which put the same name at a second place on the ground.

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
const atlas: LabelAtlas = {
  measure,
  glyph: () => ({ x: 0, y: 0, width: 10, height: 18 }),
  width: 1024,
  height: 256,
  texture: new Texture(),
  upload: () => {},
};

/** Looking north at `target` from `distance` metres, `pitch` degrees over the ground. */
function view(target: Vec2, distance: number, pitch: number): LabelView {
  const width = 1600,
    height = 900;
  const camera = new PerspectiveCamera(45, width / height, Math.max(0.2, distance / 10), 1e6);
  const a = (pitch * Math.PI) / 180;
  camera.position.set(target.x, distance * Math.sin(a), target.y + distance * Math.cos(a));
  camera.lookAt(target.x, 0, target.y);
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();
  return { camera, width, height };
}

const names: PlaceName[] = [
  { name: 'Frankfurt (Main) Hauptbahnhof', kind: 'station', pos: [0, 0], size: 1 },
  { name: 'Hauptbahnhof (tief)', kind: 'station', pos: [40, -120], size: 0 },
  { name: 'Bahnhofsviertel', kind: 'quarter', pos: [400, -300], size: 0 },
];
/** What the tiled labels hub gives `apply`: the names alone, nothing hiding them. */
function prepared(): PreparedLabels {
  const candidates: LabelCandidate[] = placeNameCandidates(names).map((c, i) => ({
    ...c,
    ...placeNameNear(names[i]!.kind),
  }));
  return {
    all: candidates,
    candidates,
    areas: new Map(),
    pointHeight: () => 0,
    lines: new Map(),
    buildings: new Occluders([]),
    decks: new Occluders([]),
  } as unknown as PreparedLabels;
}
const everywhere = {
  minX: -Infinity,
  minY: -Infinity,
  maxX: Infinity,
  maxY: Infinity,
  centre: { x: 0, y: 0 },
};
/** Frames of a still camera from `t0` until the labels are placed. */
function settle(labels: Labels3D, v: LabelView, t0: number) {
  for (let t = t0; t < t0 + settleMs + 100 * settleFrames; t += 20)
    if (labels.update(v, t)) return t;
  throw new Error('never placed');
}
const texts = (labels: Labels3D) => labels.labels.map((l) => l.label.candidate.text).sort();

test('T719 a name never shows twice after a jump, when new tiles come before the placement', async () => {
  const loaded = Promise.resolve(atlas);
  const labels = new Labels3D(loaded);
  await loaded;
  // Placed at the opening view (about 0.6 px/m), then the tiles change while it is still: those
  // labels are placed for this camera and kept across the swap, each name once.
  const opening = view({ x: 300, y: 200 }, 1800, 50);
  labels.apply(prepared(), everywhere);
  let t = settle(labels, opening, 0);
  labels.apply(prepared(), everywhere);
  t = settle(labels, opening, t + 20);
  const first = texts(labels);
  expect(first.length).toBeGreaterThan(1);
  expect(new Set(first).size).toBe(first.length);
  // The jump to the Hbf at street scale: the old labels lie on as they were while the camera has
  // not settled, and new tiles come in before the next placement.
  const street = view({ x: 0, y: 0 }, 720, 50);
  expect(labels.update(street, t + 20)).toBe(false);
  labels.apply(prepared(), everywhere);
  settle(labels, street, t + 40);
  const after = texts(labels);
  expect(new Set(after).size).toBe(after.length);
  // Every label is placed for this camera: none keeps the old camera's metres a pixel.
  for (const l of labels.labels) expect(l.mpp).toBeLessThan(1.2);
});
