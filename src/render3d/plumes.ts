import {
  BackSide,
  BoxGeometry,
  CustomBlending,
  Frustum,
  HalfFloatType,
  LinearFilter,
  Matrix4,
  Mesh,
  OneFactor,
  OneMinusSrcAlphaFactor,
  Scene,
  ShaderMaterial,
  Sphere,
  Vector2,
  Vector3,
  WebGLRenderTarget,
  Color,
  Vector4,
  type DepthTexture,
  type PerspectiveCamera,
  type WebGLRenderer,
} from 'three';
import { pointInPolygon } from '../geo/polyline';
import type { ContextFeature } from '../schema';
import type { Season, SceneLight } from '../render/lighting';
import { pixelScale } from './airfield-lights';
import { cloudColors, sharedNoise } from './clouds';
import type { Weather } from './effects';
import type { StructureInstance } from './structures';
import { weatherBalance } from './weather';

// Plumes over chimneys and cooling towers, in the model city only (looks' `extras.plumes`):
// animated volumes of water vapour, purely visual.
//
// Emitters (`plumeEmitters`). Whether a plant runs is rarely mapped, so the rule is a best guess:
// - a cooling tower emits unless it is idle (importers/osm/structures.ts: tagged disused,
//   abandoned or historic; a demolished one is not imported at all): one left standing mostly
//   still works, and a natural-draft tower's plume is the plant's landmark;
// - a chimney emits if it is not idle and stands in industrial land use (a power plant or works
//   is mapped so) or is at least 100 m tall (only plants build such stacks); a house's or a
//   bakery's chimney is no mapped structure, and a short one outside industry is taken as cold.
// Both give off water vapour: a cooling tower's from its rim, wide and slow; a chimney's from its
// narrow top, a thinner, shorter plume (flue gas is washed, what shows is its moisture).
//
// The plume (`plumeShape`, and the same functions in the shader), in a frame at the outlet with
// x downwind, y up and z across the wind:
// - the centreline rises by Briggs' two-thirds law, Δh = 1.6 F^⅓ x^⅔ / U, with the buoyancy
//   flux F = g w r² ΔT/T of the outlet, and levels out smoothly at Briggs' final rise for a
//   neutral day (x* = 34 F^0.4), half of it under fog's stable air; a lid (a cloud deck's base,
//   or the top of fog's inversion, 300 m) stops it below, where it spreads flat;
// - its width grows with the distance travelled, σ = 0.7 r₀ + k s (a Gaussian plume's linear
//   spread), k with the wind's turbulence; across it the density falls as a Gaussian, and along
//   it as the vapour mixes into drier air, gone by the visible length L;
// - inverted Worley billows (clouds.ts's noise) ride downwind at the wind's speed and eat the
//   edges, more with distance, so the plume breaks into puffs that drift off and fade.
// Weather (`plumeWeather`): a plume shows as long as the air stays near saturation, so its
// visible length and density follow the humidity (the preset) and the cold (the season and
// snow): a warm, dry, sunny day leaves a stub, rain, snow and fog a long white trail; strong
// wind tears it and bends it low (the rise falls as 1/U).
//
// Drawing (`Plumes`): after the styled scene, each plume's oriented box is marched along each
// pixel's ray (its back faces: one draw a plume) into a half-resolution target, clipped by the
// frame's depth; the march writes the sunlight and skylight it scatters toward the eye, the
// distance and the opacity, as clouds.ts does, and the frame pass (style-pass.ts) composites it
// in the clouds' colours, fogging it at its own distance. Lit by the sun through the plume (two
// samples toward it) and by the sky from above.

/** One chimney or cooling tower giving off vapour. World coordinates (x, z the map's x, y). */
export interface Emitter {
  kind: 'tower' | 'chimney';
  x: number;
  z: number;
  /** The ground under it and its outlet, world y, m. */
  ground: number;
  top: number;
  /** The outlet's radius, m. */
  radiusM: number;
}

/** Chimneys at least this tall emit anywhere. */
const tallChimneyM = 100;

/** The emitters among the structures (the rule above). */
export function plumeEmitters(
  instances: readonly StructureInstance[],
  features: readonly ContextFeature[],
): Emitter[] {
  const candidates = instances.filter(
    (i) =>
      (i.structure.kind === 'cooling_tower' || i.structure.kind === 'chimney') &&
      i.structure.type !== 'idle',
  );
  if (!candidates.length) return [];
  const industrial = candidates.some((i) => i.structure.kind === 'chimney')
    ? features.filter(
        (f): f is Extract<ContextFeature, { kind: 'area' }> =>
          f.kind === 'area' && f.class === 'landuse' && f.sub === 'industrial',
      )
    : [];
  const inIndustry = (i: StructureInstance) =>
    industrial.some(
      (a) =>
        pointInPolygon(i.pos, a.rings[0]!) &&
        !a.rings.slice(1).some((h) => pointInPolygon(i.pos, h)),
    );
  const emitters: Emitter[] = [];
  for (const i of candidates) {
    const s = i.structure;
    const tower = s.kind === 'cooling_tower';
    if (!tower && s.heightM < tallChimneyM && !inIndustry(i)) continue;
    emitters.push({
      kind: tower ? 'tower' : 'chimney',
      x: i.pos.x,
      z: i.pos.y,
      ground: i.base,
      top: i.base + s.heightM,
      // A natural-draft tower's rim is about 0.6 of its base's width; a chimney's top, half.
      radiusM: tower ? 0.3 * s.diameterM : Math.max(1, 0.25 * s.diameterM),
    });
  }
  return emitters;
}

/** What the weather makes of a plume. */
export interface PlumeWeather {
  /** The visible length, in outlet diameters, of a cooling tower's plume. */
  lengthD: number;
  /** 0 to 1: how dense the vapour is. */
  density: number;
  /** 0 to 1: how much the wind tears it. */
  turbulence: number;
  /** The final rise's share of a neutral day's. */
  stability: number;
  /** The lid's height above the ground, m (a cloud deck's base, fog's inversion), or none. */
  lidM: number | null;
  windMs: number;
  windFromDeg: number;
}

const cold: Record<Season, number> = { winter: 1, autumn: 0.4, spring: 0.4, summer: 0 };

/** The weather's plume: its humidity from the preset's sky, rain, snow and fog; its cold from the
 * season and snow; its turbulence from the wind. */
export function plumeWeather(weather: Weather, season: Season): PlumeWeather {
  const fog = !weather.clouds && weather.visibilityM < 1000;
  const deck = !!weather.clouds && weather.clouds.genus !== 'cumulus';
  const [lengthD, density] =
    weather.precipitation === 'snow'
      ? [18, 1]
      : weather.precipitation === 'rain'
        ? [12, 0.9]
        : fog
          ? [14, 0.95]
          : deck
            ? [8, 0.75]
            : weather.clouds
              ? [4, 0.55]
              : [2.5, 0.35];
  const chill = weather.precipitation === 'snow' || weather.snowCover > 0 ? 1 : cold[season];
  const turbulence = Math.min(1, Math.max(0, (weather.windMs - 2) / 8));
  return {
    // Cold air holds little moisture: the vapour stays visible longer.
    lengthD: lengthD * (1 + 0.8 * chill) * (1 - 0.35 * turbulence),
    density: density + 0.25 * chill * (1 - density),
    turbulence,
    stability: fog ? 0.5 : 1,
    lidM: fog ? 300 : (weather.clouds?.baseM ?? null),
    windMs: weather.windMs,
    windFromDeg: weather.windFromDeg,
  };
}

/** One plume's shape, as the shader draws it. */
export interface PlumeShape {
  /** Downwind, a unit vector in the world's x, z. */
  axis: [number, number];
  /** The wind at the outlet, m/s (at least 1). */
  windMs: number;
  /** Briggs' coefficient: the rise is `riseA` x^⅔ near the outlet. */
  riseA: number;
  /** The final rise, m (under the lid). */
  riseM: number;
  /** Whether the lid holds the rise down. */
  capped: boolean;
  radiusM: number;
  /** The visible length along the plume, m. */
  lengthM: number;
  /** The width's growth, σ per metre along. */
  spread: number;
  density: number;
  turbulence: number;
  /** The box round it, in its frame: x downwind, y up, z across, from the outlet. */
  min: [number, number, number];
  max: [number, number, number];
}

const g = 9.81;

/** The centreline's rise at `x` m downwind. */
export function riseAt(shape: Pick<PlumeShape, 'riseA' | 'riseM'>, x: number) {
  const { riseA: a, riseM: h } = shape;
  return h * (1 - Math.exp((-a * Math.max(x, 0) ** (2 / 3)) / h));
}

/** The plume of `e` in the weather `w`. */
export function plumeShape(e: Emitter, w: PlumeWeather): PlumeShape {
  const tower = e.kind === 'tower';
  const r = e.radiusM;
  // The wind at the outlet: the roof-height wind by the power law (exponent 0.2).
  const U = Math.max(1, w.windMs * Math.max(1, (e.top - e.ground) / 20) ** 0.2);
  // Buoyancy flux, m⁴/s³: a tower's warm, saturated air leaves at about 4 m/s, some 4% warmer
  // than the air outside; a chimney's flue gas at about 15 m/s and 20% warmer.
  const F = g * r * r * (tower ? 4 * 0.04 : 15 * 0.2);
  const riseA = (1.6 * Math.cbrt(F)) / U;
  const xStar = F >= 55 ? 34 * F ** 0.4 : 14 * F ** 0.625;
  const final = riseA * (3.5 * xStar) ** (2 / 3) * w.stability;
  const lid = w.lidM === null ? Infinity : w.lidM + e.ground - e.top - 10;
  const riseM = Math.max(20, Math.min(final, lid));
  const capped = lid < final;
  // A chimney's plume is shorter and thinner for its size: it is a jet of little vapour.
  const lengthM = 2 * r * w.lengthD * (tower ? 1 : 2.5);
  const spread = 0.1 + 0.08 * w.turbulence;
  const shape: PlumeShape = {
    axis: [0, 0],
    windMs: U,
    riseA,
    riseM,
    capped,
    radiusM: r,
    lengthM,
    spread,
    density: w.density * (tower ? 1 : 0.6),
    turbulence: w.turbulence,
    min: [0, 0, 0],
    max: [0, 0, 0],
  };
  const toward = ((w.windFromDeg + 180) * Math.PI) / 180;
  // North is −z (the map's y points south).
  shape.axis = [Math.sin(toward), -Math.cos(toward)];
  // The box: out to where the centreline has run the visible length, as wide as the widest
  // section allows (2.5 σ, flatter and wider under a lid).
  let x = 0;
  while (x < lengthM && Math.hypot(x, riseAt(shape, x)) < lengthM) x += lengthM / 64;
  const sigma = 0.7 * r + spread * lengthM;
  const wide = capped ? 1.6 : 1,
    flat = capped ? 0.5 : 1;
  const top = riseAt(shape, x);
  shape.min = [-1.5 * r - sigma, -1.5 * r, -2.5 * sigma * wide];
  shape.max = [x + 2.5 * sigma, top + 2.5 * sigma * flat, 2.5 * sigma * wide];
  return shape;
}

const vertexShader = `
varying vec3 vWorld;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}`;

const marchShader = `
precision highp sampler3D;
uniform sampler3D plumeNoise;
uniform sampler2D plumeDepth;
uniform mat4 plumeProjectionInverse;
uniform vec2 plumeTarget;
uniform vec3 plumeSun;
uniform float plumeTime;
// Per plume: the outlet, the downwind axis, the box in the plume's frame, the shape (Briggs'
// coefficient, final rise, outlet radius, visible length), the look (spread, density, turbulence,
// whether the lid holds it), and a seed.
uniform vec3 plumeOrigin;
uniform vec2 plumeAxis;
uniform vec3 plumeMin, plumeMax;
uniform vec4 plumeShape, plumeLook;
uniform float plumeWind, plumeSeed;
varying vec3 vWorld;

float rise(float x) {
  return plumeShape.y * (1.0 - exp(-plumeShape.x * pow(max(x, 0.0), 0.6667) / plumeShape.y));
}
float riseSlope(float x) {
  x = max(x, 0.25);
  return exp(-plumeShape.x * pow(x, 0.6667) / plumeShape.y) * plumeShape.x * 0.6667 * pow(x, -0.3333);
}
// Where the centreline reaches the height y (below its final rise).
float riseInverse(float y) {
  y = clamp(y, 0.0, plumeShape.y * 0.98);
  return pow(-plumeShape.y * log(1.0 - y / plumeShape.y) / plumeShape.x, 1.5);
}

// The vapour's density at p (the plume's frame), 0 to 1; s the distance along it, v the height
// over its centreline in its section, over the section's σ.
float density(vec3 p, out float s, out float v) {
  // The nearest point of the centreline: from the guess of the point's own distance downwind or
  // the height it is at, three Newton steps on the squared distance.
  float x = max(max(p.x, riseInverse(p.y)), 0.0);
  for (int i = 0; i < 3; i++) {
    float h = rise(x), d = riseSlope(x);
    x = max(0.0, x - ((x - p.x) + (h - p.y) * d) / (1.0 + d * d));
  }
  float h = rise(x);
  s = length(vec2(x, h));
  float r = plumeShape.z, L = plumeShape.w;
  float sigma = 0.7 * r + plumeLook.x * s;
  // Under the lid the plume spreads flat.
  float capped = plumeLook.w * smoothstep(0.7, 1.0, h / plumeShape.y);
  float sv = sigma * mix(1.0, 0.5, capped), sh = sigma * mix(1.0, 1.6, capped);
  float dv = sign(p.y - h) * length(vec2(p.x - x, p.y - h));
  v = dv / sv;
  float gauss = exp(-0.5 * (v * v + p.z * p.z / (sh * sh)));
  if (gauss < 0.01 || s > L) return 0.0;
  // Mixing dilutes it; the vapour evaporates by the visible length.
  float d = gauss * pow(0.7 * r / sigma, 0.7) * (1.0 - smoothstep(0.3 * L, L, s));
  // Nothing below the rim at the outlet.
  d *= mix(smoothstep(-0.3 * r, 0.2 * r, p.y), 1.0, smoothstep(r, 3.0 * r, s));
  if (plumeLook.w > 0.5) d *= 1.0 - smoothstep(plumeShape.y - 0.2 * sv, plumeShape.y + sv, p.y);
  // Billows riding downwind, growing with the plume; a slower second set rolls through them.
  float scale = 5.0 * r + 0.35 * s;
  float along = s - plumeTime * plumeWind;
  vec3 q = vec3(along, dv, p.z) / scale + plumeSeed;
  float billow = textureLod(plumeNoise, q, 0.0).g;
  float roll = textureLod(plumeNoise, vec3(s - 0.6 * plumeTime * plumeWind, dv, p.z) / (2.0 * scale) + plumeSeed + 0.37, 0.0).r;
  float n = clamp((mix(billow, roll, 0.35) - 0.29) / 0.4, 0.0, 1.0);
  float erosion = mix(0.2, 0.8, smoothstep(0.05 * L, 0.8 * L, s)) * (0.7 + 0.6 * plumeLook.z);
  // The billows shape the body too, not only its edges.
  return clamp(d * mix(0.7, 2.0, n) - (1.0 - n) * erosion, 0.0, 1.0);
}

void main() {
  vec3 ro = cameraPosition;
  vec3 rd = normalize(vWorld - ro);
  // The scene's surface along this pixel's ray.
  vec2 uv = gl_FragCoord.xy / plumeTarget;
  vec4 view = plumeProjectionInverse * vec4(uv * 2.0 - 1.0, texture2D(plumeDepth, uv).x * 2.0 - 1.0, 1.0);
  float surface = length(view.xyz / view.w);
  // The ray in the plume's frame.
  vec3 ex = vec3(plumeAxis.x, 0.0, plumeAxis.y), ez = vec3(-plumeAxis.y, 0.0, plumeAxis.x);
  vec3 o = ro - plumeOrigin;
  vec3 lo = vec3(dot(o, ex), o.y, dot(o, ez)), ld = vec3(dot(rd, ex), rd.y, dot(rd, ez));
  vec3 inv = 1.0 / (abs(ld) + 1e-6) * sign(ld + 1e-12);
  vec3 ta = (plumeMin - lo) * inv, tb = (plumeMax - lo) * inv;
  vec3 near = min(ta, tb), far = max(ta, tb);
  float t0 = max(max(max(near.x, near.y), near.z), 0.0);
  float t1 = min(min(min(far.x, far.y), far.z), surface);
  if (t1 <= t0) discard;
  float dt = (t1 - t0) / float(STEPS);
  float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float t = t0 + jitter * dt;
  vec3 sunL = vec3(dot(plumeSun, ex), plumeSun.y, dot(plumeSun, ez));
  float cosSun = dot(rd, plumeSun);
  // Henyey-Greenstein, g = 0.6, over a flat part: brighter toward the sun.
  float phase = 0.7 + 0.5 * 0.64 / pow(1.36 - 1.2 * cosSun, 1.5);
  // Extinction at full density, per metre: the core is opaque within about its radius.
  float sigmaE = 2.5 * plumeLook.y / plumeShape.z;
  float transmittance = 1.0;
  vec3 sum = vec3(0.0);
  for (int i = 0; i < STEPS; i++) {
    if (t >= t1 || transmittance < 0.02) break;
    vec3 p = lo + ld * t;
    float s, v;
    float d = density(p, s, v);
    if (d > 0.002) {
      float sigma = 0.7 * plumeShape.z + plumeLook.x * s;
      float s1, v1, s2, v2;
      float tau = (density(p + sunL * 0.5 * sigma, s1, v1) * 0.6
        + density(p + sunL * 1.5 * sigma, s2, v2)) * sigma * sigmaE * 0.3;
      // Light scattered many times carries far into the vapour: a white body, its shadow side
      // only a little darker.
      float sun = exp(-tau) * phase + 0.5 * exp(-0.2 * tau);
      // The sky's light from above: the top of the section brightest, its underside light grey.
      float sky = 0.85 + 0.45 * smoothstep(-1.2, 1.2, v);
      float a = 1.0 - exp(-sigmaE * d * dt);
      sum += transmittance * a * vec3(sun, sky, t / 1000.0);
      transmittance *= 1.0 - a;
    }
    t += dt;
  }
  float alpha = 1.0 - transmittance;
  if (alpha < 0.002) discard;
  gl_FragColor = vec4(sum, alpha);
}`;

const sphere = new Sphere(),
  frustum = new Frustum(),
  projScreen = new Matrix4();

/** The plumes of a place's emitters, drawn in the model city. */
export class Plumes {
  private readonly scene = new Scene();
  private readonly meshes: Mesh<BoxGeometry, ShaderMaterial>[];
  private readonly shapes: PlumeShape[] = [];
  private readonly geometry = new BoxGeometry(1, 1, 1);
  private readonly target = new WebGLRenderTarget(1, 1, {
    type: HalfFloatType,
    depthBuffer: false,
    magFilter: LinearFilter,
    minFilter: LinearFilter,
  });
  private readonly shared = {
    plumeNoise: { value: sharedNoise().texture },
    plumeDepth: { value: null as DepthTexture | null },
    plumeProjectionInverse: { value: new Matrix4() },
    plumeTarget: { value: new Vector2() },
    plumeSun: { value: new Vector3(0, 1, 0) },
    plumeTime: { value: 0 },
  };
  /** The vapour's sunlight and skylight colours, linear (clouds.ts cloudColors). */
  readonly sun = new Vector3();
  readonly sky = new Vector3();
  private weatherKey = '';
  /** The plumes' clock, s: it runs while the simulation plays. */
  private clockS = 0;
  private frameMs = -Infinity;
  private readonly size = new Vector2();
  private readonly clearColor = new Color();

  constructor(readonly emitters: readonly Emitter[]) {
    this.meshes = emitters.map((e, i) => {
      const material = new ShaderMaterial({
        uniforms: {
          ...this.shared,
          plumeOrigin: { value: new Vector3(e.x, e.top, e.z) },
          plumeAxis: { value: new Vector2(1, 0) },
          plumeMin: { value: new Vector3() },
          plumeMax: { value: new Vector3() },
          plumeShape: { value: new Vector4() },
          plumeLook: { value: new Vector4() },
          plumeWind: { value: 1 },
          // Each plume its own stretch of the noise.
          plumeSeed: { value: (i * 0.618034) % 1 },
        },
        defines: { STEPS: 40 },
        vertexShader,
        fragmentShader: marchShader,
        side: BackSide,
        depthTest: false,
        depthWrite: false,
        transparent: true,
        blending: CustomBlending,
        blendSrc: OneFactor,
        blendDst: OneMinusSrcAlphaFactor,
        blendSrcAlpha: OneFactor,
        blendDstAlpha: OneMinusSrcAlphaFactor,
      });
      const mesh = new Mesh(this.geometry, material);
      mesh.name = `plume ${e.kind}`;
      mesh.matrixAutoUpdate = false;
      mesh.frustumCulled = false;
      this.scene.add(mesh);
      return mesh;
    });
  }

  /** Shapes the plumes for the weather and season, and colours them in `light`. */
  setWeather(weather: Weather, season: Season, light: SceneLight) {
    const c = cloudColors('model', light, weather);
    // The clouds' sunlight is the clear day's above the layer; a plume under it has the share of
    // the direct light the weather leaves.
    const direct = Math.min(1, weatherBalance(weather).direct);
    this.sun.set(c.sun[0]! * direct, c.sun[1]! * direct, c.sun[2]! * direct);
    this.sky.set(c.sky[0]!, c.sky[1]!, c.sky[2]!);
    this.shared.plumeSun.value.set(...light.sun).normalize();
    const w = plumeWeather(weather, season);
    const key = JSON.stringify(w);
    if (key === this.weatherKey) return;
    this.weatherKey = key;
    const m = new Matrix4(),
      basis = new Matrix4();
    this.emitters.forEach((e, i) => {
      const shape = plumeShape(e, w);
      this.shapes[i] = shape;
      const mesh = this.meshes[i]!;
      const u = mesh.material.uniforms;
      const [ax, az] = shape.axis;
      (u.plumeAxis!.value as Vector2).set(ax, az);
      (u.plumeMin!.value as Vector3).set(...shape.min);
      (u.plumeMax!.value as Vector3).set(...shape.max);
      (u.plumeShape!.value as Vector4).set(shape.riseA, shape.riseM, shape.radiusM, shape.lengthM);
      (u.plumeLook!.value as Vector4).set(
        shape.spread,
        shape.density,
        shape.turbulence,
        shape.capped ? 1 : 0,
      );
      u.plumeWind!.value = Math.max(3, shape.windMs);
      // The unit box onto the plume's box, turned to the wind.
      const [x0, y0, z0] = shape.min,
        [x1, y1, z1] = shape.max;
      basis.makeBasis(new Vector3(ax, 0, az), new Vector3(0, 1, 0), new Vector3(-az, 0, ax));
      mesh.matrix
        .makeTranslation(e.x, e.top, e.z)
        .multiply(basis)
        .multiply(m.makeTranslation((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2))
        .multiply(m.makeScale(x1 - x0, y1 - y0, z1 - z0));
      mesh.matrixWorld.copy(mesh.matrix);
    });
  }

  /** Each frame: runs the clock by `dtS` while `running`; true when a frame is wanted: a plume in
   * the frustum moves, as often as its billows move half a pixel (at most 30 frames a second). */
  update(
    nowMs: number,
    dtS: number,
    running: boolean,
    camera: PerspectiveCamera,
    heightPx: number,
  ) {
    if (running) this.clockS += dtS;
    this.shared.plumeTime.value = this.clockS;
    if (!running) return false;
    this.setFrustum(camera);
    const scale = pixelScale(camera, heightPx);
    let pxPerS = 0;
    this.meshes.forEach((mesh, i) => {
      const shape = this.shapes[i];
      if (!shape || !this.inView(mesh)) return;
      const distance = Math.max(1, sphere.distanceToPoint(camera.position));
      pxPerS = Math.max(pxPerS, Math.max(3, shape.windMs) / (distance * scale));
    });
    if (pxPerS <= 0) return false;
    if (nowMs - this.frameMs < 1000 * Math.max(1 / 30, 0.5 / pxPerS)) return false;
    this.frameMs = nowMs;
    return true;
  }

  private setFrustum(camera: PerspectiveCamera) {
    camera.updateMatrixWorld();
    projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(projScreen);
  }

  /** Whether the plume's box is in the frustum (`setFrustum`); leaves its bounds in `sphere`. */
  private inView(mesh: Mesh) {
    if (!this.geometry.boundingSphere) this.geometry.computeBoundingSphere();
    sphere.copy(this.geometry.boundingSphere!).applyMatrix4(mesh.matrix);
    return frustum.intersectsSphere(sphere);
  }

  /** Marches the plumes in view into the half-resolution target, clipped by the frame's `depth`;
   * returns the target's texture, or null when none drew. */
  draw(renderer: WebGLRenderer, camera: PerspectiveCamera, depth: DepthTexture) {
    this.setFrustum(camera);
    let shown = 0;
    this.meshes.forEach((mesh, i) => {
      mesh.visible = !!this.shapes[i] && this.inView(mesh);
      if (mesh.visible) shown++;
    });
    if (!shown) return null;
    renderer.getDrawingBufferSize(this.size);
    const width = Math.ceil(this.size.x / 2),
      height = Math.ceil(this.size.y / 2);
    if (this.target.width !== width || this.target.height !== height)
      this.target.setSize(width, height);
    this.shared.plumeTarget.value.set(width, height);
    this.shared.plumeDepth.value = depth;
    this.shared.plumeProjectionInverse.value.copy(camera.projectionMatrixInverse);
    const previous = renderer.getRenderTarget();
    const clear = renderer.getClearColor(this.clearColor);
    const clearAlpha = renderer.getClearAlpha();
    try {
      renderer.setRenderTarget(this.target);
      renderer.setClearColor(0x000000, 0);
      renderer.clear(true, false, false);
      const autoClear = renderer.autoClear;
      renderer.autoClear = false;
      renderer.render(this.scene, camera);
      renderer.autoClear = autoClear;
    } finally {
      renderer.setRenderTarget(previous);
      renderer.setClearColor(clear, clearAlpha);
    }
    return this.target.texture;
  }

  dispose() {
    for (const mesh of this.meshes) mesh.material.dispose();
    this.geometry.dispose();
    this.target.dispose();
  }
}
