import { BoxGeometry, Group, MeshLambertMaterial, Vector3 } from 'three';
import type { Vec2 } from '../geo/vec2';
import { buildingSeed } from '../render/lighting';
import type { RoofSource } from './context';
import { wallRuns } from './context';
import {
  ageOfStyle,
  bayGrid,
  facadeHash,
  facadeLayout,
  grounds,
  styleBits,
  type Age,
} from './facade-style';
import type { RoofRegion } from './roof-finish';
import { Batch } from './rooftops';

// TASK-544: balconies and loggias on the Model city's residential facades. Each stands on a whole
// window bay of the facade's grid (facade-style.ts `bayGrid`) on a storey the shader draws
// (`facadeLayout`), inside one wall segment (never across a corner), above the street storey. The
// kind follows region and age (`balconyStyleOf`): small balconies with metal railings on older
// central-European blocks, long bands or loggias on post-war ones, deep glass-railed balconies on
// new ones, stacked in columns or staggered. Instanced boxes near the camera, casting shadows.

/** How far from the centre of the model city's extras balconies are built: beyond it they are a
 * pixel or two, and the frame budget holds (some 3,500 round central Munich). */
export const balconyRadiusM = 400;

/** Residential kinds; untagged blocks count from 9 m. */
const homeKinds = new Set(['apartments', 'residential', 'dormitory']);

export type BalconyKind = 'small' | 'band' | 'loggia' | 'deep';
export interface BalconyStyle {
  kind: BalconyKind;
  railing: 'bars' | 'solid' | 'glass';
  /** How far it stands out from the wall, metres (a loggia's frame). */
  depthM: number;
  /** Deep balconies: in every other bay column, the columns alternating storey by storey. */
  staggered: boolean;
}

/** The share of a region's residential blocks of each age with balconies. */
const shares: Record<RoofRegion, Record<Exclude<Age, 'none'>, number>> = {
  tile: { old: 0.45, postwar: 0.75, modern: 0.9 },
  slate: { old: 0.12, postwar: 0.4, modern: 0.75 },
  shingle: { old: 0.15, postwar: 0.3, modern: 0.65 },
  neutral: { old: 0.3, postwar: 0.55, modern: 0.8 },
};

/** TASK-544: a residential block's balconies, or undefined for none: by its type, height, age
 * guess and region, by its seed. Houses, sheds, offices, the glass towers and buildings without
 * windows get none. */
export function balconyStyleOf(
  outline: { sub: string | undefined; heightM: number; seed: number },
  age: Age,
  region: RoofRegion,
  flags: { house?: boolean; industrial?: boolean; office?: boolean; glass?: boolean } = {},
): BalconyStyle | undefined {
  if (age === 'none' || flags.house || flags.industrial || flags.office || flags.glass) return;
  const sub = outline.sub ?? 'yes';
  if (!homeKinds.has(sub) && !(sub === 'yes' && outline.heightM >= 9)) return;
  if (outline.heightM < 6) return;
  // Untagged blocks may be offices or shops over flats: half as often.
  const share = shares[region][age] * (sub === 'yes' ? 0.5 : 1);
  if (facadeHash(outline.seed, 20) >= share) return;
  if (age === 'old') return { kind: 'small', railing: 'bars', depthM: 0.9, staggered: false };
  if (age === 'postwar')
    return facadeHash(outline.seed, 21) < 0.5
      ? { kind: 'band', railing: 'solid', depthM: 1.3, staggered: false }
      : { kind: 'loggia', railing: 'solid', depthM: 0.35, staggered: false };
  return {
    kind: 'deep',
    railing: 'glass',
    depthM: 1.6 + 0.5 * facadeHash(outline.seed, 23),
    staggered: facadeHash(outline.seed, 22) < 0.3,
  };
}

/** One balcony (or a band's run of bays): on the wall from `a` to `b` (the city's x/y, the wall
 * facing right of a to b), between `u0` and `u1` metres along it, its floor `y` over the ground. */
export interface Balcony {
  a: Vec2;
  b: Vec2;
  u0: number;
  u1: number;
  y: number;
  /** The storey's height, for a loggia's frame. */
  storeyM: number;
}

/** TASK-544: where a piece's balconies go: every wall segment of its rings (oriented as the facade
 * builds them), whole bays of its wall runs inside one segment, on the storeys over the street
 * storey. `sun`: 1 where the sun stands to the south. Pure: the specimen map can call it. */
export function balconyPlan(
  rings: readonly (readonly Vec2[])[],
  wallM: number,
  levels: number | undefined,
  style: readonly [number, number],
  balcony: BalconyStyle,
  seed: number,
  sun: 1 | -1,
): Balcony[] {
  const code = style[1];
  const age = ageOfStyle(code);
  const flats = Math.floor(code / styleBits.apartment) % 2 === 1;
  const lay = Math.floor(style[0] / 65536);
  const ground = Math.floor(code / styleBits.ground) % 4;
  const mapped = Math.floor(code / styleBits.mappedLevels) % 2 === 1;
  const layout = facadeLayout(
    wallM,
    mapped ? levels : undefined,
    ground === grounds.shop,
    lay % 8,
    Math.floor(lay / 8) % 4,
  );
  if (layout.storeys < 2) return [];
  const out: Balcony[] = [];
  for (let r = 0; r < rings.length; r++) {
    const source = closed(rings[r]!);
    const ring = signedArea(source) > 0 === (r === 0) ? source : [...source].reverse();
    const runs = wallRuns(ring);
    const courtyard = r > 0;
    let distance = 0;
    for (let i = 1; i < ring.length; i++) {
      const a = ring[i - 1]!,
        b = ring[i]!;
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      const [runStart, runLength] = runs[i - 1]!;
      const segStart = distance;
      distance += length;
      if (length < 2.5) continue;
      // Facing: the wall's outward normal against the sun's side.
      const facing = ((b.x - a.x) / length) * -sun;
      const grid = bayGrid(runLength, age, flats);
      if (grid.count < 2) continue;
      // Bands, loggias and deep balconies face the sun or the courtyard; small ones any side,
      // fewer on the street.
      if (balcony.kind !== 'small' && !courtyard && facing < -0.3) continue;
      const bays: number[] = [];
      for (let k = 0; k < grid.count; k++) {
        // Not the end bays of a longer run (they turn the corner).
        if (grid.count >= 4 && (k === 0 || k === grid.count - 1)) continue;
        const u0 = runStart + grid.start + k * grid.width,
          u1 = u0 + grid.width;
        if (u0 < segStart + 0.3 || u1 > segStart + length - 0.3) continue;
        const column = facadeHash(seed + k * 0.618 + runStart, 24);
        if (balcony.kind === 'small' && column >= (courtyard ? 0.6 : 0.3)) continue;
        bays.push(k);
      }
      for (const k of bays) {
        const u0 = runStart + grid.start + k * grid.width - segStart;
        for (let s = layout.streetH > 0 ? 0 : 1; s < layout.storeys; s++) {
          if (balcony.kind === 'deep' && (k + (balcony.staggered ? s : 0)) % 2 === 1) continue;
          if (balcony.kind === 'small' && s === layout.storeys - 1 && layout.storeys > 3) continue;
          const y = layout.streetH + s * layout.pitch;
          if (y < 2.4) continue;
          out.push({ a, b, u0, u1: u0 + grid.width, y, storeyM: layout.pitch });
        }
      }
    }
  }
  return out;
}

const colours = {
  slab: 0xc4c0b8,
  bars: 0x34373a,
  solid: [0xd8d3c8, 0xc9c2b4, 0xb7b9b6, 0xd9c9a8],
  glass: 0x9fb1b8,
  rail: 0x5d6266,
};

/** TASK-544: the balconies on the residential pieces among `sources` within `radiusM` of `focus`
 * (the Model city's extras): instanced boxes, casting and taking shadows. */
export function balconies(
  sources: readonly RoofSource[],
  focus: Vec2,
  radiusM: number,
  region: RoofRegion,
  sun: 1 | -1,
) {
  const box = new BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  const material = new MeshLambertMaterial({ color: 0xffffff });
  const batch = new Batch(box, material);
  let count = 0;
  for (const source of sources) {
    const c = source.outline.rings[0]![0]!;
    if (Math.hypot(c.x - focus.x, c.y - focus.y) > radiusM) continue;
    const style = source.style;
    if (!style || source.wallM === undefined) continue;
    const code = style[1];
    if (Math.floor(code / styleBits.elevated) % 2) continue;
    // TASK-570: a themed facade's balconies are its theme's (themes/extras.ts).
    if (Math.floor(code / styleBits.themed) % 2) continue;
    const seed = buildingSeed(source.outline);
    const kind = balconyStyleOf(
      { sub: source.outline.sub, heightM: source.topM, seed },
      ageOfStyle(code),
      region,
      {
        house: Math.floor(code / styleBits.house) % 2 === 1,
        industrial: Math.floor(code / styleBits.industrial) % 2 === 1,
        office: source.office,
        glass: Math.floor(code / styleBits.material) % 8 === 7,
      },
    );
    if (!kind) continue;
    const low = source.piece.minHeightM ?? 0;
    const plan = balconyPlan(
      source.piece.rings,
      source.wallM - low,
      source.piece.levels,
      style,
      kind,
      seed,
      sun,
    );
    const solid = colours.solid[Math.floor(facadeHash(seed, 25) * colours.solid.length)]!;
    batch.owner = source.outline.ref;
    for (const p of plan) {
      lay(batch, p, kind, source.base + low, solid);
      count++;
    }
  }
  const group = new Group();
  group.name = 'balconies';
  const mesh = batch.mesh();
  if (count) group.add(mesh);
  return {
    group,
    count,
    dispose() {
      group.removeFromParent();
      mesh.dispose();
      box.dispose();
      material.dispose();
    },
  };
}

/** One balcony's boxes: the slab, the railing (front and sides), a loggia's frame. */
function lay(batch: Batch, p: Balcony, style: BalconyStyle, base: number, solid: number) {
  const dx = p.b.x - p.a.x,
    dy = p.b.y - p.a.y;
  const l = Math.hypot(dx, dy);
  const along = { x: dx / l, y: dy / l },
    out = { x: along.y, y: -along.x };
  const angle = -Math.atan2(dy, dx);
  const inset = style.kind === 'band' ? 0.05 : 0.25;
  const u0 = p.u0 + inset,
    u1 = p.u1 - inset;
  const w = u1 - u0,
    d = style.depthM;
  const at = (u: number, o: number) => ({
    x: p.a.x + along.x * u + out.x * o,
    y: p.a.y + along.y * u + out.y * o,
  });
  const y = base + p.y;
  const put = (u: number, o: number, y0: number, size: Vector3, colour: number) => {
    const q = at(u, o);
    batch.add(new Vector3(q.x, y0, q.y), angle, size, colour);
  };
  const mid = (u0 + u1) / 2;
  const railing =
    style.railing === 'glass' ? colours.glass : style.railing === 'bars' ? colours.bars : solid;
  // The slab, its top at the floor.
  put(mid, d / 2, y - 0.18, new Vector3(w, 0.18, d), colours.slab);
  if (style.kind === 'loggia') {
    // A frame round the recess: the parapet, side walls a storey high, the floor's edge over it.
    put(mid, d - 0.06, y, new Vector3(w, 1.0, 0.12), railing);
    for (const e of [u0 + 0.08, u1 - 0.08])
      put(e, d / 2, y, new Vector3(0.16, p.storeyM - 0.18, d), colours.slab);
    return;
  }
  const h = style.railing === 'bars' ? 0.95 : 1.05;
  const t = style.railing === 'solid' ? 0.1 : 0.04;
  put(mid, d - t / 2, y, new Vector3(w, h, t), railing);
  for (const e of [u0 + t / 2, u1 - t / 2]) put(e, d / 2, y, new Vector3(t, h, d - t), railing);
  // A handrail along the top of glass and bars.
  if (style.railing !== 'solid')
    put(mid, d - 0.03, y + h, new Vector3(w, 0.05, 0.07), colours.rail);
}

function closed(ring: readonly Vec2[]) {
  const first = ring[0]!,
    last = ring.at(-1)!;
  return first.x === last.x && first.y === last.y ? [...ring] : [...ring, first];
}

function signedArea(ring: readonly Vec2[]) {
  let area = 0;
  for (let i = 1; i < ring.length; i++)
    area += ring[i - 1]!.x * ring[i]!.y - ring[i]!.x * ring[i - 1]!.y;
  return area / 2;
}
