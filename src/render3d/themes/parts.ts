/** The parts of a building type (docs/building-types.md): what is added to its walls and roofs, as data
 * by kind. `partKinds` says which sizes a kind reads and within what limits, for whoever checks a file,
 * and how it is drawn on one building. Nothing here needs three.js. */
import { pointInPolygon, segmentDistance } from '../../geo/polyline';
import type { Vec2 } from '../../geo/vec2';
import type { LookPart, Rgb } from '.';
import type { Face, ThemedBuilding, ThemeKit, ThemeWall } from './extras';
import { chimneyStack, floorY, platform, porch } from './pieces';

/** A size of a part, metres. */
export interface PartSize {
  says: string;
  /** Where the file gives none. */
  usual: number;
  least: number;
  most: number;
}
export interface PartKind<S extends string = string> {
  says: string;
  sizes: Readonly<Record<S, PartSize>>;
  /** What `ThemedBuilding.hash` gives for it is below its share on the buildings that have it. Kinds
   * with the same salt stand in the same place, before the door: a building has one of them at most, and
   * their shares follow one another. */
  salt: number;
  /** Away from the camera, and in a tile short of full detail, `b.fine` is off: then only what is large
   * enough to be seen (`thinM` in extras.ts) is kept, and nothing left may float. */
  draw(b: ThemedBuilding, kit: ThemeKit, size: Readonly<Record<S, number>>, colour?: Rgb): void;
}
const kind = <S extends string>(one: PartKind<S>) => one;
const metres = (says: string, usual: number, least: number, most: number): PartSize => ({
  ...{ says, usual, least, most },
});

const IRON = 0x2c2f31;
/** Nothing stands nearer to the middle of a street than this, metres: most carriageways end there. */
const KERB_M = 4.8;

/** A colour, so much darker. */
const darker = (colour: Rgb, by: number): Rgb =>
  [16, 8, 0].reduce((sum, bits) => sum | (Math.round(((colour >> bits) & 255) * by) << bits), 0);

/** The wall with the door, at least `min` metres long: one on a street and, in a row, one across the walls
 * that stand against the neighbours, so that the last house of a row has it in line with the others; the
 * longest of those. Lengths that differ by less than the frames of two views do count as one. */
function doorWall(b: ThemedBuilding, min: number): ThemeWall | undefined {
  const longest = (walls: ThemeWall[]) =>
    walls.reduce<ThemeWall | undefined>(
      (best, wall) => (!best || wall.length > best.length + 0.1 ? wall : best),
      undefined,
    );
  const party = longest(b.walls.filter((wall) => wall.kind === 'party'));
  const fronts = b.walls.filter((wall) => wall.kind === 'street' && wall.length >= min);
  const across = fronts.filter(
    ({ along }) =>
      party && Math.abs(along.x * party.along.x + along.y * party.along.y) < Math.SQRT1_2,
  );
  return longest(across.length ? across : fronts);
}

/** Whether the ground before a wall is free `out` metres deep, `wide` metres round `u`: of other buildings
 * and, with `street`, of the carriageway. */
function isFree(
  b: ThemedBuilding,
  kit: ThemeKit,
  wall: ThemeWall,
  [u, wide, out]: readonly [u: number, wide: number, out: number],
  street = false,
) {
  return [-0.5, 0, 0.5].every((side) => {
    const p = kit.at(wall, u + side * wide, out);
    return !b.taken(p) && !(street && b.streetM(p) < KERB_M);
  });
}

/** Whether the piece stands on the ground with a street storey and a storey over it. */
const hasFloors = (b: ThemedBuilding) =>
  b.low < 1 && !!b.layout && b.layout.streetH > 1 && b.layout.storeys > 0;

/** A place on the piece's roof at least `clear` metres from its edges; undefined where it has none. */
function roofSpot(b: ThemedBuilding, clear: number, salt: number): Vec2 | undefined {
  const rings = b.source.piece.rings;
  const [outline, ...holes] = rings;
  const xs = outline!.map(({ x }) => x),
    ys = outline!.map(({ y }) => y);
  const [x, y] = [Math.min(...xs), Math.min(...ys)];
  const [w, d] = [Math.max(...xs) - x, Math.max(...ys) - y];
  for (let i = 0; i < 24; i++) {
    const p = { x: x + w * b.hash(salt + 2 * i), y: y + d * b.hash(salt + 2 * i + 1) };
    if (!pointInPolygon(p, outline!) || holes.some((hole) => pointInPolygon(p, hole))) continue;
    const near = rings.some((ring) =>
      ring.some((a, k) => segmentDistance(p, a, ring[(k + 1) % ring.length]!) < clear),
    );
    if (!near) return p;
  }
  return undefined;
}

/** How high a roof is over a place; -Infinity beside it. */
function heightAt(triangles: ArrayLike<number>, p: Vec2): number {
  let height = -Infinity;
  for (let i = 0; i < triangles.length; i += 9) {
    const [ax, ay, az] = [triangles[i]!, triangles[i + 1]!, triangles[i + 2]!];
    const [ux, uy, uz] = [0, 1, 2].map((k) => triangles[i + 3 + k]! - triangles[i + k]!);
    const [vx, vy, vz] = [0, 1, 2].map((k) => triangles[i + 6 + k]! - triangles[i + k]!);
    const area = ux! * vz! - uz! * vx!;
    if (Math.abs(area) < 1e-6) continue;
    const s = ((p.x - ax) * vz! - (p.y - az) * vx!) / area,
      t = (ux! * (p.y - az) - uz! * (p.x - ax)) / area;
    if (s > -1e-6 && t > -1e-6 && s + t < 1 + 1e-6)
      height = Math.max(height, ay + s * uy! + t * vy!);
  }
  return height;
}

/** Where a sloping roof ends over a wall: from `u0` to `u1` along it, at the heights `h0` and `h1`; level
 * at the eaves, aslant on a gable. `rise`: how the roof would go on outward, metres up for each metre. */
interface RoofEdge {
  wall: ThemeWall;
  u0: number;
  u1: number;
  h0: number;
  h1: number;
  rise: number;
}
const isLevel = ({ u0, u1, h0, h1 }: RoofEdge) => Math.abs(h1 - h0) < 0.03 * (u1 - u0);

function roofEdges(b: ThemedBuilding): RoofEdge[] {
  const triangles = b.roof()?.triangles;
  if (!triangles) return [];
  return b.walls.flatMap((wall) => {
    if (wall.kind === 'party') return [];
    const { a, along, out, length } = wall;
    const corner = (i: number) => {
      const [x, z] = [triangles[i]! - a.x, triangles[i + 2]! - a.y];
      return { u: x * along.x + z * along.y, off: x * out.x + z * out.y, h: triangles[i + 1]! };
    };
    const found: RoofEdge[] = [];
    for (let i = 0; i < triangles.length; i += 9) {
      const three = [corner(i), corner(i + 3), corner(i + 6)];
      for (let k = 0; k < 3; k++) {
        let [p, q] = [three[k]!, three[(k + 1) % 3]!];
        const r = three[(k + 2) % 3]!;
        if (p.u > q.u) [p, q] = [q, p];
        if (Math.abs(p.off) > 0.06 || Math.abs(q.off) > 0.06 || r.off > -0.05) continue;
        if (q.u - p.u < 0.05 || p.u < -0.1 || q.u > length + 0.1) continue;
        const line = p.h + ((q.h - p.h) / (q.u - p.u)) * (r.u - p.u);
        found.push({ wall, u0: p.u, u1: q.u, h0: p.h, h1: q.h, rise: (r.h - line) / r.off });
      }
    }
    found.sort((one, other) => one.u0 - other.u0);
    // The triangles of one slope part its edge.
    const joined: RoofEdge[] = [];
    for (const edge of found) {
      const last = joined.at(-1);
      const slope = ({ u0, u1, h0, h1 }: RoofEdge) => (h1 - h0) / (u1 - u0);
      if (
        last &&
        Math.abs(edge.u0 - last.u1) < 0.05 &&
        Math.abs(slope(edge) - slope(last)) < 0.02 &&
        Math.abs(edge.rise - last.rise) < 0.05
      )
        Object.assign(last, { u1: edge.u1, h1: edge.h1 });
      else joined.push({ ...edge });
    }
    return joined;
  });
}

/** How far a roof's edge goes on at each of its ends, to meet that of the next wall: on past a gable's own
 * overhang, half as far round the corner of a hipped roof, and not at all into an inner corner. */
function overCorners(edge: RoofEdge, edges: readonly RoofEdge[], outM: number): [number, number] {
  const ends = ({ wall: { a, along }, u0, u1 }: RoofEdge) =>
    [u0, u1].map((u) => ({ x: a.x + along.x * u, y: a.y + along.y * u }));
  return ends(edge).map((end) => {
    for (const other of edges) {
      if (other.wall === edge.wall) continue;
      const at = ends(other).findIndex(({ x, y }) => Math.hypot(x - end.x, y - end.y) < 0.15);
      if (at < 0) continue;
      const { along } = other.wall,
        { out } = edge.wall;
      const away = (along.x * out.x + along.y * out.y) * (at ? -1 : 1);
      return away > -0.1 ? 0 : isLevel(other) ? outM / 2 : outM;
    }
    return 0;
  }) as [number, number];
}

/** Every kind of part. */
export const partKinds = {
  stoop: kind({
    says: 'Stairs outside, from the street up to a door in the first storey over the street storey',
    sizes: {
      widthM: metres('The stairs, across', 1.6, 0.9, 4),
      depthM: metres('How far they come out from the wall', 3.4, 1.5, 7),
      riseM: metres('How high they go, at most to the first storey', 3.2, 0.6, 4.5),
    },
    salt: 201,
    draw(b, kit, { widthM, depthM, riseM }, colour) {
      if (!hasFloors(b)) return;
      const wall = doorWall(b, widthM + 0.3);
      if (!wall) return;
      // At one end of the front, on the same side for most of a street.
      const last = b.hash(211) < 0.85;
      const bay = (last ? wall.bays.at(-1) : wall.bays[0]) ?? wall.length / 2;
      const half = widthM / 2 + 0.15;
      const u = Math.min(Math.max(bay, half), wall.length - half);
      const deep = [depthM, 0.8 * depthM].find((out) =>
        isFree(b, kit, wall, [u, widthM, out], true),
      );
      if (!deep) return;
      const ground = b.base + b.low,
        rise = Math.min(riseM, b.layout!.streetH);
      const { base } = b.theme.facade!.ground;
      const stone = colour ?? base.colour;
      const landing = Math.min(1.1, deep / 3),
        run = deep - landing;
      const put = (
        [along, out, up]: readonly [along: number, out: number, up: number],
        size: Parameters<ThemeKit['box']>[4],
        tone: Rgb,
        seen?: readonly Face[],
      ) => {
        const p = kit.at(wall, u + along, out);
        kit.box(p.x, ground + up, p.y, wall.angle, size, tone, 0, seen);
      };
      put([0, landing / 2, 0], { along: widthM, up: rise, across: landing }, stone, [
        'top',
        'start',
        'end',
      ]);
      const slope = Math.atan(rise / run),
        length = Math.hypot(run, rise);
      if (b.fine) {
        const steps = Math.round(rise / 0.25);
        for (let i = 1; i < steps; i++) {
          const tread = run / (steps - 1);
          const size = { along: widthM, up: rise * (1 - i / steps), across: tread };
          put([0, landing + (i - 0.5) * tread, 0], size, stone);
        }
      } else {
        // From afar one slope. Nothing may reach into the ground: the editor's hides nothing.
        const p = kit.at(wall, u, landing + run / 2);
        const size = { along: widthM, up: rise, across: run };
        kit.wedge(p.x, ground, p.y, wall.angle, size, stone);
      }
      const high = Math.min(2.4, b.layout!.pitch - 0.5);
      put([0, 0.05, rise], { along: 1.1, up: high, across: 0.1 }, base.door, ['out']);
      if (!b.fine) return;
      const { trim } = b.theme.facade!;
      put([0, 0.03, rise], { along: 1.4, up: high + 0.15, across: 0.06 }, trim);
      put([0, 0.15, rise + high + 0.15], { along: 1.7, up: 0.18, across: 0.4 }, trim);
      // Iron rails on both sides, with a newel at the foot and one at the landing.
      for (const side of [-1, 1]) {
        const along = side * (widthM / 2 - 0.06);
        put([along, landing, rise], { along: 0.07, up: 0.95, across: 0.07 }, IRON);
        put([along, deep - 0.1, 0], { along: 0.12, up: 1.1, across: 0.12 }, IRON);
        put([along, landing / 2, rise + 0.9], { along: 0.05, up: 0.05, across: landing }, IRON);
        const p = kit.at(wall, u + along, landing + run / 2);
        for (const over of [0.9, 0.5])
          kit.box(
            p.x,
            ground + rise / 2 + over,
            p.y,
            wall.angle,
            { along: 0.05, up: 0.05, across: length },
            IRON,
            -slope,
          );
      }
    },
  }),
  porch: kind({
    says: 'A raised floor before the door, under a flat roof on two posts',
    sizes: {
      widthM: metres('Along the wall', 3, 1.5, 12),
      depthM: metres('How far it comes out', 1.8, 0.8, 4),
    },
    salt: 201,
    draw(b, kit, { widthM, depthM }, colour = 0xece8de) {
      if (!hasFloors(b)) return;
      const wall = doorWall(b, 2.2);
      if (!wall) return;
      const w = Math.min(widthM, wall.length - 0.3),
        u = wall.length / 2;
      if (!isFree(b, kit, wall, [u, w, depthM + 0.2], true)) return;
      porch(b, kit, wall, u, w, depthM, colour, darker(colour, 0.92));
    },
  }),
  'fire-escape': kind({
    says: 'Iron platforms before the storeys of the front, with stairs between them',
    sizes: {
      widthM: metres('A platform, along the wall', 2.8, 1.2, 8),
      depthM: metres('How far it comes out', 1, 0.6, 2),
    },
    salt: 202,
    draw(b, kit, { widthM, depthM }, colour = IRON) {
      if (!hasFloors(b) || b.layout!.storeys < 2) return;
      const wall = doorWall(b, 4);
      if (!wall) return;
      const { storeys, pitch } = b.layout!;
      const w = Math.min(widthM, wall.length - 1),
        u = wall.length / 2;
      if (!isFree(b, kit, wall, [u, w, depthM + 0.3])) return;
      for (let s = 0; s < storeys; s++) {
        const y = floorY(b, s);
        platform(kit, wall, u, y, w, depthM, colour);
        for (const side of b.fine ? [-1, 1] : []) {
          const p = kit.at(wall, u + side * (w / 2 - 0.02), depthM / 2);
          kit.box(
            p.x,
            y + 0.95,
            p.y,
            wall.angle,
            { along: 0.04, up: 0.04, across: depthM },
            colour,
          );
        }
        if (!s) continue;
        // The stairs go to and fro along the wall.
        const run = (w - 0.6) * (s % 2 ? 1 : -1);
        const p = kit.at(wall, u, 0.36 * depthM);
        const tilt = -Math.atan(pitch / run);
        const length = Math.hypot(pitch, run);
        const bar = (up: number, along: number, thick: number) =>
          kit.box(
            p.x,
            y - pitch / 2 + up,
            p.y,
            wall.angle + Math.PI / 2,
            { along, up: thick, across: length },
            colour,
            tilt,
            ['top', 'under'],
          );
        bar(0, 0.55, 0.05);
        if (b.fine) bar(0.9, 0.04, 0.04);
      }
      if (!b.fine) return;
      // The ladder that is let down from the lowest.
      const ladder = kit.at(wall, u + w / 2 - 0.35, depthM - 0.1);
      const long = Math.min(2, b.layout!.streetH - 2.2);
      if (long > 0.5)
        for (const side of [-0.2, 0.2])
          kit.box(
            ladder.x + wall.along.x * side,
            floorY(b, 0) - long,
            ladder.y + wall.along.y * side,
            wall.angle,
            { along: 0.04, up: long, across: 0.04 },
            colour,
          );
    },
  }),
  lattice: kind({
    says: 'A timber lattice that stands out from the street storey beside the door, under a small roof along the front',
    sizes: {
      heightM: metres('The lattice', 2.1, 1, 4),
      depthM: metres('How far it comes out', 0.3, 0.1, 1),
      eaveM: metres('How far the small roof over it comes out', 0.9, 0.2, 2),
    },
    salt: 203,
    draw(b, kit, { heightM, depthM, eaveM }, colour) {
      // Also where the wall is one tall storey to the windows' layout, as a low house of two floors is.
      if (b.low >= 1 || !b.layout || b.layout.streetH < 2) return;
      const wall = doorWall(b, 2.5);
      if (!wall || !isFree(b, kit, wall, [wall.length / 2, wall.length * 0.8, eaveM])) return;
      const wood = colour ?? b.theme.facade!.ground.base.colour;
      const ground = b.base + b.low,
        streetH = Math.min(b.layout.streetH, heightM + 0.9);
      const wide = Math.min(wall.length - 1.5, 5.5),
        h = Math.min(heightM, streetH - 0.6);
      const u = b.hash(213) < 0.5 ? 0.25 + wide / 2 : wall.length - 0.25 - wide / 2;
      const back = kit.at(wall, u, depthM / 2);
      kit.box(
        back.x,
        ground + 0.2,
        back.y,
        wall.angle,
        { along: wide, up: h, across: depthM },
        darker(wood, b.fine ? 0.55 : 0.85),
        0,
        ['out', 'start', 'end'],
      );
      // The small roof falls to the street; a house of one storey has its own there.
      const hasRoof = b.wallM > streetH + 1;
      const tiles = b.roof()?.colour ?? 0x3a3d41,
        fall = 0.3;
      const roof = kit.at(wall, wall.length / 2, eaveM / 2);
      if (hasRoof)
        kit.box(
          roof.x,
          ground + streetH - 0.15 - (fall * eaveM) / 2,
          roof.y,
          wall.angle,
          { along: wall.length, up: 0.1, across: Math.hypot(eaveM, fall * eaveM) },
          tiles,
          -Math.atan(fall),
          ['top'],
        );
      if (!b.fine) return;
      for (const up of [0.2, 0.2 + h / 2, 0.14 + h]) {
        const p = kit.at(wall, u, depthM + 0.02);
        kit.box(p.x, ground + up, p.y, wall.angle, { along: wide, up: 0.07, across: 0.07 }, wood);
      }
      const slats = Math.round(wide / 0.14);
      for (let i = 0; i <= slats; i++) {
        const p = kit.at(wall, u + wide * (i / slats - 0.5), depthM + 0.02);
        kit.box(p.x, ground + 0.2, p.y, wall.angle, { along: 0.05, up: h, across: 0.05 }, wood);
      }
    },
  }),
  'deep-eaves': kind({
    says: 'A sloping roof that goes on out over the walls',
    sizes: { outM: metres('How far', 0.7, 0.2, 2) },
    salt: 204,
    draw(b, kit, { outM }, colour) {
      const edges = roofEdges(b);
      const tone = colour ?? b.roof()?.colour ?? 0x3a3d41;
      for (const edge of edges) {
        const { wall, u0, u1, h0, h1, rise } = edge;
        const mid = (u0 + u1) / 2;
        // As far as the next house lets it.
        const deep = [outM, outM / 2].find(
          (out) => out >= 0.2 && isFree(b, kit, wall, [mid, (u1 - u0) * 0.8, out + 0.1]),
        );
        if (!deep || u1 - u0 < 0.3) continue;
        if (isLevel(edge)) {
          const [before, after] = overCorners(edge, edges, deep);
          const p = kit.at(wall, mid + (after - before) / 2, deep / 2);
          const tilt = Math.atan(rise);
          kit.box(
            p.x,
            (h0 + h1) / 2 + (rise * deep) / 2 - 0.12 / Math.cos(tilt),
            p.y,
            wall.angle,
            { along: u1 - u0 + before + after, up: 0.12, across: deep / Math.cos(tilt) },
            tone,
            tilt,
            ['top'],
          );
        } else {
          const p = kit.at(wall, mid, deep / 2);
          const tilt = -Math.atan((h1 - h0) / (u1 - u0));
          kit.box(
            p.x,
            (h0 + h1) / 2 - 0.12 / Math.cos(tilt),
            p.y,
            wall.angle + Math.PI / 2,
            { along: deep, up: 0.12, across: Math.hypot(u1 - u0, h1 - h0) },
            tone,
            tilt,
            ['top'],
          );
        }
      }
    },
  }),
  'chimney-stacks': kind({
    says: 'Stacks inside the walls that stand against the neighbours, with pots on them',
    sizes: {
      lengthM: metres('The longest, along the wall', 4.2, 0.5, 8),
      thickM: metres('Across', 0.7, 0.4, 1.5),
      highM: metres('Over the roof beside it', 1.3, 0.4, 4),
    },
    salt: 205,
    draw(b, kit, { lengthM, thickM, highM }, colour) {
      const over = b.roof()?.triangles;
      const wallTop = b.base + b.low + b.wallM;
      b.walls.forEach((wall, n) => {
        if (wall.kind !== 'party' || wall.length < 5) return;
        // By the wall's number: its length is another in another view's frame.
        const hash = (i: number) => b.hash(1000 + 32 * n + i);
        // The first has one, the others most often.
        if (
          b.walls.findIndex(({ kind, length }) => kind === 'party' && length >= 5) < n &&
          hash(4) > 0.6
        )
          return;
        const length =
          Math.min(lengthM, Math.max(0.38 * lengthM, 0.25 * wall.length)) * (0.8 + 0.4 * hash(0));
        const u = wall.length * (0.35 + 0.3 * hash(1));
        // Over the roof that lies beside it, not over a ridge far away: as deep as the draught asks.
        let top = over ? wallTop : Math.max(b.base + b.topM, wallTop);
        for (const side of over ? [-0.5, 0, 0.5] : [])
          for (const deep of [-thickM - 0.3, -2])
            top = Math.max(top, heightAt(over!, kit.at(wall, u + side * length, deep)));
        const high = top + highM * (0.8 + 0.4 * hash(2));
        const tone = colour ?? (hash(3) < 0.7 ? 0xd3c7ae : 0x9a5a45);
        chimneyStack(
          b,
          kit,
          wall,
          u,
          { length, thick: thickM, foot: wallTop - 0.3, high },
          tone,
          (i) => hash(8 + i),
          b.fine,
        );
      });
    },
  }),
  'water-tank': kind({
    says: 'A round tank on legs on a flat roof, the tallest of the building',
    sizes: {
      radiusM: metres('Half of it across', 1.5, 0.5, 4),
      highM: metres('The tank', 3, 0.8, 8),
      legsM: metres('The legs under it; up to 0.6 a plain stand', 2.4, 0.2, 8),
      capM: metres('The cone on it; 0 none', 0.9, 0, 3),
    },
    salt: 206,
    draw(b, kit, { radiusM: r, highM, legsM, capM }, colour = 0x6b5643) {
      if (!b.tallest || b.roof()) return;
      const p = roofSpot(b, r + 0.7, 300);
      if (!p) return;
      const y = b.base + b.topM;
      const angle = b.walls[0]?.angle ?? 0;
      if (legsM <= 0.6)
        kit.box(p.x, y, p.y, angle, { along: 1.7 * r, up: legsM, across: 1.7 * r }, 0x74777a);
      else {
        // Thick enough to be seen where nothing thin is drawn: the tank is not to float.
        const leg = b.fine ? 0.2 : 0.36;
        for (const [i, k] of [
          [-1, -1],
          [1, -1],
          [1, 1],
          [-1, 1],
        ] as const) {
          const [u, v] = [i * r * 0.6, k * r * 0.6];
          const [cos, sin] = [Math.cos(angle), -Math.sin(angle)];
          // Of each the two faces away from the others: three of the four show from any side.
          kit.box(
            p.x + u * cos - v * sin,
            y,
            p.y + u * sin + v * cos,
            angle,
            { along: leg, up: legsM, across: leg },
            0x3a3632,
            0,
            [i > 0 ? 'end' : 'start', k > 0 ? 'in' : 'out'],
          );
        }
      }
      const foot = y + legsM;
      kit.cylinder(p.x, foot, p.y, r, highM, colour, capM ? ['out'] : ['top', 'out']);
      for (const up of b.fine ? [0.15, 0.5, 0.85] : [])
        kit.cylinder(p.x, foot + up * highM, p.y, r + 0.02, 0.06, IRON);
      if (capM) kit.cone(p.x, foot + highM, p.y, r * 1.06, capM, darker(colour, 0.75));
    },
  }),
  'snow-guards': kind({
    says: 'A rail over the eaves that holds the snow on a sloping roof',
    sizes: {
      inM: metres('How far up from the eaves', 0.7, 0.2, 3),
      highM: metres('The rail', 0.16, 0.05, 0.5),
    },
    salt: 207,
    draw(b, kit, { inM, highM }, colour) {
      if (!b.fine) return;
      for (const edge of roofEdges(b)) {
        const { wall, u0, u1, h0, rise } = edge;
        if (!isLevel(edge) || rise > -0.1 || u1 - u0 < 2) continue;
        const p = kit.at(wall, (u0 + u1) / 2, -inM);
        kit.box(
          p.x,
          h0 - rise * inM,
          p.y,
          wall.angle,
          { along: u1 - u0 - 2 * inM, up: highM, across: 0.05 },
          colour ?? 0x26282b,
        );
      }
    },
  }),
} satisfies Record<string, PartKind>;
export type PartName = keyof typeof partKinds;

const kinds: Readonly<Record<string, PartKind>> = partKinds;

/** Draws those of a look's parts that the building has, by its seed: the same in every view. A kind that
 * there is none of is left out (the test of the files names it). A size is held within its kind's limits:
 * a type is data from anyone, and no number in it makes a part larger than a part is. */
export function drawParts(b: ThemedBuilding, kit: ThemeKit, parts: readonly LookPart[]) {
  /** The shares so far of the kinds that stand in one place. */
  const before = new Map<number, number>();
  for (const part of parts) {
    const own = Object.hasOwn(kinds, part.kind) ? kinds[part.kind]! : undefined;
    if (!own) continue;
    const from = before.get(own.salt) ?? 0;
    before.set(own.salt, from + part.share);
    const drawn = b.hash(own.salt);
    if (drawn < from || drawn >= from + part.share) continue;
    const size = Object.fromEntries(
      Object.entries(own.sizes).map(([name, { usual, least, most }]) => {
        const given = part[name];
        const within = typeof given === 'number' && Number.isFinite(given) ? given : usual;
        return [name, Math.min(most, Math.max(least, within))];
      }),
    );
    own.draw(b, kit, size, part.colour);
  }
}
