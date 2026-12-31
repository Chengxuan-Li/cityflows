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
import type { LightGrid } from '../render3d/light-grid';
import { reflect } from '../render3d/reflection';
import { looks, type Element } from '../render3d/style-looks';
import { skipWater } from '../render3d/water';
import { StylePass, type StyleParts } from '../render3d/style-pass';
import { weatherOf } from '../render3d/weather';
import { createTiledClouds } from './clouds';
import type { StyleRole, TiledLook } from './layers/types';
import { createLightEase, sunCastsShadow } from './light-ease';
import { seasons } from './season';
import { createTiledWeather, tiledWeatherLight } from './weather';
import { standardCover } from './weather-standard';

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

type Unlit = MeshBasicMaterial | LineBasicMaterial;

/** scene.ts `tintUnlit`: unlit surfaces take the light a flat surface receives. */
function tintUnlit(m: Unlit, [r, g, b]: readonly [number, number, number]) {
  const base = (m.userData.baseColor ??= m.color.clone()) as Color;
  m.color.setRGB(base.r * r, base.g * g, base.b * b);
}

/** TASK-577: a jump of the Clock's time this large between frames is the clock set elsewhere
 * (the slider, `setDayTime`), eased as a preset is; x20 moves it a second or two a frame. */
const CLOCK_JUMP_S = 120;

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
  /** The light the frame is drawn in (scene.ts litLight: All white by the clear Day), under the
   * weather (TASK-595: weather.ts `tiledWeatherLight`). */
  const lightOf = (v: VisualSettings, timeS: number, origin?: LonLat) => {
    const lit = sceneLight(litBy(v), timeS, palette.background, origin);
    return v.allWhite ? lit : tiledWeatherLight(lit, weather);
  };

  // TASK-577: the light drawn eases toward the target (light-ease.ts); the Clock's target moves
  // every frame.
  const ease = createLightEase();
  let targetLight: SceneLight = lightOf(visual, 0);
  let light = targetLight;
  let targetDirty = false;
  let lightTimeS = 0;
  let lightOrigin: LonLat | undefined;
  /** The sun the shadow map was last drawn for. */
  const shadowSun = new Vector3();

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
  // TASK-581: rain, snow, wet and snowy surfaces, the weather's air eased.
  const wx = createTiledWeather(scene, camera, styles, clouds);
  wx.setVisual(visual);

  // Standard's sky dome and haze (scene.ts standardHaze), drawn only in Standard.
  const skyDome = new SkyDome();
  scene.add(skyDome.mesh);

  // Each part's role in the drawn style (scene.ts styleParts): the view's meshes and the layers'
  // roots, added as they are made and dropped as they leave.
  const roots = new Map<Object3D, StyleRole>();
  const parts: StyleParts = { roots };
  /** TASK-735: whether a drawn style has drawn yet (`render`). */
  let styledOnce = false;

  // The base ground (scene.ts: `plain` surroundings, no terrain).
  const groundMaterial = new MeshLambertMaterial({ color: palette.background });
  setGroundTier(groundMaterial, groundTier.base);
  // scene.ts applyWater: the plain skips the footprints that mark the ground (the water's, the
  // rail cuttings' and trenches', the bank paths' cuts), before the style's variants are made.
  skipWater(groundMaterial);
  standardCover(groundMaterial, 'ground');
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
    light,
  };
  // TASK-577: the unlit materials, listed as their objects join (`tag`), tinted when the ambient
  // light changes; walking the whole scene each time cost a frame every light change.
  const unlit = new Set<Unlit>();
  let tint: readonly [number, number, number] = [1, 1, 1];
  const forget = ({ target: m }: { target: Unlit }) => unlit.delete(m);
  function listUnlit(root: Object3D) {
    root.traverse((object) => {
      const material = (object as Partial<Mesh>).material;
      if (!material) return;
      for (const m of [material].flat())
        if (
          (m instanceof MeshBasicMaterial || m instanceof LineBasicMaterial) &&
          !m.userData.lit &&
          !unlit.has(m)
        ) {
          unlit.add(m);
          m.addEventListener('dispose', forget);
          tintUnlit(m, tint);
        }
    });
  }
  let focus = 1;
  const effects: EffectsFrame = { blurStrength: 1, focus: 1, toneMapped: true };

  /** The light's sources and the sky from `light` (scene.ts applyLight). The sun's shadow stays
   * on (`castShadow` is the Shadows setting alone): switching it changes three's lights and every
   * program compiles again in that frame. Under the moon its strength is 0 instead. */
  function applyLight() {
    sky.color.setHex(light.sky);
    sky.groundColor.setHex(light.ground);
    sky.intensity = light.skyIntensity;
    sun.color.setHex(light.sunColor);
    sun.intensity = light.sunIntensity;
    sun.shadow.intensity = ease.shadow;
    renderer.setClearColor(light.background);
    setSky(light, wx.sky());
    const cw = wx.cloudWeather();
    clouds.setWeather(cw.visual, cw.weather, light);
    wx.lit(light);
    state.sunDirection.set(...light.sun).normalize();
    state.light = light;
    const [r, g, b] = light.ambient;
    if (Math.abs(r - tint[0]) + Math.abs(g - tint[1]) + Math.abs(b - tint[2]) > 1e-4) {
      tint = light.ambient;
      for (const m of unlit) tintUnlit(m, tint);
    }
  }

  /** The settings' quality and effects (scene.ts setVisual, applyQuality). */
  function applyVisual() {
    const v = visual;
    sun.castShadow = sunCastsShadow(v);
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
    styles.setAllWhite(v.allWhite);
    skyDome.dome = v.sky;
    skyDome.mesh.visible = v.style === 'standard' && (v.sky || v.toneMapping !== 'off');
    if (v.style !== 'standard' || !v.haze) scene.fog = null;
    const drawn = drawnStyle(v);
    if (drawn !== styles.selected) void styles.select(drawn, scene, parts);
    state.style = v.style;
  }
  // TASK-735: the surfaces' code in the first programs where the first weather lays water or snow.
  styles.setCover(wx.wantsCover(), scene, parts);
  applyVisual();
  listUnlit(scene);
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
    /** The weather's rain, snow and surfaces (TASK-581). */
    weather: wx,
    /** The style the frame is drawn in now (a drawn style shows once its programs are ready). */
    drawn: () => styles.style,
    /** The viewer's look settings (the app's Look page, lighting-store.ts) at the day clock's time
     * `timeS` in the place at `origin`, as scene.ts `setVisual` takes them: the style, the light
     * and its time of day, the weather's light and air, the shadows and the effects. TASK-577: the
     * light eases to a new preset or setting (light-ease.ts) and, following the clock, moves every
     * frame (`frame` applies it). */
    setVisual(next: VisualSettings, timeS: number, origin?: LonLat) {
      clouds.time(timeS);
      wx.time(timeS);
      const now = performance.now();
      if (next !== visual || origin !== lightOrigin) {
        seasons.setVisual(next, origin);
        wx.setVisual(next);
        styles.setCover(wx.wantsCover(), scene, parts);
        const changed = next !== visual;
        visual = next;
        lightOrigin = origin;
        weather = weatherOf[next.weather];
        if (changed) applyVisual();
        ease.jump(now);
        targetDirty = true;
      }
      if (litBy(next).mode === 'clock' && timeS !== lightTimeS) {
        if (Math.abs(timeS - lightTimeS) > CLOCK_JUMP_S) ease.jump(now);
        targetDirty = true;
      }
      lightTimeS = timeS;
    },
    /** The sun moved since the shadow map was last drawn (`shadowDrawn`): it is drawn again. */
    sunMoved() {
      return shadowSun.distanceToSquared(state.sunDirection) > 1e-8;
    },
    shadowDrawn() {
      shadowSun.copy(state.sunDirection);
    },
    /** `object` joins the scene as `role` in the drawn style (or by its `userData.styleRole`). */
    tag(object: Object3D, role?: StyleRole) {
      const r = role ?? (object.userData.styleRole as StyleRole | undefined);
      if (r) roots.set(object, r);
      listUnlit(object);
      // TASK-595: Standard's wet and snowy surfaces, patched in before the programs compile.
      if (r) {
        const e: Element = r === 'station' ? 'building' : r === 'lot' ? 'walk' : r;
        object.traverse((o) => {
          const material = (o as Partial<Mesh>).material;
          if (material)
            for (const m of [material].flat())
              if (m instanceof MeshLambertMaterial) standardCover(m, e);
        });
      }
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
     * the first frame that draws them does not wait on them), waiting `mostMs` at most. Tag them
     * first. */
    prepare(objects: readonly Object3D[], mostMs = PREPARE_MS): Promise<unknown> {
      if (!objects.length) return Promise.resolve();
      // At most `PREPARE_MS`: a background compile whose program was deleted meanwhile (a tile
      // evicted as its programs compiled) never resolves, and the tiles waiting on it never
      // joined: after a long zoom out and in over Frankfurt the near tier stayed out, the sky
      // white through it ("glGetProgramiv: Program object expected"). Past it the tile joins and
      // three compiles what it still lacks as it draws.
      return Promise.race([
        Promise.all(objects.map((o) => styles.prepare(o, scene, styles.selected, parts))),
        new Promise((resolve) => setTimeout(resolve, mostMs)),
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
    /** TASK-577: where the city's artificial light is (light-grid.ts), for the Model style's
     * night, or none. */
    setLights(grid: LightGrid | undefined) {
      styles.setLights(grid);
    },
    /** The model city's built density (built-density.ts), or none. */
    setDensity(texture: Texture | null, rect: [number, number, number, number]) {
      styles.setDensity(texture, rect);
    },
    /** Before drawing: the camera's target on the ground and its distance to it. */
    frame(_camera: PerspectiveCamera, target: Vector3, distance: number) {
      focus = distance;
      seasons.tick();
      if (targetDirty) {
        targetLight = lightOf(visual, lightTimeS, lightOrigin);
        targetDirty = false;
      }
      wx.frame(renderer, target);
      styles.setCover(wx.wantsCover(), scene, parts);
      clouds.opacity = wx.cloudOpacity;
      const next = ease.at(targetLight, performance.now());
      if (next !== light || wx.easing) {
        light = next;
        applyLight();
      }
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
      // Standard's haze starts at the orbit target (scene.ts standardHaze). TASK-577: only when
      // Standard is the style chosen, not while a drawn style's programs compile: the fog left on
      // meant every program was built with it, and the next setting changed (a preset) took it
      // off and compiled them all again in one frame (8 to 22 s on the A5000 at Hauptwache).
      if (styles.style === 'standard' && visual.style === 'standard' && visual.haze)
        scene.fog = hazeFog(scene.fog as Fog | null, distance, weather, true);
    },
    render(camera: PerspectiveCamera) {
      const drawn = styles.style;
      // TASK-735: nothing until the first drawn style's programs are ready, rather than Standard:
      // its programs (compiled at once as it drew, a few hundred ms of the main thread) drew only
      // the first second or two of the page.
      if (drawn === 'standard' && styles.selected !== 'standard' && !styledOnce) {
        renderer.clear();
        return;
      }
      styledOnce ||= drawn !== 'standard';
      // TASK-716: the last drawn frame for the wet surfaces' street (none in Standard).
      wx.beforeDraw(renderer, drawn === 'standard' ? null : styles.lastFrame);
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
      wx.dispose();
    },
  };
}
export type Look = ReturnType<typeof createLook>;
