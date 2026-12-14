import type { CompiledCity } from '../network';
import type { WalkGraph } from '../network/walk';
import { packLines } from '../network/walk-lines';

/**
 * TASK-523: the compiled city as the engine's worker gets it: without the geometry only the map
 * draws or the compiler reads (road surfaces, corridor surfaces and reference lines, junction
 * outlines, lane normals, parking strip polygons, stall corners, the car parks' outlines,
 * connectors, footprint exclusions and mapped strip areas). Posting a
 * city copies it into the worker, so this is what the worker holds; the main thread keeps the
 * whole city for drawing and editing. The engine never reads these parts
 * (`tests/city/T523-sim-view.city.test.ts` runs both and compares the state).
 */
export function simView(compiled: CompiledCity): CompiledCity {
  return {
    ...compiled,
    walk: simWalk(compiled.walk),
    roads: compiled.roads.map((road) => ({
      ...road,
      surface: [],
      corridorSurface: [],
      reference: [],
    })),
    nodes: compiled.nodes.map((node) => ({ ...node, outline: [] })),
    lanes: compiled.lanes.map((lane) => ({ ...lane, normals: [] })),
    packedNormals: undefined,
    // TASK-523: the engine reads a facility's provenance and mapped portals, not its outline,
    // connectors (compiled apart), exclusions or mapped strip area (42 MB on the Lübeck region).
    parking: compiled.parking.map((facility) => {
      const source = { ...facility.source, shape: null, connectors: [] };
      delete source.exclusions;
      if (source.strip) {
        source.strip = { ...source.strip };
        delete source.strip.ring;
      }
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

/** TASK-523: the walk graph as the worker gets it: its links' lines packed into typed arrays
 * (`walkLine` reads them there), 172 MB of the worker's heap on the Lübeck region otherwise. */
export function simWalk(walk: WalkGraph): WalkGraph {
  return {
    ...walk,
    links: walk.links.map((link) => ({ ...link, line: [] })),
    packedLines: packLines(walk.links.map((link) => link.line)),
  };
}
