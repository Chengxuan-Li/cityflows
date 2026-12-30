import type { Mesh, MeshLambertMaterial } from 'three';
import { describe, expect, it } from 'vitest';
import { roofsView } from '../../src/tiled/layers/roofs/view';
import type { LayerTile, LayerViewContext } from '../../src/tiled/layers/types';

// TASK-727: the roofs layer's guessed roofs draw with the near buildings' Model program (TASK-584:
// one program, 11 to 15 s to compile under ANGLE's Direct3D 11, compiled at the start), so their
// material has the near buildings' defines in their order (view3d.ts: `buildingMaterial` with the
// palette, then LIT_WINDOWS), TASK-722's palette among them, and each roof vertex index 0 (its own
// colour).

describe('T727: one Model building program', () => {
  it('draws the guessed roofs with the near buildings’ defines and their own colours', () => {
    const view = roofsView.create({
      look: { palette: { buildings: { window: 0x2a3442 } } },
    } as unknown as LayerViewContext);
    const tile: LayerTile = {
      layer: 'roofs',
      key: '0_0',
      origin: { x: 100, z: 200 },
      meshes: {
        roofs: {
          attributes: {
            position: { array: Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]), itemSize: 3 },
            color: { array: Uint8Array.from([200, 0, 0, 200, 0, 0, 200, 0, 0]), itemSize: 3 },
          },
          index: Uint32Array.from([0, 1, 2]),
        },
      },
      instances: {},
      extra: null,
    } as unknown as LayerTile;
    const [roof] = view.objects(tile) as Mesh[];
    const material = roof!.material as MeshLambertMaterial;
    expect(Object.keys(material.defines ?? {})).toEqual(['CF_PALETTE', 'LIT_WINDOWS']);
    expect([...(roof!.geometry.getAttribute('colourIndex').array as Uint8Array)]).toEqual([
      0, 0, 0,
    ]);
  });
});
