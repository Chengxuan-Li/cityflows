import { DataTexture, NearestFilter, RGBAFormat, UnsignedByteType } from 'three';
import type { PaletteUniform } from '../render3d/building-palette';
import type { PlainMesh, Tile3dPalette } from './geometry3d';

/**
 * TASK-722 (docs/decisions/2026-12-29-colour-lookup-a2.md): the near tiles' building palettes
 * (geometry3d.ts `Tile3dPalette`) as the 3D view draws them: one atlas texture holding every
 * loaded tile's entries, RGBA8 normalised (a texel reads as the entry's bytes / 255, the very value
 * a `Uint8` normalised `color` gave, so the look is the same), and each tile's `colourIndex` moved
 * to its entries' place in it as the tile is made. One texture, not one a tile: three sends a
 * Lambert material's uniforms again only when the material changes, so a texture a tile would need
 * a material a tile, and every drawn style's copy of it. The near building material's palette
 * uniform (`uniform`) holds the atlas.
 */

/** The atlas's row: WebGL 2 guarantees textures of 2,048 a side (as building-palette.ts). */
const ROW = 2048;
/** Rows to start with (128 K entries, 512 KB); the atlas doubles as it fills. */
const FIRST_ROWS = 64;

/** A tile's entries in the atlas: its entry e (1, 2, ...) at texel `offset + e`. */
export interface TilePalette {
  palette: Tile3dPalette;
  atlas: PaletteAtlas;
  offset: number;
  /** False once the tile has left (its texels may be another's). */
  placed: boolean;
}

export class PaletteAtlas {
  readonly uniform: PaletteUniform = { value: null };
  private texture!: DataTexture;
  private data!: Uint8Array;
  /** Whether the texture is on the GPU yet (until then it goes up whole). */
  private uploaded = false;
  /** Free runs of texels, by start; texel 0 is none. */
  private free: { start: number; count: number }[] = [];

  constructor(rows = FIRST_ROWS) {
    this.make(rows, new Uint8Array(0));
    this.free.push({ start: 1, count: rows * ROW - 1 });
  }

  /** Texels in all (the entries the atlas can hold, plus none). */
  get size() {
    return this.data.length / 4;
  }

  private make(rows: number, from: Uint8Array) {
    const data = new Uint8Array(rows * ROW * 4);
    data.set(from);
    const old = this.texture;
    this.data = data;
    this.texture = new DataTexture(data, ROW, rows, RGBAFormat, UnsignedByteType);
    // Read texel by texel (`texelFetch`).
    this.texture.magFilter = this.texture.minFilter = NearestFilter;
    this.texture.generateMipmaps = false;
    this.texture.needsUpdate = true;
    this.uploaded = false;
    this.texture.onUpdate = () => (this.uploaded = true);
    this.uniform.value = this.texture;
    old?.dispose();
  }

  /** Texels from `start` changed: sent row by row (an update range may not pass a row's end). */
  private changed(start: number, count: number) {
    if (this.uploaded)
      for (let t = start, end = start + count; t < end;) {
        const stop = Math.min(end, (Math.floor(t / ROW) + 1) * ROW);
        this.texture.addUpdateRange(4 * t, 4 * (stop - t));
        t = stop;
      }
    this.texture.needsUpdate = true;
  }

  private allocate(count: number): number {
    for (;;) {
      const k = this.free.findIndex((f) => f.count >= count);
      if (k >= 0) {
        const run = this.free[k]!;
        const start = run.start;
        run.start += count;
        run.count -= count;
        if (!run.count) this.free.splice(k, 1);
        return start;
      }
      // Full: twice the rows, the entries where they were.
      const before = this.size;
      this.make((2 * before) / ROW, this.data);
      this.release(before, before);
    }
  }

  private release(start: number, count: number) {
    if (!count) return;
    let k = this.free.findIndex((f) => f.start > start);
    if (k < 0) k = this.free.length;
    this.free.splice(k, 0, { start, count });
    // Joined with the runs it meets.
    const next = this.free[k + 1];
    if (next && start + count === next.start) {
      this.free[k]!.count += next.count;
      this.free.splice(k + 1, 1);
    }
    const prev = this.free[k - 1];
    if (prev && prev.start + prev.count === start) {
      prev.count += this.free[k]!.count;
      this.free.splice(k, 1);
    }
  }

  /** A tile's palette put in. */
  place(palette: Tile3dPalette): TilePalette {
    const entries = palette.colours.length / 4 - 1;
    const start = this.allocate(Math.max(1, entries));
    this.data.set(palette.colours.subarray(4), 4 * start);
    this.changed(start, entries);
    return { palette, atlas: this, offset: start - 1, placed: true };
  }

  /** A tile's palette taken out (its texels free for another's). */
  remove(tile: TilePalette) {
    if (!tile.placed) return;
    tile.placed = false;
    const entries = Math.max(1, tile.palette.colours.length / 4 - 1);
    this.release(tile.offset + 1, entries);
  }

  /** Writes `count` of a tile's entries from `first` lighter (towards the highlight's colour);
   * returns what puts them back (nothing, once the tile has left). The geometry is untouched. */
  highlight(tile: TilePalette, first: number, count: number) {
    const at = tile.offset + first;
    const saved = this.data.slice(4 * at, 4 * (at + count));
    for (let t = at; t < at + count; t++)
      for (let k = 0; k < 3; k++) {
        const v = this.data[4 * t + k]! / 255;
        this.data[4 * t + k] = Math.round((v + (HIGHLIGHT[k]! - v) * SHARE) * 255);
      }
    this.changed(at, count);
    return () => {
      if (!tile.placed) return;
      this.data.set(saved, 4 * at);
      this.changed(at, count);
    };
  }

  /** The colour (RGBA bytes) the atlas holds for a tile's entry. */
  entry(tile: TilePalette, e: number) {
    const t = tile.offset + e;
    return [...this.data.subarray(4 * t, 4 * t + 4)];
  }

  dispose() {
    this.texture.dispose();
  }
}

/** The highlight's colour (TASK-712's overlay's, linear) and how much of it an entry takes. */
const HIGHLIGHT = [1, 0.651, 0.074] as const;
const SHARE = 0.45;

/** A tile's building mesh with its `colourIndex` moved to its entries' place in the atlas
 * (Float32: exact to 2^24 texels; 0 stays none). A mesh without one is given zeros: its vertices
 * keep their own colours (a tile from before the palette), and the shader reads no index another
 * program left in an attribute the mesh lacks. */
export function atlasIndex(mesh: PlainMesh, tile: TilePalette | undefined): PlainMesh {
  const local = mesh.attributes.colourIndex?.array;
  const n = mesh.attributes.position!.array.length / 3;
  const out = local && tile ? new Float32Array(n) : new Uint8Array(n);
  if (local && tile)
    for (let v = 0; v < n; v++) {
      const e = local[v]!;
      out[v] = e ? e + tile.offset : 0;
    }
  return {
    ...mesh,
    attributes: { ...mesh.attributes, colourIndex: { array: out, itemSize: 1, normalized: false } },
  };
}
