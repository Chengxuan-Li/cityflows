import {
  BoxGeometry,
  BufferAttribute,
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
import { gunzip } from './format';
import { sizeAt, tileAt, tileSquare, type GlobalGrid } from './grid';
import { decodeLayerTile } from './layers/format';
import type { StyleRole } from './layers/types';
import type { TileSource } from './release';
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
const IN_FLIGHT = 4;
const ROAD_LIFT_M = 0.4;
/** The raster's flat colours against the detailed ground's (its texture, trees and shade): darker
 * and warmer, measured where the two meet (pictures of Lübeck from 10 km). */
const SHADE = [0.84, 0.86, 0.7] as const;

interface Loaded {
  tile: CoarseTile;
  root: Group;
  bytes: number;
  ready: boolean;
}

export interface CoarseView {
  /** Whether the release has coarse tiles (the detailed levels then show only where refined). */
  readonly active: boolean;
  /** Once a frame, from the camera: what shows. */
  frame(camera: Vector3): void;
  /** Whether the detailed levels show at a point (inside a refined L2 tile). */
  detailAt(x: number, z: number): boolean;
  /** How far the detailed and the coarse levels reach from the camera's ground point (for the
   * packs the release opens). */
  reach(): { detail: number; coarse: number };
  stats(): { shown: Record<number, number>; kept: number; geometryMB: number; refined: number };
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
  // The ground: the raster's corners shared, each coloured as the cells round it that have ground.
  const n = CELLS + 1;
  const positions = new Float32Array(n * n * 3),
    colours = new Float32Array(n * n * 3);
  const colour = new Color();
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++) {
      const v = r * n + c;
      positions.set([c * step, tile.heights[v]!, r * step], 3 * v);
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
      if (k) colours.set([red / k, green / k, blue / k], 3 * v);
    }
  const index: number[] = [];
  for (let r = 0; r < CELLS; r++)
    for (let c = 0; c < CELLS; c++) {
      if (!tile.colours[4 * (r * CELLS + c) + 3]) continue;
      const a = r * n + c,
        b = a + n;
      index.push(a, b, a + 1, a + 1, b, b + 1);
    }
  if (index.length) {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(positions, 3));
    g.setAttribute('color', new BufferAttribute(colours, 3));
    g.setIndex(index);
    g.computeVertexNormals();
    const mesh = new Mesh(g, materials.ground);
    mesh.name = 'coarse ground';
    // Not 'surroundings': the drawn style shades those by its own ground and grass colours, not the\n    // land cover's (the detailed ground's material draws them itself).\n    mesh.userData.styleRole = 'other' satisfies StyleRole;
    root.add(mesh);
    bytes += positions.byteLength * 3 + index.length * 4;
  }
  // The buildings: a box each, along its footprint's long axis.
  const b = tile.buildings;
  if (b.turn.length) {
    const mesh = new InstancedMesh(materials.box, materials.building, b.turn.length);
    const tint = new Float32Array(b.turn.length * 3);
    for (let i = 0; i < b.turn.length; i++) {
      scratch.p.set(b.at[2 * i]!, b.rise[2 * i]!, b.at[2 * i + 1]!);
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
    for (let i = 0; i < r.cls.length; i++) {
      const half = (ROAD_WIDTH_M[r.cls[i]!]! * scale) / 2;
      const end = i + 1 < r.first.length ? r.first[i + 1]! : r.points.length / 3;
      for (let k = r.first[i]! + 1; k < end; k++) {
        const ax = r.points[3 * k - 3]!,
          ay = r.points[3 * k - 2]! + ROAD_LIFT_M * scale,
          az = r.points[3 * k - 1]!,
          bx = r.points[3 * k]!,
          by = r.points[3 * k + 1]! + ROAD_LIFT_M * scale,
          bz = r.points[3 * k + 2]!;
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
    mesh.userData.styleRole = 'road' satisfies StyleRole;
    root.add(mesh);
    bytes += out.length * 8;
  }
  // Seen from far: no shadows (the shadow map covers the camera's target only, and drew its square).
  for (const o of root.children) o.raycast = () => {};
  return { root, bytes };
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
    road,
    building: new MeshLambertMaterial(),
    box: new BoxGeometry(1, 1, 1).translate(0, 0.5, 0),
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
  // `&coarse=off`: the detailed levels everywhere (as without coarse tiles), to compare.
  const off =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('coarse') === 'off';
  const materials = makeMaterials();
  let source: TileSource | null = null;
  void options.sourceReady.then((s) => (source = s));
  const shown = new Set<string>();
  let refined = new Set<string>();
  const inScene = new Map<string, Loaded>();

  const loader = createLoader<Loaded>({
    cap: Infinity,
    capBytes: BUDGET_BYTES,
    maxInFlight: IN_FLIGHT,
    load: async (key) => {
      const [z, x, y] = key.split('/').map(Number) as [number, number, number];
      const gz = await source!.coarseTile(z, x, y);
      const tile = coarseTile(decodeLayerTile(await gunzip(gz)));
      const { root, bytes } = objects(tile, materials);
      const loaded: Loaded = { tile, root, bytes, ready: false };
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
    },
  });

  function root(key: string, loaded: Loaded) {
    inScene.set(key, loaded);
    loaded.root.visible = shown.has(key);
    scene.add(loaded.root);
  }

  const keyOf = (z: number, x: number, y: number) => `${z}/${x}/${y}`;

  return {
    get active() {
      return !off && !!source && source.coarseKeys().size > 0;
    },
    frame(camera) {
      const grid = options.grid();
      const known = source?.coarseKeys();
      if (off || !grid || !known?.size) return;
      const distance = (z: number, x: number, y: number) => {
        const s = tileSquare(grid, z, x, y);
        const dx = Math.max(s.minX - camera.x, 0, camera.x - s.maxX),
          dz = Math.max(s.minY - camera.z, 0, camera.z - s.maxY);
        return Math.hypot(dx, dz, camera.y);
      };
      const want: [string, number][] = [];
      const nextRefined = new Set<string>();
      /** Shows tile (z, x, y) or splits it: its finer tiles known (else it stays). */
      const visit = (z: number, x: number, y: number) => {
        const d = distance(z, x, y);
        const split = d < REFINE * sizeAt(grid, z);
        if (split && z === 12) {
          nextRefined.add(keyOf(z, x, y));
          return;
        }
        const children: [number, number][] = [];
        if (split)
          for (let j = 0; j < 4; j++)
            for (let i = 0; i < 4; i++)
              if (known.has(keyOf(z + 2, 4 * x + i, 4 * y + j)))
                children.push([4 * x + i, 4 * y + j]);
        if (!children.length) {
          want.push([keyOf(z, x, y), d]);
          return;
        }
        for (const [cx, cy] of children) visit(z + 2, cx, cy);
      };
      for (const key of known) {
        const [z, x, y] = key.split('/').map(Number) as [number, number, number];
        if (z === 8) visit(z, x, y);
      }
      refined = nextRefined;
      want.sort((a, b) => a[1] - b[1]);
      shown.clear();
      for (const [key] of want) shown.add(key);
      loader.want(want.map(([key]) => key));
      for (const [key, loaded] of inScene) loaded.root.visible = shown.has(key);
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
        if (shown.has(key)) byZoom[loaded.tile.z] = (byZoom[loaded.tile.z] ?? 0) + 1;
      const s = loader.stats();
      return {
        shown: byZoom,
        kept: s.loaded,
        geometryMB: Math.round(s.bytes / 1e5) / 10,
        refined: refined.size,
      };
    },
  };
}
