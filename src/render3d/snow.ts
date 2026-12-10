import { Color, Material, type Object3D } from 'three';

// TASK-513: snow lying on the ground, the roofs and the tree crowns while the weather has snow
// cover (TASK-511's `Weather.snowCover`). One term in each snowy material's own shader, so it adds
// no pass: after the normal is known, the surface's colour moves toward the snow's by
// - the weather's cover (the snow preset sets 1);
// - the share of a surface's snow that lies on its kind (`snowLies`, the reasons at each call);
// - the surface's pitch: the roof shape coefficient μ1 of EN 1991-1-3 (Eurocode 1, snow loads) is
//   0.8 up to 30°, falls linearly to 0 at 60° and is 0 beyond, as snow slides off steep roofs. The
//   cover is μ1 / 0.8: whole on flat ground and roofs up to 30°, none on walls. Tree crowns hold
//   snow on their foliage and twigs, not on a smooth face: their cover ends 25° steeper (at 85°),
//   so a conifer's steep crown (about 70° in the map's kit) is half white.
// The term is compiled in only while snow shows (`CF_SNOW`), so without it every program is as
// before and Low draws exactly as it did. A material whose surfaces are partly snow-free (open
// water in the context ground) defines `CF_SNOW_HERE` as a GLSL expression, 0 where none lies.

export const snowUniforms = {
  snowCover: { value: 0 },
  snowColour: { value: new Color(0xf4f6f8) },
};

/** Fresh snow's albedo is about 0.8 to 0.9: a white with the faint blue of its sky light. On the
 * dark map palette (TASK-166 keeps the canvas dark) it is the lightest ground tone instead. */
export const snowColours = { light: 0xf4f6f8, dark: 0x6b7178 } as const;

const chunk = `#include <normal_fragment_maps>
#ifdef CF_SNOW
{
  vec3 snowUp = inverseTransformDirection(normal, viewMatrix);
  float snowPitch = degrees(acos(clamp(snowUp.y, -1.0, 1.0)));
  float snowShare = clamp((snowSteep - snowPitch) / 30.0, 0.0, 1.0);
  #ifdef CF_SNOW_HERE
  snowShare *= CF_SNOW_HERE;
  #endif
  diffuseColor.rgb = mix(diffuseColor.rgb, snowColour, snowCover * snowLies * snowShare);
}
#endif`;

/** Lets snow lie on `material`'s surfaces, `lies` (0 to 1) of the weather's cover, none steeper than
 * `steep` degrees. Chains the material's own shader changes; the term compiles in only while
 * `setSnow` turns it on. */
export function snowy<M extends Material>(material: M, lies: number, steep = 60) {
  const previous = material.onBeforeCompile;
  // three keys a program by the material's onBeforeCompile source unless it has its own key; the
  // wrapper's source is the same for every material, so the key carries what it wraps.
  const own =
    material.customProgramCacheKey === Material.prototype.customProgramCacheKey
      ? undefined
      : material.customProgramCacheKey.bind(material);
  const wrapped = previous.toString();
  material.customProgramCacheKey = () => `snow:${own ? own() : wrapped}`;
  material.userData.snowLies = lies;
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer);
    shader.uniforms.snowCover = snowUniforms.snowCover;
    shader.uniforms.snowColour = snowUniforms.snowColour;
    shader.uniforms.snowLies = { value: lies };
    shader.uniforms.snowSteep = { value: steep };
    shader.fragmentShader =
      '#ifdef CF_SNOW\nuniform float snowCover, snowLies, snowSteep; uniform vec3 snowColour;\n#endif\n' +
      shader.fragmentShader.replace('#include <normal_fragment_maps>', chunk);
  };
  return material;
}

/** Turns the snow term on or off in every snowy material under `root`; true when any program
 * changes (the caller requests the new programs together). */
export function setSnow(root: Object3D, on: boolean) {
  let changed = false;
  root.traverse((object) => {
    const material = (object as Partial<{ material: Material | Material[] }>).material;
    if (!material) return;
    for (const m of [material].flat()) {
      if (m.userData.snowLies === undefined) continue;
      const defines = ((m as Material & { defines?: Record<string, string> }).defines ??= {});
      if ('CF_SNOW' in defines === on) continue;
      if (on) defines.CF_SNOW = '';
      else delete defines.CF_SNOW;
      m.needsUpdate = true;
      changed = true;
    }
  });
  return changed;
}
