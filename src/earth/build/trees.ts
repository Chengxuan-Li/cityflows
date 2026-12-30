import { pointInPolygon } from '../../geo/polyline';
import { latticeUnit } from '../../geo/seed';
import type { ContextAreaFeature } from '../../schema/city';
import type { TileFrame, TileMesh } from '../contract';

// The woods of a tile: low crowns, each for the few trees round it, on a jittered lattice.

/** The lattice's step, metres. */
const STEP_M = { full: 11, town: 11, light: 16 };
/** The radius of the widest crown, in steps. */
const WIDEST = 0.75;
const SIDES = 5;
/** A crown from the ground up: height, radius, and how light it is; the last is its tip. */
const RINGS = [
  [0, 0.7, 0.62],
  [0.45, 1, 0.85],
  [0.8, 0.62, 1.05],
] as const;
const TIP_LIGHT = 1.15;
const VERTICES = RINGS.length * SIDES + 1,
  TRIANGLES = ((RINGS.length - 1) * 2 + 1) * SIDES;
const greens = [0x6f8f4e, 0x7c9a55, 0x648548, 0x87a05c];
const needleGreens = [0x4c6b4a, 0x557550, 0x456246];

/** Crowns in the wooded areas among `areas`, clear of `buildings`; undefined where there is no wood.
 * A crown depends on its place on the grid and on the areas alone. */
export function trees(
  frame: TileFrame,
  areas: readonly ContextAreaFeature[],
  buildings: readonly ContextAreaFeature[],
  detail: keyof typeof STEP_M,
): TileMesh | undefined {
  const cells = Math.round(frame.sideM / STEP_M[detail]),
    step = frame.sideM / cells;
  const cellOf = (m: number) => Math.floor(m / step + cells / 2);
  const box = (ring: readonly { x: number; y: number }[], margin = 0) => {
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const { x, y } of ring)
      [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
    const inside = (cell: number) => Math.max(0, Math.min(cells - 1, cell));
    return [x0 - margin, y0 - margin, x1 + margin, y1 + margin].map((m) => inside(cellOf(m))) as [
      number,
      number,
      number,
      number,
    ];
  };
  const taken = new Uint8Array(cells * cells);
  const woods = areas.filter(
    ({ class: kind, sub }) => kind === 'green' && /^(wood|forest)/.test(sub ?? ''),
  );
  if (!woods.length) return undefined;
  for (const { rings } of buildings) {
    const [x0, y0, x1, y1] = box(rings[0]!, WIDEST * step);
    for (let y = y0; y <= y1; y++) taken.fill(1, y * cells + x0, y * cells + x1 + 1);
  }
  const crowns: { x: number; z: number; cx: number; cy: number; needles: boolean }[] = [];
  for (const { rings, sub } of woods) {
    const [x0, y0, x1, y1] = box(rings[0]!);
    for (let cy = y0; cy <= y1; cy++)
      for (let cx = x0; cx <= x1; cx++) {
        const at = cy * cells + cx;
        if (taken[at]) continue;
        const [gx, gy] = [frame.tile.x * cells + cx, frame.tile.y * cells + cy];
        const p = {
          x: (cx - cells / 2 + 0.15 + 0.7 * latticeUnit(gx, gy, 1)) * step,
          y: (cy - cells / 2 + 0.15 + 0.7 * latticeUnit(gx, gy, 2)) * step,
        };
        if (!pointInPolygon(p, rings[0]!) || rings.slice(1).some((hole) => pointInPolygon(p, hole)))
          continue;
        taken[at] = 1;
        crowns.push({ x: p.x, z: p.y, cx: gx, cy: gy, needles: !!sub?.includes('needle') });
      }
  }
  if (!crowns.length) return undefined;

  const positions = new Float32Array(crowns.length * VERTICES * 3),
    normals = new Float32Array(positions.length),
    colours = new Uint8Array(positions.length),
    index = new Uint32Array(crowns.length * TRIANGLES * 3);
  let v = 0,
    t = 0;
  for (const { x, z, cx, cy, needles } of crowns) {
    const roll = (salt: number) => latticeUnit(cx, cy, salt);
    const radius = step * (WIDEST - 0.2 * roll(3)) * (needles ? 0.8 : 1),
      height = (needles ? 13 : 9) + 6 * roll(4),
      turn = roll(5) * Math.PI;
    const palette = needles ? needleGreens : greens;
    const green = palette[Math.floor(roll(6) * palette.length)]!;
    const first = v;
    const corner = (dx: number, y: number, dz: number, light: number, up: number) => {
      const flat = Math.hypot(dx, dz) || 1,
        length = Math.hypot(1, up);
      positions.set([x + dx, y, z + dz], v * 3);
      normals.set([dx / flat / length, up / length, dz / flat / length], v * 3);
      for (let k = 0; k < 3; k++)
        colours[v * 3 + k] = Math.min(255, ((green >> (16 - 8 * k)) & 255) * light);
      v++;
    };
    RINGS.forEach(([y, wide, light], ring) => {
      for (let s = 0; s < SIDES; s++) {
        const angle = turn + ((s + ring / 2) * 2 * Math.PI) / SIDES;
        corner(
          Math.cos(angle) * radius * wide,
          y * height,
          Math.sin(angle) * radius * wide,
          light,
          ring * 0.5,
        );
      }
    });
    corner(0, height, 0, TIP_LIGHT, 1);
    normals.set([0, 1, 0], (v - 1) * 3);
    for (let s = 0; s < SIDES; s++) {
      const next = (s + 1) % SIDES;
      for (let ring = 0; ring + 1 < RINGS.length; ring++) {
        const low = first + ring * SIDES,
          high = low + SIDES;
        index.set([low + s, high + s, low + next, low + next, high + s, high + next], t);
        t += 6;
      }
      const last = first + (RINGS.length - 1) * SIDES;
      index.set([last + s, v - 1, last + next], t);
      t += 3;
    }
  }
  return { material: 'trees', positions, normals, colours, index };
}
