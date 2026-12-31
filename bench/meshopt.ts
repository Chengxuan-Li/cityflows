import { MeshoptEncoder } from 'meshoptimizer/encoder';
import { loadMeshoptDecoder, setMeshoptEncoder } from '../src/tiled/geometry3d';

// TASK-736 (docs/decisions/2026-12-30-mesh-meshopt-index.md): imported for its effect by the
// benches that write or read the tiles' meshes: the stepped meshes' indices are written as
// meshoptimizer's (geometry3d.ts `setMeshoptEncoder`) and read with its decoder.
await MeshoptEncoder.ready;
setMeshoptEncoder(MeshoptEncoder);
await loadMeshoptDecoder();
