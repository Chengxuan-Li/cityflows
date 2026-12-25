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
import { style } from '../render/style';
import { CELLS, COARSE_LEVELS, coarseTile, ROAD_WIDTH_M, type CoarseTile } from './coarse';
import { GROUND_TEX } from './coarse-ground';
import { gunzip } from './format';
import { sizeAt, tileAt, tileSquare, type GlobalGrid } from './grid';
import { decodeLayerTile } from './layers/format';
import type { StyleRole } from './layers/types';
import { priorityOf, type TileSource } from './release';
import { createLoader } from './tiles';

/**
 * Large regions, Stage 1: the coarse levels in the tiled 3D view (coarse.ts says what a tile
 * holds). Which level shows where is a quad tree over the release's coarse tiles: an L4 (z8) tile
 * is split into its L3 (z10) tiles while the camera is within `REFINE` times its side of it, an L3
 * tile into its L2 (z12) tiles likewise, and an L2 tile so near gives way to the detailed levels
 * (the near, far and ground tiles; `refined`), so the coarse and the detailed never draw over each
 * other. A tile whose finer tiles are not known yet stays. Without coarse tiles (a place's folder,
 * an older release) nothing changes (`active` false).
 */

/** A tile splits while the camera is within this many times its side of it. */
const REFINE = 2.5;
const BUDGET_BYTES = 120e6;
const IN_FLIGHT = 8;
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
 * 105, 102, 98). */
const WATER_DEEP = new Color(0x4b5a6a);
const WATER_SKY = new Color(0x8d94a1);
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
  /** Once a frame, from the camera: what shows. Where an L2 tile gives way to the detailed levels,
   * its ground still fills each of its z14 squares whose detailed ground does not show
   * (`detailedGround`: the detailed levels' ground tiles are kept within a budget, so they do not
   * reach as far as the far layer's). */
  frame(
    camera: Vector3,
    detailedGround: (x: number, z: number) => boolean,
    /** Whether a square on the ground is in the camera's view, and how far the view reaches: only
     * the tiles it can see are fetched. */
    visible: (square: { minX: number; minY: number; maxX: number; maxY: number }) => boolean,
    reachM: number,
  ): void;
  /** Whether the detailed levels show at a point (inside a refined L2 tile). */
  detailAt(x: number, z: number): boolean;
  /** How far the detailed and the coarse levels reach from the camera's ground point (for the
   * packs the release opens). */
  reach(): { detail: number; coarse: number };
  stats(): {
    shown: Record<number, number>;
    kept: number;
    geometryMB: number;
    refined: number;
    /** L2 tiles filling the detailed levels' gaps with their ground. */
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
  const groundMaterial = picture ? materials.pictured(picture) : materials.ground;
  if (picture) bytes += (GROUND_TEX * GROUND_TEX * 4 * 4) / 3;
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
    bytes += positions.length * 4 + normals.length * 4 + (uvs.length + colours.length) * 4;
    bytes += index.length * 4;
  }
  const extras: Object3D[] = [];
  // The buildings: a box each, along its footprint's long axis.
  const b = tile.buildings;
  if (b.turn.length) {
    const mesh = new InstancedMesh(materials.box, materials.building, b.turn.length);
    const tint = new Float32Array(b.turn.length * 3);
    for (let i = 0; i < b.turn.length; i++) {
      // On the ground as drawn (its cells are some 100 to 1,600 m: a box on the real ground's height
      // would stand in the air or under it on a slope).
      scratch.p.set(b.at[2 * i]!, meshHeight(b.at[2 * i]!, b.at[2 * i + 1]!), b.at[2 * i + 1]!);
      scratch.q.setFromAxisAngle(up, -b.turn[i]!);
      scratch.s.set(b.sides[2 * i]!, Math.max(1, b.rise[2 * i + 1]!), b.sides[2 * i + 1]!);
      mesh.setMatrixAt(i, scratch.m.compose(scratch.p, scratch.q, scratch.s));
      colour.setRGB(
        b.colour[3 * i]! / 255,
        b.colour[3 * i + 1]! / 255,
        b.colour[3 * i + 2]! / 255,
        SRGBColorSpace,
      );
      tint.set([colour.r, colour.g, colour.b], 3 * i);
    }
    mesh.instanceColor = new InstancedBufferAttribute(tint, 3);
    mesh.name = 'coarse buildings';
    extras.push(mesh);
    // Not 'building': the drawn style's building shader reads attributes a box has not.
    mesh.userData.styleRole = 'other' satisfies StyleRole;
    mesh.computeBoundingSphere();
    root.add(mesh);
    bytes += mesh.instanceMatrix.array.byteLength + tint.byteLength;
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
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -8,
  });
  return {
    ground,
    /** A tile's own material for its picture (`groundPicture`), as `ground` but for the map. */
    pictured: (map: DataTexture) => {
      const material = new MeshLambertMaterial({
        map,
        color: PICTURE_TINT,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -4,
      });
      // The water (the picture's alpha) as the water layer's surface looks from up here: its own
      // colour seen from above, more of the sky's mirrored as the view lowers (as the water layer
      // draws it from 0.2 px a metre). As its albedo, before the light (the drawn styles shade the
      // colour after this).
      material.onBeforeCompile = (shader) => {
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
      return material;
    },
    road,
    building: new MeshLambertMaterial(),
    box: flatBox(),
  };
}

export function createCoarseView(options: {
  scene: Scene;
  sourceReady: Promise<TileSource>;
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
  let refined = new Set<string>();
  const priority = new Map<string, number>();
  const inScene = new Map<string, Loaded>();

  const loader = createLoader<Loaded>({
    cap: Infinity,
    capBytes: BUDGET_BYTES,
    maxInFlight: IN_FLIGHT,
    load: async (key) => {
      const [z, x, y] = key.split('/').map(Number) as [number, number, number];
      // First of the page's tile requests (release.ts priorityOf: a few kB each, the view's first
      // picture), nearest first; dropped once unwanted.
      const gz = await source!.coarseTile(z, x, y, () => priority.get(key) ?? Infinity);
      const tile = coarseTile(decodeLayerTile(await gunzip(gz)));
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
      inScene.delete(key);
      loaded.root.removeFromParent();
      for (const o of loaded.root.children) {
        options.untag(o);
        if (o instanceof InstancedMesh) o.dispose();
        else (o as Mesh).geometry.dispose();
      }
      const pictured = loaded.ground?.material as MeshLambertMaterial | undefined;
      if (pictured?.map) {
        pictured.map.dispose();
        pictured.dispose();
      }
    },
  });

  function root(key: string, loaded: Loaded) {
    inScene.set(key, loaded);
    loaded.root.visible = false;
    scene.add(loaded.root);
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
    frame(camera, ground, visible, reachM) {
      detailedGround = ground;
      const grid = options.grid();
      const known = source?.coarseKeys();
      if (off || !grid || !known?.size) return;
      const distance = (z: number, x: number, y: number) => {
        const s = tileSquare(grid, z, x, y);
        const dx = Math.max(s.minX - camera.x, 0, camera.x - s.maxX),
          dz = Math.max(s.minY - camera.z, 0, camera.z - s.maxY);
        return Math.hypot(dx, dz, camera.y);
      };
      const want: [string, number, 'whole' | 'fill'][] = [];
      const nextRefined = new Set<string>();
      if (forced !== null)
        for (const key of known) {
          const [z, x, y] = key.split('/').map(Number) as [number, number, number];
          const d = distance(z, x, y);
          if (z === forced && d <= reachM && visible(tileSquare(grid, z, x, y)))
            want.push([key, d, 'whole']);
        }
      /** Shows tile (z, x, y) or splits it: its finer tiles known (else it stays). */
      const visit = (z: number, x: number, y: number) => {
        const d = distance(z, x, y);
        const split = d < REFINE * sizeAt(grid, z);
        const seen = d <= reachM && visible(tileSquare(grid, z, x, y));
        if (split && z === 12 && !only) {
          nextRefined.add(keyOf(z, x, y));
          if (seen) want.push([keyOf(z, x, y), d, 'fill']);
          return;
        }
        const children: [number, number][] = [];
        if (split)
          for (let j = 0; j < 4; j++)
            for (let i = 0; i < 4; i++)
              if (known.has(keyOf(z + 2, 4 * x + i, 4 * y + j)))
                children.push([4 * x + i, 4 * y + j]);
        if (!children.length) {
          if (seen) want.push([keyOf(z, x, y), d, 'whole']);
          return;
        }
        for (const [cx, cy] of children) visit(z + 2, cx, cy);
      };
      if (forced === null)
        for (const key of known) {
          const [z, x, y] = key.split('/').map(Number) as [number, number, number];
          if (z === 8) visit(z, x, y);
        }
      refined = nextRefined;
      want.sort((a, b) => a[1] - b[1]);
      shown.clear();
      priority.clear();
      for (const [key, d, how] of want) {
        shown.set(key, how);
        priority.set(key, priorityOf(5, true, d));
      }
      loader.want(want.map(([key]) => key));
      for (const [key, loaded] of inScene) show(key, loaded);
    },
    detailAt(x, z) {
      const grid = options.grid();
      if (!grid) return true;
      const t = tileAt(grid, 12, x, z);
      return refined.has(keyOf(12, t.x, t.y));
    },
    reach() {
      const grid = options.grid();
      if (!grid) return { detail: 0, coarse: 0 };
      return {
        detail: (REFINE + 1.5) * sizeAt(grid, 12),
        coarse: (REFINE + 1.5) * sizeAt(grid, 10),
      };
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
        fill,
      };
    },
  };
}
