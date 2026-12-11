import { Graphics, type GraphicsContext, GraphicsContextSystem, type Renderer } from 'pixi.js';
import { describe, expect, it } from 'vitest';
import { slimGraphics } from './slim-graphics';
import { replayable } from './tiled-graphics';

// TASK-523: enough of a renderer for Pixi's graphics context system to build a context's batches.
// The upload into GPU buffers needs a GL context, so it stands in as a copy of the sizes it reads.
function contextSystem() {
  const renderer = {
    uid: 7,
    gc: { now: 0, addResourceHash() {} },
    limits: { maxBatchableTextures: 16 },
  } as unknown as Renderer;
  const system = new GraphicsContextSystem(renderer);
  Object.assign(system, {
    _initContextRenderData(context: GraphicsContext) {
      const gpu = context._gpuData[renderer.uid]!;
      const { vertices, indices } = gpu.geometryData;
      const batcher = {
        attributeSize: vertices.length / 2,
        indexSize: indices.length,
        batches: [{ elements: [...gpu.batches] }],
        batchIndex: 1,
      };
      gpu.graphicsData = { batcher } as unknown as typeof gpu.graphicsData;
      return gpu.graphicsData;
    },
  });
  Object.assign(renderer, { graphicsContext: system });
  slimGraphics(renderer);
  return system;
}

function squares(graphics: Graphics, count: number, offset = 0) {
  for (let i = 0; i < count; i++)
    graphics.poly([i + offset, 0, i + offset + 0.5, 0, i + offset + 0.5, 0.5]).fill(0x336699);
  return graphics;
}

describe('slimGraphics', () => {
  it('keeps only the GPU buffers of a large context once they are built', () => {
    const system = contextSystem();
    const graphics = squares(new Graphics(), 300);
    const gpu = system.updateGpuContext(graphics.context);
    expect(gpu.isBatchable).toBe(false);
    expect(gpu.geometryData.vertices.length).toBe(300 * 3 * 2);

    const data = system.getContextRenderData(graphics.context);
    expect(data.batcher.attributeSize).toBeGreaterThan(0);
    expect(data.batcher.indexSize).toBe(300 * 3);
    // The CPU copy of the triangles and the per-shape batches are released...
    expect(gpu.geometryData.vertices).toHaveLength(0);
    expect(gpu.geometryData.uvs).toHaveLength(0);
    expect(gpu.geometryData.indices).toHaveLength(0);
    // ...but one batch stays, since Pixi skips a context with none when it draws.
    expect(gpu.batches).toHaveLength(1);
    expect(data.batcher.batches[0]!.elements).toHaveLength(0);
    // The same render data serves later frames.
    expect(system.getContextRenderData(graphics.context)).toBe(data);
    // Bounds stay cached for culling.
    expect(graphics.bounds.maxX).toBeCloseTo(299.5);
  });

  it('drops the shape copies of the paths and rebuilds them when the context changes', () => {
    const system = contextSystem();
    const graphics = squares(new Graphics(), 300);
    system.updateGpuContext(graphics.context);
    system.getContextRenderData(graphics.context);
    const [first] = graphics.context.instructions;
    if (first?.action !== 'fill') throw new Error('Expected a fill');
    expect((first.data.path as unknown as { _shapePath: unknown })._shapePath).toBeNull();
    // The shapes are rebuilt from the recorded path when read.
    expect(first.data.path.shapePath.shapePrimitives).toHaveLength(1);

    squares(graphics, 10, 1000);
    const gpu = system.updateGpuContext(graphics.context);
    expect(gpu.geometryData.vertices.length).toBe(310 * 3 * 2);
    const data = system.getContextRenderData(graphics.context);
    expect(data.batcher.indexSize).toBe(310 * 3);
    expect(gpu.geometryData.vertices).toHaveLength(0);
  });

  it('drops the recorded paths too of a context a tiled layer rebuilds from its own record', () => {
    const system = contextSystem();
    const graphics = squares(new Graphics(), 300);
    replayable.add(graphics.context);
    system.updateGpuContext(graphics.context);
    system.getContextRenderData(graphics.context);
    expect(graphics.context.instructions).toHaveLength(0);
    expect(graphics.bounds.maxX).toBeCloseTo(299.5);
  });

  it('leaves a small context that Pixi batches with others whole', () => {
    const system = contextSystem();
    const graphics = squares(new Graphics(), 10);
    const gpu = system.updateGpuContext(graphics.context);
    expect(gpu.isBatchable).toBe(true);
    system.getContextRenderData(graphics.context);
    expect(gpu.geometryData.vertices).toHaveLength(10 * 3 * 2);
    expect(gpu.batches).toHaveLength(10);
    expect(system.getContextRenderData(graphics.context).batcher.batches[0]!.elements).toHaveLength(
      10,
    );
  });
});
