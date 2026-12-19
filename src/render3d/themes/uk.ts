import type { Theme } from '.';
import { themeDetailM, type ThemedBuilding, type ThemeKit, type ThemeWall } from './extras';

// TASK-573, group C: the UK (docs/tasks/TASK-573.md has each parameter's source; the written places
// are bench/judge/places/{uk-terrace,back-to-back,uk-postwar}.txt).

/** A plan segment `p` to `q` as a box `h` tall from `y`, `t` thick, centred on the segment. */
function segment(
  kit: ThemeKit,
  p: { x: number; y: number },
  q: { x: number; y: number },
  y: number,
  h: number,
  t: number,
  colour: number,
) {
  const length = Math.hypot(q.x - p.x, q.y - p.y);
  kit.box(
    (p.x + q.x) / 2,
    y,
    (p.y + q.y) / 2,
    -Math.atan2(q.y - p.y, q.x - p.x),
    { along: length, up: h, across: t },
    colour,
  );
}

/** A brick stack on each party wall, astride the ridge, with a few clay pots (a pair of stacks
 * side by side is the one stack two houses share). */
function partyStacks(b: ThemedBuilding, kit: ThemeKit, brick: readonly number[]) {
  const top = b.base + b.topM;
  const foot = b.base + b.low + b.wallM - 0.3;
  if (b.source.piece.roof?.shape === 'flat' || top - foot < 1.2) return;
  for (const wall of b.walls) {
    if (wall.kind !== 'party' || wall.length < 4) continue;
    const k = wall.length * 7 + wall.bays.length;
    const u = wall.length * (0.5 + 0.06 * (b.hash(k) - 0.5));
    const c = kit.at(wall, u, -0.3);
    const high = top + 0.9 + 0.5 * b.hash(k + 1);
    const colour = brick[Math.floor(b.hash(k + 2) * brick.length)]!;
    kit.box(c.x, foot, c.y, wall.angle, { along: 0.85, up: high - foot, across: 0.6 }, colour);
    kit.box(c.x, high, c.y, wall.angle, { along: 0.95, up: 0.08, across: 0.7 }, 0xb9b2a2);
    if (b.distanceM > themeDetailM) continue;
    const pots = 2 + Math.floor(b.hash(k + 3) * 3);
    for (let i = 0; i < pots; i++) {
      const p = kit.at(wall, u - 0.3 + (i + 0.5) * (0.6 / pots) * 1.0, -0.3);
      kit.cylinder(p.x, high + 0.08, p.y, 0.09, 0.4 + 0.2 * b.hash(k + 10 + i), 0xb0633f);
    }
  }
}

/** A canted bay on the street wall: a front facet and two splayed cheeks, a rendered panel under
 * a glazed band, a stone sill and a slate roof. `storeysTall`: 1 or 2 storeys. */
function cantedBay(
  b: ThemedBuilding,
  kit: ThemeKit,
  wall: ThemeWall,
  u: number,
  storeysTall: number,
) {
  const w = 1.5;
  const proj = 0.8;
  const splay = 0.45;
  const { streetH, pitch } = b.layout!;
  const y0 = b.base + b.low;
  const h = streetH + (storeysTall - 1) * pitch;
  const front = [kit.at(wall, u - w / 2, proj), kit.at(wall, u + w / 2, proj)] as const;
  const back = [
    kit.at(wall, u - w / 2 - splay, 0.02),
    kit.at(wall, u + w / 2 + splay, 0.02),
  ] as const;
  const stone = 0xd8cfba,
    glass = 0x8e9ca4;
  if (b.distanceM > themeDetailM) {
    segment(kit, front[0], front[1], y0, h, 0.2, stone);
    segment(kit, back[0], front[0], y0, h, 0.2, stone);
    segment(kit, front[1], back[1], y0, h, 0.2, stone);
  } else {
    const pairs = [
      [back[0], front[0]],
      [front[0], front[1]],
      [front[1], back[1]],
    ] as const;
    for (const [p, q] of pairs) {
      segment(kit, p, q, y0, 0.85, 0.2, stone);
      for (let s = 0; s < storeysTall; s++) {
        const sy = y0 + (s === 0 ? 0 : streetH + (s - 1) * pitch);
        const base = s === 0 ? 0.85 : 0.9;
        segment(kit, p, q, sy + base, 1.5, 0.12, glass);
        if (s > 0) segment(kit, p, q, sy, base, 0.2, stone);
        segment(kit, p, q, sy + base + 1.5, 0.25, 0.2, stone);
      }
    }
  }
  // The bay's roof: a slate lean-to.
  const mid = kit.at(wall, u, proj / 2 + 0.05);
  kit.box(
    mid.x,
    y0 + h,
    mid.y,
    wall.angle,
    { along: w + 2 * splay + 0.2, up: 0.12, across: proj + 0.25 },
    0x4e5257,
  );
}

const doors = [0x2f4256, 0x3a5a3f, 0x6a2a24, 0x24262a, 0x4a3a2a];

/** A front door in the window bay at `u`: a panel in a pale surround, a flat hood over it and a
 * step; within the detail distance only. */
function door(b: ThemedBuilding, kit: ThemeKit, wall: ThemeWall, u: number, stone: number) {
  if (b.distanceM > themeDetailM) return;
  const y0 = b.base + b.low;
  const colour = doors[Math.floor(b.hash(Math.round(u * 10) + 31) * doors.length)]!;
  const f = kit.at(wall, u, 0.04);
  kit.box(f.x, y0 + 0.15, f.y, wall.angle, { along: 1.2, up: 2.35, across: 0.08 }, stone);
  const d = kit.at(wall, u, 0.09);
  kit.box(d.x, y0 + 0.15, d.y, wall.angle, { along: 0.95, up: 2.1, across: 0.06 }, colour);
  const h = kit.at(wall, u, 0.3);
  kit.box(h.x, y0 + 2.5, h.y, wall.angle, { along: 1.5, up: 0.1, across: 0.55 }, stone);
  const st = kit.at(wall, u, 0.4);
  kit.box(st.x, y0, st.y, wall.angle, { along: 1.2, up: 0.15, across: 0.6 }, 0xa9a49a);
}

/** The bays and stacks of a through terrace: a canted bay on the first of each house's two window
 * bays (the second is the porch), one storey tall, or two on a share. */
function terraceExtras(b: ThemedBuilding, kit: ThemeKit) {
  partyStacks(b, kit, [0x9a5a45, 0xb28a5a, 0xa56a4c]);
  if (!b.layout || b.layout.streetH < 1.5) return;
  for (const wall of b.walls) {
    if (wall.kind !== 'street' || wall.length < 3.6 || wall.bays.length < 2) continue;
    const bays = wall.bays;
    for (let i = 0; i + 1 < bays.length; i += 2) {
      const u = bays[i]!;
      if (u < 1.1 || u > wall.length - 2.4) continue;
      cantedBay(b, kit, wall, u, b.hash(i + wall.length) < 0.4 ? 2 : 1);
      door(b, kit, wall, bays[i + 1]!, 0xe0d8c6);
    }
  }
}

/** A back-to-back row: stacks on the party walls, and a door with its hood and step. */
function backToBackExtras(b: ThemedBuilding, kit: ThemeKit) {
  partyStacks(b, kit, [0x8c4a3a, 0x7e4032, 0x9a5a45]);
  if (b.distanceM > themeDetailM || !b.layout) return;
  for (const wall of b.walls) {
    if (wall.kind !== 'street' || wall.length < 3 || wall.bays.length < 1) continue;
    const u = wall.bays[wall.bays.length - 1]!;
    door(b, kit, wall, u, 0xb3ad9f);
  }
}

/** A lift and stair housing on a flat roof of four storeys or more, and a water tank on some. */
function postwarExtras(b: ThemedBuilding, kit: ThemeKit) {
  if (!b.layout || b.layout.storeys < 3 || b.walls.length < 3) return;
  const top = b.base + b.topM;
  const outer = b.walls.filter((w) => w.kind !== 'court');
  const n = outer.length;
  const cx = outer.reduce((s, w) => s + w.a.x, 0) / n;
  const cy = outer.reduce((s, w) => s + w.a.y, 0) / n;
  const longest = outer.reduce((m, w) => (w.length > m.length ? w : m), outer[0]!);
  const housings = b.layout.storeys >= 8 ? 2 : 1;
  for (let i = 0; i < housings; i++) {
    const off = (i - (housings - 1) / 2) * 0.5 * Math.min(longest.length, 40);
    const x = cx + longest.along.x * off,
      y = cy + longest.along.y * off;
    kit.box(x, top, y, longest.angle, { along: 3.2, up: 2.6, across: 2.6 }, 0xaaa59a);
    kit.box(x, top + 2.6, y, longest.angle, { along: 3.4, up: 0.12, across: 2.8 }, 0x7d7a74);
    if (b.hash(3 + i) < 0.5)
      kit.cylinder(x + longest.along.x * 4, top, y + longest.along.y * 4, 1.1, 1.8, 0x8a8f94);
  }
}

const slate = [0x4e5257, 0x5a5f66, 0x3f4347, 0x555a60];

export const uk = {
  /** Victorian and Edwardian London through terraces, read from Walthamstow. */
  'uk-terrace': {
    facade: {
      // London yellow stock and red brick, the row in one.
      wall: {
        material: 'brick',
        colours: [0xc4ad78, 0xbba66f, 0xb9a074, 0xa8503a, 0x9c4a37, 0xb25b40],
      },
      ground: {
        heightM: 3.3,
        levels: 1,
        shop: { unitM: 5, glazingM: 2.7, fascia: [0x2f4a3a, 0x6a2a24], frame: 0xe9e3d3 },
        base: { kind: 'base', colour: 0xd8cfba, door: 0x2f4256 },
      },
      storeyM: 3,
      // Two sash windows over each house: above the bay and above the porch.
      windows: {
        widthM: 1.0,
        bayM: 2.5,
        sillM: 0.85,
        headM: 0.4,
        frame: { widthM: 0.06, colour: 0xf2eee4 },
        panes: [2, 2],
        surround: { widthM: 0.08, capM: 0.18, cap: 'lintel' },
      },
      trim: 0xe0d8c6,
      courseM: 0.14,
      corniceM: 0.25,
    },
    roof: {
      pitched: { slate: 0.9, tile: 0.1 },
      colours: { slate },
      // The stacks are the theme's own.
      items: { chimney: 0, dormer: 0.15, window: 0.2 },
    },
    extras: terraceExtras,
  },
  /** Leeds back-to-backs, read from Harehills. */
  'back-to-back': {
    facade: {
      // Sooty red brick, the row in one.
      wall: { material: 'brick', colours: [0x9a4a38, 0x8c4232, 0xa65a40, 0x7e3d30, 0x934836] },
      ground: {
        heightM: 3,
        levels: 1,
        shop: { unitM: 5, glazingM: 2.6, fascia: [0x3a2f2a, 0x24402f], frame: 0xdcd5c4 },
        base: { kind: 'base', colour: 0x9a4a38, door: 0x253b4f },
      },
      storeyM: 3,
      // A sash for each room: one on each floor over the window and one over the door.
      windows: {
        widthM: 0.95,
        bayM: 2.4,
        sillM: 0.9,
        headM: 0.45,
        frame: { widthM: 0.06, colour: 0xeae5d8 },
        panes: [2, 2],
        surround: { widthM: 0.06, capM: 0.2, cap: 'lintel' },
      },
      // Millstone grit sills and lintels.
      trim: 0xb3ad9f,
      courseM: 0.12,
      corniceM: 0.2,
    },
    roof: {
      pitched: { slate: 0.95, tile: 0.05 },
      colours: { slate },
      items: { chimney: 0, dormer: 0.3, window: 0.15 },
    },
    extras: backToBackExtras,
  },
  /** Postwar council estates, read from Thamesmead and the Aylesbury Estate. */
  'uk-postwar': {
    facade: {
      wall: {
        material: 'panel',
        colours: [0xb8b4aa, 0xcfc8b8, 0x9a958c, 0xaaa699, 0xd8d2c4],
      },
      ground: {
        heightM: 3,
        levels: 1,
        shop: { unitM: 6, glazingM: 2.4, fascia: [0x5d5a54, 0x6e4a3c], frame: 0x3a3d40 },
        base: { kind: 'garage', colour: 0x9c978d, door: 0x6e7a72 },
      },
      storeyM: 2.8,
      // Plain wide windows in the panels: no surround, no bars.
      windows: {
        widthM: 1.7,
        bayM: 3,
        sillM: 0.9,
        headM: 0.5,
        frame: { widthM: 0.05, colour: 0x454a4d },
        panes: [1, 1],
      },
      trim: 0xa8a399,
      // Deck edges and the parapet.
      courseM: 0.25,
      corniceM: 0.3,
      // Access decks along the street fronts, every third storey.
      balconyLines: { storeys: [1, 4, 7], top: false, depthM: 1.4, rail: 0x9b978d, slab: 0xb0aca2 },
    },
    roof: {
      pitched: { concrete: 0.6, tile: 0.4 },
      flat: { bitumen: 0.6, gravel: 0.3, membrane: 0.1 },
      items: { chimney: 0, dormer: 0, window: 0 },
    },
    extras: postwarExtras,
  },
} satisfies Record<'uk-terrace' | 'back-to-back' | 'uk-postwar', Theme>;
