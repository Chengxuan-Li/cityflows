import {
  Box3,
  DoubleSide,
  Mesh,
  MeshLambertMaterial,
  Sphere,
  Vector3,
  type BufferAttribute,
  type Material,
  type Object3D,
} from 'three';
import { style } from '../../../render/style';
import { groundMaterial } from '../../../render3d/context';
import { flatOrder, groundTier, setGroundTier } from '../../../render3d/ground-depth';
import { skipTrench } from '../../../render3d/tunnels';
import { skipWater } from '../../../render3d/water';
import { toBufferGeometry } from '../../three-adapter';
import { seasonalGround } from '../../season';
import type { LayerTile, LayerViewContext, LayerViewModule, StyleRole } from '../types';

/**
 * Tiled region, phase D: the ground layers' views (build.ts makes their tiles). Each mesh is drawn
 * with the material, ground tier, draw order, drawn-style role and shadow flags scene.ts gives it:
 *
 * - the wide surroundings: `groundMaterial(true)` (the far green), transparent without depth
 *   writes, drawn last of the ground (`renderOrder` 3), `surroundings`;
 * - on terrain, the terrain's ground in its place: the same material, opaque and writing depth
 *   (scene.ts `updateTerrainBackdrop` without map tiles: its triangles never overlap), one pass,
 *   `surroundings`; and the rail's earthwork slopes in a plain copy of it, opaque, both sides,
 *   `rail` (scene.ts `paintEarthworks`);
 * - the place tints: vertex colours on the places' tier, `place`, hidden as the app's are by
 *   default;
 * - the walk: the palette's walk colours at `flatOrder.walk` and `walkSteps`, `walk`;
 * - the lots on the lots' tier, the strips at `flatOrder.strip`, `lot`; their paint in the stall
 *   colour at `stallPaint` and `stripPaint` (no role: the drawn styles take it by colour);
 * - the model city's pitch markings (pitches.ts): mown stripes in vertex colours and white lines,
 *   pulled forward, `marking`.
 *
 * None casts a shadow; all take one (scene.ts `addMesh` with `shadow` false; pitches.ts). Place
 * tints and lots skip an open trench (scene.ts `skipTrench`: a no-op unless the trench's footprint
 * marks the stencil).
 */

export interface Look {
  material: Material;
  order: number;
  role?: StyleRole;
}

/** A tile's mesh for `plain`, placed at the tile's corner, its bounds from the tile's box and its
 * arrays let go once uploaded (as view3d.ts does for the 3D tiles). */
export function meshOf(tile: LayerTile, name: string, look: Look): Mesh | null {
  const plain = tile.meshes[name];
  if (!plain) return null;
  const geometry = toBufferGeometry(plain);
  if (tile.box) {
    const { min, max } = tile.box;
    geometry.boundingBox = new Box3(
      new Vector3(min[0] - tile.origin.x, min[1], min[2] - tile.origin.z),
      new Vector3(max[0] - tile.origin.x, max[1], max[2] - tile.origin.z),
    );
    geometry.boundingSphere = geometry.boundingBox.getBoundingSphere(new Sphere());
  } else {
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
  }
  for (const attribute of [...Object.values(geometry.attributes), geometry.index!])
    (attribute as BufferAttribute).onUpload(function (this: { array: unknown }) {
      this.array = null;
    });
  const mesh = new Mesh(geometry, look.material);
  mesh.name = name;
  mesh.position.set(tile.origin.x, 0, tile.origin.z);
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  mesh.renderOrder = look.order;
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  mesh.raycast = () => {};
  if (look.role) mesh.userData.styleRole = look.role;
  return mesh;
}

function objectsOf(tile: LayerTile, looks: Record<string, Look>): Object3D[] {
  const out: Object3D[] = [];
  for (const [name, look] of Object.entries(looks)) {
    const mesh = meshOf(tile, name, look);
    if (mesh) out.push(mesh);
  }
  return out;
}

/** The rail's earthwork slopes (scene.ts `paintEarthworks`): opaque, both sides, in the rail. */
export function earthworksLook(): Look {
  const material = groundMaterial();
  material.transparent = false;
  material.depthWrite = true;
  material.side = DoubleSide;
  return { material, order: 0, role: 'rail' };
}

const lambert = (color: number) => new MeshLambertMaterial({ color, side: DoubleSide });

function groundView(): LayerViewModule {
  return {
    name: 'ground',
    grid: 'ground',
    create() {
      // scene.ts `addSurroundings`: one ordered mesh that cannot write depth against itself,
      // transparent for its draw order.
      // TASK-580: the ground's greens in the season.
      const surroundings = seasonalGround(groundMaterial(true));
      surroundings.depthWrite = false;
      surroundings.transparent = true;
      // scene.ts applyWater: it skips the footprints that mark the ground (water, cuttings).
      skipWater(surroundings);
      // On terrain (scene.ts, after the walk signals, and `updateTerrainBackdrop`).
      const terrain = seasonalGround(groundMaterial(true));
      terrain.transparent = false;
      terrain.depthWrite = true;
      terrain.forceSinglePass = true;
      skipWater(terrain);
      const earthworks = earthworksLook();
      const looks: Record<string, Look> = {
        surroundings: { material: surroundings, order: 3, role: 'surroundings' },
        terrain: { material: terrain, order: 3, role: 'surroundings' },
        earthworks,
      };
      return {
        objects: (tile) => objectsOf(tile, looks),
        dispose() {
          surroundings.dispose();
          terrain.dispose();
          earthworks.material.dispose();
        },
      };
    },
  };
}

/** Whether the place tints show: the app's 3D view hides them by default (render/types.ts layers
 * `places: false`, scene.ts `setPlaces`). */
export const PLACES_SHOWN = false;

function placesView(): LayerViewModule {
  return {
    name: 'places',
    grid: 'ground',
    create() {
      // scene.ts `addGround`: the place tints.
      const places = lambert(0xffffff);
      places.vertexColors = true;
      setGroundTier(places, groundTier.places);
      skipTrench(places);
      places.visible = PLACES_SHOWN;
      const looks: Record<string, Look> = {
        places: { material: places, order: 0, role: 'place' },
      };
      return {
        objects: (tile) => objectsOf(tile, looks),
        dispose: () => places.dispose(),
      };
    },
  };
}

function nearGroundView(): LayerViewModule {
  return {
    name: 'ground-near',
    grid: 'near',
    create(ctx: LayerViewContext) {
      const palette = ctx.look.palette;
      const lots = lambert(palette.context.parking);
      setGroundTier(lots, groundTier.lots);
      skipTrench(lots);
      // pitches.ts: flat, both sides, pulled toward the camera over the green.
      const pitch = (vertexColors: boolean) =>
        new MeshLambertMaterial({
          color: 0xffffff,
          vertexColors,
          side: DoubleSide,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
        });
      const looks: Record<string, Look> = {
        sidewalks: {
          material: lambert(palette.walk.sidewalk),
          order: flatOrder.walk,
          role: 'walk',
        },
        footways: { material: lambert(palette.walk.footway), order: flatOrder.walk, role: 'walk' },
        steps: { material: lambert(palette.walk.steps), order: flatOrder.walkSteps, role: 'walk' },
        lots: { material: lots, order: 0, role: 'lot' },
        stalls: { material: lambert(style.stall), order: flatOrder.stallPaint },
        strips: { material: lambert(style.context.parking), order: flatOrder.strip, role: 'lot' },
        stripPaint: { material: lambert(style.stall), order: flatOrder.stripPaint },
        pitchStripes: { material: pitch(true), order: 0, role: 'marking' },
        pitchLines: { material: pitch(false), order: 0, role: 'marking' },
      };
      return {
        objects: (tile) => objectsOf(tile, looks),
        dispose() {
          for (const look of Object.values(looks)) look.material.dispose();
        },
      };
    },
  };
}

/** Tiled region, phase D: the ground layers' views (the tiled 3D view draws them). */
// The place tints only when shown: hidden, their tiles (as large as the ground's on terrain) would
// be loaded for nothing.
export const views: LayerViewModule[] = [
  groundView(),
  ...(PLACES_SHOWN ? [placesView()] : []),
  nearGroundView(),
];
