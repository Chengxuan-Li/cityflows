import {
  DirectionalLight,
  Fog,
  HemisphereLight,
  Mesh,
  MeshLambertMaterial,
  PlaneGeometry,
  Vector3,
  type PerspectiveCamera,
  type Scene,
  type WebGLRenderer,
} from 'three';
import { mapPalettes } from '../render/style';
import { groundTier, setGroundTier } from '../render3d/ground-depth';
import type { TiledLook } from './layers/types';

/**
 * Tiled region: the tiled 3D view's look, its light, ground, sky and haze, and how a frame is
 * drawn. Phase C2's: the app's daytime light (scene.ts: more sky, less sun) without shadows, a
 * flat ground at -40 mm in the map's background colour (the region has no terrain), a plain fog
 * hiding where the far tiles end. Phase D makes it the Model style's (style-looks.ts).
 */

const SKY = 0xdde6ee;

export function createLook(renderer: WebGLRenderer, scene: Scene) {
  const palette = mapPalettes.light;
  renderer.setClearColor(SKY);
  scene.fog = new Fog(SKY, 6000, 14000);
  const sun = new DirectionalLight(0xffffff, 0.95);
  sun.position.set(-0.45, 1, 0.35);
  scene.add(new HemisphereLight(0xffffff, 0xd9dad6, 2), sun);
  const groundMaterial = new MeshLambertMaterial({ color: palette.background });
  setGroundTier(groundMaterial, groundTier.base);
  const ground = new Mesh(new PlaneGeometry(80_000, 80_000).rotateX(-Math.PI / 2), groundMaterial);
  ground.position.y = -0.04;
  scene.add(ground);
  const state: TiledLook = {
    style: 'standard',
    palette,
    sunDirection: sun.position.clone().normalize(),
  };
  return {
    state,
    /** Before drawing: the camera's target on the ground and its distance to it. */
    frame(_camera: PerspectiveCamera, _target: Vector3, distance: number) {
      const fog = scene.fog as Fog;
      fog.near = distance + 6000;
      fog.far = distance + 14_000;
    },
    render(camera: PerspectiveCamera) {
      renderer.render(scene, camera);
    },
    dispose() {
      ground.geometry.dispose();
      groundMaterial.dispose();
    },
  };
}
export type Look = ReturnType<typeof createLook>;
