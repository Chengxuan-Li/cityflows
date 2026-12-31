import {
  BoxGeometry,
  BufferAttribute,
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  BufferGeometry,
  Color,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshLambertMaterial,
  Quaternion,
  SRGBColorSpace,
  Vector3,
  type Object3D,
  type Scene,
} from 'three';
import type { WebGLProgramParametersWithUniforms } from 'three';
import { lampColors } from '../render/lighting';
import { style } from '../render/style';
import { MODEL_WALLS } from '../render3d/style-looks';
import {
  CELLS,
  COARSE_LEVELS,
  GROUND_TEX,
  LINEAR,
  linearOf,
  ROAD_WIDTH_M,
  ROOF_LIGHT,
  ROOF_SEEN,
  type CoarseTile,
} from './coarse';
import { sizeAt, tileAt, tileSquare, type GlobalGrid } from './grid';
import type { StyleRole } from './layers/types';
import { priorityOf, type TileSource } from './release';
import { nightGlow, nightGlowGlsl } from './night-glow';
import { seasonalGround } from './season';
import type { TileDecoder } from './tile-decoder';
import { createLoader } from './tiles';
import { distanceTo, LEVEL_ERROR_M, LodState, screenErrorPx, type LodCamera } from './lod';

/**
 * Large regions, Stage 1: the coarse levels in the tiled 3D view (coarse.ts says what a tile
 * holds). Which level shows where is a quad tree over the release's coarse tiles, by screen-space
 * error (lod.ts): a tile gives way to its tiles at the next finer zoom the release has while its
 * level's error is over the threshold on screen, once those tiles are in (they are fetched while
 * it shows, so a refinement leaves no hole); a tile of the finest coarse zoom so near gives way
 * to the detailed levels (the far, ground and near tiles; `refined`) once the view has them in
 * under it (`detailReady`), and until then shows whole while they come. Once it has given way it
 * stays so while refined, though a detailed tile under it is wanted anew and not in yet (a far
 * tile its near tiles no longer cover, a ground tile come into view, as the camera moves): its
 * ground then fills where the detailed ground is not shown, and the tiles shown stay. Checked
 * anew each frame, one such tile hid every near tile of its 3 km square, all loaded, till it came.
 * Without coarse tiles (a place's folder, an older release) nothing changes (`active` false).
 */

const BUDGET_BYTES = 120e6;
/** The finest coarse level's error against the detailed levels counts this many times its
 * picture's texel: it is a map (flat woods, flat roofs' colours, boxes for the tall buildings
 * only) where the far tier has the buildings, their roofs' colours and the trees' clumps, the
 * largest step between two levels; so the far tier shows twice as far before it gives way (at
 * 0.12 px/m over Frankfurt, which the map showed alone). */
const DETAIL_GAP = 2;
/** Requests kept waiting in the source's queue (TASK-737: as view3d.ts `IN_FLIGHT`). */
const IN_FLIGHT = 64;
const ROAD_LIFT_M = 0.4;
/** A coarse tile's ground in pieces a side, one a z14 square, for where it fills the detailed
 * levels' gaps (`fill`): a z12 tile's four, a z13 tile's two; a coarser tile has none (it fills
 * whole). */
const chunksOf = (z: number) => (z >= 12 ? 2 ** (14 - z) : 0);
/** The raster's flat colours against the detailed ground's (its texture, trees and shade): darker
 * and warmer, measured where the two meet (pictures of Lübeck from 10 km). */
const SHADE = [0.84, 0.86, 0.7] as const;
/** The picture's colours (the ground's classes, water, roads and roofs, coarse-ground.ts) against
 * the detailed levels' as drawn (their grain, land cover patterns, trees and shade). */
const PICTURE_TINT = new Color(1, 1, 1);
/** The water's albedo seen from straight above and mirroring the sky at a grazing angle (linear),
 * so that it is drawn as the water layer's surface is (pictures of the Rhine at Eltville: 82, 92,
 * 100 from above and 155, 151, 151 at a low angle, where the ground's light turned #5f6468 into
 * 105, 102, 98; from above refitted against the far water at 0.12 px a metre, the Main and the
 * Stadtwald's ponds: 115, 119, 111). */
const WATER_DEEP = new Color(0x526679);
const WATER_SKY = new Color(0x8d94a1);
/** TASK-577: how bright the coarse roads and buildings glow at night, at full lamps and windows
 * (a lit street seen from kilometres up is its lamps' colour; a block its windows' average). */
const NIGHT_ROADS = 0.25;
const NIGHT_BUILDINGS = 0.3;
const glslVec = (c: Color) => `vec3(${c.r.toFixed(4)}, ${c.g.toFixed(4)}, ${c.b.toFixed(4)})`;

interface Loaded {
  /** Its place (the rest of its file is let go once its objects are made). */
  tile: Pick<CoarseTile, 'z' | 'corner' | 'size'>;
  root: Group;
  bytes: number;
  ready: boolean;
  /** The ground as one mesh (shown whole), the same in pieces (`chunksOf`, row by row; null where
   * a piece has no ground; shown where the tile fills) and the buildings and roads. */
  ground: Mesh | null;
  chunks: (Mesh | null)[];
  extras: Object3D[];
}

export interface CoarseView {
  /** Whether the release has coarse tiles (the detailed levels then show only where refined). */
  readonly active: boolean;
  /** Once a frame, from the camera: what shows. Where a tile of the finest coarse zoom gives way
   * to the detailed levels, its ground still fills each of its z14 squares whose detailed ground
   * does not show (`detailedGround`). */
  frame(
    /** TASK-738: changes whenever what the callbacks read or the camera may have (view3d.ts
     * `viewVersion`): with the same version, threshold and tiles as the last frame's, the frame
     * has nothing to do. */
    version: number,
    camera: LodCamera,
    /** The levels' threshold on screen, px (lod.ts `LodBudget`). */
    tauPx: number,
    detailedGround: (x: number, z: number) => boolean,
    /** Whether the detailed levels under a square are in (its far and ground tiles loaded). */
    detailReady: (square: { minX: number; minY: number; maxX: number; maxY: number }) => boolean,
    /** Whether a square on the ground is in the camera's view, and how far the view reaches: only
     * the tiles it can see are fetched. */
    visible: (square: { minX: number; minY: number; maxX: number; maxY: number }) => boolean,
    reachM: number,
  ): void;
  /** Whether the detailed levels are wanted at a point (inside a refined tile of the finest
   * coarse zoom): their tiles are fetched there. */
  detailWanted(x: number, z: number): boolean;
  /** Whether the detailed levels show at a point (inside a refined tile of the finest coarse
   * zoom whose detailed levels are in). */
  detailAt(x: number, z: number): boolean;
  /** How far the detailed and the coarse levels reach from the camera's ground point (for the
   * packs the release opens). */
  reach(): { detail: number; coarse: number };
  /** TASK-577: at night the settled areas glow from far: the roads lit at the street lamps' level
   * and the buildings and built-up ground at their lit windows' (1 at the Night light's share). */
  setNight(lamps: number, windows: number): void;
  stats(): {
    shown: Record<number, number>;
    kept: number;
    geometryMB: number;
    refined: number;
    /** The farthest refined tile from the camera, metres (the detailed levels' reach). */
    detailReachM: number;
    /** Tiles of the finest coarse zoom filling the detailed levels' gaps with their ground. */
    fill: number;
  };
}

const scratch = { m: new Matrix4(), q: new Quaternion(), p: new Vector3(), s: new Vector3() };
const up = new Vector3(0, 1, 0);

/** A coarse tile's objects, placed at its corner. */
function objects(tile: CoarseTile, materials: ReturnType<typeof makeMaterials>) {
  const root = new Group();
  root.position.set(tile.corner.x, 0, tile.corner.z);
  root.matrixAutoUpdate = false;
  root.updateMatrix();
  let bytes = 0;
  const step = tile.size / CELLS;
  // The ground: the raster's corners, lit by the raster's slope there and coloured by the tile's
  // picture of the ground (or, without one, as the cells round them that have ground). One mesh,
  // its triangles piece by piece (`chunksOf`: one a z14 square), so that each piece is the same
  // geometry's range too, drawn on its own where the detailed ground of its square shows (`fill`).
  const n = CELLS + 1;
  const colour = new Color();
  const height = (r: number, c: number) =>
    tile.heights[Math.min(CELLS, Math.max(0, r)) * n + Math.min(CELLS, Math.max(0, c))]!;
  /** The ground's height as its mesh draws it at (x, z) from the corner (its triangles split from
   * the cell's upper right to its lower left corner). */
  const meshHeight = (x: number, z: number) => {
    const fc = Math.min(CELLS - 1e-6, Math.max(0, x / step)),
      fr = Math.min(CELLS - 1e-6, Math.max(0, z / step));
    const c = Math.floor(fc),
      r = Math.floor(fr),
      u = fc - c,
      v = fr - r;
    if (u + v <= 1)
      return (
        height(r, c) + u * (height(r, c + 1) - height(r, c)) + v * (height(r + 1, c) - height(r, c))
      );
    const h = height(r + 1, c + 1);
    return h + (1 - u) * (height(r + 1, c) - h) + (1 - v) * (height(r, c + 1) - h);
  };
  // The join's picture of the ground where the tile has one (coarse-ground.ts), else each cell's
  // colour at the corners round it.
  const picture = tile.ground ? groundPicture(tile.ground) : null;
  // TASK-577: and its glow at night (`glowTexture`), its own as the picture is.
  const glow = glowTexture(tile);
  const groundMaterial = picture
    ? materials.pictured(picture, glow, tile.size)
    : materials.plain(glow, tile.size);
  if (picture) bytes += (GROUND_TEX * GROUND_TEX * 4 * 4) / 3;
  bytes += (GLOW_TEX * GLOW_TEX * 4 * 4) / 3;
  const vertexColour = (r: number, c: number, out: number[]) => {
    let red = 0,
      green = 0,
      blue = 0,
      k = 0;
    for (const [cr, cc] of [
      [r - 1, c - 1],
      [r - 1, c],
      [r, c - 1],
      [r, c],
    ] as const) {
      if (cr < 0 || cc < 0 || cr >= CELLS || cc >= CELLS) continue;
      const i = 4 * (cr * CELLS + cc);
      if (!tile.colours[i + 3]) continue;
      colour.setRGB(
        (tile.colours[i]! / 255) * SHADE[0],
        (tile.colours[i + 1]! / 255) * SHADE[1],
        (tile.colours[i + 2]! / 255) * SHADE[2],
        SRGBColorSpace,
      );
      red += colour.r;
      green += colour.g;
      blue += colour.b;
      k++;
    }
    out.push(k ? red / k : 0, k ? green / k : 0, k ? blue / k : 0);
  };
  const positions: number[] = [],
    normals: number[] = [],
    colours: number[] = [],
    uvs: number[] = [];
  for (let r = 0; r <= CELLS; r++)
    for (let c = 0; c <= CELLS; c++) {
      positions.push(c * step, height(r, c), r * step);
      const nx = -(height(r, c + 1) - height(r, c - 1)) / (2 * step),
        nz = -(height(r + 1, c) - height(r - 1, c)) / (2 * step);
      const len = Math.hypot(nx, 1, nz);
      normals.push(nx / len, 1 / len, nz / len);
      if (picture) uvs.push(c / CELLS, r / CELLS);
      else vertexColour(r, c, colours);
    }
  const pieces = Math.max(1, chunksOf(tile.z));
  const side = CELLS / pieces;
  const index: number[] = [];
  const ranges: [number, number][] = [];
  for (let cj = 0; cj < pieces; cj++)
    for (let ci = 0; ci < pieces; ci++) {
      const start = index.length;
      for (let r = cj * side; r < (cj + 1) * side; r++)
        for (let c = ci * side; c < (ci + 1) * side; c++) {
          if (!tile.colours[4 * (r * CELLS + c) + 3]) continue;
          const a = r * n + c,
            b = a + n;
          index.push(a, b, a + 1, a + 1, b, b + 1);
        }
      ranges.push([start, index.length - start]);
    }
  let ground: Mesh | null = null;
  const chunks: (Mesh | null)[] = [];
  if (index.length) {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(Float32Array.from(positions), 3));
    g.setAttribute('normal', new BufferAttribute(Float32Array.from(normals), 3));
    if (picture) g.setAttribute('uv', new BufferAttribute(Float32Array.from(uvs), 2));
    else g.setAttribute('color', new BufferAttribute(Float32Array.from(colours), 3));
    g.setIndex(index);
    g.computeBoundingSphere();
    const mesh = (geometry: BufferGeometry) => {
      const m = new Mesh(geometry, groundMaterial);
      m.name = 'coarse ground';
      // Not 'surroundings': the drawn style shades those by its own ground and grass colours, not
      // the land cover's (the detailed ground's material draws them itself).
      m.userData.styleRole = 'other' satisfies StyleRole;
      root.add(m);
      return m;
    };
    ground = mesh(g);
    // The pieces: the same attributes and index (on the GPU once), each its own range.
    if (chunksOf(tile.z))
      for (const [start, count] of ranges) {
        if (!count) {
          chunks.push(null);
          continue;
        }
        const piece = new BufferGeometry();
        for (const [name, attribute] of Object.entries(g.attributes))
          piece.setAttribute(name, attribute);
        piece.setIndex(g.index);
        piece.setDrawRange(start, count);
        piece.boundingSphere = g.boundingSphere;
        const m = mesh(piece);
        m.visible = false;
        chunks.push(m);
      }
    bytes += (positions.length + normals.length + uvs.length + colours.length) * 4;
    bytes += index.length * 4;
  }
  const extras: Object3D[] = [];
  // The buildings: a box each, along its footprint's long axis. TASK-728: its top in its roof's
  // colour as the picture paints it (the join's far roofs; else the style's flat roof's), its sides
  // in a wall colour of the model city's (`boxWall`), so the city keeps its colours past the far
  // tier: before, every box was the flat roof's pale grey.
  const b = tile.buildings;
  if (b.turn.length) {
    const box = flatBox();
    const walls = new Float32Array(3 * b.turn.length);
    const mesh = new InstancedMesh(box, materials.building, b.turn.length);
    for (let i = 0; i < b.turn.length; i++) {
      if (b.roof[4 * i + 3]) {
        const r = b.roof.subarray(4 * i, 4 * i + 3);
        colour.setRGB(
          LINEAR[r[0]!]! * ROOF_LIGHT[0],
          LINEAR[r[1]!]! * ROOF_LIGHT[1],
          LINEAR[r[2]!]! * ROOF_LIGHT[2],
        );
      } else colour.setRGB(...ROOF_SEEN.flat);
      mesh.setColorAt(i, colour);
      walls.set(
        boxWall(b.at[2 * i]! + tile.corner.x, b.at[2 * i + 1]! + tile.corner.z, b.rise[2 * i + 1]!),
        3 * i,
      );
      // On the ground as drawn (its cells are some 100 to 1,600 m: a box on the real ground's height
      // would stand in the air or under it on a slope).
      scratch.p.set(b.at[2 * i]!, meshHeight(b.at[2 * i]!, b.at[2 * i + 1]!), b.at[2 * i + 1]!);
      scratch.q.setFromAxisAngle(up, -b.turn[i]!);
      scratch.s.set(b.sides[2 * i]!, Math.max(1, b.rise[2 * i + 1]!), b.sides[2 * i + 1]!);
      mesh.setMatrixAt(i, scratch.m.compose(scratch.p, scratch.q, scratch.s));
    }
    box.setAttribute('coarseWall', new InstancedBufferAttribute(walls, 3));
    mesh.name = 'coarse buildings';
    extras.push(mesh);
    // Not 'building': the drawn style's building shader reads attributes a box has not.
    mesh.userData.styleRole = 'other' satisfies StyleRole;
    mesh.computeBoundingSphere();
    root.add(mesh);
    bytes += mesh.instanceMatrix.array.byteLength + 2 * walls.byteLength;
  }
  // The roads: a ribbon along each line, its class's width.
  const r = tile.roads;
  if (r.cls.length) {
    const scale = COARSE_LEVELS[tile.z]!.widthScale;
    const out: number[] = [];
    const lift = ROAD_LIFT_M * scale;
    for (let i = 0; i < r.cls.length; i++) {
      const half = (ROAD_WIDTH_M[r.cls[i]!]! * scale) / 2;
      const end = i + 1 < r.first.length ? r.first[i + 1]! : r.points.length / 3;
      // On the ground as drawn, in pieces of half a cell at most, so no piece passes under it.
      const line: number[] = [];
      for (let k = r.first[i]!; k < end; k++) {
        const x = r.points[3 * k]!,
          z = r.points[3 * k + 2]!;
        if (k > r.first[i]!) {
          const px = r.points[3 * k - 3]!,
            pz = r.points[3 * k - 1]!;
          const pieces = Math.ceil(Math.hypot(x - px, z - pz) / (step / 2));
          for (let p = 1; p < pieces; p++)
            line.push(px + ((x - px) * p) / pieces, pz + ((z - pz) * p) / pieces);
        }
        line.push(x, z);
      }
      for (let k = 2; k < line.length; k += 2) {
        const ax = line[k - 2]!,
          az = line[k - 1]!,
          bx = line[k]!,
          bz = line[k + 1]!;
        const ay = meshHeight(ax, az) + lift,
          by = meshHeight(bx, bz) + lift;
        const len = Math.hypot(bx - ax, bz - az) || 1;
        const nx = (-(bz - az) / len) * half,
          nz = ((bx - ax) / len) * half;
        out.push(
          ax + nx,
          ay,
          az + nz,
          ax - nx,
          ay,
          az - nz,
          bx + nx,
          by,
          bz + nz,
          bx + nx,
          by,
          bz + nz,
          ax - nx,
          ay,
          az - nz,
          bx - nx,
          by,
          bz - nz,
        );
      }
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(Float32Array.from(out), 3));
    g.setAttribute(
      'normal',
      new BufferAttribute(
        Float32Array.from({ length: out.length }, (_, i) => (i % 3 === 1 ? 1 : 0)),
        3,
      ),
    );
    const mesh = new Mesh(g, materials.road);
    mesh.name = 'coarse roads';
    extras.push(mesh);
    mesh.userData.styleRole = 'road' satisfies StyleRole;
    root.add(mesh);
    bytes += out.length * 8;
  }
  // Seen from far: no shadows (the shadow map covers the camera's target only, and drew its square).
  for (const o of root.children) o.raycast = () => {};
  return { root, bytes, ground, chunks, extras };
}

/** A tile's picture of the ground (RGBA: the water's share in alpha) as a texture, mipmapped. */
function groundPicture(rgba: Uint8Array) {
  const n = GROUND_TEX;
  const texture = new DataTexture(rgba, n, n);
  texture.colorSpace = SRGBColorSpace;
  texture.generateMipmaps = true;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.magFilter = LinearFilter;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  // Its pixels let go once on the GPU (as the raster ground's: ground/raster-view.ts).
  texture.onUpdate = () => {
    texture.image = { data: null, width: n, height: n } as never;
  };
  return texture;
}

/** TASK-728: the walls' colour as the far tier draws them seen from afar, against their albedo:
 * the flat roof's gain (coarse.ts `ROOF_LIGHT`) and a fifth of the wall in dark panes (the model
 * city's far walls, style-looks.ts: `pane` 0.22 on a plain wall). */
const WALL_SEEN = ROOF_LIGHT.map((g) => g * 0.8);
const seen = (hex: number) => linearOf(hex).map((v, k) => v * WALL_SEEN[k]!);
const WALL_COLOURS = MODEL_WALLS.map(([below, hex]) => [below, seen(hex)] as const);
/** Towers: the model city's office walls (`modelBuilding`'s facade kinds 1 to 3: ribbon windows,
 * curtain walls dark and light, stone), which the far tier draws on the tall buildings the map
 * tags as offices; a tower drawn in brick read wrong in Frankfurt's skyline. */
const TOWER_M = 30;
const TOWER_COLOURS = [0x3d434a, 0x3d434a, 0x9aa1a8, 0xcbc6bb, 0xd6cdbb, 0xbab5ab].map(seen);

/** TASK-728: a box's wall colour (linear) as the model city picks a plain building's (style-looks.ts
 * `MODEL_WALLS`, by a hash in 0 to 10), or an office's for a box `TOWER_M` tall or more: here by
 * the hash of its middle (world, to the metre), so a building keeps its colour from level to
 * level. */
export function boxWall(x: number, z: number, heightM: number): readonly number[] {
  let h = Math.imul(Math.round(x) ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(Math.round(z), 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h ^= h >>> 12;
  const u = (h >>> 0) / 4294967296;
  if (heightM >= TOWER_M) return TOWER_COLOURS[Math.floor(u * TOWER_COLOURS.length)]!;
  return WALL_COLOURS.find(([below]) => u * 10 < below)?.[1] ?? WALL_COLOURS.at(-1)![1];
}

/** A building's box, a metre a side, its base at 0: no bottom face (it stands on the ground), so 10
 * triangles a box. */
function flatBox() {
  const box = new BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  // BoxGeometry's faces in order +x, -x, +y, -y, +z, -z, two triangles each.
  const index = [...box.index!.array];
  index.splice(18, 6);
  box.setIndex(index);
  box.clearGroups();
  return box;
}

/** TASK-577: a tile's glow at night (night-glow.ts), `GLOW_TEX` texels a side: red its built
 * share, green its main roads' light. The built share is the picture's (coarse-ground.ts), where
 * every far building's roof is painted in the style's roof colours over the ground's classes: a
 * texel the closer to those greys (low chroma, not bright, not water) the more built over, so the
 * glow follows the settled land at every level. Below z12 the levels keep only the larger
 * buildings, so their boxes add little; at z12 and z13 their footprints count too. The roads
 * (motorways and trunk roads brightest) are splatted along their lines and blurred to a soft edge
 * a texel or two wide. Mipmapped, so from far it neither shimmers nor turns to blocks. */
const GLOW_TEX = 128;
const ROAD_GLOW = [1, 0.85, 0.5, 0.3];

function glowTexture(tile: CoarseTile) {
  const n = GLOW_TEX,
    texel = tile.size / n;
  const built = new Float32Array(n * n),
    roads = new Float32Array(n * n);
  if (tile.ground) {
    // Each glow texel the mean of the picture's under it.
    const k = GROUND_TEX / n;
    for (let j = 0; j < GROUND_TEX; j++)
      for (let i = 0; i < GROUND_TEX; i++) {
        const o = 4 * (j * GROUND_TEX + i);
        const r = tile.ground[o]! / 255,
          g = tile.ground[o + 1]! / 255,
          b = tile.ground[o + 2]! / 255,
          water = tile.ground[o + 3]! / 255;
        const hi = Math.max(r, g, b),
          lo = Math.min(r, g, b);
        const chroma = (hi - lo) / (hi + 1e-3),
          luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const grey = 1 - smooth(0.12, 0.3, chroma);
        const v = grey * (1 - smooth(0.7, 0.82, luma)) * smooth(0.18, 0.3, luma) * (1 - water);
        const at = Math.floor(j / k) * n + Math.floor(i / k);
        built[at] = built[at]! + v / (k * k);
      }
  }
  if (tile.z >= 12) {
    const b = tile.buildings;
    for (let i = 0; i < b.area.length; i++) {
      const half = Math.max(b.sides[2 * i]!, b.sides[2 * i + 1]!) / 2;
      const i0 = clampN(Math.floor((b.at[2 * i]! - half) / texel), n),
        i1 = clampN(Math.floor((b.at[2 * i]! + half) / texel), n),
        j0 = clampN(Math.floor((b.at[2 * i + 1]! - half) / texel), n),
        j1 = clampN(Math.floor((b.at[2 * i + 1]! + half) / texel), n);
      const share = b.area[i]! / ((i1 - i0 + 1) * (j1 - j0 + 1) * texel * texel);
      for (let j = j0; j <= j1; j++)
        for (let k = i0; k <= i1; k++) built[j * n + k] = Math.max(built[j * n + k]!, share * 2);
    }
  }
  const r = tile.roads;
  for (let i = 0; i < r.cls.length; i++) {
    // A road a texel wide on a coarse level's large texels would glow a kilometre wide: dimmer
    // there, by the share of the texel a lit road's light covers (about 150 m).
    const w = (ROAD_GLOW[r.cls[i]!] ?? 0.3) * Math.min(1, Math.max(0.2, 150 / texel));
    const end = i + 1 < r.first.length ? r.first[i + 1]! : r.points.length / 3;
    for (let p = r.first[i]!; p + 1 < end; p++) {
      const ax = r.points[3 * p]!,
        az = r.points[3 * p + 2]!,
        bx = r.points[3 * p + 3]!,
        bz = r.points[3 * p + 5]!;
      const steps = Math.max(1, Math.ceil((2 * Math.hypot(bx - ax, bz - az)) / texel));
      for (let q = 0; q <= steps; q++) {
        const x = Math.floor((ax + ((bx - ax) * q) / steps) / texel),
          z = Math.floor((az + ((bz - az) * q) / steps) / texel);
        if (x < 0 || z < 0 || x >= n || z >= n) continue;
        roads[z * n + x] = Math.max(roads[z * n + x]!, w);
      }
    }
  }
  // The built share over some 120 m (a block and its streets, as the detailed ground's light grid
  // averages it), a texel at least; the roads a texel either side.
  for (let k = Math.min(5, Math.max(1, Math.round(120 / texel))); k > 0; k--) blur(built, n);
  blur(roads, n);
  const bytes = new Uint8Array(n * n * 4);
  for (let k = 0; k < n * n; k++) {
    bytes[4 * k] = Math.round(Math.min(1, built[k]!) * 255);
    bytes[4 * k + 1] = Math.round(Math.min(1, roads[k]!) * 255);
    bytes[4 * k + 3] = 255;
  }
  const texture = new DataTexture(bytes, n, n);
  texture.generateMipmaps = true;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.magFilter = LinearFilter;
  texture.needsUpdate = true;
  return texture;
}
const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const clampN = (v: number, n: number) => Math.min(n - 1, Math.max(0, v));
/** A [1 2 1] blur each way, in place. */
function blur(field: Float32Array, n: number) {
  const tmp = new Float32Array(n * n);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++)
      tmp[j * n + i] =
        (field[j * n + Math.max(0, i - 1)]! +
          2 * field[j * n + i]! +
          field[j * n + Math.min(n - 1, i + 1)]!) /
        4;
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++)
      field[j * n + i] =
        (tmp[Math.max(0, j - 1) * n + i]! +
          2 * tmp[j * n + i]! +
          tmp[Math.min(n - 1, j + 1) * n + i]!) /
        4;
}

/** The coarse ground's glow at night from its tile's texture (`glowTexture`), at the position
 * over the tile's side. */
function glowing(shader: WebGLProgramParametersWithUniforms, glow: DataTexture, sizeM: number) {
  Object.assign(shader.uniforms, nightGlow);
  shader.uniforms.cfGlowTex = { value: glow };
  shader.uniforms.cfGlowSize = { value: sizeM };
  shader.vertexShader = shader.vertexShader
    .replace(
      'void main() {',
      'uniform float cfGlowSize;\nvarying vec2 vCfGlowUv, vCfGlowXZ;\nvoid main() {',
    )
    .replace(
      '#include <begin_vertex>',
      '#include <begin_vertex>\nvCfGlowUv = position.xz / cfGlowSize;\n' +
        'vCfGlowXZ = (modelMatrix * vec4(position, 1.0)).xz;',
    );
  // Its share in the light grid's units (the built density over some 50 m): a city's picture
  // reads about three times as built over as its footprints are (its greys are roofs and roads). Inside the grid the overlay glows
  // instead (night-glow.ts); the main roads' light stays (the overlay has no roads).
  shader.fragmentShader = shader.fragmentShader
    .replace(
      'void main() {',
      `uniform sampler2D cfGlowTex;\nvarying vec2 vCfGlowUv, vCfGlowXZ;\n${nightGlowGlsl}\nvoid main() {`,
    )
    .replace(
      '#include <emissivemap_fragment>',
      `#include <emissivemap_fragment>
      if (cfGlowWindows > 0.0) {
        vec2 cfGlow = texture2D(cfGlowTex, vCfGlowUv).rg;
        float cfEye = length(vViewPosition);
        totalEmissiveRadiance += cfNightGlow(0.35 * cfGlow.r, 0.0, cfEye) * (1.0 - cfGridShare(vCfGlowXZ))
          + cfNightGlow(0.0, cfGlow.g, cfEye);
      }`,
    );
}

function makeMaterials() {
  // Drawn over the look's plain (a flat place's ground at -4 cm), seen from far.
  const ground = new MeshLambertMaterial({
    vertexColors: true,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -4,
  });
  const road = new MeshLambertMaterial({
    color: style.asphalt,
    emissive: lampColors.street,
    emissiveIntensity: 0,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -8,
  });
  return {
    ground,
    /** A tile's own material without a picture: `ground` with its glow. */
    plain: (glow: DataTexture, sizeM: number) => {
      const material = ground.clone();
      material.userData.glow = glow;
      material.onBeforeCompile = (shader) => glowing(shader, glow, sizeM);
      material.customProgramCacheKey = () => 'coarse-ground';
      // TASK-580: the ground's greens (grass, fields) in the season, as the detailed ground's, and
      // its woods as the far clumps'.
      return seasonalGround(material, true);
    },
    /** A tile's own material for its picture (`groundPicture`), as `ground` but for the map. */
    pictured: (map: DataTexture, glow: DataTexture, sizeM: number) => {
      const material = new MeshLambertMaterial({
        map,
        color: PICTURE_TINT,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -4,
      });
      material.userData.glow = glow;
      // The water (the picture's alpha) as the water layer's surface looks from up here: its own
      // colour seen from above, more of the sky's mirrored as the view lowers (as the water layer
      // draws it from 0.2 px a metre). As its albedo, before the light (the drawn styles shade the
      // colour after this).
      material.onBeforeCompile = (shader) => {
        glowing(shader, glow, sizeM);
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <map_fragment>',
          `#include <map_fragment>
          float cfCos = clamp(dot(normalize(vNormal), normalize(vViewPosition)), 0.0, 1.0);
          float cfSky = 1.0 - smoothstep(0.35, 0.95, cfCos);
          vec3 cfWater = mix(${glslVec(WATER_DEEP)}, ${glslVec(WATER_SKY)}, cfSky);
          diffuseColor.rgb = mix(diffuseColor.rgb, cfWater, diffuseColor.a);
          diffuseColor.a = 1.0;`,
        );
      };
      material.customProgramCacheKey = () => 'coarse-picture';
      return seasonalGround(material, true);
    },
    road,
    building: boxMaterial(),
  };
}

/** TASK-728: the boxes' material: each box's top in its colour (`instanceColor`), its sides in
 * its wall's (`coarseWall`, an instance attribute of its tile's box). */
function boxMaterial() {
  const material = new MeshLambertMaterial({
    emissive: lampColors.window,
    emissiveIntensity: 0,
  });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader =
      'attribute vec3 coarseWall;\n' +
      shader.vertexShader.replace(
        '#include <color_vertex>',
        `#include <color_vertex>
        #ifdef USE_INSTANCING_COLOR
        vColor.rgb = normal.y > 0.5 ? instanceColor.rgb : coarseWall;
        #endif`,
      );
  };
  material.customProgramCacheKey = () => 'coarse-buildings';
  return material;
}

export function createCoarseView(options: {
  scene: Scene;
  sourceReady: Promise<TileSource>;
  /** The page's tile decoder (tile-decoder.ts): the coarse tiles decoded in its workers. */
  decoder: TileDecoder;
  grid: () => GlobalGrid | null;
  /** The look: tags each object's part, and compiles its programs before it joins. */
  tag: (object: Object3D) => void;
  untag: (object: Object3D) => void;
  prepare: (objects: Object3D[]) => Promise<unknown>;
}): CoarseView {
  const { scene } = options;
  // `&coarse=off`: the detailed levels everywhere (as without coarse tiles), to compare;
  // `&coarse=only`: the L2 tiles never give way to them, to compare the other way; with
  // `&coarse-z=<zoom>` too (temporary, for pictures of each level), that zoom's tiles everywhere.
  const query = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
  const flag = query?.get('coarse') ?? null;
  const off = flag === 'off',
    only = flag === 'only';
  const forced = only && query?.get('coarse-z') ? Number(query.get('coarse-z')) : null;
  const materials = makeMaterials();
  let source: TileSource | null = null;
  void options.sourceReady.then((s) => (source = s));
  /** Refined tiles of the finest coarse zoom: wanted for the detailed levels (`detailWanted`), and
   * those of them whose detailed levels are in (`detailShown`). */
  let refined = new Set<string>();
  let detailShown = new Set<string>();
  /** The coarse tiles that have given way to their finer tiles: they stay so while split, though a
   * finer tile come into view (a camera turning or moving) is not in yet; that one shows when it
   * comes (a few kB, asked for before all else). Checked anew each frame, a 6 km tile took back
   * the view whenever one of its 3 km tiles came into view at the screen's edge, and hid every
   * detailed tile under it, all loaded, till that one came. */
  let opened = new Set<string>();
  let detailReachM = 0;
  let finest = 12;
  const lod = new LodState();
  const priority = new Map<string, number>();
  const inScene = new Map<string, Loaded>();

  const loader = createLoader<Loaded>({
    cap: Infinity,
    capBytes: BUDGET_BYTES,
    maxInFlight: IN_FLIGHT,
    load: async (key, signal) => {
      const [z, x, y] = key.split('/').map(Number) as [number, number, number];
      // First of the page's tile requests (release.ts priorityOf: a few kB each, the view's first
      // picture), nearest first; dropped once unwanted.
      const wanted = () => priority.get(key) ?? Infinity;
      const gz = await source!.coarseTile(z, x, y, wanted);
      const { value: tile } = await options.decoder.decode('coarse', gz, {
        priority: wanted,
        signal,
      });
      const { root, bytes, ground, chunks, extras } = objects(tile, materials);
      const loaded: Loaded = {
        tile: { z: tile.z, corner: tile.corner, size: tile.size },
        root,
        bytes,
        ready: false,
        ground,
        chunks,
        extras,
      };
      for (const o of root.children) options.tag(o);
      return { value: loaded, bytes };
    },
    onLoad: (key, loaded) => {
      const ready = () => {
        loaded.ready = true;
        root(key, loaded);
      };
      options.prepare([...loaded.root.children]).then(ready, ready);
    },
    onEvict: (key, loaded) => {
      joined = true;
      inScene.delete(key);
      loaded.root.removeFromParent();
      for (const o of loaded.root.children) {
        options.untag(o);
        // (TASK-728: the boxes' geometry is their tile's own, for its walls' colours.)
        if (o instanceof InstancedMesh) o.dispose();
        (o as Mesh).geometry.dispose();
      }
      const own = loaded.ground?.material as MeshLambertMaterial | undefined;
      if (own) {
        own.map?.dispose();
        own.userData.glow?.dispose();
        own.dispose();
      }
    },
  });

  /** TASK-738: what the last frame was worked out from, and whether a tile has joined or left
   * since. */
  let last = { version: NaN, tauPx: NaN, known: -1, reachM: NaN };
  let joined = true;
  function root(key: string, loaded: Loaded) {
    joined = true;
    inScene.set(key, loaded);
    loaded.root.visible = false;
    scene.add(loaded.root);
    // It stands still: its world matrices once, then out of the scene's walk each frame.
    loaded.root.updateMatrixWorld(true);
    for (const o of loaded.root.children) o.matrixWorldAutoUpdate = false;
  }
  /** How each tile shows: whole, or (an L2 tile that gives way) its ground where the detailed
   * ground does not show. */
  const shown = new Map<string, 'whole' | 'fill'>();
  let detailedGround: (x: number, z: number) => boolean = () => false;
  function show(key: string, loaded: Loaded) {
    const how = shown.get(key);
    loaded.root.visible = !!how;
    if (!how) return;
    for (const o of loaded.extras) o.visible = how === 'whole';
    // Whole: the ground as one mesh; filling: its pieces whose squares the detailed ground does
    // not cover (a tile without pieces fills whole).
    const pieces = how === 'fill' && loaded.chunks.length > 0;
    if (loaded.ground) loaded.ground.visible = !pieces;
    const t = loaded.tile;
    const per = Math.sqrt(loaded.chunks.length);
    const side = t.size / per;
    loaded.chunks.forEach((chunk, k) => {
      if (!chunk) return;
      const x = t.corner.x + ((k % per) + 0.5) * side,
        z = t.corner.z + (Math.floor(k / per) + 0.5) * side;
      chunk.visible = pieces && !detailedGround(x, z);
    });
  }

  const keyOf = (z: number, x: number, y: number) => `${z}/${x}/${y}`;

  return {
    get active() {
      return !off && !!source && source.coarseKeys().size > 0;
    },
    frame(version, camera, tauPx, ground, detailReady, visible, reachM) {
      detailedGround = ground;
      const grid = options.grid();
      const known = source?.coarseKeys();
      if (off || !grid || !known?.size) return;
      // (A key the loader's queue dropped is asked for again by the next `want`.)
      if (
        !joined &&
        !loader.hasSkipped() &&
        version === last.version &&
        tauPx === last.tauPx &&
        reachM === last.reachM &&
        known.size === last.known
      )
        return;
      joined = false;
      last = { version, tauPx, known: known.size, reachM };
      const zooms = [...new Set([...known].map((k) => Number(k.slice(0, k.indexOf('/')))))].sort(
        (a, b) => a - b,
      );
      finest = zooms[zooms.length - 1]!;
      const nextZoom = (z: number) => zooms.find((zz) => zz > z);
      const errors = source?.coarseErrors?.() ?? {};
      const errorAt = (z: number) =>
        (errors[z] ?? LEVEL_ERROR_M[z] ?? 25 * 2 ** (12 - z)) * (z === finest ? DETAIL_GAP : 1);
      const want: [string, number, 'whole' | 'fill'][] = [];
      /** Tiles fetched for a refinement to come, not shown yet. */
      const ahead: [string, number][] = [];
      const nextRefined = new Set<string>();
      const nextShown = new Set<string>();
      const nextOpened = new Set<string>();
      let reach = 0;
      const ready = (key: string) => !!inScene.get(key)?.ready;
      if (forced !== null)
        for (const key of known) {
          const [z, x, y] = key.split('/').map(Number) as [number, number, number];
          const s = tileSquare(grid, z, x, y);
          const d = distanceTo(camera, { minX: s.minX, minZ: s.minY, maxX: s.maxX, maxZ: s.maxY });
          if (z === forced && d <= reachM && visible(s)) want.push([key, d, 'whole']);
        }
      /** Shows tile (z, x, y) or gives way to its finer tiles. A `ghost` visit (under a tile that
       * shows while its finer tiles come) shows nothing but asks for the detailed levels where
       * they will be wanted, so those load with the coarse levels between, not after them. */
      const visit = (z: number, x: number, y: number, ghost = false) => {
        const key = keyOf(z, x, y);
        const s = tileSquare(grid, z, x, y);
        const square = { minX: s.minX, minZ: s.minY, maxX: s.maxX, maxZ: s.maxY };
        const d = distanceTo(camera, square);
        const seen = d <= reachM && visible(s);
        if (!seen) return;
        const split = !only && lod.refine(key, screenErrorPx(camera, square, errorAt(z)), tauPx);
        if (split && z === finest) {
          nextRefined.add(key);
          reach = Math.max(reach, d + sizeAt(grid, z));
          if (ghost) return;
          if (detailShown.has(key) || detailReady(s)) {
            nextShown.add(key);
            want.push([key, d, 'fill']);
          } else want.push([key, d, 'whole']);
          return;
        }
        const zc = nextZoom(z);
        const children: [number, number, number][] = [];
        if (split && zc !== undefined) {
          const n = 2 ** (zc - z);
          for (let j = 0; j < n; j++)
            for (let i = 0; i < n; i++) {
              const cx = n * x + i,
                cy = n * y + j;
              if (known.has(keyOf(zc, cx, cy))) children.push([zc, cx, cy]);
            }
        }
        if (ghost) {
          for (const [cz, cx, cy] of children) visit(cz, cx, cy, true);
          return;
        }
        if (!children.length) {
          want.push([key, d, 'whole']);
          return;
        }
        // The finer tiles show once those in view are in; until then this one, and they come.
        const inView = children.filter(([cz, cx, cy]) => visible(tileSquare(grid, cz, cx, cy)));
        if (opened.has(key) || inView.every(([cz, cx, cy]) => ready(keyOf(cz, cx, cy)))) {
          nextOpened.add(key);
          for (const [cz, cx, cy] of children) visit(cz, cx, cy);
          return;
        }
        want.push([key, d, 'whole']);
        for (const [cz, cx, cy] of inView) {
          const s2 = tileSquare(grid, cz, cx, cy);
          ahead.push([
            keyOf(cz, cx, cy),
            distanceTo(camera, { minX: s2.minX, minZ: s2.minY, maxX: s2.maxX, maxZ: s2.maxY }),
          ]);
          visit(cz, cx, cy, true);
        }
      };
      if (forced === null)
        for (const key of known) {
          const [z, x, y] = key.split('/').map(Number) as [number, number, number];
          if (z === zooms[0]) visit(z, x, y);
        }
      lod.commit();
      refined = nextRefined;
      detailShown = nextShown;
      opened = nextOpened;
      detailReachM = reach;
      want.sort((a, b) => a[1] - b[1]);
      ahead.sort((a, b) => a[1] - b[1]);
      shown.clear();
      priority.clear();
      for (const [key, d, how] of want) {
        shown.set(key, how);
        priority.set(key, priorityOf(5, true, d));
      }
      for (const [key, d] of ahead)
        if (!priority.has(key)) priority.set(key, priorityOf(5, true, d));
      loader.want([...want.map(([key]) => key), ...ahead.map(([key]) => key)]);
      for (const [key, loaded] of inScene) show(key, loaded);
    },
    detailAt(x, z) {
      const grid = options.grid();
      if (!grid) return true;
      const t = tileAt(grid, finest, x, z);
      return detailShown.has(keyOf(finest, t.x, t.y));
    },
    detailWanted(x, z) {
      const grid = options.grid();
      if (!grid) return true;
      const t = tileAt(grid, finest, x, z);
      return refined.has(keyOf(finest, t.x, t.y));
    },
    reach() {
      const grid = options.grid();
      if (!grid) return { detail: 0, coarse: 0 };
      return { detail: detailReachM, coarse: 4 * sizeAt(grid, Math.max(8, finest - 2)) };
    },
    setNight(lamps, windows) {
      materials.road.emissiveIntensity = NIGHT_ROADS * lamps;
      materials.building.emissiveIntensity = NIGHT_BUILDINGS * windows;
    },
    stats() {
      const byZoom: Record<number, number> = {};
      for (const [key, loaded] of inScene)
        if (shown.get(key) === 'whole') byZoom[loaded.tile.z] = (byZoom[loaded.tile.z] ?? 0) + 1;
      const fill = [...shown.values()].filter((how) => how === 'fill').length;
      const s = loader.stats();
      return {
        shown: byZoom,
        kept: s.loaded,
        geometryMB: Math.round(s.bytes / 1e5) / 10,
        refined: refined.size,
        detailReachM: Math.round(detailReachM),
        fill,
      };
    },
  };
}
