import {
  BoxGeometry,
  BufferGeometry,
  ConeGeometry,
  CylinderGeometry,
  Float32BufferAttribute,
  Group,
  MeshLambertMaterial,
  Vector3,
} from 'three';
import { pointInPolygon, segmentDistance } from '../../geo/polyline';
import type { Vec2 } from '../../geo/vec2';
import { buildingSeed } from '../../render/lighting';
import type { RoofSource } from '../context';
import { wallRuns } from '../context';
import { facadeHash, mappedRoofShape } from '../facade-style';
import { Grid } from '../garage-doors';
import { finishOf, guessedRoof } from '../guessed-roofs';
import type { RoofRegion } from '../roof-finish';
import { Batch } from '../rooftops';
import { buildRoof } from '../roofs';
import { lookNamed, themeLayout, type Theme } from '.';
import { drawParts } from './parts';

// TASK-570: the themes' own objects on the Model city's themed buildings near the camera: the
// continuous balcony lines every theme with `balconyLines` gets, then a theme's `extras` hook
// (chimney stacks, bay windows, fire escapes, water tanks, boundary walls) or the parts of a building
// type (parts.ts). Everything goes into two instanced batches for the whole city, boxes and cylinders
// (and one of cones and one of wedges where a part has them): two to four draw calls (and their shadows), whatever the
// number of buildings. Seeded by each outline, so a rebuild moves nothing.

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
  /** Whether fine parts are to be built on it: near enough, or in a tile of full detail. */
  fine: boolean;
  /** Whether none of the building's pieces is taller. */
  tallest: boolean;
  /** Its sloping roof, guessed or mapped: triangles in the scene's frame, heights as `base`'s, and its
   * colour. Undefined where it is flat. */
  roof(): { triangles: ArrayLike<number>; colour: number } | undefined;
  /** Whether another building stands at a place, and how far the next street's middle is from it (only
   * up to some 25 m). */
  taken(p: Vec2): boolean;
  streetM(p: Vec2): number;
  /** A number in [0, 1) by the building and `salt`. */
  hash(salt: number): number;
}

/** What a theme builds with: upright boxes and cylinders, each standing on its base point. */
/** How far from the camera's target a theme builds fine parts (see `ThemedBuilding.distanceM`). */
export const themeDetailM = 150;

/** The sides of a box as it stands at a wall: `out` from it and `in`, and the `start` and the `end` along it.
 * Of a cylinder and a cone all but `top` and `bottom` is `out`. `under`: the top from below, for a plate
 * that leans. */
export type Face = 'under' | 'top' | 'bottom' | 'out' | 'in' | 'start' | 'end';

export interface ThemeKit {
  /** A box whose base's centre is at (x, z) in the city's plan (x east, z south) and `y` up, turned
   * by `angle` (a wall's lines it up with the wall), `along` by `up` by `across`. `tilt` then turns it
   * about its `along`: above 0, what lies out from the wall rises. `seen`: the faces that somebody over the
   * town can see; the others are left out where that saves memory (`seenOnly`). */
  box(
    x: number,
    y: number,
    z: number,
    angle: number,
    size: Size,
    colour: number,
    tilt?: number,
    seen?: readonly Face[],
  ): void;
  cylinder(
    x: number,
    y: number,
    z: number,
    radius: number,
    height: number,
    colour: number,
    seen?: readonly Face[],
  ): void;
  cone(x: number, y: number, z: number, radius: number, height: number, colour: number): void;
  /** A box cut aslant, from its top at the wall to its foot out from it: its slope and its two sides. */
  wedge(x: number, y: number, z: number, angle: number, size: Size, colour: number): void;
  /** The plan point `u` metres along `wall` from its `a` and `out` metres in front of it. */
  at(wall: ThemeWall, u: number, out: number): Vec2;
}
export interface Size {
  along: number;
  up: number;
  across: number;
}

export interface ExtrasOptions {
  /** Whose roofs are guessed and coloured how. */
  region?: RoofRegion;
  /** How far from `focus` fine parts are built. */
  detailM?: number;
  /** What is thinner than this in two directions is left out, metres. */
  thinM?: number;
  /** For copies that are written out one by one, where each face costs memory: only the `seen` faces of each
   * piece, rounder ones of six sides, and as many batches as that takes. */
  seenOnly?: boolean;
  /** Building types alone: a design theme's own objects are the app's. */
  typesOnly?: boolean;
}

/** For a town seen from some way off: the balcony lines and the parts of building types, without what is
 * thinner than 0.35 m in two directions (rails, slats, pots). */
export const townParts: ExtrasOptions = { detailM: -1, thinM: 0.35, typesOnly: true };

/** The theme objects on the themed buildings among `sources` within `radiusM` of `focus`.
 * `roads`: the streets' centrelines, to tell street walls. */
export function themeExtras(
  sources: readonly RoofSource[],
  roads: readonly (readonly Vec2[])[],
  focus: Vec2,
  radiusM: number,
  {
    region = 'neutral',
    detailM = themeDetailM,
    thinM = 0,
    seenOnly = false,
    typesOnly = false,
  }: ExtrasOptions = {},
) {
  const box = new BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  const tube = new CylinderGeometry(1, 1, 1, seenOnly ? 6 : 10).translate(0, 0.5, 0);
  const point = new ConeGeometry(1, 1, seenOnly ? 6 : 12).translate(0, 0.5, 0);
  const material = new MeshLambertMaterial({ color: 0xffffff });
  const boxes = new Batch(box, material),
    tubes = new Batch(tube, material),
    cones = new Batch(point, material),
    wedges = new Batch(new WedgeGeometry(), material);
  const batches = [boxes, tubes, cones, wedges];
  /** The batch for a piece of which only some faces are seen. */
  const parted = new Map<string, Batch>();
  const batchOf = (whole: Batch, seen: readonly Face[] | undefined) => {
    if (!seenOnly || !seen) return whole;
    const key = `${batches.indexOf(whole)} ${seen.join(' ')}`;
    let batch = parted.get(key);
    if (!batch) {
      batch = new Batch(withFaces(whole.geometry, seen), material);
      batch.owner = whole.owner;
      parted.set(key, batch);
    }
    return batch;
  };
  const near = (p: Vec2, reach = radiusM) => Math.hypot(p.x - focus.x, p.y - focus.y) <= reach;
  const themed = sources.filter((s) => {
    const look = lookNamed(s.theme);
    if (!look || s.wallM === undefined || !near(s.outline.rings[0]![0]!)) return false;
    return !typesOnly || !!look.parts?.length || (!!look.parts && !!look.facade?.balconyLines);
  });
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
    const highest = new Map<RoofSource['outline'], number>();
    for (const { outline, topM } of themed)
      highest.set(outline, Math.max(topM, highest.get(outline) ?? 0));
    /** Whether two of its three sizes are too small to be built. */
    const thin = (a: number, b: number, c: number) =>
      +(a < thinM) + +(b < thinM) + +(c < thinM) > 1;
    const round =
      (batch: Batch): ThemeKit['cylinder'] =>
      (x, y, z, radius, height, colour, seen) => {
        if (thin(2 * radius, 2 * radius, height)) return;
        batchOf(batch, seen).add(
          new Vector3(x, y, z),
          0,
          new Vector3(radius, height, radius),
          colour,
        );
        count++;
      };
    const kit: ThemeKit = {
      box(x, y, z, angle, { along, up, across }, colour, tilt, seen) {
        if (thin(along, up, across)) return;
        batchOf(boxes, seen).add(
          new Vector3(x, y, z),
          angle,
          new Vector3(along, up, across),
          colour,
          tilt,
        );
        count++;
      },
      cylinder: round(tubes),
      cone: (...cone) => round(cones)(...cone, ['out']),
      wedge(x, y, z, angle, { along, up, across }, colour) {
        if (thin(along, up, across)) return;
        wedges.add(new Vector3(x, y, z), angle, new Vector3(along, up, across), colour);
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
      const corner = source.outline.rings[0]![0]!;
      const distanceM = Math.hypot(corner.x - focus.x, corner.y - focus.y);
      const taken = (p: Vec2) => inOther(p, source.outline.rings[0]!);
      let roof: ReturnType<ThemedBuilding['roof']> | null = null;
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
        walls: wallsOf(source, facade?.windows.bayM ?? 3, street, taken),
        distanceM,
        fine: distanceM <= detailM,
        tallest: source.topM >= highest.get(source.outline)!,
        roof: () => (roof === null ? (roof = roofOver(source, region)) : roof),
        taken,
        streetM: street,
        hash: (salt) => facadeHash(seed, 100 + salt),
      };
      for (const batch of [...batches, ...parted.values()]) batch.owner = source.outline.ref;
      if (facade?.balconyLines && layout) balconyLines(building, facade.balconyLines, kit, !thinM);
      theme.extras?.(building, kit);
      if (theme.parts) drawParts(building, kit, theme.parts);
    }
  }
  const group = new Group();
  group.name = 'theme-extras';
  const meshes = [
    boxes,
    tubes,
    ...[cones, wedges].filter((b) => b.matrices.length),
    ...parted.values(),
  ].map((batch) => batch.mesh());
  if (count) group.add(...meshes);
  return {
    group,
    count,
    dispose() {
      group.removeFromParent();
      for (const mesh of meshes) mesh.dispose();
      for (const { geometry } of [...batches, ...parted.values()]) geometry.dispose();
      material.dispose();
    },
  };
}

/** A wedge (`ThemeKit.wedge`) one metre each way: out from the wall is -z, as for a box. */
export class WedgeGeometry extends BufferGeometry {
  override readonly type = 'WedgeGeometry';
  constructor() {
    super();
    const [l, r] = [-0.5, 0.5];
    const slope = Math.SQRT1_2;
    const corners = [
      ...[l, 1, r, r, 1, r, r, 0, l, l, 0, l],
      ...[l, 0, l, l, 0, r, l, 1, r],
      ...[r, 0, r, r, 0, l, r, 1, r],
    ];
    const normals = [
      ...Array.from({ length: 4 }, () => [0, slope, -slope]),
      ...Array.from({ length: 3 }, () => [-1, 0, 0]),
      ...Array.from({ length: 3 }, () => [1, 0, 0]),
    ].flat();
    this.setAttribute('position', new Float32BufferAttribute(corners, 3));
    this.setAttribute('normal', new Float32BufferAttribute(normals, 3));
    this.setIndex([0, 1, 2, 0, 2, 3, 4, 5, 6, 7, 8, 9]);
  }
}

/** A shape with only some of its faces, for a batch of its own. */
function withFaces(whole: Batch['geometry'], seen: readonly Face[]) {
  const geometry = whole.clone();
  const normal = geometry.getAttribute('normal').array;
  const isBox = whole.type === 'BoxGeometry';
  const faceOf = (corner: number): Face => {
    const [x, y, z] = [normal[corner * 3]!, normal[corner * 3 + 1]!, normal[corner * 3 + 2]!];
    if (Math.abs(y) > 0.99) return y > 0 ? 'top' : 'bottom';
    return !isBox || z < -0.5 ? 'out' : z > 0.5 ? 'in' : x < 0 ? 'start' : 'end';
  };
  const given = [...geometry.index!.array];
  const index = given.filter((_, i) => seen.includes(faceOf(given[i - (i % 3)]!)));
  if (seen.includes('under'))
    index.push(...given.filter((corner) => faceOf(corner) === 'top').reverse());
  geometry.setIndex(index);
  return geometry;
}

/** The sloping roof over a piece: the one it is guessed to have, else the one that is mapped. */
function roofOver(source: RoofSource, region: RoofRegion): ReturnType<ThemedBuilding['roof']> {
  let built = guessedRoof(source, region)?.built;
  if (!built) {
    if ((mappedRoofShape(source.piece.roof) ?? 'flat') === 'flat') return undefined;
    built = buildRoof(source.roof);
    built.roof.translate(0, source.base, 0);
  }
  const triangles = built.roof.getAttribute('position').array;
  built.roof.dispose();
  built.infill.dispose();
  if (built.shape === 'flat') return undefined;
  return { triangles, colour: finishOf(source, built.shape, region).colour };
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
 * ends. Without `railing` the slab alone: the screen would be a black band along the house. */
function balconyLines(
  b: ThemedBuilding,
  lines: NonNullable<NonNullable<Theme['facade']>['balconyLines']>,
  kit: ThemeKit,
  railing = true,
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
      kit.box(
        slab.x,
        y - 0.16,
        slab.y,
        wall.angle,
        { along: w, up: 0.16, across: d },
        lines.slab,
        0,
        ['top', 'out'],
      );
      if (!railing) continue;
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
      if (!b.fine) {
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
        if (!b.fine) continue;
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
