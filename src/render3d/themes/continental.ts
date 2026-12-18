import type { Theme } from '.';
import { themeDetailM, type ThemedBuilding, type ThemeKit } from './extras';

// TASK-570, group A: continental historic towns. Sources and their places in
// docs/tasks/TASK-570.md, by parameter.

/** Paris under Haussmann (1853-1914), read from Paris 8e and 17e (fixtures/reference). */
const haussmann: Theme = {
  facade: {
    // Lutetian limestone ashlar, cream to grey-buff as it weathers.
    wall: { material: 'stone', colours: [0xe4d9c0, 0xddd1b6, 0xe8dfca, 0xd6c9ab, 0xcfc3a6] },
    // The ground floor and its entresol under one rusticated base (refends), about 5.4 m: two of
    // the mapped levels; shops in it on the boulevards, a carriage door and windows elsewhere.
    ground: {
      heightM: 5.4,
      levels: 2,
      rusticated: true,
      shop: {
        unitM: 5.4,
        glazingM: 3.5,
        fascia: [0x26372f, 0x5a221d],
        frame: 0x2b2e31,
      },
      base: { kind: 'base', colour: 0xd9cdb2, door: 0x33403a },
    },
    storeyM: 3.1,
    // Travées of about 2.7 m, one tall French window (porte-fenêtre) each, 1.2 m wide, on every
    // storey; the étage noble's (the first over the entresol) the tallest.
    windows: {
      widthM: 1.2,
      bayM: 2.7,
      sillM: 0.9,
      headM: 0.45,
      heightScale: [1, 0.97, 0.95, 0.9],
      frame: { widthM: 0.07, colour: 0xe8e3d6 },
      panes: [2, 4],
      french: [0, 1, 2, 3, 4, 5],
      surround: { widthM: 0.16, capM: 0.32, cap: 'lintel' },
    },
    trim: 0xece4d1,
    // A bandeau at each floor, the cornice at the top of the wall.
    courseM: 0.2,
    corniceM: 0.7,
    // Balconettes across the windows of the storeys between the two balcony lines.
    balconettes: [1, 2, 3, 4],
    // The continuous wrought-iron balconies of the 2nd and 5th étages: the first storey over the
    // entresol and the top storey under the cornice.
    balconyLines: { storeys: [0], top: true, depthM: 0.75, rail: 0x25282a, slab: 0xe2d8c1 },
  },
  roof: {
    // Zinc on the brisis and terrasson (some slate on the brisis); flat roofs behind in zinc.
    pitched: { metal: 0.8, slate: 0.2 },
    mansard: { metal: 0.8, slate: 0.2 },
    flat: { metal: 0.6, bitumen: 0.25, gravel: 0.15 },
    colours: { metal: [0x8a9196, 0x7d858b, 0x949ba0, 0x868c8f], slate: [0x50555c, 0x5a5f66] },
    // A lucarne over each travée; the stacks are the theme's own (on the party walls).
    items: { chimney: 0, dormer: 1.2, window: 0.15, dormerBayM: 2.7 },
  },
  extras: chimneyStacks,
};

/** Paris's souches: a stack on each party wall, a little inside it, from the wall's top to 1 to
 * 1.6 m over the roof, in render or brick, a row of terracotta pots (mitrons) along it. */
function chimneyStacks(b: ThemedBuilding, kit: ThemeKit) {
  const top = b.base + b.topM;
  const foot = b.base + b.low + b.wallM - 0.3;
  if (top - foot < 1.5) return;
  for (const wall of b.walls) {
    if (wall.kind !== 'party' || wall.length < 5) continue;
    const k = wall.bays.length + wall.length;
    const len = Math.min(4.2, Math.max(1.6, 0.25 * wall.length)) * (0.8 + 0.4 * b.hash(k));
    const u = wall.length * (0.35 + 0.3 * b.hash(k + 1));
    const c = kit.at(wall, u, -0.45);
    const high = top + 1 + 0.6 * b.hash(k + 2);
    const colour = b.hash(k + 3) < 0.7 ? 0xd3c7ae : 0x9a5a45;
    kit.box(c.x, foot, c.y, wall.angle, { along: len, up: high - foot, across: 0.7 }, colour);
    kit.box(c.x, high, c.y, wall.angle, { along: len + 0.1, up: 0.08, across: 0.8 }, 0xbdb3a0);
    if (b.distanceM > themeDetailM) continue;
    const pots = Math.max(2, Math.floor(len / 0.34));
    for (let i = 0; i < pots; i++) {
      const p = kit.at(wall, u - len / 2 + (i + 0.5) * (len / pots), -0.45);
      kit.cylinder(p.x, high + 0.08, p.y, 0.1, 0.45 + 0.15 * b.hash(k + 10 + i), 0xb0633f);
    }
  }
}

export const continental = {
  /** Stub: group A writes it (docs/tasks/TASK-570.md). */
  medieval: {},
  haussmann,
} satisfies Record<'medieval' | 'haussmann', Theme>;
