import type { Graphics } from 'pixi.js';
import type { ContextFeature } from '../../schema';
import type { MapPalette } from '../style';
import { guyAnchors, isStructure, structureSize } from '../structures';

/** Structures in plan: a disc of each one's diameter (at least a metre), dark with a pale edge; a
 * tank, silo or cooling tower is a pale disc edged dark, as a roof seen from above. A guyed mast
 * shows its three anchors. */
export function drawStructures(
  g: Graphics,
  features: readonly ContextFeature[],
  palette: MapPalette,
) {
  const { building, buildingEdge } = palette.context;
  for (const f of features) {
    if (!isStructure(f)) continue;
    const s = structureSize(f);
    if (!s) continue;
    const roofed = s.kind === 'storage_tank' || s.kind === 'silo' || s.kind === 'cooling_tower';
    const r = Math.max(1, s.kind === 'crane' ? 2 : s.diameterM) / 2;
    g.circle(f.pos.x, f.pos.y, r)
      .fill(roofed ? building : buildingEdge)
      .stroke({ color: roofed ? buildingEdge : building, width: Math.min(0.6, r * 0.25) });
    for (const a of guyAnchors(f.pos, s)) g.circle(a.x, a.y, 0.3).fill(buildingEdge);
  }
}
