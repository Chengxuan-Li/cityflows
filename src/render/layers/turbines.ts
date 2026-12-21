import type { Graphics } from 'pixi.js';
import type { ContextFeature } from '../../schema';
import type { MapPalette } from '../style';

/** The prevailing wind the map draws rotors against: from the west-south-west, as the 3D view's
 * fair weather (render3d/effects.ts `fairWeather`). */
const windFromDeg = 250;

/** A wind turbine's tower base diameter, m, by hub height and rotor diameter (as the 3D tower). */
export const towerBaseM = (hubM: number, rotorM: number) =>
  Math.max(3, 0.04 * hubM + 0.02 * rotorM);
/** How far upwind of the tower axis the rotor turns, m. */
export const rotorOverhangM = (rotorM: number) => 0.05 * rotorM + 1;

/** The wind turbines on the map, in metres: the tower's base, the nacelle reaching upwind to the
 * rotor, and the rotor a bar of its diameter across the prevailing wind. */
export function drawTurbines(
  g: Graphics,
  features: readonly ContextFeature[],
  palette: MapPalette,
) {
  const f = (windFromDeg * Math.PI) / 180;
  // Upwind in the map's frame (x east, y south), and the rotor's plane across it.
  const ux = Math.sin(f),
    uy = -Math.cos(f);
  const edge = palette.context.wallEdge;
  for (const feature of features) {
    if (feature.kind !== 'point' || feature.class !== 'wind_turbine') continue;
    const { x, y } = feature.pos;
    const hubM = feature.heightM ?? 135,
      rotorM = feature.crownM ?? 115;
    const r = rotorM / 2,
      o = rotorOverhangM(rotorM);
    const cx = x + ux * o,
      cy = y + uy * o;
    g.circle(x, y, towerBaseM(hubM, rotorM) / 2)
      .fill(palette.context.building)
      .stroke({ color: edge, width: 0.4 });
    g.moveTo(x, y)
      .lineTo(cx, cy)
      .stroke({ color: edge, width: 0.03 * rotorM + 1.5, cap: 'butt' });
    g.moveTo(cx - uy * r, cy + ux * r)
      .lineTo(cx + uy * r, cy - ux * r)
      .stroke({ color: edge, width: Math.max(1.2, 0.025 * rotorM), cap: 'round' });
  }
}
