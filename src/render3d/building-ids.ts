import type { BufferGeometry } from 'three';

/**
 * TASK-712: which building drew which triangles of the context build's two building meshes
 * (context.ts `buildContextSteps`: `buildings`, the plain set, and `detailedBuildings`), so a tile
 * can say what a picked triangle is (src/tiled/geometry3d.ts `RefRange`). The build pushes its
 * pieces into two lists that are merged in order (a merge copies its pieces end to end, so the
 * triangles keep the order): a piece's triangles are a run of the merged mesh. The plinths of all
 * pieces are one geometry pushed last into both lists; a piece's plinth walls are a run of it.
 */

/** `count` triangles from `first` of a merged mesh, drawn by `ref`. */
export interface BuildingRun {
  ref: string;
  first: number;
  count: number;
}

const trianglesOf = (g: BufferGeometry) =>
  (g.index ? g.index.count : g.getAttribute('position').count) / 3;

export function buildingIds(
  buildings: readonly BufferGeometry[],
  detailed: readonly BufferGeometry[],
) {
  /** Spans of each list's pieces by ref: [ref, from, to) in pieces. */
  const spans: { ref: string; b: number; d: number; b1: number; d1: number }[] = [];
  /** Spans of the plinth geometry by ref, in triangles. */
  const plinths: { ref: string; first: number; count: number }[] = [];
  let open: { ref: string; b: number; d: number } | null = null;
  const close = () => {
    if (open) spans.push({ ...open, b1: buildings.length, d1: detailed.length });
    open = null;
  };
  return {
    /** What is pushed from now on is `ref`'s (none: no object's). */
    begin(ref: string | undefined) {
      close();
      if (ref) open = { ref, b: buildings.length, d: detailed.length };
    },
    end: close,
    /** `ref`'s plinth walls: the plinth positions from `from` to `to` (floats, three a vertex). */
    plinth(ref: string | undefined, from: number, to: number) {
      if (ref && to > from) plinths.push({ ref, first: from / 9, count: (to - from) / 9 });
    },
    /** The runs of each merged mesh. Called before the merge (which lets the pieces go); the
     * plinth, if any, is the last piece of both lists. */
    runs(plinth: BufferGeometry | null) {
      close();
      const offsets = (list: readonly BufferGeometry[]) => {
        const out = new Array<number>(list.length + 1);
        out[0] = 0;
        list.forEach((g, k) => (out[k + 1] = out[k]! + trianglesOf(g)));
        return out;
      };
      const ob = offsets(buildings),
        od = offsets(detailed);
      const out = { buildings: [] as BuildingRun[], detailedBuildings: [] as BuildingRun[] };
      for (const s of spans) {
        if (ob[s.b1]! > ob[s.b]!)
          out.buildings.push({ ref: s.ref, first: ob[s.b]!, count: ob[s.b1]! - ob[s.b]! });
        if (od[s.d1]! > od[s.d]!)
          out.detailedBuildings.push({ ref: s.ref, first: od[s.d]!, count: od[s.d1]! - od[s.d]! });
      }
      if (plinth) {
        const b = ob[buildings.length - 1]!,
          d = od[detailed.length - 1]!;
        for (const p of plinths) {
          out.buildings.push({ ref: p.ref, first: b + p.first, count: p.count });
          out.detailedBuildings.push({ ref: p.ref, first: d + p.first, count: p.count });
        }
      }
      return out;
    },
  };
}

/** The ref a building piece's triangles go by: a part's own, else its outline's (a piece of the
 * outline's body, `<ref>#rest/<i>`, or a part without one). */
export function pieceRef(outline: { ref?: string }, piece: { ref?: string }): string | undefined {
  if (piece !== outline && piece.ref && !piece.ref.startsWith(`${outline.ref}#rest/`))
    return piece.ref;
  return outline.ref;
}
