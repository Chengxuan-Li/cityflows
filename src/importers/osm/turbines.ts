import { pointInPolygon } from '../../geo/polyline';
import type { Vec2 } from '../../geo/vec2';
import type { ContextFeature } from '../../schema';
import type { OsmData, OsmTags } from './parse';
import { osmRef } from './ref';

/** A horizontal-axis wind turbine: `power=generator` + `generator:source=wind`, not tagged
 * `generator:type=vertical_axis` (small rooftop machines a three-bladed model would misdraw). */
export const isWindTurbine = (tag: OsmTags) =>
  tag.power === 'generator' &&
  tag['generator:source'] === 'wind' &&
  tag['generator:type'] !== 'vertical_axis';

/** A length in metres: `m` (or none), `ft`, a decimal point or comma. */
export function metres(value?: string): number | undefined {
  const match = /^\s*(\d+(?:[.,]\d+)?)\s*(m|ft|')?\s*$/i.exec(value ?? '');
  if (!match) return;
  const n = Number(match[1]!.replace(',', '.'));
  return /^(ft|')$/i.test(match[2] ?? '') ? n * 0.3048 : n;
}

/** A rated power in kW, from the first value of a list: `W`, `kW`, `MW` (any case, a decimal point
 * or comma; before `kW` or `W` a point or comma followed by exactly three digits separates
 * thousands); a bare number is MW below 20, kW below 20,000 and W above. */
export function ratedKw(value?: string): number | undefined {
  const match = /^\s*(\d+(?:[.,]\d+)?)\s*(w|kw|mw)?\s*$/i.exec(value?.split(';')[0] ?? '');
  if (!match) return;
  const unit = match[2]?.toLowerCase();
  const digits = match[1]!;
  const n = Number(
    (unit === 'kw' || unit === 'w') && /^\d+[.,]\d{3}$/.test(digits)
      ? digits.replace(/[.,]/, '')
      : digits.replace(',', '.'),
  );
  const kw =
    unit === 'mw'
      ? n * 1000
      : unit === 'kw'
        ? n
        : unit === 'w' || n >= 20_000
          ? n / 1000
          : n < 20
            ? n * 1000
            : n;
  return kw > 0 ? kw : undefined;
}

/** Rotor diameter and hub height by rated power, the medians of the Frankfurt Rhine-Main pilot's
 * turbines per power class (2026-12-21); interpolated linearly, clamped at the ends. */
export const turbineTable = {
  kw: [10, 50, 250, 600, 1000, 1500, 2000, 2500, 3000, 3500, 4500, 6000],
  rotorM: [7, 15, 30, 44, 55, 72, 82, 105, 115, 130, 150, 162],
  hubM: [18, 25, 40, 65, 70, 85, 105, 130, 135, 145, 160, 166],
};
/** The pilot's typical turbine, for one without a rated power. */
const typical = { hubM: 135, rotorM: 115 };

/** `turbineTable`'s `out` column at `x` in its `by` column, interpolated, clamped at the ends. */
function lookup(by: number[], out: number[], x: number) {
  const above = by.findIndex((k) => k >= x);
  const i = above < 0 ? by.length - 1 : Math.max(1, above);
  const t = Math.max(0, Math.min(1, (x - by[i - 1]!) / (by[i]! - by[i - 1]!)));
  return out[i - 1]! + (out[i]! - out[i - 1]!) * t;
}

const within = (v: number | undefined, min: number, max: number) =>
  v !== undefined && v >= min && v <= max ? v : undefined;
const tenth = (v: number) => Math.round(v * 10) / 10;

/** A turbine's hub height and rotor diameter: `height:hub` and `rotor:diameter`; else `height`,
 * read as the blade tip's height when the blade would then clear the ground by 10 m, else as the
 * hub's; else estimated from `generator:output:electricity` (`turbineTable`). A tagged value out of
 * range (hub 10 to 200 m, rotor 5 to 200 m), or a rotor reaching within 5 m of the ground, is
 * replaced by the estimate. */
export function turbineSize(tag: OsmTags): { hubM: number; rotorM: number } {
  const kw = ratedKw(tag['generator:output:electricity']);
  const { kw: byKw, hubM: hubs, rotorM: rotors } = turbineTable;
  const taggedHub = within(metres(tag['height:hub']), 10, 200);
  // Without a rated power, a tagged hub height picks the rotor from the table.
  const guessRotor =
    kw !== undefined
      ? lookup(byKw, rotors, kw)
      : taggedHub !== undefined
        ? lookup(hubs, rotors, taggedHub)
        : typical.rotorM;
  let rotorM = within(metres(tag['rotor:diameter']), 5, 200) ?? guessRotor;
  let hubM = taggedHub;
  const height = metres(tag.height);
  if (hubM === undefined && height !== undefined)
    hubM = within(height - rotorM / 2 >= rotorM / 2 + 10 ? height - rotorM / 2 : height, 10, 200);
  hubM ??= kw !== undefined ? lookup(byKw, hubs, kw) : typical.hubM;
  if (rotorM / 2 > hubM - 5) rotorM = guessRotor;
  if (rotorM / 2 > hubM - 5) rotorM = 2 * (hubM - 5);
  return { hubM: tenth(hubM), rotorM: tenth(rotorM) };
}

/** The wind turbines: nodes, then the centres (vertex means) of closed outlines that hold no
 * turbine node, as `wind_turbine` points with the hub height in `heightM` and the rotor diameter
 * in `crownM`. `place` bounds and rounds a position (context.ts). */
export function importTurbines(
  data: OsmData,
  positions: Map<number, Vec2>,
  place: (p: Vec2 | undefined) => Vec2 | undefined,
): ContextFeature[] {
  const features: ContextFeature[] = [];
  const point = (pos: Vec2, tag: OsmTags, ref: string): ContextFeature => {
    const { hubM, rotorM } = turbineSize(tag);
    return { kind: 'point', class: 'wind_turbine', pos, ref, heightM: hubM, crownM: rotorM };
  };
  const nodes: Vec2[] = [];
  for (const node of data.node) {
    if (!isWindTurbine(node.tag)) continue;
    const p = positions.get(node.id);
    if (p) nodes.push(p);
    const pos = place(p);
    if (pos) features.push(point(pos, node.tag, osmRef('node', node.id)));
  }
  for (const way of data.way) {
    if (!isWindTurbine(way.tag)) continue;
    const points = way.nd.map((id) => positions.get(id));
    if (!points.every((p): p is Vec2 => p !== undefined)) continue;
    const open = way.nd[0] === way.nd.at(-1) ? points.slice(0, -1) : points;
    if (open.length < 3) continue;
    if (nodes.some((p) => pointInPolygon(p, [...open, open[0]!]))) continue;
    const pos = place({
      x: open.reduce((s, p) => s + p.x, 0) / open.length,
      y: open.reduce((s, p) => s + p.y, 0) / open.length,
    });
    if (pos) features.push(point(pos, way.tag, osmRef('way', way.id)));
  }
  return features;
}
