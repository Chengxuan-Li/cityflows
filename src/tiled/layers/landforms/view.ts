import { Color, Group, Mesh, SRGBColorSpace, type Object3D } from 'three';
import { groundTier, setGroundTier } from '../../../render3d/ground-depth';
import { rockMaterial, rockShapes } from '../../../render3d/landforms';
import { toBufferGeometry } from '../../three-adapter';
import { levelled, shared } from '../levels';
import type { LayerTile, LayerViewModule } from '../types';
import { LANDFORMS } from './tile';

/**
 * Tiled region, step 3: the `landforms` layer drawn (build.ts makes its tiles), as the app's
 * (landforms.ts): the cliff faces and scree in the rock's materials (the scree a layer of the
 * context ground), the boulders instances of the three rock shapes, one geometry each for every
 * tile, shaded from the look's rock colour. Street furniture in the drawn styles, as the app's.
 */

export const landformsView: LayerViewModule = {
  name: LANDFORMS,
  grid: 'ground',
  create(ctx) {
    const shapes = rockShapes().map(shared);
    const faces = rockMaterial({ vertexColors: true });
    const scree = rockMaterial({ vertexColors: true }, true);
    setGroundTier(scree, groundTier.context);
    const rock = rockMaterial({ color: 0xffffff });
    const srgb = new Color(ctx.look.palette.context.ground.rock!).getRGB(
      new Color(),
      SRGBColorSpace,
    );
    const colour = new Color();
    return {
      objects(tile: LayerTile) {
        const { origin } = tile;
        const root = new Group();
        root.name = 'landforms';
        root.userData.styleRole = 'furniture';
        for (const [name, material] of [
          ['faces', faces],
          ['scree', scree],
        ] as const) {
          const plain = tile.meshes[name];
          if (!plain) continue;
          const mesh = new Mesh(toBufferGeometry(plain), material);
          mesh.name = name === 'faces' ? 'cliff faces' : 'scree';
          mesh.position.set(origin.x, 0, origin.z);
          mesh.castShadow = name === 'faces';
          mesh.receiveShadow = true;
          mesh.raycast = () => {};
          root.add(mesh);
        }
        shapes.forEach((shape, v) => {
          const set = tile.instances[`rock${v}`];
          if (!set?.matrix || !set.tone) return;
          const tone = set.tone.array;
          const boulders = levelled(
            [{ geometry: shape, untilM: Infinity }],
            set.matrix.array,
            origin,
            rock,
            'boulders',
            (mesh, i, k) =>
              mesh.setColorAt(
                k,
                colour.setRGB(
                  srgb.r * tone[i]!,
                  srgb.g * tone[i]!,
                  srgb.b * tone[i]!,
                  SRGBColorSpace,
                ),
              ),
          );
          for (const mesh of boulders.meshes) {
            mesh.castShadow = mesh.receiveShadow = true;
            root.add(mesh);
          }
        });
        return [root as Object3D];
      },
      dispose() {
        for (const s of shapes) s.dispose();
        for (const m of [faces, scree, rock]) m.dispose();
      },
    };
  },
};

/** Tiled region, step 3: the landforms layer's views (the tiled 3D view draws them). */
export const views: LayerViewModule[] = [landformsView];
