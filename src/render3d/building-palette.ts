import {
  type BufferGeometry,
  DataTexture,
  Float32BufferAttribute,
  FloatType,
  NearestFilter,
  RGBAFormat,
  Uint16BufferAttribute,
  Uint32BufferAttribute,
  type Texture,
} from 'three';
import type { ContextFeature } from '../schema';

// TASK-713 (docs/decisions/2026-12-28-colour-lookup.md): the building geometries carry a colour
// index a vertex (`colourIndex`) into a palette, one RGBA float texel an entry, in place of a
// vertex colour. Each owner (a building outline with its parts, a city wall or gate, an elevator
// mapped as a node) has its own consecutive entries, one for each colour its surfaces were
// painted, so writing an owner's texels recolours it without touching the geometry. Entry 0 is
// none: a vertex of index 0 keeps its own colour (the drawn styles' guessed roofs, which share the
// building material).

/** An owner's entries in the palette: `count` from `first`. */
export interface PaletteOwner {
  /** The context feature it was built from; undefined for an elevator mapped as a node. */
  feature?: ContextFeature;
  first: number;
  count: number;
}

/** TASK-722: the palette uniform a building material reads, which an app may share between
 * materials and point at another texture before a mesh draws (Frankfurt's tiles: one a tile). */
export interface PaletteUniform {
  value: Texture | null | undefined;
}

export interface BuildingPalette {
  /** One texel an entry, row by row; `RGBA` 32-bit floats, linear, as the vertex colours were. */
  texture: DataTexture;
  owners: PaletteOwner[];
}

/** The widest palette row: WebGL 2 guarantees textures of 2,048 a side (MAX_TEXTURE_SIZE). */
const ROW = 2048;

/** The vertices of a building geometry by owner, run by run in the geometry's order. */
export class OwnerRuns {
  readonly counts: number[] = [];
  readonly owners: number[] = [];
  add(vertices: number, owner: number) {
    if (!vertices) return;
    this.counts.push(vertices);
    this.owners.push(owner);
  }
  append(other: OwnerRuns) {
    this.counts.push(...other.counts);
    this.owners.push(...other.owners);
  }
}

/** Replaces each geometry's vertex `color` by a `colourIndex` into one palette of `features.length`
 * owners (`runs` gives each vertex's owner): an owner's entries are the colours its vertices
 * were painted, in the order they first occur, the same 32-bit floats. */
export function buildingPalette(
  parts: readonly (readonly [BufferGeometry, OwnerRuns])[],
  features: readonly (ContextFeature | undefined)[],
): BuildingPalette {
  // Each owner's colours, three floats an entry, and each vertex's entry among them.
  const colours = features.map(() => [] as number[]);
  const local = parts.map(([geometry, runs]) => {
    const color = geometry.getAttribute('color');
    const count = geometry.getAttribute('position').count;
    const entries = new Uint32Array(count);
    if (!count) return entries;
    const rgb = color.array as Float32Array;
    let v = 0;
    runs.counts.forEach((n, r) => {
      const list = colours[runs.owners[r]!]!;
      let last = -1;
      for (const end = v + n; v < end; v++) {
        const red = rgb[3 * v]!,
          green = rgb[3 * v + 1]!,
          blue = rgb[3 * v + 2]!;
        let k = last;
        if (k < 0 || list[3 * k] !== red || list[3 * k + 1] !== green || list[3 * k + 2] !== blue) {
          k = 0;
          while (
            3 * k < list.length &&
            (list[3 * k] !== red || list[3 * k + 1] !== green || list[3 * k + 2] !== blue)
          )
            k++;
          if (3 * k === list.length) list.push(red, green, blue);
          last = k;
        }
        entries[v] = k;
      }
    });
    if (v !== count) throw new Error(`Owner runs cover ${v} of ${count} vertices`);
    return entries;
  });
  const owners: PaletteOwner[] = [];
  let size = 1;
  features.forEach((feature, i) => {
    const count = colours[i]!.length / 3;
    owners.push({ ...(feature && { feature }), first: size, count });
    size += count;
  });
  const width = Math.min(size, ROW),
    height = Math.ceil(size / width);
  const data = new Float32Array(width * height * 4);
  owners.forEach(({ first }, i) => {
    const list = colours[i]!;
    for (let k = 0; 3 * k < list.length; k++)
      data.set([list[3 * k]!, list[3 * k + 1]!, list[3 * k + 2]!, 1], (first + k) * 4);
  });
  parts.forEach(([geometry, runs], p) => {
    const entries = local[p]!;
    const index = size > 0xffff ? new Uint32Array(entries.length) : new Uint16Array(entries.length);
    let v = 0;
    runs.counts.forEach((n, r) => {
      const first = owners[runs.owners[r]!]!.first;
      for (const end = v + n; v < end; v++) index[v] = first + entries[v]!;
    });
    geometry.deleteAttribute('color');
    geometry.setAttribute(
      'colourIndex',
      index instanceof Uint32Array
        ? new Uint32BufferAttribute(index, 1)
        : new Uint16BufferAttribute(index, 1),
    );
  });
  const texture = new DataTexture(data, width, height, RGBAFormat, FloatType);
  // Read texel by texel (`texelFetch`); a float texture filtered linearly would need an extension.
  texture.magFilter = texture.minFilter = NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return { texture, owners };
}

/** The colour each vertex of a building geometry is drawn in: its palette entry's, or its own for
 * index 0. Three floats a vertex. */
export function vertexColours(palette: BuildingPalette, geometry: BufferGeometry) {
  const index = geometry.getAttribute('colourIndex');
  const own = geometry.getAttribute('color');
  const data = palette.texture.image.data as Float32Array;
  const out = new Float32Array(index.count * 3);
  for (let v = 0; v < index.count; v++) {
    const entry = index.getX(v);
    if (entry) out.set(data.subarray(entry * 4, entry * 4 + 3), v * 3);
    else out.set([own!.getX(v), own!.getY(v), own!.getZ(v)], v * 3);
  }
  return out;
}

/** TASK-722: a building geometry's colours made its own again (`vertexColours`), its index all 0:
 * for geometries of several palettes merged into one (scene.ts, a place built round the camera,
 * whose tiles are built apart and pooled). The index stays, so the material never reads one left
 * by another program. */
export function ownColours(geometry: BufferGeometry, palette: BuildingPalette) {
  const index = geometry.getAttribute('colourIndex');
  if (!index) return;
  geometry.setAttribute('color', new Float32BufferAttribute(vertexColours(palette, geometry), 3));
  geometry.setAttribute('colourIndex', new Uint16BufferAttribute(new Uint16Array(index.count), 1));
}

/** The building material's vertex shader code (`buildingMaterial`): after three's colour chunk,
 * an index above 0 takes its palette entry's colour. TASK-722: only where the material has a
 * palette (`CF_PALETTE`): a mesh of a material without one (Frankfurt's far buildings, its roofs
 * layer) carries no index, and an attribute a mesh lacks reads what another program left there. */
export const paletteVertexHead =
  '#ifdef CF_PALETTE\nattribute float colourIndex;\nuniform highp sampler2D buildingPalette;\n#endif\n';
export const paletteVertex = `#include <color_vertex>
#ifdef CF_PALETTE
if (colourIndex > 0.5) {
  int cfEntry = int(colourIndex + 0.5), cfRow = textureSize(buildingPalette, 0).x;
  vColor.rgb = texelFetch(buildingPalette, ivec2(cfEntry % cfRow, cfEntry / cfRow), 0).rgb;
}
#endif`;
