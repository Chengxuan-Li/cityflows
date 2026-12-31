import Flatbush from 'flatbush';
import type { BufferGeometry, Mesh } from 'three';
import { tileBox } from '../../../render/focus';
import type { CityGeometry } from '../../../render/types';
import { nearestOnPolyline } from '../../../geo/polyline';
import { buildMonorail, guideway } from '../../../render3d/monorail';
import type { ContextFeature } from '../../../schema';
import { ownTriangles } from '../tile-mesh';
import { railOf } from '../transit/prepare';
import { NEAR_STEP_M } from '../../geometry3d';
import type { LayerBuildContext, LayerBuilder, LayerTileContent } from '../types';
import { MONORAIL, MONORAIL_MESHES } from './tile';

/**
 * Tiled region, step 3: the airport's people mover (render3d/monorail.ts `buildMonorail`, the
 * SkyLine's guideways and piers) on the near grid. A tile is built from the guideway lines whose
 * box comes within `MONORAIL_MARGIN_M` of it, each whole, with the place's roads, buildings and
 * rail as the app's 3D view builds it; its own triangles are those whose middle lies in it
 * (`ownTriangles`). A deck's level reaches no further than that (it keeps to 6% between levels at
 * most 12 m apart: a layer-2 bridge meeting a line at grade, `guideway.maxGrade`), but the piers
 * are spread evenly over each elevated run, whose far end a ramp further along the network sets:
 * so the lines joined to those (end to line, `guideway.joinM`, as `monorailProfiles` joins them)
 * come too, each network whole.
 */

export const MONORAIL_MARGIN_M = 200;

type Line = Extract<ContextFeature, { kind: 'line' }>;

interface Place {
  others: ContextFeature[];
  lines: Line[];
  index: Flatbush;
  /** Each line's network: the least index of the lines joined to it, directly or not. */
  network: number[];
}
const places = new WeakMap<LayerBuildContext, Place | null>();

function placeOf(ctx: LayerBuildContext): Place | null {
  let place = places.get(ctx);
  if (place !== undefined) return place;
  const features = ctx.source.context?.features ?? [];
  const lines = features.filter(
    (f): f is Line => f.kind === 'line' && f.class === 'monorail' && f.line.length >= 2,
  );
  place = null;
  if (lines.length) {
    const index = new Flatbush(lines.length);
    for (const { line } of lines) {
      let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
      for (const p of line) {
        minX = Math.min(minX, p.x);
        minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x);
        maxY = Math.max(maxY, p.y);
      }
      index.add(minX, minY, maxX, maxY);
    }
    index.finish();
    // Union-find over ends lying on another line.
    const network = lines.map((_, k) => k);
    const root = (k: number): number => (network[k] === k ? k : (network[k] = root(network[k]!)));
    lines.forEach(({ line }, k) => {
      for (const p of [line[0]!, line.at(-1)!])
        for (const j of index.search(
          p.x - guideway.joinM,
          p.y - guideway.joinM,
          p.x + guideway.joinM,
          p.y + guideway.joinM,
        )) {
          if (j === k || nearestOnPolyline(lines[j]!.line, p).away > guideway.joinM) continue;
          const [a, b] = [root(k), root(j)];
          network[Math.max(a, b)] = Math.min(a, b);
        }
    });
    for (let k = 0; k < lines.length; k++) network[k] = root(k);
    const all = new Set<ContextFeature>(lines);
    place = { others: features.filter((f) => !all.has(f)), lines, index, network };
  }
  places.set(ctx, place);
  return place;
}

/** The source with only `lines` of its guideways (the rest of its features as they are). */
function withLines(source: CityGeometry, others: ContextFeature[], lines: Line[]): CityGeometry {
  return { ...source, context: { ...source.context!, features: [...others, ...lines] } };
}

/** Tile (i, j)'s guideways, or null. */
export function monorailTile(ctx: LayerBuildContext, i: number, j: number) {
  const place = placeOf(ctx);
  if (!place) return null;
  const box = tileBox(ctx.origin, i, j, ctx.tileM);
  const m = MONORAIL_MARGIN_M;
  const networks = new Set(
    place.index
      .search(box.minX - m, box.minY - m, box.maxX + m, box.maxY + m)
      .map((k) => place.network[k]!),
  );
  if (!networks.size) return null;
  const near = place.lines.filter((_, k) => networks.has(place.network[k]!));
  const rail = ctx.compiled.rail ? railOf(ctx).heights : undefined;
  const built = buildMonorail(
    ctx.compiled,
    withLines(ctx.source, place.others, near),
    ctx.heights,
    rail,
  );
  if (!built) return null;
  const meshes: Record<string, BufferGeometry> = {};
  built.group.children.forEach((child, k) => {
    const geometry = (child as Mesh).geometry;
    const own = ownTriangles(geometry, box);
    if (own) meshes[MONORAIL_MESHES[k]!] = own;
    geometry.dispose();
  });
  return Object.keys(meshes).length ? meshes : null;
}

export const monorailBuilder: LayerBuilder = {
  name: MONORAIL,
  grid: 'near',
  // TASK-731: stored by steps (geometry3d.ts `NEAR_STEP_M`, format 3 files).
  format: 2,
  stepM: NEAR_STEP_M,
  tile(ctx, i, j): LayerTileContent | null {
    const meshes = monorailTile(ctx, i, j);
    return meshes && { meshes };
  },
};

/** Tiled region, step 3: the monorail layer's builder. */
export const builders: LayerBuilder[] = [monorailBuilder];
