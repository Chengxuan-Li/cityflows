import type { AirsideGraph } from '../../../network/airside';
import { airfieldLightColors, type AirfieldLight } from '../../../render/airfield-lights';
import type { AirfieldState } from '../../../render/types';
import {
  airportRunwayConcepts,
  runwayConfigurationChanges,
  type AirportWind,
  type RunwayConfiguration,
} from '../../../sim/runway-configuration';
import { transitOf } from '../transit/prepare';
import type { LayerBuildContext, LayerBuilder, LayerTileContent } from '../types';
import {
  AIRFIELD,
  AIRFIELD_FORMAT,
  CELL_TILES,
  LIGHT_KINDS,
  SAMPLE_M,
  type AirfieldExtra,
  type AirfieldRunway,
} from './tile';

/**
 * TASK-589: the `airfield` layer's builder (bench/tiles-build-layers.ts runs it; tile.ts says
 * what a tile holds). From the place's compiled airside (its runways and taxiways) and the
 * airfield's lights as the airport layer placed them (transit/prepare.ts), each coloured under
 * every runway configuration of the airport's day as the sim chooses them (sim/flight-operations.ts:
 * the airport's own table, else its code's, at the prevailing wind).
 */

/** The sim's prevailing wind (sim/flight-operations.ts `prevailingWind`). */
const PREVAILING_WIND: AirportWind = { fromDeg: 240, speedKt: 8 };

/** The airport's runway configurations through the day, as the sim's timeline gives them at the
 * prevailing wind: the slots (configurations in order of use, then `closed`) and the timeline. */
export function lightSlots(graph: AirsideGraph): {
  slots: { id: string; configuration: RunwayConfiguration | null }[];
  timeline: [number, number][];
} {
  const fixedWing = graph.runways.filter(({ maxCode }) => maxCode >= 0);
  const ends = fixedWing.flatMap((runway) =>
    runway.ends.map((end) => ({ designator: end.designator, headingRad: end.heading })),
  );
  const closed = { id: 'closed', configuration: null };
  if (!ends.length) return { slots: [closed], timeline: [[0, 0]] };
  const own = graph.runwayOperations;
  const table = airportRunwayConcepts[graph.icao ?? ''];
  const changes = runwayConfigurationChanges(
    {
      ends,
      ...(own
        ? {
            configurations: own.configurations ?? table?.configurations,
            concepts: own.concepts ?? table?.concepts,
            tailwindLimitKt: own.tailwindLimitKt,
          }
        : table),
    },
    [{ timeS: 0, wind: PREVAILING_WIND }],
  );
  const slots: { id: string; configuration: RunwayConfiguration | null }[] = [];
  const timeline: [number, number][] = [];
  for (const { configuration } of changes) {
    if (!configuration) continue;
    if (!slots.some((s) => s.id === configuration.id))
      slots.push({ id: configuration.id, configuration });
  }
  slots.push(closed);
  for (const { timeS, configuration } of changes)
    timeline.push([
      timeS,
      configuration ? slots.findIndex((s) => s.id === configuration.id) : slots.length - 1,
    ]);
  return { slots, timeline };
}

/** The airfield's state (render/types.ts) under a configuration: each runway's ends in use. */
export function stateOf(
  graph: AirsideGraph,
  configuration: RunwayConfiguration | null,
): AirfieldState {
  const endOf = (list: readonly string[]) =>
    graph.runways.map((r) => r.ends.findIndex((e) => list.includes(e.designator)));
  return {
    arrivalEnds: endOf(configuration?.arrivalEnds ?? []),
    departureEnds: endOf(configuration?.departureEnds ?? []),
    clearedHolds: [],
    glideSlopeDeg: 3,
  };
}

/** A polyline with a point at least every `stepM` along it. */
function sampled(line: readonly { x: number; y: number }[], stepM: number) {
  const out: { x: number; y: number }[] = [];
  line.forEach((p, i) => {
    if (i > 0) {
      const a = line[i - 1]!;
      const n = Math.ceil(Math.hypot(p.x - a.x, p.y - a.y) / stepM);
      for (let k = 1; k < n; k++)
        out.push({ x: a.x + ((p.x - a.x) * k) / n, y: a.y + ((p.y - a.y) * k) / n });
    }
    out.push(p);
  });
  return out;
}

interface Cell {
  corner: { x: number; z: number };
  runways: AirfieldRunway[];
  lights: number[];
  taxiways: { widthM: number; points: number[] }[];
}

/** The place's airfield cut into cells, by the key of the ground tile that holds each cell. */
export function airfieldCells(ctx: LayerBuildContext): {
  cells: Map<string, Cell>;
  extra: Omit<AirfieldExtra, 'runways'>;
  slotStates: AirfieldState[];
  lights: AirfieldLight[];
  centres: Float32Array;
} | null {
  const graph = ctx.compiled.airside;
  if (!graph) return null;
  const { origin, farM } = ctx;
  const surface = (x: number, y: number) => ctx.heights.terrain.surfaceAt(x, y);
  const cells = new Map<string, Cell>();
  const cellOf = (x: number, y: number) => {
    const c = Math.floor(Math.floor((x - origin.x) / farM) / CELL_TILES) * CELL_TILES,
      r = Math.floor(Math.floor((y - origin.y) / farM) / CELL_TILES) * CELL_TILES;
    const key = `${c}-${r}`;
    let cell = cells.get(key);
    if (!cell)
      cells.set(
        key,
        (cell = {
          corner: { x: origin.x + c * farM, z: origin.y + r * farM },
          runways: [],
          lights: [],
          taxiways: [],
        }),
      );
    return cell;
  };
  const pointsFrom = (line: readonly { x: number; y: number }[], corner: Cell['corner']) =>
    sampled(line, SAMPLE_M).flatMap((p) => [
      round(p.x - corner.x),
      round(surface(p.x, p.y)),
      round(p.y - corner.z),
    ]);
  for (const runway of graph.runways) {
    const first = runway.line[0]!,
      last = runway.line.at(-1)!;
    const cell = cellOf((first.x + last.x) / 2, (first.y + last.y) / 2);
    cell.runways.push({
      ref: runway.ref,
      widthM: runway.widthM,
      points: pointsFrom(runway.line, cell.corner),
      ends: [
        { designator: runway.ends[0].designator, thresholdM: round(runway.ends[0].thresholdM) },
        { designator: runway.ends[1].designator, thresholdM: round(runway.ends[1].thresholdM) },
      ],
    });
  }
  for (const edge of graph.edges) {
    if (edge.kind !== 'taxiway' || edge.line.length < 2) continue;
    const mid = edge.line[Math.floor(edge.line.length / 2)]!;
    const cell = cellOf(mid.x, mid.y);
    cell.taxiways.push({ widthM: edge.widthM, points: pointsFrom(edge.line, cell.corner) });
  }
  const { slots, timeline } = lightSlots(graph);
  const transit = transitOf(ctx);
  const lights = transit.airfieldLights?.lights ?? [];
  const centres = transit.airfieldLights
    ? (transit.airfieldLights as unknown as { halos: { centres: { array: Float32Array } } }).halos
        .centres.array
    : new Float32Array(0);
  lights.forEach((l, i) => cellOf(l.x, l.y).lights.push(i));
  return {
    cells,
    extra: { slots: slots.map((s) => s.id), timeline },
    slotStates: slots.map((s) => stateOf(graph, s.configuration)),
    lights,
    centres,
  };
}

const round = (v: number) => Math.round(v * 100) / 100;

const built = new WeakMap<LayerBuildContext, Map<string, LayerTileContent>>();

function contentOf(ctx: LayerBuildContext): Map<string, LayerTileContent> {
  let out = built.get(ctx);
  if (out) return out;
  built.set(ctx, (out = new Map()));
  const cut = airfieldCells(ctx);
  if (!cut) return out;
  const graph = ctx.compiled.airside!;
  const colours = cut.slotStates.map((state) =>
    airfieldLightColors(graph, cut.lights, state, new Map()),
  );
  const slots = colours.length;
  for (const [key, cell] of cut.cells) {
    const content: LayerTileContent & { instances: NonNullable<LayerTileContent['instances']> } = {
      instances: {},
    };
    const n = cell.lights.length;
    if (n) {
      const cs = new Float32Array(n * 4),
        k = new Uint8Array(n),
        t = new Uint8Array(n * 3 * slots);
      cell.lights.forEach((i, at) => {
        const c = cut.centres;
        cs[at * 4] = c[i * 4]! - cell.corner.x;
        cs[at * 4 + 1] = c[i * 4 + 1]!;
        cs[at * 4 + 2] = c[i * 4 + 2]! - cell.corner.z;
        cs[at * 4 + 3] = c[i * 4 + 3]!;
        k[at] = Math.max(0, LIGHT_KINDS.indexOf(cut.lights[i]!.kind));
        for (let s = 0; s < slots; s++) {
          const hex = colours[s]![i]!;
          const o = (at * slots + s) * 3;
          t[o] = (hex >> 16) & 255;
          t[o + 1] = (hex >> 8) & 255;
          t[o + 2] = hex & 255;
        }
      });
      content.instances.lights = {
        cs: { array: cs, itemSize: 4 },
        k: { array: k, itemSize: 1 },
        t: { array: t, itemSize: 3 * slots },
      };
    }
    if (cell.taxiways.length) {
      const first = new Uint32Array(cell.taxiways.length),
        w = new Float32Array(cell.taxiways.length);
      let count = 0;
      cell.taxiways.forEach((tw, i) => {
        first[i] = count;
        w[i] = tw.widthM;
        count += tw.points.length / 3;
      });
      content.instances.taxiways = {
        first: { array: first, itemSize: 1 },
        w: { array: w, itemSize: 1 },
      };
      content.instances.taxiPoints = {
        p: { array: Float32Array.from(cell.taxiways.flatMap((tw) => tw.points)), itemSize: 3 },
      };
    }
    const extra: AirfieldExtra = { runways: cell.runways, ...cut.extra };
    content.extra = extra;
    out.set(key, content);
  }
  return out;
}

export const airfield: LayerBuilder = {
  name: AIRFIELD,
  grid: 'ground',
  format: AIRFIELD_FORMAT,
  prepare: (ctx) => void contentOf(ctx),
  tile: (ctx, c, r) => contentOf(ctx).get(`${c}-${r}`) ?? null,
};

/** TASK-589: the airfield layer's builder (bench/tiles-build-layers.ts runs it). */
export const builders: LayerBuilder[] = [airfield];
