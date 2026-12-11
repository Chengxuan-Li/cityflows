import type { GraphicsContext, GraphicsContextSystem, Renderer } from 'pixi.js';
import { replayable } from './tiled-graphics';

/**
 * TASK-523: Pixi keeps three copies of every drawn shape for as long as a Graphics lives: the
 * path the draw call recorded, the shapes built from it, and the triangles (plain number arrays,
 * eight bytes a coordinate, on the JS heap) that it copies into the GPU buffers. For a context too
 * large to batch with others (more than 400 vertices) the triangles and shapes are never read again
 * once its buffers are built: a later frame draws from the buffers (WebGL and WebGPU never read
 * the shapes a draw batch lists), and a change to the context rebuilds all of it from the recorded
 * paths. Release them there, so a map holds its geometry in
 * array buffers and on the GPU rather than in the tab's JS heap.
 */
export function slimGraphics(renderer: Renderer): void {
  const system = renderer.graphicsContext as GraphicsContextSystem;
  const build = system.getContextRenderData.bind(system);
  system.getContextRenderData = (context: GraphicsContext) => {
    const gpu = context._gpuData[renderer.uid];
    if (gpu?.graphicsData) return gpu.graphicsData;
    const data = build(context);
    if (gpu && !gpu.isBatchable) {
      // Pixi draws nothing for a context without a batch; one stands for them all.
      gpu.batches.length = Math.min(gpu.batches.length, 1);
      gpu.geometryData = { vertices: [], uvs: [], indices: [] };
      // Each draw batch the buffers were packed into still lists the shapes it packed.
      const { batcher } = data;
      for (let i = 0; i < batcher.batchIndex; i++) batcher.batches[i]!.elements = [];
      for (const batch of gpu.batches) batch.geometryData = gpu.geometryData;
      // A tile of a `TiledGraphics` is rebuilt from the tile's own record: its paths can go too.
      if (replayable.has(context)) {
        void context.bounds;
        context.instructions.length = 0;
      }
      for (const instruction of context.instructions) {
        if (instruction.action === 'texture') continue;
        const path = instruction.data.path as unknown as { _shapePath: unknown; _dirty: boolean };
        path._shapePath = null;
        path._dirty = true;
      }
    }
    return data;
  };
}
