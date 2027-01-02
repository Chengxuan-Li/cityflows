/** The ground that the 3D layers stand on where the map has terrain (terrain.ts). The map draws the
 * heights of the ground it shows into two pictures, a fine one round the middle of the view and one to
 * where the towns end; what stands on it is lifted by them as it is drawn. So it stands on the very ground
 * that is seen, also while that is still coarse, and nothing is built again when a finer one comes.
 *
 * A building is lifted as a whole, by the ground under the middle of its outline. Where the ground falls
 * away below it the feet of its walls go down to it, a plinth; where it rises it goes into the slope.
 * Trees and the blocks from afar follow the ground corner by corner. */
import type { CustomRenderMethodInput, Map as GlMap } from 'maplibre-gl';
import {
  FloatType,
  Material,
  MeshDepthMaterial,
  NearestFilter,
  RedFormat,
  ShaderMaterial,
  Vector3,
  WebGLRenderTarget,
  type Sphere,
  type WebGLRenderer,
} from 'three';
import { TILE_Z, frameOf, type TileId, type TileMesh } from '../contract';
import { metresPerPixel, middleOf } from './footprint';

const SIDE = 2 ** TILE_Z;
const RAD = Math.PI / 180;

/** The attribute that holds the place a vertex is lifted by, east and south, in parts of a metre. */
export const FOOT = 'foot';
const FOOT_PARTS = 16;
/** What lies so low is the foot of a wall, metres. */
const FOOT_M = 0.05;
/** Feet go so far into the ground: the ground between two of its points is not quite where the pictures
 * have it. */
const INTO_M = 0.4;
/** The same for the blocks, which stand on coarser ground. */
const BLOCKS_INTO_M = 3;

const code = `
uniform highp sampler2D groundNear, groundFar;
uniform vec3 groundNearAt, groundFarAt;
uniform float groundTimes;
float groundIn(highp sampler2D picture, vec2 part) {
  vec2 size = vec2(textureSize(picture, 0));
  // Its first row is the south edge.
  vec2 at = clamp(vec2(part.x, 1.0 - part.y) * size - 0.5, vec2(0.0), size - 1.001);
  ivec2 low = ivec2(at);
  vec2 past = at - vec2(low);
  return mix(
    mix(texelFetch(picture, low, 0).r, texelFetch(picture, low + ivec2(1, 0), 0).r, past.x),
    mix(texelFetch(picture, low + ivec2(0, 1), 0).r, texelFetch(picture, low + ivec2(1, 1), 0).r, past.x),
    past.y);
}
float groundAt(vec2 place) {
  vec2 part = (place - groundNearAt.xy) * groundNearAt.z;
  bool isNear = all(greaterThan(part, vec2(0.0))) && all(lessThan(part, vec2(1.0)));
  return groundTimes * (isNear ? groundIn(groundNear, part)
    : groundIn(groundFar, (place - groundFarAt.xy) * groundFarAt.z));
}
`;
const world = (place: string) => `(modelMatrix * vec4(${place}, 1.0)).xz`;

/** What lifts a vertex; `transformed` is its place in its mesh. */
const lifts = {
  building: (also = '') => `{
    float groundUp = length(modelMatrix[1].xyz);
    vec2 foot_ = ${FOOT} / ${FOOT_PARTS}.0;
    float groundFloor = groundAt(${world('vec3(foot_.x, 0.0, foot_.y)')});
    float groundDrop = 0.0;
    if (position.y < ${FOOT_M})
      groundDrop = max(0.0, groundFloor - groundAt(${world('vec3(position.x, 0.0, position.z)')})) + ${INTO_M};
    groundDrop /= groundUp;
    transformed.y += groundFloor / groundUp - groundDrop;
    ${also}
  }`,
  blocks: () => `{
    float groundFloor = groundAt(${world('vec3(transformed.x, 0.0, transformed.z)')});
    if (facing.w < 0.001) groundFloor -= ${BLOCKS_INTO_M}.0;
    transformed.y += groundFloor / length(modelMatrix[1].xyz);
  }`,
  sheet: () => `transformed.y += groundAt(${world('transformed')}) / length(modelMatrix[1].xyz);`,
};
/** The sheet's triangles are not those of the map's ground, and dip under it by some decimetres. So the
 * sheet is drawn where it is, with the depth of a place so much nearer to the eye. */
const nearer = `#include <project_vertex>
  {
    float away = length(mvPosition.xyz);
    vec4 nearer = projectionMatrix * vec4(mvPosition.xyz * (1.0 - (1.0 + 0.004 * away) / away), 1.0);
    gl_Position.z = nearer.z / nearer.w * gl_Position.w;
  }`;
/** The windows of a wall whose feet go down stay where they are. */
const windows: Record<string, string> = {
  facades: 'vWindowInfo.y -= groundDrop; vPlace.y -= groundDrop;',
  walls: 'vWindowAt.y -= groundDrop / 3.0;',
};

/** Below its floor a facade is a plain wall: the Model city's windows know no such height. */
const plinth = `if (vPlace.y < 0.0) diffuseColor.rgb = vColor.rgb * 0.7;
#include <alphamap_fragment>`;

/** Of each building of a tile, the middle of its outline: east and south, metres. */
export function feetOf(meshes: readonly TileMesh[], buildings: number) {
  const box = new Float32Array(buildings * 4).map((_, i) => (i % 4 < 2 ? Infinity : -Infinity));
  for (const { positions, index, owner } of meshes)
    owner?.forEach((of, t) => {
      for (let k = t * 3; k < t * 3 + 3; k++) {
        const x = positions[index[k]! * 3]!,
          z = positions[index[k]! * 3 + 2]!,
          b = of * 4;
        if (x < box[b]!) box[b] = x;
        if (z < box[b + 1]!) box[b + 1] = z;
        if (x > box[b + 2]!) box[b + 2] = x;
        if (z > box[b + 3]!) box[b + 3] = z;
      }
    });
  const feet = new Float32Array(buildings * 2);
  for (let b = 0; b < buildings; b++) {
    feet[b * 2] = (box[b * 4]! + box[b * 4 + 2]!) / 2;
    feet[b * 2 + 1] = (box[b * 4 + 1]! + box[b * 4 + 3]!) / 2;
  }
  return feet;
}
/** The attribute `FOOT` of a mesh: that of its building, or, of no building, a vertex's own place. */
export function footOfVertices(
  { positions, index, owner }: Pick<TileMesh, 'positions' | 'index' | 'owner'>,
  feet: Float32Array,
) {
  const out = new Int16Array((positions.length / 3) * 2);
  if (owner)
    for (let i = 0; i < index.length; i++) {
      const v = index[i]! * 2,
        b = owner[Math.floor(i / 3)]! * 2;
      out[v] = feet[b]! * FOOT_PARTS;
      out[v + 1] = feet[b + 1]! * FOOT_PARTS;
    }
  else
    for (let v = 0; v < out.length; v += 2) {
      out[v] = positions[v * 1.5]! * FOOT_PARTS;
      out[v + 1] = positions[v * 1.5 + 2]! * FOOT_PARTS;
    }
  return out;
}

/** The same for what stands about one place. */
export const footOfAll = ({ x, y }: { x: number; y: number }, count: number) =>
  Int16Array.from({ length: 2 * count }, (_, i) => (i % 2 ? y : x) * FOOT_PARTS);

/** Where a picture that is `sizeM` across or up to twice that lies about a place, on the map (the world 1
 * across). It grows by doubling and moves by whole points, so that the ground between them does not swim
 * as the view moves. */
export function boundsAbout(
  { lon, lat }: { lon: number; lat: number },
  sizeM: number,
  points: number,
): [number, number, number, number] {
  const { x, y } = middleOf({ lon, lat });
  const size = 2 ** Math.ceil(Math.log2(sizeM / (metresPerPixel({ lat, zoom: 0 }) * 512)));
  const step = size / points;
  const [minX, minY] = [x, y].map((at) => (Math.round(at / SIDE / step) - points / 2) * step) as [
    number,
    number,
  ];
  return [minX, minY, minX + size, minY + size];
}

/** A picture in a scene about a tile: where its north-west corner is there, and one over its side. The
 * scene may stand in another copy of the world. */
export function placeIn(origin: TileId, [minX, minY, maxX]: readonly number[]) {
  const { sideM } = frameOf(origin);
  const round = SIDE * sideM;
  const east = (minX! + maxX!) / 2 - (origin.x + 0.5) / SIDE;
  const half = (maxX! - minX!) / 2;
  return new Vector3(
    (east - Math.round(east) - half) * round,
    (minY! - (origin.y + 0.5) / SIDE) * round,
    1 / (2 * half * round),
  );
}

interface Range {
  least: number;
  most: number;
}

/** Points to a side of each picture, and how wide the coarse one is at least, metres: to the last blocks
 * on both sides (footprint.ts). */
const POINTS = 2048;
const FAR_SIZE_M = 18_000;
/** The fine one is at least so many times as wide as the view is in its middle. */
const NEAR_WIDE = 2.2;
const NEAR_LEAST_M = 900;
/** A tile's ground is asked for at so many points to a side, for what of it is in view; and so much is
 * added for what lies between, metres. */
const ASKED = 5;
const BETWEEN_M = 60;

export class Ground {
  readonly uniforms = {
    groundNear: { value: null as unknown },
    groundFar: { value: null as unknown },
    groundNearAt: { value: new Vector3(0, 0, 1) },
    groundFarAt: { value: new Vector3(0, 0, 1) },
    groundTimes: { value: 1 },
  };
  private targets?: { near: WebGLRenderTarget; far: WebGLRenderTarget };
  private bounds?: { near: number[]; far: number[] };
  private lat = 0;
  private readonly ranges = new Map<string, Range>();
  private readonly lifted = new Map<Material, Material>();
  /** Counts the changes of the ground itself: shadows are drawn anew for them. */
  version = 0;

  constructor(
    private readonly map: Pick<
      GlMap,
      'getCenter' | 'getZoom' | 'getCanvas' | 'queryTerrainElevation'
    >,
  ) {}

  /** The map knows another ground than before. */
  changed() {
    this.version++;
    this.ranges.clear();
  }

  /** Has the map draw its ground into the pictures; before a frame, in a layer's `prerender`. */
  draw(renderer: WebGLRenderer, { renderTerrainHeightMap: drawInto }: CustomRenderMethodInput) {
    if (!drawInto) return;
    const { lng: lon, lat } = this.map.getCenter();
    const { clientWidth, clientHeight } = this.map.getCanvas();
    const wide =
      Math.max(clientWidth, clientHeight) *
      metresPerPixel({ lat, zoom: this.map.getZoom() }) *
      NEAR_WIDE;
    const nearM = Math.min(FAR_SIZE_M / 2, Math.max(NEAR_LEAST_M, wide));
    const targets = (this.targets ??= this.makeTargets(renderer));
    this.lat = lat;
    this.bounds = {
      near: boundsAbout({ lon, lat }, nearM, POINTS),
      far: boundsAbout({ lon, lat }, FAR_SIZE_M, POINTS),
    };
    for (const name of ['near', 'far'] as const) {
      const { __webglTexture: texture } = renderer.properties.get(targets[name].texture) as {
        __webglTexture: WebGLTexture;
      };
      const bounds = this.bounds[name] as [number, number, number, number];
      drawInto({ texture, width: POINTS, height: POINTS, bounds });
    }
  }

  private makeTargets(renderer: WebGLRenderer) {
    const made = () => {
      const target = new WebGLRenderTarget(POINTS, POINTS, {
        ...{ format: RedFormat, type: FloatType, depthBuffer: false },
        ...{ minFilter: NearestFilter, magFilter: NearestFilter },
      });
      renderer.initRenderTarget(target);
      return target;
    };
    const targets = { near: made(), far: made() };
    renderer.resetState();
    this.uniforms.groundNear.value = targets.near.texture;
    this.uniforms.groundFar.value = targets.far.texture;
    return targets;
  }

  /** Before a scene about a tile is drawn. */
  setFor(origin: TileId) {
    if (!this.bounds) return;
    const { groundNearAt, groundFarAt, groundTimes } = this.uniforms;
    groundNearAt.value.copy(placeIn(origin, this.bounds.near));
    groundFarAt.value.copy(placeIn(origin, this.bounds.far));
    groundTimes.value = this.times(origin);
  }
  /** The map draws heights to the scale of the middle of the view, the scene to that of its own tile. */
  private times(origin: TileId) {
    return Math.cos(frameOf(origin).lat * RAD) / Math.cos(this.lat * RAD);
  }

  /** How high the ground is in the middle of the view, metres in a scene about a tile. */
  middle(origin: TileId) {
    this.lat = this.map.getCenter().lat;
    return (this.map.queryTerrainElevation(this.map.getCenter()) ?? 0) * this.times(origin);
  }

  /** The lowest and the highest ground of a square of the map's grid. */
  rangeOf({ z, x, y }: { z: number; x: number; y: number }): Range {
    const key = `${z}/${x}/${y}`;
    const known = this.ranges.get(key);
    if (known) return known;
    const range = { least: Infinity, most: -Infinity };
    for (let i = 0; i < ASKED; i++)
      for (let j = 0; j < ASKED; j++) {
        const lng = ((x + i / (ASKED - 1)) / 2 ** z) * 360 - 180;
        const south = Math.PI * (1 - (2 * (y + j / (ASKED - 1))) / 2 ** z);
        const lat = Math.atan(Math.sinh(south)) / RAD;
        const high = this.map.queryTerrainElevation({ lng, lat }) ?? 0;
        range.least = Math.min(range.least, high - BETWEEN_M);
        range.most = Math.max(range.most, high + BETWEEN_M);
      }
    this.ranges.set(key, range);
    return range;
  }

  /** Has a mesh's sphere, `reach` about its middle on level ground, hold it where it is drawn. `up` is
   * the mesh's own scale upwards. */
  lift(sphere: Sphere, reach: number, up: number, range: Range) {
    sphere.center.y = (range.least + range.most) / 2 / up;
    sphere.radius = reach + (range.most - range.least) / 2;
  }

  /** Has a material draw what it draws on the ground. `like`: a building, with its feet; blocks; or a
   * sheet that lies on it. */
  stand<M extends Material>(material: M, like: keyof typeof lifts = 'building', name = ''): M {
    if (this.lifted.has(material)) return material;
    this.lifted.set(material, material);
    const usual = material.onBeforeCompile.bind(material);
    const key = material.customProgramCacheKey();
    material.onBeforeCompile = (shader, renderer) => {
      usual(shader, renderer);
      Object.assign(shader.uniforms, this.uniforms);
      const attribute = like === 'building' ? `attribute vec2 ${FOOT};\n` : '';
      const lift = lifts[like](windows[name]);
      shader.vertexShader =
        attribute +
        code +
        (material instanceof ShaderMaterial
          ? shader.vertexShader.replace(
              /gl_Position = projectionMatrix \* modelViewMatrix \* vec4\(position, 1\.0\);/,
              `vec3 transformed = position;\n${lift}\n#include <project_vertex>`,
            )
          : shader.vertexShader.replace(
              '#include <project_vertex>',
              `${lift}\n${like === 'sheet' ? nearer : '#include <project_vertex>'}`,
            ));
      if (name === 'facades')
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <alphamap_fragment>',
          plinth,
        );
    };
    material.customProgramCacheKey = () => `ground ${like} ${name} ${key}`;
    return material;
  }

  /** What the sun's shadows are drawn with. */
  readonly depth = this.stand(new MeshDepthMaterial());

  dispose() {
    this.targets?.near.dispose();
    this.targets?.far.dispose();
    this.targets = undefined;
  }
}
