import type { BufferGeometry } from 'three';
import { expect, it } from 'vitest';
import type { Vec2 } from '../geo/vec2';
import type { ContextFeature } from '../schema';
import { buildContext, facadeKind, facadeKinds, hasWindows, wallRuns } from './context';
import { bareWall, fragmentTail } from './style-looks';

const rectangle = (x: number, y: number, width = 10, depth = 10): Vec2[] => [
  { x, y },
  { x: x + width, y },
  { x: x + width, y: y + depth },
  { x, y: y + depth },
  { x, y },
];

function horizontalArea(geometry: BufferGeometry, height: number) {
  const p = geometry.getAttribute('position');
  let area = 0;
  for (let i = 0; i < p.count; i += 3) {
    if (![0, 1, 2].every((j) => Math.abs(p.getY(i + j) - height) < 1e-6)) continue;
    const ax = p.getX(i + 1) - p.getX(i),
      az = p.getZ(i + 1) - p.getZ(i);
    const bx = p.getX(i + 2) - p.getX(i),
      bz = p.getZ(i + 2) - p.getZ(i);
    area += Math.abs(ax * bz - az * bx) / 2;
  }
  return area;
}

it('extrudes flat-roof buildings with height, levels and 10m fallback in that order', () => {
  const context = buildContext([
    { kind: 'area', class: 'building', rings: [rectangle(0, 0)], heightM: 17, levels: 6 },
    { kind: 'area', class: 'building', rings: [rectangle(20, 0)], levels: 4 },
    { kind: 'area', class: 'building', rings: [rectangle(40, 0)] },
  ]);
  expect(context.buildingCount).toBe(3);
  expect(context.groundCount).toBe(0);
  const p = context.buildings.getAttribute('position');
  for (const [from, height] of [
    [0, 17],
    [20, 12],
    [40, 10],
  ] as const) {
    const heights = Array.from({ length: p.count }, (_, i) => i)
      .filter((i) => p.getX(i) >= from && p.getX(i) <= from + 10)
      .map((i) => p.getY(i));
    expect(Math.min(...heights)).toBeCloseTo(0);
    expect(Math.max(...heights)).toBe(height);
    expect(horizontalArea(context.buildings, height)).toBeCloseTo(100);
  }
  context.buildings.dispose();
  context.ground.dispose();
});

it('preserves courtyard roof holes and inner walls in either ring winding', () => {
  for (const reverse of [false, true]) {
    const rings = [rectangle(0, 0), rectangle(3, 3, 4, 4)];
    if (reverse) rings.forEach((ring) => ring.reverse());
    const context = buildContext([{ kind: 'area', class: 'building', rings, heightM: 7 }]);
    expect(horizontalArea(context.buildings, 7)).toBeCloseTo(84);
    const p = context.buildings.getAttribute('position');
    const n = context.buildings.getAttribute('normal');
    const innerWall = Array.from({ length: p.count }, (_, i) => i).filter(
      (i) => p.getX(i) === 3 && p.getZ(i) >= 3 && p.getZ(i) <= 7 && n.getX(i) > 0.9,
    );
    expect(innerWall.length).toBeGreaterThan(0);
    for (const attribute of Object.values(context.buildings.attributes))
      expect(Array.from(attribute.array).every(Number.isFinite)).toBe(true);
    context.buildings.dispose();
    context.ground.dispose();
  }
});

it('keeps ground areas flat with holes, and renders rail, tram and waterway widths', () => {
  const features: ContextFeature[] = [
    { kind: 'area', class: 'water', rings: [rectangle(0, 0), rectangle(3, 3, 4, 4)] },
    {
      kind: 'line',
      class: 'rail',
      line: [
        { x: 20, y: 0 },
        { x: 30, y: 0 },
      ],
    },
    {
      kind: 'line',
      class: 'tram',
      line: [
        { x: 40, y: 0 },
        { x: 50, y: 0 },
      ],
    },
    {
      kind: 'line',
      class: 'waterway',
      widthM: 3,
      line: [
        { x: 60, y: 0 },
        { x: 70, y: 0 },
      ],
    },
  ];
  const context = buildContext(features);
  expect(context.groundCount).toBe(4);
  expect(context.buildingCount).toBe(0);
  expect(horizontalArea(context.ground, -0.025)).toBeCloseTo(84 + 7 + 4.5 + 30);
  const p = context.ground.getAttribute('position');
  const n = context.ground.getAttribute('normal');
  for (let i = 0; i < p.count; i++) {
    expect(p.getY(i)).toBeCloseTo(-0.025);
    expect(n.getY(i)).toBeCloseTo(1);
  }
  context.buildings.dispose();
  context.ground.dispose();
});

it('accepts an empty legacy city without context', () => {
  const context = buildContext([]);
  expect(context.buildingCount + context.groundCount).toBe(0);
  expect(context.buildings.getAttribute('position').count).toBe(0);
  expect(context.ground.getAttribute('position').count).toBe(0);
  context.buildings.dispose();
  context.ground.dispose();
});

it('sorts buildings into facade kinds and fits each wall segment its bays', () => {
  expect(facadeKind('church', 20, 900, false, 0.3)).toBe('church');
  expect(facadeKind('church', 8, 120, false, 0.3)).toBe('chapel');
  expect(facadeKind('chapel', 8, 400, false, 0.3)).toBe('chapel');
  expect(facadeKind('office', 40, 900, false, 0.2)).toBe('curtain');
  expect(facadeKind('office', 40, 900, false, 0.7)).toBe('ribbon');
  // TASK-546: retail has its own walls (a box's or a shop's), on the plain facade.
  expect(facadeKind('retail', 6, 900, false, 0.7)).toBe('plain');
  // Untagged: tall, or big, or big enough on commercial land; houses and flats never.
  expect(facadeKind('yes', 32, 400, false, 0.3)).not.toBe('plain');
  expect(facadeKind(undefined, 15, 2000, false, 0.3)).not.toBe('plain');
  expect(facadeKind('yes', 12, 700, true, 0.3)).not.toBe('plain');
  expect(facadeKind('yes', 12, 700, false, 0.3)).toBe('plain');
  expect(facadeKind('yes', 12, 300, true, 0.3)).toBe('plain');
  expect(facadeKind('apartments', 60, 3000, true, 0.3)).toBe('plain');

  const context = buildContext([
    {
      kind: 'area',
      class: 'building',
      sub: 'church',
      rings: [rectangle(0, 0, 30, 12)],
      heightM: 18,
    },
    { kind: 'area', class: 'building', sub: 'house', rings: [rectangle(50, 0)], heightM: 9 },
  ]);
  const facade = context.detailedBuildings.getAttribute('facade');
  const info = context.detailedBuildings.getAttribute('windowInfo');
  const position = context.detailedBuildings.getAttribute('position');
  const kinds = new Set<number>();
  for (let i = 0; i < facade.count; i++) {
    const kind = Math.floor(facade.getX(i) + 0.01);
    expect(kind).toBe(position.getX(i) < 40 ? facadeKinds.church : facadeKinds.plain);
    kinds.add(kind);
    // A wall vertex lies on its segment: at its start or end along the facade.
    if (info.getZ(i) > 0 && kind) {
      const along = info.getX(i) - facade.getZ(i);
      expect(Math.min(along, Math.abs(along - facade.getW(i)))).toBeCloseTo(0);
      expect(facade.getY(i)).toBe(18);
    }
  }
  expect(kinds).toEqual(new Set([facadeKinds.church, facadeKinds.plain]));
  context.buildings.dispose();
  context.detailedBuildings.dispose();
  context.ground.dispose();
});

it('groups wall segments into runs at shallow corners (TASK-543)', () => {
  // A rectangle: four runs, one per side.
  expect(wallRuns(rectangle(0, 0, 20, 10))).toEqual([
    [0, 20],
    [20, 10],
    [30, 20],
    [50, 10],
  ]);
  // A curved front of six facets turning 15 degrees each, then three straight sides: one run
  // for the curve, whatever the facets.
  const curve: Vec2[] = [];
  for (let k = 0; k <= 6; k++) {
    const a = (k * 15 * Math.PI) / 180;
    curve.push({ x: 20 * Math.sin(a), y: 20 - 20 * Math.cos(a) });
  }
  const end = curve[6]!;
  const ring = [...curve, { x: end.x + 10, y: end.y }, { x: end.x + 10, y: -10 }, { x: 0, y: -10 }];
  ring.push(ring[0]!);
  const runs = wallRuns(ring);
  const facet = Math.hypot(curve[1]!.x, curve[1]!.y);
  for (let i = 0; i < 6; i++) expect(runs[i]![1]).toBeCloseTo(6 * facet);
  // A ring that starts part way along a straight wall: that wall is one run through its start.
  const shifted: Vec2[] = [
    { x: 5, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 10 },
    { x: 0, y: 10 },
    { x: 0, y: 0 },
    { x: 5, y: 0 },
  ];
  const wrapped = wallRuns(shifted);
  expect(wrapped[0]).toEqual([-5, 10]);
  expect(wrapped[4]).toEqual([35, 10]);
});

it('gives walls without windows no roof finish', () => {
  // TASK-523: on a surface without windows, `facade.y` is the model city's roof finish
  // (roof-finish.ts). A windowless wall carrying its height there read as one: a 10 m shed's
  // walls drew as a green roof in a colour decoded from the wall's distance along the
  // facade, near black.
  const context = buildContext(
    [
      { kind: 'area', class: 'building', sub: 'shed', rings: [rectangle(0, 0, 6, 5)] },
      { kind: 'area', class: 'building', sub: 'garage', rings: [rectangle(20, 0)], levels: 1 },
      { kind: 'area', class: 'building', sub: 'industrial', rings: [rectangle(40, 0, 30, 20)] },
      { kind: 'area', class: 'building', sub: 'house', rings: [rectangle(80, 0)], levels: 2 },
    ],
    undefined,
    true,
    undefined,
    undefined,
    false,
    'tile',
  );
  const geometry = context.detailedBuildings;
  const facade = geometry.getAttribute('facade');
  const info = geometry.getAttribute('windowInfo');
  const normal = geometry.getAttribute('normal');
  let windowless = 0,
    windowed = 0;
  for (let i = 0; i < facade.count; i++) {
    if (Math.abs(normal.getY(i)) > 0.01) continue;
    if (info.getZ(i) > 0) windowed++;
    else {
      windowless++;
      expect(facade.getY(i)).toBe(0);
    }
  }
  // The shed's, garage's and hall's walls have no windows; the house's have.
  expect(windowless).toBe(6 * (4 + 4 + 4));
  expect(windowed).toBe(6 * 4);
  geometry.dispose();
  context.buildings.dispose();
  context.ground.dispose();
});

it('draws no windows on garages, sheds and the other single-storey outbuildings', () => {
  const building = (sub: string, levels?: number): Extract<ContextFeature, { kind: 'area' }> => ({
    kind: 'area',
    class: 'building',
    sub,
    rings: [rectangle(0, 0)],
    ...(levels !== undefined && { levels }),
  });
  for (const sub of [
    'garage',
    'garages',
    'shed',
    'carport',
    'container',
    'greenhouse',
    'shelter',
    'gazebo',
    'pavilion',
    'toilets',
    'static_caravan',
    'structure_chimney',
    'structure_chimney_idle',
    'structure_cooling_tower',
    'structure_cooling_tower_idle',
  ])
    expect(hasWindows(building(sub), 3), sub).toBe(false);
  for (const sub of ['hut', 'cabin', 'allotment_house', 'kiosk', 'outbuilding', 'conservatory'])
    expect(hasWindows(building(sub), 3), sub).toBe(true);
  expect(hasWindows(building('house'), 10)).toBe(true);
  // A hall: windowless with no storeys mapped and walls over 3 m.
  expect(hasWindows(building('industrial'), 10)).toBe(false);
  expect(hasWindows(building('industrial'), 3)).toBe(true);
  expect(hasWindows(building('industrial', 2), 6)).toBe(true);
});

it('marks the walls without windows apart from gables and roofs, for the seeded styles', () => {
  // TASK-523: the model city's and the diorama's glass-clad shades are their window grids; a wall
  // without windows takes grey concrete instead (style-looks.ts bareWall). It knows such a wall
  // by no pitch and a segment length: a gable or a roof has neither.
  const context = buildContext(
    [
      { kind: 'area', class: 'building', sub: 'garage', rings: [rectangle(0, 0, 6, 5)] },
      {
        kind: 'area',
        class: 'building',
        sub: 'shed',
        rings: [rectangle(20, 0, 8, 5)],
        roof: { shape: 'gabled' },
      },
    ],
    undefined,
    true,
    undefined,
    undefined,
    false,
    'tile',
  );
  const geometry = context.detailedBuildings;
  const facade = geometry.getAttribute('facade');
  const info = geometry.getAttribute('windowInfo');
  const normal = geometry.getAttribute('normal');
  let bare = 0,
    other = 0;
  for (let i = 0; i < facade.count; i++) {
    expect(info.getZ(i)).toBe(0);
    if (facade.getW(i) > 0 && Math.abs(normal.getY(i)) < 0.12) bare++;
    else other++;
  }
  // Four walls each, six points a wall; the rest (roofs, the shed's gables) carry no length.
  expect(bare).toBe(6 * 8);
  expect(other).toBeGreaterThan(0);
  for (let i = 0; i < facade.count; i++)
    if (facade.getW(i) > 0 && !(Math.abs(normal.getY(i)) < 0.12))
      expect(facade.getY(i)).toBeGreaterThan(0); // a roof: its finish's tone in .w
  geometry.dispose();
  context.buildings.dispose();
  context.ground.dispose();
  const part = { e: 'building', lambert: true, coloured: true } as const;
  for (const [look, concrete] of [
    ['model', 0xaba79f],
    ['diorama', 0xa9abaa],
  ] as const) {
    expect(fragmentTail(look, { ...part, windowed: true })).toContain(bareWall(concrete));
    expect(fragmentTail(look, { ...part, windowed: false })).not.toContain('bareWall');
  }
});
