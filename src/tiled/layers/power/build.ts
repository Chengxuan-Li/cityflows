import {
  powerLayout,
  yardLayout,
  type PowerLayout,
  type YardBox,
} from '../../../render/power-layout';
import { supportMatrix } from '../../../render3d/power';
import type { SupportModel } from '../../../render3d/power-towers';
import { wireArrays } from '../../../render3d/power-wires';
import { featuresNear, groundSquare, owns } from '../area';
import { packMatrix } from '../levels';
import { POWER, YARD_PARTS, type PowerExtra, type PowerTemplate } from './tile';
import type { LayerBuildContext, LayerBuilder, LayerTileContent } from '../types';

/**
 * Tiled region, step 3: the power lines (render3d/power.ts `buildPower`, every style) as the
 * `power` layer on the ground grid (2 km tiles, z14 on the global grid; loaded out to the
 * horizon): the layout (render/power-layout.ts `powerLayout`, `yardLayout`) made once for the
 * place, or on the global grid once a shard from the lines near it (`prepareArea`), each support,
 * wire and yard box in the one tile that owns it:
 *
 * - supports by their foot, one instance set a model (`s<k>`, `extra.templates[k]`: the model's
 *   key and its parameters, those of the place's first support of that key, as `buildPower`
 *   draws every support of a key with its first's model), each a packed matrix (`supportMatrix`);
 * - wires by their middle (`wires`: `wireArrays`' attributes, their ends from the tile's corner);
 * - yard boxes by their yard's middle when small, else by their own (`yards`: x, y from the
 *   corner, base, the long axis, width, depth and height; `part`; `small`, the yard's middle from
 *   the corner, NaN when always drawn).
 *
 * The view (view.ts) keeps one geometry a model at each level for every tile, drops the wires
 * beyond about 3 km and draws a cheap model of a tower farther still.
 */

interface Place {
  layout: PowerLayout;
  yards: YardBox[];
  models: Map<string, SupportModel>;
}

/** The place's (or on the global grid the shard's) layout, as last prepared. */
const places = new WeakMap<LayerBuildContext, Place>();

/**
 * How far round a shard's square its build reads the lines: a support or wire it owns depends on
 * the lines through the supports at its spans' ends, each within half a span of the square, and a
 * span rarely reaches 2 km (a wide river's crossing).
 */
export const AREA_MARGIN_M = 1000;

const modelOf = (s: SupportModel): SupportModel => ({
  kind: s.kind,
  structure: s.structure,
  heightM: s.heightM,
  arms: s.arms,
  slots: s.slots,
  earth: s.earth,
  insulatorM: s.insulatorM,
  ...(s.beamM !== undefined && { beamM: s.beamM }),
});

function placeOf(ctx: LayerBuildContext, features = ctx.source.context?.features ?? []): Place {
  const groundAt = (x: number, y: number) => ctx.heights.terrain.groundAt(x, y);
  const layout = powerLayout(features, groundAt);
  const models = new Map<string, SupportModel>();
  for (const s of layout.supports) if (!models.has(s.template)) models.set(s.template, modelOf(s));
  return { layout, yards: yardLayout(features, groundAt), models };
}

/** Ground tile (c, r)'s power lines, or null. */
export function powerTile(ctx: LayerBuildContext, c: number, r: number): LayerTileContent | null {
  let place = places.get(ctx);
  if (!place) places.set(ctx, (place = placeOf(ctx)));
  const { layout, yards, models } = place;
  const square = groundSquare(ctx, c, r);
  const x0 = square.minX,
    y0 = square.minY;
  const origin = { x: x0, z: y0 };
  const supports = layout.supports.filter((s) => owns(square, s.pos.x, s.pos.y));
  const wires = layout.wires.filter((w) =>
    owns(square, (w.a[0] + w.b[0]) / 2, (w.a[1] + w.b[1]) / 2),
  );
  const boxes = yards.filter((b) => owns(square, b.small?.x ?? b.x, b.small?.y ?? b.y));
  if (!supports.length && !wires.length && !boxes.length) return null;
  const instances: NonNullable<LayerTileContent['instances']> = {};
  const templates: PowerTemplate[] = [];
  const byKey = new Map<string, typeof supports>();
  for (const s of supports) {
    const list = byKey.get(s.template);
    if (list) list.push(s);
    else byKey.set(s.template, [s]);
  }
  for (const [key, list] of byKey) {
    const matrix = new Float32Array(list.length * 12);
    list.forEach((s, i) => packMatrix(supportMatrix(s).elements, origin, matrix, i * 12));
    instances[`s${templates.length}`] = { matrix: { array: matrix, itemSize: 12 } };
    templates.push({ key, model: models.get(key)! });
  }
  if (wires.length) {
    const arrays = wireArrays(wires);
    for (const end of [arrays.wa, arrays.wb])
      for (let i = 0; i < end.length; i += 3) {
        end[i]! -= x0;
        end[i + 2]! -= y0;
      }
    instances.wires = {
      wa: { array: arrays.wa, itemSize: 3 },
      wb: { array: arrays.wb, itemSize: 3 },
      wk: { array: arrays.wk, itemSize: 4 },
      wo: { array: arrays.wo, itemSize: 2 },
    };
  }
  if (boxes.length) {
    const box = new Float32Array(boxes.length * 8),
      part = new Uint8Array(boxes.length),
      small = new Float32Array(boxes.length * 2);
    boxes.forEach((b, i) => {
      box.set([b.x - x0, b.y - y0, b.z0, b.u.x, b.u.y, b.w, b.d, b.h], i * 8);
      part[i] = YARD_PARTS.indexOf(b.part);
      small.set(b.small ? [b.small.x - x0, b.small.y - y0] : [NaN, NaN], i * 2);
    });
    instances.yards = {
      box: { array: box, itemSize: 8 },
      part: { array: part, itemSize: 1 },
      small: { array: small, itemSize: 2 },
    };
  }
  const extra: PowerExtra = {
    templates,
    supports: supports.length,
    wires: wires.length,
    yardBoxes: boxes.length,
  };
  return { instances, extra };
}

export const power: LayerBuilder = {
  name: POWER,
  grid: 'ground',
  prepare(ctx) {
    if (!ctx.byArea) places.set(ctx, placeOf(ctx));
  },
  // On the global grid, a shard's lines alone: those within AREA_MARGIN_M of its square, whole.
  prepareArea(ctx, area) {
    places.set(
      ctx,
      placeOf(ctx, featuresNear(ctx.source.context?.features ?? [], area, AREA_MARGIN_M)),
    );
  },
  tile: powerTile,
};

/** Tiled region, step 3: the power layer's builder (bench/tiles-build-layers.ts runs it). */
export const builders: LayerBuilder[] = [power];
