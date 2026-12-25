import { featureSeed, unit } from '../geo/seed';
import Flatbush from 'flatbush';
import type { Vec2 } from '../geo/vec2';
import type { ContextAreaFeature, ContextFeature } from '../schema';

// A structure point's kind and size (importers/osm/structures.ts writes them), shared by the 2D
// layer, the 3D shapes and the tiled view. Only what OSM tags is in the file; the sizes of the
// rest come from `structureSize`'s table, by kind.

export type StructurePoint = Extract<ContextFeature, { kind: 'point' }>;
export type StructureKindName =
  | 'chimney'
  | 'mast'
  | 'tower'
  | 'water_tower'
  | 'silo'
  | 'storage_tank'
  | 'cooling_tower'
  | 'crane';

export interface Structure {
  kind: StructureKindName;
  /** A mast's or tower's `tower:type` (`communication`, `observation`, `lighting`, `bell_tower`,
   * `defensive`, `diving`, `other`), a crane's (`tower`, `portal`, `gantry`, `floor`); `idle` for
   * a chimney or cooling tower out of use (no plume, render3d/plumes.ts). */
  type: string;
  /** A mast's or tower's build: `tube`, `lattice`, `guyed_tube`, `guyed_lattice`, `concrete`. */
  build: string;
  /** Height, metres. */
  heightM: number;
  /** The base's diameter or a face's width (a crane's: its jib, span or portal), metres. */
  diameterM: number;
}

export const isStructure = (f: ContextFeature): f is StructurePoint =>
  f.kind === 'point' && f.class === 'structure';

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const mastHeights: Record<string, number> = { communication: 30, lighting: 15 };
const towerHeights: Record<string, number> = {
  communication: 60,
  observation: 25,
  lighting: 20,
  diving: 10,
  bell_tower: 30,
};
const towerWidths: Record<string, number> = { observation: 5, lighting: 0.6, diving: 3 };
const craneHeights: Record<string, number> = { tower: 40, portal: 25, gantry: 20, floor: 8 };

/** The structure's kind, build and size: tagged, else the defaults by kind; undefined for a kind
 * this version does not know (a file from a later one). */
export function structureSize(point: StructurePoint): Structure | undefined {
  const [head = '', type = '', build = ''] = (point.sub ?? '').split(':');
  const kind = head as StructureKindName;
  const tagH = point.heightM,
    tagD = point.diameterM;
  const lattice = build === 'lattice' || build === 'guyed_lattice';
  switch (kind) {
    case 'chimney': {
      const heightM = tagH ?? 30;
      return { kind, type, build, heightM, diameterM: tagD ?? Math.max(1.5, heightM / 15) };
    }
    case 'mast': {
      const heightM = tagH ?? mastHeights[type] ?? 12;
      const diameterM =
        tagD ?? (lattice ? Math.max(0.8, heightM / 80) : Math.max(0.4, heightM / 60));
      return { kind, type, build, heightM, diameterM };
    }
    case 'tower': {
      const heightM = tagH ?? towerHeights[type] ?? 20;
      const diameterM =
        tagD ??
        (type === 'communication'
          ? heightM / (build === 'concrete' ? 10 : build === 'tube' ? 40 : 8)
          : (towerWidths[type] ?? 6));
      return { kind, type, build, heightM, diameterM };
    }
    case 'water_tower':
      return { kind, type, build, heightM: tagH ?? 30, diameterM: tagD ?? 12 };
    case 'silo':
      return { kind, type, build, heightM: tagH ?? 20, diameterM: tagD ?? 6 };
    case 'storage_tank': {
      const diameterM = tagD ?? 12;
      return { kind, type, build, heightM: tagH ?? clamp(0.7 * diameterM, 5, 20), diameterM };
    }
    case 'cooling_tower': {
      const heightM = tagH ?? (tagD !== undefined ? 1.3 * tagD : 100);
      return { kind, type, build, heightM, diameterM: tagD ?? 0.77 * heightM };
    }
    case 'crane': {
      const heightM = tagH ?? craneHeights[type] ?? 40;
      const diameterM =
        type === 'portal'
          ? 10
          : type === 'gantry'
            ? 25
            : type === 'floor'
              ? 0.5 * heightM
              : 0.9 * heightM;
      return { kind, type, build, heightM, diameterM };
    }
  }
}

/** A structure's turn about its axis, radians, from its seed (2D and 3D agree): TASK-593, by its
 * `ref`, else by its position. */
export function structureTurn(at: { pos: Vec2; ref?: string }): number {
  return unit(featureSeed(at), 1) * Math.PI * 2;
}

/** A guyed mast's anchors: three, 0.6 of its height out, at a third of a turn apart. */
export function guyAnchors(at: { pos: Vec2; ref?: string }, s: Structure): Vec2[] {
  if (!s.build.startsWith('guyed')) return [];
  const { pos } = at;
  const turn = structureTurn(at),
    out = 0.6 * s.heightM;
  return [0, 1, 2].map((k) => {
    const a = turn + (k * 2 * Math.PI) / 3;
    return { x: pos.x + Math.cos(a) * out, y: pos.y + Math.sin(a) * out };
  });
}

/** A closed ring's centroid and area. */
export function centroid(
  ring: readonly Vec2[],
): { x: number; y: number; area: number } | undefined {
  const o = ring[0]!;
  let a = 0,
    x = 0,
    y = 0;
  for (let i = 1; i < ring.length - 1; i++) {
    const p = ring[i]!,
      q = ring[i + 1]!;
    const cross = (p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x);
    a += cross;
    x += (p.x - o.x + q.x - o.x) * cross;
    y += (p.y - o.y + q.y - o.y) * cross;
  }
  return a ? { x: o.x + x / (3 * a), y: o.y + y / (3 * a), area: Math.abs(a) / 2 } : undefined;
}

const outlinesOf = new WeakMap<readonly ContextFeature[], ReadonlySet<ContextAreaFeature>>();
/** The building outlines a structure point stands for (importers/osm/structures.ts R2: a round
 * outline drawn as its shape): a building without parts whose centroid lies within a metre of a
 * point that carries the outline's diameter (within half again: a hall round a chimney stays). The 2D and 3D buildings leave them out; the
 * simulation, the walk and the terrain keep them. Once per feature list. */
export function structureOutlines(features: readonly ContextFeature[]) {
  let found = outlinesOf.get(features);
  if (found) return found;
  const points = features.filter(isStructure).filter((f) => f.diameterM !== undefined);
  const outlines = new Set<ContextAreaFeature>();
  if (points.length) {
    const index = new Flatbush(points.length);
    for (const p of points) index.add(p.pos.x, p.pos.y, p.pos.x, p.pos.y);
    index.finish();
    for (const f of features) {
      if (f.kind !== 'area' || f.class !== 'building' || f.parts) continue;
      const c = centroid(f.rings[0]!);
      if (!c) continue;
      const across = 2 * Math.sqrt(c.area / Math.PI);
      const near = index.neighbors(c.x, c.y, 1, 1, (i) => {
        const d = points[i]!.diameterM!;
        return across < 1.5 * d && d < 1.5 * across;
      });
      if (near.length) outlines.add(f);
    }
  }
  outlinesOf.set(features, (found = outlines));
  return found;
}

/** `list` without the building outlines a structure in `all` stands for. */
export function withoutStructureOutlines<T extends ContextFeature>(
  list: T[],
  all: readonly ContextFeature[] = list,
): T[] {
  const outlines = structureOutlines(all);
  return outlines.size ? list.filter((f) => !outlines.has(f as ContextAreaFeature)) : list;
}
