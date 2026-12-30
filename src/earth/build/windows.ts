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
import { between, hash2, kindOf, ramp, shadeOf, unpacked } from './colour';
import type { MeshWriter } from './writer';

// The app draws windows, shopfronts and doors in its building shader (src/render3d/style-looks.ts),
// and so does a tile's mesh `facades`. A `light` tile has no such mesh: here the same openings stand
// as flat panes a hand's breadth before the wall, by the shader's own measures: the storeys of
// `facadeLayout`, and its bays, widths, sills and heads. Left out is what is drawn round and in a
// window (frames, sills, shutters, blinds) and the walls' brick and joints.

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
const fract = (x: number) => x - Math.floor(x);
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
  /** For a light build, the walls' colour: a storey's windows are one band, in the mean of the wall and
   * the glass, as the shader has them from far off. */
  mean?: number;
}

const has = (code: number, bit: number) => Math.floor(code / bit) % 2 === 1;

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
  const panes = streetH ? shopPanes(wall, start, runL, streetH) : [];
  homePanes(wall, start, runL, { streetH, storeys, pitch, base: ground === grounds.base }, panes);
  return panes;
}

/** `modelBays` and `modelApartment`, with the doors of `modelBase`. */
function homePanes(
  { code, look, shade, variant, mean }: Wall,
  start: number,
  runL: number,
  storey: { streetH: number; storeys: number; pitch: number; base: boolean },
  panes: Pane[],
) {
  const { streetH, storeys, pitch } = storey;
  const wallMaterial = Math.floor(code / styleBits.material) % 8;
  const flats = has(code, styleBits.apartment);
  const glassy =
    wallMaterial === 7 || (shade >= 9.55 && !flats && !has(code, styleBits.mappedFinish));
  const age = glassy ? 0 : Math.floor(code / styleBits.age) % 4;
  const house = has(code, styleBits.house);
  const newHouse = age === 3 && house;
  let count: number, width: number, from: number, wide: number;
  if (flats) {
    count = runL >= 3 ? Math.max(1, Math.floor(runL / 3.6 + 0.5)) : 0;
    width = runL / Math.max(count, 1);
    from = 0;
    wide = 0;
  } else if (newHouse) {
    count = runL >= 2 ? Math.max(1, Math.floor((runL - 1) / 3 + 0.5)) : 0;
    width = (runL - 1) / Math.max(count, 1);
    from = 0.5;
    wide = Math.min(2.4, width - 0.8);
  } else if (glassy || age === 2) {
    // A ribbon, or a wall of glass: one pane a storey.
    count = runL > 1.5 ? 1 : 0;
    from = glassy ? 0.05 : 0.5;
    width = runL - 2 * from;
    wide = width;
  } else if (age === 3) {
    count = Math.max(0, Math.floor((runL - 1) / 1.8 + 0.5));
    width = (runL - 1) / Math.max(count, 1);
    from = 0.5;
    wide = width - 0.3;
  } else {
    wide = age ? 1.1 : 1.4;
    count = Math.min(Math.floor(runL / (age ? 2.6 : 2.8) + 0.5), Math.floor(runL / (wide + 0.7)));
    width = runL / Math.max(count, 1);
    from = 0;
  }
  const doorAt = hash2(start * 0.37 + runL, variant * 11);
  const doored = storey.base && runL > 4.5 && doorAt < (house ? 0.55 : 0.8);
  const doorBay = Math.floor(doorAt * count);
  const lay = Math.floor(look / 65536);
  if (mean !== undefined) {
    if (!count) return;
    if (flats) wide = Math.min(1.8, width - 0.95);
    const [sill, over] = flats
      ? [0.5, 0.35]
      : glassy
        ? [0.1, 0.12]
        : age
          ? [0.8, 0.45]
          : [0.85, 0.6];
    const colour = between(mean, plainGlass(0.25), Math.max(0, wide / width));
    for (let s = 0; s < storeys; s++) {
      const floor = streetH + s * pitch;
      panes.push({
        ...{
          from: from + 0.3,
          to: runL - from - 0.3,
          low: floor + sill,
          high: floor + pitch - over,
        },
        colour,
      });
    }
    return;
  }
  for (let s = 0; s < storeys; s++) {
    const floor = streetH + s * pitch;
    for (let k = 0; k < count; k++) {
      const middle = from + (k + 0.5) * width;
      const roll = hash2(k + start * 1.618 + shade, s + shade);
      let sill: number,
        head: number,
        w = wide;
      if (flats) {
        const tall = lay >= 64 || (k + (Math.floor(lay / 32) % 2)) % 2 < 0.5;
        w = tall ? Math.min(2.2, width - 0.9) : Math.min(1.4, width - 1);
        sill = tall ? 0.06 : 0.9;
        head = pitch - 0.35;
      } else if (glassy) [sill, head] = [0.1, pitch - 0.12];
      else if (newHouse) [sill, head] = [roll < 0.4 ? 0.08 : 0.7, pitch - 0.3];
      else if (age === 3) [sill, head] = [0.15, pitch - 0.3];
      else if (age === 2) [sill, head] = [1, pitch - 0.55];
      else if (age === 1) [sill, head] = [0.8, pitch - 0.45];
      else [sill, head] = [0.85, pitch - 0.6];
      if (w < 0.3) continue;
      if (
        s === 0 &&
        doored &&
        count > 1 &&
        (k === doorBay || (!house && runL > 30 && Math.abs(k - doorBay) % 6 === 0))
      ) {
        const half = house ? 0.5 : 0.625;
        const tone = fract(doorAt * 13.7);
        panes.push({
          from: middle - half,
          to: middle + half,
          low: floor,
          high: floor + Math.min(2.35, pitch - 0.4),
          colour: doorColours[[0.3, 0.45, 0.6, 0.72, 0.86, 2].findIndex((share) => tone < share)]!,
          solid: true,
        });
        continue;
      }
      const sky = 0.25 * smooth(3, 30, floor + 0.5 * pitch) * fract(roll * 97.13);
      panes.push({
        from: middle - w / 2,
        to: middle + w / 2,
        low: floor + sill,
        high: floor + head,
        colour: plainGlass((glassy || age === 3 ? 0.35 : 0.18) + sky),
      });
    }
  }
}
const doorColours = [0x4a3426, 0x2f4a3a, 0x2b3a52, 0x6a2a22, 0x3a3d40, 0xe3ded3];

/** `modelShopfront`: units with their glass and a sign over it. */
function shopPanes({ variant }: Wall, start: number, runL: number, streetH: number): Pane[] {
  if (runL < 3) return [];
  const units = Math.max(1, Math.floor(runL / 6.5 + 0.5)),
    width = runL / units;
  const pier = Math.min(0.35, 0.1 * width);
  return Array.from({ length: units }, (_, k): Pane[] => {
    const u = hash2(k + start * 1.618, variant * 23 + 0.5);
    const at = k * width;
    return [
      {
        ...{ from: at + pier, to: at + width - pier, low: 0.45, high: streetH - 1 },
        colour: shopGlass(0.3 + 0.2 * u),
      },
      {
        ...{ from: at, to: at + width, low: streetH - 0.92, high: streetH - 0.22 },
        colour: signColours[[0.22, 0.4, 0.56, 0.72, 0.86, 2].findIndex((share) => u < share)]!,
        solid: true,
      },
    ];
  }).flat();
}
const signColours = [0x2f3a2e, 0x22304a, 0x6a2a22, 0x2a2c30, 0xd9cfb8, 0x8a2f26];

/** The offices of `modelFacadeKinds`: ribbon windows, a curtain wall, or windows in stone. */
function officePanes(
  { kind, variant }: Wall,
  start: number,
  runL: number,
  storeys: number,
  pitch: number,
): Pane[] {
  const panes: Pane[] = [];
  const count =
    kind === 3 ? Math.min(Math.floor(runL / 2.7 + 0.5), Math.floor(runL / 2.3)) : +(runL > 0.4);
  const width = runL / Math.max(count, 1);
  for (let s = 0; s < storeys; s++) {
    const y = s * pitch,
      street = s === 0 && pitch > 3.2;
    const [low, high] =
      kind === 1
        ? street
          ? [0.05, 0.86]
          : [0.36, 0.9]
        : kind === 2
          ? [0.25, 0.985]
          : street
            ? [0.1, 0.86]
            : [0.24, 0.84];
    const half =
      kind === 3
        ? Math.min(street ? 1.1 : 0.8, 0.4 * width)
        : width / 2 - (kind === 1 ? 0.035 : 0.03);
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
            ? ribbonGlass(0.2 + 0.3 * tone * tone + 0.25 * smooth(3, 40, y))
            : kind === 2
              ? curtainGlass(tone)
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
export function drawWindows(
  source: RoofSource,
  glass: MeshWriter,
  walls: MeshWriter,
  light = false,
) {
  const { piece, outline, style, wallM, base } = source;
  const low = piece.minHeightM ?? 0;
  if (!style || wallM === undefined || piece.sub === 'roof' || !(wallM > low)) return;
  if (!hasWindows(piece, wallM - low)) return;
  const seed = buildingSeed(piece);
  const wall: Wall = {
    ...{ heightM: wallM - low, ...kindOf(source.kind ?? 0), shade: shadeOf(seed) },
    ...{ seed: buildingSeed(outline), look: style[0], code: style[1], levels: piece.levels },
    ...(light && { mean: unpacked(style[0]) }),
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
