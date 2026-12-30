import { childSeed, sequence, stream } from '../geo/seed';
import {
  BoxGeometry,
  CanvasTexture,
  Color,
  ConeGeometry,
  CylinderGeometry,
  Group,
  InstancedMesh,
  Matrix4,
  MeshLambertMaterial,
  Quaternion,
  SRGBColorSpace,
  Vector3,
  type BufferGeometry,
} from 'three';
import { addRange, wallRuns, type SourceRange } from './context';
import {
  bigBoxBrand,
  bigBoxEntrance,
  boxCorners,
  brandColours,
  industrialKinds,
  isBigBox,
  penthouseM,
} from './facade-style';
import { accessoryRadiusM } from './guessed-roofs';
import { buildingSeed } from '../render/lighting';
import { solarShare, type FinishName, type RoofRegion } from './roof-finish';
import { buildingPieces, tagTopM } from './roofs';
import type { City } from '../schema';

// The diorama style's scene extras (docs/decisions/2026-12-08-map-styles.md): what a flat roof
// carries, and the signs on a dense street. Parapets along each flat roof's edge, plant boxes,
// stair bulkheads and the odd water tank on it; rooftop billboards and vertical blade signs in red,
// white and navy. The signs are abstract (blocks and discs, no lettering or marks), lit a little
// after dark. Placement is seeded by each building's outline, so it is the same in every frame,
// every rebuild and every format.

type Features = NonNullable<City['context']>['features'];
type Area = Extract<Features[number], { kind: 'area' }>;
interface P {
  x: number;
  y: number;
}

/** TASK-593: the roof props' own stream of a building's seed. */
const roll = stream('rooftop');

function inside(ring: readonly P[], p: P) {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!,
      b = ring[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x)
      hit = !hit;
  }
  return hit;
}
function edgeDistance(ring: readonly P[], p: P) {
  let best = Infinity;
  for (let i = 1; i < ring.length; i++) {
    const a = ring[i - 1]!,
      b = ring[i]!;
    const dx = b.x - a.x,
      dy = b.y - a.y,
      l = dx * dx + dy * dy;
    const t = l ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l)) : 0;
    best = Math.min(best, Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy));
  }
  return best;
}
function ringArea(ring: readonly P[]) {
  let area = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!,
      b = ring[(i + 1) % ring.length]!;
    area += a.x * b.y - b.x * a.y;
  }
  return area / 2;
}
function closed(ring: readonly P[]) {
  const a = ring[0]!,
    b = ring[ring.length - 1]!;
  return a.x === b.x && a.y === b.y ? ring : [...ring, a];
}

/** Abstract signs: rows of glyph-like blocks, discs and stripes on red, white or navy. */
function signTexture(design: number, wide: boolean) {
  const w = wide ? 512 : 128,
    h = wide ? 192 : 512;
  const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
  const g = canvas.getContext('2d')!;
  const red = '#c23a2c',
    white = '#f1eee7',
    navy = '#1f2b44',
    ink = '#2a2c30';
  const rand = sequence(childSeed(design, 'sign'));
  const glyphs = (x0: number, y0: number, x1: number, y1: number, size: number, colour: string) => {
    g.fillStyle = colour;
    const vertical = y1 - y0 > x1 - x0;
    const step = size * 1.25;
    for (let a = vertical ? y0 : x0; a + size <= (vertical ? y1 : x1); a += step) {
      const x = vertical ? x0 : a,
        y = vertical ? a : y0;
      // A glyph: two to four strokes inside its cell.
      const strokes = 2 + Math.floor(rand() * 3);
      for (let s = 0; s < strokes; s++) {
        const horizontal = rand() < 0.5;
        const p = rand() * 0.7,
          q = 0.15 + rand() * 0.25;
        if (horizontal) g.fillRect(x, y + p * size, size * (0.5 + rand() * 0.5), size * 0.16);
        else g.fillRect(x + p * size, y, size * 0.16, size * (0.4 + q));
      }
    }
  };
  const disc = (x: number, y: number, radius: number, colour: string) => {
    g.fillStyle = colour;
    g.beginPath();
    g.arc(x, y, radius, 0, Math.PI * 2);
    g.fill();
  };
  if (wide) {
    if (design === 0) {
      g.fillStyle = red;
      g.fillRect(0, 0, w, h);
      glyphs(36, 54, 330, 54 + 80, 80, white);
      disc(420, 96, 56, white);
    } else if (design === 1) {
      g.fillStyle = white;
      g.fillRect(0, 0, w, h);
      disc(100, 96, 62, red);
      glyphs(200, 40, 480, 40 + 50, 50, ink);
      glyphs(200, 110, 420, 110 + 40, 40, '#7a7d82');
    } else if (design === 2) {
      g.fillStyle = navy;
      g.fillRect(0, 0, w, h);
      glyphs(40, 44, 470, 44 + 70, 70, white);
      g.fillStyle = red;
      g.fillRect(0, h - 34, w, 34);
    } else {
      g.fillStyle = white;
      g.fillRect(0, 0, w * 0.55, h);
      g.fillStyle = red;
      g.fillRect(w * 0.55, 0, w * 0.45, h);
      glyphs(30, 60, 250, 60 + 72, 72, red);
      glyphs(310, 66, 490, 66 + 60, 60, white);
    }
  } else if (design === 0) {
    g.fillStyle = red;
    g.fillRect(0, 0, w, h);
    glyphs(24, 30, 24 + 80, h - 30, 80, white);
  } else if (design === 2) {
    // Stacked panels, one sign per storey of a tall corner billboard.
    const bands: [number, string, string][] = [
      [0.18, red, white],
      [0.3, '#5f9a8a', white],
      [0.22, '#e9e3d6', ink],
      [0.3, red, white],
    ];
    let y = 0;
    for (const [share, fill, mark] of bands) {
      const bh = share * h;
      g.fillStyle = fill;
      g.fillRect(0, y, w, bh);
      if (fill === red && y === 0) disc(w / 2, y + bh / 2, Math.min(36, bh * 0.35), mark);
      else glyphs(22, y + 14, 22 + 84, y + bh - 14, Math.min(84, bh - 28), mark);
      g.fillStyle = 'rgba(0,0,0,0.25)';
      g.fillRect(0, y + bh - 4, w, 4);
      y += bh;
    }
  } else if (design === 3) {
    g.fillStyle = navy;
    g.fillRect(0, 0, w, h * 0.3);
    disc(w / 2, h * 0.15, 38, red);
    g.fillStyle = white;
    g.fillRect(0, h * 0.3, w, h * 0.5);
    glyphs(26, h * 0.3 + 20, 26 + 76, h * 0.8 - 16, 76, red);
    g.fillStyle = red;
    g.fillRect(0, h * 0.8, w, h * 0.2);
    glyphs(30, h * 0.8 + 18, 30 + 68, h - 16, 68, white);
  } else {
    g.fillStyle = white;
    g.fillRect(0, 0, w, h);
    g.fillStyle = red;
    g.fillRect(0, 0, w, 110);
    disc(w / 2, 55, 34, white);
    glyphs(28, 140, 28 + 72, h - 24, 72, ink);
  }
  g.strokeStyle = 'rgba(0,0,0,0.35)';
  g.lineWidth = 6;
  g.strokeRect(3, 3, w - 6, h - 6);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

/** Instanced boxes (or any one geometry), each with its own place, size and colour. */
export class Batch {
  readonly matrices: Matrix4[] = [];
  readonly colours: Color[] = [];
  /** The map object that what is added next belongs to; `mesh()` hands the ranges over in its
   * `userData.sources`. */
  owner?: string;
  private readonly sources: SourceRange[] = [];
  constructor(
    readonly geometry: BufferGeometry,
    readonly material: MeshLambertMaterial,
  ) {}
  /** `tilt` turns it about its own x axis after `angle` turns it about the vertical. */
  add(at: Vector3, angle: number, size: Vector3, colour?: number, tilt = 0) {
    const turn = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), angle);
    if (tilt) turn.multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), tilt));
    this.matrices.push(new Matrix4().compose(at, turn, size));
    this.colours.push(new Color(colour ?? 0xffffff));
    addRange(this.sources, this.owner, 1);
  }
  mesh() {
    const mesh = new InstancedMesh(this.geometry, this.material, Math.max(1, this.matrices.length));
    mesh.count = this.matrices.length;
    this.matrices.forEach((m, i) => {
      mesh.setMatrixAt(i, m);
      mesh.setColorAt(i, this.colours[i]!);
    });
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.userData.sources = this.sources;
    return mesh;
  }
}

const UNIT = [0xb9b7b1, 0xa3a4a4, 0xcfcdc6, 0x86888b, 0x6f7275];
const AWNING = [0xb3392c, 0xb3392c, 0x22304a, 0x2a2c30, 0xd9d2c3];

/** How commercial a spot is, 0 to 1: a smooth field a few blocks across, so signs and awnings
 * gather on some streets and thin out on others rather than sprinkling evenly. */
const commercial = (x: number, y: number) =>
  Math.min(
    1,
    Math.max(
      0,
      0.5 +
        0.32 * Math.sin(x / 150 + 1.3) * Math.sin(y / 180 + 0.7) +
        0.28 * Math.sin((x + 0.6 * y) / 260 + 2.1),
    ),
  );

/** TASK-524: a flat roof with props, for the snow on it (roof-snow.ts): its outline and courtyards
 * (closed rings), how deep its parapet reaches in from them, and what stands on it. */
export interface RoofPlan {
  ring: readonly P[];
  holes: readonly (readonly P[])[];
  parapetM: number;
  items: RoofItem[];
}
/** A prop standing on a roof: a box `w` along its angle by `d` across, centred at (x, y), and how
 * far the snow keeps from it (0: it drifts against it). */
export interface RoofItem {
  x: number;
  y: number;
  angle: number;
  w: number;
  d: number;
  gapM: number;
}
/** TASK-544: what the model city knows of a flat roof beyond its outline: its finish, its
 * greening (roof-finish.ts `greenRoofOf`), whether the building is new, and its penthouse. */
export interface ModelRoofInfo {
  finish: FinishName;
  green: 'extensive' | 'intensive' | undefined;
  newer: boolean;
  penthouse?: { x: number; y: number; angle: number; w: number; d: number };
  /** TASK-546: the penthouse's own roof's finish (roof-finish.ts `penthouseRoofFinish`). */
  penthouseRoof?: FinishName;
}
/** TASK-544: the big plant on a large flat roof in the model city: offices, shops and sheds of
 * 1,200 m² or more, other non-residential roofs of 3,000 m² or more. A plant room on most, one
 * air-handling unit per 2,500 m² (up to four), a pair of cooling towers per 6,000 m² on offices,
 * malls and the larger sheds. Undefined for any other roof. */
const plantKinds = new Set(['office', 'retail', 'commercial', 'mall', 'supermarket', 'hospital']);
const homeKinds = new Set([
  'apartments',
  'residential',
  'house',
  'detached',
  'semidetached_house',
  'terrace',
  'dormitory',
]);
export function largePlantOf(sub: string | undefined, areaM2: number, heightM: number) {
  const kind = sub ?? 'yes';
  const works = plantKinds.has(kind) || industrialKinds.has(kind);
  if (homeKinds.has(kind) || heightM < 4) return undefined;
  if (areaM2 < (works ? 1200 : 3000)) return undefined;
  return {
    plantRoom: !industrialKinds.has(kind) || areaM2 > 5000,
    handlers: Math.min(4, 1 + Math.floor(areaM2 / 2500)),
    towers:
      (plantKinds.has(kind) || areaM2 > 6000) && kind !== 'supermarket'
        ? Math.min(2, Math.floor(areaM2 / 6000) + (plantKinds.has(kind) ? 1 : 0))
        : 0,
  };
}
/** TASK-543: the clearance the model city keeps round each prop on a flat roof, in metres. */
export const roofClearanceM = 0.6;

/** Whether two props' footprints (rectangles `w` along `angle` by `d`, as the props are turned
 * about the vertical) come within `gap` of each other: the separating-axis test on their four
 * edge directions. */
export function itemsOverlap(a: RoofItem, b: RoofItem, gap: number) {
  // Far apart: their bounding circles do not meet (most pairs on a large roof).
  if (Math.hypot(b.x - a.x, b.y - a.y) > (Math.hypot(a.w, a.d) + Math.hypot(b.w, b.d)) / 2 + gap)
    return false;
  const axes = [a.angle, b.angle].flatMap((t) => [
    { x: Math.cos(t), y: -Math.sin(t) },
    { x: Math.sin(t), y: Math.cos(t) },
  ]);
  const reach = (o: RoofItem, n: P) => {
    const u = { x: Math.cos(o.angle), y: -Math.sin(o.angle) },
      v = { x: Math.sin(o.angle), y: Math.cos(o.angle) };
    return (
      (Math.abs(u.x * n.x + u.y * n.y) * o.w) / 2 + (Math.abs(v.x * n.x + v.y * n.y) * o.d) / 2
    );
  };
  return axes.every(
    (n) => Math.abs((b.x - a.x) * n.x + (b.y - a.y) * n.y) < reach(a, n) + reach(b, n) + gap - 1e-9,
  );
}

/** The key of a building piece's roof plan: its outline's first corner, its corners and its height. */
export const roofPlanKey = (ring: readonly P[], heightM: number) =>
  `${ring[0]!.x.toFixed(2)},${ring[0]!.y.toFixed(2)},${ring.length},${heightM}`;

/** TASK-546: a penthouse's slab (its walls and a 0.35 m overhang all round, as guessed-roofs.ts
 * builds it) as a closed ring, and the key of its own roof's plan, on a block `heightM` tall. */
export const penthouseSlab = (box: { x: number; y: number; angle: number; w: number; d: number }) =>
  closed(boxCorners({ ...box, w: box.w + 0.7, d: box.d + 0.7 }));
export const penthousePlanKey = (
  box: { x: number; y: number; angle: number; w: number; d: number },
  heightM: number,
) => roofPlanKey(penthouseSlab(box), heightM + penthouseM);

/** Roof props and signs for the buildings within `radiusM` of `focus`: the group, `setNight`
 * (0 day, 1 night) to light the signs, its disposer, and the plans of the roofs with props.
 * `baseAt`: a building's base from its outline's rings, as the buildings are drawn (footing.ts).
 * TASK-541: `model`, the model city's kit: skylights and the odd solar array as well, and water
 * tanks only in North America (its roofing region; the panels face the sun at noon). */
export function rooftopProps(
  features: Features,
  baseAt: (rings: readonly (readonly P[])[]) => number,
  focus: P,
  radiusM: number,
  signs = true,
  model?: {
    region: RoofRegion;
    sun: 1 | -1;
    /** TASK-544: the flat roofs' finishes, greening and penthouses (guessed-roofs.ts), by
     * `roofPlanKey`. */
    roofs?: ReadonlyMap<string, ModelRoofInfo>;
    /** How far from `focus` low roofs, sheds and retail boxes carry their kits. */
    kitsM?: number;
  },
) {
  const box = new BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  const plain = new MeshLambertMaterial({ color: 0xffffff });
  const tankGeometry = new CylinderGeometry(1, 1, 1, 12).translate(0, 0.5, 0);
  const capGeometry = new ConeGeometry(1, 1, 12).translate(0, 0.5, 0);
  const tankMaterial = new MeshLambertMaterial({ color: 0xffffff });
  const sign = (design: number, wide: boolean) => {
    // Without signs their pictures are not drawn either: a worker has no page to draw them with.
    if (!signs) return new MeshLambertMaterial();
    const map = signTexture(design, wide);
    return new MeshLambertMaterial({
      map,
      emissiveMap: map,
      emissive: 0xffffff,
      emissiveIntensity: 0,
    });
  };
  const blocks = new Batch(box, plain);
  const tanks = new Batch(tankGeometry, tankMaterial);
  const caps = new Batch(capGeometry, tankMaterial);
  const boards = [0, 1, 2, 3].map((d) => new Batch(box, sign(d, true)));
  const blades = [0, 1].map((d) => new Batch(box, sign(d, false)));
  const stacks = [2, 3].map((d) => new Batch(box, sign(d, false)));
  const batches = [blocks, tanks, caps, ...boards, ...blades, ...stacks];
  const up = (x: number, y: number, z: number) => new Vector3(x, y, z);
  const plans = new Map<string, RoofPlan>();

  /** TASK-546: a penthouse's own roof (guessed-roofs.ts builds it on the terrace, `info`): a dark
   * metal coping upstand round its slab, a lift overrun where the slab is big enough, a small air
   * conditioner or two and vent pipes, and solar rows by the block's share (`solarShare`) unless
   * the roof is green; a plan of its own, inside the clearance rule. */
  const penthouseRoof = (
    info: ModelRoofInfo,
    heightM: number,
    roofY: number,
    blockArea: number,
    sub: string | undefined,
    seed: number,
  ) => {
    const box = info.penthouse!;
    const slab = { ...box, w: box.w + 0.7, d: box.d + 0.7 };
    const ring = penthouseSlab(box);
    const corners = ring.slice(0, 4);
    const y = roofY + penthouseM;
    const plan: RoofPlan = { ring, holes: [], parapetM: 0.3, items: [] };
    plans.set(penthousePlanKey(box, heightM), plan);
    const rand = sequence(childSeed(seed, 'penthouse'));
    for (let i = 0; i < 4; i++) {
      const a = corners[i]!,
        b = corners[(i + 1) % 4]!;
      const l = Math.hypot(b.x - a.x, b.y - a.y);
      const n = { x: (box.x - (a.x + b.x) / 2) / l, y: (box.y - (a.y + b.y) / 2) / l };
      const m = Math.hypot(n.x, n.y) || 1;
      blocks.add(
        up((a.x + b.x) / 2 + (n.x / m) * 0.12, y, (a.y + b.y) / 2 + (n.y / m) * 0.12),
        -Math.atan2(b.y - a.y, b.x - a.x),
        up(l, 0.3, 0.24),
        0x4f5357,
      );
    }
    const ux = Math.cos(box.angle),
      uy = -Math.sin(box.angle);
    const vx = Math.sin(box.angle),
      vy = Math.cos(box.angle);
    // A spot on the slab, `clear` in from its edges: along and across the penthouse.
    const spot = (clear: number) => {
      const s = (rand() - 0.5) * Math.max(0, slab.w - 2 * clear),
        t = (rand() - 0.5) * Math.max(0, slab.d - 2 * clear);
      return slab.w > 2 * clear && slab.d > 2 * clear
        ? { x: box.x + ux * s + vx * t, y: box.y + uy * s + vy * t }
        : undefined;
    };
    const room = (p: P, w: number, d: number) =>
      plan.items.every(
        (o) =>
          !itemsOverlap({ x: p.x, y: p.y, angle: box.angle, w, d, gapM: 0 }, o, roofClearanceM),
      );
    const put = (p: P, w: number, d: number, gapM: number) =>
      plan.items.push({ x: p.x, y: p.y, angle: box.angle, w, d, gapM });
    if (slab.w * slab.d >= 35 && rand() < 0.7) {
      const w = 2.2,
        d = 2.4;
      const p = spot(Math.max(w, d) / 2 + 0.5);
      if (p && room(p, w, d)) {
        blocks.add(up(p.x, y, p.y), box.angle, up(w, 1.3, d), 0xd9d6cf);
        blocks.add(up(p.x, y + 1.3, p.y), box.angle, up(w + 0.1, 0.08, d + 0.1), 0x4f5357);
        put(p, w + 0.1, d + 0.1, 0);
      }
    }
    const green = info.penthouseRoof === 'green';
    for (let n = green ? 1 : 1 + Math.floor(rand() * 2), tries = 0; n > 0 && tries < 8; tries++) {
      const w = 1.0,
        d = 0.7;
      const p = spot(0.9);
      if (!p || !room(p, w, d)) continue;
      blocks.add(up(p.x, y, p.y), box.angle, up(w, 0.75, d), UNIT[Math.floor(rand() * 3)]);
      tanks.add(up(p.x, y + 0.75, p.y), 0, up(0.25, 0.05, 0.25), 0x2e3134);
      put(p, w, d, 0.25);
      n--;
    }
    for (let n = 2 + Math.floor(rand() * 2), tries = 0; n > 0 && tries < 8; tries++) {
      const p = spot(0.5);
      const r = 0.07 + rand() * 0.04;
      if (!p || !room(p, r * 3.6, r * 3.6)) continue;
      tanks.add(up(p.x, y, p.y), 0, up(r, 0.5, r), 0x8d9196);
      caps.add(up(p.x, y + 0.5, p.y), 0, up(r * 1.8, 0.18, r * 1.8), 0x777b80);
      put(p, r * 3.6, r * 3.6, 0);
      n--;
    }
    const share = solarShare(model!.region, {
      pitched: false,
      sub,
      ...(info.penthouseRoof && { finish: info.penthouseRoof }),
      areaM2: blockArea,
      newer: true,
    });
    if (!green && rand() < share) {
      // Rows along the penthouse, tilted to the sun's side of it.
      const w = Math.min(6, slab.w - 1.6),
        tilt = (12 * Math.PI) / 180;
      const face = Math.sign(vy * model!.sun) || 1;
      for (let r = 0, rows = Math.floor((slab.d - 1.4) / 2); w >= 1.6 && r < rows; r++) {
        const t = -slab.d / 2 + 0.9 + r * 2 + 0.8;
        const c = { x: box.x + vx * t, y: box.y + vy * t };
        if (!room(c, w, 1.5)) continue;
        const rise = Math.sin(tilt) * 0.75;
        blocks.add(
          up(c.x, y + 0.15 + rise, c.y),
          box.angle,
          up(w, 0.05, 1.5),
          0x24303f,
          tilt * face,
        );
        put(c, w, 1.5, 0);
      }
    }
  };

  /** TASK-546: a retail box's entrance (facade-style.ts `bigBoxEntrance`, which its walls glaze):
   * a canopy over it on two posts, and the brand's sign on the wall above it. In the middle of the
   * first wall run of its outline, as the facade orients it (context.ts). */
  const boxEntrance = (outline: readonly P[], heightM: number, base: number, seed: number) => {
    const ring = ringArea(outline) > 0 ? [...outline] : [...outline].reverse();
    const runs = wallRuns(ring);
    let total = 0;
    const starts = ring.slice(1).map((b, i) => {
      const start = total;
      total += Math.hypot(b.x - ring[i]!.x, b.y - ring[i]!.y);
      return start;
    });
    const [runStart, runLength] = runs[0]!;
    const entrance = bigBoxEntrance(heightM, runLength);
    let at = runStart + runLength / 2;
    if (at < 0) at += total;
    let i = 0;
    while (i + 1 < starts.length && starts[i + 1]! <= at) i++;
    const a = ring[i]!,
      b = ring[i + 1]!;
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    if (l < entrance.widthM) return;
    const along = { x: (b.x - a.x) / l, y: (b.y - a.y) / l },
      out = { x: along.y, y: -along.x };
    const t = Math.min(Math.max(at - starts[i]!, entrance.widthM / 2), l - entrance.widthM / 2);
    const p = (u: number, o: number) => ({
      x: a.x + along.x * (t + u) + out.x * o,
      y: a.y + along.y * (t + u) + out.y * o,
    });
    const angle = -Math.atan2(along.y, along.x);
    const w = entrance.widthM + 2.4,
      depth = 3;
    const top = base + entrance.heightM + 0.15;
    const c = p(0, depth / 2);
    blocks.add(up(c.x, top, c.y), angle, up(w, 0.35, depth), 0xe2e0da);
    blocks.add(up(c.x, top + 0.35, c.y), angle, up(w + 0.06, 0.06, depth + 0.06), 0x8f9296);
    for (const e of [-1, 1]) {
      const q = p((e * (w - 0.6)) / 2, depth - 0.3);
      blocks.add(up(q.x, base, q.y), angle, up(0.2, top - base, 0.2), 0x4a4e52);
    }
    const sign = p(0, 0.15);
    blocks.add(
      up(sign.x, top + 0.6, sign.y),
      angle,
      up(Math.min(entrance.widthM, 9), 1.3, 0.25),
      brandColours[bigBoxBrand(seed)]!,
    );
  };

  for (const feature of features) {
    if (feature.kind !== 'area' || feature.class !== 'building' || !feature.rings[0]) continue;
    const outline = feature.rings[0];
    const c = outline[0]!;
    if (Math.hypot(c.x - focus.x, c.y - focus.y) > radiusM) continue;
    const base = baseAt(feature.rings);
    const seed = buildingSeed(feature);
    for (const batch of batches) batch.owner = feature.ref;
    for (const piece of buildingPieces(feature as Area)) {
      // TASK-546: in the model city, garages' and sheds' roofs carry the low roofs' kit.
      const outhouse = ['garage', 'garages', 'shed'].includes(piece.sub ?? '');
      if (piece.sub === 'roof' || (outhouse && !model)) continue;
      if (piece.roof?.shape && piece.roof.shape !== 'flat') continue;
      const heightM = tagTopM(piece);
      // TASK-543: in the model city, a shed's or a retail box's roof from 4 m, within the
      // accessories' reach, carries the industrial kit.
      const sub = piece.sub ?? feature.sub;
      const shed = !!model && industrialKinds.has(sub ?? '');
      const near = Math.hypot(c.x - focus.x, c.y - focus.y) <= (model?.kitsM ?? accessoryRadiusM);
      const kit =
        !!model && near && (shed || isBigBox(sub, Math.abs(ringArea(piece.rings[0]!)), heightM));
      // TASK-546: in the model city, a flat roof under 6 m (4 m for the kit) within the
      // accessories' reach carries a scaled-down set (`lowRoofKit`).
      const low = outhouse || heightM < (kit ? 4 : 6);
      if (low && (!model || !near || heightM < 2)) continue;
      const ring = closed(piece.rings[0]!);
      // Courtyards and light wells: the roof's holes.
      const holes = piece.rings.slice(1).map(closed);
      const roofY = base + heightM;
      let area = 0,
        longest = 0,
        longI = 1;
      for (let i = 1; i < ring.length; i++) {
        const a = ring[i - 1]!,
          b = ring[i]!;
        area += a.x * b.y - b.x * a.y;
        const l = Math.hypot(b.x - a.x, b.y - a.y);
        if (l > longest) [longest, longI] = [l, i];
      }
      const sign = area > 0 ? 1 : -1;
      area = Math.abs(area) / 2;
      if (area < (low ? 12 : 40)) continue;
      const glass = piece.material === 'glass' || roll(seed, 1) < 0.12;
      const plan: RoofPlan = { ring, holes, parapetM: low ? 0.2 : 0.4, items: [] };
      const info = model?.roofs?.get(roofPlanKey(piece.rings[0]!, heightM));
      // TASK-544: a penthouse stands on the roof already; the props keep clear of it.
      if (info?.penthouse) plan.items.push({ ...info.penthouse, gapM: 0 });
      plans.set(roofPlanKey(piece.rings[0]!, heightM), plan);
      // On the roof, with the snow's gap round it (warm plant melts it back; the rest it drifts
      // against).
      const onRoof = (p: P, angle: number, w: number, d: number, gapM: number) =>
        plan.items.push({ x: p.x, y: p.y, angle, w, d, gapM });
      // TASK-543: in the model city each prop keeps its footprint and a clearance round it from
      // every prop placed before it (the diorama's props stand as they always have).
      const roomFor = (p: P, angle: number, w: number, d: number, gap = roofClearanceM) =>
        !model ||
        plan.items.every((o) => !itemsOverlap({ x: p.x, y: p.y, angle, w, d, gapM: 0 }, o, gap));
      const busy = 0.3 + 1.4 * commercial(c.x, c.y);
      const rand = sequence(childSeed(buildingSeed(piece), 'props'));
      // The wall's outward normal: right of the edge for a counter-clockwise ring.
      const outward = (a: P, b: P) => {
        const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
        return { x: (-(b.y - a.y) / l) * sign * -1, y: ((b.x - a.x) / l) * sign * -1 };
      };
      const angleOf = (a: P, b: P) => -Math.atan2(b.y - a.y, b.x - a.x);

      // TASK-546: a penthouse's roof terrace.
      const terrace = !!info?.penthouse;
      // Parapet: a low wall on the roof side of every edge, the courtyards' included.
      const parapetColour = glass ? 0x74777c : rand() < 0.5 ? 0xbcb8af : 0xa4a19a;
      for (const [r, edge] of [ring, ...holes].entries()) {
        let turn = 0;
        for (let i = 1; i < edge.length; i++)
          turn += edge[i - 1]!.x * edge[i]!.y - edge[i]!.x * edge[i - 1]!.y;
        // Away from this ring's own inside; the roof is inside the outline, outside a hole.
        const side = (r === 0 ? -1 : 1) * (turn > 0 ? 1 : -1);
        for (let i = 1; i < edge.length; i++) {
          const a = edge[i - 1]!,
            b = edge[i]!;
          const l = Math.hypot(b.x - a.x, b.y - a.y);
          if (l < 0.5) continue;
          const nx = (b.y - a.y) / l,
            ny = -(b.x - a.x) / l;
          const mid = up(
            (a.x + b.x) / 2 + nx * side * 0.2,
            roofY,
            (a.y + b.y) / 2 + ny * side * 0.2,
          );
          if (low)
            // TASK-546: a low roof's coping, flush with the wall.
            blocks.add(
              up((a.x + b.x) / 2 + nx * side * 0.12, roofY, (a.y + b.y) / 2 + ny * side * 0.12),
              angleOf(a, b),
              up(l + 0.24, 0.15, 0.24),
              0x9a9893,
            );
          else if (terrace) {
            // A terrace's edge: a low upstand, a glass railing on it and a handrail.
            blocks.add(mid, angleOf(a, b), up(l + 0.4, 0.35, 0.4), parapetColour);
            const rail = up(mid.x, roofY + 0.35, mid.z);
            blocks.add(rail, angleOf(a, b), up(l, 0.72, 0.04), 0x9fb1b8);
            blocks.add(up(mid.x, roofY + 1.07, mid.z), angleOf(a, b), up(l, 0.05, 0.08), 0x5d6266);
          } else blocks.add(mid, angleOf(a, b), up(l + 0.4, glass ? 1.1 : 0.9, 0.4), parapetColour);
          // TASK-544: a green roof's gravel margin inside the parapet.
          if (info?.green && !low && l > 1.4)
            blocks.add(
              up((a.x + b.x) / 2 + nx * side * 0.7, roofY, (a.y + b.y) / 2 + ny * side * 0.7),
              angleOf(a, b),
              up(l - 0.8, 0.05, 0.6),
              0xb4b0a8,
            );
        }
      }

      // Plant on the roof, kept clear of the edge.
      const la = ring[longI - 1]!,
        lb = ring[longI]!;
      const axis = angleOf(la, lb);
      let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
      for (const p of ring) {
        minX = Math.min(minX, p.x);
        maxX = Math.max(maxX, p.x);
        minY = Math.min(minY, p.y);
        maxY = Math.max(maxY, p.y);
      }
      // On the roof: inside the outline, out of the courtyards, `clear` from every edge.
      const fits = (p: P, clear: number) =>
        inside(ring, p) &&
        !holes.some((h) => inside(h, p)) &&
        [ring, ...holes].every((e) => edgeDistance(e, p) > clear);
      const spot = (clear: number) => {
        for (let t = 0; t < 16; t++) {
          const p = { x: minX + rand() * (maxX - minX), y: minY + rand() * (maxY - minY) };
          if (fits(p, clear)) return p;
        }
        return undefined;
      };
      // Plant lines up with the nearest wall, as it is set out on a real roof.
      const square = (p: P) => {
        let best = Infinity,
          angle = axis;
        for (const e of [ring, ...holes])
          for (let i = 1; i < e.length; i++) {
            const a = e[i - 1]!,
              b = e[i]!;
            if (Math.hypot(b.x - a.x, b.y - a.y) < 2) continue;
            const d = edgeDistance([a, b], p);
            if (d < best) [best, angle] = [d, angleOf(a, b)];
          }
        return angle;
      };
      // TASK-546: a low flat roof (a garage, a shed, a one- or two-storey building) carries a
      // scaled-down set: a few vent pipes, a small air-conditioning unit on the buildings people
      // use, and solar rows by the region's share (roof-finish.ts `solarShare`, which takes a
      // garage's or a supermarket's roof at any size). Each inside the clearance rule.
      if (low) {
        const vent = () => {
          const p = spot(0.5);
          if (!p) return;
          const r = 0.06 + rand() * 0.05,
            h = 0.35 + rand() * 0.35;
          if (!roomFor(p, 0, r * 3.6, r * 3.6)) return;
          tanks.add(up(p.x, roofY, p.y), 0, up(r, h, r), 0x8d9196);
          caps.add(up(p.x, roofY + h, p.y), 0, up(r * 1.8, 0.18, r * 1.8), 0x777b80);
          onRoof(p, 0, r * 3.6, r * 3.6, 0);
        };
        for (let n = 1 + Math.floor(rand() * Math.min(3, area / 30)); n > 0; n--) vent();
        const units =
          outhouse || info?.green
            ? 0
            : Math.min(6, Math.max(rand() < 0.55 ? 1 : 0, Math.floor(area / 250)));
        for (let n = units, tries = 0; n > 0 && tries < 3 * units + 2; tries++) {
          const w = 0.9 + rand() * 0.5,
            d = 0.6 + rand() * 0.25,
            h = 0.6 + rand() * 0.3;
          const p = spot(Math.hypot(w, d) / 2 + 0.4);
          if (!p) continue;
          const angle = square(p);
          if (!roomFor(p, angle, w, d)) continue;
          blocks.add(up(p.x, roofY, p.y), angle, up(w, h, d), UNIT[Math.floor(rand() * 3)]);
          tanks.add(
            up(p.x, roofY + h, p.y),
            0,
            up(Math.min(0.3, d * 0.4), 0.05, Math.min(0.3, d * 0.4)),
            0x2e3134,
          );
          onRoof(p, angle, w, d, 0.25);
          n--;
        }
        const share = solarShare(model!.region, {
          pitched: false,
          sub,
          finish: info?.finish,
          areaM2: area,
          newer: info?.newer,
        });
        if (rand() < share && maxX - minX > 3.2) {
          const w = Math.min(12, maxX - minX - 1.6),
            rows = Math.max(1, Math.min(4, Math.floor((area / longest - 1.2) / 2.2))),
            tilt = (15 * Math.PI) / 180;
          const centre = spot(1);
          for (let r = 0; centre && r < rows; r++) {
            const c = { x: centre.x, y: centre.y + (r - (rows - 1) / 2) * 2.2 };
            const ends = [-1, 1].flatMap((e) =>
              [-0.8, 0.8].map((dz) => ({ x: c.x + (e * w) / 2, y: c.y + dz })),
            );
            if (!ends.every((p) => fits(p, 0.3)) || !roomFor(c, 0, w, 1.6)) continue;
            const rise = Math.sin(tilt) * 0.8;
            blocks.add(
              up(c.x, roofY + 0.18 + rise, c.y),
              0,
              up(w, 0.05, 1.6),
              0x24303f,
              tilt * model!.sun,
            );
            for (const side of [-1, 1])
              blocks.add(
                up(c.x, roofY, c.y + side * 0.7),
                0,
                up(w, 0.18 + rise - side * model!.sun * rise, 0.06),
                0x8d9196,
              );
            onRoof(c, 0, w, 1.6, 0);
          }
        }
        continue;
      }
      // TASK-544: on a large flat roof of offices, shops and sheds, the big plant first, sized to
      // the roof (`largePlantOf`): a plant room, air-handling units with their fans and a duct
      // out of one end, cooling towers in pairs.
      const big = model && !info?.green ? largePlantOf(sub, area, heightM) : undefined;
      if (big) {
        const side = Math.sqrt(area);
        if (big.plantRoom) {
          const w = Math.min(16, Math.max(6, side * 0.16)),
            d = w * (0.6 + rand() * 0.2),
            h = 2.8 + rand() * 0.6;
          const p = spot(Math.hypot(w, d) / 2 + 1.5);
          const angle = p ? square(p) : 0;
          if (p && roomFor(p, angle, w, d)) {
            blocks.add(up(p.x, roofY, p.y), angle, up(w, h, d), 0xbab6ae);
            blocks.add(up(p.x, roofY + h, p.y), angle, up(w + 0.3, 0.2, d + 0.3), 0x8f8c86);
            onRoof(p, angle, w + 0.3, d + 0.3, 0.25);
          }
        }
        for (let n = big.handlers, tries = 0; n > 0 && tries < 4 * big.handlers + 4; tries++) {
          const len = Math.min(12, Math.max(5, side * 0.1)) * (0.8 + rand() * 0.4),
            w = 2.2 + rand() * 0.8,
            h = 1.8 + rand() * 0.7,
            duct = 2.5 + rand() * 4;
          const p = spot((len + duct) / 2 + 1.2);
          if (!p) continue;
          const angle = square(p) + (rand() < 0.5 ? 0 : Math.PI / 2);
          // The unit and its duct as one footprint, the duct out of the unit's far end.
          const along = { x: Math.cos(angle), y: -Math.sin(angle) };
          const whole = len + duct;
          if (!roomFor(p, angle, whole, w)) continue;
          const at = (t: number) => ({ x: p.x + along.x * t, y: p.y + along.y * t });
          const unit = at(-duct / 2),
            pipe = at(len / 2);
          blocks.add(
            up(unit.x, roofY, unit.y),
            angle,
            up(len, h, w),
            rand() < 0.6 ? 0xc6c3bb : 0xa9acab,
          );
          for (let f = 0, m = Math.max(2, Math.floor(len / 2.6)); f < m; f++) {
            const q = at(-duct / 2 - len / 2 + (f + 0.5) * (len / m));
            tanks.add(
              up(q.x, roofY + h, q.y),
              0,
              up(Math.min(0.8, w * 0.32), 0.12, Math.min(0.8, w * 0.32)),
              0x34373a,
            );
          }
          blocks.add(up(pipe.x, roofY + 0.4, pipe.y), angle, up(duct, 0.9, 0.9), 0x9ea2a4);
          onRoof(p, angle, whole, w, 0.25);
          n--;
        }
        for (let n = big.towers, tries = 0; n > 0 && tries < 8; tries++) {
          const w = 3 + rand() * 1.2;
          const p = spot(w + 1.5);
          if (!p) continue;
          const angle = square(p);
          if (!roomFor(p, angle, 2 * w + 0.4, w)) continue;
          const along = { x: Math.cos(angle), y: -Math.sin(angle) };
          for (const e of [-1, 1]) {
            const q = {
              x: p.x + along.x * e * (w / 2 + 0.2),
              y: p.y + along.y * e * (w / 2 + 0.2),
            };
            blocks.add(up(q.x, roofY, q.y), angle, up(w, 2.6, w), 0x8e9295);
            tanks.add(up(q.x, roofY + 2.6, q.y), 0, up(w * 0.42, 0.9, w * 0.42), 0x6b6f72);
            tanks.add(up(q.x, roofY + 3.45, q.y), 0, up(w * 0.3, 0.06, w * 0.3), 0x2b2e31);
          }
          onRoof(p, angle, 2 * w + 0.4, w, 0.25);
          n--;
        }
      }
      // Plant gathers in a few clusters, as it does on real roofs, rather than an even scatter.
      // TASK-544: a green roof keeps its plant to a few units.
      // TASK-546: a roof terrace keeps none: the penthouse's roof carries the plant.
      const units = terrace
        ? 0
        : Math.min(30, Math.round((area / 150) * (glass ? 0.5 : 1) * (info?.green ? 0.35 : 1)));
      const hubs = [spot(5), spot(5)].filter((p): p is P => !!p);
      for (let u = 0; u < units; u++) {
        const w = 1.4 + rand() * 3.2,
          d = 1.2 + rand() * 2.2,
          h = 0.8 + rand() * 1.6;
        const hub = hubs[u % Math.max(1, hubs.length)];
        const clear = Math.hypot(w, d) / 2 + 1;
        let p = spot(clear);
        if (hub && p && rand() < 0.75) {
          const q = { x: hub.x + (p.x - hub.x) * 0.3, y: hub.y + (p.y - hub.y) * 0.3 };
          if (fits(q, clear)) p = q;
        }
        if (!p) continue;
        const angle = square(p) + (rand() < 0.5 ? 0 : Math.PI / 2);
        if (!roomFor(p, angle, w, d)) continue;
        blocks.add(up(p.x, roofY, p.y), angle, up(w, h, d), UNIT[Math.floor(rand() * UNIT.length)]);
        onRoof(p, angle, w, d, 0.25);
      }
      // TASK-544: an intensive green roof: shrubs in raised beds, clear of the plant.
      if (info?.green === 'intensive')
        for (
          let n = 3 + Math.floor((area / 120) * rand()), tries = 0;
          n > 0 && tries < 24;
          tries++
        ) {
          const w = 1.6 + rand() * 2.4,
            d = 1.2 + rand() * 1.2;
          const p = spot(Math.hypot(w, d) / 2 + 1);
          if (!p) continue;
          const angle = square(p);
          if (!roomFor(p, angle, w, d)) continue;
          blocks.add(up(p.x, roofY, p.y), angle, up(w, 0.45, d), 0x9a948a);
          blocks.add(up(p.x, roofY + 0.45, p.y), angle, up(w - 0.2, 0.04, d - 0.2), 0x5b6b45);
          const along = { x: Math.cos(-angle), y: Math.sin(-angle) };
          for (let i = 0, m = Math.max(1, Math.floor(w / 0.9)); i < m; i++) {
            const t = (i + 0.5) / m - 0.5;
            const r = 0.35 + rand() * 0.25;
            caps.add(
              up(p.x + along.x * t * (w - 0.4), roofY + 0.45, p.y + along.y * t * (w - 0.4)),
              0,
              up(r, 0.7 + rand() * 0.8, r),
              rand() < 0.5 ? 0x4f6a40 : 0x667a4a,
            );
          }
          onRoof(p, angle, w, d, 0.25);
          n--;
        }
      if (heightM > 14 && area > 180 && !terrace) {
        const p = spot(4.5);
        if (p) {
          const size = up(3 + rand() * 2.5, 2.8 + rand() * 0.8, 3 + rand() * 1.5);
          if (roomFor(p, square(p), size.x, size.z)) {
            blocks.add(up(p.x, roofY, p.y), square(p), size, glass ? 0x2f3237 : 0xc9c5bc);
            onRoof(p, square(p), size.x, size.z, 0);
          }
        }
      }
      // On the model city's roofs: skylights over the stair and the rooms under the roof, and
      // now and then rows of solar panels on low racks, tilted to the sun. Each keeps clear of the
      // plant already placed.
      const away = (p: P, r: number) =>
        plan.items.every((o) => Math.hypot(o.x - p.x, o.y - p.y) > Math.hypot(o.w, o.d) / 2 + r);
      if (model && !terrace && area > 120 && rand() < 0.35)
        for (let n = 1 + Math.floor(rand() * 3), tries = 0; n > 0 && tries < 8; tries++) {
          const w = 1.2 + rand() * 1.2,
            d = 1.2 + rand() * 1.8;
          const p = spot(Math.hypot(w, d) / 2 + 0.8);
          if (!p || !away(p, Math.hypot(w, d) / 2 + 0.4) || !roomFor(p, square(p), w, d)) continue;
          const angle = square(p);
          blocks.add(up(p.x, roofY, p.y), angle, up(w, 0.35, d), 0xc9c5bc);
          blocks.add(up(p.x, roofY + 0.35, p.y), angle, up(w - 0.12, 0.08, d - 0.12), 0x3b4652);
          onRoof(p, angle, w, d, 0.25);
          n--;
        }
      // TASK-544: how likely by region, roof and building (roof-finish.ts `solarShare`); the
      // sheds' fields go between their rooflights below. Larger arrays on larger roofs.
      const share = model
        ? solarShare(model.region, {
            pitched: false,
            sub,
            finish: info?.finish,
            areaM2: area,
            newer: info?.newer,
          })
        : 0;
      const solarRoof = model && rand() < share;
      if (model && !kit && solarRoof) {
        const large = area > 600;
        const centre = spot(4);
        const rows = 2 + Math.floor(rand() * (large ? 6 : 3)),
          w = 3 + rand() * (large ? 10 : 5),
          tilt = (25 * Math.PI) / 180;
        // Rows run east to west, the panels' upper edge away from the sun.
        for (let r = 0; centre && r < rows; r++) {
          const c = { x: centre.x, y: centre.y + (r - (rows - 1) / 2) * 2.8 };
          const ends = [-1, 1].flatMap((e) =>
            [-0.9, 0.9].map((dz) => ({ x: c.x + (e * w) / 2, y: c.y + dz })),
          );
          if (!ends.every((p) => fits(p, 0.6) && away(p, 0.4)) || !roomFor(c, 0, w, 1.7)) continue;
          const rise = Math.sin(tilt) * 0.85;
          blocks.add(
            up(c.x, roofY + 0.25 + rise, c.y),
            0,
            up(w, 0.05, 1.7),
            0x24303f,
            tilt * model.sun,
          );
          for (const side of [-1, 1])
            blocks.add(
              up(c.x, roofY, c.y + side * 0.75),
              0,
              up(w, 0.25 + rise - side * model.sun * rise, 0.08),
              0x8d9196,
            );
          onRoof(c, 0, w, 1.7, 0);
        }
      }

      if (terrace) {
        // TASK-546: planters on the terrace, a shrub or two in each; then the penthouse's roof.
        for (let n = 3 + Math.floor(rand() * 4), tries = 0; n > 0 && tries < 20; tries++) {
          const w = 1.2 + rand() * 0.8,
            d = 0.5;
          const p = spot(Math.hypot(w, d) / 2 + 0.7);
          if (!p) continue;
          const angle = square(p);
          if (!roomFor(p, angle, w, d)) continue;
          blocks.add(up(p.x, roofY, p.y), angle, up(w, 0.5, d), rand() < 0.5 ? 0x8d8a84 : 0x6a5446);
          blocks.add(up(p.x, roofY + 0.5, p.y), angle, up(w - 0.08, 0.03, d - 0.08), 0x4f5a3c);
          const along = { x: Math.cos(-angle), y: Math.sin(-angle) };
          for (let i = 0, m = Math.max(1, Math.round(w / 0.7)); i < m; i++) {
            const t = (i + 0.5) / m - 0.5;
            const r = 0.22 + rand() * 0.12;
            caps.add(
              up(p.x + along.x * t * (w - 0.3), roofY + 0.5, p.y + along.y * t * (w - 0.3)),
              0,
              up(r, 0.5 + rand() * 0.6, r),
              rand() < 0.5 ? 0x4f6a40 : 0x667a4a,
            );
          }
          onRoof(p, angle, w, d, 0.25);
          n--;
        }
        penthouseRoof(info!, heightM, roofY, area, sub, buildingSeed(piece));
      }

      if (kit) {
        // TASK-543: the industrial kit. Rooflights in strips along the long side every 8 to 12 m,
        // broken every 12 m or so; air handlers with their fans on top; vent pipes and cowls.
        const along = { x: Math.cos(-axis), y: Math.sin(-axis) },
          across = { x: -along.y, y: along.x };
        let a0 = Infinity,
          a1 = -Infinity,
          b0 = Infinity,
          b1 = -Infinity;
        for (const p of ring) {
          const pa = p.x * along.x + p.y * along.y,
            pb = p.x * across.x + p.y * across.y;
          [a0, a1, b0, b1] = [
            Math.min(a0, pa),
            Math.max(a1, pa),
            Math.min(b0, pb),
            Math.max(b1, pb),
          ];
        }
        const gap = 8 + rand() * 4,
          rows = Math.floor((b1 - b0 - 6) / gap);
        const at = (pa: number, pb: number) => ({
          x: along.x * pa + across.x * pb,
          y: along.y * pa + across.y * pb,
        });
        for (let r = 0; r < rows; r++) {
          const pb = b0 + 3 + (b1 - b0 - 6 - (rows - 1) * gap) / 2 + r * gap;
          for (let pa = a0 + 4; pa + 6 <= a1 - 4; pa += 15) {
            const len = Math.min(12, a1 - 4 - pa);
            const centre = at(pa + len / 2, pb);
            if (![at(pa, pb), at(pa + len, pb), centre].every((p) => fits(p, 1.2))) continue;
            if (!roomFor(centre, axis, len, 1.8)) continue;
            blocks.add(up(centre.x, roofY, centre.y), axis, up(len, 0.35, 1.8), 0xb7b4ad);
            blocks.add(
              up(centre.x, roofY + 0.35, centre.y),
              axis,
              up(len - 0.1, 0.12, 1.5),
              0x55687a,
            );
            onRoof(centre, axis, len, 1.8, 0.25);
          }
        }
        // TASK-544: PV fields on the shed between its rooflight strips, low on the roof in rows of
        // panels along it.
        if (solarRoof) {
          const bands =
            rows >= 2
              ? Array.from(
                  { length: rows - 1 },
                  (_, r) => b0 + 3 + (b1 - b0 - 6 - (rows - 1) * gap) / 2 + (r + 0.5) * gap,
                )
              : [(b0 + b1) / 2];
          const width = Math.min(rows >= 2 ? gap - 3.4 : b1 - b0 - 8, 7);
          for (const pb of bands)
            for (let pa = a0 + 4; width >= 2.2 && pa + 6 <= a1 - 4; pa += 22) {
              const len = Math.min(20, a1 - 4 - pa);
              const centre = at(pa + len / 2, pb);
              const corners = [-1, 1].flatMap((e) =>
                [-1, 1].map((f) => at(pa + len / 2 + (e * len) / 2, pb + (f * width) / 2)),
              );
              if (!corners.every((p) => fits(p, 0.8)) || !roomFor(centre, axis, len, width))
                continue;
              const panels = Math.floor((width + 0.3) / 1.4);
              for (let i = 0; i < panels; i++) {
                const q = at(
                  pa + len / 2,
                  pb - width / 2 + 0.55 + i * 1.4 + (width - panels * 1.4 + 0.3) / 2,
                );
                blocks.add(up(q.x, roofY + 0.12, q.y), axis, up(len, 0.06, 1.1), 0x24303f);
              }
              onRoof(centre, axis, len, width, 0);
            }
        }
        for (
          let n = 2 + Math.floor(Math.min(6, area / 1500) * rand()), tries = 0;
          n > 0 && tries < 12;
          tries++
        ) {
          const w = 2.2 + rand() * 1.6,
            d = 1.5 + rand() * 0.8,
            h = 1.1 + rand() * 0.6;
          const p = spot(Math.hypot(w, d) / 2 + 1);
          if (!p || !away(p, Math.hypot(w, d) / 2 + 0.6) || !roomFor(p, axis, w, d)) continue;
          blocks.add(up(p.x, roofY, p.y), axis, up(w, h, d), UNIT[Math.floor(rand() * 3)]);
          for (const f of [-0.25, 0.25])
            tanks.add(
              up(p.x + along.x * f * w, roofY + h, p.y + along.y * f * w),
              0,
              up(Math.min(0.45, d * 0.3), 0.06, Math.min(0.45, d * 0.3)),
              0x2e3134,
            );
          onRoof(p, axis, w, d, 0.25);
          n--;
        }
        for (let n = 3 + Math.floor(rand() * 6), tries = 0; n > 0 && tries < 14; tries++) {
          const p = spot(1.2);
          if (!p || !away(p, 0.6)) continue;
          const r = 0.12 + rand() * 0.12,
            h = 0.6 + rand() * 0.8;
          // Its cowl, 1.8 times the pipe, is its footprint.
          if (!roomFor(p, 0, r * 3.6, r * 3.6)) continue;
          tanks.add(up(p.x, roofY, p.y), 0, up(r, h, r), 0x8d9196);
          caps.add(up(p.x, roofY + h, p.y), 0, up(r * 1.8, 0.25, r * 1.8), 0x777b80);
          onRoof(p, 0, r * 3.6, r * 3.6, 0);
          n--;
        }
      }

      if (
        !glass &&
        heightM > 14 &&
        heightM < 70 &&
        (!model || model.region === 'shingle') &&
        rand() < 0.28
      ) {
        const p = spot(3.5);
        const r = p ? 1.5 + rand() * 0.8 : 0,
          h = p ? 2.6 + rand() * 1.2 : 0,
          legs = 1.8;
        // Its legs stand 0.6 r out from its centre: the drum, 2 r across, is its footprint.
        if (p && roomFor(p, 0, 2 * r, 2 * r)) {
          if (model) onRoof(p, 0, 2 * r, 2 * r, 0);
          for (const [dx, dz] of [
            [-1, -1],
            [1, -1],
            [1, 1],
            [-1, 1],
          ] as const)
            blocks.add(
              up(p.x + dx * r * 0.6, roofY, p.y + dz * r * 0.6),
              0,
              up(0.25, legs, 0.25),
              0x3a3632,
            );
          tanks.add(up(p.x, roofY + legs, p.y), 0, up(r, h, r), 0x6b5643);
          caps.add(up(p.x, roofY + legs + h, p.y), 0, up(r * 1.04, 0.9, r * 1.04), 0x4e4038);
        }
      }

      // TASK-546: a retail box's entrance: a canopy over the glazing its walls draw, its sign.
      if (kit && !shed && piece === feature)
        boxEntrance(ring, heightM, base, buildingSeed(feature));

      // Awnings over the street storey, on pieces that stand on the ground.
      if (!glass && !shed && !kit && (piece.minHeightM ?? 0) < 1 && heightM < 90) {
        const colour = AWNING[Math.floor(rand() * AWNING.length)]!;
        for (let i = 1; i < ring.length; i++) {
          const a = ring[i - 1]!,
            b = ring[i]!;
          const l = Math.hypot(b.x - a.x, b.y - a.y);
          if (l < 8 || rand() > 0.28 * busy) continue;
          const n = outward(a, b);
          const w = Math.min(18, l * (0.35 + rand() * 0.4)),
            t = 0.5 + (rand() - 0.5) * (1 - w / l);
          blocks.add(
            up(a.x + (b.x - a.x) * t + n.x * 0.8, base + 3.2, a.y + (b.y - a.y) * t + n.y * 0.8),
            angleOf(a, b),
            up(w, 0.35, 1.6),
            colour,
          );
        }
      }

      // A tall stacked billboard down a corner of a mid-rise, flat on the wall.
      if (!glass && heightM > 18 && heightM < 75 && rand() < 0.3 * busy) {
        const i = 1 + Math.floor(rand() * (ring.length - 1));
        const a = ring[i - 1]!,
          b = ring[i]!;
        const l = Math.hypot(b.x - a.x, b.y - a.y);
        if (l > 9) {
          const n = outward(a, b);
          const w = Math.min(5.5, l * 0.3),
            h = Math.min(26, heightM * 0.55, w * 4.5);
          const t = (w / 2 + 0.6) / l;
          stacks[Math.floor(rand() * stacks.length)]!.add(
            up(
              a.x + (b.x - a.x) * t + n.x * 0.25,
              roofY - h - 1,
              a.y + (b.y - a.y) * t + n.y * 0.25,
            ),
            angleOf(a, b),
            up(w, h, 0.3),
          );
        }
      }

      // A rooftop billboard over the longest street-facing edge.
      if (heightM > 8 && heightM < 48 && longest > 12 && rand() < 0.3 * busy) {
        const n = outward(la, lb);
        const width = Math.min(16, longest * 0.6),
          height = width * 0.375;
        const m = { x: (la.x + lb.x) / 2 - n.x * 1.6, y: (la.y + lb.y) / 2 - n.y * 1.6 };
        const lift = 1.4;
        for (const s of signs ? [-0.35, 0.35] : []) {
          const dx = (lb.x - la.x) / longest,
            dy = (lb.y - la.y) / longest;
          blocks.add(
            up(m.x + dx * s * width - n.x * 0.5, roofY, m.y + dy * s * width - n.y * 0.5),
            axis,
            up(0.3, lift + height * 0.5, 0.3),
            0x2b2d30,
          );
        }
        boards[Math.floor(rand() * boards.length)]!.add(
          up(m.x, roofY + lift, m.y),
          axis,
          up(width, height, 0.3),
        );
      }

      // A blade sign on a long street wall, a storey up.
      // A flat panel high on a wall, a few storeys tall.
      if (!glass && heightM > 15 && heightM < 70 && rand() < 0.25 * busy) {
        const i = 1 + Math.floor(rand() * (ring.length - 1));
        const a = ring[i - 1]!,
          b = ring[i]!;
        const l = Math.hypot(b.x - a.x, b.y - a.y);
        if (l > 8) {
          const n = outward(a, b);
          const tall = rand() < 0.6;
          const w = tall ? Math.min(5, l * 0.3) : Math.min(14, l * 0.6),
            h = tall ? Math.min(16, heightM * 0.4) : w * 0.375;
          const t = 0.2 + rand() * 0.6;
          (tall ? blades : boards)[
            Math.floor(rand() * (tall ? blades.length : boards.length))
          ]!.add(
            up(
              a.x + (b.x - a.x) * t + n.x * 0.2,
              roofY - h - 1.5,
              a.y + (b.y - a.y) * t + n.y * 0.2,
            ),
            angleOf(a, b),
            up(w, h, 0.25),
          );
        }
      }

      if (heightM > 9 && heightM < 80 && area > 120 && rand() < 0.45 * busy) {
        for (let tries = 0; tries < 4; tries++) {
          const i = 1 + Math.floor(rand() * (ring.length - 1));
          const a = ring[i - 1]!,
            b = ring[i]!;
          const l = Math.hypot(b.x - a.x, b.y - a.y);
          if (l < 10) continue;
          const n = outward(a, b);
          const t = 0.15 + rand() * 0.2;
          const h = Math.min(15, Math.max(5, heightM * 0.45));
          blades[Math.floor(rand() * blades.length)]!.add(
            up(a.x + (b.x - a.x) * t + n.x * 1.25, base + 4, a.y + (b.y - a.y) * t + n.y * 1.25),
            angleOf(a, b) + Math.PI / 2,
            up(2.2, h, 0.3),
          );
          break;
        }
      }
    }
  }

  const group = new Group();
  group.name = 'diorama-rooftops';
  // Without signs the same props stand where they did: only the signs' meshes are left out.
  const meshes = [blocks, tanks, caps, ...(signs ? [...boards, ...blades, ...stacks] : [])]
    .filter((b) => b.matrices.length)
    .map((b) => b.mesh());
  if (meshes.length) group.add(...meshes);
  const lit = [...boards, ...blades, ...stacks].map((b) => b.material);
  return {
    group,
    plans,
    setNight(night: number) {
      for (const m of lit) m.emissiveIntensity = 0.04 + 0.28 * night;
    },
    dispose() {
      group.removeFromParent();
      for (const m of meshes) m.dispose();
      for (const g of [box, tankGeometry, capGeometry]) g.dispose();
      for (const m of [plain, tankMaterial, ...lit]) {
        m.map?.dispose();
        m.dispose();
      }
    },
  };
}
