// Prototype (not for main): a tile's own view as three.js objects. The buildings, the painted
// ground and the plain trees a worker sends (job-build.ts), made, changed and let go of.
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  ConeGeometry,
  DataTexture,
  DoubleSide,
  Float16BufferAttribute,
  Group,
  IcosahedronGeometry,
  InstancedMesh,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix4,
  Mesh,
  MeshLambertMaterial,
  RGFormat,
  SRGBColorSpace,
  Texture,
  Vector3,
  type Material,
  type Object3D,
} from 'three';
import { buildingMaterial } from '../../src/render3d/context';
import { mapPalettes } from '../../src/render/style';
import { latticeUnit } from '../../src/geo/seed';
import { looks, vec, type Element } from '../../src/render3d/style-looks';
import type { Pick as Picked } from './assemble';
import { cutBoxes, cutGround, type Cut } from './cells';
import { groupOf, textureBytes } from './budget';
import { HOUSE_SIDES, SHARE_PX, SQUARES, missingAt, refined, type BuiltGround } from './coarse';
import type { Detail } from './detail-layer';
import { idsOf, setIds } from './ids';
import type { Placement } from './scene-frame';
import type { Packed, TileStats } from './job-build';
import type { Ground } from './layout';
import {
  paintedWalls,
  repaintSteps,
  rowTexture,
  surfaceTexture,
  townLook,
  type Painting,
} from './palette';
import type { PlacedPatch } from './patches';
import type { Programs } from './programs';
import type { Uses } from './rebuild';
import {
  tableFor,
  writeStretches,
  type LayerTable,
  type Replacement,
  type Stretches,
} from './replace';
import type { Level } from './select';
import type { Sheets } from './sheets';

/** Points of a layer's `heights` along a tile's side. */
export const GROUND_N = 65;
/** A ground mesh on the GPU: its corners and skirts at 24 bytes, and its triangles' indices; that of a
 * coarse tile with the skirts between its cells (cells.ts `cutGround`). */
const groundBytes = (coarse: boolean) =>
  (GROUND_N * GROUND_N + (coarse ? 10 : 4) * GROUND_N) * 24 +
  (26112 + (coarse ? 24 * ((GROUND_N - 1) / 4) * 6 : 0)) * 2;

/** The painted ground keeps its own colours in a drawn style, lit and shaded as the style does. */
const GROUND_ELEMENT: Element = 'other';

// The ground is painted in a pale map palette (ground.ts). In a drawn style (`CF_DRAWN`, which
// style-pass.ts defines in its variants) the paint is taken to the Model city's palette: greens to
// its lawn, darker where the paint is (woods), blues to its water, and the rest darkened so that
// open land reads as its stone ground and a carriageway as its asphalt. Snow stays white. In both
// looks the built-up ground of a coarse tile goes to the look of its towns by the share that is built
// on (coarse.ts `BuiltGround`).
const model = looks.model.palette;
// Towns as they are seen from afar. The roofs take the share the buildings cover. Of the ground
// between them some lies in the buildings' shadows and some is hidden by their walls: for buildings
// that stand anywhere, the chance to see past them is exp(-side / tan(angle)), with the walls' side
// view to the ground's area. The light is the Model look's own (style-looks.ts `modelShade`).
export const globeTown = `
uniform vec3 globeRoof, globeWall, globePlainRoof;
uniform float globeSides;
uniform sampler2D globeShares;
uniform float globeMissing[${SQUARES ** 2}];
/** How much is built on: under the tile's footprints, and what they leave out of its urban ground. */
vec2 globeBuiltAt(vec2 uv) {
  vec2 share = texture2D(globeShares, uv).rg;
  ivec2 square = clamp(ivec2(floor(uv * ${SQUARES}.0)), 0, ${SQUARES - 1});
  return vec2(share.r, min(1.0 - share.r, share.g * globeMissing[square.y * ${SQUARES} + square.x]));
}
#ifdef CF_DRAWN
vec3 globeTown(vec3 ground, vec2 parts) {
  float built = parts.x + parts.y;
  vec3 eye = normalize((styleCamera * vec4(vViewPosition, 0.0)).xyz);
  vec3 sun = normalize((styleCamera * vec4(styleSunView, 0.0)).xyz);
  // What a coarse tile leaves out is small: houses.
  float side = parts.x * globeSides + parts.y * ${HOUSE_SIDES.toFixed(4)};
  float thrown = side * length(sun.xz) / max(sun.y, 0.05) + 1e-4;
  float shadow = 1.0 - exp(-thrown);
  float hidden = 1.0 - exp(-side * length(eye.xz) / max(eye.y, 0.05));
  vec3 sky = styleSkyFill * vec3(0.8, 0.88, 1.0) * mix(0.95, 0.42, styleHdr);
  vec3 beam = styleSunColour * mix(1.12, 2.8, styleHdr);
  vec3 open = sky + beam * max(sun.y, 0.05);
  // The sun on the walls that face the eye, on the mean, where no other building keeps it off.
  float turn = acos(clamp(dot(sun.xz, eye.xz) / max(length(sun.xz) * length(eye.xz), 1e-4), -1.0, 1.0));
  float facing = length(sun.xz) * ((3.14159 - turn) * cos(turn) + sin(turn)) / 4.0 * shadow / thrown;
  // A wall sees half the sky.
  vec3 wall = globeWall * (0.71 * sky + beam * facing) / open;
  return mix(mix(ground * mix(vec3(1.0), sky / open, shadow), wall, hidden), globeRoof, built);
}
#endif
`;
const groundGrade = `
#ifdef USE_MAP
vec2 globeBuilt = globeBuiltAt(vMapUv);
#else
vec2 globeBuilt = vec2(0.0);
#endif
#ifdef CF_DRAWN
{
  vec3 c = diffuseColor.rgb;
  float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float green = smoothstep(0.02, 0.08, c.g - max(c.r, c.b));
  float blue = smoothstep(0.03, 0.10, c.b - c.r) * (1.0 - green) * (1.0 - smoothstep(0.72, 0.84, lum));
  vec2 at = (styleCamera * vec4(-vViewPosition, 1.0)).xz + stylePatternOrigin;
  float grain = cfNoise(at / 28.0) * 0.6 + cfNoise(at / 7.0) * 0.4;
  vec3 plain = c * mix(mix(0.42, 0.57, smoothstep(0.6, 0.75, lum)), 1.0, smoothstep(0.86, 0.92, lum));
  vec3 lawn = ${vec(model.grass)} * pow(lum / 0.67, 1.6) * (0.7 + 0.24 * grain);
  if (globeBuilt.x + globeBuilt.y > 0.0) plain = globeTown(plain, globeBuilt);
  diffuseColor.rgb = mix(mix(plain, lawn, green), ${vec(model.water)}, blue);
}
#else
diffuseColor.rgb = mix(diffuseColor.rgb, globePlainRoof, globeBuilt.x + globeBuilt.y);
#endif`;

/** Two channels of a byte, with smaller copies. */
function shareTexture(shares: Uint8Array, side: number) {
  const texture = new DataTexture(shares as Uint8Array<ArrayBuffer>, side, side, RGFormat);
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return texture;
}
/** Of a tile whose ground is not built up. */
const unbuilt = shareTexture(new Uint8Array(2), 1);

/** The built-up ground of a tile, and what its towns look like (`townLook`), as the ground's shader
 * reads them. */
interface TownColours {
  globeShares: { value: Texture };
  globeMissing: { value: number[] };
  globeRoof: { value: Vector3 };
  globeWall: { value: Vector3 };
  globePlainRoof: { value: Vector3 };
  globeSides: { value: number };
}

function groundMaterial() {
  const material = new MeshLambertMaterial({ color: 0xffffff });
  const colours: TownColours = {
    globeShares: { value: unbuilt },
    globeMissing: { value: new Array<number>(SQUARES ** 2).fill(0) },
    globeRoof: { value: new Vector3() },
    globeWall: { value: new Vector3() },
    globePlainRoof: { value: new Vector3() },
    globeSides: { value: 0 },
  };
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, colours);
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', `${globeTown}void main() {`)
      .replace('#include <map_fragment>', `#include <map_fragment>${groundGrade}`);
  };
  material.customProgramCacheKey = () => 'globe-ground';
  return { material, colours };
}

/** What is drawn for a tile. */
export interface Layer {
  group: Group;
  buildings?: Mesh;
  /** The colours of `buildings`, and the texture that holds them. */
  painting?: Painting;
  rows?: { value: DataTexture };
  /** Of buildings with windows: what each of their walls and roofs has (layout.ts `lighten`). */
  surfaces?: DataTexture;
  /** Of a coarse tile: its built-up ground as its own facts have it, what is known of its squares
   * from finer tiles (`refine`), and what its shader reads. */
  built?: BuiltGround;
  measured?: readonly (number | undefined)[];
  townColours?: TownColours;
  ground?: Mesh;
  texture?: Texture;
  trees: InstancedMesh[];
  picks: Picked[];
  /** What it was built by; its colours may have been painted by other rules since (`Painting.key`). */
  uses?: Uses;
  /** Where each building has its place in `buildings`, and what its buffers were (`putIn`). */
  room?: Room;
  heights?: Float32Array;
  stats?: TileStats;
  detail?: Detail;
  /** Of a coarse tile: its meshes' lists of triangles by cell, and the cells it leaves out now. */
  cuts?: { mesh: Mesh; cut: Cut }[];
  mask?: number;
}

type Numbers = Float32Array | Uint32Array | Uint16Array | Int16Array;
type Kind = { type: new (length: number) => Numbers; length: number };
/** The buffers of a mesh whose copies in memory are gone (`releaseAfterUpload`). */
interface Room {
  rooms: Uint32Array;
  attributes: Record<string, Kind>;
  index: Kind;
  surfaces: number;
}
const kindOf = (array: ArrayBufferView): Kind => ({
  type: array.constructor as Kind['type'],
  length: (array as Numbers).length,
});

/** The buildings of a tile as a mesh, with all that goes with it. */
export type Dressed = Pick<Layer, 'buildings' | 'painting' | 'rows' | 'surfaces' | 'room'> & {
  buildings: Mesh;
};

/** What a worker sends of a tile's own view. */
export interface TileResult {
  buildings?: Packed;
  ground?: Ground;
  bitmap?: ImageBitmap;
  /** Of a coarse tile. */
  built?: BuiltGround;
  picks?: Picked[];
  uses?: Uses;
  stats?: TileStats;
}

const tmp = new Matrix4();

function geometryOf(packed: Packed) {
  const geometry = new BufferGeometry();
  for (const [name, a] of Object.entries(packed.attributes))
    geometry.setAttribute(
      name,
      new BufferAttribute(a.array as Float32Array, a.itemSize, a.normalized),
    );
  // The same numbers under a second name, with all four of each (`lighten`): `normal` has three.
  geometry.setAttribute('bend', geometry.getAttribute('normal'));
  if (packed.index) geometry.setIndex(new BufferAttribute(packed.index as Uint32Array, 1));
  geometry.computeBoundingSphere();
  geometry.computeBoundingBox();
  return geometry;
}

/** Once a buffer is on the GPU its copy in memory is let go. */
function releaseAfterUpload(geometry: BufferGeometry, keepIndex = false) {
  const release = function (this: BufferAttribute) {
    (this as unknown as { array: unknown }).array = new Float32Array(0);
  };
  for (const attribute of Object.values(geometry.attributes)) {
    const before = (attribute as BufferAttribute).onUploadCallback as (() => void) | undefined;
    (attribute as BufferAttribute).onUpload(function (this: BufferAttribute) {
      before?.call(this);
      release.call(this);
    });
  }
  if (!keepIndex) geometry.index?.onUpload(release);
}

export class TileLayers {
  private readonly crowns = [new IcosahedronGeometry(1, 0), new ConeGeometry(0.55, 1.6, 6)];
  private readonly crownMaterial = new MeshLambertMaterial({ color: 0xffffff });

  /** `parts` is told what each mesh is drawn as (tiles.ts). `programs`: those that what is made here
   * waits for before it joins the scene, where it does. */
  constructor(
    private readonly parts: Map<Object3D, Element>,
    private readonly programs: () => Programs | undefined = () => undefined,
  ) {
    this.crowns[0]!.translate(0, 0.75, 0);
    this.crowns[1]!.translate(0, 0.8, 0);
  }

  /** A tile's first view, placed in the scene. `coarse`: it can leave out some of its cells
   * (`cut`); its side, and how deep the skirts there go, metres. */
  make(message: TileResult, at: Placement, coarse?: { sideM: number; depthM: number }): Layer {
    const group = new Group();
    const layer: Layer = {
      group,
      trees: [],
      picks: message.picks ?? [],
      uses: message.uses,
      stats: message.stats,
    };
    this.place(layer, at);
    if (coarse) layer.cuts = [];
    if (message.ground) {
      const cut = coarse && cutGround(message.ground, coarse.depthM);
      const ground = cut ?? message.ground;
      const geometry = new BufferGeometry();
      geometry.setAttribute('position', new BufferAttribute(ground.positions, 3));
      geometry.setAttribute('uv', new Float16BufferAttribute(ground.uvs, 2));
      geometry.setIndex(new BufferAttribute(ground.indices, 1));
      geometry.setAttribute('normal', new BufferAttribute(ground.normals, 4, true));
      layer.heights = new Float32Array(GROUND_N * GROUND_N);
      for (let i = 0; i < layer.heights.length; i++)
        layer.heights[i] = message.ground.positions[i * 3 + 1]!;
      const { material, colours } = groundMaterial();
      layer.ground = new Mesh(geometry, material);
      layer.townColours = colours;
      layer.built = message.built;
      if (layer.built) colours.globeShares.value = shareTexture(layer.built.shares, SHARE_PX);
      this.colourTown(layer);
      if (cut) layer.cuts!.push({ mesh: layer.ground, cut: cut.cut });
      // Always drawn, so that its texture reaches the GPU and the picture in memory is let go.
      layer.ground.frustumCulled = false;
      layer.ground.receiveShadow = true;
      this.parts.set(layer.ground, GROUND_ELEMENT);
      group.add(layer.ground);
      if (message.bitmap) this.setTexture(layer, message.bitmap);
    }
    // A tile without buildings has an empty geometry: no mesh.
    if (message.buildings?.attributes.normal) {
      const { buildings, ...rest } = this.dress(message.buildings, (mesh) => {
        if (!coarse) return false;
        const { position } = message.buildings!.attributes;
        const whole = message.buildings!.index as Uint16Array | Uint32Array;
        const cut = cutBoxes(position!.array as Float32Array, whole, coarse);
        mesh.geometry.setIndex(new BufferAttribute(cut.indices as Uint32Array, 1));
        layer.cuts!.push({ mesh, cut });
        return true;
      });
      Object.assign(layer, rest, { buildings });
      group.add(buildings);
    }
    if (coarse) this.cut(layer, 0, true);
    return layer;
  }

  /** A tile's buildings as a mesh, not yet in the scene. `keepsIndex`: says whether its index is to stay
   * in memory, which it may change. */
  dress(packed: Packed, keepsIndex: (mesh: Mesh) => boolean = () => false): Dressed {
    const geometry = geometryOf(packed);
    // A tile outside the camera's view is not drawn, so its buffers would stay in memory: it is
    // drawn once whatever the view, and culled again from then on.
    geometry.computeBoundingSphere();
    // A material a tile, as its ground has, for its own rows; the program is one for all.
    const { painting, surfaces: table, ids, rooms, index, attributes } = packed;
    const rows = { value: rowTexture(painting) };
    const walls = buildingMaterial(mapPalettes.light.buildings.window);
    walls.side = DoubleSide;
    const room = rooms &&
      index && {
        rooms,
        index: kindOf(index),
        surfaces: table?.length ?? 0,
        attributes: Object.fromEntries(
          Object.entries(attributes).map(([name, { array }]) => [name, kindOf(array)]),
        ),
      };
    const surfaces = table && surfaceTexture(table);
    const mesh = new Mesh(geometry, paintedWalls(walls, rows, surfaces));
    mesh.frustumCulled = false;
    (geometry.attributes.position as BufferAttribute).onUpload(() => (mesh.frustumCulled = true));
    releaseAfterUpload(geometry, keepsIndex(mesh));
    mesh.castShadow = mesh.receiveShadow = true;
    this.parts.set(mesh, 'building');
    if (ids) setIds(mesh, ids);
    return { buildings: mesh, painting, rows, surfaces, room };
  }

  /** What a job is told of a tile's buildings, to make some of them anew (replace.ts). */
  tableOf({ buildings, room, painting }: Layer): LayerTable | undefined {
    return buildings && tableFor({ ids: idsOf(buildings), rooms: room?.rooms, painting });
  }

  /** Puts buildings that were made anew in the place of what they were. The GPU gets what changes and
   * no more. `paint`: the `paintKey` of their colours; if that is not the others', the tile is painted by
   * no one key, and `paintedBy` gives none that any rules have. */
  putIn(layer: Layer, replacement: Replacement, paint: string) {
    const { buildings, room, painting, rows, surfaces } = layer;
    if (!buildings || !room || !painting || !rows) return;
    const { geometry } = buildings;
    let gone = false;
    /** Has a buffer in memory again if the GPU has it, empty but for what is written. */
    const write = (attribute: BufferAttribute, { type, length }: Kind, stretches: Stretches) => {
      const sent = attribute.array.length !== length;
      if (sent) (attribute as { array: Numbers }).array = new type(length);
      // One that is still to be sent whole is.
      const part = sent || attribute.updateRanges.length > 0;
      writeStretches(attribute.array as Numbers, stretches, attribute.itemSize, (start, count) => {
        if (part) attribute.addUpdateRange(start, count);
      });
      if (part) attribute.needsUpdate = true;
      gone ||= sent;
    };
    for (const [name, stretches] of Object.entries(replacement.attributes))
      write(geometry.getAttribute(name) as BufferAttribute, room.attributes[name]!, stretches);
    write(geometry.index!, room.index, replacement.index);
    if (surfaces && replacement.surfaces) {
      const image = surfaces.image as { data: Float32Array };
      const sent = image.data.length !== room.surfaces;
      if (sent) image.data = new Float32Array(room.surfaces);
      const part = sent || surfaces.updateRanges.length > 0;
      writeStretches(image.data, replacement.surfaces, 8, (start, count) => {
        if (part) surfaces.addUpdateRange(start, count);
      });
      if (part) surfaces.needsUpdate = true;
    }
    // The texture reads these very numbers (palette.ts `rowTexture`).
    writeStretches(painting.texels, replacement.rows, 4);
    rows.value.needsUpdate = true;
    for (const { at, painted } of replacement.buildings) painting.buildings[at] = painted;
    if (painting.key !== paint) painting.key = 'mixed';
    for (const corner of [replacement.from, replacement.to]) {
      const point = new Vector3(...corner);
      geometry.boundingBox?.expandByPoint(point);
      geometry.boundingSphere?.expandByPoint(point);
    }
    // Drawn once whatever the view, as when it was new (`dress`).
    if (gone) buildings.frustumCulled = false;
  }

  /** Gives a tile other buildings, all of them, and leaves the rest of it. What it had is given back as a
   * tile's view of its own, in the same place. */
  swap(layer: Layer, dressed: Dressed): Layer {
    // Its own materials are back in place then.
    this.programs()?.forget(layer.group);
    const old = this.bare(layer);
    const { buildings, painting, rows, surfaces, room } = layer;
    Object.assign(old, { buildings, painting, rows, surfaces, room });
    if (buildings) old.group.add(buildings);
    Object.assign(layer, dressed);
    layer.group.add(dressed.buildings);
    dressed.buildings.updateMatrixWorld(true);
    return old;
  }

  /** A view with nothing in it, where a tile is. */
  bare({ group: { position, scale } }: Layer): Layer {
    const group = new Group();
    group.position.copy(position);
    group.scale.copy(scale);
    group.updateMatrixWorld(true);
    return { group, trees: [], picks: [] };
  }

  /** Lets go of buildings that did not come to be drawn. */
  undress({ buildings, rows, surfaces }: Pick<Layer, 'buildings' | 'rows' | 'surfaces'>) {
    if (!buildings) return;
    this.programs()?.forget(buildings);
    buildings.geometry.dispose();
    (buildings.material as Material).dispose();
    rows?.value.dispose();
    surfaces?.dispose();
    this.parts.delete(buildings);
  }

  /** Draws a coarse tile without the cells of `mask` (select.ts `Drawn`). */
  cut(layer: Layer, mask: number, first = false) {
    if (!layer.cuts || (!first && layer.mask === mask)) return;
    layer.mask = mask;
    for (const { mesh, cut } of layer.cuts) {
      mesh.geometry.setDrawRange(0, cut.write(mask));
      mesh.geometry.index!.needsUpdate = true;
    }
  }

  /** Paints a tile's buildings and its built-up ground by other rules, a few buildings at a step
   * (palette.ts `repaintSteps`): its geometry and its picture stay. Gives how many of its buildings
   * are drawn otherwise than before. */
  *repaint(
    layer: Layer,
    sheets: Sheets,
    key: string,
    patches?: readonly PlacedPatch[],
  ): Generator<void, number> {
    // The buildings last: `paintedBy` tells by them.
    const { built } = layer;
    if (built) {
      yield* repaintSteps(built.town.painting, [], sheets, key, patches);
      built.missing = missingAt(built.tile, sheets);
      this.colourTown(layer);
    }
    if (!layer.painting || !layer.rows) return 0;
    const changed = yield* repaintSteps(layer.painting, layer.picks, sheets, key, patches);
    layer.rows.value.needsUpdate = true;
    return changed;
  }

  /** The `paintKey` a tile is painted by; undefined for one that has nothing to paint. */
  paintedBy = ({ painting, built }: Layer) => (painting ?? built?.town.painting)?.key;

  /** Tells a coarse tile what is known of its squares from finer tiles (coarse.ts `refined`); gives
   * whether its ground is drawn otherwise for it. No job, no texture: a few numbers of its shader. */
  refine(layer: Layer, measured: readonly (number | undefined)[]) {
    const { built, townColours } = layer;
    if (!built || !townColours) return false;
    layer.measured = measured;
    const { globeMissing } = townColours,
      was = globeMissing.value;
    globeMissing.value = refined(built, measured);
    return globeMissing.value.some((share, i) => share !== was[i]);
  }

  private colourTown(layer: Layer) {
    const { built, townColours, measured = [] } = layer;
    if (!built || !townColours) return;
    const { roof, wall, plainRoof, sides } = townLook(built.town);
    this.refine(layer, measured);
    townColours.globeRoof.value.set(...roof);
    townColours.globeWall.value.set(...wall);
    townColours.globePlainRoof.value.set(...plainRoof);
    townColours.globeSides.value = sides;
  }

  /** Puts a tile where the scene's anchor has it now (scene-frame.ts `place`). */
  place({ group }: Layer, at: Placement) {
    group.position.set(at.x, 0, at.z);
    group.scale.set(at.scale, 1, at.scale);
    group.updateMatrixWorld(true);
  }

  /** What a tile's own view holds on the GPU: its buildings and ground, its picture with the smaller
   * copies, and its trees (a matrix and a colour each). `stats` count the buildings. */
  bytesOf(stats: TileStats | undefined, level: Level, texturePx: number, trees?: Float32Array) {
    const planted = trees ? (trees.length / 5) * 76 : 0;
    return (
      (stats?.bytes ?? 0) +
      groundBytes(groupOf(level) === 'coarse') +
      textureBytes(texturePx) +
      planted
    );
  }

  setTexture(layer: Layer, bitmap: ImageBitmap) {
    const { ground } = layer;
    if (!ground) return bitmap.close();
    // A stand-in reads it from there too (warm.ts).
    const material = (this.programs()?.materialOf(ground) ??
      ground.material) as MeshLambertMaterial;
    const old = layer.texture;
    const texture = new Texture(bitmap);
    texture.colorSpace = SRGBColorSpace;
    texture.flipY = false;
    texture.anisotropy = 8;
    texture.minFilter = LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    texture.needsUpdate = true;
    // The bitmap's copy in memory goes once the GPU has it.
    texture.onUpdate = () => bitmap.close();
    material.map = texture;
    material.needsUpdate = true;
    layer.texture = texture;
    old?.dispose();
  }

  /** The plain trees of a tile, in place of those it had. */
  plant(layer: Layer, trees: Float32Array | InstancedMesh[]) {
    this.fell(layer.trees);
    layer.trees = trees instanceof Float32Array ? this.grow(trees) : trees;
    for (const mesh of layer.trees) layer.group.add(mesh);
  }

  /** Lets go of plain trees, planted or not. */
  fell(trees: readonly InstancedMesh[]) {
    for (const mesh of trees) {
      this.programs()?.forget(mesh);
      mesh.removeFromParent();
      this.parts.delete(mesh);
      mesh.dispose();
    }
  }

  /** The plain trees of a tile as meshes, for `plant`. */
  grow(trees: Float32Array) {
    const grown: InstancedMesh[] = [];
    const count = trees.length / 5;
    const byKind = [0, 0];
    for (let i = 0; i < count; i++) byKind[trees[i * 5 + 4]!]!++;
    const colour = new Color();
    for (const kind of [0, 1]) {
      if (!byKind[kind]) continue;
      const mesh = new InstancedMesh(this.crowns[kind]!, this.crownMaterial, byKind[kind]!);
      let n = 0;
      for (let i = 0; i < count; i++) {
        if (trees[i * 5 + 4] !== kind) continue;
        const height = trees[i * 5 + 3]!;
        const width = kind ? height * 0.42 : height * 0.5;
        tmp.makeScale(width, kind ? height / 1.6 : height * 0.62, width);
        tmp.setPosition(
          trees[i * 5]!,
          trees[i * 5 + 1]! + (kind ? 0 : height * 0.12),
          trees[i * 5 + 2]!,
        );
        mesh.setMatrixAt(n, tmp);
        const shade = latticeUnit(
          Math.round(trees[i * 5]! * 10),
          Math.round(trees[i * 5 + 2]! * 10),
        );
        if (kind) colour.setHSL(0.36 + 0.04 * shade, 0.3, 0.27 + 0.07 * shade);
        else colour.setHSL(0.25 + 0.07 * shade, 0.34, 0.36 + 0.1 * shade);
        mesh.setColorAt(n++, colour);
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();
      mesh.castShadow = true;
      this.parts.set(mesh, 'tree');
      grown.push(mesh);
    }
    return grown;
  }

  /** Lets go of everything a tile drew but its near detail (detail-layer.ts), which goes first. */
  dispose(layer: Layer) {
    // Its own materials are back in place then, to be let go of.
    this.programs()?.forget(layer.group);
    layer.group.removeFromParent();
    this.undress(layer);
    layer.ground?.geometry.dispose();
    (layer.ground?.material as Material | undefined)?.dispose();
    layer.texture?.dispose();
    if (layer.built) layer.townColours?.globeShares.value.dispose();
    this.fell(layer.trees);
    if (layer.ground) this.parts.delete(layer.ground);
  }
}
