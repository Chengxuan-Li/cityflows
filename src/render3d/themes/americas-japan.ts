import type { Theme } from '.';
import { themeDetailM, type ThemedBuilding, type ThemeKit, type ThemeWall } from './extras';

// TASK-570, group D (TASK-574): the Americas and Japan. Sources and their places, by parameter, in
// docs/tasks/TASK-574.md; the written descriptions the judge scores them against are
// bench/judge/places/{us-grid,sprawl,tokyo,machiya}.txt.

const houseKinds = new Set(['house', 'detached', 'semidetached_house', 'terrace', 'bungalow']);
const isHouse = (b: ThemedBuilding) => houseKinds.has(b.source.outline.sub ?? '');

/** The longest street wall (else the longest back wall) at least `min` metres long. */
function frontWall(b: ThemedBuilding, min: number, kind: ThemeWall['kind'] = 'street') {
  let best: ThemeWall | undefined;
  for (const w of b.walls)
    if (w.kind === kind && w.length >= min && (!best || w.length > best.length)) best = w;
  return best;
}

/** Storeys over the street storey, and the height of a storey's floor over the ground at `base`. */
const floorY = (b: ThemedBuilding, s: number) =>
  b.base + b.low + b.layout!.streetH + s * b.layout!.pitch;

/** A porch on a street wall: a raised slab, two posts and a flat roof, `w` wide and `d` deep, its
 * middle `u` metres along the wall. */
function porch(
  b: ThemedBuilding,
  kit: ThemeKit,
  wall: ThemeWall,
  u: number,
  w: number,
  d: number,
  tone: number,
  roofTone: number,
) {
  const y = b.base + b.low;
  const c = kit.at(wall, u, d / 2);
  kit.box(c.x, y, c.y, wall.angle, { along: w, up: 0.4, across: d }, 0xb9b3a6);
  const roofY = y + Math.min(2.7, b.layout!.streetH - 0.2);
  kit.box(c.x, roofY, c.y, wall.angle, { along: w + 0.3, up: 0.14, across: d + 0.2 }, roofTone);
  for (const side of [-1, 1]) {
    const p = kit.at(wall, u + (side * (w - 0.2)) / 2, d - 0.15);
    kit.box(
      p.x,
      y + 0.4,
      p.y,
      wall.angle,
      { along: 0.14, up: roofY - y - 0.4, across: 0.14 },
      tone,
    );
  }
}

/** Fire escapes: on a wall a platform with a rail at each upper floor, a ladder between them. */
function fireEscape(b: ThemedBuilding, kit: ThemeKit) {
  const { storeys } = b.layout!;
  if (storeys < 2 || b.hash(1) > 0.75) return;
  const wall = frontWall(b, 5) ?? frontWall(b, 5, 'back');
  if (!wall || !wall.bays.length) return;
  const u = wall.bays[Math.min(1, wall.bays.length - 1)]!;
  const iron = 0x2c2f31;
  for (let s = 0; s < storeys; s++) {
    const y = floorY(b, s);
    const slab = kit.at(wall, u, 0.5);
    kit.box(slab.x, y - 0.06, slab.y, wall.angle, { along: 1.6, up: 0.06, across: 1.0 }, iron);
    const front = kit.at(wall, u, 0.98);
    kit.box(front.x, y + 0.95, front.y, wall.angle, { along: 1.6, up: 0.04, across: 0.04 }, iron);
    kit.box(front.x, y + 0.4, front.y, wall.angle, { along: 1.6, up: 0.03, across: 0.03 }, iron);
    for (const side of [-0.78, 0.78]) {
      const p = kit.at(wall, u + side, 0.98);
      kit.box(p.x, y, p.y, wall.angle, { along: 0.04, up: 0.95, across: 0.04 }, iron);
    }
    if (s > 0) {
      const ladder = kit.at(wall, u + 0.45, 0.4);
      kit.box(
        ladder.x,
        floorY(b, s - 1),
        ladder.y,
        wall.angle,
        { along: 0.5, up: y - floorY(b, s - 1), across: 0.04 },
        iron,
      );
    }
  }
}

/** The US grid town (Portland Pearl, Manhattan UWS, Point Breeze): brick commercial blocks with
 * storefronts and cornices, houses with porches, flat roofs behind parapets. */
const usGrid: Theme = {
  facade: {
    // Red and brown-red brick, some painted brick (cream, grey).
    wall: {
      material: 'brick',
      colours: [0x9a4a38, 0xa55a43, 0x8b4636, 0x7d4b3c, 0xb06a4c, 0x8e5a48, 0xd2c8b2, 0x9b9892],
    },
    ground: {
      heightM: 4.2,
      levels: 1,
      shop: { unitM: 7, glazingM: 3.1, fascia: [0x2f4a3a, 0x33364d], frame: 0x25272a },
      base: { kind: 'base', colour: 0x8d8a82, door: 0x3a2c25 },
    },
    storeyM: 3.4,
    // Tall double-hung windows: one pane across, two up.
    windows: {
      widthM: 1.05,
      bayM: 3.1,
      sillM: 0.8,
      headM: 0.55,
      frame: { widthM: 0.06, colour: 0xe9e5da },
      panes: [1, 2],
      surround: { widthM: 0.12, capM: 0.22, cap: 'lintel' },
    },
    trim: 0xd9d3c4,
    // A projecting cornice along the top of the commercial block.
    corniceM: 0.6,
  },
  roof: {
    pitched: { shingle: 0.85, slate: 0.05, metal: 0.1 },
    flat: { bitumen: 0.45, membrane: 0.2, gravel: 0.35 },
    colours: { shingle: [0x5b5957, 0x6f6b65, 0x4c4f54] },
    items: { chimney: 0.5, dormer: 0.1, window: 0.1 },
  },
  extras(b, kit) {
    if (!b.layout) return;
    if (isHouse(b)) {
      // A porch on the street front of a house, its steps up from the pavement.
      const wall = frontWall(b, 5);
      if (wall && b.hash(2) < 0.8) porch(b, kit, wall, wall.length / 2, 3, 1.8, 0xece8de, 0xded9cc);
    } else if (b.distanceM <= themeDetailM * 1.5) fireEscape(b, kit);
  },
};

/** Plano's subdivision houses: brick veneer and siding, a garage door and a porch to the street,
 * hipped and gabled shingle roofs, rear fences. */
const sprawl: Theme = {
  facade: {
    wall: {
      material: 'siding',
      colours: [0xe4dccb, 0xd2c7ae, 0xb8c4c8, 0xa9b49d, 0xcbbfa6, 0xe6e4dd],
    },
    // A brick base under the siding, as veneer wraps the front's lower floor.
    ground: {
      heightM: 2.8,
      levels: 1,
      shop: { unitM: 8, glazingM: 2.2, fascia: [0x6b6b68, 0xc8c2b4], frame: 0x4a4a48 },
      base: { kind: 'base', colour: 0xa8654d, door: 0x4a3a30 },
    },
    storeyM: 2.9,
    windows: {
      widthM: 0.95,
      bayM: 3.4,
      sillM: 0.9,
      headM: 0.5,
      frame: { widthM: 0.05, colour: 0xf0ede6 },
      panes: [2, 3],
    },
    trim: 0xe8e2d3,
    corniceM: 0.2,
    shutters: { kind: 'louvred', share: 0.2, colours: [0x3d4b57, 0x5a3a30] },
  },
  roof: {
    pitched: { shingle: 0.9, tile: 0.05, metal: 0.05 },
    flat: { bitumen: 0.5, gravel: 0.3, membrane: 0.2 },
    colours: { shingle: [0x4a4a4a, 0x5b5957, 0x6b5a4a, 0x3d4a52] },
    items: { chimney: 0.35, dormer: 0.03, window: 0.05 },
  },
  extras(b, kit) {
    if (!b.layout || !isHouse(b)) return;
    const wall = frontWall(b, 5);
    if (wall) {
      // The attached garage's door, at the end of the front away from the entrance.
      const gw = wall.length > 13 ? 4.8 : wall.length > 8.5 ? 2.5 : 0;
      if (gw && b.hash(3) < 0.9) {
        const flip = b.hash(4) < 0.5;
        const u = flip ? wall.length - 0.4 - gw / 2 : 0.4 + gw / 2;
        const c = kit.at(wall, u, 0.04);
        kit.box(
          c.x,
          b.base + b.low,
          c.y,
          wall.angle,
          { along: gw, up: 2.15, across: 0.05 },
          0xe9e5dc,
        );
        if (b.distanceM <= themeDetailM)
          for (let k = 1; k < 4; k++) {
            const p = kit.at(wall, u, 0.075);
            kit.box(
              p.x,
              b.base + b.low + k * 0.5,
              p.y,
              wall.angle,
              { along: gw - 0.2, up: 0.03, across: 0.02 },
              0xb9b4a8,
            );
          }
      }
      // A small covered porch at the front door.
      if (b.hash(5) < 0.6) porch(b, kit, wall, wall.length / 2, 2.6, 1.4, 0xf0ede6, 0xc7c1b3);
    }
  },
};

/** Tokyo residential (Suginami): siding houses and small apartment blocks, aluminium windows with
 * rails over the balcony doors, AC units, laundry, block walls, utility poles. */
const tokyo: Theme = {
  facade: {
    wall: {
      material: 'siding',
      colours: [0xeeeae0, 0xd9cfb8, 0xb8b2a6, 0x9a8f80, 0x6c625a, 0x4a4d52, 0xc9b79a],
    },
    ground: {
      heightM: 2.7,
      levels: 1,
      shop: { unitM: 5, glazingM: 2.2, fascia: [0x6f6f6f, 0xcfcac0], frame: 0x9aa0a4 },
      base: { kind: 'base', colour: 0xc2bdb2, door: 0x5b4a3e },
    },
    storeyM: 3,
    // Sliding aluminium windows; the first upper floor's reach the floor, behind a rail.
    windows: {
      widthM: 1.6,
      bayM: 3.6,
      sillM: 0.9,
      headM: 0.7,
      frame: { widthM: 0.05, colour: 0xb5babd },
      panes: [2, 1],
      french: [0],
    },
    trim: 0xd0cbc0,
    corniceM: 0.2,
    balconettes: [0],
  },
  roof: {
    pitched: { slate: 0.45, metal: 0.3, tile: 0.25 },
    flat: { membrane: 0.4, bitumen: 0.3, gravel: 0.3 },
    colours: {
      slate: [0x4b4e55, 0x565a61, 0x42464d],
      tile: [0x4a4d52, 0x5b5d63, 0x6b4a3e],
      metal: [0x6b6f72, 0x3f4348, 0x8a8e91],
    },
    items: { chimney: 0, dormer: 0, window: 0.05 },
  },
  extras(b, kit) {
    if (!b.layout) return;
    const { storeys } = b.layout;
    const near = b.distanceM <= themeDetailM;
    const street = frontWall(b, 4);
    // A low concrete-block wall along the lot line with a gap for the gate.
    if (street && isHouse(b) && b.hash(7) < 0.6) {
      const gap = 1.8;
      const mid = street.length / 2;
      for (const [u0, u1] of [
        [0.3, mid - gap / 2],
        [mid + gap / 2, street.length - 0.3],
      ] as const) {
        if (u1 - u0 < 0.5) continue;
        const c = kit.at(street, (u0 + u1) / 2, 0.55);
        kit.box(
          c.x,
          b.base,
          c.y,
          street.angle,
          { along: u1 - u0, up: 1.1, across: 0.14 },
          0xb7b4ac,
        );
      }
    }
    const back = frontWall(b, 3, 'back') ?? street;
    if (!back) return;
    if (!isHouse(b) && storeys >= 2) {
      // A small apartment block: an open corridor and rail at each upper floor, a steel stair.
      const wall = street ?? back;
      for (let s = 0; s < storeys; s++) {
        const y = floorY(b, s);
        const c = kit.at(wall, wall.length / 2, 0.6);
        kit.box(
          c.x,
          y - 0.12,
          c.y,
          wall.angle,
          { along: wall.length - 0.2, up: 0.12, across: 1.2 },
          0xa9a69f,
        );
        const r = kit.at(wall, wall.length / 2, 1.17);
        kit.box(
          r.x,
          y,
          r.y,
          wall.angle,
          { along: wall.length - 0.2, up: 1.0, across: 0.05 },
          0x7d848a,
        );
      }
      const st = kit.at(wall, 0.9, 1.3);
      kit.box(
        st.x,
        b.base,
        st.y,
        wall.angle,
        { along: 1.2, up: floorY(b, storeys - 1) - b.base, across: 2.4 },
        0x6a6e72,
      );
      const roof = b.base + b.topM;
      const tank = kit.at(wall, wall.length * 0.7, -2);
      kit.cylinder(tank.x, roof, tank.y, 0.7, 1.4, 0xc5c8ca);
    }
    // Air-conditioning units on the wall and on the balcony; laundry on the rail within 150 m.
    for (let k = 0; k < 2; k++) {
      const wall = k ? back : (street ?? back);
      const u = wall.length * (0.2 + 0.6 * b.hash(10 + k));
      const c = kit.at(wall, u, 0.3);
      kit.box(
        c.x,
        floorY(b, k ? 0 : 0) + 0.2,
        c.y,
        wall.angle,
        { along: 0.7, up: 0.5, across: 0.28 },
        0xe8e8e6,
      );
    }
    if (near && isHouse(b) && b.hash(12) < 0.7) {
      const wall = b.hash(13) < 0.5 ? back : (street ?? back);
      const base = floorY(b, 0);
      const u = wall.bays.length ? wall.bays[0]! : wall.length / 2;
      const colours = [0xf2f2f0, 0x9fb8d0, 0xe0b5b0, 0xf2f2f0];
      for (let k = 0; k < 3; k++) {
        const p = kit.at(wall, u - 0.6 + k * 0.6, 0.48);
        kit.box(
          p.x,
          base + 0.3,
          p.y,
          wall.angle,
          { along: 0.5, up: 0.7, across: 0.02 },
          colours[(k + Math.floor(b.hash(14) * 4)) % 4]!,
        );
      }
    }
    // A wooden utility pole at the lot line before every fourth house, a crossarm near its top.
    if (street && b.hash(15) < 0.25) {
      const p = kit.at(street, street.length * 0.85, 0.9);
      kit.cylinder(p.x, b.base, p.y, 0.11, 9, 0x6a5a48);
      kit.box(p.x, b.base + 8.2, p.y, street.angle, { along: 1.8, up: 0.1, across: 0.1 }, 0x5a4a3a);
    }
  },
};

/** Kyoto machiya (Nishijin): dark timber lattices on the street storey, plaster over them with
 * slit windows, grey kawara gable roofs with a small eave (hisashi) over the lattice. */
const machiya: Theme = {
  facade: {
    // White and earth plaster over the low upper storey.
    wall: {
      material: 'render',
      colours: [0xe9e2d0, 0xd8c9ab, 0xc8b694, 0xdcd8cc, 0xb9a583],
    },
    ground: {
      heightM: 3,
      levels: 1,
      shop: { unitM: 3, glazingM: 2.2, fascia: [0x3b2c22, 0x4a3a2e], frame: 0x3b2c22 },
      base: { kind: 'lattice', colour: 0x3a2e26, door: 0x5c3f2b },
    },
    // The upper storey is low (tsushi nikai).
    storeyM: 2.8,
    // Mushiko-mado: a wide slit with plastered bars.
    windows: {
      widthM: 1.1,
      bayM: 3.2,
      sillM: 1.25,
      headM: 1.1,
      frame: { widthM: 0.05, colour: 0x4a3a2e },
      panes: [7, 1],
    },
    trim: 0xcfc7b4,
    corniceM: 0.25,
  },
  roof: {
    // Grey kawara; no chimneys, dormers or roof windows.
    pitched: { tile: 1 },
    flat: { membrane: 0.5, gravel: 0.5 },
    colours: { tile: [0x5b5e63, 0x4e5157, 0x62656a, 0x55585d] },
    items: { chimney: 0, dormer: 0, window: 0 },
  },
  extras(b, kit) {
    if (!b.layout) return;
    // The hisashi: a small tiled eave along the street front, over the lattice.
    for (const wall of b.walls) {
      if (wall.kind !== 'street' || wall.length < 3) continue;
      const c = kit.at(wall, wall.length / 2, 0.45);
      const y = b.base + b.low + b.layout.streetH - 0.25;
      kit.box(
        c.x,
        y,
        c.y,
        wall.angle,
        { along: wall.length + 0.2, up: 0.1, across: 0.9 },
        0x55585d,
      );
      kit.box(
        c.x,
        y - 0.06,
        c.y,
        wall.angle,
        { along: wall.length, up: 0.06, across: 0.1 },
        0xcfc7b4,
      );
    }
    // Planters at the door.
    const front = frontWall(b, 3);
    if (front && b.distanceM <= themeDetailM && b.hash(2) < 0.5) {
      const p = kit.at(front, front.length * (0.2 + 0.6 * b.hash(3)), 0.5);
      kit.cylinder(p.x, b.base, p.y, 0.22, 0.4, 0x6b5a4a);
    }
  },
};

export const americasJapan = {
  'us-grid': usGrid,
  sprawl,
  tokyo,
  machiya,
} satisfies Record<'us-grid' | 'sprawl' | 'tokyo' | 'machiya', Theme>;
