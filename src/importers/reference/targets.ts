import type { Fingerprint } from './fingerprint';

/**
 * TASK-562: target ranges per morphology from its reference areas' fingerprints, and the check of
 * a generated town against them. A target is the references' range widened by a tolerance:
 * shares (0 to 1) by `SHARE_TOLERANCE` either way, absolute; other measures by `RATIO_TOLERANCE`,
 * relative (the low end divided by 1 + t, the high end multiplied). A reference whose mapping
 * cannot carry a measure (storeys on under `MIN_STOREYS_KNOWN` of its buildings) gives no value
 * for it; a measure no reference gives has no target.
 */

export const SHARE_TOLERANCE = 0.1;
export const RATIO_TOLERANCE = 0.25;
export const MIN_STOREYS_KNOWN = 0.3;

/**
 * TASK-557: the target ranges an area's fingerprint joins: its morphology's, or a preset's of its
 * own where its fabric is another form of the morphology (`targets` in the manifest, as
 * `<morphology>/<preset>`): Moscow's mikrorayon gives the superblock's microdistrict preset its
 * ranges, apart from Barcelona's superillas, so that neither widens the other's.
 */
export const targetKeyOf = (area: { morphology: string; targets?: string }) =>
  area.targets ?? area.morphology;

/** A preset's name as a target key's second part: "Microdistrict" → `microdistrict`. */
export const presetSlug = (preset: string) => preset.toLowerCase().replace(/[^a-z0-9]+/g, '-');

/**
 * TASK-575: the target key a generated town is checked against, the same in the lab and in the
 * gate (dev/reference/gate.ts): its preset's own (`<morphology>/<preset slug>`, as
 * `superblock/microdistrict`) where the targets have one, else its morphology's.
 */
export function townTargetKey(
  morphology: string,
  preset: string | null | undefined,
  has: (key: string) => boolean,
): string {
  const own = preset ? `${morphology}/${presetSlug(preset)}` : null;
  return own && has(own) ? own : morphology;
}

export interface TargetMetric {
  key: string;
  label: string;
  unit: string;
  share: boolean;
}

const metric = (key: string, label: string, unit: string, share = false): TargetMetric => ({
  key,
  label,
  unit,
  share,
});

/** The measures a generated town is checked on; `.p50` reads a distribution's median. */
export const TARGET_METRICS: TargetMetric[] = [
  metric('block.areaM2.p50', 'Block area, median', 'm²'),
  metric('block.compactness.p50', 'Block compactness, median', '4πA/P²', true),
  metric('street.blockLengthKmPerKm2', 'Street length', 'km/km²'),
  metric('junction.perKm2', 'Junctions', '/km²'),
  metric('junction.deadEndShare', 'Dead ends among junctions and ends', 'share', true),
  metric('junction.fourWayShare', 'Four-way junctions', 'share', true),
  metric('street.orientationOrder', 'Street orientation order', 'φ', true),
  metric('plot.areaM2.p50', 'Plot area, median', 'm²'),
  metric('plot.frontageM.p50', 'Plot frontage, median', 'm'),
  metric('plot.depthM.p50', 'Plot depth, median', 'm'),
  metric('plot.coverage.p50', 'Plot coverage, median', 'share', true),
  metric('building.footprintM2.p50', 'Footprint area, median', 'm²'),
  metric('building.shortSideM.p50', 'Footprint short side, median', 'm'),
  metric('building.groundCoverage', 'Ground coverage', 'share', true),
  metric('building.attachedShare', 'Attached buildings', 'share', true),
  metric('block.courtyardBlockShare', 'Blocks with a courtyard', 'share', true),
  metric('building.streetDistanceM.p50', 'Distance to street centreline, median', 'm'),
  metric('building.storeys.p50', 'Storeys, median', 'storeys'),
  metric('parking.areaShare', 'Parking lots', 'share of area', true),
  metric('tree.perKm2', 'Mapped trees', '/km²'),
  metric('green.areaShare', 'Green areas', 'share of area', true),
];

/** A measure's value in a fingerprint, or null where it is not measured or not mapped. */
export function readMetric(fp: Fingerprint, key: string): number | null {
  const q = /^(.*)\.p(10|25|50|75|90)$/.exec(key);
  if (q) {
    const d = fp.distributions[q[1]!];
    if (!d || d.n === 0) return null;
    if (
      q[1] === 'building.storeys' &&
      d.n < MIN_STOREYS_KNOWN * (fp.distributions['building.footprintM2']?.n ?? 0)
    )
      return null;
    return d.q[['10', '25', '50', '75', '90'].indexOf(q[2]!)]!;
  }
  return fp.scalars[key] ?? null;
}

export interface Target {
  lo: number;
  hi: number;
  /** Each reference's value, by its id. */
  refs: Record<string, number>;
  /** Why the references cannot stand for the morphology on this measure: shown, never checked. */
  unreliable?: string;
}

export type Targets = Record<string, Target>;

const r = (v: number) => Math.round(v * 1e4) / 1e4;

/** Measures a morphology's references cannot stand for (TASK-564, lead's decision), by
 *  morphology, with the reason: the range is still written and shown, but no run is checked on it. */
export const UNRELIABLE_METRICS: Record<string, Record<string, string>> = {
  // Plano's yards are full of trees; OSM maps the street trees only, rarely a garden's.
  sprawl: { 'tree.perKm2': 'references do not map garden trees' },
  // TASK-568: split targets of one reference, whose area maps no tree at all (a range of 0-0).
  japanese: { 'tree.perKm2': 'Suginami maps no trees' },
};

/** The target ranges from a morphology's references (`id` → fingerprint); `unreliable` marks
 *  measures as shown only (`UNRELIABLE_METRICS`). */
export function targetRanges(
  references: Record<string, Fingerprint>,
  unreliable: Record<string, string> = {},
): Targets {
  const out: Targets = {};
  for (const m of TARGET_METRICS) {
    const refs: Record<string, number> = {};
    for (const [id, fp] of Object.entries(references)) {
      const v = readMetric(fp, m.key);
      if (v !== null) refs[id] = v;
    }
    const values = Object.values(refs);
    if (!values.length) continue;
    const min = Math.min(...values),
      max = Math.max(...values);
    out[m.key] = m.share
      ? {
          lo: r(Math.max(0, min - SHARE_TOLERANCE)),
          hi: r(Math.min(1, max + SHARE_TOLERANCE)),
          refs,
        }
      : { lo: r(min / (1 + RATIO_TOLERANCE)), hi: r(max * (1 + RATIO_TOLERANCE)), refs };
    if (unreliable[m.key]) out[m.key]!.unreliable = unreliable[m.key];
  }
  return out;
}

export interface Comparison {
  passed: number;
  checked: number;
  pass: boolean;
  metrics: {
    key: string;
    value: number | null;
    lo: number;
    hi: number;
    pass: boolean;
    /** Shown, not checked: the reason (`Target.unreliable`). */
    unreliable?: string;
  }[];
}

/** A generated town's fingerprint against its morphology's targets: each measure in its range;
 *  a measure the town does not have (no plots, no mapped storeys) fails. Unreliable measures are
 *  listed with their reason and left out of `passed` and `checked`. */
export function compareFingerprint(fp: Fingerprint, targets: Targets): Comparison {
  const metrics = TARGET_METRICS.flatMap(({ key }) => {
    const t = targets[key];
    if (!t) return [];
    const value = readMetric(fp, key);
    return [
      {
        key,
        value,
        lo: t.lo,
        hi: t.hi,
        pass: value !== null && value >= t.lo && value <= t.hi,
        ...(t.unreliable && { unreliable: t.unreliable }),
      },
    ];
  });
  const checked = metrics.filter((m) => !m.unreliable);
  const passed = checked.filter((m) => m.pass).length;
  return { passed, checked: checked.length, pass: passed === checked.length, metrics };
}
