import type { Theme } from '.';
import { themeDetailM, type ThemedBuilding, type ThemeKit, type ThemeWall } from './extras';

// TASK-572, group B: Barcelona and the estates. Sources and their places in
// docs/tasks/TASK-572.md, by parameter; the written descriptions are in bench/judge/places.

/* ------------------------------------------------------------------------------------------------
 * Shared roof and wall helpers for the five themes. Instances stay bounded: boxes of the roof
 * (a parapet, housings, tanks) on every themed building near the camera, fine parts (balconies,
 * canopies, poles) only within `themeDetailM`.
 * ---------------------------------------------------------------------------------------------- */

const isFlat = (b: ThemedBuilding) => b.source.piece.roof?.shape === 'flat';
const roofY = (b: ThemedBuilding) => b.base + b.low + b.wallM;

/** The mean depth of the footprint, from its area and perimeter (2A/P holds for a long box). */
function depthOf(b: ThemedBuilding) {
  let area = 0,
    perimeter = 0;
  for (const w of b.walls) {
    perimeter += w.length;
    area += w.a.x * w.b.y - w.b.x * w.a.y;
  }
  return perimeter > 0 ? Math.abs(area) / perimeter : 0;
}

/** A parapet `heightM` tall and `thickM` thick along every wall that is not a party wall. */
function parapet(
  b: ThemedBuilding,
  kit: ThemeKit,
  heightM: number,
  thickM: number,
  colour: number,
) {
  const y = roofY(b);
  for (const wall of b.walls) {
    if (wall.kind === 'party' || wall.length < 1) continue;
    const c = kit.at(wall, wall.length / 2, -thickM / 2);
    kit.box(c.x, y, c.y, wall.angle, { along: wall.length, up: heightM, across: thickM }, colour);
  }
}

/** The longest wall that is not a party wall, a point `frac` of the way along it and `inset` metres
 * in from it (a spot on the roof for a housing or a tank), or undefined where the roof is too
 * small for one. */
function onRoof(b: ThemedBuilding, kit: ThemeKit, frac: number, inset: number) {
  let best: ThemeWall | undefined;
  for (const w of b.walls)
    if (w.kind !== 'party' && w.kind !== 'court' && (!best || w.length > best.length)) best = w;
  if (!best || best.length < 6 || depthOf(b) < 2 * inset + 1) return undefined;
  return { wall: best, ...kit.at(best, best.length * frac, -inset) };
}

/** A box housing (stairs, lift motor room) on the roof: `along` the wall by `across`, `up` tall. */
function housing(
  b: ThemedBuilding,
  kit: ThemeKit,
  salt: number,
  size: { along: number; up: number; across: number },
  colour: number,
) {
  const at = onRoof(
    b,
    kit,
    0.25 + 0.5 * b.hash(salt),
    Math.max(size.across / 2 + 0.6, 0.35 * depthOf(b)),
  );
  if (!at) return;
  kit.box(at.x, roofY(b), at.y, at.wall.angle, size, colour);
}

/** A water tank (a drum on a low stand) on the roof. */
function tank(
  b: ThemedBuilding,
  kit: ThemeKit,
  salt: number,
  radius: number,
  height: number,
  colour: number,
) {
  const at = onRoof(b, kit, 0.15 + 0.7 * b.hash(salt), Math.max(radius + 0.8, 0.28 * depthOf(b)));
  if (!at) return;
  kit.box(
    at.x,
    roofY(b),
    at.y,
    at.wall.angle,
    { along: 2 * radius, up: 0.5, across: 2 * radius },
    0x74777a,
  );
  kit.cylinder(at.x, roofY(b) + 0.5, at.y, radius, height, colour);
}

interface Loggia {
  /** Every `step`th bay (from a hash offset), and the share of the storeys that have one. */
  step: number;
  share: number;
  /** Storeys from and to (over the street storey): from 0, up to `to`. */
  from: number;
  /** The volume: width as a share of the bay, height, depth. */
  widthShare: number;
  heightM: number;
  depthM: number;
  /** Over the storey's floor. */
  floorM: number;
  colours: readonly number[];
  /** A slab under it (a balcony floor), colour, or none. */
  slab?: number;
  cap: number;
}

/** Glazed loggias or balconies on the bays of the walls that face a street or the back: one
 * block of glass (or a slab and a rail) per chosen bay and storey, within `themeDetailM`. */
function loggias(b: ThemedBuilding, kit: ThemeKit, spec: Loggia, glassRail = false) {
  if (!b.layout || b.distanceM > themeDetailM) return;
  const { streetH, storeys, pitch } = b.layout;
  let used = 0;
  b.walls.forEach((wall, wi) => {
    if (wall.kind === 'party' || wall.kind === 'court') return;
    wall.bays.forEach((u, bi) => {
      if ((bi + Math.floor(b.hash(wi * 7 + 1) * spec.step)) % spec.step !== 0) return;
      const w = Math.min(wall.length, 3.2) * spec.widthShare;
      for (let s = spec.from; s < Math.min(storeys, spec.from + 60); s++) {
        if (used >= spec.cap) return;
        const roll = b.hash(wi * 1009 + bi * 53 + s * 7 + 3);
        if (roll > spec.share) continue;
        const y = b.base + b.low + streetH + s * pitch;
        const c = kit.at(wall, u, spec.depthM / 2);
        const colour =
          spec.colours[Math.floor(b.hash(wi * 31 + bi * 5 + s) * spec.colours.length)]!;
        if (glassRail) {
          // A projecting slab and a glass rail along its front and sides.
          kit.box(
            c.x,
            y - 0.12,
            c.y,
            wall.angle,
            { along: w, up: 0.14, across: spec.depthM },
            spec.slab ?? 0xd8d6d0,
          );
          const f = kit.at(wall, u, spec.depthM - 0.03);
          kit.box(
            f.x,
            y + 0.02,
            f.y,
            wall.angle,
            { along: w, up: spec.heightM, across: 0.03 },
            colour,
          );
        } else {
          kit.box(
            c.x,
            y + spec.floorM,
            c.y,
            wall.angle,
            { along: w, up: spec.heightM, across: spec.depthM },
            colour,
          );
          if (spec.slab !== undefined)
            kit.box(
              c.x,
              y + spec.floorM - 0.1,
              c.y,
              wall.angle,
              { along: w + 0.1, up: 0.1, across: spec.depthM + 0.05 },
              spec.slab,
            );
        }
        used++;
      }
    });
  });
}

/** A canopy (a slab on short posts' height, 2.6 m) over the doors of the stairs, every `everyM`
 * metres of the street and back walls, within `themeDetailM`. */
function canopies(b: ThemedBuilding, kit: ThemeKit, everyM: number, colour: number, widthM = 2.6) {
  if (b.distanceM > themeDetailM) return;
  for (const wall of b.walls) {
    if (wall.kind === 'party' || wall.kind === 'court' || wall.length < everyM * 0.8) continue;
    const n = Math.max(1, Math.floor(wall.length / everyM));
    for (let i = 0; i < n; i++) {
      const u = ((i + 0.5) * wall.length) / n;
      const c = kit.at(wall, u, 0.7);
      kit.box(
        c.x,
        b.base + b.low + 2.55,
        c.y,
        wall.angle,
        { along: widthM, up: 0.14, across: 1.4 },
        colour,
      );
    }
  }
}

/* ------------------------------------------------------------------------------------------------ */

/** Barcelona's Eixample, read from Sant Antoni and Poblenou. */
const eixample: Theme = {
  facade: {
    // Stucco in sand, ochre, cream and warm grey (a few pale stone): the lime renders of Cerdà-era
    // blocks, one colour to a front.
    wall: {
      material: 'render',
      colours: [0xd9c49a, 0xcdb27c, 0xb8a58a, 0xd8cdb8, 0xc29b62, 0xa7a49c],
    },
    // Shops under a mezzanine (entresuelo) over a stone plinth: two levels, about 4.8 m.
    ground: {
      heightM: 4.8,
      levels: 2,
      rusticated: true,
      shop: {
        unitM: 5,
        glazingM: 3.4,
        fascia: [0x3d4a3a, 0x5a3a2a],
        frame: 0x2d2a26,
      },
      base: { kind: 'base', colour: 0xb4a78e, door: 0x4a3626 },
    },
    storeyM: 3.5,
    // Tall French windows (balcony doors) in a regular rhythm about 3 m, the principal floor's the
    // tallest; wooden frames and stone-coloured surrounds.
    windows: {
      widthM: 1.1,
      bayM: 3,
      sillM: 0.9,
      headM: 0.4,
      heightScale: [1.05, 1, 0.97, 0.95],
      frame: { widthM: 0.07, colour: 0x4a3a2c },
      panes: [2, 3],
      french: [0, 1, 2, 3, 4, 5, 6, 7],
      surround: { widthM: 0.12, capM: 0.25, cap: 'lintel' },
    },
    trim: 0xe6dcc6,
    courseM: 0.18,
    corniceM: 0.6,
    // A small iron balcony at every window; the principal floor has a continuous stone balcony.
    balconettes: [0, 1, 2, 3, 4, 5, 6, 7],
    balconyLines: { storeys: [0], top: false, depthM: 0.5, rail: 0x1f2123, slab: 0xcfc3aa },
    // Louvred persianas, green or brown, on half of the windows.
    shutters: { kind: 'louvred', share: 0.45, colours: [0x3f5a3a, 0x5a4030] },
  },
  roof: {
    // Flat azoteas: tiled terrace floors, gravel and membrane.
    pitched: { tile: 0.8, slate: 0.2 },
    flat: { tile: 0.25, gravel: 0.35, bitumen: 0.2, membrane: 0.2 },
    colours: { tile: [0xb5654a, 0xa85a40], gravel: [0x9a968d, 0x8d8a82], bitumen: [0x55575a] },
    items: { chimney: 0.2, dormer: 0, window: 0.05 },
  },
  extras(b, kit) {
    if (!isFlat(b)) return;
    parapet(b, kit, 0.9, 0.22, 0xcfc3aa);
    // The stair and lift box, and the water tanks and their stand (depósitos).
    housing(b, kit, 1, { along: 3.2, up: 2.6, across: 2.8 }, 0xcdbf9f);
    if (b.hash(2) < 0.7) tank(b, kit, 3, 0.7, 1.4, 0x8a9399);
    if (b.hash(4) < 0.4) tank(b, kit, 5, 0.6, 1.2, 0x8a9399);
  },
};

/** Soviet and Eastern European prefabricated slabs, read from Moscow's Cheryomushki. */
const microdistrict: Theme = {
  facade: {
    // Large concrete panels, grey-beige to pale yellow, pink and blue; joints on the panel grid.
    wall: {
      material: 'panel',
      colours: [0xd8d2c4, 0xe8dcb4, 0xe6c9c4, 0xbccbd6, 0xc9ccc4, 0xdfe0dc],
    },
    // The ground storey is the same panels, an entrance at each stair.
    ground: {
      heightM: 3,
      levels: 1,
      shop: { unitM: 6, glazingM: 2.4, fascia: [0x7a6a58, 0x55606a], frame: 0x3a3a3a },
      base: { kind: 'base', colour: 0xbfbab0, door: 0x5b4a3a },
    },
    storeyM: 2.8,
    // The 3 m panel module, a two-leaf window each.
    windows: {
      widthM: 1.3,
      bayM: 3,
      sillM: 0.9,
      headM: 0.5,
      frame: { widthM: 0.06, colour: 0xf2f0ea },
      panes: [2, 2],
    },
    trim: 0xcdc8bc,
    courseM: 0.3,
    corniceM: 0.25,
  },
  roof: {
    // Flat, bitumen and felt in dark grey, a low-pitched gable on the oldest slabs.
    pitched: { slate: 0.6, metal: 0.4 },
    flat: { bitumen: 0.65, membrane: 0.2, concrete: 0.15 },
    colours: { bitumen: [0x4a4a4c, 0x5a5855], slate: [0x6a6c70], metal: [0x7a7d80] },
    items: { chimney: 0, dormer: 0, window: 0 },
  },
  extras(b, kit) {
    if (isFlat(b)) {
      parapet(b, kit, 0.3, 0.2, 0x9c9a94);
      // The stair housing (and a lift motor room where the slab is tall), one to a stair.
      const stairs = Math.max(
        1,
        Math.min(4, Math.floor(Math.max(...b.walls.map((w) => w.length)) / 24)),
      );
      for (let i = 0; i < stairs; i++)
        housing(b, kit, 10 + i, { along: 3.4, up: 2.5, across: 3 }, 0xb9b5ab);
    }
    canopies(b, kit, 22, 0x8d8a84);
    // Loggias, glazed in by the residents in frames of every colour, over the 4th level and up.
    loggias(b, kit, {
      step: 3,
      share: 0.55,
      from: 0,
      widthShare: 0.8,
      heightM: 1.5,
      depthM: 0.9,
      floorM: 0.3,
      colours: [0x9fb8c4, 0xb8c9a0, 0xd9c9a0, 0xc9a0a0, 0xd8dcdc],
      slab: 0xb0aca4,
      cap: 500,
    });
  },
};

/** Singapore's HDB slabs and point blocks, read from Punggol and Sengkang. */
const hdb: Theme = {
  facade: {
    // Pastel paint, a block to a colour: cream-yellow, pink, orange, blue, grey-white, sage.
    wall: {
      material: 'render',
      colours: [0xf1e3b5, 0xf2c9c4, 0xf4cf9a, 0xbcd6e6, 0xe6e2d6, 0xcfd9c8],
    },
    // The void deck: an open storey on columns.
    ground: {
      heightM: 4.5,
      levels: 1,
      shop: { unitM: 6, glazingM: 3, fascia: [0xe8d9a8, 0xc4553f], frame: 0x4a4d50 },
      base: { kind: 'void', colour: 0xdcd6c8, door: 0x3a3d40 },
    },
    storeyM: 2.9,
    // Small aluminium windows over the common corridor, a regular grid.
    windows: {
      widthM: 1.1,
      bayM: 3.5,
      sillM: 0.9,
      headM: 0.5,
      frame: { widthM: 0.05, colour: 0xf4f4f0 },
      panes: [2, 1],
    },
    trim: 0xfafaf5,
    // The white floor bands and the cornice that give the blocks their stripes.
    courseM: 0.25,
    corniceM: 0.4,
  },
  roof: {
    // Flat concrete and membrane roofs; the sloped caps of new blocks in tile.
    pitched: { tile: 0.7, metal: 0.3 },
    flat: { membrane: 0.4, concrete: 0.4, bitumen: 0.2 },
    colours: { tile: [0xc4663f, 0xa85a3a], membrane: [0xb7b9ba], concrete: [0xa8a8a4] },
    items: { chimney: 0, dormer: 0, window: 0 },
  },
  extras(b, kit) {
    if (isFlat(b)) {
      parapet(b, kit, 0.45, 0.18, 0xe4e0d6);
      // The lift motor room, the water tanks and a planted bed on the roof.
      housing(b, kit, 20, { along: 4, up: 2.4, across: 3 }, 0xe0dbcf);
      tank(b, kit, 21, 1.2, 2, 0xb7bcc0);
      if (b.hash(22) < 0.5) tank(b, kit, 23, 1, 1.8, 0xb7bcc0);
      if (b.hash(24) < 0.35) {
        const at = onRoof(b, kit, 0.7, Math.max(2.5, 0.3 * depthOf(b)));
        if (at)
          kit.box(at.x, roofY(b), at.y, at.wall.angle, { along: 6, up: 0.5, across: 3 }, 0x5f8f4f);
      }
    }
    // Laundry poles: bamboo poles stuck out of the wall at each floor, one every other bay on the
    // fronts that face a street.
    if (!b.layout || b.distanceM > themeDetailM) return;
    const { streetH, storeys, pitch } = b.layout;
    let used = 0;
    b.walls.forEach((wall, wi) => {
      if (wall.kind !== 'street' && wall.kind !== 'back') return;
      wall.bays.forEach((u, bi) => {
        if (bi % 2 !== Math.floor(b.hash(wi + 40) * 2)) return;
        for (let s = 0; s < storeys && used < 400; s++) {
          if (b.hash(wi * 997 + bi * 31 + s + 50) > 0.45) continue;
          const y = b.base + b.low + streetH + s * pitch + 2.3;
          const c = kit.at(wall, u + 0.9, 0.7);
          kit.box(c.x, y, c.y, wall.angle, { along: 0.05, up: 0.05, across: 1.4 }, 0x8a6a3a);
          if (b.hash(wi * 13 + bi * 3 + s) < 0.5) {
            const clothes = kit.at(wall, u + 0.9, 0.7);
            const tone = [0xe9e4d8, 0x6a8fb0, 0xc9544a, 0xd9c44a][(bi + s) % 4]!;
            kit.box(
              clothes.x,
              y - 0.7,
              clothes.y,
              wall.angle,
              { along: 0.35, up: 0.7, across: 0.05 },
              tone,
            );
          }
          used++;
        }
      });
    });
  },
};

/** An Asian private condominium: glass-railed balconies on pale render towers. */
const condo: Theme = {
  facade: {
    // White, cream and grey render, a tower to a colour, a few pale sandstone.
    wall: {
      material: 'render',
      colours: [0xf0ede6, 0xe6dfd0, 0xd2d4d6, 0xe4d6bd, 0xc9cdd1],
    },
    // A podium with a double-height lobby.
    ground: {
      heightM: 6,
      levels: 2,
      shop: { unitM: 6, glazingM: 4, fascia: [0x4a4f54, 0x8a8f94], frame: 0x2f3234 },
      base: { kind: 'base', colour: 0xbcb6a8, door: 0x2f3234 },
    },
    storeyM: 3.1,
    // Wide sliding doors and large windows on every storey.
    windows: {
      widthM: 2,
      bayM: 3.6,
      sillM: 0.3,
      headM: 0.3,
      frame: { widthM: 0.06, colour: 0x3a3d40 },
      panes: [2, 1],
      french: [0, 1, 2, 3, 4, 5, 6, 7],
    },
    trim: 0xd9d6cf,
    courseM: 0.3,
    corniceM: 0.5,
  },
  roof: {
    pitched: { tile: 0.5, metal: 0.5 },
    flat: { membrane: 0.5, concrete: 0.3, green: 0.2 },
    colours: { membrane: [0xb7b9ba], concrete: [0xa8a8a4], metal: [0x8e9296], tile: [0x7a5a48] },
    items: { chimney: 0, dormer: 0, window: 0 },
  },
  extras(b, kit) {
    if (isFlat(b)) {
      parapet(b, kit, 0.8, 0.2, 0xc9cdd1);
      housing(b, kit, 30, { along: 5, up: 3.2, across: 4 }, 0xc4c8cb);
      tank(b, kit, 31, 1.4, 2.2, 0xa5abb0);
    }
    // Balconies with a glass rail on every other bay and storey (a checkerboard), 1.6 m deep.
    loggias(
      b,
      kit,
      {
        step: 1,
        share: 0.5,
        from: 0,
        widthShare: 0.9,
        heightM: 1.05,
        depthM: 1.6,
        floorM: 0,
        colours: [0xa9c8d4],
        slab: 0xdad8d2,
        cap: 700,
      },
      true,
    );
  },
};

/** A Chinese residential compound (xiaoqu): tiled white and beige slabs and towers with enclosed
 * balconies. */
const xiaoqu: Theme = {
  facade: {
    // Small ceramic tile or paint, white, cream, beige, light grey, pale yellow.
    wall: {
      material: 'render',
      colours: [0xf0ebe0, 0xe6dcc6, 0xd9cdb0, 0xeee6d4, 0xcfc8bb],
    },
    ground: {
      heightM: 3.6,
      levels: 1,
      shop: { unitM: 4.5, glazingM: 2.8, fascia: [0xc4453a, 0x2f5a8a], frame: 0x4a4d50 },
      base: { kind: 'base', colour: 0xc8bba2, door: 0x4a5a48 },
    },
    storeyM: 2.95,
    // Sliding aluminium windows in a regular grid.
    windows: {
      widthM: 1.5,
      bayM: 3.3,
      sillM: 0.9,
      headM: 0.45,
      frame: { widthM: 0.06, colour: 0xdfe3e4 },
      panes: [2, 1],
    },
    // A darker band at the top, strings at the floors.
    trim: 0xb9a98a,
    courseM: 0.15,
    corniceM: 0.6,
  },
  roof: {
    pitched: { tile: 0.7, slate: 0.3 },
    flat: { concrete: 0.4, membrane: 0.3, bitumen: 0.3 },
    colours: { tile: [0xb24a35, 0xa14030], slate: [0x6f6b66], concrete: [0xa8a8a4] },
    items: { chimney: 0, dormer: 0, window: 0 },
  },
  extras(b, kit) {
    if (isFlat(b)) {
      parapet(b, kit, 0.6, 0.2, 0xd9cdb0);
      housing(b, kit, 40, { along: 4, up: 2.6, across: 3.2 }, 0xd5cbb4);
      tank(b, kit, 41, 1.1, 1.8, 0xb7bcc0);
    }
    // Enclosed balconies: glazed volumes in a row on the front, in pale blue-green glass.
    loggias(b, kit, {
      step: 2,
      share: 0.8,
      from: 0,
      widthShare: 0.75,
      heightM: 2.3,
      depthM: 1.2,
      floorM: 0.2,
      colours: [0x9db8c6, 0xa8c4c0, 0xb3c7d2],
      slab: 0xcfc8b8,
      cap: 700,
    });
  },
};

export const estates = {
  eixample,
  microdistrict,
  hdb,
  condo,
  xiaoqu,
} satisfies Record<'eixample' | 'microdistrict' | 'hdb' | 'condo' | 'xiaoqu', Theme>;
