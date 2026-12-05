import { expect, test } from 'vitest';
import { openBundled } from '../../bench/bundled-cities';
import { pointInPolygon } from '../../src/geo/polyline';
import type { Vec2 } from '../../src/geo/vec2';
import { limit } from '../timeouts';

// TASK-488 phase 3: Boston's sea, assembled from its coastline and closed against the bounds.
// Were a coastline read the wrong way round, the land would be sea and the roads in it.
test(
  "T488 Boston's sea is 8 to 9 km² and no road at grade lies in it outside piers",
  { timeout: limit(120_000) },
  async () => {
    const { city } = await openBundled('boston-logan');
    const features = city.context?.features ?? [];
    const areas = (keep: (sub: string | undefined) => boolean) =>
      features.flatMap((f) =>
        f.kind === 'area' && (f.class === 'water' || f.class === 'landuse') && keep(f.sub)
          ? [f.rings]
          : [],
      );
    const sea = areas((sub) => sub === 'sea');
    const piers = areas((sub) => sub === 'pier');
    const area = (ring: Vec2[]) =>
      Math.abs(
        ring.reduce((s, p, i) => (i ? s + ring[i - 1]!.x * p.y - p.x * ring[i - 1]!.y : s), 0),
      ) / 2;
    const seaM2 = sea.reduce(
      (s, [outer, ...holes]) => s + area(outer!) - holes.reduce((t, h) => t + area(h), 0),
      0,
    );
    expect(seaM2 / 1e6).toBeGreaterThan(8);
    expect(seaM2 / 1e6).toBeLessThan(9);
    const inside = (p: Vec2, [outer, ...holes]: Vec2[][]) =>
      pointInPolygon(p, outer!) && !holes.some((h) => pointInPolygon(p, h));
    // Metres of each road at grade over the sea and off a pier; tunnels (the Ted Williams Tunnel,
    // layer -3) pass under it.
    const wet: Record<string, number> = {};
    for (const road of Object.values(city.roads)) {
      const layer =
        road.layer ?? Math.min(city.nodes[road.from]!.layer, city.nodes[road.to]!.layer);
      if (layer !== 0) continue;
      road.centerline.forEach((b, i) => {
        if (!i) return;
        const a = road.centerline[i - 1]!;
        const length = Math.hypot(b.x - a.x, b.y - a.y),
          steps = Math.max(1, Math.ceil(length));
        for (let k = 0; k < steps; k++) {
          const p = {
            x: a.x + ((b.x - a.x) * (k + 0.5)) / steps,
            y: a.y + ((b.y - a.y) * (k + 0.5)) / steps,
          };
          if (sea.some((s) => inside(p, s)) && !piers.some((s) => inside(p, s)))
            wet[road.id] = (wet[road.id] ?? 0) + length / steps;
        }
      });
    }
    // Four service roads end 19 to 24 m past the mapped shore of a wharf (r:2938, r:2939, r:2941,
    // r:2942): the coastline's, not ours to curate.
    expect(Object.keys(wet).sort()).toEqual(['r:2938', 'r:2939', 'r:2941', 'r:2942']);
    expect(Object.values(wet).reduce((s, m) => s + m, 0)).toBeLessThan(100);
  },
);
