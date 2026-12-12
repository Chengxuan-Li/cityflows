import type { CompiledCity } from '../network';

/**
 * TASK-523: the compiled city as the engine's worker gets it: without the geometry only the map
 * draws or the compiler reads (road surfaces, corridor surfaces and reference lines, junction
 * outlines, lane normals, parking strip polygons, stall corners, the car parks' footprint
 * exclusions). Posting a
 * city copies it into the worker, so this is what the worker holds; the main thread keeps the
 * whole city for drawing and editing. The engine never reads these parts
 * (`tests/city/T523-sim-view.city.test.ts` runs both and compares the state).
 */
export function simView(compiled: CompiledCity): CompiledCity {
  return {
    ...compiled,
    roads: compiled.roads.map((road) => ({
      ...road,
      surface: [],
      corridorSurface: [],
      reference: [],
    })),
    nodes: compiled.nodes.map((node) => ({ ...node, outline: [] })),
    lanes: compiled.lanes.map((lane) => ({ ...lane, normals: [] })),
    parking: compiled.parking.map((facility) => {
      const source = { ...facility.source };
      delete source.exclusions;
      return { ...facility, source };
    }),
    ...(compiled.lots && {
      lots: compiled.lots.map((lot) => ({
        ...lot,
        stalls: lot.stalls.map((stall) => ({ ...stall, corners: [] })),
      })),
    }),
    ...(compiled.strips && {
      strips: compiled.strips.map((strip) => ({ ...strip, polygon: [] })),
    }),
  };
}
