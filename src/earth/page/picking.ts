/** Which building stands at a point of the screen, and the tint on one that is chosen.
 *
 * The page keeps no copy of the meshes once the graphics card has them, so the card is asked: the
 * tiles are drawn once more, into one pixel, with each building's number for its colour. The number
 * comes with each vertex, from the mesh's `owner`. */
import {
  Color,
  Matrix4,
  PerspectiveCamera,
  ShaderMaterial,
  WebGLRenderTarget,
  type Scene,
  type WebGLRenderer,
} from 'three';
import type { TileMesh } from '../contract';

/** The attribute that holds a vertex's building. */
export const BUILDING = 'building';

/** For each vertex, one more than the place of its building in the tile's `ids`: 0 is none. A
 * vertex is never shared by two buildings. */
export function buildingOfVertices({
  index,
  owner,
  positions,
}: Pick<TileMesh, 'index' | 'owner' | 'positions'>) {
  if (!owner) return undefined;
  const of = new Uint16Array(positions.length / 3);
  // The triangle of a corner, and its building.
  for (let i = 0; i < index.length; i++) of[index[i]!] = owner[Math.floor(i / 3)]! + 1;
  return of;
}

/** What the pixel says: the tile's number, from 0, and the building's place in its `ids`. */
export function hitOf([low = 0, high = 0, tile = 0]: ArrayLike<number> & Iterable<number>) {
  const building = low + high * 256;
  return building && tile ? { tile: tile - 1, building: building - 1 } : undefined;
}

/** Makes one pixel of the view fill the whole picture; `x` and `y` are parts of the view from its
 * top left, `width` and `height` its pixels. */
export function onePixel(
  { x, y }: { x: number; y: number },
  { width, height }: { width: number; height: number },
) {
  const middle = (part: number, pixels: number) =>
    ((Math.min(pixels - 1, Math.floor(part * pixels)) + 0.5) / pixels) * 2 - 1;
  const [cx, cy] = [middle(x, width), -middle(y, height)];
  return new Matrix4().set(
    ...([width, 0, 0, -cx * width] as const),
    ...([0, height, 0, -cy * height] as const),
    ...([0, 0, 1, 0] as const),
    ...([0, 0, 0, 1] as const),
  );
}

const place = 'gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);';

/** Draws numbers for colours. What is of no building (trees) hides what is behind it all the
 * same. */
export const asking = new ShaderMaterial({
  uniforms: { tile: { value: 0 } },
  vertexShader: `
    attribute float ${BUILDING};
    flat varying float vBuilding;
    void main() {
      vBuilding = ${BUILDING};
      ${place}
    }`,
  fragmentShader: `
    uniform float tile;
    flat varying float vBuilding;
    void main() {
      gl_FragColor = vec4(mod(vBuilding, 256.0), floor(vBuilding / 256.0), tile, 255.0) / 255.0;
    }`,
});
Object.assign(asking.defaultAttributeValues, { [BUILDING]: [0] });

/** To be told before a mesh of the tile with this number is drawn, with whatever it is drawn. */
export function numberTile(material: unknown, tile: number) {
  if (material !== asking) return;
  asking.uniforms.tile!.value = tile + 1;
  asking.uniformsNeedUpdate = true;
}

/** Lays a colour over one building of a mesh, and draws nothing of the others. */
export const makeTint = () =>
  new ShaderMaterial({
    uniforms: { chosen: { value: 0 }, colour: { value: new Color('#ffc107') } },
    vertexShader: `
      attribute float ${BUILDING};
      uniform float chosen;
      varying vec3 vFacing;
      void main() {
        vFacing = normal;
        ${place}
        if (abs(${BUILDING} - chosen) > 0.5) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      }`,
    fragmentShader: `
      uniform vec3 colour;
      varying vec3 vFacing;
      void main() {
        float lit = 0.72 + 0.28 * dot(normalize(vFacing), normalize(vec3(-0.5, 0.85, 0.8)));
        gl_FragColor = vec4(colour * lit, 0.72);
        #include <colorspace_fragment>
      }`,
    transparent: true,
    depthWrite: false,
    // Before the panes, which lie before their walls.
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
  });

const camera = new PerspectiveCamera();
camera.matrixAutoUpdate = false;

/** The building at a point of what `seen` sees of the scene. */
export function ask(
  renderer: WebGLRenderer,
  scene: Scene,
  seen: PerspectiveCamera,
  at: { x: number; y: number },
  view: { width: number; height: number },
) {
  const gl = renderer.getContext();
  const range = gl.getParameter(gl.DEPTH_RANGE) as Float32Array;
  const target = new WebGLRenderTarget(1, 1);
  const pixel = new Uint8Array(4);
  camera.matrix.copy(seen.matrix);
  camera.matrixWorldNeedsUpdate = true;
  camera.projectionMatrix.multiplyMatrices(onePixel(at, view), seen.projectionMatrix);
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
  scene.overrideMaterial = asking;
  gl.depthRange(0, 1);
  renderer.setRenderTarget(target);
  renderer.clear();
  renderer.render(scene, camera);
  renderer.readRenderTargetPixels(target, 0, 0, 1, 1, pixel);
  renderer.setRenderTarget(null);
  gl.depthRange(range[0]!, range[1]!);
  scene.overrideMaterial = null;
  target.dispose();
  return hitOf(pixel);
}
