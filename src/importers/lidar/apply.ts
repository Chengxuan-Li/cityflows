import type { Vec2 } from '../../geo/vec2';
import type { City, ContextFeature, DataSource, TerrainInset } from '../../schema';
import type { BuildingFit, RoofFit } from './roofs';
import type { Crown } from './trees';

// TASK-580: the LiDAR's heights, roofs and trees written into a copy of the city, each value
// naming the source (docs/decisions/2026-12-21-data-sources.md, rule 2).

export interface LidarResult {
  /** The building fits by index of the city's context feature. */
  buildings: Map<number, BuildingFit>;
  /** Buildings whose OSM `height` is kept. */
  keepHeight: Set<number>;
  crowns: Crown[];
  /** The surveyed areas, closed rings in the city's frame: their trees are the mapped points. */
  areas: Vec2[][];
  /** TASK-581: the surveyed areas' ground, set into the city's terrain grid (ground.ts
   * `terrainInset`), replacing any insets from the same source. */
  ground?: TerrainInset[];
}

const ringArea = (ring: Vec2[]) => {
  let a = 0;
  for (let i = 1; i < ring.length; i++)
    a += ring[i - 1]!.x * ring[i]!.y - ring[i]!.x * ring[i - 1]!.y;
  return Math.abs(a / 2);
};
const round = (v: number, step: number) => Math.round(v / step) * step;
const tenth = (v: number) => +round(v, 0.1).toFixed(1);
const hundredth = (v: number) => +round(v, 0.01).toFixed(2);

export function applyLidar(city: City, key: string, source: DataSource, result: LidarResult): City {
  const features: ContextFeature[] = (city.context?.features ?? []).map((feature, i) => {
    const fit = result.buildings.get(i);
    if (feature.kind !== 'area' || !fit?.fit) return feature;
    const keep = result.keepHeight.has(i);
    const confidence = fit.confidence!;
    const roofOf = (f: RoofFit) => ({
      ...(feature.roof?.colour && { colour: feature.roof.colour }),
      ...(feature.roof?.material && { material: feature.roof.material }),
      shape: f.shape,
      ...(f.shape !== 'flat' && { heightM: tenth(f.topM - f.eaveM) }),
      ...(f.orientation && { orientation: f.orientation }),
      ...(f.directionDeg !== undefined && { directionDeg: f.directionDeg }),
    });
    const heightSource = { source: key, confidence: hundredth(confidence.height) },
      roofSource = { source: key, confidence: hundredth(confidence.roof) };
    // TASK-583: a building in parts keeps its outline as the parts' envelope: the tallest part's
    // height and the largest part's roof (2D draws the outline; 3D draws the parts).
    const parts = !keep && fit.parts;
    const main = parts
      ? parts.reduce((a, b) => (ringArea(b.rings[0]!) > ringArea(a.rings[0]!) ? b : a)).fit
      : fit.fit;
    const topM = parts ? Math.max(...parts.map((p) => p.fit.topM)) : fit.fit.topM;
    const out: ContextFeature = {
      ...feature,
      ...(!keep && { heightM: tenth(topM) }),
      roof: roofOf(main),
      sources: {
        ...feature.sources,
        ...(!keep && { heightM: heightSource }),
        roof: roofSource,
      },
    };
    if (parts)
      out.parts = parts.map((p) => ({
        rings: p.rings,
        ...(feature.sub && { sub: feature.sub }),
        heightM: tenth(p.fit.topM),
        roof: roofOf(p.fit),
        sources: { rings: { source: key }, heightM: heightSource, roof: roofSource },
      }));
    return out;
  });

  // A crown within its radius of a mapped tree measures that tree; the others are new trees.
  const trees = features.flatMap((f, i) => (f.kind === 'point' && f.class === 'tree' ? [i] : []));
  const taken = new Set<number>();
  const fresh: ContextFeature[] = [];
  const crowns = result.crowns
    .map((crown) => {
      let best: number | undefined,
        nearest = Infinity;
      for (const i of trees) {
        const tree = features[i] as Extract<ContextFeature, { kind: 'point' }>;
        const d = Math.hypot(tree.pos.x - crown.pos.x, tree.pos.y - crown.pos.y);
        if (d <= crown.crownM / 2 && d < nearest) {
          nearest = d;
          best = i;
        }
      }
      return { crown, best, nearest };
    })
    .sort((a, b) => a.nearest - b.nearest);
  for (const { crown, best } of crowns) {
    const heightM = tenth(crown.heightM),
      crownM = tenth(crown.crownM);
    if (best !== undefined && !taken.has(best)) {
      taken.add(best);
      const tree = features[best] as Extract<ContextFeature, { kind: 'point' }>;
      features[best] = {
        ...tree,
        heightM,
        crownM,
        sources: { ...tree.sources, heightM: { source: key }, crownM: { source: key } },
      };
    } else
      fresh.push({
        kind: 'point',
        class: 'tree',
        pos: { x: hundredth(crown.pos.x), y: hundredth(crown.pos.y) },
        heightM,
        crownM,
        sources: { pos: { source: key }, heightM: { source: key }, crownM: { source: key } },
      });
  }
  const insets = [
    ...(city.terrain?.insets ?? []).filter((inset) => !result.ground || inset.source !== key),
    ...(result.ground ?? []),
  ];
  return {
    ...city,
    ...(city.terrain &&
      result.ground && {
        terrain: { ...city.terrain, ...(insets.length && { insets }) },
      }),
    sources: { ...city.sources, [key]: source },
    context: {
      ...city.context,
      features: [...features, ...fresh],
      surveyedTrees: result.areas.map((ring) =>
        ring.map((p) => ({ x: hundredth(p.x), y: hundredth(p.y) })),
      ),
    },
  };
}
