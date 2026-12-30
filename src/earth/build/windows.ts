import type { Vec2 } from '../../geo/vec2';
import { buildingSeed } from '../../render/lighting';
import { hasWindows, wallRuns, type RoofSource } from '../../render3d/context';
import {
  bigBoxBrand,
  bigBoxEntrance,
  brandColours,
  facadeLayout,
  grounds,
  styleBits,
} from '../../render3d/facade-style';
import {
  between,
  dimmed,
  has,
  hash2,
  isGlass,
  kindOf,
  mean,
  ramp,
  shadeOf,
  toneOf,
  wallColour,
} from './colour';
import type { MeshWriter } from './writer';

// The app draws windows, shopfronts and doors in its building shader (src/render3d/style-looks.ts),
// and so does a tile's mesh `facades`. A `light` tile has no such mesh: here flat panes stand a
// hand's breadth before the wall, by the shader's own measures: the storeys of `facadeLayout`, and
// its bays, widths, sills and heads. A home's windows are one band a storey, as dark as the shader's
// windows, frames, blinds and wall are together over that height; a shop is one panel of its mean.

/** So far before the wall, metres: enough that a pane does not flicker with it from far off. */
const PROUD_M = 0.06;

/** An opening on a wall run: metres along the run and up the wall. `peakM`: a pointed head over it. */
interface Pane {
  from: number;
  to: number;
  low: number;
  high: number;
  peakM?: number;
  colour: number;
  /** A door or a sign, which is no glass. */
  solid?: boolean;
}

const plainGlass = ramp(0x232b35, 0x6f8496);
const shopGlass = ramp(0x29313a, 0x4d5862);
const ribbonGlass = ramp(0x3c4c5b, 0x8ea4b6);
const curtainGlass = ramp(0x2b3845, 0x41566a);
const stoneGlass = ramp(0x26303a, 0x7a91a3);
const churchGlass = ramp(0x1c232b, 0x3e4a57);
const shedGlass = ramp(0x2b333b, 0x6f8496)(0.3);
const smooth = (from: number, to: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

/** What the openings of a building piece's walls go by. */
interface Wall {
  heightM: number;
  kind: number;
  variant: number;
  /** The shader's `sh`. */
  shade: number;
  seed: number;
  /** The walls' style (facade-style.ts `wallStyle`). */
  look: number;
  code: number;
  levels: number | undefined;
  /** The wall's own colour. */
  colour: number;
  /** The shader's `fh`. */
  tone: number;
}

/** The openings of one wall run, `runL` long, which starts at `start` round the outline. */
function panesOf(wall: Wall, start: number, runL: number): Pane[] {
  const { heightM, kind, code } = wall;
  if (kind >= 4) return churchPanes(wall, start, runL);
  if (kind === 0 && has(code, styleBits.bigBox)) return boxPanes(wall, start, runL);
  if (kind === 0 && has(code, styleBits.industrial)) return shedPanes(wall, start, runL);
  const lay = Math.floor(wall.look / 65536);
  const ground = kind ? 0 : Math.floor(code / styleBits.ground) % 4;
  const { streetH, storeys, pitch } = facadeLayout(
    heightM,
    has(code, styleBits.mappedLevels) ? wall.levels : undefined,
    ground === grounds.shop,
    lay % 8,
    Math.floor(lay / 8) % 4,
  );
  if (kind) return officePanes(wall, start, runL, storeys, pitch);
  const panes = streetH ? shopPanels(wall, runL, streetH) : [];
  return [
    ...panes,
    ...homeBands(wall, runL, { streetH, storeys, pitch, base: ground === grounds.base }),
  ];
}

/** The glass of homes, with the blinds that are drawn down over some of it. */
const homeGlass = (bright: boolean, y: number) =>
  mean([plainGlass((bright ? 0.35 : 0.18) + 0.125 * smooth(3, 30, y)), 0.85], [0xaca391, 0.15]);

/** What accents a new block's windows (the shader's `accent`), by facade-style.ts `accent`. */
const accents = [
  ...[0x3e4247, 0x8e8a83, 0xb5653f, 0xc9a25a, 0x8c9a80, 0xa77b52, 0x4f6f78, 0xe8e6e0],
];

/** `modelBays` and `modelApartment` over the storeys, with the stone base of `modelBase`. */
function homeBands(
  { code, look, shade, colour, tone }: Wall,
  runL: number,
  storey: { streetH: number; storeys: number; pitch: number; base: boolean },
): Pane[] {
  const { streetH, storeys, pitch } = storey;
  const flats = has(code, styleBits.apartment);
  const glassy = isGlass(shade, code);
  const age = glassy ? 0 : Math.floor(code / styleBits.age) % 4;
  const house = has(code, styleBits.house);
  const newHouse = age === 3 && house && !flats;
  /** Of each bay: how wide it is and its window, from where to where in the storey, and what stands
   * round the window, in which colour. */
  let count: number, wide: number, sill: number, head: number;
  let frame: readonly [colour: number, widthM: number];
  const inset = !flats && !glassy && age > 1 ? 0.5 : 0;
  const along = runL - 2 * inset;
  const bays = (widthM: number) => Math.max(0, Math.floor(along / widthM + 0.5));
  if (flats) {
    count = runL >= 3 ? Math.max(1, bays(3.6)) : 0;
    const width = along / count;
    const lay = Math.floor(look / 65536);
    const [tall, low] = [Math.min(2.2, width - 0.9), Math.min(1.4, width - 1)];
    [sill, head] = [0.06, pitch - 0.35];
    // Every other window is low, or none.
    wide = lay >= 64 ? tall : (tall + (low * (head - 0.9)) / (head - sill)) / 2;
    const accent = accents[Math.floor(code / styleBits.accent) % 8]!;
    const variant = Math.floor(code / styleBits.apartmentVariant) % 4;
    frame = [accent, [0.6, 0.44, 1.8, 0][variant]!];
  } else if (glassy) {
    count = Math.max(1, bays(1.6));
    wide = along / count - 0.1;
    [sill, head] = [0.1, pitch - 0.12];
    frame = [0xefeae0, 0.03];
  } else if (newHouse) {
    count = runL >= 2 ? Math.max(1, bays(3)) : 0;
    wide = Math.min(2.4, along / count - 0.8);
    [sill, head] = [0.45, pitch - 0.3];
    frame = [0x2f3236, 0.1];
  } else if (age === 3) {
    // Fins between the windows, dark glass over and under them: a storey is all one.
    count = bays(1.8);
    wide = (along / count - 0.3) * 0.85;
    [sill, head] = [0, pitch];
    frame = [0x565d65, 0.2];
  } else if (age === 2) {
    count = runL >= 1.5 ? bays(1.45) : 0;
    wide = along / count - 0.08;
    [sill, head] = [1, pitch - 0.55];
    frame = [0x8d9196, 0.08];
  } else {
    wide = age ? 1.1 : 1.4;
    count = Math.min(bays(age ? 2.6 : 2.8), Math.floor(runL / (wide + 0.7)));
    [sill, head] = age ? [0.8, pitch - 0.45] : [0.85, pitch - 0.6];
    frame = age ? [mean([colour, 0.3], [0xe9e1cf, 0.7]), 0.34] : [0xefeae0, 0.2];
  }
  const width = along / Math.max(count, 1);
  if (count && wide < 0.3) count = 0;
  const framed = Math.max(0, Math.min(frame[1], width - wide));
  const stone =
    tone >= 0.4 && !(age === 3 && house)
      ? between(0x8d867b, 0xa39a8b, (tone * 7.7) % 1)
      : undefined;
  const panes: Pane[] = [];
  for (let s = 0; s < storeys; s++) {
    const floor = streetH + s * pitch;
    const glass = homeGlass(glassy || age === 3, floor + pitch / 2);
    const banded = (wall: number, rows: number) =>
      mean(
        ...([
          [glass, wide * rows],
          [frame[0], framed * rows],
        ] as const),
        ...([[wall, width - (wide + framed) * rows]] as const),
      );
    if (storey.base && s === 0 && stone !== undefined) {
      // The plinth and the stone to the sills; over them the windows and their stone in one.
      const all = { from: 0, to: runL, solid: true };
      const foot = count ? Math.max(0.55, sill) : pitch;
      const colour = mean([0x5f5a52, 0.55 * 0.85], [stone, foot - 0.55 * 0.85]);
      panes.push({ ...all, low: floor, high: floor + foot, colour });
      if (count)
        panes.push({
          ...{ ...all, low: floor + foot, high: floor + pitch },
          colour: banded(stone, (head - foot) / (pitch - foot)),
        });
    } else if (count)
      panes.push({
        ...{ from: inset + 0.3, to: runL - inset - 0.3, low: floor + sill, high: floor + head },
        colour: banded(colour, 1),
      });
  }
  return panes;
}

/** `modelShopfront` from far off: units with their glass, and a sign over it in some shop's colour. */
function shopPanels({ colour }: Wall, runL: number, streetH: number): Pane[] {
  const wall = dimmed(colour, 0.82);
  const all = { from: 0, to: runL, solid: true };
  if (runL < 3) return [{ ...all, low: 0, high: streetH, colour: wall }];
  const unit = runL / Math.max(1, Math.floor(runL / 6.5 + 0.5));
  const glazed = ((streetH - 1.45) / streetH) * ((unit - 2 * Math.min(0.35, 0.1 * unit)) / unit);
  const panel = (low: number, high: number, own: number): Pane => ({
    ...{ ...all, low, high },
    colour: mean([shopGlass(0.31), glazed], [own, 1 - glazed]),
  });
  return [
    panel(0, streetH - 0.92, wall),
    panel(streetH - 0.92, streetH - 0.22, mean([wall, 0.3], [0x5f4d43, 0.7])),
  ];
}

/** The offices of `modelFacadeKinds`: ribbon windows, a curtain wall, or windows in stone. */
function officePanes(
  { kind, variant, colour, heightM }: Wall,
  start: number,
  runL: number,
  storeys: number,
  pitch: number,
): Pane[] {
  // A curtain wall: glass from the ground to the eaves, but for its mullions and transoms.
  if (kind === 2) {
    const glass = mean([curtainGlass(0.45), 0.96], [0x9fb3c3, 0.04]);
    const pane = { from: 0.03, to: runL - 0.03, low: 0, high: heightM };
    return runL > 0.4 ? [{ ...pane, colour: mean([dimmed(glass, 0.93), 0.9], [colour, 0.1]) }] : [];
  }
  const panes: Pane[] = [];
  const count =
    kind === 3 ? Math.min(Math.floor(runL / 2.7 + 0.5), Math.floor(runL / 2.3)) : +(runL > 0.4);
  const width = runL / Math.max(count, 1);
  for (let s = 0; s < storeys; s++) {
    const y = s * pitch,
      street = s === 0 && pitch > 3.2;
    const [low, high] =
      kind === 1 ? (street ? [0.05, 0.86] : [0.36, 0.9]) : street ? [0.1, 0.86] : [0.24, 0.84];
    const half = kind === 3 ? Math.min(street ? 1.1 : 0.8, 0.4 * width) : width / 2 - 0.035;
    for (let k = 0; k < count; k++) {
      const middle = (k + 0.5) * width;
      const tone = hash2(s + 0.37 + variant * 57, k + start * 1.618 + variant * 57);
      panes.push({
        from: middle - half,
        to: middle + half,
        low: y + low * pitch,
        high: y + high * pitch,
        colour:
          kind === 1
            ? mean([ribbonGlass(0.275 + 0.25 * smooth(3, 40, y)), 0.95], [colour, 0.05])
            : stoneGlass(0.18 + 0.3 * tone + 0.2 * smooth(3, 30, y)),
      });
    }
  }
  return panes;
}

/** A church's or a chapel's windows, in tiers, each with a pointed head. */
function churchPanes({ kind, variant, heightM }: Wall, start: number, runL: number): Pane[] {
  const chapel = kind === 5;
  const count = Math.floor(runL / (chapel ? 3.6 : 5.6) + 0.5);
  if (!count || heightM < 3) return [];
  const width = runL / count;
  const plinth = chapel ? 0.6 : 1.1,
    usable = Math.max(heightM - (chapel ? 0.45 : 0.9) - plinth, 0.5);
  const tiers = Math.max(1, Math.floor(usable / 15 + 0.6)),
    tierM = usable / tiers;
  const w = chapel ? Math.min(0.42 * width, 1) : Math.min(0.4 * width, 2.4);
  const peakM = chapel ? w / 2 : 0.866 * w;
  const sill = chapel ? Math.min(1, 0.25 * tierM) : Math.min(2.2, 0.22 * tierM);
  const spring = tierM - (chapel ? 0.45 : 1.1) - peakM;
  if (spring <= sill) return [];
  return Array.from({ length: count * tiers }, (_, i) => {
    const k = i % count,
      low = plinth + Math.floor(i / count) * tierM;
    const middle = (k + 0.5) * width;
    return {
      ...{ from: middle - w / 2, to: middle + w / 2, low: low + sill, high: low + spring, peakM },
      colour: churchGlass(0.3 + 0.25 * hash2(k + start + variant * 7, i)),
    };
  });
}

/** `modelBigBox`: a band in the brand's colour, and the way in on the first run. */
function boxPanes({ heightM, seed }: Wall, start: number, runL: number): Pane[] {
  const { widthM, heightM: door, bandM } = bigBoxEntrance(heightM, runL);
  const panes: Pane[] = [
    {
      ...{ from: 0, to: runL, low: heightM - 0.2 - bandM, high: heightM - 0.2 },
      colour: brandColours[bigBoxBrand(seed)]!,
      solid: true,
    },
  ];
  if (start === 0 && runL > widthM + 1)
    panes.push({
      ...{ from: (runL - widthM) / 2, to: (runL + widthM) / 2, low: 0, high: door },
      colour: shopGlass(0.45),
    });
  return panes;
}

/** `modelIndustrialWall`: the windows of an old works, or a strip of them high up, and the gates. */
function shedPanes({ code, heightM, shade }: Wall, start: number, runL: number): Pane[] {
  const panes: Pane[] = [];
  const age = Math.floor(code / styleBits.age) % 4;
  let gateM: number;
  if (age === 1) {
    const count = Math.max(1, Math.floor(runL / 4.5 + 0.5)),
      width = runL / count;
    const w = Math.min(1.9, width - 1.2);
    if (runL >= 4 && heightM >= 2.8 && w >= 0.6)
      for (let k = 0; k < count; k++)
        panes.push({
          ...{ from: (k + 0.5) * width - w / 2, to: (k + 0.5) * width + w / 2 },
          ...{ low: 1.1, high: Math.min(heightM - 1, 4.6), colour: shedGlass },
        });
    gateM = 3.9;
  } else {
    const isNew = age === 3;
    const top = isNew
      ? heightM - 0.85 - Math.min(1.4, Math.max(0.8, 0.12 * heightM))
      : heightM - 0.9;
    const low = top - (isNew ? 1 : 0.9);
    if (runL >= 8 && heightM >= (isNew ? 6 : 5))
      panes.push({ from: 1, to: runL - 1, low, high: top, colour: shedGlass });
    gateM = isNew ? low - 0.4 : 4.5;
  }
  const roll = hash2(Math.floor(start * 0.37), shade);
  if (runL >= 14 && heightM >= 3.5 && roll <= (age === 1 ? 0.25 : 0.4)) {
    const gates = age === 1 ? 1 : Math.max(1, Math.floor((runL - 4) / 12));
    const high = Math.min(gateM, heightM - 1.2);
    const first = (runL - (gates - 1) * 12) / 2;
    const colour =
      age === 1
        ? roll < 0.12
          ? 0x2f4a3a
          : 0x5a3a2a
        : roll < 0.15
          ? 0x5f7589
          : roll < 0.25
            ? 0xb9b4a6
            : 0x8d939a;
    if (high > 1)
      for (let k = 0; k < gates; k++) {
        const at = first + k * 12;
        panes.push({ from: at - 2, to: at + 2, low: 0, high, colour, solid: true });
      }
  }
  return panes;
}

const signedArea = (ring: readonly Vec2[]) => {
  let area = 0;
  for (let i = 1; i < ring.length; i++)
    area += ring[i - 1]!.x * ring[i]!.y - ring[i]!.x * ring[i - 1]!.y;
  return area;
};

/** The openings in the walls of one building piece, as buildContext gives it. */
export function drawWindows(source: RoofSource, glass: MeshWriter, walls: MeshWriter) {
  const { piece, outline, style, wallM, base } = source;
  const low = piece.minHeightM ?? 0;
  if (!style || wallM === undefined || piece.sub === 'roof' || !(wallM > low)) return;
  if (!hasWindows(piece, wallM - low)) return;
  const shade = shadeOf(buildingSeed(piece)),
    x = Math.fround(source.kind ?? 0);
  const wall: Wall = {
    ...{ heightM: wallM - low, ...kindOf(x), shade, tone: toneOf(x) },
    colour: wallColour(x, shade, style[0], style[1]),
    ...{ seed: buildingSeed(outline), look: style[0], code: style[1], levels: piece.levels },
  };
  piece.rings.forEach((given, r) => {
    // As context.ts `facade` lays it.
    const ring = signedArea(given) > 0 === (r === 0) ? given : [...given].reverse();
    const runs = wallRuns(ring);
    const made = new Map<number, Pane[]>();
    let distance = 0;
    for (let i = 1; i < ring.length; i++) {
      const a = ring[i - 1]!,
        b = ring[i]!;
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      const [start, runL] = runs[i - 1]!;
      // Where this stretch of wall lies along its run.
      const from = distance - start;
      distance += length;
      if (length < 0.2) continue;
      let panes = made.get(start);
      if (!panes) made.set(start, (panes = panesOf(wall, start, runL)));
      const dx = (b.x - a.x) / length,
        dy = (b.y - a.y) / length;
      const x0 = a.x + dy * PROUD_M,
        z0 = a.y - dx * PROUD_M;
      for (const pane of panes) {
        const p = Math.max(pane.from - from, 0),
          q = Math.min(pane.to - from, length);
        if (q - p < 0.1 || pane.high - pane.low < 0.1) continue;
        const mesh = pane.solid ? walls : glass;
        const y0 = base + low + pane.low,
          y1 = base + low + pane.high;
        const corner = (u: number, y: number) =>
          mesh.corner(x0 + dx * u, y, z0 + dy * u, dy, 0, -dx, pane.colour);
        corner(p, y0);
        corner(p, y1);
        corner(q, y1);
        corner(p, y0);
        corner(q, y1);
        corner(q, y0);
        if (pane.peakM && q - p > 0.9 * (pane.to - pane.from)) {
          corner(p, y1);
          corner((p + q) / 2, y1 + pane.peakM);
          corner(q, y1);
        }
      }
    }
  });
}
