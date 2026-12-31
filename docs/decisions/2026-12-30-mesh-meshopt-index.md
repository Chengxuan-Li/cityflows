# The stepped meshes' index as meshoptimizer's: tile format 4

Date: 2026-12-30. TASK-736, branch `task/736-meshopt` (from `task/731-mesh-steps` 2c968b23).
Adds meshoptimizer 1.3.0 (MIT, owner's approval; NOTICE) as a page dependency. Contract change:
the tiled container's version (`src/tiled/format.ts`) and the stepped meshes' index
(`src/tiled/geometry3d.ts`); nothing in `src/schema` or `docs/architecture.md`.

## The measurement

731's sample (729's three units and neighbours, 98 tiles of 11 layers) of the 731 root
(`bfe81b6ab308d76b`), each tile's stepped meshes stored again from 731's own quantised values
(the grid's integers, the octahedral pairs, the float attributes' bits: nothing converted), gzip -9.
meshoptimizer's vertex codec (v1, level 3; positions as Int32 x, y, z and a pad, or Uint16 less a
base where they fit; the other attributes padded to 4 bytes) and its index codec (index buffer for
triangles, index sequence for line segments):

| layer | 731 (steps) | b: meshopt vertices and index | cI: meshopt index only |
| --- | ---: | ---: | ---: |
| ground | 24,842 KiB | −4.3 % | −10.1 % |
| 3d | 4,438 KiB | +0.8 % | −3.2 % |
| rail | 4,395 KiB | +0.3 % | −10.8 % |
| ground-near | 4,273 KiB | −6.1 % | −10.4 % |
| roofs | 2,351 KiB | +15.6 % | −0.6 % |
| water-far | 1,514 KiB | +8.8 % | −4.9 % |
| rail-near | 1,380 KiB | +25.6 % | −1.3 % |
| street | 1,043 KiB | +35.9 % | +0.1 % |
| far | 982 KiB | +2.8 % | −0.9 % |
| water | 908 KiB | +6.9 % | −4.2 % |
| footbridges | 194 KiB | −2.5 % | −16.8 % |
| all | 46,321 KiB | +0.1 % | **−8.1 %** |

Positions as Uint16 less a base: −0.0 % in all. Meshoptimizer for the vertices with 731's index
steps: +8.2 %; the index and one kind of attribute through it: positions −4.5 %, normals −6.7 %,
the other attributes −5.4 %. The vertex codec does no better than 731's steps under gzip (its
output is already entropy-coded where gzip finds the steps' runs); its index codec (each
triangle's edges against those just seen) is much smaller than the index's steps.

Decode in Chromium 156, the page's pool of 4 workers (gunzip with `DecompressionStream`, then the
meshes as `readMesh` gives them), the sample in memory, medians of 7 (a second run of 5 agrees):

| ms a tile | 731 | b | cI |
| --- | ---: | ---: | ---: |
| workers | 31.2 | 25.3 | 26.2 (−16 %) |
| main thread, CPU x1 | 28.2 | 21.6 | 24.2 (−14 %) |
| main thread, CPU x4 | 160.0 | 128.5 | 134.7 (−16 %) |

meshoptimizer's decoder is ready in a worker in under 1 ms after its script; the chunk is 26 KB
(7.2 KB gzipped), fetched once a worker.

## The choice: the index only (cI)

8 % fewer bytes (under the task's 10 %) and a sixth less decode time: adopted for the decode, with
the bytes. The vertices stay 731's steps. In a stepped mesh written with meshoptimizer's encoder
the index is `<mesh>:index:meshopt` and the mesh's entry says `meshopt: 'triangles'` (index
buffer) or `'lines'` (index sequence: the transit layers' line parts, `MeshSource.lines`, a pair
of a line kept as it is). A file with one is container version 4; the reader reads 4, 3 and 2.
The encoder is a build's (`bench/meshopt.ts`, imported by the benches that write or read meshes):
without it, stepped meshes are written as 731's, format 3, byte for byte (T703's pins unchanged).
The decoder is loaded by the tile decode handler before its first tile (`loadMeshoptDecoder`): in
the page, the decode workers alone fetch its chunk.

The index codec keeps the triangles and their order (TASK-712's ref runs hold) but may turn a
triangle's corners (a, b, c as b, c, a or c, a, b): the winding stays, only what one corner alone
gives can change. Those are the building shaders' flat varyings (`windowSeed`, `facade`, and
`uv` in a mesh with `windowInfo`: context.ts, style-pass.ts, church-lights.ts) and far-roofs.ts's
first corner (`facade`, the colour, `windowInfo` z ≤ 0, `uv` y < 0.5). On the sample 3.2 M of
8.2 M triangles turn; on none of them do those differ between corners. The transcode checks it on
every turned triangle of every tile.

## The transcode

`bench/tiles-restep.ts` (731's) stores a stepped archive again, now with the meshoptimizer index,
and checks each tile against its source: the same attributes, the same triangles in order (a
turned one's corners agreeing as above), a line's pairs as they were, every other array and the
meta but the meshes' entries the same. The 731 root was stored so into `a2/build-736`.
Release `e5633b070617de6d` (732 archives of 55 packs, 13 minutes on 24 processes; every tile
passed, 599 M triangles turned, none with differing corners):

| layer | 731 | 736 | |
| --- | ---: | ---: | ---: |
| ground | 5,667 MB | 5,009 MB | −11.6 % |
| 3d | 1,527 MB | 1,441 MB | −5.6 % |
| water | 710 MB | 676 MB | −4.8 % |
| roofs | 656 MB | 651 MB | −0.6 % |
| water-far | 644 MB | 612 MB | −5.0 % |
| ground-near | 555 MB | 508 MB | −8.4 % |
| street | 459 MB | 459 MB | −0.2 % |
| far | 153 MB | 149 MB | −2.4 % |
| rail | 130 MB | 111 MB | −14.6 % |
| rail-near | 77 MB | 76 MB | −1.6 % |
| airport, footbridges, landforms, waterworks, monorail | 18 MB | 17 MB | −7 % |
| all mesh layers | 10.60 GB | 9.71 GB | −8.4 % |
| the release's tiles | 16.45 GB | 15.56 GB | −5.4 % |

The join (the far roofs', the coarse one) and the tree clumps are not transcoded and stay as
they were (format 2), as 731 left them.

## What a page before this one does with the new tiles

731's page reads formats 3 and 2: each format 4 tile fails to decode and is not drawn, and is
asked for again while wanted, as 731's note describes for its own change. The page and the
release go out together.
