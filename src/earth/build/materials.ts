import { MeshLambertMaterial, type Material, type MeshLambertMaterialParameters } from 'three';
import { windowLitGlsl } from '../../render/lighting';
import { head, looks } from '../../render3d/style-looks';
import { themeTexture } from '../../render3d/themes';
// The types are rows of that table.
import './type-looks';
import { facadeAttributes, gridAttributes, type AttributeSizes } from './writer';

// How the page draws the meshes of a built tile, by their `material`. `facades` are the walls and
// roofs with the numbers the app's building shader reads: its windows, shopfronts, doors, brick and
// tiles are drawn by the Model city's own code (src/render3d/style-looks.ts), and lit by the
// page's lights as any other surface. The other meshes are plain, in the colours of their vertices.

/** The vertices' colours come as they are written (sRGB); light is reckoned in linear ones. */
const linearColours = `#include <color_vertex>
  vColor.rgb = mix(pow((vColor.rgb + 0.055) / 1.055, vec3(2.4)), vColor.rgb / 12.92,
    vec3(lessThanEqual(vColor.rgb, vec3(0.04045))));`;

const put = (code: string, chunk: string, by: string) => {
  if (code.split(chunk).length !== 2) throw new Error(`the shader has not one ${chunk}`);
  return code.replace(chunk, by);
};

const declared = (sizes: AttributeSizes) =>
  Object.entries(sizes)
    .map(([name, { itemSize: n }]) => `attribute ${n === 1 ? 'float' : `vec${n}`} ${name};\n`)
    .join('');

function painted(parameters: MeshLambertMaterialParameters = {}) {
  const material = new MeshLambertMaterial({ vertexColors: true, ...parameters });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = put(shader.vertexShader, '#include <color_vertex>', linearColours);
  };
  return material;
}

/** What the Model city's code sets for a surface: the `base` colour of its wall or roof, and of a
 * window its share of the pixel (`pane`) and its glass. A building's own two numbers come from an
 * integer hash instead of a sine, as colour.ts has them for the tiles without this shader. */
const modelCity = put(
  put(
    looks.model.base.building!(looks.model.palette, {
      ...{ e: 'building', lambert: true, coloured: true, windowed: true },
    }),
    'fract(sin(vDioramaSeed * 0.01371 + 1.7) * 43758.5453)',
    'cfShare(uint(vDioramaSeed))',
  ),
  'cfHash2(vec2(fv * 17.0, 2.3))',
  'cfShare(floatBitsToUint(vFacade.x))',
);
const share = `
${windowLitGlsl}
float cfShare(uint x) { return float(cfMix32(x) >> 8u) / 16777216.0; }
`;

const varyings = `
flat varying float vDioramaSeed;
flat varying vec4 vFacade;
flat varying vec2 vStyle;
varying vec3 vWindowInfo, vPlace, vFacing;
`;

let themeTable: ReturnType<typeof themeTexture> | undefined;

function facades() {
  const material = new MeshLambertMaterial({ vertexColors: true });
  material.onBeforeCompile = (shader) => {
    // The style's uniforms that its building code reads: by day, in its own colours, and the table
    // of the design themes (src/render3d/themes), one for all tiles.
    Object.assign(shader.uniforms, {
      styleNight: { value: 0 },
      styleBuildingSat: { value: 1 },
      styleBuildingHue: { value: 0 },
      styleThemes: { value: (themeTable ??= themeTexture()) },
    });
    shader.vertexShader =
      declared(facadeAttributes) +
      varyings +
      put(
        put(shader.vertexShader, '#include <color_vertex>', linearColours),
        '#include <begin_vertex>',
        // Places are the tile's own, so that a pattern stays where it is however the page moves
        // the tile.
        `#include <begin_vertex>
        vDioramaSeed = windowSeed; vFacade = facade; vStyle = wallStyle;
        vWindowInfo = windowInfo; vPlace = position; vFacing = normal;`,
      );
    shader.fragmentShader =
      head +
      varyings +
      share +
      put(
        shader.fragmentShader,
        '#include <color_fragment>',
        `#include <color_fragment>
          {
            vec3 sw = normalize(vFacing), wp = vPlace, base = diffuseColor.rgb;
            vec3 litCol = vec3(1.0), winCol = vec3(0.2);
            float sh = 0.0, pane = 0.0, litw = 0.0;
            vec2 q = abs(sw.y) > 0.6 ? wp.xz
              : vec2(dot(wp.xz, normalize(vec2(-sw.z, sw.x) + 1e-5)), wp.y);
            ${modelCity}
            // Without 'litw', its lit windows: the app has a few by day too.
            diffuseColor.rgb = max(mix(base, winCol, pane), 0.0);
          }`,
      );
  };
  return material;
}

/** The light level's walls: plain windows in bays and storeys (windows.ts `Grid`), which from afar
 * fade to the mean of the wall as the app's do. */
const gridVaryings = `
varying vec2 vWindowAt;
flat varying vec4 vWindowGlass, vWindowStreet, vWindowRows;
`;
function walls() {
  const material = painted();
  material.onBeforeCompile = (shader) => {
    shader.vertexShader =
      declared(gridAttributes) +
      gridVaryings +
      put(
        put(shader.vertexShader, '#include <color_vertex>', linearColours),
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vWindowAt = windowAt;
        vWindowGlass = windowGlass; vWindowStreet = windowStreet; vWindowRows = windowRows;`,
      );
    shader.fragmentShader =
      gridVaryings +
      `vec3 cfLinear(vec3 c) { return mix(pow((c + 0.055) / 1.055, vec3(2.4)), c / 12.92, vec3(lessThanEqual(c, vec3(0.04045)))); }
      ` +
      put(
        shader.fragmentShader,
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          float storeys = floor(vWindowRows.z * 255.0 + 0.5), wide = vWindowGlass.a;
          vec2 at = vWindowAt, in1 = fract(at), px = max(fwidth(at), vec2(1e-5));
          if (at.y < -0.001 || (vWindowStreet.a > 0.5 && at.y < 1.0))
            diffuseColor.rgb = cfLinear(vWindowStreet.rgb);
          float cols = 1.0 - smoothstep(0.5 * wide - px.x, 0.5 * wide + px.x, abs(in1.x - 0.5));
          float rows = smoothstep(vWindowRows.x - px.y, vWindowRows.x + px.y, in1.y)
            * (1.0 - smoothstep(vWindowRows.y - px.y, vWindowRows.y + px.y, in1.y));
          float far = smoothstep(0.18, 0.42, max(px.x, px.y));
          float pane = mix(cols * rows, wide * (vWindowRows.y - vWindowRows.x), far)
            * step(0.0, at.y) * (1.0 - step(storeys, at.y));
          diffuseColor.rgb = mix(diffuseColor.rgb, cfLinear(vWindowGlass.rgb), pane);
        }`,
      );
  };
  return material;
}

// The panes of a church lie on its walls: from afar the depth cannot tell the two apart.
const panes = { polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 };
const made: Record<string, Material> = {};
const makers: Record<string, () => Material> = {
  facades,
  walls,
  glass: () => painted(panes),
};

/** The material of the built meshes with this `material` name, one for all tiles; every one of
 * them brings the colours of its vertices. */
export const materialFor = (name: string): Material => (made[name] ??= (makers[name] ?? painted)());
