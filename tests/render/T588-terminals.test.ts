import { expect, test } from 'vitest';
import type { Vec2 } from '../../src/geo/vec2';
import { terminalBuildings, withTerminals } from '../../src/render/terminals';
import { terminalGlazing } from '../../src/render3d/apron';
import { facadeKind, outlineFacts } from '../../src/render3d/context';
import { buildingVerdict, groundOf, styleBits, wallStyle } from '../../src/render3d/facade-style';
import { guessRoof } from '../../src/render3d/guessed-roofs';
import { roofFinish } from '../../src/render3d/roof-finish';
import { buildingPieces } from '../../src/render3d/roofs';
import type { ContextFeature } from '../../src/schema';
import type { Airport, Terminal } from '../../src/schema/airport';

// TASK-588: an airport's terminal buildings are drawn as terminals by one rule, whatever their
// `building` tag: a curtain wall glazed to the floor and lit through at night, a flat roof, no
// guessed pitched roofs, greening, shopfronts or house windows; their glass follows their pieces'
// walls, not the outline's height.

type Area = Extract<ContextFeature, { kind: 'area' }>;

const box = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
  { x: x0, y: y0 },
];
const building = (sub: string, ring: Vec2[], more: Partial<Area> = {}): Area => ({
  kind: 'area',
  class: 'building',
  sub,
  rings: [ring],
  ...more,
});
/** A terminal area over x 0..400, y 0..60 (open, as the schema keeps it). */
const airport: Pick<Airport, 'terminals'> = {
  terminals: {
    'tm:1': { id: 'tm:1', rings: [box(0, 0, 400, 60).slice(0, -1)], group: 0 } as Terminal,
  },
};
const marked = (features: ContextFeature[], a = airport) =>
  (terminalBuildings(features, a) as Area[]).map((f) => f.sub);

test('the rule marks terminals by tag, by terminal area and by joining one, and nothing else', () => {
  const features: ContextFeature[] = [
    // Piers tagged transportation (FRA's Terminal 1 and 2): one 29 m off the terminal area, the
    // next 30 m off that one.
    building('transportation', box(-300, 20, -29, 50)),
    building('transportation', box(-600, 20, -330, 50)),
    // A concourse tagged nothing in particular, within the terminal area.
    building('yes', box(10, 10, 390, 50)),
    // building=terminal far from the airport.
    building('terminal', box(5000, 5000, 5100, 5040)),
    // Station halls away from the terminal: a railway station, an airside workshop (Zurich's).
    building('transportation', box(3000, 0, 3100, 40)),
    building('transportation', box(-300, 200, -100, 230)),
    // Within the terminal area but tagged as something else: a car park, a canopy, a house.
    building('parking', box(20, 20, 60, 40)),
    building('roof', box(100, 20, 140, 40)),
    building('house', box(200, 20, 210, 30)),
    // Beside the terminal but neither a station hall nor within it: a hangar, an office.
    building('hangar', box(0, 70, 100, 130)),
    building('yes', box(410, 0, 450, 30)),
  ];
  expect(marked(features)).toEqual([
    'terminal',
    'terminal',
    'terminal',
    'terminal',
    'transportation',
    'transportation',
    'parking',
    'roof',
    'house',
    'hangar',
    'yes',
  ]);
  // A city without an airport section: only the tag counts (and halls joined to such a building).
  expect(marked(features, { terminals: {} })).toEqual([
    'transportation',
    'transportation',
    'yes',
    'terminal',
    'transportation',
    'transportation',
    'parking',
    'roof',
    'house',
    'hangar',
    'yes',
  ]);
  // Without a terminal anywhere the feature list is the same array, and the source the same.
  const none = [building('yes', box(0, 0, 10, 10))];
  expect(terminalBuildings(none, undefined)).toBe(none);
  const source = { context: { features: none } };
  expect(withTerminals(source)).toBe(source);
  // With terminals, the marked list is the same array each time it is asked for.
  const withAirport = { context: { features }, airport };
  expect(withTerminals(withAirport).context.features).toBe(
    withTerminals(withAirport).context.features,
  );
});

test('a curved pier counts by most of its outline, its plain parts with it, its tower not', () => {
  // A pier bending along a quarter circle of 200 m, 30 m wide: its middle lies off its own floor,
  // and off the terminal area drawn round it.
  const arc = (r: number, n = 40) =>
    Array.from({ length: n + 1 }, (_, i) => {
      const a = (i / n) * (Math.PI / 2);
      return { x: 1000 + r * Math.cos(a), y: 1000 + r * Math.sin(a) };
    });
  const ring = [...arc(200), ...arc(230).reverse()];
  ring.push(ring[0]!);
  const area: Terminal = { id: 'tm:2', rings: [ring.slice(0, -1)], group: 1 };
  const pier = building('yes', ring, {
    heightM: 69,
    parts: [
      { sub: 'structure_tower', rings: [box(1150, 1150, 1160, 1160)], heightM: 69 },
      { sub: 'yes', rings: [ring], levels: 2 },
      { sub: 'roof', rings: [box(1100, 1180, 1110, 1190)], minHeightM: 4, heightM: 4.2 },
    ],
  });
  const [out] = terminalBuildings([pier], { terminals: { 'tm:2': area } }) as Area[];
  expect(out!.sub).toBe('terminal');
  expect(out!.parts!.map((p) => p.sub)).toEqual(['structure_tower', 'terminal', 'roof']);
  // An outline mapped twice, once as a plain building with a courtyard: it goes with the hall.
  const twice = building('yes', box(-300, 20, -29, 50), {
    rings: [box(-300, 20, -29, 50), box(-250, 30, -150, 40)],
  });
  expect(marked([building('transportation', box(-300, 20, -29, 50)), twice])).toEqual([
    'terminal',
    'terminal',
  ]);
});

test('a terminal is a glass curtain wall with a flat roof, no shops, flats or house windows', () => {
  const pieceOf = (sub: string) => building(sub, box(0, 0, 18, 12), { levels: 1 });
  const fact = (sub: string) => {
    const piece = pieceOf(sub);
    return outlineFacts(
      piece,
      [piece],
      () => true,
      () => 0.6,
    );
  };
  const { kind, outline } = fact('terminal');
  expect(Math.floor(kind)).toBe(2); // curtain
  expect(facadeKind('terminal', 6, 200, false, 0.9)).toBe('curtain');
  expect(groundOf(outline)).toBe('none');
  const verdict = buildingVerdict(outline, pieceOf('terminal'), 'tile');
  expect(verdict).toMatchObject({ age: 'modern', roof: 'flat', flats: undefined });
  // The same small block tagged `yes` on commercial land is a plain building, a pitched roof
  // possible; as a terminal it keeps no guessed roof.
  expect(guessRoof(pieceOf('terminal'), 'tile', verdict)).toBeUndefined();
  expect(guessRoof(pieceOf('terminal'), 'tile')).toBeUndefined();
  const code = wallStyle(outline, pieceOf('terminal'), false, 'tile', true, verdict)[1];
  const bit = (b: number) => Math.floor(code / b) % 2 === 1;
  expect(bit(styleBits.terminal)).toBe(true);
  for (const b of ['house', 'shutters', 'apartment', 'industrial', 'bigBox'] as const)
    expect(bit(styleBits[b])).toBe(false);
  expect(Math.floor(code / styleBits.ground) % 4).toBe(0);
  // Its flat roofs: a pale membrane or metal, never green or gravel, on any seed.
  const finishes = new Set<string>();
  for (let seed = 0; seed < 400; seed++)
    finishes.add(roofFinish(pieceOf('terminal'), 'flat', 'tile', seed, 'modern').finish);
  expect([...finishes].sort()).toEqual(['membrane', 'ribbed']);
  // The rest keep their rules: a plain block is not glazed as a terminal.
  const plain = fact('yes');
  const plainCode = wallStyle(plain.outline, pieceOf('yes'), false, 'tile')[1];
  expect(Math.floor(plainCode / styleBits.terminal) % 2).toBe(0);
});

test("a terminal's glass follows its pieces' walls along their runs, not the outline's height", () => {
  // Pier H at FRA: an outline 69 m tall for the control tower, a concourse on 3 m legs.
  const h = building('terminal', box(0, 0, 300, 30), {
    heightM: 69,
    parts: [
      { sub: 'structure_tower', rings: [box(280, 5, 290, 15)], heightM: 69 },
      { sub: 'terminal', rings: [box(0, 0, 280, 30)], levels: 3, minHeightM: 3 },
    ],
  });
  expect(buildingPieces(h)).toHaveLength(2);
  const glass = terminalGlazing(airport as Airport, { features: [h] }, () => 100)!;
  const p = glass.getAttribute('position');
  let low = Infinity,
    high = -Infinity;
  for (let i = 0; i < p.count; i++)
    [low, high] = [Math.min(low, p.getY(i)), Math.max(high, p.getY(i))];
  // From 0.8 m over the legs to under the concourse's roof at 9 m, never near the tower's 69 m.
  expect(low).toBeCloseTo(103.8, 5);
  expect(high).toBeLessThan(109);
  // A curved wall of 1 m facets is glazed along nearly all its length (facets under 3 m had none).
  const n = 240,
    r = 40;
  const ring = Array.from({ length: n + 1 }, (_, i) => ({
    x: r * Math.cos((i / n) * 2 * Math.PI),
    y: r * Math.sin((i / n) * 2 * Math.PI),
  }));
  ring[n] = ring[0]!;
  const drum = building('terminal', ring, { heightM: 12 });
  const curved = terminalGlazing(airport as Airport, { features: [drum] }, () => 0)!;
  const q = curved.getAttribute('position');
  // The panes' width along the wall in their bottom row, summed: two triangles a pane piece.
  let along = 0;
  for (let i = 0; i < q.count; i += 6)
    if (Math.abs(q.getY(i) - 0.8) < 1e-6)
      along += Math.hypot(q.getX(i + 1) - q.getX(i), q.getZ(i + 1) - q.getZ(i));
  expect(along / (2 * Math.PI * r)).toBeGreaterThan(0.9);
});
