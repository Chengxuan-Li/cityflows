import { BoxGeometry, CylinderGeometry, Group, MeshLambertMaterial, Vector3 } from 'three';
import { pointInPolygon, segmentDistance } from '../../geo/polyline';
import type { Vec2 } from '../../geo/vec2';
import { buildingSeed } from '../../render/lighting';
import type { RoofSource } from '../context';
import { wallRuns } from '../context';
import { facadeHash } from '../facade-style';
import { Grid } from '../garage-doors';
import { Batch } from '../rooftops';
import { lookNamed, themeLayout, type Theme } from '.';

// TASK-570: the themes' own objects on the Model city's themed buildings near the camera: the
// continuous balcony lines every theme with `balconyLines` gets, then each theme's `extras` hook
// (chimney stacks, bay windows, fire escapes, water tanks, boundary walls). Everything goes into
// two instanced batches for the whole city, boxes and cylinders: two draw calls (and their
// shadows), whatever the number of buildings. Seeded by each outline, so a rebuild moves nothing.

/** How far from the extras' centre the theme objects are built (as the balconies, balconies.ts). */
export const themeRadiusM = 400;

/** A wall segment of a themed building, as its facade is drawn (`a` to `b` with the wall facing
 * right, `out`), and what lies in front of it: a street within 25 m (`street`), another building
 * (`party`, a party wall), its own courtyard (`court`, an inner ring) or anything else (`back`). */
export interface ThemeWall {
  a: Vec2;
  b: Vec2;
  length: number;
  along: Vec2;
  out: Vec2;
  /** Turns a box about the vertical so that its first size runs along the wall. */
  angle: number;
  kind: 'street' | 'party' | 'court' | 'back';
  /** The window bays' centres on it, metres from `a`, as the shader fits them to the wall run. */
  bays: number[];
}

/** A themed building near the camera, for a theme's `extras`. Heights are over the ground at
 * `base`; `layout` is the shader's storeys (themes/index.ts `themeLayout`), where the theme has a
 * facade. */
export interface ThemedBuilding {
  /** A theme's id, or that of a look that was added (`addLooks`). */
  id: string;
  theme: Theme;
  source: RoofSource;
  seed: number;
  /** The ground under it, and where its walls start and stop over that. */
  base: number;
  low: number;
  wallM: number;
  topM: number;
  layout?: ReturnType<typeof themeLayout>;
  walls: ThemeWall[];
  /** Its distance from the camera's target when the extras were built: fine parts (balusters,
   * pots, slats) only within `themeDetailM`, so that a town's instances stay bounded. */
  distanceM: number;
  /** A number in [0, 1) by the building and `salt`. */
  hash(salt: number): number;
}

/** What a theme builds with: upright boxes and cylinders, each standing on its base point. */
/** How far from the camera's target a theme builds fine parts (see `ThemedBuilding.distanceM`). */
export const themeDetailM = 150;

export interface ThemeKit {
  /** A box whose base's centre is at (x, z) in the city's plan (x east, z south) and `y` up, turned
   * by `angle` (a wall's lines it up with the wall), `along` by `up` by `across`. */
  box(x: number, y: number, z: number, angle: number, size: Size, colour: number): void;
  cylinder(x: number, y: number, z: number, radius: number, height: number, colour: number): void;
  /** The plan point `u` metres along `wall` from its `a` and `out` metres in front of it. */
  at(wall: ThemeWall, u: number, out: number): Vec2;
}
export interface Size {
  along: number;
  up: number;
  across: number;
}

/** The theme objects on the themed buildings among `sources` within `radiusM` of `focus`.
 * `roads`: the streets' centrelines, to tell street walls. */
export function themeExtras(
  sources: readonly RoofSource[],
  roads: readonly (readonly Vec2[])[],
  focus: Vec2,
  radiusM: number,
) {
  const box = new BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  const tube = new CylinderGeometry(1, 1, 1, 10).translate(0, 0.5, 0);
  const material = new MeshLambertMaterial({ color: 0xffffff });
  const boxes = new Batch(box, material),
    tubes = new Batch(tube, material);
  const near = (p: Vec2, reach = radiusM) => Math.hypot(p.x - focus.x, p.y - focus.y) <= reach;
  const themed = sources.filter(
    (s) => lookNamed(s.theme) && s.wallM !== undefined && near(s.outline.rings[0]![0]!),
  );
  let count = 0;
  if (themed.length) {
    const roadGrid = new Grid<[Vec2, Vec2]>();
    for (const line of roads)
      for (let i = 1; i < line.length; i++) {
        const a = line[i - 1]!,
          b = line[i]!;
        if (near(a, radiusM + 60) || near(b, radiusM + 60)) roadGrid.add(a, b, [a, b]);
      }
    const outlines = new Grid<readonly Vec2[]>();
    for (const s of sources) {
      if (s.piece !== s.outline || !near(s.outline.rings[0]![0]!, radiusM + 60)) continue;
      const ring = s.outline.rings[0]!;
      const xs = ring.map((p) => p.x),
        ys = ring.map((p) => p.y);
      outlines.add(
        { x: Math.min(...xs), y: Math.min(...ys) },
        { x: Math.max(...xs), y: Math.max(...ys) },
        ring,
      );
    }
    const street = (p: Vec2) => {
      let best = Infinity;
      for (const [a, b] of roadGrid.near(p, 25)) best = Math.min(best, segmentDistance(p, a, b));
      return best;
    };
    const inOther = (p: Vec2, own: readonly Vec2[]) =>
      outlines.near(p, 0).some((ring) => ring !== own && pointInPolygon(p, ring));
    const kit: ThemeKit = {
      box(x, y, z, angle, size, colour) {
        boxes.add(
          new Vector3(x, y, z),
          angle,
          new Vector3(size.along, size.up, size.across),
          colour,
        );
        count++;
      },
      cylinder(x, y, z, radius, height, colour) {
        tubes.add(new Vector3(x, y, z), 0, new Vector3(radius, height, radius), colour);
        count++;
      },
      at: (wall, u, out) => ({
        x: wall.a.x + wall.along.x * u + wall.out.x * out,
        y: wall.a.y + wall.along.y * u + wall.out.y * out,
      }),
    };
    for (const source of themed) {
      const theme = lookNamed(source.theme)!;
      const low = source.piece.minHeightM ?? 0;
      const wallM = source.wallM! - low;
      const facade = theme.facade;
      const layout = facade
        ? themeLayout(
            facade,
            wallM,
            source.piece.levels,
            source.piece !== source.outline && low > 1,
          )
        : undefined;
      const seed = buildingSeed(source.outline);
      const building: ThemedBuilding = {
        id: source.theme!,
        theme,
        source,
        seed,
        base: source.base,
        low,
        wallM,
        topM: source.topM,
        ...(layout && { layout }),
        walls: wallsOf(source, facade?.windows.bayM ?? 3, street, (p) =>
          inOther(p, source.outline.rings[0]!),
        ),
        distanceM: Math.hypot(
          source.outline.rings[0]![0]!.x - focus.x,
          source.outline.rings[0]![0]!.y - focus.y,
        ),
        hash: (salt) => facadeHash(seed, 100 + salt),
      };
      if (facade?.balconyLines && layout) balconyLines(building, facade.balconyLines, kit);
      theme.extras?.(building, kit);
    }
  }
  const group = new Group();
  group.name = 'theme-extras';
  const meshes = [boxes.mesh(), tubes.mesh()];
  if (count) group.add(...meshes);
  return {
    group,
    count,
    dispose() {
      group.removeFromParent();
      for (const mesh of meshes) mesh.dispose();
      box.dispose();
      tube.dispose();
      material.dispose();
    },
  };
}

/** A piece's wall segments, oriented as context.ts builds its facade, with what lies before each
 * and its window bays. */
function wallsOf(
  source: RoofSource,
  bayM: number,
  street: (p: Vec2) => number,
  inOther: (p: Vec2) => boolean,
): ThemeWall[] {
  const out: ThemeWall[] = [];
  const rings = source.piece.rings;
  for (let r = 0; r < rings.length; r++) {
    const closed = closedRing(rings[r]!);
    const ring = signedArea(closed) > 0 === (r === 0) ? closed : [...closed].reverse();
    const runs = wallRuns(ring);
    let distance = 0;
    for (let i = 1; i < ring.length; i++) {
      const a = ring[i - 1]!,
        b = ring[i]!;
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      const [runStart, runLength] = runs[i - 1]!;
      const segStart = distance;
      distance += length;
      if (length < 0.5) continue;
      const along = { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
      const normal = { x: along.y, y: -along.x };
      const mid = (o: number) => ({
        x: (a.x + b.x) / 2 + normal.x * o,
        y: (a.y + b.y) / 2 + normal.y * o,
      });
      const kind: ThemeWall['kind'] =
        r > 0
          ? 'court'
          : inOther(mid(0.3))
            ? 'party'
            : street(mid(1)) <= 25 && street(mid(1)) < street(mid(-3)) - 1.5
              ? 'street'
              : 'back';
      // The shader's bays (style-looks.ts `modelThemed`): a whole number to the run.
      const n = runLength >= 1.5 ? Math.max(1, Math.floor(runLength / bayM + 0.5)) : 0;
      const w = runLength / Math.max(n, 1);
      const bays: number[] = [];
      for (let k = 0; k < n; k++) {
        const u = runStart + (k + 0.5) * w - segStart;
        if (u > 0.3 && u < length - 0.3) bays.push(u);
      }
      out.push({
        a,
        b,
        length,
        along,
        out: normal,
        angle: -Math.atan2(b.y - a.y, b.x - a.x),
        kind,
        bays,
      });
    }
  }
  return out;
}

/** A continuous balcony along each street wall on the storeys `lines` names: a stone slab on
 * consoles, an iron railing (a handrail, a bottom rail, uprights every 0.3 m; beyond
 * `themeDetailM` a dark screen in their place, none at the ends), stopping 0.25 m short of the wall's
 * ends. */
function balconyLines(
  b: ThemedBuilding,
  lines: NonNullable<NonNullable<Theme['facade']>['balconyLines']>,
  kit: ThemeKit,
) {
  const { streetH, storeys, pitch } = b.layout!;
  const floors = new Set(lines.storeys.filter((s) => s < storeys));
  if (lines.top && storeys > 1) floors.add(storeys - 1);
  const d = lines.depthM;
  for (const wall of b.walls) {
    if (wall.kind !== 'street' || wall.length < 2.5 || wall.bays.length < 1) continue;
    const u0 = 0.25,
      u1 = wall.length - 0.25;
    const w = u1 - u0,
      mid = (u0 + u1) / 2;
    for (const s of floors) {
      const y = b.base + b.low + streetH + s * pitch;
      const slab = kit.at(wall, mid, d / 2);
      kit.box(slab.x, y - 0.16, slab.y, wall.angle, { along: w, up: 0.16, across: d }, lines.slab);
      // Consoles under it, one each side of every window bay.
      for (const u of wall.bays)
        for (const side of [-0.75, 0.75]) {
          const c = kit.at(wall, u + side, d * 0.35);
          kit.box(
            c.x,
            y - 0.42,
            c.y,
            wall.angle,
            { along: 0.14, up: 0.26, across: d * 0.7 },
            lines.slab,
          );
        }
      const front = kit.at(wall, mid, d - 0.03);
      kit.box(
        front.x,
        y + 0.92,
        front.y,
        wall.angle,
        { along: w, up: 0.06, across: 0.06 },
        lines.rail,
      );
      kit.box(
        front.x,
        y + 0.04,
        front.y,
        wall.angle,
        { along: w, up: 0.05, across: 0.04 },
        lines.rail,
      );
      if (b.distanceM > themeDetailM) {
        const screen = kit.at(wall, mid, d - 0.025);
        kit.box(
          screen.x,
          y + 0.09,
          screen.y,
          wall.angle,
          { along: w, up: 0.83, across: 0.01 },
          lines.rail,
        );
      } else
        for (let u = u0 + 0.05; u <= u1 - 0.04; u += 0.3) {
          const p = kit.at(wall, u, d - 0.03);
          kit.box(
            p.x,
            y + 0.09,
            p.y,
            wall.angle,
            { along: 0.025, up: 0.83, across: 0.025 },
            lines.rail,
          );
        }
      // Its ends have the same railing: a plate there is a black box to whoever looks along the street.
      for (const u of [u0 + 0.03, u1 - 0.03]) {
        const side = kit.at(wall, u, d / 2),
          post = kit.at(wall, u, d - 0.03);
        for (const [up, size] of [
          [0.92, { along: 0.06, up: 0.06, across: d }],
          [0.04, { along: 0.04, up: 0.05, across: d }],
        ] as const)
          kit.box(side.x, y + up, side.y, wall.angle, size, lines.rail);
        kit.box(post.x, y, post.y, wall.angle, { along: 0.04, up: 0.98, across: 0.04 }, lines.rail);
        if (b.distanceM > themeDetailM) continue;
        for (let out = d - 0.33; out > 0.05; out -= 0.3) {
          const p = kit.at(wall, u, out);
          kit.box(
            p.x,
            y + 0.09,
            p.y,
            wall.angle,
            { along: 0.025, up: 0.83, across: 0.025 },
            lines.rail,
          );
        }
      }
    }
  }
}

function closedRing(ring: readonly Vec2[]) {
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
