# Every mesh stored by steps, normals octahedral: tile format 3

Date: 2026-12-30. TASK-731, branch `task/731-mesh-steps` (from `claude/a2-round2` d2529828).
Adopts TASK-729's bench (smaller numbers in the mesh tiles) with the owner's approval of the
format change. Contract change: the tiled container's version (`src/tiled/format.ts`) and the mesh
tiles' stored form (`src/tiled/geometry3d.ts`); nothing in `src/schema` or `docs/architecture.md`.

## The choice: 728's steps, not 729's form beside them

TASK-729 stored positions as 16-bit integers on a world lattice, less a base a mesh and axis,
in byte planes; TASK-728 had already stored the far tiers and the terrain ground as steps on the
world's grid (each value's difference from the vertex before, zigzagged, Uint32 byte planes, the
other Float32 attributes as steps of their bits, the index as steps from its highest vertex).
Measured on 729's sample (the same three units and neighbours, 98 tiles of 11 layers of the live
R7 release; `gzip -9`, all mesh tiles re-read and stored again):

| form (same steps: 1/64 m near, 1/256 m ground, 1/16 m far) | bytes | against the floats |
| --- | ---: | ---: |
| the floats (as stored before 728) | 74,565 KiB | |
| as stored now (728's ground and far water) | 70,168 KiB | −5.9 % |
| 729: 16-bit integers with a base, octahedral normals | 59,629 KiB | −20.0 % |
| 729 with 728's float steps and index steps | 54,279 KiB | −27.2 % |
| 728's steps | 48,194 KiB | −35.4 % |
| **728's steps, octahedral normals** | **47,252 KiB** | **−36.6 %** |
| the same, steps of 16 bits where they fit | 47,158 KiB | −36.8 % |

The steps win on every layer (3d −45 %, street −59 %, rail −61 %, ground-near −53 %, roofs −15 %;
729's form: −35, −29, −29, −33, −9 %), because neighbouring vertices lie close and a building's
vertices share its facade, seed and window values, so most steps are small or 0, which an absolute
16-bit value is not. The reader is the simpler one too: 728's `readMesh` already reads steps of any
size; only the normals are new (some 20 lines). Steps in 16 bits save 0.2 % more for a second path
in the reader: not taken. The normals' two Int8 interleaved beat them split by component (−35.9 %)
and as steps (−35.8 %).

## The form (format 3)

- Every mesh of the near 3D tiles and of the mesh layers (street, footbridges, roofs, water,
  ground-near, rail, rail-near, airport, landforms, waterworks, monorail) is stored by steps of
  `NEAR_STEP_M` = 1/64 m (half a step 7.8 mm), on the world's grid of the step, x, y and z alike.
  The far 3D tiles take `FAR_STEP_M` (1/16 m), as the far roofs' join and the far water already do;
  the terrain ground keeps `GROUND_STEP_M` (1/256 m).
- In a mesh stored by steps, `normal` and `smoothNormal` (Int8, three a vertex) are stored as an
  octahedral pair, two Int8 a vertex (`<mesh>:<name>:oct`, the attribute's entry `oct: true`): of the
  pair's four roundings, the one whose normal lies nearest the Int8 one, 0.73° at most. A zero
  normal (a degenerate triangle's) is the pair (−128, −128) and comes back zero. The reader gives
  back Int8 normals, three a vertex, as before; the page's materials are unchanged.
- The container's version is 3 for a file with a mesh stored by steps, 2 for every other file (byte
  for byte as before). The reader reads 3 and 2, so a release can mix tiles of both; a pack and a
  release built now say `format: 3`.
- The 1/64 m keeps what lies on the roads apart: paint at +20 mm stays at least 4 mm over the road
  (each vertex moves by half a step at most); the ground's kinds a few
  millimetres apart (the airside, the lots) are held apart by their polygon-offset tiers
  (render3d/ground-depth.ts), not by their heights.

## The transcode

No rebuild: `bench/tiles-restep.ts` stores any mesh layer's archive again (each tile's meshes read
in either form and stored by steps, everything else in the file the same bytes) and checks each tile
against the one it was: the same meshes, attributes and index, each position exactly
`round(world / step) * step` (so within half a step, and a vertex two tiles share stays one: both
round the same world value), each normal within a degree, every other value, array and the meta the
same. The live R7 release (`ac9d78da54a5ed38`) was stored again so into `a2/build-731` (release
`bfe81b6ab308d76b`; 732 archives of 55 packs, 13 minutes on 24 processes): every tile passed.

| layer | before | after | |
| --- | ---: | ---: | ---: |
| 3d | 2,958 MB | 1,527 MB | −48 % |
| water | 1,397 MB | 710 MB | −49 % |
| ground-near | 1,061 MB | 555 MB | −48 % |
| street | 1,048 MB | 459 MB | −56 % |
| roofs | 742 MB | 656 MB | −12 % |
| rail | 341 MB | 130 MB | −62 % |
| far | 310 MB | 153 MB | −51 % |
| rail-near | 187 MB | 77 MB | −59 % |
| airport, footbridges, landforms, waterworks, monorail | 40 MB | 18 MB | −54 % |
| ground (728's, now with octahedral normals) | 5,776 MB | 5,667 MB | −1.9 % |
| water-far (728's, now with octahedral normals) | 691 MB | 644 MB | −6.9 % |
| all mesh layers | 14.55 GB | 10.60 GB | −27 % |
| the release's tiles | 20.41 GB | 16.45 GB | −19 % |

The far roofs' join (728's steps, no normals) gains nothing and stays as it was (format 2), as do
the coarse join and the tree clumps; the release mixes both formats.

## What a page before this one does with the new tiles

It reads format 2 only: each format 3 tile fails to decode ("Tiled format 3; this reader reads 2",
checked with the reader of d2529828) and is not drawn: the meshes of every layer above are missing,
the instances, the far roofs' join, the coarse levels and the traffic still show. Its loader asks for
a failed tile again while it is wanted, after 4 s doubling to 2 minutes (tiles.ts `RETRY_MS`), so an
old page left open on a new release keeps fetching the tiles it cannot read. The page and the release
go out together; a page open across the change must be reloaded. Tiles of format 2 are read by both.
