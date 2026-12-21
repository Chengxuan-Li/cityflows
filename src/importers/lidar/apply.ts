import type { Vec2 } from '../../geo/vec2';
import type { City, ContextFeature, DataSource, TerrainInset } from '../../schema';
import type { BuildingFit } from './roofs';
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

const round = (v: number, step: number) => Math.round(v / step) * step;
const tenth = (v: number) => +round(v, 0.1).toFixed(1);
const hundredth = (v: number) => +round(v, 0.01).toFixed(2);

export function applyLidar(city: City, key: string, source: DataSource, result: LidarResult): City {
  const features: ContextFeature[] = (city.context?.features ?? []).map((feature, i) => {
    const fit = result.buildings.get(i);
    if (feature.kind !== 'area' || !fit?.fit) return feature;
    const { shape, orientation, directionDeg, topM, eaveM } = fit.fit;
    const keep = result.keepHeight.has(i);
    const rise = tenth(topM - eaveM);
    const confidence = fit.confidence!;
    return {
      ...feature,
      ...(!keep && { heightM: tenth(topM) }),
      roof: {
        ...(feature.roof?.colour && { colour: feature.roof.colour }),
        ...(feature.roof?.material && { material: feature.roof.material }),
        shape,
        ...(shape !== 'flat' && { heightM: rise }),
        ...(orientation && { orientation }),
        ...(directionDeg !== undefined && { directionDeg }),
      },
      sources: {
        ...feature.sources,
        ...(!keep && { heightM: { source: key, confidence: hundredth(confidence.height) } }),
        roof: { source: key, confidence: hundredth(confidence.roof) },
      },
    };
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
