import {
  Color,
  DoubleSide,
  MeshLambertMaterial,
  ShaderMaterial,
  type Material,
  type Object3D,
} from 'three';
import { reflect } from '../../../render3d/reflection';
import { DEEP, seeFragment, seeVertex, worksSize } from '../../../render3d/waterworks';
import { tileMesh } from '../tile-mesh';
import type { LayerViewModule, StyleRole } from '../types';
import { WATERWORKS, WORKS_MESHES, type WorksMesh } from './tile';

/**
 * Tiled region, step 3: the waterworks layer drawn (build.ts makes its tiles), each mesh in the
 * material, draw order, shadows and drawn-style part `buildWaterworks` and scene.ts give it: the
 * concrete and the crests as decks, the gates as furniture, the foam as marking (scene.ts
 * `styleParts`); the submerged parts in the see-through shader, the tints blended over the water.
 * All are reflected in the water, as the app's water body and its children are.
 */

interface Look {
  material: Material;
  role: StyleRole;
  order: number;
  cast: boolean;
  receive: boolean;
}

export const waterworksView: LayerViewModule = {
  name: WATERWORKS,
  grid: 'near',
  create() {
    const lambert = (more: ConstructorParameters<typeof MeshLambertMaterial>[0] = {}) =>
      new MeshLambertMaterial({ vertexColors: true, ...more });
    const looks: Record<WorksMesh, Look> = {
      concrete: {
        material: lambert({ side: DoubleSide }),
        role: 'deck',
        order: 0,
        cast: true,
        receive: true,
      },
      crests: { material: lambert(), role: 'deck', order: 0, cast: false, receive: true },
      gates: {
        material: lambert({ side: DoubleSide }),
        role: 'furniture',
        order: 0,
        cast: true,
        receive: true,
      },
      submerged: {
        material: new ShaderMaterial({
          vertexShader: seeVertex,
          fragmentShader: seeFragment,
          uniforms: {
            deep: { value: new Color(DEEP) },
            seeM: { value: worksSize.SEE_M },
            strength: { value: 0.85 },
          },
          vertexColors: true,
          transparent: true,
          depthWrite: false,
        }),
        role: 'deck',
        order: 3,
        cast: false,
        receive: false,
      },
      foam: {
        material: lambert({ alphaHash: true }),
        role: 'marking',
        order: 0,
        cast: false,
        receive: true,
      },
      tint: {
        material: lambert({
          transparent: true,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -1,
        }),
        role: 'deck',
        order: 2,
        cast: false,
        receive: false,
      },
    };
    return {
      objects(tile) {
        const out: Object3D[] = [];
        for (const [name, look] of Object.entries(looks) as [WorksMesh, Look][]) {
          const mesh = tileMesh(tile, name, look.material, look.role, {
            cast: look.cast,
            receive: look.receive,
          });
          if (!mesh) continue;
          mesh.name = WORKS_MESHES[name];
          mesh.renderOrder = look.order;
          reflect(mesh);
          out.push(mesh);
        }
        return out;
      },
      dispose() {
        for (const look of Object.values(looks)) look.material.dispose();
      },
    };
  },
};

/** Tiled region, step 3: the waterworks layer's view. */
export const views: LayerViewModule[] = [waterworksView];
