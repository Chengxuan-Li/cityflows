/** The light of the scene: one sun, the sky's light, and the haze in which the town ends. */
import {
  Color,
  DirectionalLight,
  Fog,
  HemisphereLight,
  Mesh,
  PlaneGeometry,
  ShaderMaterial,
  Vector3,
} from 'three';
import { furthestM } from './footprint';

/** Where the sun stands: a warm one in the south-west, 38 degrees high; x east, y up, z south. */
export const SUN = new Vector3(-0.64, 0.78, 0.77).normalize();
/** The sky over the horizon and the haze below it are one colour, so the horizon is no line: the one
 * that the app's scene has there, as it is on the screen. From far off the map has a paler one. */
export const HAZE = '#a99f8f';
export const FAR_HAZE = '#edebe5';
export const SKY = '#86b3da';

/** Sun and sky. On level ground the two together are near white: a colour of the rules stays what it
 * is, a little warmer in the sun and a little cooler in the shade. */
export const sunLight = () => new DirectionalLight('#ffe6c4', 2.5);
export const skyLight = () => new HemisphereLight('#e3f4ff', '#cfc6b8', 2.4);

/** From where to where the haze thickens, metres along the view, for a camera `highM` over the
 * ground and `awayM` from the middle of the view. It is full where the tiles end (footprint.ts); a
 * view straight down has none. */
export function hazeOf(highM: number, awayM: number, reachOf = furthestM) {
  const level = Math.sqrt(Math.max(0, 1 - (highM / awayM) ** 2));
  const reach = Math.max(reachOf(highM), awayM) * level;
  return { near: awayM + 0.3 * reach + 1, far: awayM + reach + 2 };
}

/** The haze over the flat map, which the map itself has over mountains only; the buildings have it
 * by the scene's `fog`. */
export function hazeOver(fog: Fog) {
  const material = new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: { haze: { value: new Color(HAZE) }, fog: { value: fog }, whole: { value: 1 } },
    vertexShader: `varying float deep;
      void main() {
        vec4 at = modelViewMatrix * vec4(position, 1.0);
        deep = -at.z;
        gl_Position = projectionMatrix * at;
      }`,
    fragmentShader: `uniform vec3 haze;
      uniform float whole;
      uniform struct { float near, far; } fog;
      varying float deep;
      void main() {
        gl_FragColor = vec4(haze, whole * smoothstep(fog.near, fog.far, deep));
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new Mesh(new PlaneGeometry(1, 1).rotateX(-Math.PI / 2), material);
  mesh.scale.setScalar(200_000);
  // Over the shadows on the ground.
  mesh.renderOrder = 2;
  return mesh;
}
