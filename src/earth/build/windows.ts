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
  asDrawn,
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
} from './colour';
import type { MeshWriter } from './writer';

// The app draws windows, shopfronts and doors in its building shader (src/render3d/style-looks.ts),
// and so does a tile's mesh `facades`. The walls of a `light` tile carry a few numbers in its place
// (`Grid`), from which a much smaller shader (materials.ts) draws plain windows, by the same storeys,
// bays, widths, sills and heads, each in the mean colour of its glass, frame and blind. The openings
// of churches, sheds and retail boxes, which are no grid, are flat panes a hand's breadth before the
// wall.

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
}

/** The windows of one wall run: `bays` along it and `storeys` over the street storey, `streetH`
 * tall (none: 0), each `pitch` tall. Of a bay the window has the share `wide`, of a storey what is
 * between `sill` and `head`. `street`: the colour of the street storey, which with `based` is the
 * first of the storeys, a darker stone round the windows. */
export interface Grid {
  bays: number;
  storeys: number;
  streetH: number;
  pitch: number;
  wide: number;
  sill: number;
  head: number;
  glass: number;
  street: number;
  based: boolean;
}

/** Of a building piece's wall: `x` as `facade.x` has it, its height and window pitch, the numbers of
 * its style, its colour, and the length of the run. Undefined: its openings are no grid, or it has
 * none. */
export function gridOf(
  x: number,
  shade: number,
  [look, code]: readonly [number, number],
  { heightM, pitchM, runL, colour }: Record<'heightM' | 'pitchM' | 'runL' | 'colour', number>,
): Grid | undefined {
  const { kind } = kindOf(x);
  if (!(pitchM > 0) || !(runL > 0.4) || kind >= 4) return undefined;
  if (!kind && (has(code, styleBits.bigBox) || has(code, styleBits.industrial))) return undefined;
  const none = { street: colour, streetH: 0, based: false };
  const glassy = !kind && isGlass(shade, code);
  if (code < 0.5) {
    const [wide, sill, head] = glassy ? [0.86, 0.06, 0.9] : [0.5, 0.31, 0.76];
    return {
      ...{ ...none, wide, sill, head, pitch: pitchM, storeys: Math.round(heightM / pitchM) },
      ...{ bays: runL / (glassy ? 1.6 : 2.8), glass: homeGlass(glassy, heightM / 2) },
    };
  }
  const lay = Math.floor(look / 65536);
  const ground = kind ? 0 : Math.floor(code / styleBits.ground) % 4;
  const { streetH, storeys, pitch } = facadeLayout(
    heightM,
    has(code, styleBits.mappedLevels) ? Math.round(heightM / pitchM) : undefined,
    ground === grounds.shop,
    lay % 8,
    Math.floor(lay / 8) % 4,
  );
  const grid = { ...none, streetH, storeys, pitch };
  if (kind) {
    const bays = Math.max(1, Math.floor(runL / [1.35, 1.5, 2.7][kind - 1]! + 0.5));
    // Ribbon windows, a curtain wall, or windows in stone.
    if (kind === 1) {
      const glass = ribbonGlass(0.275 + 0.25 * smooth(3, 40, heightM / 2));
      return { ...grid, bays, wide: 0.95, sill: 0.36, head: 0.9, glass };
    }
    if (kind === 2) return { ...grid, bays, wide: 0.96, sill: 0.03, head: 0.97, glass: 0x35475a };
    const own = Math.min(bays, Math.floor(runL / 2.3));
    return {
      ...{ ...grid, bays: own, wide: Math.min(0.8, (1.6 * own) / runL), sill: 0.24, head: 0.84 },
      glass: stoneGlass(0.28 + 0.2 * smooth(3, 30, heightM / 2)),
    };
  }
  const tone = toneOf(x);
  const age = glassy ? 0 : Math.floor(code / styleBits.age) % 4;
  const house = has(code, styleBits.house);
  const based = ground === grounds.base && tone >= 0.4 && !(age === 3 && house);
  const street = based
    ? // With the darker plinth at its foot.
      mean([between(0x8d867b, 0xa39a8b, (tone * 7.7) % 1), 0.85], [0x5f5a52, 0.15])
    : streetH
      ? shopColour(colour, runL, streetH)
      : colour;
  const { bays, wideM, sillM, headM, frame } = homeWindows(code, look, age, runL, pitch, glassy);
  // Too short for a window.
  if (!bays || wideM < 0.3)
    return {
      ...grid,
      street,
      based,
      bays: 0,
      storeys: 0,
      wide: 0,
      sill: 0,
      head: 0,
      glass: colour,
    };
  const width = runL / bays;
  // The frame counts to the window, which has the mean of the two.
  const framed = Math.max(0, Math.min(frame[1], width - wideM));
  const glass = homeGlass(glassy || age === 3, heightM / 2);
  return {
    ...{ ...grid, street, based, bays },
    ...{ wide: (wideM + framed) / width, sill: sillM / pitch, head: headM / pitch },
    glass: mean([glass, wideM], [frame[0], framed]),
  };
}

/** The glass of homes, with the blinds that are drawn down over some of it. */
const homeGlass = (bright: boolean, y: number) =>
  mean([plainGlass((bright ? 0.35 : 0.18) + 0.125 * smooth(3, 30, y)), 0.85], [0xaca391, 0.15]);

/** What accents a new block's windows (the shader's `accent`), by facade-style.ts `accent`. */
const accents = [
  ...[0x3e4247, 0x8e8a83, 0xb5653f, 0xc9a25a, 0x8c9a80, 0xa77b52, 0x4f6f78, 0xe8e6e0],
];

/** `modelBays` and `modelApartment`: the bays of a run, the window in each, and what stands round it
 * (its colour, and its width on both sides together). */
function homeWindows(
  code: number,
  look: number,
  age: number,
  runL: number,
  pitch: number,
  glassy: boolean,
): {
  bays: number;
  wideM: number;
  sillM: number;
  headM: number;
  frame: readonly [colour: number, widthM: number];
} {
  const bays = (widthM: number) => Math.max(0, Math.floor(runL / widthM + 0.5));
  if (has(code, styleBits.apartment) && !glassy) {
    const count = runL >= 3 ? Math.max(1, bays(3.6)) : 0;
    const width = runL / count;
    const [sillM, headM] = [0.06, pitch - 0.35];
    if (has(code, styleBits.penthouse))
      return { bays: count, wideM: width - 0.4, sillM, headM, frame: [0x3b4046, 0.12] };
    const [tall, low] = [Math.min(2.2, width - 0.9), Math.min(1.4, width - 1)];
    const accent = accents[Math.floor(code / styleBits.accent) % 8]!;
    const variant = Math.floor(code / styleBits.apartmentVariant) % 4;
    return {
      ...{ bays: count, sillM, headM },
      // Every other window is lower, or none.
      wideM:
        Math.floor(look / 65536) >= 64
          ? tall
          : (tall + (low * (headM - 0.9)) / (headM - sillM)) / 2,
      frame: [accent, [0.6, 0.44, 1.8, 0][variant]!],
    };
  }
  if (glassy) {
    const count = Math.max(1, bays(1.6));
    const wideM = runL / count - 0.1;
    return { bays: count, wideM, sillM: 0.1, headM: pitch - 0.12, frame: [0xefeae0, 0.03] };
  }
  if (age === 3 && has(code, styleBits.house)) {
    const count = runL >= 2 ? Math.max(1, Math.floor((runL - 1) / 3 + 0.5)) : 0;
    const wideM = Math.min(2.4, runL / count - 0.8);
    return { bays: count, wideM, sillM: 0.45, headM: pitch - 0.3, frame: [0x2f3236, 0.1] };
  }
  if (age === 3) {
    // Fins between the windows, dark glass over and under them.
    const count = bays(1.8);
    const wideM = runL / count - 0.3;
    return { bays: count, wideM, sillM: 0.05, headM: pitch - 0.1, frame: [0x565d65, 0.06] };
  }
  if (age === 2) {
    const count = runL >= 1.5 ? bays(1.45) : 0;
    const wideM = runL / count - 0.08;
    return { bays: count, wideM, sillM: 1, headM: pitch - 0.55, frame: [0x8d9196, 0.04] };
  }
  const wideM = age ? 1.1 : 1.4;
  const count = Math.min(bays(age ? 2.6 : 2.8), Math.floor(runL / (wideM + 0.7)));
  return age
    ? { bays: count, wideM, sillM: 0.8, headM: pitch - 0.45, frame: [0xe9e1cf, 0.2] }
    : { bays: count, wideM, sillM: 0.85, headM: pitch - 0.6, frame: [0xefeae0, 0.1] };
}

/** `modelShopfront` from far off: the mean of its glass, its piers and its sign, in some shop's
 * colour. */
function shopColour(colour: number, runL: number, streetH: number) {
  const wall = dimmed(colour, 0.82);
  if (runL < 3) return wall;
  const unit = runL / Math.max(1, Math.floor(runL / 6.5 + 0.5));
  const glazed =
    (Math.max(0, streetH - 1.45) / streetH) * ((unit - 2 * Math.min(0.35, 0.1 * unit)) / unit);
  const sign = (1 - glazed) * Math.min(1, 0.49 / streetH);
  return mean([shopGlass(0.31), glazed], [0x5f4d43, sign], [wall, 1 - glazed - sign]);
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

/** The openings that are no grid in the walls of one building piece, as buildContext gives it. */
export function drawWindows(source: RoofSource, glass: MeshWriter, walls: MeshWriter) {
  const { piece, outline, style, wallM, base } = source;
  const low = piece.minHeightM ?? 0;
  if (!style || wallM === undefined || piece.sub === 'roof' || !(wallM > low)) return;
  if (!hasWindows(piece, wallM - low)) return;
  const { kind, variant } = kindOf(Math.fround(source.kind ?? 0));
  const [look, code] = style;
  const draw =
    kind >= 4
      ? churchPanes
      : kind
        ? undefined
        : has(code, styleBits.bigBox)
          ? boxPanes
          : has(code, styleBits.industrial)
            ? shedPanes
            : undefined;
  if (!draw) return;
  const wall: Wall = {
    ...{ heightM: wallM - low, kind, variant, look, code },
    ...{ shade: shadeOf(asDrawn(source).seed), seed: buildingSeed(outline) },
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
      if (!panes) made.set(start, (panes = draw(wall, start, runL)));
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
