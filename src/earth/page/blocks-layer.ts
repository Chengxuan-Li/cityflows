/** The town from afar: its built ground as low blocks (../build/blocks.ts) in the roof and wall tones
 * of the place's rules, in the light and the haze of the buildings (town-layer.ts), below which it is
 * drawn. It comes as the view nears a town, and each part goes when its buildings stand
 * (handover.ts). It borrows the renderer of the buildings' layer. */
import type { CustomLayerInterface, CustomRenderMethodInput, Map as GlMap } from 'maplibre-gl';
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  Fog,
  Group,
  type Material,
  Mesh,
  MeshLambertMaterial,
  PerspectiveCamera,
  Scene,
  type ShaderMaterial,
  Sphere,
  Vector3,
  Vector4,
  type WebGLRenderer,
} from 'three';
import { unitOf, type Blocks } from '../build/blocks';
import { frameOf, tileAt, type Rules, type TileId } from '../contract';
import { EXTENT } from '../tiles/shapes';
import { mean } from '../build/mix';
import { farLook, type Tone } from './far-look';
import { coarseKey, furthestBlocksM, type CoarseId } from './footprint';
import { BLOCKS_Z, blocksAt, Handover } from './handover';
import { HAZE, hazeOf, hazeOver, skyLight, sunLight } from './light';
import { lookFrom, viewFrom, type TownLayer } from './town-layer';

/** The most colours of roofs of one kind. */
const TONES = 16;
/** A little under the buildings that rise in it, so that its roofs are not in theirs. */
const UNDER = 0.94;

const uniforms = () => ({
  whole: { value: 0 },
  heights: { value: [8, 14] as [number, number] },
  wall: { value: new Color() },
  middle: { value: new Color() },
  houses: { value: tonesOf([]) },
  large: { value: tonesOf([]) },
});

/** Colours in linear light, each with where its share ends; what is left over repeats the last. */
function tonesOf(tones: readonly Tone[]): Vector4[] {
  let sum = 0;
  const list = tones.slice(0, TONES).map(([colour, share]) => {
    const { r, g, b } = new Color(colour);
    return new Vector4(r, g, b, (sum += share));
  });
  while (list.length < TONES) list.push(list.at(-1)?.clone() ?? new Vector4(0.4, 0.3, 0.25, 1));
  for (const tone of list) if (tone.w >= sum - 1e-6) tone.w = 2;
  return list;
}

/** One a tile, for its covers, and for whether each block is one house; three compiles them once. */
function blocksMaterial(
  own: ReturnType<typeof uniforms>,
  covers = new Vector4(),
  { z }: Pick<CoarseId, 'z'> = { z: BLOCKS_Z },
) {
  const material = new MeshLambertMaterial();
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, own, {
      covers: { value: covers },
      each: { value: z === BLOCKS_Z ? 0 : 1 },
    });
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec4 facing;
        attribute vec4 block;
        uniform vec2 heights;
        varying vec4 vBlock;
        varying vec3 vPlace;
        varying vec2 vQuarter;`,
      )
      .replace(
        '#include <begin_vertex>',
        `float many = fract(block.z * 7.0 + 0.13);
        vec3 transformed = vec3(position.x, 0.0, position.y);
        float high = block.w > 0.0
          ? block.w * 255.0
          : mix(heights.x, heights.y, block.x) * (0.86 + 0.28 * many);
        transformed.y = step(0.001, facing.w) * ${UNDER.toFixed(2)} * high;
        vBlock = vec4(block.xyz, step(0.5, facing.y));
        vPlace = vec3(position.x * length(modelMatrix[0].xyz), transformed.y,
          position.y * length(modelMatrix[2].xyz));
        vQuarter = position.xy;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec4 covers;
        uniform float whole;
        uniform float each;
        uniform vec3 wall;
        uniform vec3 middle;
        uniform vec4 houses[${TONES}];
        uniform vec4 large[${TONES}];
        varying vec4 vBlock;
        varying vec3 vPlace;
        varying vec2 vQuarter;
        float drawn(vec3 at) {
          at = fract(at * 0.1031);
          at += dot(at, at.zyx + 31.32);
          return fract((at.x + at.y) * at.z);
        }
        float sieve(vec2 at) {
          return fract(52.9829189 * fract(dot(floor(at), vec2(0.06711056, 0.00583715))));
        }
        vec3 roofOf(float by, bool isLarge) {
          for (int i = 0; i < ${TONES}; i++) {
            vec4 tone = isLarge ? large[i] : houses[i];
            if (by < tone.w) return tone.rgb;
          }
          return houses[0].rgb;
        }`,
      )
      .replace(
        '#include <color_fragment>',
        `vec4 side = vQuarter.x > 0.0 ? vec4(0.0, 1.0, 0.0, 1.0) : vec4(1.0, 0.0, 1.0, 0.0);
        side *= vQuarter.y > 0.0 ? vec4(0.0, 0.0, 1.0, 1.0) : vec4(1.0, 1.0, 0.0, 0.0);
        if (sieve(gl_FragCoord.xy) >= dot(side, covers) * whole) discard;
        // A house is a plain one, of one tone. A row is drawn as the houses it stands for: along its
        // longest wall, each a roof with a light and a dark side; close up, where that would be a
        // pattern, it is one block of one tone too.
        float turn = vBlock.y * 1.5707963;
        vec2 across = vec2(cos(turn), sin(turn));
        vec2 at = vec2(dot(vPlace.xz, across), dot(vPlace.xz, vec2(-across.y, across.x)));
        vec2 size = mix(vec2(11.0, 13.0), vec2(26.0, 26.0), step(0.5, vBlock.x));
        float number = floor(vBlock.z * 255.0 + 0.5);
        // The rows are shifted against each other, and a lane is between two roofs.
        at.x += size.x * drawn(vec3(floor(at.y / size.y), number, 2.0));
        vec2 cell = floor(at / size);
        vec2 edge = min(fract(at / size), 1.0 - fract(at / size)) * size;
        float fine = max(length(dFdx(vPlace.xz)), length(dFdy(vPlace.xz)));
        float lane = (1.0 - smoothstep(0.5, 0.5 + max(0.2, fine), min(edge.x, edge.y)))
          * clamp(1.6 - fine, 0.0, 1.0);
        float rows = (1.0 - each) * smoothstep(1.2, 2.4, fine);
        vec3 roof = roofOf(drawn(vec3(cell, number)), drawn(vec3(cell.yx, number + 3.0)) < vBlock.x);
        float slope = (fract(at.y / size.y) < 0.5 ? 1.07 : 0.9);
        roof *= mix(slope, 1.0, vBlock.x) * (0.94 + 0.12 * drawn(vec3(cell, number + 9.0)));
        roof *= 1.0 - 0.35 * lane;
        vec3 one = roofOf(drawn(vec3(number, 4.0, 1.0)), drawn(vec3(1.0, number, 7.0)) < vBlock.x);
        // From afar the houses of a town are nearer to one tone than single roofs are.
        roof = mix(middle, mix(one, roof, rows), each > 0.5 ? 0.8 : 0.68);
        // Rows of windows are a darker wall from afar.
        float shade = 0.76 + 0.12 * drawn(vec3(number, 5.0, 3.0));
        vec3 side_ = wall * mix(shade + 0.1, shade, rows);
        diffuseColor.rgb = mix(side_, roof, vBlock.w);`,
      );
  };
  return material;
}

export class BlocksLayer implements CustomLayerInterface {
  readonly id = 'town-blocks';
  readonly type = 'custom' as const;
  readonly renderingMode = '3d' as const;

  private map?: GlMap;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera();
  private readonly fog = new Fog(HAZE);
  private readonly haze = hazeOver(this.fog);
  private readonly own = uniforms();
  private readonly material = blocksMaterial(this.own);
  private readonly tiles = new Map<string, { tile: CoarseId; mesh: Mesh; covers: Vector4 }>();
  private readonly handover = new Handover();
  private compiled: 'no' | 'asked' | 'yes' = 'no';
  private last = 0;

  /** Told of the blocks that are not needed any more, the buildings of their tile being there. */
  onSpent?: (tile: CoarseId) => void;

  constructor(private readonly town: TownLayer) {
    this.scene.add(skyLight(), sunLight(), this.haze);
    this.scene.fog = this.fog;
    this.camera.matrixAutoUpdate = false;
  }

  onAdd(map: GlMap) {
    this.map = map;
  }

  onRemove() {
    for (const { tile } of [...this.tiles.values()]) this.remove(tile);
    this.material.dispose();
    this.haze.geometry.dispose();
    (this.haze.material as ShaderMaterial).dispose();
  }

  setRules(rules: Rules) {
    const look = farLook(rules);
    const { heights, wall, middle, houses, large } = this.own;
    heights.value = [look.houseM, look.largeM];
    wall.value.set(look.wall);
    middle.value.set(mean(...look.houses));
    houses.value = tonesOf(look.houses);
    large.value = tonesOf(look.large);
    this.map?.triggerRepaint();
  }

  add(tile: CoarseId, { place, facing, block, index }: Blocks) {
    this.remove(tile);
    const geometry = new BufferGeometry();
    const faces = new BufferAttribute(facing, 4, true);
    geometry.setAttribute('position', new BufferAttribute(place, 2));
    geometry.setAttribute('normal', faces);
    geometry.setAttribute('facing', faces);
    geometry.setAttribute('block', new BufferAttribute(block, 4, true));
    geometry.setIndex(new BufferAttribute(index, 1));
    geometry.boundingSphere = new Sphere(new Vector3(), EXTENT * Math.SQRT1_2 + 20);
    const drop = function (this: BufferAttribute) {
      this.array = new (this.array.constructor as Uint32ArrayConstructor)(0);
    };
    for (const attribute of [...Object.values(geometry.attributes), geometry.index!])
      (attribute as BufferAttribute).onUpload(drop);
    const covers = new Vector4();
    const mesh = new Mesh(geometry, blocksMaterial(this.own, covers, tile));
    const key = coarseKey(tile);
    this.scene.add(mesh);
    this.tiles.set(key, { tile, mesh, covers });
    this.handover.has(tile);
    this.map?.triggerRepaint();
  }

  remove(tile: CoarseId) {
    const key = coarseKey(tile);
    const shown = this.tiles.get(key);
    if (!shown) return;
    this.scene.remove(shown.mesh);
    shown.mesh.geometry.dispose();
    (shown.mesh.material as Material).dispose();
    this.tiles.delete(key);
    this.handover.has(tile, false);
  }

  report() {
    let triangles = 0;
    for (const { mesh } of this.tiles.values()) triangles += mesh.geometry.index!.count / 3;
    return { tiles: this.tiles.size, triangles };
  }

  private compile(renderer: WebGLRenderer) {
    this.compiled = 'asked';
    const one = new BufferGeometry();
    const of = (n: number) => new BufferAttribute(new Float32Array(n * 3), n);
    for (const [name, n] of [
      ['position', 2],
      ['normal', 4],
      ['facing', 4],
      ['block', 4],
    ] as const)
      one.setAttribute(name, of(n));
    const each = new Group().add(new Mesh(one, this.material), this.haze.clone());
    void renderer.compileAsync(each, this.camera, this.scene).then(() => {
      one.dispose();
      this.compiled = 'yes';
      this.map?.triggerRepaint();
    });
  }

  render(_gl: unknown, { defaultProjectionData }: CustomRenderMethodInput) {
    const { map, town } = this;
    const renderer = town.drawsWith;
    if (!map || !renderer) return;
    if (this.compiled === 'no') this.compile(renderer);
    if (defaultProjectionData.projectionTransition > 0) return;
    const now = performance.now();
    const ms = Math.min(50, now - this.last);
    this.last = now;
    const zoom = map.getZoom();
    const changes = this.handover.step(zoom, ms, town.standing(), (key, up) => town.setUp(key, up));
    if (changes) map.triggerRepaint();
    for (const tile of this.handover.spent) this.onSpent?.(tile);
    this.own.whole.value = blocksAt(zoom);
    if (this.compiled !== 'yes' || !this.own.whole.value) return;
    const seen = [...this.tiles].filter(([key, { mesh, covers }]) => {
      const quarters = this.handover.covers(key);
      covers.fromArray(quarters as number[]);
      mesh.visible = quarters.some((cover) => cover > 0);
      return mesh.visible;
    });
    // The buildings' layer draws the haze over the ground once it draws anything.
    this.haze.visible = !town.isSeen;
    if (!seen.length && !this.haze.visible) return;
    (this.haze.material as ShaderMaterial).uniforms.whole!.value = this.own.whole.value;
    const centre = map.getCenter();
    const origin = tileAt(centre.lng, centre.lat);
    for (const [, { tile, mesh }] of seen) placeCoarse(mesh, tile, origin);
    const view = viewFrom(defaultProjectionData.mainMatrix as unknown as number[], centre, origin);
    const eye = lookFrom(this.camera, view);
    Object.assign(this.fog, hazeOf(eye.y, eye.distanceTo(view.target), furthestBlocksM));
    this.haze.position.set(view.target.x, 0, view.target.z);
    const canvas = map.getCanvas();
    renderer.resetState();
    renderer.setViewport(0, 0, canvas.width, canvas.height);
    renderer.render(this.scene, this.camera);
    renderer.resetState();
  }
}

/** Stands a coarse tile's mesh, whose units are the tile's, in a scene about `origin`, in metres. */
function placeCoarse(mesh: Mesh, { z, x, y }: CoarseId, origin: TileId) {
  const { sideM } = frameOf(origin);
  const fine = 2 ** (14 - z);
  const round = 2 ** 14;
  const east = ((x + 0.5) * fine - 0.5 - origin.x + round * 1.5) % round;
  const unit = (sideM * fine) / EXTENT;
  mesh.position.set((east - round / 2) * sideM, 0, ((y + 0.5) * fine - 0.5 - origin.y) * sideM);
  // A metre is another length on the map at another latitude.
  mesh.scale.set(unit, unit / unitOf({ z, x, y }), unit);
}
