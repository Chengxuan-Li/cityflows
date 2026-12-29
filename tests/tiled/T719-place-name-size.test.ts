import { PerspectiveCamera } from 'three';
import { expect, test } from 'vitest';
import type { Vec2 } from '../../src/geo/vec2';
import { labelFonts, type Measure } from '../../src/render/labels';
import {
  glyphsOnGround,
  placeLabels3D,
  screenEm,
  screenEmRules,
  type LabelView,
} from '../../src/render3d/labels';
import {
  PLACE_NAME_KINDS,
  placeNameCandidates,
  placeNameNear,
  type PlaceName,
} from '../../src/tiled/place-names';

// TASK-719: the region's place names keep their em from far, shrink near the camera to a floor by
// their kind's importance, are never wider than a share of the view, and keep that size on screen
// while the camera moves.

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

/** Looking down at `target` from `distance` metres, `pitch` degrees over the ground. */
function view(target: Vec2, distance: number, pitch: number, width = 1600, height = 900) {
  const camera = new PerspectiveCamera(45, width / height, Math.max(0.2, distance / 10), 1e6);
  const a = (pitch * Math.PI) / 180;
  camera.position.set(target.x, distance * Math.sin(a), target.y + distance * Math.cos(a));
  camera.lookAt(target.x, 0, target.y);
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();
  return { camera, width, height } satisfies LabelView;
}
/** The map scale at the target of `view` (px a metre). */
const zoomOf = (v: LabelView, distance: number) =>
  v.height / (2 * Math.tan((v.camera.fov * Math.PI) / 360)) / distance;

const hbf = { name: 'Frankfurt (Main) Hauptbahnhof', kind: 'station' as const, size: 1 };
// The city's name 20 km west of the station's, clear of it in every view here.
/** The names as the tiled labels give them: candidates with their kinds' near sizes. */
const candidatesAt = (pos: [number, number]) => {
  const names: PlaceName[] = [
    { name: 'Frankfurt am Main', kind: 'city', pos: [pos[0] - 20_000, pos[1]], size: 750_000 },
    { ...hbf, pos },
  ];
  return placeNameCandidates(names).map((c, i) => ({ ...c, ...placeNameNear(names[i]!.kind) }));
};
/** The em on screen each name is placed at, by its text. */
function placedEms(v: LabelView) {
  const placed = placeLabels3D(candidatesAt([0, 0]), new Map(), () => 0, v, measure);
  return new Map(
    placed.map((p) => [
      p.label.candidate.text,
      p.label.scale * labelFonts[p.label.candidate.style].sizePx,
    ]),
  );
}

test('T719 a settlement keeps its em from far and shrinks near to its floor; small kinds keep theirs', () => {
  const settlements = ['city', 'town', 'suburb', 'village'] as const;
  for (const name of settlements) {
    const kind = PLACE_NAME_KINDS[name];
    const near = kind.nearZoom!,
      floor = kind.minEmPx!;
    const c = { emPx: kind.emPx, ...placeNameNear(name) };
    expect(screenEm(c, near / 4)).toBe(kind.emPx);
    expect(screenEm(c, near)).toBe(kind.emPx);
    expect(screenEm(c, near * 1.5)).toBeLessThan(kind.emPx);
    expect(screenEm(c, near * 1.5)).toBeGreaterThan(floor);
    expect(screenEm(c, 100)).toBe(floor);
  }
  // The more important the settlement, the nearer it keeps its size and the larger its floor.
  const { city, town, suburb, village } = PLACE_NAME_KINDS;
  expect(city.minEmPx).toBeGreaterThan(town.minEmPx!);
  expect(town.minEmPx).toBeGreaterThan(suburb.minEmPx!);
  expect(city.nearZoom).toBeLessThan(town.nearZoom!);
  expect(town.nearZoom).toBeLessThan(village.nearZoom!);
  // Stations, summits, quarters, hamlets and neighbourhoods keep their em at any scale.
  for (const name of ['station', 'peak', 'quarter', 'hamlet', 'neighbourhood'] as const) {
    const kind = PLACE_NAME_KINDS[name];
    expect(placeNameNear(name)).toEqual({});
    expect(screenEm({ emPx: kind.emPx, ...placeNameNear(name) }, 100)).toBe(kind.emPx);
  }
});

test('T719 placed: the far em in a region view, a station at its em at street level, capped by the view', () => {
  // A region view (0.02 px/m): both at their kinds' em, as before.
  const far = view({ x: 0, y: 0 }, 50_000, 89);
  expect(zoomOf(far, 50_000)).toBeLessThan(PLACE_NAME_KINDS.city.nearZoom!);
  const farEms = placedEms(far);
  expect(farEms.get('Frankfurt am Main')).toBeCloseTo(PLACE_NAME_KINDS.city.emPx);
  expect(farEms.get(hbf.name)).toBeCloseTo(PLACE_NAME_KINDS.station.emPx);
  // At street level (1.5 px/m, the city's band is over) the main station's name at its em.
  const street = view({ x: 0, y: 0 }, 720, 89);
  expect(zoomOf(street, 720)).toBeGreaterThan(1.4);
  const streetEms = placedEms(street);
  expect(streetEms.has('Frankfurt am Main')).toBe(false);
  expect(streetEms.get(hbf.name)).toBeCloseTo(PLACE_NAME_KINDS.station.emPx);
  // On a phone-wide view the name is no wider than its share of the view.
  const phone = view({ x: 0, y: 0 }, 50_000, 89, 390, 800);
  const em = placedEms(phone).get(hbf.name)!;
  const width = (measure(hbf.name, 'station').width / labelFonts.station.sizePx) * em;
  expect(em).toBeLessThan(PLACE_NAME_KINDS.station.emPx);
  expect(width).toBeCloseTo(screenEmRules.widthShare * 390);
});

test('T719 while the camera moves in, a name keeps its size on screen', () => {
  const district = view({ x: 0, y: 0 }, 3600, 89);
  const [placed] = placeLabels3D(
    candidatesAt([0, 0]).filter((c) => c.text === hbf.name),
    new Map(),
    () => 0,
    district,
    measure,
  );
  const emOnScreen = (v: LabelView, distance: number) => {
    const [a, b] = glyphsOnGround(placed!, v);
    // Neighbouring glyphs' distance on the ground, at the map scale of the target: the advance on
    // screen, which the measure gives as 0.6 em.
    return (Math.hypot(b!.at.x - a!.at.x, b!.at.y - a!.at.y) * zoomOf(v, distance)) / 0.6;
  };
  const before = emOnScreen(district, 3600);
  expect(before).toBeCloseTo(placed!.label.scale * labelFonts.station.sizePx, 1);
  // Five times nearer, not yet placed again: the em on screen is the rule's at that scale, not
  // five times the placed one.
  const near = view({ x: 0, y: 0 }, 720, 89);
  const c = placed!.label.candidate as Parameters<typeof screenEm>[0];
  const ratio = screenEm(c, zoomOf(near, 720)) / screenEm(c, zoomOf(district, 3600));
  expect(emOnScreen(near, 720)).toBeCloseTo(before * ratio, 1);
  expect(emOnScreen(near, 720)).toBeLessThan(before * 1.01);
});
