import { MeshLambertMaterial, type BufferGeometry } from 'three';
import type { City, VehicleClass } from '../schema/city';
import { cityMarkingTheme } from '../schema/marking-theme';
import { style } from '../render/style';
import {
  buildBus,
  buildCar,
  buildDoubleDecker,
  buildTruck,
  buildVan,
  doubleDeckHeightM,
  type Detail,
} from './vehicle-bodies';
import { paint } from './vehicle-kit';

/** TASK-533: which road vehicles a city sees, by the app's regional rule (its marking theme,
 * which follows the city's place unless the city sets one): `eu` continental Europe, `uk` the
 * United Kingdom (double-deckers, left-hand kerbs), `na` North America (pickups, conventional
 * trucks). */
export type VehicleRegion = 'eu' | 'uk' | 'na';

export function vehicleRegion(source: Pick<City, 'markingTheme'> & { geo?: City['geo'] }) {
  const theme = cityMarkingTheme(source);
  return theme === 'uk' ? 'uk' : theme === 'us' ? 'na' : 'eu';
}

type Model = {
  name: string;
  vclass: VehicleClass;
  build: (detail: Detail) => BufferGeometry;
  heightM?: number;
};

const catalogue: readonly Model[] = [
  { name: 'sedan', vclass: 'car', build: (d) => buildCar('sedan', d) },
  { name: 'hatchback', vclass: 'car', build: (d) => buildCar('hatchback', d) },
  { name: 'estate', vclass: 'car', build: (d) => buildCar('estate', d) },
  { name: 'suv', vclass: 'car', build: (d) => buildCar('suv', d) },
  { name: 'pickup', vclass: 'car', build: (d) => buildCar('pickup', d) },
  { name: 'van', vclass: 'van', build: buildVan },
  { name: 'truck-box', vclass: 'truck', build: (d) => buildTruck('box', d) },
  { name: 'truck-curtain', vclass: 'truck', build: (d) => buildTruck('curtain', d) },
  { name: 'truck-conventional', vclass: 'truck', build: (d) => buildTruck('conventional', d) },
  { name: 'bus', vclass: 'bus', build: buildBus },
  { name: 'double-decker', vclass: 'bus', build: buildDoubleDecker, heightM: doubleDeckHeightM },
];

export const vehicleModelNames = catalogue.map(({ name }) => name);
export const vehicleModelClasses = catalogue.map(({ vclass }) => vclass);
const model = (name: string) => vehicleModelNames.indexOf(name);

/** The drawn height of each model: its class's, except the UK double-decker's 4.3 m (the bus
 * class is a single-decker's 3.2 m; the simulation does not use height). */
export const vehicleModelHeights = Float32Array.from(
  catalogue,
  ({ vclass, heightM }) => heightM ?? style.vehicleClasses[vclass].heightM,
);

/** Shares of each class's models by region, as [model, weight]; weights sum to 1. Cars follow
 * the regions' body-style mixes (hatchbacks and estates in Europe, SUVs and pickups in North
 * America), trucks the cab layout (cab-over in Europe, bonneted in North America), buses London's
 * and the UK's double-deck fleets. */
const mixes: Record<VehicleRegion, readonly (readonly (readonly [number, number])[])[]> = {
  eu: [
    [
      [model('hatchback'), 0.34],
      [model('sedan'), 0.2],
      [model('estate'), 0.2],
      [model('suv'), 0.26],
    ],
    [[model('van'), 1]],
    [
      [model('truck-box'), 0.5],
      [model('truck-curtain'), 0.5],
    ],
    [[model('bus'), 1]],
  ],
  uk: [
    [
      [model('hatchback'), 0.38],
      [model('sedan'), 0.16],
      [model('estate'), 0.14],
      [model('suv'), 0.32],
    ],
    [[model('van'), 1]],
    [
      [model('truck-box'), 0.5],
      [model('truck-curtain'), 0.5],
    ],
    [
      [model('double-decker'), 0.65],
      [model('bus'), 0.35],
    ],
  ],
  na: [
    [
      [model('sedan'), 0.3],
      [model('suv'), 0.42],
      [model('pickup'), 0.2],
      [model('hatchback'), 0.08],
    ],
    [[model('van'), 1]],
    [[model('truck-conventional'), 1]],
    [[model('bus'), 1]],
  ],
};

/** A vehicle's model, stable for its id: a hash of the id picks from its class's regional mix. */
export function vehicleModelIndex(vclass: number, id: number, region: VehicleRegion = 'eu') {
  const mix = mixes[region][vclass]!;
  if (mix.length === 1) return mix[0]![0];
  const mixed = Math.imul(id ^ (id >>> 16), 0x45d9f3b);
  let u = ((mixed ^ (mixed >>> 16)) >>> 0) / 0x1_0000_0000;
  for (const [index, weight] of mix) {
    u -= weight;
    if (u < 0) return index;
  }
  return mix.at(-1)![0];
}

export function buildVehicleModel(index: number, detail: Detail = 'near') {
  return catalogue[index]!.build(detail);
}

/** Every model at both levels of detail, built once and shared by the moving and parked. */
export class VehicleModelSet {
  readonly near = catalogue.map(({ build }) => build('near'));
  readonly mid = catalogue.map(({ build }) => build('mid'));

  dispose() {
    for (const geometry of [...this.near, ...this.mid]) geometry.dispose();
  }
}

/** The models' material: the body in the instance's colour, every other paint fixed. Head and
 * tail lamps, markers and destination displays glow with `lights` (TASK-163); parts on one
 * side only (bus doors, a van's sliding door) are drawn on the city's kerb side. */
export function vehicleModelMaterial(kerbSide: { value: number }, lights?: { value: number }) {
  const material = new MeshLambertMaterial();
  material.onBeforeCompile = (shader) => {
    shader.uniforms.vehicleLights = lights ?? { value: 0 };
    shader.uniforms.kerbSide = kerbSide;
    shader.vertexShader =
      'attribute vec2 paint;\nuniform float kerbSide;\nflat varying float vPaint;\nvarying vec3 vUnitNormal;\n' +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vPaint = paint.x;
        vUnitNormal = normal;
        // A part for the other kerb collapses to a point and is not drawn.
        if (paint.y != 0.0 && paint.y != kerbSide) transformed = vec3(0.0);`,
      );
    shader.fragmentShader =
      'uniform float vehicleLights;\nflat varying float vPaint;\nvarying vec3 vUnitNormal;\n' +
      shader.fragmentShader
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          int vehiclePaint = int(vPaint + 0.5);
          vec3 vehicleGlow = vec3(0.0);
          if (vehiclePaint == ${paint.glass}) {
            // Dark glass that picks up some sky where it faces up.
            float sky = smoothstep(0.15, 0.95, normalize(vUnitNormal).y);
            diffuseColor.rgb = mix(vec3(0.028, 0.04, 0.052), vec3(0.2, 0.25, 0.3), 0.5 * sky);
          } else if (vehiclePaint == ${paint.tyre}) diffuseColor.rgb = vec3(0.024);
          else if (vehiclePaint == ${paint.rim}) diffuseColor.rgb = vec3(0.6, 0.62, 0.65);
          else if (vehiclePaint == ${paint.trim}) diffuseColor.rgb = vec3(0.045, 0.048, 0.052);
          else if (vehiclePaint == ${paint.head}) {
            diffuseColor.rgb = vec3(0.8, 0.82, 0.84);
            vehicleGlow = vec3(1.6, 1.5, 1.3);
          } else if (vehiclePaint == ${paint.tail}) {
            diffuseColor.rgb = vec3(0.5, 0.03, 0.025);
            vehicleGlow = vec3(1.4, 0.06, 0.04);
          } else if (vehiclePaint == ${paint.amber}) {
            diffuseColor.rgb = vec3(0.85, 0.42, 0.05);
            vehicleGlow = vec3(0.7, 0.32, 0.03);
          } else if (vehiclePaint == ${paint.plate}) diffuseColor.rgb = vec3(0.88, 0.88, 0.84);
          else if (vehiclePaint == ${paint.metal}) diffuseColor.rgb = vec3(0.42, 0.44, 0.47);
          else if (vehiclePaint == ${paint.sign}) diffuseColor.rgb = vec3(0.012);
          else if (vehiclePaint == ${paint.signText}) {
            diffuseColor.rgb = vec3(0.85, 0.36, 0.043);
            vehicleGlow = vec3(0.55, 0.24, 0.028);
          } else if (vehiclePaint == ${paint.roofKit}) diffuseColor.rgb = vec3(0.74, 0.75, 0.76);
          else if (vehiclePaint == ${paint.shade}) diffuseColor.rgb *= 0.55;`,
        )
        .replace(
          '#include <emissivemap_fragment>',
          '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vehicleLights * vehicleGlow;',
        );
  };
  return material;
}
