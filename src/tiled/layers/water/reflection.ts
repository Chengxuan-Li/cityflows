import {
  Matrix4,
  Vector3,
  type Camera,
  type Material,
  type Mesh,
  type Object3D,
  type PerspectiveCamera,
  type Scene,
  type WebGLRenderer,
} from 'three';
import { reflect, styleReflectionLayer, WaterReflection } from '../../../render3d/reflection';
import { nearestLevel, type WaterLevel } from '../../../render3d/water';
import type { LayerFrame, LayerViewContext } from '../types';
import type { LevelBox } from './tile';

/**
 * Tiled region, phase D (water): the app's reflective water's reflection (reflection.ts
 * `WaterReflection`, scene.ts `updateWater` and `drawScene`'s `reflectWater`) in the tiled view,
 * without a hook in its frame: the reflection is drawn when a water surface first draws in a
 * frame (its `onBeforeRender`, as three's own `Reflector` draws its mirror), from the camera that
 * draws it, into the app's target, before the surface reads it. The plane is the level of the
 * water body nearest the orbit target, the crop the water shown's (the near tiles', else the far
 * ones'). In a drawn style the scene's meshes wear their variants while it draws, so the
 * reflection draws in them; it is lit and covered as `StylePass.reflected` draws it (the style's
 * camera and sun for the mirrored view, coverage in alpha, the style's reflection layer), its
 * uniforms read from the surface's compiled variant. The reflected picture is drawn again only
 * when the view, the plane or what is shown changes (`WaterReflection.update`'s key).
 */

export interface WaterReflector {
  /** `surface` draws the reflection when it first draws in a frame. */
  watch(surface: Mesh): void;
  /** Once a frame: the orbit target and the levels of the water shown. */
  frame(frame: LayerFrame, levels: readonly LevelBox[]): void;
  /** Reflections drawn (for the page's tests). */
  draws(): number;
  dispose(): void;
}

/** Puts a water tile's banks, wet line and piers' feet in the reflection (scene.ts `reflect`). */
export function reflectedRoles(roots: readonly Object3D[]) {
  for (const root of roots) {
    const role = root.userData.styleRole as string | undefined;
    if (role === 'surroundings' || role === 'deck' || root.name === 'water contact line')
      reflect(root);
  }
}

type Uniform<T> = { value: T };

export function createReflection(ctx: LayerViewContext): WaterReflector {
  const reflection = new WaterReflection();
  let levels: WaterLevel[] = [];
  let plane = 0;
  let tick = 0,
    drawnTick = -1,
    drawing = false,
    shownKey = '';
  const target = new Vector3();
  const identity = new Matrix4();

  function draw(
    renderer: WebGLRenderer,
    scene: Scene,
    camera: Camera,
    material: Material,
    surface: Mesh,
  ) {
    if (drawing || drawnTick === tick || !levels.length) return;
    if (!(camera as PerspectiveCamera).isPerspectiveCamera) return;
    drawnTick = tick;
    drawing = true;
    try {
      // A drawn style's variant of the surface: the style pass's shared uniforms.
      const style =
        material !== surface.userData.waterSource
          ? (renderer.properties.get(material) as { uniforms?: Record<string, Uniform<unknown>> })
              .uniforms
          : undefined;
      const coverage = style?.styleCoverage as Uniform<number> | undefined;
      const styleCamera = style?.styleCamera as Uniform<Matrix4> | undefined;
      const sunView = style?.styleSunView as Uniform<Vector3> | undefined;
      reflection.update(
        renderer,
        scene,
        camera as PerspectiveCamera,
        plane,
        coverage ? `${shownKey}:drawn` : shownKey,
        levels,
        (mirrored) => {
          if (!coverage || !styleCamera || !sunView) {
            renderer.render(scene, mirrored);
            return;
          }
          // StylePass.reflected: lit for the mirrored view, coverage in alpha.
          const view = styleCamera.value,
            sun = sunView.value.clone();
          styleCamera.value = mirrored.matrixWorld;
          sunView.value.copy(ctx.look.sunDirection).transformDirection(mirrored.matrixWorldInverse);
          coverage.value = 1;
          mirrored.layers.enable(styleReflectionLayer);
          try {
            renderer.render(scene, mirrored);
          } finally {
            mirrored.layers.disable(styleReflectionLayer);
            styleCamera.value = view ?? identity;
            sunView.value.copy(sun);
            coverage.value = 0;
          }
        },
      );
    } finally {
      drawing = false;
    }
  }

  return {
    watch(surface) {
      surface.userData.waterSource = surface.material;
      surface.onBeforeRender = (renderer, scene, camera, _geometry, material) =>
        draw(renderer, scene, camera, material, surface);
    },
    frame(frame, shown) {
      tick++;
      target.copy(frame.target);
      levels = shown.map(([minX, minY, maxX, maxY, y]) => ({
        minX,
        minY,
        maxX,
        maxY,
        y,
        ring: [],
      }));
      plane = levels.length ? nearestLevel(levels, target.x, target.z) : 0;
      // What is shown: the reflected picture is drawn again when the scene's tiles change.
      let n = 0;
      for (const child of ctx.scene.children) if (child.visible) n++;
      shownKey = `${ctx.scene.children.length},${n}`;
      if (!levels.length) reflection.off();
    },
    draws: () => reflection.draws,
    dispose() {
      reflection.dispose();
    },
  };
}
