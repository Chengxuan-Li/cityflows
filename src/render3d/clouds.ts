import {
  BufferAttribute,
  BufferGeometry,
  Data3DTexture,
  DoubleSide,
  Group,
  LinearFilter,
  Mesh,
  RedFormat,
  RepeatWrapping,
  ShaderMaterial,
  Vector2,
  Vector3,
  type PerspectiveCamera,
} from 'three';
import { hexToLinear, mix32, type SceneLight } from '../render/lighting';
import { fairWeather, skyUniforms, type CloudLayer, type Weather } from './effects';
import { diffuseFraction, weatherBalance } from './weather';

// TASK-511: a cloud layer, raymarched through value noise between its base and its top.
// - Only the layer's boundary planes are drawn, as rings round the camera: the plane the camera's
//   rays enter by (the base from below, the top from above, both from inside). The depth test
//   against the scene's own depth hides the layer behind buildings, and the ring's hole leaves
//   out the air near the camera where every cloud has faded, so the raymarch costs nothing there.
// - Looking down, where a cloud would hide the ground, the layer is drawn only beyond the camera's
//   distance to the orbit target, fading in over the next half of it: a cloud between the camera
//   and the subject is never drawn, so a high or close camera never fills with cloud; the far
//   ground may lie under it. Looking up, where the clouds are the sky, it fades in from 180 to
//   300 m, so a camera that enters a cloud sees clear air round it and a low camera sees the
//   layer's base overhead.
// - The coverage is a low-frequency field over the ground; its threshold is the noise's
//   (1 − cover) quantile, so the share of sky covered is the layer's oktas. Cumulus rise in domes
//   from flat bases where the field is deep; stratiform layers fill their depth. Detail noise
//   erodes the edges.
// - Light: the sun through the cloud above each sample (Beer-Lambert over the vertical depth
//   left to the top, along the sun), a forward-scattering lobe, and the sky's light falling off
//   with depth below the top: tops white in the sun, thick bases grey.
// - Far clouds take the distance haze (Koschmieder, as effects.ts) and stop where it leaves 1% of
//   their contrast; with the haze off, at 30 km.

const size = 64;
/** The noise texture's layer the coverage field reads, at its texel centres. */
const coverageSlice = 24;

/** Tileable value noise, three octaves (periods of 4, 8 and 16 cells over the tile), 0 to 1. */
function noiseTexture() {
  const lattice = (period: number, seed: number) => {
    const values = new Float32Array(period ** 3);
    for (let i = 0; i < values.length; i++) values[i] = mix32(i * 2654435761 + seed) / 2 ** 32;
    return values;
  };
  const octaves = [4, 8, 16].map((period, i) => ({
    period,
    weight: 0.5 ** i,
    values: lattice(period, 0x9e3779b9 * (i + 1)),
  }));
  const total = octaves.reduce((sum, o) => sum + o.weight, 0);
  const fade = (t: number) => t * t * (3 - 2 * t);
  const data = new Uint8Array(size ** 3);
  for (let z = 0; z < size; z++)
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        let sum = 0;
        for (const { period, weight, values } of octaves) {
          const cell = size / period;
          const fx = x / cell,
            fy = y / cell,
            fz = z / cell;
          const x0 = Math.floor(fx),
            y0 = Math.floor(fy),
            z0 = Math.floor(fz);
          const tx = fade(fx - x0),
            ty = fade(fy - y0),
            tz = fade(fz - z0);
          const at = (i: number, j: number, k: number) =>
            values[
              ((x0 + i) % period) + ((y0 + j) % period) * period + ((z0 + k) % period) * period ** 2
            ]!;
          const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
          const plane = (k: number) =>
            lerp(lerp(at(0, 0, k), at(1, 0, k), tx), lerp(at(0, 1, k), at(1, 1, k), tx), ty);
          sum += weight * lerp(plane(0), plane(1), tz);
        }
        data[x + y * size + z * size * size] = Math.round((sum / total) * 255);
      }
  const texture = new Data3DTexture(data, size, size, size);
  texture.format = RedFormat;
  texture.minFilter = texture.magFilter = LinearFilter;
  texture.wrapS = texture.wrapT = texture.wrapR = RepeatWrapping;
  texture.unpackAlignment = 1;
  texture.needsUpdate = true;
  // The coverage slice's values, sorted: the threshold for a cover is their (1 − cover) quantile.
  const slice = Array.from(
    data.subarray(coverageSlice * size * size, (coverageSlice + 1) * size * size),
  ).sort((a, b) => a - b);
  return { texture, slice };
}
let noise: ReturnType<typeof noiseTexture> | undefined;

/** A ring in the xz plane: `radial` 0 on the inner edge, 1 on the outer, crowded toward the inner
 * edge, where the layer is nearest the camera and depth changes fastest. */
function ringGeometry(segments = 96, rings = 12) {
  const positions: number[] = [];
  const index: number[] = [];
  for (let r = 0; r <= rings; r++)
    for (let s = 0; s <= segments; s++) {
      const a = (s / segments) * 2 * Math.PI;
      positions.push(Math.cos(a), (r / rings) ** 3, Math.sin(a));
    }
  for (let r = 0; r < rings; r++)
    for (let s = 0; s < segments; s++) {
      const i = r * (segments + 1) + s,
        j = i + segments + 1;
      index.push(i, j, i + 1, i + 1, j, j + 1);
    }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  geometry.setIndex(index);
  return geometry;
}

const vertexShader = `
uniform vec2 ringRadii;
uniform float planeY;
varying vec3 vWorld;
void main() {
  // position.xz: the direction round the ring; position.y: 0 inner edge to 1 outer.
  float r = mix(ringRadii.x, ringRadii.y, position.y);
  vWorld = vec3(cameraPosition.x + position.x * r, planeY, cameraPosition.z + position.z * r);
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
  // Past the far plane, the ring stays at it: behind everything the scene drew.
  gl_Position.z = min(gl_Position.z, gl_Position.w);
}`;

const fragmentShader = `
precision highp sampler3D;
uniform sampler3D cloudNoise;
uniform vec3 skyHorizon;
uniform float cloudBase, cloudTop, cloudThreshold, cloudStratiform, cloudThin;
uniform vec2 cloudFadeUp, cloudFadeDown;
uniform float cloudMaxT, cloudScale, hazeStart, hazeVisibility;
uniform vec2 cloudDrift;
uniform vec3 cloudSun, cloudSky, cloudSunDir;
varying vec3 vWorld;
// Extinction in the cloud, per metre at full density: a cloud's core is opaque within some 100 m,
// its edges thin.
const float sigma = 0.03;

float coverageAt(vec2 xz) {
  float n = texture(cloudNoise, vec3(xz / cloudScale, COVERAGE_SLICE)).r;
  return clamp((n - cloudThreshold) / max(1.0 - cloudThreshold, 0.05), 0.0, 1.0);
}
float densityAt(vec3 p, float depth) {
  float h = (p.y - cloudBase) / (cloudTop - cloudBase);
  float detail = texture(cloudNoise, p / (cloudScale * 0.08)).r - 0.5;
  // Cumulus: a dome from a flat base, as high as the field is deep, its outline lumpy;
  // stratiform: the whole depth, lumpy below and above.
  return cloudStratiform > 0.5
    ? smoothstep(0.0, 0.15 + 0.3 * detail, h) * (1.0 - smoothstep(0.65 + 0.3 * detail, 1.0, h))
      * clamp(1.6 * depth - 0.1 + 1.2 * detail, 0.0, 1.0)
    : smoothstep(0.0, 0.05, h) * clamp((1.5 * depth + 0.9 * detail - 1.1 * h * h) * 4.0, 0.0, 1.0);
}

void main() {
  vec3 ro = cameraPosition;
  vec3 rd = normalize(vWorld - ro);
  float ta = (cloudBase - ro.y) / rd.y, tb = (cloudTop - ro.y) / rd.y;
  vec2 fade = mix(cloudFadeUp, cloudFadeDown, 1.0 - smoothstep(-0.02, 0.02, rd.y));
  float fadeNear = fade.x, fadeFar = fade.y;
  float t0 = max(max(min(ta, tb), 0.0), fadeNear);
  float t1 = min(max(ta, tb), cloudMaxT);
  if (t1 <= t0) discard;
  // A stratiform layer fills its depth evenly and needs fewer steps than cumulus' domes.
  int steps = cloudStratiform > 0.5 ? STRATIFORM_STEPS : STEPS;
  float dt = (t1 - t0) / float(steps);
  // Interleaved gradient noise (Jimenez 2014): each pixel starts at its own fraction of a step, so
  // the steps do not band.
  float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float cosSun = dot(rd, cloudSunDir);
  // Henyey-Greenstein, g = 0.6: the silver lining toward the sun.
  float phase = 0.75 + 0.6 * (1.0 - 0.36) / pow(1.36 - 1.2 * cosSun, 1.5);
  float sunUp = max(cloudSunDir.y, 0.15);
  float lookUp = smoothstep(-0.3, 0.3, rd.y);
  float transmittance = 1.0, weightT = 0.0, weight = 0.0;
  vec3 light = vec3(0.0);
  for (int i = 0; i < STEPS; i++) {
    if (i >= steps) break;
    float t = t0 + (float(i) + jitter) * dt;
    vec3 p = ro + rd * t;
    vec2 xz = p.xz - cloudDrift;
    float depth = coverageAt(xz);
    if (depth <= 0.0) continue;
    float d = densityAt(vec3(xz.x, p.y, xz.y), depth);
    d *= smoothstep(fadeNear, fadeFar, t) * (1.0 - smoothstep(cloudMaxT * 0.7, cloudMaxT, t));
    if (d <= 0.0) continue;
    float above = cloudTop - p.y;
    // Light scattered many times goes much further than the extinction alone allows (a quarter of
    // it here, as in Wrenninge's octaves).
    float toSun = exp(-sigma * 0.1 * depth * above / sunUp);
    // The sky's light through the cloud above: seen from below, thin patches bright, thick ones and
    // deep bases grey; seen from above or inside, the light scattered back up, nearly all of it.
    float through = exp(-sigma * 0.1 * depth * above);
    float skyLeft = mix(0.8 + 0.2 * through, 0.25 + 0.95 * through, lookUp);
    vec3 radiance = cloudSun * toSun * phase + cloudSky * skyLeft;
    float a = 1.0 - exp(-sigma * d * dt);
    light += transmittance * a * radiance;
    weightT += transmittance * a * t;
    weight += transmittance * a;
    transmittance *= 1.0 - a;
    if (transmittance < 0.02) break;
  }
  float alpha = 1.0 - transmittance;
  if (alpha < 0.002) discard;
  vec3 colour = light / weight;
  if (hazeVisibility > 0.0) {
    float x = max(0.0, weightT / weight - hazeStart) / hazeVisibility;
    float clear = exp(-3.912 * x * x);
    colour = mix(skyHorizon, colour, clear);
    // Over a drawn style's own sky the farthest clouds also thin out, so they meet it without an edge.
    alpha *= 1.0 - cloudThin * smoothstep(0.45, 1.085, x);
  }
  gl_FragColor = vec4(colour, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/** The frame's view of the layer: where the haze starts and the camera's distance to the subject. */
export interface CloudFrame {
  timeS: number;
  focus: number;
  /** The haze's visibility, m, or 0 with the haze off. */
  haze: number;
}

/** The weather's cloud layer round the camera. */
export class Clouds {
  readonly group = new Group();
  private readonly material: ShaderMaterial;
  private readonly base: Mesh<BufferGeometry, ShaderMaterial>;
  private readonly top: Mesh<BufferGeometry, ShaderMaterial>;
  private layer: CloudLayer | null = null;

  constructor() {
    noise ??= noiseTexture();
    this.material = new ShaderMaterial({
      uniforms: {
        skyHorizon: skyUniforms.skyHorizon,
        cloudThin: { value: 0 },
        cloudNoise: { value: noise.texture },
        cloudBase: { value: 0 },
        cloudTop: { value: 1 },
        cloudThreshold: { value: 0.5 },
        cloudStratiform: { value: 0 },
        cloudFadeUp: { value: new Vector2(180, 300) },
        cloudFadeDown: { value: new Vector2() },
        cloudMaxT: { value: 1 },
        // The coverage field's tile: cumulus cells some 1 to 2 km across.
        cloudScale: { value: 12_000 },
        cloudDrift: { value: new Vector2() },
        cloudSun: { value: new Vector3() },
        cloudSky: { value: new Vector3() },
        cloudSunDir: { value: new Vector3(0, 1, 0) },
        hazeStart: { value: 0 },
        hazeVisibility: { value: 0 },
        ringRadii: { value: new Vector2() },
        planeY: { value: 0 },
      },
      defines: {
        STEPS: 16,
        STRATIFORM_STEPS: 10,
        COVERAGE_SLICE: ((coverageSlice + 0.5) / size).toFixed(6),
      },
      vertexShader,
      fragmentShader,
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
    });
    const geometry = ringGeometry();
    // Each plane has its own radii and height, the material its own copy of those two uniforms.
    const plane = () => {
      const material = this.material.clone();
      material.uniforms = { ...this.material.uniforms };
      material.uniforms.ringRadii = { value: new Vector2() };
      material.uniforms.planeY = { value: 0 };
      const mesh = new Mesh(geometry, material);
      mesh.frustumCulled = false;
      // After the scene's transparent surfaces, before the precipitation and the labels.
      mesh.renderOrder = 900_000;
      mesh.raycast = () => {};
      return mesh;
    };
    this.base = plane();
    this.top = plane();
    this.base.name = 'clouds-base';
    this.top.name = 'clouds-top';
    this.group.add(this.base, this.top);
    this.group.name = 'clouds';
    this.group.visible = false;
  }

  /** The layer to draw (null: none), lit by `light`. */
  setWeather(weather: Weather, light: SceneLight) {
    const layer = weather.clouds;
    this.layer = layer;
    if (!layer) return;
    const u = this.material.uniforms;
    u.cloudBase!.value = layer.baseM;
    u.cloudTop!.value = layer.baseM + layer.thicknessM;
    const slice = noise!.slice;
    u.cloudThreshold!.value =
      layer.cover >= 1
        ? -0.5
        : slice[Math.min(slice.length - 1, Math.floor((1 - layer.cover) * slice.length))]! / 255;
    u.cloudStratiform!.value = layer.genus === 'cumulus' ? 0 : 1;
    // The map's light is mostly the sky's, so that shadows stay soft; a cloud lit so would be flat.
    // A cloud takes the light a white surface facing up receives (three's Lambert: irradiance / π):
    // - from the sun, above the layer, the clear day's: the light before the weather dimmed it,
    //   with a clear sky's direct share; the cloud above each sample takes it away;
    // - from the sky, below the layer, the weather's diffuse light, as the ground has it.
    const sunColour = hexToLinear(light.sunColor),
      skyColour = hexToLinear(light.sky);
    const up = Math.max(0, light.sun[1]);
    const total = [0, 1, 2].map(
      (i) => skyColour[i]! * light.skyIntensity + sunColour[i]! * light.sunIntensity * up,
    );
    const { level } = weatherBalance(weather);
    const direct = 1 - diffuseFraction(fairWeather.clearness);
    const sun = total.map((e) => ((e / level) * direct) / Math.max(up, 0.2) / Math.PI);
    const sky = total.map((e) => (e * diffuseFraction(weather.clearness)) / Math.PI);
    (u.cloudSun!.value as Vector3).set(sun[0]!, sun[1]!, sun[2]!);
    (u.cloudSky!.value as Vector3).set(sky[0]!, sky[1]!, sky[2]!);
    (u.cloudSunDir!.value as Vector3).set(...light.sun).normalize();
  }

  /** The horizon the haze fades the clouds into: the scene's, or a drawn style's own. */
  fadeInto(horizon: { value: Vector3 } = skyUniforms.skyHorizon) {
    for (const mesh of [this.base, this.top]) mesh.material.uniforms.skyHorizon = horizon;
    this.material.uniforms.cloudThin!.value = horizon === skyUniforms.skyHorizon ? 0 : 1;
  }

  /** Places the rings for this frame; returns whether the layer draws. */
  update(camera: PerspectiveCamera, weather: Weather, frame: CloudFrame, on: boolean) {
    const layer = this.layer;
    this.group.visible = on && !!layer;
    if (!this.group.visible || !layer) return false;
    const u = this.material.uniforms;
    const fadeUp = (u.cloudFadeUp!.value as Vector2).x,
      fadeDown = Math.max(300, frame.focus);
    // The haze leaves 1% of the contrast at start + V·√(ln 100 / 3.912).
    const maxT = frame.haze > 0 ? frame.focus + 1.085 * frame.haze : 30_000;
    (u.cloudFadeDown!.value as Vector2).set(fadeDown, 1.5 * fadeDown);
    u.cloudMaxT!.value = maxT;
    u.hazeStart!.value = frame.focus;
    u.hazeVisibility!.value = frame.haze;
    // The wind carries the layer: toward the direction opposite the one it blows from.
    const toward = ((weather.windFromDeg + 180) * Math.PI) / 180;
    (u.cloudDrift!.value as Vector2).set(
      Math.sin(toward) * weather.windMs * frame.timeS,
      -Math.cos(toward) * weather.windMs * frame.timeS,
    );
    const y = camera.position.y;
    const base = layer.baseM,
      top = layer.baseM + layer.thicknessM;
    const place = (mesh: Mesh<BufferGeometry, ShaderMaterial>, planeY: number, shown: boolean) => {
      mesh.visible = shown;
      if (!shown) return;
      const dy = Math.abs(planeY - y);
      const fadeNear = planeY > y ? fadeUp : fadeDown;
      const inner = Math.sqrt(Math.max(0, fadeNear * fadeNear - dy * dy));
      const outer = Math.sqrt(Math.max(0, maxT * maxT - dy * dy));
      mesh.material.uniforms.planeY!.value = planeY;
      (mesh.material.uniforms.ringRadii!.value as Vector2).set(inner, Math.max(inner, outer));
    };
    place(this.base, base, y < top);
    place(this.top, top, y > base);
    return true;
  }

  dispose() {
    this.base.geometry.dispose();
    this.base.material.dispose();
    this.top.material.dispose();
    this.material.dispose();
  }
}
