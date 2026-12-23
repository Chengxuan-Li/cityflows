import {
  DirectionalLight,
  Fog,
  Group,
  HemisphereLight,
  LineBasicMaterial,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  PCFShadowMap,
  PlaneGeometry,
  Vector3,
  type Color,
  type Object3D,
  type PerspectiveCamera,
  type Scene,
  type Texture,
  type WebGLRenderer,
} from 'three';
import {
  defaultVisual,
  firstVisual,
  sceneLight,
  type SceneLight,
  type VisualSettings,
} from '../render/lighting';
import { mapPalettes } from '../render/style';
import { opaqueOrder } from '../render3d/draw-order';
import { hazeFog, setSky, SkyDome, toneMappings, type EffectsFrame } from '../render3d/effects';
import { groundTier, setGroundTier } from '../render3d/ground-depth';
import { reflect } from '../render3d/reflection';
import { looks } from '../render3d/style-looks';
import { skipWater } from '../render3d/water';
import { StylePass, type StyleParts } from '../render3d/style-pass';
import { weatherLight, weatherOf } from '../render3d/weather';
import type { StyleRole, TiledLook } from './layers/types';

/**
 * Tiled region, phase D: the tiled 3D view's look, as the app's 3D view (render3d/scene.ts) draws
 * a clear day in the Model style (`firstVisual`: the style a new viewer starts in, with its look
 * `styleLooks.model`): the Day preset's sun and sky at that look's warmth and levels, the clear
 * colour and the sky's CIE pattern (`setSky`), the sun's shadow map (PCF, 2048, fitted to the
 * orbit target each frame as scene.ts does, then tighter by the pass), and the Model style's drawn
 * pass (style-pass.ts `StylePass`): each Lambert material's variant by the part it draws as
 * (`userData.styleRole` of a layer's roots, or the role the view gives its own meshes), its sky,
 * haze, outlines, contact shadows, ambient occlusion, the filmic grade and the tilt-shift. Also
 * the base ground: the plain that reaches the horizon (scene.ts `PLAIN_M`), drawn as the style's
 * ground. With `style: 'standard'` it draws as the app's Standard with its effects (the default
 * settings: the sky dome and the haze, the highlights tone curve) instead.
 */

/** scene.ts: a place on a plain: one flat ground 400 km across, in cells of 6.25 km. */
const PLAIN_M = 400_000;
const PLAIN_CELLS = 64;

/** scene.ts `tintUnlit`: unlit surfaces take the light a flat surface receives. */
function tintUnlit(root: Object3D, [r, g, b]: readonly [number, number, number]) {
  root.traverse((object) => {
    const material = (object as Partial<Mesh>).material;
    if (!material) return;
    for (const m of [material].flat())
      if ((m instanceof MeshBasicMaterial || m instanceof LineBasicMaterial) && !m.userData.lit) {
        const base = (m.userData.baseColor ??= m.color.clone()) as Color;
        m.color.setRGB(base.r * r, base.g * g, base.b * b);
      }
  });
}

export type LookStyle = 'model' | 'standard';

export function createLook(
  renderer: WebGLRenderer,
  scene: Scene,
  camera: PerspectiveCamera,
  style: LookStyle = 'model',
) {
  const palette = mapPalettes.light;
  const visual: VisualSettings =
    style === 'model' ? firstVisual : { ...defaultVisual, style: 'standard' };
  const weather = weatherOf[visual.weather];
  const light: SceneLight = weatherLight(sceneLight(visual, 0, palette.background), weather);

  // The renderer as the scene sets it (constructor, applyQuality).
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.setOpaqueSort(opaqueOrder);
  renderer.toneMapping = toneMappings[visual.toneMapping];
  renderer.setClearColor(light.background);

  // The lights (scene.ts constructor, applyLight).
  const sun = new DirectionalLight(light.sunColor, light.sunIntensity);
  const sky = new HemisphereLight(light.sky, light.ground, light.skyIntensity);
  sun.castShadow = light.shadows && visual.shadows && light.sunIntensity > 0;
  sun.shadow.mapSize.set(visual.shadowResolution, visual.shadowResolution);
  sun.shadow.bias = -0.00008;
  sun.shadow.normalBias = 0.05;
  sun.shadow.radius = visual.shadowSoft ? 3 * visual.shadowSoftness : 1;
  scene.add(sky, sun, sun.target);
  // TASK-512: the reflected scene is lit as the scene is.
  reflect(sky, sun);
  setSky(light, weather);

  // The drawn styles' pass, with the visual settings' effects (scene.ts setVisual).
  const styles = new StylePass(renderer, camera);
  styles.occlusion = visual.ambientOcclusion;
  styles.occlusionStrength = visual.occlusionStrength;
  styles.setBuildingColour(visual.buildingSaturation, visual.buildingHue);
  styles.bloom = visual.bloom;
  styles.sky = visual.sky;
  styles.haze = visual.haze;
  styles.shadowRadius = visual.shadowSoft ? 3 * visual.shadowSoftness : 1;
  styles.fog = {
    visibilityM: weather.visibilityM * visual.fogDistance,
    heightM: visual.fogHeight,
    cover: weather.clouds?.cover ?? 0,
    wet: !!weather.precipitation,
  };

  // Standard's sky dome and haze (scene.ts standardHaze), drawn only in Standard.
  const skyDome = new SkyDome();
  skyDome.dome = visual.sky;
  skyDome.mesh.visible = style === 'standard' && (visual.sky || visual.toneMapping !== 'off');
  scene.add(skyDome.mesh);

  // Each part's role in the drawn style (scene.ts styleParts): the view's meshes and the layers'
  // roots, added as they are made and dropped as they leave.
  const roots = new Map<Object3D, StyleRole>();
  const parts: StyleParts = { roots };

  // The base ground (scene.ts: `plain` surroundings, no terrain).
  const groundMaterial = new MeshLambertMaterial({ color: palette.background });
  setGroundTier(groundMaterial, groundTier.base);
  // scene.ts applyWater: the plain skips the footprints that mark the ground (the water's, the
  // rail cuttings' and trenches', the bank paths' cuts), before the style's variants are made.
  skipWater(groundMaterial);
  const ground = new Mesh(
    new PlaneGeometry(PLAIN_M, PLAIN_M, PLAIN_CELLS, PLAIN_CELLS),
    groundMaterial,
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(0, -0.04, 0);
  ground.renderOrder = 2;
  ground.receiveShadow = true;
  ground.name = 'ground';
  ground.raycast = () => {};
  scene.add(ground);
  roots.set(ground, 'ground');

  /** What draws over the finished frame, sharp (the labels; style-pass.ts `withOverlay`). */
  const overlay = new Group();
  overlay.name = 'overlay';
  scene.add(overlay);

  if (style === 'model') void styles.select('model', scene, parts);

  const state: TiledLook = {
    style,
    palette,
    sunDirection: new Vector3(...light.sun).normalize(),
  };
  const look = style === 'model' ? looks.model : undefined;
  let focus = 1;
  const effects: EffectsFrame = { blurStrength: 1, focus: 1, toneMapped: true };
  const shadowRange = { near: 0.9, medium: 2, far: 4 }[visual.shadowRange];

  return {
    state,
    /** The light the frame is drawn in. */
    light,
    sun,
    /** What draws over the finished frame. */
    overlay,
    /** The drawn styles' pass (for the page's tests). */
    styles,
    /** The style the frame is drawn in now (a drawn style shows once its programs are ready). */
    drawn: () => (style === 'model' ? styles.style : 'standard'),
    /** `object` joins the scene as `role` in the drawn style (or by its `userData.styleRole`). */
    tag(object: Object3D, role?: StyleRole) {
      const r = role ?? (object.userData.styleRole as StyleRole | undefined);
      if (r) roots.set(object, r);
      tintUnlit(object, light.ambient);
    },
    untag(object: Object3D) {
      roots.delete(object);
    },
    /** The part `object` draws as: its nearest tagged ancestor's (or its own). */
    roleOf(object: Object3D): StyleRole | undefined {
      for (let o: Object3D | null = object; o; o = o.parent) {
        const role = roots.get(o);
        if (role) return role;
      }
      return undefined;
    },
    /** Compiles `objects`' programs in the drawn style before they join (scene.ts: `prepare`, so
     * the first frame that draws them does not wait on them). Tag them first. */
    prepare(objects: readonly Object3D[]): Promise<unknown> {
      if (!objects.length) return Promise.resolve();
      return Promise.all(
        objects.map((o) =>
          styles.prepare(o, scene, style === 'model' ? 'model' : 'standard', parts),
        ),
      );
    },
    /** Whether the base ground (the plain to the horizon) is drawn: a flat place's ground, which
     * a place with terrain does not have (scene.ts draws only its terrain's ground). */
    setPlain(visible: boolean) {
      ground.visible = visible;
    },
    /** What the drawn style marches for the plumes after the scene (plumes.ts), or none. */
    setPlumes(draw: StylePass['plumes']) {
      styles.plumes = draw;
    },
    /** The model city's built density (built-density.ts), or none. */
    setDensity(texture: Texture | null, rect: [number, number, number, number]) {
      styles.setDensity(texture, rect);
    },
    /** Before drawing: the camera's target on the ground and its distance to it. */
    frame(_camera: PerspectiveCamera, target: Vector3, distance: number) {
      focus = distance;
      // scene.ts render: the shadow map fitted to the camera's ground target, the sun along the
      // preset's direction, a world-space texel of normal bias.
      const extent = Math.max(40, distance * shadowRange);
      sun.shadow.normalBias = Math.max(0.05, (2 * extent) / sun.shadow.mapSize.x);
      sun.target.position.copy(target);
      const [dx, dy, dz] = light.sun,
        reach = extent * Math.hypot(1, 1.5, 1);
      sun.position.set(target.x + dx * reach, target.y + dy * reach, target.z + dz * reach);
      const shadow = sun.shadow.camera;
      shadow.left = shadow.bottom = -extent;
      shadow.right = shadow.top = extent;
      shadow.far = extent * 5;
      shadow.updateProjectionMatrix();
      // Standard's haze starts at the orbit target (scene.ts standardHaze).
      if (style === 'standard' && visual.haze)
        scene.fog = hazeFog(scene.fog as Fog | null, distance, weather, true);
    },
    render(camera: PerspectiveCamera) {
      if (!look || styles.style !== 'model') {
        renderer.render(scene, camera);
        return;
      }
      // scene.ts drawScene: the model city keeps a mild tilt-shift with the tone curve on, and
      // draws the overlay over the blurred frame.
      const blur = !!look.frame.tiltShift && visual.toneMapping !== 'off';
      effects.blurStrength = visual.focalBlur ? visual.blurStrength : look.frame.tiltShift!;
      effects.focus = focus;
      effects.toneMapped = !!look.frame.effects;
      styles.draw(scene, light, sun, parts, blur ? { effects, overlay } : undefined);
    },
    dispose() {
      ground.geometry.dispose();
      groundMaterial.dispose();
      skyDome.dispose();
      styles.dispose();
    },
  };
}
export type Look = ReturnType<typeof createLook>;
