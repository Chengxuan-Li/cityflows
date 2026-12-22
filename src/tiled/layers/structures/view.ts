import {
  BufferGeometry,
  Float32BufferAttribute,
  Group,
  LineBasicMaterial,
  LineSegments,
  MeshLambertMaterial,
  Vector3,
} from 'three';
import {
  colours,
  farShapeGeometry,
  shapeGeometry,
  type ShapeName,
} from '../../../render3d/structure-shapes';
import { levelled, LiveTiles, shared, type Levelled } from '../levels';
import type { LayerTile, LayerViewModule } from '../types';
import { STRUCTURES, type StructuresExtra } from './tile';

/**
 * Tiled region, step 3: the `structures` layer drawn (build.ts makes its tiles). One geometry a
 * shape for every tile, near (structure-shapes.ts `shapeGeometry`, the app's) within `farM` of the
 * camera and far (`farShapeGeometry`) beyond; one vertex-coloured Lambert material, as the app's
 * structures. The guys and braces as the app's 1 px lines. Street furniture in the drawn styles.
 */

/** Beyond this distance from the camera a structure draws its far shape (m). */
export const farM = 1500;

interface StructuresTileState {
  root: Group;
  sets: Levelled[];
}

export const structuresView: LayerViewModule = {
  name: STRUCTURES,
  grid: 'ground',
  create(ctx) {
    const shapes = new Map<ShapeName, { near: BufferGeometry; far: BufferGeometry }>();
    const material = new MeshLambertMaterial({ vertexColors: true });
    const guyMaterial = new LineBasicMaterial({ color: colours.guy });
    const braceMaterial = new LineBasicMaterial({ vertexColors: true });
    const live = new LiveTiles<StructuresTileState>();
    const camera = new Vector3();
    return {
      objects(tile: LayerTile) {
        const { origin } = tile;
        const extra = tile.extra as StructuresExtra;
        const root = new Group();
        root.name = 'structures';
        root.userData.styleRole = 'furniture';
        const sets: Levelled[] = [];
        for (const shape of Object.keys(extra.shapes) as ShapeName[]) {
          const matrix = tile.instances[shape]?.matrix;
          if (!matrix) continue;
          let s = shapes.get(shape);
          if (!s) {
            const near = shared(shapeGeometry(shape));
            const far = shared(farShapeGeometry(shape));
            shapes.set(shape, (s = { near, far }));
          }
          const set = levelled(
            [
              { geometry: s.near, untilM: farM },
              { geometry: s.far, untilM: Infinity },
            ],
            matrix.array,
            origin,
            material,
            `structures ${shape}`,
          );
          for (const mesh of set.meshes) {
            mesh.castShadow = mesh.receiveShadow = true;
            root.add(mesh);
          }
          sets.push(set);
        }
        for (const name of ['guys', 'braces'] as const) {
          const set = tile.instances[name];
          if (!set?.p) continue;
          const geometry = new BufferGeometry().setAttribute(
            'position',
            new Float32BufferAttribute(set.p.array as Float32Array, 3),
          );
          if (set.c)
            geometry.setAttribute(
              'color',
              new Float32BufferAttribute(set.c.array as Float32Array, 3),
            );
          const lines = new LineSegments(geometry, name === 'guys' ? guyMaterial : braceMaterial);
          lines.name = `structures ${name}`;
          lines.position.set(origin.x, 0, origin.z);
          lines.raycast = () => {};
          root.add(lines);
        }
        live.add({ root, sets });
        return [root];
      },
      frame() {
        camera.copy(ctx.camera.position);
        for (const tile of live.shown()) for (const set of tile.sets) set.place(camera);
      },
      dispose() {
        for (const s of shapes.values()) {
          s.near.dispose();
          s.far.dispose();
        }
        material.dispose();
        guyMaterial.dispose();
        braceMaterial.dispose();
      },
    };
  },
};

/** Tiled region, step 3: the structures layer's views (the tiled 3D view draws them). */
export const views: LayerViewModule[] = [structuresView];
