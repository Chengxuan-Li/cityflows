import {
  Box3,
  BufferAttribute,
  Color,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshLambertMaterial,
  SRGBColorSpace,
  Sphere,
  Vector3,
  type Object3D,
} from 'three';
import { buildingMaterial } from '../../../render3d/context';
import { toBufferGeometry } from '../../three-adapter';
import type { LayerTile, LayerViewModule, StyleRole } from '../types';
import { PROP_SETS, propGeometry } from './props';

/**
 * Tiled region, phase D: the roofs layer drawn (build.ts makes its tiles). The guessed roofs with
 * the buildings' material (context.ts `buildingMaterial`, as the near tiles' detailed buildings
 * and the app's guessed roofs, scene.ts `styleExtrasSteps`), drawn as buildings in the drawn
 * styles; the roof props as the app's instanced meshes in a plain white Lambert with each one's
 * colour ('other' in the drawn styles, as the app's, which no part claims). Both cast and take
 * shadows, as the app's do.
 */

const tag = (o: Object3D, role: StyleRole) => {
  o.userData.styleRole = role;
  return o;
};

export const roofsView: LayerViewModule = {
  name: 'roofs',
  grid: 'near',
  create(ctx) {
    // TASK-584: the near buildings' defines (view3d.ts compiles theirs with LIT_WINDOWS from the
    // start, TASK-577), so the roofs share their program, compiled at the start, rather than
    // compile a second copy of it (13 to 19 s under ANGLE's Direct3D 11 on the lab server) when
    // the first roofs arrive. The roofs' own window glow stays 0: they light no windows. TASK-727:
    // and their palette's (TASK-722, CF_PALETTE), with no entries: each roof vertex's index is 0,
    // its own colour (`objects`). Without it the roofs compiled that second copy again.
    const roofMaterial = buildingMaterial(ctx.look.palette.buildings.window, { value: null });
    roofMaterial.defines = { ...roofMaterial.defines, LIT_WINDOWS: '' };
    const propMaterial = new MeshLambertMaterial({ color: 0xffffff });
    const matrix = new Matrix4(),
      colour = new Color();
    return {
      objects(tile: LayerTile) {
        const out: Object3D[] = [];
        const { origin } = tile;
        const plain = tile.meshes.roofs;
        if (plain) {
          const geometry = toBufferGeometry(plain);
          // TASK-727: index 0 (its own colour) for the palette's read (an attribute a mesh lacks
          // reads what another program left there: building-palette.ts).
          geometry.setAttribute(
            'colourIndex',
            new BufferAttribute(new Uint8Array(geometry.getAttribute('position').count), 1),
          );
          if (tile.box) {
            geometry.boundingBox = new Box3(
              new Vector3(tile.box.min[0] - origin.x, tile.box.min[1], tile.box.min[2] - origin.z),
              new Vector3(tile.box.max[0] - origin.x, tile.box.max[1], tile.box.max[2] - origin.z),
            );
            geometry.boundingSphere = geometry.boundingBox.getBoundingSphere(new Sphere());
          }
          const mesh = new Mesh(geometry, roofMaterial);
          mesh.name = 'guessed-roofs';
          mesh.position.set(origin.x, 0, origin.z);
          mesh.castShadow = mesh.receiveShadow = true;
          mesh.matrixAutoUpdate = false;
          mesh.updateMatrix();
          mesh.raycast = () => {};
          out.push(tag(mesh, 'building'));
        }
        for (const set of PROP_SETS) {
          const instances = tile.instances[set];
          if (!instances?.matrix || !instances.colour) continue;
          const m = instances.matrix.array,
            c = instances.colour.array;
          const n = m.length / 12;
          if (!n) continue;
          const mesh = new InstancedMesh(propGeometry(set), propMaterial, n);
          for (let i = 0; i < n; i++) {
            const k = i * 12;
            matrix.set(
              m[k]!,
              m[k + 3]!,
              m[k + 6]!,
              m[k + 9]! + origin.x,
              m[k + 1]!,
              m[k + 4]!,
              m[k + 7]!,
              m[k + 10]!,
              m[k + 2]!,
              m[k + 5]!,
              m[k + 8]!,
              m[k + 11]! + origin.z,
              0,
              0,
              0,
              1,
            );
            mesh.setMatrixAt(i, matrix);
            colour.setRGB(
              c[i * 3]! / 255,
              c[i * 3 + 1]! / 255,
              c[i * 3 + 2]! / 255,
              SRGBColorSpace,
            );
            mesh.setColorAt(i, colour);
          }
          mesh.computeBoundingSphere();
          mesh.name = `roof-props ${set}`;
          mesh.castShadow = mesh.receiveShadow = true;
          mesh.raycast = () => {};
          out.push(tag(mesh, 'other'));
        }
        return out;
      },
      dispose() {
        roofMaterial.dispose();
        propMaterial.dispose();
      },
    };
  },
};

/** Tiled region, phase D: the roofs layers' views (the tiled 3D view draws them). */
export const views: LayerViewModule[] = [roofsView];
