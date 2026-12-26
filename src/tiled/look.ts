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
import type { LonLat } from '../geo/projection';
import {
  defaultVisual,
  drawnStyle,
  firstVisual,
  litBy,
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
import { createTiledClouds } from './clouds';
import type { StyleRole, TiledLook } from './layers/types';

/** The longest a tile waits for its programs to compile in the background before it joins, ms
 * (at 4 s the page in the app's interface still showed white for a few seconds of a fast zoom in). */
const PREPARE_MS = 2000;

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
 * settings: the sky dome and the haze, the highlights tone curve) instead. In the app's interface
 * (app.tsx) the viewer's Look settings replace these (`setVisual`): any style, the time of day,
 * the weather's light and air, the shadows and the effects; what the tiles were built with (the
 * trees, the lamps, the windows) stays as built.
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

/** The shadow map's reach round the target, times the camera's distance (scene.ts). */
const SHADOW_RANGE = { near: 0.9, medium: 2, far: 4 } as const;

export function createLook(
  renderer: WebGLRenderer,
  scene: Scene,
  camera: PerspectiveCamera,
  style: LookStyle = 'model',
) {
  const palette = mapPalettes.light;
  let visual: VisualSettings =
    style === 'model' ? firstVisual : { ...defaultVisual, style: 'standard' };
  let weather = weatherOf[visual.weather];
  /** The light the frame is drawn in (scene.ts litLight: All white by the clear Day). */
  const lightOf = (v: VisualSettings, timeS: number, origin?: LonLat) => {
    const lit = sceneLight(litBy(v), timeS, palette.background, origin);
    return v.allWhite ? lit : weatherLight(lit, weather);
  };
  let light: SceneLight = lightOf(visual, 0);
  let lightMinute = 0;
  let lightOrigin: LonLat | undefined;

  // The renderer as the scene sets it (constructor, applyQuality).
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.setOpaqueSort(opaqueOrder);

  // The lights (scene.ts constructor, applyLight).
  const sun = new DirectionalLight();
  const sky = new HemisphereLight();
  sun.shadow.bias = -0.00008;
  sun.shadow.normalBias = 0.05;
  scene.add(sky, sun, sun.target);
  // TASK-512: the reflected scene is lit as the scene is.
  reflect(sky, sun);

  // The drawn styles' pass, with the visual settings' effects (scene.ts setVisual).
  const styles = new StylePass(renderer, camera);
  // TASK-582: the clouds and their shadows, in the drawn style.
  const clouds = createTiledClouds(renderer, camera, styles);

  // Standard's sky dome and haze (scene.ts standardHaze), drawn only in Standard.
  const skyDome = new SkyDome();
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

  const state: TiledLook = {
    style: visual.style,
    palette,
    sunDirection: new Vector3(),
  };
  let focus = 1;
  const effects: EffectsFrame = { blurStrength: 1, focus: 1, toneMapped: true };

  /** The light's sources and the sky from `light` (scene.ts applyLight). */
  function applyLight() {
    sky.color.setHex(light.sky);
    sky.groundColor.setHex(light.ground);
    sky.intensity = light.skyIntensity;
    sun.color.setHex(light.sunColor);
    sun.intensity = light.sunIntensity;
    sun.castShadow = light.shadows && visual.shadows && light.sunIntensity > 0;
    renderer.setClearColor(light.background);
    setSky(light, weather);
    clouds.setWeather(visual, weather, light);
    state.sunDirection.set(...light.sun).normalize();
    tintUnlit(scene, light.ambient);
  }

  /** The settings' quality and effects (scene.ts setVisual, applyQuality). */
  function applyVisual() {
    const v = visual;
    const size = v.shadowResolution;
    if (sun.shadow.mapSize.x !== size) {
      sun.shadow.mapSize.set(size, size);
      sun.shadow.map?.dispose();
      sun.shadow.map = null;
    }
    sun.shadow.radius = styles.shadowRadius = v.shadowSoft ? 3 * v.shadowSoftness : 1;
    renderer.toneMapping = toneMappings[v.allWhite ? 'highlights' : v.toneMapping];
    styles.occlusion = v.ambientOcclusion;
    styles.occlusionStrength = v.occlusionStrength;
    styles.setBuildingColour(v.buildingSaturation, v.buildingHue);
    styles.bloom = v.bloom;
    styles.sky = v.sky;
    styles.haze = v.haze;
    styles.fog = {
      visibilityM: weather.visibilityM * v.fogDistance,
      heightM: v.fogHeight,
      cover: weather.clouds?.cover ?? 0,
      wet: !!weather.precipitation,
    };
    styles.setAllWhite(v.allWhite);
    skyDome.dome = v.sky;
    skyDome.mesh.visible = v.style === 'standard' && (v.sky || v.toneMapping !== 'off');
    if (v.style !== 'standard' || !v.haze) scene.fog = null;
    const drawn = drawnStyle(v);
    if (drawn !== styles.selected) void styles.select(drawn, scene, parts);
    state.style = v.style;
  }
  applyVisual();
  applyLight();

  return {
    state,
    /** The light the frame is drawn in. */
    get light() {
      return light;
    },
    sun,
    /** What draws over the finished frame. */
    overlay,
    /** The drawn styles' pass (for the page's tests). */
    styles,
    /** The clouds (TASK-582): their field and wind for what falls under them. */
    clouds,
    /** The style the frame is drawn in now (a drawn style shows once its programs are ready). */
    drawn: () => styles.style,
    /** The viewer's look settings (the app's Look page, lighting-store.ts) at the simulated time
     * `timeS` in the place at `origin`, as scene.ts `setVisual` takes them: the style, the light
     * and its time of day, the weather's light and air, the shadows and the effects. Following
     * the clock, the light moves once a simulated minute. */
    setVisual(next: VisualSettings, timeS: number, origin?: LonLat) {
      clouds.time(timeS);
      const minute = litBy(next).mode === 'clock' ? Math.floor(timeS / 60) : 0;
      if (next === visual && minute === lightMinute && origin === lightOrigin) return;
      const changed = next !== visual;
      visual = next;
      lightMinute = minute;
      lightOrigin = origin;
      weather = weatherOf[next.weather];
      light = lightOf(next, minute * 60, origin);
      if (changed) applyVisual();
      applyLight();
    },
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
      // At most `PREPARE_MS`: a background compile whose program was deleted meanwhile (a tile
      // evicted as its programs compiled) never resolves, and the tiles waiting on it never
      // joined: after a long zoom out and in over Frankfurt the near tier stayed out, the sky
      // white through it ("glGetProgramiv: Program object expected"). Past it the tile joins and
      // three compiles what it still lacks as it draws.
      return Promise.race([
        Promise.all(objects.map((o) => styles.prepare(o, scene, styles.selected, parts))),
        new Promise((resolve) => setTimeout(resolve, PREPARE_MS)),
      ]);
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
      clouds.frame(target, distance);
      // scene.ts render: the shadow map fitted to the camera's ground target, the sun along the
      // preset's direction, a world-space texel of normal bias.
      const extent = Math.max(40, distance * SHADOW_RANGE[visual.shadowRange]);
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
      if (styles.style === 'standard' && visual.haze)
        scene.fog = hazeFog(scene.fog as Fog | null, distance, weather, true);
    },
    render(camera: PerspectiveCamera) {
      const drawn = styles.style;
      if (drawn === 'standard') {
        renderer.render(scene, camera);
        return;
      }
      // scene.ts drawScene: a drawn style keeps its own sky, haze and grade unless it takes
      // TASK-510's (the model city), and every one takes the focal blur; the model city keeps a
      // mild tilt-shift with the tone curve on. The overlay draws over the blurred frame.
      const look = looks[drawn];
      const blur = visual.focalBlur || (!!look.frame.tiltShift && visual.toneMapping !== 'off');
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
      clouds.dispose();
    },
  };
}
export type Look = ReturnType<typeof createLook>;
