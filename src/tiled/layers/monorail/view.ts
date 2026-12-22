import { DoubleSide, MeshLambertMaterial, type Object3D } from 'three';
import { guideway } from '../../../render3d/monorail';
import { tileMesh } from '../tile-mesh';
import type { LayerViewModule } from '../types';
import { MONORAIL, MONORAIL_MESHES } from './tile';

/**
 * Tiled region, step 3: the monorail layer drawn (build.ts makes its tiles): each mesh in its
 * colour as `buildMonorail`'s (Lambert, both sides), casting and taking shadows, a deck in the
 * drawn styles (scene.ts `styleParts`).
 */
export const monorailView: LayerViewModule = {
  name: MONORAIL,
  grid: 'near',
  create() {
    const colours = {
      concrete: guideway.colours.concrete,
      guide: guideway.colours.guide,
      supports: guideway.colours.pier,
    };
    const materials = MONORAIL_MESHES.map(
      (name) =>
        [name, new MeshLambertMaterial({ color: colours[name], side: DoubleSide })] as const,
    );
    return {
      objects(tile) {
        const out: Object3D[] = [];
        for (const [name, material] of materials) {
          const mesh = tileMesh(tile, name, material, 'deck', { cast: true, receive: true });
          if (mesh) out.push(mesh);
        }
        return out;
      },
      dispose() {
        for (const [, material] of materials) material.dispose();
      },
    };
  },
};

/** Tiled region, step 3: the monorail layer's view. */
export const views: LayerViewModule[] = [monorailView];
