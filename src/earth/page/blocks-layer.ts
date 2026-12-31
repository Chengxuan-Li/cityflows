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
import { farLook, SIZES, type Tone } from './far-look';
import { coarseKey, furthestBlocksM, type CoarseId } from './footprint';
import { blocksAt, Handover, HOUSES_Z, tintedAt } from './handover';
import { HAZE, hazeOf, hazeOver, skyLight, sunLight } from './light';
import type { Ground } from './ground';
import { lookFrom, viewFrom, type TownLayer } from './town-layer';
import { Woods, type Coming } from './woods';

/** The most colours of roofs of one kind. */
const TONES = 16;
/** A little under the buildings that rise in it, so that its roofs are not in theirs. */
const UNDER = 0.94;
/** So many tiles go to the graphics card in one frame. */
const SENT_AT_ONCE = 2;

const uniforms = () => ({
  heights: { value: [8, 14] as [number, number] },
  wall: { value: new Color() },
  /** The tone of the ground's tint, and how much of it the blocks have (handover.ts `tintedAt`). */
  tint: { value: new Color() },
  tinted: { value: 0 },
  /** Of each size (far-look.ts `SIZES`): the mean of its roofs, and their tones one size after the other. */
  middles: { value: SIZES.map(() => new Color()) },
  roofs: { value: SIZES.flatMap(() => tonesOf([])) },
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
  { z }: Pick<CoarseId, 'z'> = { z: HOUSES_Z - 1 },
  ground?: Ground,
) {
  const material = new MeshLambertMaterial();
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, own, {
      covers: { value: covers },
      each: { value: z === HOUSES_Z ? 1 : 0 },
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
        // What of its height is not mapped is the rules'.
        float high = mix(mix(heights.x, heights.y, min(1.0, 2.0 * block.x)) * (0.86 + 0.28 * many),
          block.w * 255.0, max(0.0, facing.w * 127.0 - 1.0) / 126.0);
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
        uniform float each;
        uniform vec3 wall;
        uniform vec3 tint;
        uniform float tinted;
        uniform vec3 middles[${SIZES.length}];
        uniform vec4 roofs[${SIZES.length * TONES}];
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
        // Between two sizes some have the roofs of the one, and some of the other.
        int sizeOf(float by) {
          return int(clamp(floor(2.0 * vBlock.x + by), 0.0, 2.0));
        }
        vec3 roofOf(float by, int kind) {
          for (int i = kind * ${TONES}; i < (kind + 1) * ${TONES}; i++)
            if (by < roofs[i].w) return roofs[i].rgb;
          return middles[kind];
        }`,
      )
      .replace(
        '#include <color_fragment>',
        `vec4 side = vQuarter.x > 0.0 ? vec4(0.0, 1.0, 0.0, 1.0) : vec4(1.0, 0.0, 1.0, 0.0);
        side *= vQuarter.y > 0.0 ? vec4(0.0, 0.0, 1.0, 1.0) : vec4(1.0, 1.0, 0.0, 0.0);
        if (sieve(gl_FragCoord.xy) >= dot(side, covers)) discard;
        // A house is a plain one, of one tone. A row is drawn as the houses it stands for: along its
        // longest wall, each a roof with a light and a dark side; close up, where that would be a
        // pattern, it is one block of one tone too.
        float turn = vBlock.y * 1.5707963;
        vec2 across = vec2(cos(turn), sin(turn));
        vec2 at = vec2(dot(vPlace.xz, across), dot(vPlace.xz, vec2(-across.y, across.x)));
        float large = min(1.0, 2.0 * vBlock.x);
        vec2 size = mix(vec2(11.0, 13.0), vec2(26.0, 26.0), step(0.5, large));
        float number = floor(vBlock.z * 255.0 + 0.5);
        // The rows are shifted against each other, and a lane is between two roofs.
        at.x += size.x * drawn(vec3(floor(at.y / size.y), number, 2.0));
        vec2 cell = floor(at / size);
        vec2 edge = min(fract(at / size), 1.0 - fract(at / size)) * size;
        float fine = max(length(dFdx(vPlace.xz)), length(dFdy(vPlace.xz)));
        float lane = (1.0 - smoothstep(0.5, 0.5 + max(0.2, fine), min(edge.x, edge.y)))
          * clamp(1.6 - fine, 0.0, 1.0);
        float rows = (1.0 - each) * smoothstep(1.2, 2.4, fine);
        int kind = sizeOf(drawn(vec3(cell.yx, number + 3.0)));
        vec3 roof = roofOf(drawn(vec3(cell, number)), kind);
        float slope = (fract(at.y / size.y) < 0.5 ? 1.07 : 0.9);
        roof *= mix(slope, 1.0, large) * (0.94 + 0.12 * drawn(vec3(cell, number + 9.0)));
        roof *= 1.0 - 0.35 * lane;
        int itsKind = sizeOf(drawn(vec3(1.0, number, 7.0)));
        vec3 one = roofOf(drawn(vec3(number, 4.0, 1.0)), itsKind);
        // From afar the houses of a town are nearer to one tone than single roofs are.
        roof = mix(middles[rows > 0.5 ? kind : itsKind], mix(one, roof, rows), each > 0.5 ? 0.8 : 0.68);
        // Rows of windows, and the shadows that houses cast on each other, are a darker wall from afar.
        float shade = 0.4 + 0.12 * drawn(vec3(number, 5.0, 3.0));
        vec3 side_ = wall * mix(shade + 0.1, shade, rows);
        // In the tint's tone a roof is still lighter or darker than others.
        const vec3 LIGHT = vec3(0.2126, 0.7152, 0.0722);
        float lighter = dot(roof, LIGHT) / dot(middles[rows > 0.5 ? kind : itsKind], LIGHT);
        roof = mix(roof, tint * clamp(lighter, 0.7, 1.3), tinted);
        side_ = mix(side_, tint * 0.8, tinted);
        diffuseColor.rgb = mix(side_, roof, vBlock.w);`,
      );
  };
  return ground?.stand(material, 'blocks') ?? material;
}

/** What takes the place of the blocks near by: this page's buildings, or the town in the app's scene
 * (../scene/rising.ts). */
type Buildings = Pick<TownLayer, 'standing' | 'setUp'>;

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
  private readonly material: Material;
  private readonly tiles = new Map<string, { tile: CoarseId; mesh: Mesh; covers: Vector4 }>();
  /** The tiles that are not on the graphics card yet: they do not count as there. */
  private readonly unsent = new Set<string>();
  private readonly handover = new Handover();
  private compiled: 'no' | 'asked' | 'yes' = 'no';
  private last = 0;

  /** The tiles where a flight ends: their buildings stand before the camera is as near as others need. */
  landing: ReadonlySet<string> = new Set();
  private readonly woods = new Woods();
  /** Told of the blocks that are not needed any more, the buildings of their tile being there. */
  onSpent?: (tile: CoarseId) => void;

  constructor(
    private readonly town: TownLayer,
    /** The app's scene, where it draws the town: what of it stands, and whether it hides the map whole.
     * Then the blocks are kept, but not drawn: who zooms out finds them there. */
    private readonly app: () => { town: Buildings; covers: boolean } | undefined = () => undefined,
    /** For the trees of the woods. */
    private readonly coming: () => Coming = () => ({ pending: 0 }),
  ) {
    this.material = blocksMaterial(this.own, undefined, undefined, town.terrain);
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
    const { heights, wall, tint, middles, roofs } = this.own;
    heights.value = [look.houseM, look.largeM];
    wall.value.set(look.wall);
    tint.value.set(look.ground);
    middles.value = SIZES.map((size) => new Color(mean(...look.roofs[size])));
    roofs.value = SIZES.flatMap((size) => tonesOf(look.roofs[size]));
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
    const mesh = new Mesh(geometry, blocksMaterial(this.own, covers, tile, this.town.terrain));
    const key = coarseKey(tile);
    this.scene.add(mesh);
    this.tiles.set(key, { tile, mesh, covers });
    this.unsent.add(key);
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
    this.unsent.delete(key);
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

  /** Sends the next tiles to the graphics card, ahead of when they are seen: in the first frame that
   * draws them, all of them would be a long one. */
  private send(renderer: WebGLRenderer) {
    const next = [...this.unsent].slice(0, SENT_AT_ONCE).map((key) => this.tiles.get(key)!);
    if (!next.length) return;
    // The haze too, with none of it there: a shader's first use waits for all the card has to do.
    this.haze.visible = true;
    (this.haze.material as ShaderMaterial).uniforms.whole!.value = 0;
    for (const { mesh } of this.tiles.values()) mesh.visible = false;
    for (const { mesh, covers } of next) {
      // Drawn with none of it covered, which puts nothing in the picture.
      covers.set(0, 0, 0, 0);
      mesh.visible = true;
      mesh.frustumCulled = false;
    }
    renderer.resetState();
    renderer.render(this.scene, this.camera);
    renderer.resetState();
    for (const { tile, mesh } of next) {
      mesh.frustumCulled = true;
      this.unsent.delete(coarseKey(tile));
      this.handover.has(tile);
    }
    this.map?.triggerRepaint();
  }

  render(_gl: unknown, { defaultProjectionData }: CustomRenderMethodInput) {
    const { map, town } = this;
    const renderer = town.drawsWith;
    if (!map || !renderer) return;
    if (this.compiled === 'no') this.compile(renderer);
    if (this.compiled === 'yes') this.send(renderer);
    if (defaultProjectionData.projectionTransition > 0) return;
    const now = performance.now();
    const ms = Math.min(50, now - this.last);
    this.last = now;
    const zoom = map.getZoom();
    const app = this.app();
    const buildings = app?.town ?? town;
    const setUp = (key: string, up: boolean) => buildings.setUp(key, up);
    const changes = this.handover.step(zoom, ms, buildings.standing(), setUp, this.landing);
    const { near } = this.handover;
    town.woods = this.woods.stand(now, near, zoom, this.coming());
    // They wait for a time too, not for tiles alone.
    if (near && !town.woods) map.triggerRepaint();
    if (changes) map.triggerRepaint();
    for (const tile of this.handover.spent) this.onSpent?.(tile);
    if (this.compiled !== 'yes' || app?.covers) return;
    this.own.tinted.value = tintedAt(zoom);
    let most = blocksAt(zoom);
    const seen = [...this.tiles].filter(([key, { tile, mesh, covers }]) => {
      mesh.visible = false;
      if (this.unsent.has(key)) return false;
      const allowed = this.handover.allows(tile, zoom);
      most = Math.max(most, allowed);
      const quarters = this.handover.covers(key).map((cover) => cover * allowed);
      covers.fromArray(quarters);
      mesh.visible = quarters.some((cover) => cover > 0);
      return mesh.visible;
    });
    if (!most) return;
    // The buildings' layer draws the haze over the ground once it draws anything.
    this.haze.visible = !town.isSeen && !town.terrain;
    if (!seen.length && !this.haze.visible) return;
    (this.haze.material as ShaderMaterial).uniforms.whole!.value = most;
    const centre = map.getCenter();
    const origin = tileAt(centre.lng, centre.lat);
    for (const [, { tile, mesh }] of seen) placeCoarse(mesh, tile, origin, town.terrain);
    town.terrain?.setFor(origin);
    const view = viewFrom(
      defaultProjectionData.mainMatrix as unknown as number[],
      centre,
      origin,
      town.terrain?.middle(origin),
    );
    const eye = lookFrom(this.camera, view);
    Object.assign(
      this.fog,
      hazeOf(eye.y - view.target.y, eye.distanceTo(view.target), furthestBlocksM),
    );
    this.haze.position.set(view.target.x, 0, view.target.z);
    const canvas = map.getCanvas();
    renderer.resetState();
    renderer.setViewport(0, 0, canvas.width, canvas.height);
    renderer.render(this.scene, this.camera);
    renderer.resetState();
  }
}

/** Stands a coarse tile's mesh, whose units are the tile's, in a scene about `origin`, in metres. */
function placeCoarse(mesh: Mesh, { z, x, y }: CoarseId, origin: TileId, ground?: Ground) {
  const { sideM } = frameOf(origin);
  const fine = 2 ** (14 - z);
  const round = 2 ** 14;
  const east = ((x + 0.5) * fine - 0.5 - origin.x + round * 1.5) % round;
  const unit = (sideM * fine) / EXTENT;
  mesh.position.set((east - round / 2) * sideM, 0, ((y + 0.5) * fine - 0.5 - origin.y) * sideM);
  // A metre is another length on the map at another latitude.
  mesh.scale.set(unit, unit / unitOf({ z, x, y }), unit);
  // The sphere is in the units of the tile, and grows by the largest of the scales.
  if (ground)
    ground.lift(
      mesh.geometry.boundingSphere!,
      EXTENT * Math.SQRT1_2 + 20,
      mesh.scale.y,
      ground.rangeOf({ z, x, y }),
    );
}
