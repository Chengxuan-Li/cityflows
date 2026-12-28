import { polylineLength } from '../../geo/polyline';
import type { Vec2 } from '../../geo/vec2';
import type { ContextFeature } from '../../schema';
import { clipPart, contains, type Bounds } from './clip';
import type { OsmData } from './parse';
import { polygonCenter } from './places';
import { osmRef } from './ref';

// Landforms (query version 17): summits, saddles, rocks and stones as `landform` points; cliffs,
// ridges and aretes as `landform` lines. The terrain already holds the hills, so a peak or saddle
// adds its name and elevation; a cliff, which the terrain grid smooths into a ramp, adds the rock.

const pointKinds = new Set(['peak', 'volcano', 'saddle', 'rock', 'stone']);
const lineKinds = new Set(['cliff', 'ridge', 'arete']);
const summits = new Set(['peak', 'volcano', 'saddle']);

/** An `ele` in metres: a number with `.` or `,` as its decimal mark, optionally negative, with an
 * optional `m`, kept within -500 to 9000 m; anything else (`approx 500`, feet) is dropped. */
export function elevation(value: string | undefined): number | undefined {
  const n = metres(value);
  return n === undefined ? undefined : Math.min(9000, Math.max(-500, n));
}

function metres(value: string | undefined) {
  const match = value && /^\s*(-?\d+(?:[.,]\d+)?)\s*(m)?\s*$/.exec(value);
  if (!match) return;
  const n = Number(match[1]!.replace(',', '.'));
  return Number.isFinite(n) ? n : undefined;
}

/** A `height` in metres, as `metres` reads it, above 0. */
function height(value: string | undefined) {
  const n = metres(value);
  return n !== undefined && n > 0 ? n : undefined;
}

const tenth = (p: Vec2) => ({ x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 });

/** The landform features of an extract: nodes first, then ways, each in file order. A cliff keeps
 * its way's direction (its low side on the right). A closed `natural=rock` or `stone` way is one
 * point at its ring's centre, `crownM` its equivalent diameter; an open one, and a cliff node,
 * are left out. */
export function importLandforms(
  data: OsmData,
  positions: Map<number, Vec2>,
  bounds: Bounds,
  round: (line: Vec2[]) => Vec2[],
): ContextFeature[] {
  const features: ContextFeature[] = [];
  for (const node of data.node) {
    const sub = node.tag.natural;
    if (!sub || !pointKinds.has(sub)) continue;
    const p = positions.get(node.id);
    if (!p || !contains(bounds, p)) continue;
    const name = node.tag.name?.trim();
    const eleM = summits.has(sub) ? elevation(node.tag.ele) : undefined;
    const heightM = summits.has(sub) ? undefined : height(node.tag.height);
    features.push({
      kind: 'point',
      class: 'landform',
      pos: tenth(p),
      ref: osmRef('node', node.id),
      sub,
      ...(name && { name }),
      ...(eleM !== undefined && { eleM }),
      ...(heightM !== undefined && { heightM }),
    });
  }
  for (const way of data.way) {
    const sub = way.tag.natural;
    if (!sub) continue;
    const name = way.tag.name?.trim();
    const heightM = height(way.tag.height);
    if (sub === 'rock' || sub === 'stone') {
      if (way.nd.length < 4 || way.nd[0] !== way.nd.at(-1)) continue;
      const ring = way.nd.map((id) => positions.get(id));
      if (!ring.every((p): p is Vec2 => p !== undefined)) continue;
      const centre = polygonCenter(ring);
      if (!centre || !contains(bounds, centre)) continue;
      const area = Math.abs(
        ring.reduce((sum, a, i) => {
          const b = ring[(i + 1) % ring.length]!;
          return sum + a.x * b.y - b.x * a.y;
        }, 0) / 2,
      );
      const crownM = Math.round(Math.min(30, Math.max(1, 2 * Math.sqrt(area / Math.PI))) * 10) / 10;
      features.push({
        kind: 'point',
        class: 'landform',
        pos: tenth(centre),
        ref: osmRef('way', way.id),
        sub,
        crownM,
        ...(name && { name }),
        ...(heightM !== undefined && { heightM }),
      });
      continue;
    }
    if (!lineKinds.has(sub)) continue;
    // Missing nodes break the line, as the context's lines do.
    let run: Vec2[] = [];
    const flush = () => {
      for (const part of clipPart(
        run.map((pos, i) => ({ key: String(i), pos })),
        bounds,
        'landform',
        new Set(),
      )) {
        const line = round(part.points.map((point) => point.pos));
        if (line.length < 2 || polylineLength(line) < 2) continue;
        features.push({
          kind: 'line',
          class: 'landform',
          line,
          ref: osmRef('way', way.id),
          sub,
          ...(name && { name }),
          ...(sub === 'cliff' && heightM !== undefined && { heightM }),
        });
      }
      run = [];
    };
    for (const id of way.nd) {
      const p = positions.get(id);
      if (p) run.push(p);
      else flush();
    }
    flush();
  }
  return features;
}
