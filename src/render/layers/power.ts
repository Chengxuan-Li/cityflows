import { Container, Graphics } from 'pixi.js';
import type { Vec2 } from '../../geo/vec2';
import type { ContextFeature } from '../../schema';
import { powerLayout } from '../power-layout';
import { mapPalettes, type MapPalette } from '../style';

// Power lines on the 2D map: each wire set a hairline, a tower the usual map sign (its base square
// turned to the arms, with both diagonals), a portal a bar across the line, a pole a dot, a
// transformer or kiosk a small filled box and a substation yard's fence its outline. Neutral grey;
// minor lines, lines under 60 kV and poles only from `detailZoom` px/m.

/** Minor lines, low-voltage lines and poles show from this many pixels a metre. */
export const powerDetailZoom = 1.5;
export const powerColours = { light: 0x4a4f55, dark: 0xb8bcc2 };

export function drawPower(features: readonly ContextFeature[], palette: MapPalette) {
  const container = new Container();
  container.label = 'power';
  const colour = palette === mapPalettes.dark ? powerColours.dark : powerColours.light;
  const high = new Graphics(),
    low = new Graphics(),
    detail = new Graphics();
  container.addChild(low, high, detail);
  const layout = powerLayout(features, () => 0);
  const polyline = (g: Graphics, line: readonly Vec2[]) => {
    g.moveTo(line[0]!.x, line[0]!.y);
    for (const p of line.slice(1)) g.lineTo(p.x, p.y);
  };
  let drawn = false;
  for (const f of features) {
    if (f.kind === 'line' && f.class === 'power_line') {
      const minor = f.sub === 'minor_line' || (f.voltageKv ?? 20) < 60;
      polyline(minor ? low : high, f.line);
      drawn = true;
    } else if (f.kind === 'area' && f.class === 'landuse' && f.sub === 'substation') {
      for (const ring of f.rings) polyline(detail, ring);
      detail.stroke({ color: colour, width: 0.3, alpha: 0.8 });
      drawn = true;
    } else if (
      f.kind === 'point' &&
      (f.class === 'power_transformer' || f.class === 'power_substation')
    ) {
      const [w, h] = f.class === 'power_transformer' ? [6, 4] : [2.5, 1.8];
      detail.rect(f.pos.x - w / 2, f.pos.y - h / 2, w, h).fill({ color: colour, alpha: 0.85 });
      drawn = true;
    }
  }
  if (!drawn) return;
  high.stroke({ color: colour, width: 1, pixelLine: true, alpha: 0.6 });
  low.stroke({ color: colour, width: 1, pixelLine: true, alpha: 0.4 });
  for (const s of layout.supports) {
    const u = s.dir,
      v = { x: -s.dir.y, y: s.dir.x };
    const at = (a: number, b: number) => ({
      x: s.pos.x + u.x * a + v.x * b,
      y: s.pos.y + u.y * a + v.y * b,
    });
    if (s.kind === 'pole') {
      low.circle(s.pos.x, s.pos.y, 0.3).fill(colour);
      continue;
    }
    if (s.kind === 'portal') {
      const half = s.beamM!;
      high
        .moveTo(at(0, -half).x, at(0, -half).y)
        .lineTo(at(0, half).x, at(0, half).y)
        .stroke({ color: colour, width: 0.5 });
      continue;
    }
    const h = (0.17 * s.heightM) / 2;
    const corners = [at(-h, -h), at(h, -h), at(h, h), at(-h, h)];
    // A low-voltage tower shows with its wires.
    (s.low ? low : high)
      .poly(corners)
      .moveTo(corners[0]!.x, corners[0]!.y)
      .lineTo(corners[2]!.x, corners[2]!.y)
      .moveTo(corners[1]!.x, corners[1]!.y)
      .lineTo(corners[3]!.x, corners[3]!.y)
      .stroke({ color: colour, width: 0.3 });
  }
  return {
    container,
    counts: { supports: layout.supports.length, spans: layout.spans },
    /** Detail by zoom (pixels a metre). */
    update(zoom: number) {
      low.visible = zoom >= powerDetailZoom;
    },
  };
}
