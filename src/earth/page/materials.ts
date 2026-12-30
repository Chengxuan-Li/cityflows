/** How each mesh of a built tile is drawn, by its `material` name. The one place that chooses. */
import { MeshLambertMaterial, type Material, type MeshLambertMaterialParameters } from 'three';

function lambert(parameters: MeshLambertMaterialParameters) {
  const material = new MeshLambertMaterial(parameters);
  if (!parameters.vertexColors) return material;
  // The colours come as they are written (`#rrggbb`); light is reckoned in linear ones.
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace(
      '#include <color_vertex>',
      `#include <color_vertex>
      vColor.rgb = mix(
        pow( vColor.rgb * 0.9478672986 + 0.0521327014, vec3( 2.4 ) ),
        vColor.rgb * 0.0773993808,
        vec3( lessThanEqual( vColor.rgb, vec3( 0.04045 ) ) )
      );`,
    );
  };
  return material;
}

const painted = lambert({ vertexColors: true });
// Panes lie on their walls: from afar the depth cannot tell the two apart.
const panes = { polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 };
const paintedGlass = lambert({ vertexColors: true, ...panes });
const plain: Record<string, Material> = {
  walls: lambert({ color: '#e6dfd2' }),
  roofs: lambert({ color: '#b98a72' }),
  glass: lambert({ color: '#7f97a6', ...panes }),
  trees: lambert({ color: '#7f9c66' }),
};

/** The material of a mesh, shared by all tiles; `coloured` when its vertices bring their colours. */
export const materialOf = (name: string, coloured: boolean): Material =>
  coloured ? (name === 'glass' ? paintedGlass : painted) : (plain[name] ?? plain.walls!);
