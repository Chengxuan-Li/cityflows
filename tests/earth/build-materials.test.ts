import { ShaderLib, UniformsUtils, type Material } from 'three';
import { describe, expect, it } from 'vitest';
import { buildTile } from '../../src/earth/build';
import { materialFor } from '../../src/earth/build/materials';
import { current } from '../../src/earth/rules';
import { street, tile } from './made-up';

const compiled = (material: Material) => {
  const { vertexShader, fragmentShader, uniforms } = ShaderLib.lambert;
  const shader = { vertexShader, fragmentShader, uniforms: UniformsUtils.clone(uniforms) };
  material.onBeforeCompile(shader as never, undefined as never);
  return shader;
};

describe("a built tile's materials", () => {
  const built = buildTile(tile(street), current);

  it('gives each mesh one, the same for every tile', () => {
    for (const { material, colours } of built.meshes) {
      expect(materialFor(material)).toBe(materialFor(material));
      expect(colours).toBeDefined();
    }
    expect(materialFor('facades')).not.toBe(materialFor('roofs'));
  });

  it("reads in the facades' shader what the mesh carries, and what the app's code asks for", () => {
    const facades = built.meshes.find(({ material }) => material === 'facades')!;
    const { vertexShader, fragmentShader, uniforms } = compiled(materialFor('facades'));
    const declared = [...vertexShader.matchAll(/^attribute \w+ (\w+);$/gm)].map(([, name]) => name);
    expect(declared).toEqual(Object.keys(facades.attributes!));
    const count = facades.positions.length / 3;
    for (const { array, itemSize } of Object.values(facades.attributes!))
      expect(array.length).toBe(count * itemSize);
    // Each varying on both sides, and each `style` uniform of the building code with a value.
    for (const [, name] of fragmentShader.matchAll(/varying \w+ (vDioramaSeed|vFacade|vStyle);/g))
      expect(vertexShader).toContain(` ${name};`);
    const main = fragmentShader.slice(fragmentShader.indexOf('void main() {'));
    const used = new Set([...main.matchAll(/\bstyle[A-Z]\w*/g)].map(([name]) => name));
    for (const name of used) expect(uniforms, name).toHaveProperty(name);
    // Its two halves are in balance.
    const depth = (open: string, close: string) =>
      fragmentShader.split(open).length - fragmentShader.split(close).length;
    expect([depth('{', '}'), depth('(', ')')]).toEqual([0, 0]);
  });
});
