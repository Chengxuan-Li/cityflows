import { readFileSync } from 'node:fs';
import { BoxGeometry, Mesh, PerspectiveCamera } from 'three';
import { describe, expect, it } from 'vitest';
import { buildTile3d } from '../../bench/tiles-build-3d';
import { importOsmCached } from '../../bench/city-cache';
import { compile } from '../../src/network';
import { paintedCity } from '../../src/render/road-paint';
import { cityHeights } from '../../src/render3d/heights';
import { createBuildingPicker, type PickContext } from '../../src/tiled/building-pick';
import {
  decodeTile3d,
  encodeTile3d,
  TILE3D_KIND,
  type MeshSource,
  type PlainMesh,
  type Tile3dPalette,
} from '../../src/tiled/geometry3d';
import { BLOCK_ZOOM, globalGrid, sizeAt, tileAt } from '../../src/tiled/grid';
import { atlasIndex, PaletteAtlas } from '../../src/tiled/tile-palette';
import { limit } from '../timeouts';

// TASK-722: Frankfurt's near 3D tiles take TASK-713's colour lookup: the bake writes a palette and
// a colour index a vertex in place of the vertex colour (geometry3d.ts `Tile3dMeta.palette`); the
// 3D view puts each tile's palette in one atlas (tile-palette.ts) and the facts panel's building is
// highlighted by writing its owner's entries.

/** Each triangle corner's colour, RGB bytes: from the palette (index) or the vertices (colour). */
function cornerColours(mesh: PlainMesh, palette?: Tile3dPalette) {
  const out: number[] = [];
  const index = mesh.attributes.colourIndex?.array;
  const colour = mesh.attributes.color?.array;
  for (const v of mesh.index)
    for (let k = 0; k < 3; k++)
      out.push(palette && index ? palette.colours[4 * index[v]! + k]! : colour![3 * v + k]!);
  return out;
}

describe('T722: the colour lookup in the near 3D tiles', () => {
  it(
    "gives every vertex of a Lübeck block the colour the tile's vertex colours gave",
    { timeout: limit(240_000) },
    () => {
      const imported = importOsmCached(readFileSync('fixtures/osm/luebeck-altstadt.osm', 'utf8'), {
        importerVersion: 'test',
      });
      if (!imported.ok) throw new Error('Import failed');
      const result = compile(imported.city);
      if (!result.ok) throw new Error('Compile failed');
      const source = imported.city;
      const heights = cityHeights(paintedCity(result.compiled), source);
      const grid = globalGrid(source.geo!);
      const sizeM = sizeAt(grid, BLOCK_ZOOM);
      const { x: i, y: j } = tileAt(grid, BLOCK_ZOOM, 0, 0);
      const built = buildTile3d(result.compiled, source, heights, grid.origin, i, j, sizeM);
      const corner = { x: grid.origin.x + i * sizeM, z: grid.origin.y + j * sizeM };
      const { meshes, piers, ids, palette } = built;
      // With the palette, as the bake writes the tile.
      const indexed = decodeTile3d(
        encodeTile3d(TILE3D_KIND, [i, j], corner, meshes, piers, ids, palette).bytes,
      );
      // As before: each vertex's colour (render3d/building-palette.ts `vertexColours`, the colours
      // TASK-713's lookup gives), stored as the tile's vertex colours.
      const coloured = (m: (typeof meshes)['detailedBuildings']): MeshSource => {
        const index = m.getAttribute('colourIndex').array;
        const colours = new Float32Array(3 * index.length);
        for (let v = 0; v < index.length; v++)
          for (let k = 0; k < 3; k++) colours[3 * v + k] = palette.colours[4 * index[v]! + k]!;
        const attributes = { ...(m.attributes as unknown as MeshSource['attributes']) };
        delete attributes.colourIndex;
        attributes.color = { array: colours, itemSize: 3, normalized: false };
        return { attributes, index: m.index as MeshSource['index'] };
      };
      const before = decodeTile3d(
        encodeTile3d(
          TILE3D_KIND,
          [i, j],
          corner,
          {
            ...meshes,
            buildings: coloured(meshes.buildings),
            detailedBuildings: coloured(meshes.detailedBuildings),
          },
          piers,
          ids,
        ).bytes,
      );
      expect(before.palette).toBeUndefined();
      const p = indexed.palette!;
      expect(indexed.meta.palette!.entries).toBe(p.colours.length / 4);
      for (const kind of ['buildings', 'detailedBuildings'] as const) {
        const a = indexed.meshes[kind]!,
          b = before.meshes[kind]!;
        expect(a.attributes.color).toBeUndefined();
        expect(a.index.length).toBe(b.index.length);
        // Every corner's colour as the vertex colours gave it, and its position too.
        expect(cornerColours(a, p)).toEqual(cornerColours(b));
        const at = (m: PlainMesh) => [...m.index].map((v) => m.attributes.position!.array[3 * v]);
        expect(at(a)).toEqual(at(b));
        // Every vertex has an entry (all a building's: no vertex keeps its own colour).
        expect(Math.min(...a.attributes.colourIndex!.array)).toBeGreaterThan(0);
      }
      // The other meshes and the table are as without the palette.
      for (const kind of ['surfaces', 'slabs', 'markings', 'crossings'] as const)
        expect(indexed.meshes[kind]).toEqual(before.meshes[kind]);
      expect(indexed.ids).toEqual(before.ids);
      // The plain set's entries are not written (the bake leaves the plain set out).
      const drawnOnly = decodeTile3d(
        encodeTile3d(
          TILE3D_KIND,
          [i, j],
          corner,
          { ...meshes, buildings: undefined },
          piers,
          ids,
          palette,
        ).bytes,
      );
      expect(drawnOnly.meta.palette!.entries).toBeLessThan(indexed.meta.palette!.entries);
      // Each outline with a ref has a row, its entries apart from the next one's.
      expect(p.refs.length).toBeGreaterThan(100);
      for (let k = 1; k < p.refs.length; k++)
        expect(p.first[k]).toBeGreaterThanOrEqual(p.first[k - 1]! + p.count[k - 1]!);
    },
  );
});

/** A palette of `n` entries (entry 0 none), entry e's colour (e, 2e, 3e) mod 256. */
function palette(n: number, refs: string[] = []): Tile3dPalette {
  const colours = new Uint8Array(4 * (n + 1));
  for (let e = 1; e <= n; e++) colours.set([e % 256, (2 * e) % 256, (3 * e) % 256, 255], 4 * e);
  return {
    colours,
    refs,
    first: Uint32Array.from(refs, (_, k) => 1 + 2 * k),
    count: Uint32Array.from(refs, () => 2),
  };
}

describe('T722: the palette atlas', () => {
  it('places tiles, takes them out, grows, and moves each index to its place', () => {
    const atlas = new PaletteAtlas(1);
    const a = atlas.place(palette(1000)),
      b = atlas.place(palette(1000));
    expect(atlas.size).toBe(2048);
    expect(a.offset).toBe(0);
    expect(b.offset).toBe(1000);
    expect(atlas.entry(b, 7)).toEqual([7, 14, 21, 255]);
    // A third does not fit: the atlas doubles, the entries where they were.
    const c = atlas.place(palette(1000));
    expect(atlas.size).toBe(4096);
    expect(c.offset).toBe(2000);
    expect(atlas.entry(a, 1000)).toEqual([1000 % 256, 2000 % 256, 3000 % 256, 255]);
    // Taken out, its texels go to the next tile.
    atlas.remove(a);
    expect(a.placed).toBe(false);
    const d = atlas.place(palette(500));
    expect(d.offset).toBe(0);
    // A mesh's index moved to its place (0 stays none); one without an index gets zeros.
    const mesh: PlainMesh = {
      attributes: {
        position: { array: new Float32Array(9), itemSize: 3, normalized: false },
        colourIndex: { array: Uint8Array.from([0, 1, 255]), itemSize: 1, normalized: false },
      },
      index: Uint16Array.from([0, 1, 2]),
    };
    expect([...atlasIndex(mesh, c).attributes.colourIndex!.array]).toEqual([0, 2001, 2255]);
    expect(atlasIndex(mesh, c).attributes.colourIndex!.array).toBeInstanceOf(Float32Array);
    const old = { ...mesh, attributes: { position: mesh.attributes.position! } };
    expect([...atlasIndex(old, undefined).attributes.colourIndex!.array]).toEqual([0, 0, 0]);
    atlas.dispose();
  });

  it("highlights the picked building's entries and puts them back", async () => {
    const atlas = new PaletteAtlas(1);
    const tile = atlas.place(palette(6, ['osm:way/1', 'osm:way/2', 'osm:way/3']));
    const before = [1, 2, 3, 4, 5, 6].map((e) => atlas.entry(tile, e));
    const geometry = new BoxGeometry(10, 10, 10);
    const mesh = new Mesh(geometry);
    mesh.name = 'detailedBuildings';
    let overlay: unknown = null,
      reads = 0;
    const ctx: PickContext = {
      camera: new PerspectiveCamera(),
      canvas: { clientWidth: 100, clientHeight: 100 },
      tiles: () => [{ key: 'n:1_2', meshes: [mesh] }],
      tileBytes: () => {
        reads++;
        return Promise.reject(new Error('not read'));
      },
      decode: () => Promise.reject(new Error('not decoded')),
      groundAt: () => 0,
      grid: () => null,
      hasFacts: () => false,
      factsBytes: () => Promise.reject(new Error('none')),
      factsJson: async () => null,
      setHighlight: (o) => void (overlay = o),
      palette: (key) => (key === 'n:1_2' ? tile : null),
    };
    const picker = createBuildingPicker(ctx);
    // osm:way/2: entries 3 and 4, lighter, towards the highlight's yellow; the rest as they were.
    await picker.show({ ref: 'osm:way/2', key: 'n:1_2' });
    const lit = [1, 2, 3, 4, 5, 6].map((e) => atlas.entry(tile, e));
    expect([lit[0], lit[1], lit[4], lit[5]]).toEqual([before[0], before[1], before[4], before[5]]);
    for (const e of [2, 3]) {
      expect(lit[e]![0]).toBeGreaterThan(before[e]![0]!);
      expect(lit[e]![3]).toBe(255);
    }
    // No geometry: no overlay, the tile not read again.
    expect(overlay).toBeNull();
    expect(reads).toBe(0);
    // A part's pick highlights its building (the panel's parent).
    await picker.show({ ref: 'osm:way/9', key: 'n:1_2', parent: { ref: 'osm:way/3' } });
    expect(atlas.entry(tile, 3)).toEqual(before[2]);
    expect(atlas.entry(tile, 5)).not.toEqual(before[4]);
    // Closed: as they were.
    await picker.show(null);
    expect([1, 2, 3, 4, 5, 6].map((e) => atlas.entry(tile, e))).toEqual(before);
    // Where the drawn style does not show the palette (the Model style), the overlay as well: the
    // tile is read again for its triangles (here it cannot be: none drawn).
    const model = createBuildingPicker({ ...ctx, drawsPalette: () => false });
    await model.show({ ref: 'osm:way/2', key: 'n:1_2' });
    expect(atlas.entry(tile, 3)).not.toEqual(before[2]);
    expect(reads).toBe(1);
    await model.show(null);
    expect(atlas.entry(tile, 3)).toEqual(before[2]);
    // A tile gone while highlighted: its texels are not written back.
    await picker.show({ ref: 'osm:way/1', key: 'n:1_2' });
    atlas.remove(tile);
    const other = palette(6);
    other.colours.fill(9, 4);
    const next = atlas.place(other);
    expect(next.offset).toBe(tile.offset);
    await picker.show(null);
    expect([1, 2].map((e) => atlas.entry(next, e))).toEqual([
      [9, 9, 9, 9],
      [9, 9, 9, 9],
    ]);
    atlas.dispose();
  });
});
