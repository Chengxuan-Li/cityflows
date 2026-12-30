import { ShaderLib, UniformsUtils, type Material } from 'three';
import { describe, expect, it } from 'vitest';
import { buildTile } from '../../src/earth/build';
import { toneOf } from '../../src/earth/build/colour';
import { materialFor } from '../../src/earth/build/materials';
import { current } from '../../src/earth/rules';
import { building, street, tile } from './made-up';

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
    // No window is lit by day, and a building's own tones come from no sine (below).
    expect(fragmentShader).not.toContain('totalEmissiveRadiance +=');
    expect(fragmentShader).not.toMatch(/sin\(vDioramaSeed/);
    expect(fragmentShader.split('cfShare(').length - 1).toBe(3);
    // Its two halves are in balance.
    const depth = (open: string, close: string) =>
      fragmentShader.split(open).length - fragmentShader.split(close).length;
    expect([depth('{', '}'), depth('(', ')')]).toEqual([0, 0]);
  });

  it("reads in the light walls' shader what their mesh carries", () => {
    const walls = buildTile(tile(street), current, { detail: 'light' }).meshes[0]!;
    const { vertexShader, fragmentShader } = compiled(materialFor(walls.material));
    const declared = [...vertexShader.matchAll(/^attribute \w+ (\w+);$/gm)].map(([, name]) => name);
    expect(declared).toEqual(Object.keys(walls.attributes!));
    for (const [, names] of fragmentShader.matchAll(/varying \w+ (vWindow[^;]*);/g))
      for (const name of names!.split(', ')) expect(vertexShader).toContain(`${name} = `);
    const depth = (open: string, close: string) =>
      fragmentShader.split(open).length - fragmentShader.split(close).length;
    expect([depth('{', '}'), depth('(', ')')]).toEqual([0, 0]);
  });

  it('draws at `light` in the colours that the shader finds from the same numbers', () => {
    const churches = Array.from({ length: 12 }, (_, i) =>
      building(`church${i}`, i * 60, 0, 20, 40, {
        sub: 'church',
        heightM: 15,
        roof: { shape: 'gabled', heightM: 6 },
      }),
    );
    const at = (detail: 'light' | 'town') => buildTile(tile(churches), current, { detail });
    const [light, town] = [at('light'), at('town')];
    const { attributes, index, owner } = town.meshes.find((m) => m.material === 'facades')!;
    const roofs = light.meshes.find((m) => m.material === 'roofs')!;
    const seen = new Set<string>();
    for (let church = 0; church < churches.length; church++) {
      // What the shader hashes at `town` says which of its two colours the roof has: green or slate.
      const x = attributes!.facade!.array[index[owner!.indexOf(church) * 3]! * 4]!;
      const corner = roofs.index[roofs.owner!.indexOf(church) * 3]! * 3;
      const [red, green] = roofs.colours!.subarray(corner, corner + 2) as unknown as number[];
      const copper = green! > red! + 20;
      expect(copper).toBe(toneOf(x) < 0.55);
      seen.add(String(copper));
    }
    expect(seen.size).toBe(2);
  });
});
