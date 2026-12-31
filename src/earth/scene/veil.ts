/** Lets the map be seen through the app's scene where its tiles do not stand yet (rising.ts): a last pass
 * over the picture, which takes from each pixel what the ground under it has not of the scene. A house at
 * the edge of its tile ends there with it, for the moment until the next one stands. Where the ground has
 * its heights the pixel's way is followed down to it, by the land far off (land.ts). */
import {
  CustomBlending,
  DataTexture,
  FloatType,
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
import type { FarLand } from './land';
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

/** How many tiles east of one another lies, the short way round the world. */
export const columnsTo = (x: number, from: number) =>
  ((((x - from + SIDE / 2) % SIDE) + SIDE) % SIDE) - SIDE / 2;

/** The way is looked at in so many places, each a little further from the one before, as far as the plain
 * town goes, metres; then the place is found within that step. */
const STEPS = 80;
const FURTHEST_M = 16_000;
/** Where a pixel's way comes to the ground, in cells; `false`: nowhere. */
const seen = `
#ifndef SLOPES
    bool seen(out vec2 cell) {
      cell = grid.xy + (eye.xz - way.xz * eye.y / way.y) / grid.z;
      return way.y < 0.0;
    }
#else
    uniform highp sampler2D land;
    /** The first cell of the land in the grid, and its points to a cell; without land, the height. */
    uniform vec3 landAt;
    uniform float levelM, nearest;
    float groundAt(vec2 cell) {
      if (landAt.z == 0.0) return levelM;
      ivec2 last = textureSize(land, 0) - 1;
      vec2 at = clamp((cell - landAt.xy) * landAt.z, vec2(0.0), vec2(last) - 0.001);
      ivec2 low = ivec2(at);
      vec2 past = at - vec2(low);
      return mix(
        mix(texelFetch(land, low, 0).r, texelFetch(land, low + ivec2(1, 0), 0).r, past.x),
        mix(texelFetch(land, low + ivec2(0, 1), 0).r, texelFetch(land, low + ivec2(1, 1), 0).r, past.x),
        past.y);
    }
    vec2 cellAt(float t) { return grid.xy + (eye.xz + way.xz * t) / grid.z; }
    bool under(float t) { return eye.y + way.y * t < groundAt(cellAt(t)); }
    bool seen(out vec2 cell) {
      float over = nearest, further = pow(${FURTHEST_M}.0 / nearest, 1.0 / ${STEPS}.0);
      for (int i = 0; i < ${STEPS}; i++) {
        float t = over * further;
        if (under(t)) {
          for (int j = 0; j < 7; j++) {
            float middle = (over + t) / 2.0;
            if (under(middle)) t = middle;
            else over = middle;
          }
          cell = cellAt(t);
          return true;
        }
        over = t;
      }
      return false;
    }
#endif
`;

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
    defines: {},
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
      land: { value: null as DataTexture | null },
      landAt: { value: new Vector3() },
      levelM: { value: 0 },
      nearest: { value: 1 },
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
      ${seen}
      void main() {
        float is = 0.0;
        vec2 cell;
        if (seen(cell))
          if (all(greaterThanEqual(cell, vec2(0.0))) && all(lessThan(cell, vec2(${CELLS}.0))))
            is = texelFetch(cells, ivec2(cell), 0).r;
        gl_FragColor = vec4(0.0, 0.0, 0.0, mix(is, 1.0, whole));
      }`,
  });
  private readonly mesh = new Mesh(new PlaneGeometry(2, 2), this.material);
  private readonly scene = new Scene().add(this.mesh);
  private readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);

  constructor(
    private readonly rising: Rising,
    /** The ground has its heights. */
    terrain = false,
  ) {
    if (terrain) this.material.defines.SLOPES = '';
    this.mesh.frustumCulled = false;
  }

  private land: FarLand | undefined;
  /** How high the ground lies round the place. */
  setLand(land: FarLand | undefined) {
    this.land = land;
    const { land: picture } = this.material.uniforms;
    (picture!.value as DataTexture | null)?.dispose();
    const side = Math.sqrt(land?.heights.length ?? 0);
    picture!.value = land && new DataTexture(land.heights, side, side, RedFormat, FloatType);
    if (land) (picture!.value as DataTexture).needsUpdate = true;
  }

  /** Over a picture of the scene about `geo` that was just drawn from `from`, of what lies `awayM` off at
   * the height `levelM`. */
  draw(
    renderer: WebGLRenderer,
    from: PerspectiveCamera,
    { origin, scale }: GeoReference,
    levelM: number,
    awayM: number,
  ) {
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
    const { land } = this;
    (uniforms.landAt!.value as Vector3).set(
      land ? columnsTo(land.x, first.x) : 0,
      land ? land.y - first.y : 0,
      land ? land.cells : 0,
    );
    uniforms.levelM!.value = levelM;
    uniforms.nearest!.value = awayM / 10;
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
    this.setLand(undefined);
    this.cells.dispose();
    this.material.dispose();
    this.mesh.geometry.dispose();
  }
}
