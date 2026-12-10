import {
  InstancedBufferGeometry,
  Mesh,
  PlaneGeometry,
  ShaderMaterial,
  Vector2,
  Vector3,
  type PerspectiveCamera,
  type WebGLRenderer,
} from 'three';
import { hexToLinear, type SceneLight } from '../render/lighting';
import { skyUniforms, type Weather } from './effects';

// TASK-511: rain and snow round the camera. Each particle is a quad placed on the GPU from its
// instance number: a seeded point in a box round the camera that falls at the drop's or the
// flake's speed and the wind's, wrapped into the box, so the particles keep their place in the
// world as the camera moves and need no buffer updates. Drawn after the scene's transparent
// surfaces, with the depth test, so buildings hide what falls behind them.
// - Rain falls at 9 m/s, the terminal speed of a 2 mm drop (Gunn and Kinzer 1949). A drop is seen
//   as a streak: its path over the eye's integration time, about 0.1 s (Bloch's law), so 0.9 m.
//   A drop refracts the scene round it, the bright sky above and the darker ground below: a
//   streak takes about half the sky's horizon colour, so it shows on the light map and the sky as
//   a grey line and on asphalt as a lighter one.
// - Snow falls at about 1 m/s (Langleben 1954, aggregate flakes) and sways as it falls. A flake is
//   a soft disc of 1.5 cm. Lit like the white ground it would be as light as the map's own light
//   palette and vanish on it, so it is drawn at the display's white (the white surface's light
//   times 1.6, rolled off by the tone curve where one is on).
// - The camera's near plane is a tenth of its distance to the target, so the fall is scaled about
//   the camera by near / 0.5 m (its box, sizes and speeds together): perspective draws a scaled
//   fall exactly as the true one round an eye whose nearest drop is 0.5 m away, and the near plane
//   cuts nothing of it. Only what hides it changes: a building nearer than the scaled box.
// - At least a pixel wide; a particle smaller than that on screen fades in proportion, so the
//   far part of the box thins out instead of shimmering. The box's far edge fades too, so the
//   wrap does not show.

export interface Fall {
  count: number;
  /** The box's side, m. */
  box: number;
  speedMs: number;
  /** The streak's length in seconds of fall (rain), or 0 for a disc (snow). */
  streakS: number;
  /** The particle's width, m. */
  widthM: number;
  opacity: number;
}
export const falls: Record<'rain' | 'snow', Fall> = {
  rain: { count: 12_000, box: 20, speedMs: 9, streakS: 0.1, widthM: 0.004, opacity: 0.45 },
  snow: { count: 12_000, box: 16, speedMs: 1, streakS: 0, widthM: 0.015, opacity: 0.9 },
};

const vertexShader = `
uniform vec3 fallVelocity;
uniform float fallBox, fallTime, fallStreak, fallWidth, fallSway, fallScale;
uniform vec2 resolution;
varying vec2 vUv;
varying float vFade;
// A seeded point in the unit cube from the instance number (PCG hash, Jarzynski and Olano 2020).
uvec3 pcg(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v;
}
void main() {
  vec3 seed = vec3(pcg(uvec3(gl_InstanceID, 7u, 113u))) / 4294967295.0;
  float box = fallBox * fallScale;
  vec3 velocity = fallVelocity * fallScale;
  vec3 corner = cameraPosition - 0.5 * box;
  vec3 p = seed * box + velocity * fallTime;
  // Snow sways side to side as it falls, each flake at its own pace.
  float phase = fallTime * (0.8 + 0.6 * seed.x) + seed.y * 6.2832;
  p.xz += fallSway * fallScale * vec2(sin(phase), cos(phase * 0.7));
  p = corner + mod(p - corner, box);
  float far = length(p - cameraPosition) / (0.5 * box);
  vFade = 1.0 - smoothstep(0.7, 1.0, far);
  mat4 viewProjection = projectionMatrix * viewMatrix;
  vec4 head = viewProjection * vec4(p, 1.0);
  // Behind or at the camera: off the screen.
  if (head.w < 0.05) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float pixels = 0.5 * resolution.y * projectionMatrix[1][1];
  float widthPx = fallWidth * fallScale * pixels / head.w;
  vFade *= min(1.0, widthPx);
  widthPx = max(widthPx, 1.0);
  vUv = position.xy * 2.0;
  if (fallStreak > 0.0) {
    vec4 tail = viewProjection * vec4(p - velocity * fallStreak, 1.0);
    if (tail.w < 0.05) tail = head;
    vec2 a = head.xy / head.w * resolution, b = tail.xy / tail.w * resolution;
    vec2 along = b - a;
    float len = sqrt(dot(along, along));
    vec2 dir = len > 1.0 ? along / len : vec2(0.0, 1.0);
    vec2 normal = vec2(-dir.y, dir.x);
    // position.y: +0.5 at the head, -0.5 at the tail.
    vec4 end = position.y > 0.0 ? head : tail;
    vec2 screen = end.xy / end.w * resolution + normal * position.x * widthPx * 2.0;
    gl_Position = vec4(screen / resolution * end.w, end.z, end.w);
  } else {
    gl_Position = head;
    gl_Position.xy += position.xy * widthPx * 2.0 / resolution * head.w;
  }
}`;

const fragmentShader = `
uniform vec3 fallColour;
uniform float fallOpacity, fallStreak;
varying vec2 vUv;
varying float vFade;
void main() {
  // A streak: soft across, fading toward its tail; a flake: a soft disc.
  float shape = fallStreak > 0.0
    ? (1.0 - abs(vUv.x)) * (0.35 + 0.65 * (vUv.y * 0.5 + 0.5))
    : 1.0 - smoothstep(0.4, 1.0, length(vUv));
  float alpha = fallOpacity * shape * vFade;
  if (alpha < 0.004) discard;
  gl_FragColor = vec4(fallColour, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/** The weather's rain or snow round the camera. */
export class Precipitation {
  readonly mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  private kind: 'rain' | 'snow' | null = null;
  private readonly size = new Vector2();

  constructor() {
    const quad = new PlaneGeometry(1, 1);
    const geometry = new InstancedBufferGeometry();
    geometry.index = quad.index;
    geometry.setAttribute('position', quad.getAttribute('position'));
    geometry.instanceCount = 0;
    this.mesh = new Mesh(
      geometry,
      new ShaderMaterial({
        uniforms: {
          fallVelocity: { value: new Vector3() },
          fallBox: { value: 1 },
          fallTime: { value: 0 },
          fallStreak: { value: 0 },
          fallWidth: { value: 0 },
          fallSway: { value: 0 },
          fallScale: { value: 1 },
          fallColour: { value: new Vector3() },
          fallOpacity: { value: 0 },
          resolution: { value: new Vector2(1, 1) },
        },
        vertexShader,
        fragmentShader,
        transparent: true,
        depthWrite: false,
      }),
    );
    this.mesh.name = 'precipitation';
    this.mesh.frustumCulled = false;
    // After the clouds, before the labels.
    this.mesh.renderOrder = 950_000;
    this.mesh.visible = false;
    this.mesh.raycast = () => {};
  }

  /** The weather's fall, lit by `light`. */
  setWeather(weather: Weather, light: SceneLight) {
    const kind = weather.precipitation;
    this.kind = kind;
    if (!kind) return;
    const fall = falls[kind];
    const u = this.mesh.material.uniforms;
    this.mesh.geometry.instanceCount = fall.count;
    // The wind carries the fall toward the direction opposite the one it blows from; snow, slow,
    // drifts with all of it, rain at the drop's speed leans by the ratio.
    const toward = ((weather.windFromDeg + 180) * Math.PI) / 180;
    const wind = weather.windMs;
    (u.fallVelocity!.value as Vector3).set(
      Math.sin(toward) * wind,
      -fall.speedMs,
      -Math.cos(toward) * wind,
    );
    u.fallBox!.value = fall.box;
    u.fallStreak!.value = fall.streakS;
    u.fallWidth!.value = fall.widthM;
    u.fallSway!.value = kind === 'snow' ? 0.3 : 0;
    u.fallOpacity!.value = fall.opacity;
    const colour = u.fallColour!.value as Vector3;
    if (kind === 'rain') colour.copy(skyUniforms.skyHorizon.value).multiplyScalar(0.5);
    else {
      // A white surface facing up: the sky's light and half the sun's (three's Lambert, E / π).
      const sky = hexToLinear(light.sky),
        sun = hexToLinear(light.sunColor);
      const sunUp = 0.5 * Math.max(0, light.sun[1]) * light.sunIntensity;
      colour.set(
        ...([0, 1, 2].map(
          (i) => (1.6 * (sky[i]! * light.skyIntensity + sun[i]! * sunUp)) / Math.PI,
        ) as [number, number, number]),
      );
    }
  }

  /** Sets this frame's fall; returns whether it draws. `timeS` is the wall clock (frozen under
   * reduced motion). */
  update(renderer: WebGLRenderer, camera: PerspectiveCamera, timeS: number, on: boolean) {
    this.mesh.visible = on && !!this.kind;
    if (!this.mesh.visible) return false;
    const u = this.mesh.material.uniforms;
    u.fallTime!.value = timeS;
    u.fallScale!.value = Math.max(1, camera.near / 0.5);
    renderer.getDrawingBufferSize(this.size);
    (u.resolution!.value as Vector2).copy(this.size);
    return true;
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
