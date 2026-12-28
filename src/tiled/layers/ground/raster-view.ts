import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DataTexture,
  FloatType,
  Group,
  InstancedMesh,
  NearestFilter,
  RedFormat,
  RedIntegerFormat,
  RGBAFormat,
  Sphere,
  UnsignedByteType,
  UnsignedShortType,
  Vector3,
  type MeshLambertMaterial,
  type Object3D,
  type WebGLProgramParametersWithUniforms,
} from 'three';
import { groundMaterial, residentialSurface } from '../../../render3d/context';
import { skipWater } from '../../../render3d/water';
import type { LayerTile, LayerViewContext, LayerViewModule } from '../types';
import {
  CLASS_STRIDE,
  GROUND_RASTER,
  RASTER_VERSION,
  unpredictHeights,
  type RasterExtra,
} from './raster-format';
import { seasonalGround } from '../../season';
import { createTileDecoder } from '../../tile-decoder';
import { earthworksLook, meshOf } from './view';

/**
 * Tiled region: the raster ground's view (raster-format.ts says what a tile holds). Each tile is
 * one mesh of the terrain grid's nodes round its square (every node near the camera, every second,
 * fourth or eighth further off: `LOD_M`), a shape shared by every tile of that many nodes, which
 * the vertex shader lifts to the tile's heights (4 cm down and 1.5 cm up, as the
 * `ground` layer's mesh: build.ts `terrainSurface`) and whose normals it takes from the heights
 * round each node. The fragment shader keeps the tile's square, drops the holes (their edge where
 * the four pixels round a point are half holes, so it runs smooth), takes the class there and
 * draws it as the `ground` layer's material draws a vertex of that colour, surface and axis
 * (context.ts `groundMaterial`, far green, opaque as on terrain): the same land cover, grass and
 * grain, in the drawn styles too, which read the same `vSurfaceIndex` and `vCoverAxis`. A format 2
 * tile draws each edge where the pixels' distances to it say (`CFR_EDGES`), and blends a land
 * cover band's area over the ground under it (`CFR_BANDS`, the material's colour and a drawn
 * style's run for both); in a format 1 tile a small noise roughens the pixels' edges close up.
 * Where a pixel of the screen spans a raster pixel or more, the four pixels' colours blend. Residential land and the open ground turn to wooded bank on a
 * steep slope by the normal, as `buildTerrainGround` tints them (slopes.ts `slopeCover`).
 */

/** The shared grid shapes, by their size in nodes and step: every `step`-th node (and the last),
 * node (i, j) at (i, 0, j), so the vertex shader reads its height as it reads a full grid's. */
const shapes = new Map<string, BufferGeometry>();
export function shapeOf(cols: number, rows: number, step: number) {
  const key = `${cols}x${rows}/${step}`;
  let shape = shapes.get(key);
  if (shape) return shape;
  const axis = (count: number) => {
    const out: number[] = [];
    for (let i = 0; i < count - 1; i += step) out.push(i);
    out.push(count - 1);
    return out;
  };
  const xs = axis(cols),
    zs = axis(rows);
  const w = xs.length,
    h = zs.length;
  const positions = new Float32Array(w * h * 3);
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) positions.set([xs[i]!, 0, zs[j]!], (j * w + i) * 3);
  const index = new (w * h < 65536 ? Uint16Array : Uint32Array)((w - 1) * (h - 1) * 6);
  let k = 0;
  // As terrain.ts `groundMesh` splits a cell: from (i + 1, j) to (i, j + 1).
  for (let j = 0; j + 1 < h; j++)
    for (let i = 0; i + 1 < w; i++) {
      const a = j * w + i,
        b = a + w;
      index.set([a, b, a + 1, a + 1, b, b + 1], k);
      k += 6;
    }
  shape = new BufferGeometry();
  shape.setAttribute('position', new BufferAttribute(positions, 3));
  // A normal attribute, though the vertex shader makes each node's from the heights: without one
  // three draws a Lambert material flat-shaded (WebGLPrograms `flatShading`), each triangle lit by
  // its own face, which a low sun shows as facets (the Feldberg's, darker in the long shadows).
  const normals = new Float32Array(w * h * 3);
  for (let i = 1; i < normals.length; i += 3) normals[i] = 1;
  shape.setAttribute('normal', new BufferAttribute(normals, 3));
  shape.setIndex(new BufferAttribute(index, 1));
  // Kept for every tile (the host disposes a tile's geometries but these).
  shape.userData.shared = true;
  shapes.set(key, shape);
  return shape;
}

/** The grid's step by the camera's distance from a tile (its square and height range), metres: the
 * full grid near, every second node from `LOD_M[0]`, every fourth from `LOD_M[1]`, every eighth
 * from `LOD_M[2]` (a 10 m grid's 80 m cells some 5 km off, about a twentieth of the screen). */
const LOD_M = [1200, 2500, 5000];
/** Texture bytes put on the GPU a frame ahead of drawing (`uploads`). */
const UPLOAD_BYTES = 8e6;
/** A tile this far from the camera, metres, draws from every second pixel's class alone (its
 * bands kept; no edges' distances): about a third of its GPU memory, where a raster pixel is a
 * screen pixel or less. Nearer than `FULL_M` its full classes are made anew from its bytes. */
const COARSE_M = 2000,
  FULL_M = 1500;
const STEPS = [1, 2, 4, 8];

const VERTEX_HEAD =
  'attribute float surfaceIndex, coverAxis, coverEdge; varying float vSurfaceIndex, vCoverEdge; flat varying float vCoverAxis; varying vec2 vGroundXZ;\n';
const VERTEX_SURFACES =
  '#include <begin_vertex>\nvSurfaceIndex = surfaceIndex;\nvCoverAxis = coverAxis;\nvCoverEdge = coverEdge;\n';
const FRAGMENT_HEAD =
  '#define CF_SURFACES\nvarying float vSurfaceIndex, vCoverEdge; flat varying float vCoverAxis; varying vec2 vGroundXZ;\n';
const FRAGMENT_GROUND = 'vec2 grainUv = vGroundXZ / 2.56';

/** `from` with `what` replaced, which must be there. */
function swap(from: string, what: string, by: string) {
  if (!from.includes(what)) throw new Error(`ground-raster: the ground's shader has no ${what}`);
  return from.replace(what, by);
}

const slopeFrom = Math.cos((22 * Math.PI) / 180),
  slopeWood = Math.cos((30 * Math.PI) / 180);

/** `shader` (the ground material's, its code put in) made to draw a raster tile. */
export function rasterShader(shader: WebGLProgramParametersWithUniforms) {
  shader.vertexShader = swap(
    shader.vertexShader,
    VERTEX_HEAD,
    `uniform highp sampler2D cfrHeights;
uniform vec4 cfrBlock;
uniform vec4 cfrPixels;
uniform float cfrN;
varying vec2 vGroundXZ;
varying vec2 vRasterPx;
varying float vRasterUp;
float cfrHeight(ivec2 p) {
  return texelFetch(cfrHeights, clamp(p, ivec2(0), ivec2(cfrBlock.yz) - 1), 0).r;
}
`,
  );
  shader.vertexShader = swap(
    shader.vertexShader,
    '#include <beginnormal_vertex>',
    `ivec2 cfrNode = ivec2(position.xz + 0.5);
ivec2 cfrLast = ivec2(cfrBlock.yz) - 1;
// The slope over the grid's step drawn (\`LOD_M\`): a coarse grid's normals as smooth as its cells.
int cfrStep = max(int(cfrBlock.w), 1);
ivec2 cfrLo = max(cfrNode - cfrStep, ivec2(0)), cfrHi = min(cfrNode + cfrStep, cfrLast);
float cfrDx = (cfrHeight(ivec2(cfrHi.x, cfrNode.y)) - cfrHeight(ivec2(cfrLo.x, cfrNode.y))) / (cfrBlock.x * float(cfrHi.x - cfrLo.x));
float cfrDz = (cfrHeight(ivec2(cfrNode.x, cfrHi.y)) - cfrHeight(ivec2(cfrNode.x, cfrLo.y))) / (cfrBlock.x * float(cfrHi.y - cfrLo.y));
vec3 objectNormal = normalize(vec3(-cfrDx, 1.0, -cfrDz));
vRasterUp = objectNormal.y;
#ifdef USE_TANGENT
vec3 objectTangent = vec3(1.0, 0.0, 0.0);
#endif`,
  );
  shader.vertexShader = swap(
    shader.vertexShader,
    VERTEX_SURFACES,
    `#include <begin_vertex>
// Kept to the tile's square (its nodes reach a cell or two past it, under its neighbours): a node
// past it moves onto its edge, at the height of the grid's triangle there (terrain.ts
// \`surfaceAt\`), so two tiles meet on the same line without a fragment thrown away.
vec2 cfrXZ = clamp(position.xz * cfrBlock.x, -cfrPixels.xy, cfrN / cfrPixels.z - cfrPixels.xy);
vec2 cfrG = cfrXZ / cfrBlock.x;
ivec2 cfrC0 = clamp(ivec2(floor(cfrG)), ivec2(0), cfrLast - 1);
vec2 cfrF = cfrG - vec2(cfrC0);
float cfrH;
if (cfrF.x + cfrF.y <= 1.0) {
  float h0 = cfrHeight(cfrC0);
  cfrH = h0 + (cfrHeight(cfrC0 + ivec2(1, 0)) - h0) * cfrF.x + (cfrHeight(cfrC0 + ivec2(0, 1)) - h0) * cfrF.y;
} else {
  float h1 = cfrHeight(cfrC0 + 1);
  cfrH = h1 + (cfrHeight(cfrC0 + ivec2(0, 1)) - h1) * (1.0 - cfrF.x) + (cfrHeight(cfrC0 + ivec2(1, 0)) - h1) * (1.0 - cfrF.y);
}
transformed = vec3(cfrXZ.x, cfrH - 0.025, cfrXZ.y);
vRasterPx = (transformed.xz + cfrPixels.xy) * cfrPixels.z;
`,
  );
  shader.fragmentShader = swap(
    shader.fragmentShader,
    FRAGMENT_HEAD,
    `#define CF_SURFACES
float vSurfaceIndex = 0.0, vCoverEdge = 0.0, vCoverAxis = 0.0;
varying vec2 vGroundXZ;
varying vec2 vRasterPx;
varying float vRasterUp;
uniform highp usampler2D cfrClasses;
uniform highp sampler2D cfrTable;
uniform vec4 cfrPixels;
uniform float cfrN;
uniform vec3 cfrGreen;
uint cfrClassAt(ivec2 p) {
  return texelFetch(cfrClasses, clamp(p, ivec2(0), ivec2(int(cfrN) - 1)), 0).r;
}
#ifdef CFR_BANDS
uniform highp usampler2D cfrBands;
uniform float cfrBandN;
uniform float cfrBandScale;
uint cfrBandAt(ivec2 p) {
  return texelFetch(cfrBands, clamp(p, ivec2(0), ivec2(int(cfrBandN) - 1)), 0).r;
}
#endif
vec3 cfrColour(uint c, float bank) {
  vec4 t0 = texelFetch(cfrTable, ivec2(0, int(c)), 0), t1 = texelFetch(cfrTable, ivec2(1, int(c)), 0);
  return mix(t0.rgb, cfrGreen, t1.y * bank);
}
`,
  );
  shader.fragmentShader = swap(
    shader.fragmentShader,
    FRAGMENT_GROUND,
    `float cfrFw = length(fwidth(vRasterPx));
vec2 cfrQ = vRasterPx - 0.5;
ivec2 cfrI = ivec2(floor(cfrQ));
vec2 cfrF = cfrQ - floor(cfrQ);
uint cfrR[4] = uint[4](cfrClassAt(cfrI), cfrClassAt(cfrI + ivec2(1, 0)), cfrClassAt(cfrI + ivec2(0, 1)), cfrClassAt(cfrI + ivec2(1, 1)));
#ifdef CFR_EDGES
// Each pixel's class (low 12 bits) and its middle's distance to the nearest edge (high 4).
uint cfrC[4] = uint[4](cfrR[0] & 4095u, cfrR[1] & 4095u, cfrR[2] & 4095u, cfrR[3] & 4095u);
#else
uint cfrC[4] = cfrR;
#endif
float cfrW[4] = float[4]((1.0 - cfrF.x) * (1.0 - cfrF.y), cfrF.x * (1.0 - cfrF.y), (1.0 - cfrF.x) * cfrF.y, cfrF.x * cfrF.y);
// Mostly the four pixels are one class: nothing to weigh or blend.
bool cfrSame = cfrC[0] == cfrC[1] && cfrC[0] == cfrC[2] && cfrC[0] == cfrC[3];
uint cfrClass = cfrC[0];
#ifdef CFR_EDGES
// The class whose distances, signed by class (+ its own pixels, - the others) and weighed as the
// four pixels round the point, sum the largest: the edge where they cross zero, straight where the
// area's edge is straight (raster.ts edgeDistances), not stepped or scalloped along the pixels.
if (!cfrSame) {
  float cfrD[4] = float[4](float(cfrR[0] >> 12u), float(cfrR[1] >> 12u), float(cfrR[2] >> 12u), float(cfrR[3] >> 12u));
  float cfrBest = -1e9;
  for (int k = 0; k < 4; k++) {
    float s = 0.0;
    for (int m = 0; m < 4; m++) s += cfrC[m] == cfrC[k] ? cfrW[m] * cfrD[m] : -cfrW[m] * cfrD[m];
    if (s > cfrBest) { cfrBest = s; cfrClass = cfrC[k]; }
  }
}
#ifdef CFR_HOLES
if (cfrClass == 0u) discard;
#endif
#else
#ifdef CFR_HOLES
// A tile with holes (water, the rail's cuttings, past the place's ground) drops them.
float cfrHole = 0.0;
for (int k = 0; k < 4; k++) cfrHole += cfrC[k] == 0u ? cfrW[k] : 0.0;
if (cfrHole > 0.5) discard;
#endif
// The class with the largest share of the four pixels round the point (their bilinear weights,
// summed by class): an edge runs smooth between the pixels' middles, not along their stepped
// outline. Close up, where both sides have some raggedness (raster.ts \`RAGGED_M\`: the land
// cover's soft edges), the class a little off the point by a noise, as the soft bands are ragged.
if (!cfrSame) {
  float cfrBest = -1.0;
  for (int k = 0; k < 4; k++) {
    if (cfrC[k] == 0u) continue;
    float w = 0.0;
    for (int m = 0; m < 4; m++) w += cfrC[m] == cfrC[k] ? cfrW[m] : 0.0;
    if (w > cfrBest) { cfrBest = w; cfrClass = cfrC[k]; }
  }
}
float cfrNear = 1.0 - smoothstep(0.4, 1.2, cfrFw);
float cfrSoft = texelFetch(cfrTable, ivec2(1, int(cfrClass)), 0).z * cfrPixels.z * cfrNear;
if (cfrSoft > 0.0) {
  vec2 n1 = vec2(cfCoverNoise(vGroundXZ / 5.0 + 1.7), cfCoverNoise(vGroundXZ / 5.0 + 8.3)) - 0.5,
    n2 = vec2(cfCoverNoise(vGroundXZ / 1.6 + 5.3), cfCoverNoise(vGroundXZ / 1.6 + 2.9)) - 0.5;
  uint ragged = cfrClassAt(ivec2(floor(vRasterPx + (n1 * 1.4 + n2 * 0.6) * cfrSoft)));
  if (ragged != 0u && texelFetch(cfrTable, ivec2(1, int(ragged)), 0).z > 0.0) cfrClass = ragged;
}
#endif
#ifdef CFR_BANDS
// A soft band over this class (the land cover's 6 to 8 m fades, raster.ts bandRaster): the
// upper area whose band texels round the point weigh the most, and its coverEdge there (its
// texels' own, 2 where it has none), faded as the mesh's band (land-cover.ts cfCoverFade).
float cfrBandA = 0.0;
uint cfrUpper = 0u;
if (texelFetch(cfrTable, ivec2(1, int(cfrClass)), 0).z > 0.0) {
  vec2 bq = vRasterPx * cfrBandScale - 0.5;
  ivec2 bi = ivec2(floor(bq));
  vec2 bf = bq - floor(bq);
  uint b[4] = uint[4](cfrBandAt(bi), cfrBandAt(bi + ivec2(1, 0)), cfrBandAt(bi + ivec2(0, 1)), cfrBandAt(bi + ivec2(1, 1)));
  if ((b[0] | b[1] | b[2] | b[3]) != 0u) {
    float bw[4] = float[4]((1.0 - bf.x) * (1.0 - bf.y), bf.x * (1.0 - bf.y), (1.0 - bf.x) * bf.y, bf.x * bf.y);
    float most = 0.0;
    for (int k = 0; k < 4; k++) {
      uint o = b[k] & 4095u;
      if (o == 0u || o == cfrClass) continue;
      float w = 0.0;
      for (int m = 0; m < 4; m++) w += (b[m] & 4095u) == o ? bw[m] : 0.0;
      if (w > most) { most = w; cfrUpper = o; }
    }
    if (cfrUpper != 0u) {
      float e = 0.0;
      for (int m = 0; m < 4; m++) e += bw[m] * ((b[m] & 4095u) == cfrUpper ? 1.0 + float(b[m] >> 12u) / 15.0 : 2.0);
      cfrBandA = e < 2.0 ? cfCoverFade(e, vGroundXZ) : 0.0;
    }
  }
}
#endif
vec4 cfrT0 = texelFetch(cfrTable, ivec2(0, int(cfrClass)), 0), cfrT1 = texelFetch(cfrTable, ivec2(1, int(cfrClass)), 0);
vSurfaceIndex = cfrT0.a;
vCoverAxis = cfrT1.x;
float cfrBank = smoothstep(0.0, 1.0, clamp((${slopeFrom.toFixed(6)} - vRasterUp) / ${(slopeFrom - slopeWood).toFixed(6)}, 0.0, 1.0));
vec3 cfrColor = cfrColour(cfrClass, cfrBank);
// Further off, the four pixels' colours blended (the holes' left out).
if (!cfrSame && cfrFw > 0.4) {
  vec3 sum = vec3(0.0);
  float w = 0.0;
  for (int k = 0; k < 4; k++) if (cfrC[k] != 0u) { sum += cfrW[k] * cfrColour(cfrC[k], cfrBank); w += cfrW[k]; }
  cfrColor = mix(cfrColor, sum / w, smoothstep(0.4, 1.2, cfrFw));
}
diffuseColor.rgb = cfrColor;
${FRAGMENT_GROUND}`,
  );
  // The ground material's colour (its `map_fragment`: land cover, grass, grain), run first for the
  // band's area over this one, which then blends over this one's as the mesh's band does.
  const fs = shader.fragmentShader;
  const start = fs.lastIndexOf(FRAGMENT_GROUND),
    end = fs.indexOf(COLOR_FRAGMENT, start);
  if (start < 0 || end < 0) throw new Error("ground-raster: the ground's colour code not found");
  const block = fs.slice(start, end);
  shader.fragmentShader =
    fs.slice(0, start) +
    `#ifdef CFR_BANDS
// The band's area: its colour as drawn, surface and axis (a drawn style reads them too:
// style-looks.ts rasterBandBase).
vec3 cfrUpperRgb = vec3(0.0);
float cfrUpperS = texelFetch(cfrTable, ivec2(0, int(cfrUpper)), 0).a,
  cfrUpperA = texelFetch(cfrTable, ivec2(1, int(cfrUpper)), 0).x;
if (cfrBandA > 0.0) {
  vec4 cfrKeep = diffuseColor;
  float cfrKeepS = vSurfaceIndex, cfrKeepA = vCoverAxis;
  diffuseColor.rgb = cfrColour(cfrUpper, cfrBank);
  vSurfaceIndex = cfrUpperS;
  vCoverAxis = cfrUpperA;
  {
${block}
  }
  cfrUpperRgb = diffuseColor.rgb;
  diffuseColor = cfrKeep;
  vSurfaceIndex = cfrKeepS;
  vCoverAxis = cfrKeepA;
}
#endif
${block}
#ifdef CFR_BANDS
diffuseColor.rgb = mix(diffuseColor.rgb, cfrUpperRgb, cfrBandA);
#endif
` +
    fs.slice(end);
}
const COLOR_FRAGMENT = '#include <color_fragment>';

/** A data texture of a tile's, nearest-filtered, its pixels let go once on the GPU (as the
 * meshes' arrays: view.ts `meshOf`); `userData.bytes` its size. */
function dataTexture(
  data: Float32Array | Uint8Array | Uint16Array,
  width: number,
  height: number,
  kind: 'R32F' | 'RGBA32F' | 'R8UI' | 'R16UI',
) {
  const t =
    kind === 'R32F'
      ? new DataTexture(data, width, height, RedFormat, FloatType)
      : kind === 'RGBA32F'
        ? new DataTexture(data, width, height, RGBAFormat, FloatType)
        : new DataTexture(
            data,
            width,
            height,
            RedIntegerFormat,
            kind === 'R8UI' ? UnsignedByteType : UnsignedShortType,
          );
  if (kind !== 'RGBA32F') t.internalFormat = kind;
  t.magFilter = t.minFilter = NearestFilter;
  t.generateMipmaps = false;
  t.unpackAlignment = 1;
  t.needsUpdate = true;
  t.userData.bytes = data.byteLength;
  t.onUpdate = () => {
    t.image = { data: null, width: t.image.width, height: t.image.height } as never;
  };
  return t;
}

/** A tile's class texture and its side, pixels: at full size, a format 2 tile's class and edge
 * distance in one texel (`CFR_EDGES`); or, `coarse`, every second pixel's class alone. */
export function classTexture(tile: LayerTile, extra: RasterExtra, coarse: boolean) {
  const n = extra.n;
  const c = tile.instances.classes!.c!.array;
  const d = tile.instances.classes!.d?.array;
  const wide = c instanceof Uint16Array;
  if (coarse) {
    const m = Math.ceil(n / 2);
    const out = wide ? new Uint16Array(m * m) : new Uint8Array(m * m);
    for (let j = 0; j < m; j++)
      for (let i = 0; i < m; i++)
        out[j * m + i] = c[Math.min(2 * j, n - 1) * n + Math.min(2 * i, n - 1)]!;
    return { texture: dataTexture(out, m, m, wide ? 'R16UI' : 'R8UI'), n: m, edges: false };
  }
  if (d && (extra.version ?? 1) >= 2) {
    const packed = new Uint16Array(n * n);
    for (let i = 0; i < packed.length; i++) packed[i] = c[i]! | (d[i]! << 12);
    return { texture: dataTexture(packed, n, n, 'R16UI'), n, edges: true };
  }
  const own = c as Uint8Array | Uint16Array;
  return { texture: dataTexture(own, n, n, wide ? 'R16UI' : 'R8UI'), n, edges: false };
}

/** A tile's heights, class table and bands (the same at both of its levels) and the uniforms that
 * read them; its class texture is the level's (`classTexture`). */
function tileUniforms(extra: RasterExtra, tile: LayerTile, green: Color) {
  const { heights, table } = extra;
  const h = tile.instances.heights!.h!.array;
  const metres = unpredictHeights(h, heights.cols, heights.rows, heights.baseM);
  const heightsTexture = dataTexture(metres, heights.cols, heights.rows, 'R32F');
  const b = (extra.version ?? 1) >= 2 ? tile.instances.bands?.b?.array : undefined;
  const bandN = extra.bandN ?? 0;
  const bands = b ? dataTexture(b as Uint16Array, bandN, bandN, 'R16UI') : undefined;
  const count = table.length / CLASS_STRIDE;
  // Two texels a class (0, the holes', unread): its colour and surface; its axis, bank and
  // raggedness.
  const rows = new Float32Array(8 * (count + 1));
  for (let k = 0; k < count; k++) {
    const t = table.slice(k * CLASS_STRIDE, (k + 1) * CLASS_STRIDE);
    rows.set(
      [
        t[0]! / 255,
        t[1]! / 255,
        t[2]! / 255,
        t[3]!,
        t[4]!,
        t[3] === residentialSurface ? 1 : 0,
        t[5]!,
        0,
      ],
      (k + 1) * 8,
    );
  }
  const tableTexture = dataTexture(rows, 2, count + 1, 'RGBA32F');
  const square = { x: tile.origin.x, z: tile.origin.z };
  let low = Infinity,
    high = -Infinity;
  for (const v of metres) {
    if (v < low) low = v;
    if (v > high) high = v;
  }
  return {
    uniforms: {
      cfrHeights: { value: heightsTexture },
      // The cell, the block's size in nodes, and the grid's step drawn (`LOD_M`).
      cfrBlock: { value: [heights.cellM, heights.cols, heights.rows, 1] },
      // From the block's first node to the square's corner, and pixels a metre (the level's).
      cfrPixels: {
        value: [heights.originM.x - square.x, heights.originM.y - square.z, 0, 0],
      },
      cfrClasses: { value: null as DataTexture | null },
      cfrTable: { value: tableTexture },
      cfrN: { value: 0 },
      cfrGreen: { value: green },
      cfrBands: { value: bands ?? null },
      cfrBandN: { value: bandN },
      // Band texels a class pixel (the level's).
      cfrBandScale: { value: 0.5 },
    },
    shared: [heightsTexture, tableTexture, ...(bands ? [bands] : [])],
    bands: !!bands,
    low,
    high,
  };
}

/** A tile of a later format than this page reads: not drawn (its earthworks are), said once. */
let refusedOnce = false;
function refused(version: number) {
  if (refusedOnce) return;
  refusedOnce = true;
  console.warn(
    `ground-raster: tiles of format ${version} are newer than this page reads (${RASTER_VERSION}); not drawn`,
  );
}

/** A live tile: its square and height range, its grid's uniforms, and its levels. */
interface Live {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
  low: number;
  high: number;
  block: number[];
  /** Draws from its coarse class texture (`COARSE_M`). */
  coarse: boolean;
  /** Its full class texture being made anew from its bytes. */
  making: boolean;
  /** Whether its bytes are kept, so it may go coarse and come back. */
  refinable: boolean;
  /** To the coarse level or back to the full one. */
  show(coarse: boolean): void;
  /** Makes its full class texture anew from its bytes and shows it. */
  refine(): void;
}

function rasterView(): LayerViewModule {
  return {
    name: GROUND_RASTER,
    grid: 'ground',
    create(ctx: LayerViewContext) {
      const decoder = ctx.decoder ?? createTileDecoder();
      const green = new Color(ctx.look.palette.context.green);
      const earthworks = earthworksLook();
      /** The tiles' groups in the scene, with their squares, heights and levels. */
      const live = new Map<Group, Live>();
      /** Textures not yet on the GPU, put there a few a frame (`UPLOAD_BYTES`) whether their tile
       * shows or not (one under the mesh ground in hybrid mode may never draw), so their pixels
       * let go of the heap soon after the tile arrives. */
      const uploads: DataTexture[] = [];
      /** The camera's distance from a tile's square and height range. */
      const distance = (b: Pick<Live, 'minX' | 'minZ' | 'maxX' | 'maxZ' | 'low' | 'high'>) => {
        const c = ctx.camera.position;
        return Math.hypot(
          Math.max(b.minX - c.x, 0, c.x - b.maxX),
          Math.max(b.minZ - c.z, 0, c.z - b.maxZ),
          Math.max(b.low - c.y, 0, c.y - b.high),
        );
      };
      const objects = (tile: LayerTile): Object3D[] => {
        const out: Object3D[] = [];
        const ew = meshOf(tile, 'earthworks', earthworks);
        if (ew) out.push(ew);
        const extra = tile.extra as RasterExtra | undefined;
        if (!extra?.heights) return out;
        const { heights } = extra;
        if ((extra.version ?? 1) > RASTER_VERSION) {
          refused(extra.version!);
          return out;
        }
        const { uniforms, shared, low, high, bands } = tileUniforms(extra, tile, green);
        const size = tile.tileM!;
        const box = {
          minX: tile.origin.x,
          minZ: tile.origin.z,
          maxX: tile.origin.x + size,
          maxZ: tile.origin.z + size,
          low,
          high,
        };
        // Far off, the coarse level only (its full one made when the camera comes near), if the
        // tile's bytes are kept to make it from.
        let gz = tile.gz;
        const startCoarse = !!gz && distance(box) >= COARSE_M;
        const coarseClasses = classTexture(tile, extra, true);
        let fullClasses = startCoarse ? null : classTexture(tile, extra, false);
        // The `ground` layer's terrain material (view.ts): far green, opaque, one pass.
        // TASK-580: its greens in the season (season.ts; its own key is set below, then
        // extended).
        const material = groundMaterial(true) as MeshLambertMaterial;
        material.vertexColors = false;
        material.transparent = false;
        material.depthWrite = true;
        material.forceSinglePass = true;
        skipWater(material);
        const ground = material.onBeforeCompile;
        material.onBeforeCompile = (shader, renderer) => {
          ground.call(material, shader, renderer);
          Object.assign(shader.uniforms, uniforms);
          rasterShader(shader);
        };
        // A tile with no hole draws without `discard`, which would cost it the early depth test.
        const holes = tile.instances.classes!.c!.array.indexOf(0) >= 0;
        const base = { ...material.defines };
        material.customProgramCacheKey = () =>
          `${GROUND_RASTER}-${Object.keys(material.defines ?? {}).join('-')}`;
        seasonalGround(material);
        // One mesh a step, the one for the camera's distance shown (`frame`).
        const group = new Group();
        group.name = 'ground-raster';
        group.position.set(heights.originM.x, 0, heights.originM.y);
        group.matrixAutoUpdate = false;
        group.updateMatrix();
        const w = (heights.cols - 1) * heights.cellM,
          d = (heights.rows - 1) * heights.cellM;
        for (const step of STEPS) {
          const mesh = new InstancedMesh(shapeOf(heights.cols, heights.rows, step), material, 1);
          mesh.boundingSphere = new Sphere(
            new Vector3(w / 2, (low + high) / 2, d / 2),
            Math.hypot(w / 2, (high - low) / 2, d / 2),
          );
          mesh.renderOrder = 3;
          mesh.castShadow = false;
          mesh.receiveShadow = true;
          mesh.raycast = () => {};
          mesh.visible = step === 1;
          group.add(mesh);
        }
        group.userData.styleRole = 'surroundings';
        // The loader's budget: as if at its full level always.
        const wide = tile.instances.classes!.c!.array instanceof Uint16Array;
        group.userData.gpuBytes =
          shared.reduce((sum, t) => sum + (t.userData.bytes as number), 0) +
          (coarseClasses.texture.userData.bytes as number) +
          extra.n * extra.n * ((extra.version ?? 1) >= 2 || wide ? 2 : 1);
        let released = false;
        const state: Live = {
          ...box,
          block: uniforms.cfrBlock.value,
          coarse: startCoarse,
          making: false,
          refinable: !!gz,
          show(coarse) {
            const level = coarse ? coarseClasses : fullClasses!;
            uniforms.cfrClasses.value = level.texture;
            uniforms.cfrN.value = level.n;
            uniforms.cfrPixels.value[2] = level.n / size;
            uniforms.cfrBandScale.value = extra.bandN ? extra.bandN / level.n : 0.5;
            const defines: Record<string, unknown> = { ...base };
            if (holes) defines.CFR_HOLES = '';
            if (level.edges) defines.CFR_EDGES = '';
            if (bands) defines.CFR_BANDS = '';
            material.defines = defines;
            material.needsUpdate = true;
            state.coarse = coarse;
            // Its full texture off the GPU while it is far.
            if (coarse && fullClasses) {
              fullClasses.texture.userData.gone = true;
              fullClasses.texture.dispose();
              fullClasses = null;
            }
            // What it holds on the GPU now (for a look from the page's console).
            group.userData.gpuBytesNow =
              shared.reduce((sum, t) => sum + (t.userData.bytes as number), 0) +
              (coarseClasses.texture.userData.bytes as number) +
              ((fullClasses?.texture.userData.bytes as number | undefined) ?? 0);
          },
          refine() {
            if (state.making || !gz) return;
            state.making = true;
            // Decoded again in the page's decode workers: the bytes go there and come back with the
            // tile (they are not read here meanwhile), kept for the next time it comes near.
            const file = gz;
            gz = undefined;
            void decoder.decode('layer', file, { keepGz: true }).then(
              ({ value: again, gz: back }) => {
                gz = back;
                state.making = false;
                if (released || !state.coarse) return;
                fullClasses = classTexture(again, again.extra as RasterExtra, false);
                uploads.unshift(fullClasses.texture);
                state.show(false);
              },
              () => {
                state.making = false;
              },
            );
          },
        };
        state.show(startCoarse);
        live.set(group, state);
        uploads.push(
          ...shared,
          coarseClasses.texture,
          ...(fullClasses ? [fullClasses.texture] : []),
        );
        // The host disposes the tile's geometries (not the shared shapes) and its instanced
        // meshes; its textures and material go when it leaves the scene, or is dropped before it
        // joined (no `removed` then).
        const release = () => {
          if (released) return;
          released = true;
          live.delete(group);
          material.dispose();
          for (const t of [...shared, coarseClasses.texture, fullClasses?.texture]) {
            if (!t) continue;
            t.userData.gone = true;
            t.dispose();
          }
        };
        group.addEventListener('removed', release);
        (group.children[0] as InstancedMesh).addEventListener('dispose', release);
        out.push(group);
        return out;
      };
      return {
        objects,
        frame() {
          for (let bytes = 0; uploads.length && bytes < UPLOAD_BYTES;) {
            const t = uploads.shift()!;
            if (t.userData.gone || !t.image.data) continue;
            ctx.renderer.initTexture(t);
            bytes += t.userData.bytes as number;
          }
          for (const [group, b] of live) {
            const dm = distance(b);
            let level = 0;
            while (level < LOD_M.length && dm >= LOD_M[level]!) level++;
            group.children.forEach((mesh, k) => (mesh.visible = k === level));
            b.block[3] = STEPS[level]!;
            if (b.coarse && dm < FULL_M) b.refine();
            else if (!b.coarse && b.refinable && dm > COARSE_M) b.show(true);
          }
        },
        dispose() {
          earthworks.material.dispose();
        },
      };
    },
  };
}

export const views: LayerViewModule[] = [rasterView()];
