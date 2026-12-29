// Prototype (not for main): what the globe changed in the application's shaders for a scene whose origin
// moves is off by default (src/render3d/style-pass.ts, style-looks.ts, crowns.ts). This file must import
// nothing of dev/globe: the near detail turns the trees' own seed on when it is loaded (detail.ts).
import { MeshBasicMaterial, PerspectiveCamera, type Vector2, type WebGLRenderer } from 'three';
import { describe, expect, it } from 'vitest';
import { leafy, treeSeedOwn } from '../../src/render3d/crowns';
import { fragmentTail } from '../../src/render3d/style-looks';
import { StylePass } from '../../src/render3d/style-pass';

describe('a scene whose origin stays', () => {
  it('has its patterns from the origin of the scene', () => {
    const pass = new StylePass({} as WebGLRenderer, new PerspectiveCamera());
    const { uniforms } = pass as unknown as { uniforms: Record<string, { value: Vector2 }> };
    expect(uniforms.stylePatternOrigin!.value.toArray()).toEqual([0, 0]);
    pass.setPatternOrigin(3, -4);
    expect(uniforms.stylePatternOrigin!.value.toArray()).toEqual([3, -4]);
    const part = { lambert: true, coloured: false, windowed: false };
    const tail = fragmentTail('model', { e: 'ground', ...part });
    expect(tail).toContain('vec2 patternXz = wp.xz + stylePatternOrigin;');
  });

  it('has the seed of a tree from its place in the scene', () => {
    expect(treeSeedOwn.value).toBe(0);
    const material = new MeshBasicMaterial();
    leafy(material, false, false);
    const shader = {
      uniforms: {} as Record<string, unknown>,
      vertexShader: '#include <begin_vertex>',
    };
    material.onBeforeCompile(shader as never, {} as WebGLRenderer);
    expect(shader.uniforms.cfSeedOwn).toBe(treeSeedOwn);
    expect(shader.vertexShader).toContain('cfSeedOwn > 0.5 ? instanceMatrix[3].xz : cfO.xz');
  });
});
