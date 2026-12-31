/** Lets the map be seen through the app's scene where its tiles do not stand yet (rising.ts): a last pass
 * over the picture, which takes from each pixel what the ground under it has not of the scene. A house at
 * the edge of its tile ends there with it, for the moment until the next one stands. */
import {
  CustomBlending,
  DataTexture,
  Mesh,
  OrthographicCamera,
  type PerspectiveCamera,
  PlaneGeometry,
  RedFormat,
  Scene,
  ShaderMaterial,
  SrcAlphaFactor,
  UnsignedByteType,
  Vector3,
  type WebGLRenderer,
  ZeroFactor,
} from 'three';
import type { GeoReference } from '../../geo/projection';
import { TILE_Z, type TileId } from '../contract';
import { middleOf } from '../page/footprint';
import type { Rising } from './rising';

/** The tiles round the scene's origin that are looked up, to a side; the town's reach a few from it. */
export const CELLS = 32;
const SIDE = 2 ** TILE_Z;
/** The side of a tile at the equator, metres. */
const TILE_M = (2 * Math.PI * 6378137) / SIDE;

/** Where the scene's origin lies in that grid, in cells, and which tile its first one is. */
export function gridOf(origin: { lon: number; lat: number }) {
  const { x, y } = middleOf(origin);
  const first = { x: Math.floor(x) - CELLS / 2, y: Math.floor(y) - CELLS / 2 };
  return { first, at: [x - first.x, y - first.y] as const };
}
/** The place of a tile there; none where it is too far off. */
export function cellOf(tile: TileId, first: { x: number; y: number }) {
  const column = (((tile.x - first.x) % SIDE) + SIDE) % SIDE;
  const row = tile.y - first.y;
  if (column < CELLS && row >= 0 && row < CELLS) return row * CELLS + column;
}

export class Veil {
  private readonly cells = new DataTexture(
    new Uint8Array(CELLS * CELLS),
    CELLS,
    CELLS,
    RedFormat,
    UnsignedByteType,
  );
  private readonly material = new ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    // What is there already, times what is kept of it: the page takes it with its alpha in it.
    blending: CustomBlending,
    blendSrc: ZeroFactor,
    blendDst: SrcAlphaFactor,
    uniforms: {
      cells: { value: this.cells },
      whole: { value: 0 },
      /** The origin in the grid, and the side of a cell in metres. */
      grid: { value: new Vector3() },
      eye: { value: new Vector3() },
      right: { value: new Vector3() },
      up: { value: new Vector3() },
      ahead: { value: new Vector3() },
    },
    vertexShader: `uniform vec3 right, up, ahead;
      varying vec3 way;
      void main() {
        way = ahead + position.x * right + position.y * up;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }`,
    fragmentShader: `uniform sampler2D cells;
      uniform float whole;
      uniform vec3 grid, eye;
      varying vec3 way;
      void main() {
        float is = 0.0;
        if (way.y < 0.0) {
          vec2 cell = grid.xy + (eye.xz - way.xz * eye.y / way.y) / grid.z;
          if (all(greaterThanEqual(cell, vec2(0.0))) && all(lessThan(cell, vec2(${CELLS}.0))))
            is = texelFetch(cells, ivec2(cell), 0).r;
        }
        gl_FragColor = vec4(0.0, 0.0, 0.0, mix(is, 1.0, whole));
      }`,
  });
  private readonly mesh = new Mesh(new PlaneGeometry(2, 2), this.material);
  private readonly scene = new Scene().add(this.mesh);
  private readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);

  constructor(private readonly rising: Rising) {
    this.mesh.frustumCulled = false;
  }

  /** Over a picture of the scene about `geo` that was just drawn from `from`. */
  draw(renderer: WebGLRenderer, from: PerspectiveCamera, { origin, scale }: GeoReference) {
    const { whole } = this.rising;
    if (whole === 1) return;
    const { uniforms } = this.material;
    const { first, at } = gridOf(origin);
    const bytes = this.cells.image.data as Uint8Array;
    bytes.fill(0);
    for (const { tile, is } of this.rising.cells()) {
      const cell = cellOf(tile, first);
      if (cell !== undefined) bytes[cell] = Math.round(is * 255);
    }
    this.cells.needsUpdate = true;
    uniforms.whole!.value = whole;
    (uniforms.grid!.value as Vector3).set(at[0], at[1], TILE_M * scale);
    const half = Math.tan((from.fov * Math.PI) / 360) / from.zoom;
    const [right, up, ahead, eye] = (['right', 'up', 'ahead', 'eye'] as const).map(
      (name) => uniforms[name]!.value as Vector3,
    ) as [Vector3, Vector3, Vector3, Vector3];
    from.matrixWorld.extractBasis(right, up, ahead);
    right.multiplyScalar(half * from.aspect);
    up.multiplyScalar(half);
    ahead.negate();
    eye.setFromMatrixPosition(from.matrixWorld);
    const { autoClear } = renderer;
    renderer.autoClear = false;
    renderer.setRenderTarget(null);
    renderer.render(this.scene, this.camera);
    renderer.autoClear = autoClear;
  }

  dispose() {
    this.cells.dispose();
    this.material.dispose();
    this.mesh.geometry.dispose();
  }
}
