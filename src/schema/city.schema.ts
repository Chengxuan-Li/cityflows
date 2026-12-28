import { z } from 'zod';
import { airportSchema } from './airport.schema';
import { railSchema, stationSchema } from './rail.schema';
import { operationsPlanSchema } from './transit.schema';
import { buildingThemes, vehicleClasses, type City, type Node, type VehicleClass } from './city';

const nodeId = z.string().regex(/^n:\d+$/);
const roadId = z.string().regex(/^r:\d+$/);
const placeId = z.string().regex(/^p:\d+$/);
const connectorId = z.string().regex(/^c:\d+$/);
const parkingId = z.string().regex(/^pk:\d+$/);
const walkNodeId = z.string().regex(/^wn:\d+$/);
const walkLinkId = z.string().regex(/^wl:\d+$/);
const junctionGroupId = z.string().regex(/^jg:\d+$/);
const count = z.int().nonnegative();
const nonnegative = z.number().nonnegative();
const vec2 = z.object({ x: z.number(), y: z.number() });
const provenance = z.object({
  source: z.enum(['osm', 'authored', 'generated']),
  osmIds: z.array(z.int()).optional(),
  inferred: z.array(z.string()).optional(),
});

export const signalProgramSchema = z.object({
  turnOnRed: z.boolean().optional(),
  demandSplit: z.boolean().optional(),
  actuated: z.boolean().optional(),
  offsetS: z.number(),
  amberS: nonnegative,
  allRedS: nonnegative,
  phases: z
    .array(
      z.object({
        durationS: z.number().positive(),
        groups: z.array(z.object({ from: roadId, to: roadId })),
        walk: z.array(z.object({ roadId, end: z.enum(['start', 'end']) })).optional(),
      }),
    )
    .min(1),
});

const junctionControls = z.object({
  control: z.enum(['uncontrolled', 'yield', 'stop', 'signal']),
  minorRoads: z.array(roadId),
  turnRules: z.array(
    z.object({
      from: roadId,
      to: roadId,
      fromLane: count.optional(),
      toLane: count.optional(),
      allowed: z.boolean(),
      provenance,
    }),
  ),
  signal: signalProgramSchema.nullable(),
});

const requiresSignal = (node: z.infer<typeof junctionControls>) =>
  node.control !== 'signal' || node.signal !== null;
const SIGNAL_REQUIRED = 'Signal-controlled nodes require a signal program';
const signalRequired = { path: ['signal'], message: SIGNAL_REQUIRED };

// A signal node's program may be its junction group's (TASK-131): checked per city.
const junctionSchema = z.object({
  id: nodeId,
  pos: vec2,
  layer: z.int(),
  ...junctionControls.shape,
  provenance,
});

export const laneSchema = z.object({
  widthM: z.number().positive(),
  allowed: z.array(z.enum(vehicleClasses)),
});

export const roadSchema = z.object({
  id: roadId,
  from: nodeId,
  to: nodeId,
  layer: z.int().optional(),
  centerline: z.array(vec2).min(2),
  lateralOffsetM: z.number(),
  lanes: z.array(laneSchema).min(1),
  roadClass: z.enum([
    'motorway',
    'trunk',
    'primary',
    'secondary',
    'tertiary',
    'residential',
    'service',
    'ramp',
  ]),
  speedLimitMps: z.number().positive(),
  access: z
    .partialRecord(
      z.enum(['all', ...vehicleClasses]),
      z.enum(['yes', 'no', 'destination', 'delivery', 'private']),
    )
    .optional(),
  name: z.string().nullable(),
  streetGroupId: z.string().nullable(),
  corridorId: z.string().nullable().optional(),
  crossings: z.object({ start: z.boolean().optional(), end: z.boolean().optional() }).optional(),
  sidewalk: z
    .object({
      left: z.enum(['yes', 'no', 'separate']).optional(),
      right: z.enum(['yes', 'no', 'separate']).optional(),
    })
    .optional(),
  sideRoomM: z
    .object({
      left: z.array(z.tuple([nonnegative, nonnegative])).optional(),
      right: z.array(z.tuple([nonnegative, nonnegative])).optional(),
    })
    .optional(),
  provenance,
});

export const connectorSchema = z.object({
  id: connectorId,
  roadId,
  lane: count,
  positionM: nonnegative,
  direction: z.enum(['in', 'out', 'both']),
  throughputPerMin: z.number().positive(),
});

export const placeSchema = z.object({
  station: stationSchema.optional(),
  id: placeId,
  kind: z.enum([
    'residential',
    'work',
    'retail',
    'school',
    'station',
    'airport',
    'parking',
    'gateway',
    'other',
  ]),
  name: z.string(),
  shape: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('point'), pos: vec2 }),
    z.object({ kind: z.literal('polygon'), ring: z.array(vec2).min(3) }),
  ]),
  population: count,
  jobs: count,
  attraction: nonnegative,
  capacity: count.nullable(),
  connectors: z.array(connectorSchema),
  profile: z
    .object({
      arrivals: z.array(nonnegative).length(24),
      departures: z.array(nonnegative).length(24),
    })
    .nullable(),
  events: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      startS: nonnegative,
      durationS: z.number().positive(),
      arrivals: count,
      departures: count,
    }),
  ),
  provenance,
});

const restoreSchema = junctionControls.refine(requiresSignal, signalRequired);

const roundaboutSchema = z.object({
  radiusM: z.number().positive(),
  ringRoads: z.array(roadId).min(3),
  restore: restoreSchema.optional(),
});
export const nodeSchema = junctionSchema.safeExtend({
  roundabout: roundaboutSchema.optional(),
});

export const junctionGroupSchema = z.object({
  id: junctionGroupId,
  nodes: z.array(nodeId).min(2),
  innerRoads: z.array(roadId).min(1),
  signal: signalProgramSchema.nullable(),
  provenance,
});

const legacyNodeSchema = junctionSchema
  .safeExtend({
    roundabout: roundaboutSchema
      .omit({ restore: true })
      .extend({
        before: z.object({ nodes: z.record(nodeId, restoreSchema) }),
      })
      .optional(),
  })
  .transform((node, context): Node => {
    const { roundabout, ...junction } = node;
    if (!roundabout) return junction;
    const restore = roundabout.before.nodes[node.id];
    if (!restore) {
      context.addIssue({
        code: 'custom',
        path: ['roundabout', 'before', 'nodes', node.id],
        message: 'Missing original roundabout center',
      });
      return z.NEVER;
    }
    return {
      ...junction,
      roundabout: { radiusM: roundabout.radiusM, ringRoads: roundabout.ringRoads, restore },
    };
  });

// History patches have their own version and can contain nodes from either city schema. TASK-389:
// the legacy record comes first: with `restore` optional the current schema would accept it and
// drop its snapshot, leaving no original junction to restore.
export const projectNodeSchema = z.union([legacyNodeSchema, nodeSchema]);

const geo = z.object({
  origin: z.object({ lon: z.number().min(-180).max(180), lat: z.number().gt(-90).lt(90) }),
  scale: z.number().positive(),
  bbox: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  boundary: z
    .array(z.tuple([z.number().min(-180).max(180), z.number().gt(-90).lt(90)]))
    .min(3)
    .optional(),
  surroundings: z.literal('plain').optional(),
  source: z.object({
    kind: z.enum(['osm', 'file', 'generated']),
    snapshotDate: z.string().nullable(),
    attribution: z.string(),
    importerVersion: z.string(),
    inferredCount: count,
    generator: z
      .object({
        version: z.int().positive(),
        options: z.object({
          pattern: z.enum(['organic', 'radial']),
          seed: z.int(),
          blocks: z.int().positive(),
          river: z.boolean().optional(),
          country: z.enum(['de', 'gb', 'us']).optional(),
          density: z.union([z.literal(80), z.literal(150), z.literal(250)]).optional(),
          airport: z
            .object({
              runwayM: z.int().min(1200).max(2800),
              stands: z.int().min(4).max(12),
            })
            .optional(),
        }),
      })
      .optional(),
  }),
});

// TASK-579: a field's source (a key of `City.sources`) and its confidence.
const sourceRef = z.object({
  source: z.string().min(1),
  confidence: z.number().min(0).max(1).optional(),
});
const sourcesOf = <K extends string>(fields: readonly [K, ...K[]]) =>
  z.partialRecord(z.enum(fields), sourceRef).optional();
// TASK-593: the values that lost, each with the source that gave it (`import` = the import's own).
const others = <V extends z.ZodType>(value: V) =>
  z
    .array(
      z.object({
        value,
        source: z.string().min(1),
        confidence: z.number().min(0).max(1).optional(),
      }),
    )
    .min(1)
    .optional();
// TASK-593: `<namespace>:<type>/<id>`, with `#<type>/<id>` after it for a ring of a relation.
const featureRef = z
  .string()
  .regex(/^[a-z][a-z0-9.]*:[a-z_]+\/[A-Za-z0-9._-]+(#[a-z_]+\/[A-Za-z0-9._-]+)?$/)
  .optional();
const hexColour = z.string().regex(/^#[0-9a-f]{6}$/);
const roof = z.object({
  shape: z.enum([
    'flat',
    'gabled',
    'hipped',
    'pyramidal',
    'skillion',
    'mansard',
    'gambrel',
    'half-hipped',
    'round',
    'dome',
    'onion',
  ]),
  heightM: nonnegative.optional(),
  levels: nonnegative.optional(),
  colour: hexColour.optional(),
  material: z.string().optional(),
  orientation: z.enum(['along', 'across']).optional(),
  directionDeg: z.number().min(0).lt(360).optional(),
});

const contextRing = z
  .array(vec2)
  .min(4)
  .refine(
    (ring) => ring[0]!.x === ring.at(-1)!.x && ring[0]!.y === ring.at(-1)!.y,
    'Context rings must be closed',
  );
const buildingPart = z.object({
  rings: z.array(contextRing).min(1),
  sub: z.string().optional(),
  heightM: z.number().positive().optional(),
  levels: z.number().positive().optional(),
  roof: roof.optional(),
  colour: hexColour.optional(),
  material: z.string().optional(),
  minHeightM: nonnegative.optional(),
  sources: sourcesOf([
    'rings',
    'sub',
    'heightM',
    'levels',
    'roof',
    'minHeightM',
    'colour',
    'material',
    'roof.colour',
    'roof.material',
  ]),
  others: z
    .strictObject({
      sub: others(z.string()),
      heightM: others(z.number().positive()),
      levels: others(z.number().positive()),
      roof: others(roof),
      minHeightM: others(nonnegative),
      colour: others(hexColour),
      material: others(z.string()),
      'roof.colour': others(hexColour),
      'roof.material': others(z.string()),
    })
    .optional(),
  ref: featureRef,
});
export const contextFeatureSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('area'),
    class: z.enum(['building', 'water', 'green', 'landuse', 'parking']),
    ...buildingPart.shape,
    parts: z.array(buildingPart).min(1).optional(),
    architecture: z.enum(buildingThemes).optional(),
    voltageKv: z.number().positive().optional(),
  }),
  z.object({
    kind: z.literal('line'),
    class: z.enum([
      'rail',
      'tram',
      'waterway',
      'tree_row',
      'city_wall',
      'city_gate',
      'power_line',
      'monorail',
      'weir',
      'dam',
      'lock_gate',
      'landform',
    ]),
    line: z.array(vec2).min(2),
    ref: featureRef,
    sub: z.string().optional(),
    cemt: z.string().optional(),
    maxheightM: z.number().positive().optional(),
    boat: z.boolean().optional(),
    widthM: z.number().positive().optional(),
    layer: z.int().optional(),
    spacingM: z.number().min(2).optional(),
    heightM: z.number().positive().optional(),
    walkway: z.literal(true).optional(),
    bridge: z.literal(true).optional(),
    voltageKv: z.number().positive().optional(),
    cables: z.int().positive().optional(),
    circuits: z.int().positive().optional(),
    bundle: z.int().min(1).max(8).optional(),
    name: z.string().min(1).optional(),
  }),
  z.object({
    kind: z.literal('point'),
    class: z.enum([
      'tree',
      'street_lamp',
      'elevator',
      'wind_turbine',
      'structure',
      'power_tower',
      'power_portal',
      'power_pole',
      'power_substation',
      'power_transformer',
      'landform',
    ]),
    pos: vec2,
    heightM: z.number().positive().optional(),
    crownM: z.number().positive().optional(),
    sub: z.string().optional(),
    diameterM: z.number().positive().optional(),
    structure: z.string().optional(),
    name: z.string().min(1).optional(),
    eleM: z.number().optional(),
    sources: sourcesOf(['pos', 'sub', 'heightM', 'crownM']),
    others: z
      .strictObject({
        sub: others(z.string()),
        heightM: others(z.number().positive()),
        crownM: others(z.number().positive()),
      })
      .optional(),
    ref: featureRef,
  }),
]);

export const parkingFacilitySchema = z.object({
  id: parkingId,
  kind: z.enum(['garage', 'roadside', 'lot']),
  name: z.string().nullable(),
  capacity: count,
  access: z.enum(['public', 'private', 'customers']),
  placeId: placeId.nullable(),
  connectors: z.array(connectorSchema),
  shape: z
    .discriminatedUnion('kind', [
      z.object({ kind: z.literal('point'), pos: vec2 }),
      z.object({ kind: z.literal('polygon'), ring: z.array(vec2).min(3) }),
    ])
    .nullable(),
  strip: z
    .object({
      roadId,
      side: z.enum(['left', 'right']),
      fromM: nonnegative,
      toM: nonnegative,
      layout: z.enum(['parallel', 'angled', 'perpendicular']),
      ring: z.array(vec2).min(3).optional(),
    })
    .refine((strip) => strip.toM > strip.fromM, 'A parking strip must have positive length')
    .optional(),
  aisles: z.array(roadId).optional(),
  mappedPortals: z
    .array(
      z.object({
        connectorId,
        nodeId,
        aisleRoadId: roadId,
        direction: z.enum(['in', 'out']),
      }),
    )
    .optional(),
  entries: z.array(nodeId).optional(),
  exclusions: z.array(z.array(vec2).min(3)).optional(),
  occupancyAtStart: z.number().min(0).max(1).optional(),
  provenance,
});

const walkNetwork = z.object({
  nodes: z.record(
    walkNodeId,
    z.object({
      id: walkNodeId,
      pos: vec2,
      layer: z.int(),
      entrance: z.object({ placeId: placeId.nullable() }).optional(),
      provenance,
    }),
  ),
  links: z.record(
    walkLinkId,
    z.object({
      id: walkLinkId,
      from: walkNodeId,
      to: walkNodeId,
      line: z.array(vec2).min(2),
      kind: z.enum(['footway', 'pedestrian', 'path', 'steps', 'living_street', 'crossing']),
      marking: z.enum(['zebra', 'lines', 'none']).optional(),
      covered: z.boolean().optional(),
      handrail: z.array(z.enum(['left', 'right', 'center'])).optional(),
      layer: z.int().optional(),
      widthM: z.number().positive().nullable(),
      provenance,
    }),
  ),
});

const cityFields = {
  rail: railSchema.optional(),
  airport: airportSchema.optional(),
  transit: operationsPlanSchema.optional(),
  markingTheme: z.enum(['de', 'us', 'uk']).optional(),
  version: count,
  name: z.string(),
  drivingSide: z.enum(['right', 'left']),
  country: z
    .string()
    .regex(/^[a-z]{2}$/)
    .optional(),
  geo: geo.nullable(),
  nodes: z.record(nodeId, nodeSchema),
  roads: z.record(roadId, roadSchema),
  places: z.record(placeId, placeSchema),
  context: z
    .object({
      features: z.array(contextFeatureSchema),
      streetTrees: z.literal('mapped').optional(),
      themes: z.literal('tagged').optional(),
    })
    .optional(),
  parking: z.record(parkingId, parkingFacilitySchema).optional(),
  walk: walkNetwork.optional(),
  junctionGroups: z.record(junctionGroupId, junctionGroupSchema).optional(),
  sources: z
    .record(
      z.string().min(1),
      z
        .object({
          name: z.string().min(1),
          licence: z.string().min(1),
          attribution: z.string().min(1),
          date: z.iso.date().optional(),
          how: z.enum(['measured', 'mapped', 'observed', 'estimated', 'generated']).optional(),
          by: z.string().min(1).optional(),
        })
        .refine((source) => source.how !== 'observed' || !!source.by, {
          path: ['by'],
          message: 'An observed source names who observed (by)',
        }),
    )
    .refine((sources) => !('import' in sources), {
      path: ['import'],
      message: 'The key import is reserved for the import itself',
    })
    .optional(),
  terrain: z
    .object({
      source: z.string().min(1),
      originM: vec2,
      cellM: z.number().positive(),
      cols: z.int().min(2),
      rows: z.int().min(2),
      baseM: z.number(),
      // Base64: whole groups of four, at most two '=' at the end. Checked without a repeated group,
      // whose matching overflows the call stack past a few MB (a shard's 10 m grid is 19 MB).
      heights: z
        .string()
        .regex(/^[A-Za-z0-9+/]*={0,2}$/)
        .refine((value) => value.length % 4 === 0, 'Invalid string: must match pattern'),
    })
    .refine((grid) => {
      const bytes =
        (grid.heights.length * 3) / 4 -
        (grid.heights.endsWith('==') ? 2 : grid.heights.endsWith('=') ? 1 : 0);
      return bytes === grid.cols * grid.rows * 2;
    }, 'Terrain byte length must match its dimensions')
    .optional(),
  nextId: count,
};

/** The problems of a city's junction groups and signal programs (TASK-131), also reported by
 * the compile as diagnostics: each with the path of the offending entity. */
export function junctionGroupIssues(
  city: Pick<City, 'nodes' | 'roads' | 'junctionGroups'>,
): { path: (string | number)[]; message: string }[] {
  const issues: { path: (string | number)[]; message: string }[] = [];
  const groupOf = new Map<string, string>();
  for (const group of Object.values(city.junctionGroups ?? {})) {
    const path = ['junctionGroups', group.id];
    const members = new Set(group.nodes);
    if (members.size !== group.nodes.length)
      issues.push({ path: [...path, 'nodes'], message: 'Group nodes must be distinct' });
    for (const id of group.nodes) {
      const node = city.nodes[id];
      if (!node) {
        issues.push({ path: [...path, 'nodes'], message: `Group node ${id} does not exist` });
        continue;
      }
      if (groupOf.has(id))
        issues.push({ path: [...path, 'nodes'], message: `Node ${id} is in two groups` });
      groupOf.set(id, group.id);
      if ((node.control === 'signal') !== (group.signal !== null) || node.signal !== null)
        issues.push({
          path: ['nodes', id, 'signal'],
          message: group.signal
            ? 'Members of a signalised group have control signal and no program of their own'
            : 'Members of a group without signals have no signal control',
        });
    }
    for (const id of group.innerRoads) {
      const road = city.roads[id];
      if (!road || !members.has(road.from) || !members.has(road.to))
        issues.push({
          path: [...path, 'innerRoads'],
          message: `Inner road ${id} must join two nodes of the group`,
        });
    }
  }
  for (const node of Object.values(city.nodes))
    if (node.control === 'signal' && node.signal === null && !groupOf.has(node.id))
      issues.push({ path: ['nodes', node.id, 'signal'], message: SIGNAL_REQUIRED });
  return issues;
}

function matchEntityIds(
  city: Pick<
    City,
    'nodes' | 'roads' | 'places' | 'parking' | 'walk' | 'junctionGroups' | 'context' | 'sources'
  >,
  context: z.RefinementCtx,
) {
  // TASK-579: every source a feature names is one of the city's.
  (city.context?.features ?? []).forEach((feature, i) => {
    const named = [
      feature.kind !== 'line' && feature.sources,
      ...(feature.kind === 'area' ? (feature.parts ?? []).map((part) => part.sources) : []),
    ];
    for (const refs of named)
      for (const ref of Object.values(refs || {}))
        if (!city.sources?.[ref.source])
          context.addIssue({
            code: 'custom',
            path: ['context', 'features', i, 'sources'],
            message: `Unknown source ${ref.source}`,
          });
    // TASK-593: a losing value names one of the city's sources, or the import.
    const lost = [
      feature.kind !== 'line' && feature.others,
      ...(feature.kind === 'area' ? (feature.parts ?? []).map((part) => part.others) : []),
    ];
    for (const fields of lost)
      for (const [field, values] of Object.entries(fields || {}))
        for (const other of values ?? [])
          if (other.source !== 'import' && !city.sources?.[other.source])
            context.addIssue({
              code: 'custom',
              path: ['context', 'features', i, 'others', field],
              message: `Unknown source ${other.source}`,
            });
  });
  // TASK-593: a building outline's ref is its own.
  const outlines = new Set<string>();
  (city.context?.features ?? []).forEach((feature, i) => {
    if (feature.kind !== 'area' || feature.class !== 'building' || !feature.ref) return;
    if (outlines.has(feature.ref))
      context.addIssue({
        code: 'custom',
        path: ['context', 'features', i, 'ref'],
        message: `Two building outlines share the ref ${feature.ref}`,
      });
    outlines.add(feature.ref);
  });
  const records: [string[], Record<string, { id: string }>][] = [
    [['nodes'], city.nodes],
    [['roads'], city.roads],
    [['places'], city.places],
    [['parking'], city.parking ?? {}],
    [['walk', 'nodes'], city.walk?.nodes ?? {}],
    [['walk', 'links'], city.walk?.links ?? {}],
    [['junctionGroups'], city.junctionGroups ?? {}],
  ];
  for (const [path, record] of records) {
    for (const [id, entity] of Object.entries(record)) {
      if (id !== entity.id)
        context.addIssue({
          code: 'custom',
          path: [...path, id, 'id'],
          message: 'Record key must match entity id',
        });
    }
  }
  for (const { path, message } of junctionGroupIssues(city))
    context.addIssue({ code: 'custom', path, message });
  for (const link of Object.values(city.walk?.links ?? {})) {
    for (const end of ['from', 'to'] as const) {
      const node = city.walk!.nodes[link[end]];
      if (!node)
        context.addIssue({
          code: 'custom',
          path: ['walk', 'links', link.id, end],
          message: 'Walk endpoint does not exist',
        });
      else {
        const point = end === 'from' ? link.line[0]! : link.line.at(-1)!;
        if (Math.hypot(point.x - node.pos.x, point.y - node.pos.y) > 0.001)
          context.addIssue({
            code: 'custom',
            path: ['walk', 'links', link.id, 'line'],
            message: 'Walk line must meet its endpoints',
          });
      }
    }
  }
}

export const citySchema = z
  .object({ schemaVersion: z.literal(3), ...cityFields })
  .superRefine(matchEntityIds) satisfies z.ZodType<City>;
export const previousCitySchema = z
  .object({ schemaVersion: z.literal(2), ...cityFields })
  .superRefine(matchEntityIds);
const versionOneCitySchema = z
  .object({ schemaVersion: z.literal(1), ...cityFields, nodes: z.record(nodeId, legacyNodeSchema) })
  .superRefine(matchEntityIds)
  .transform((city) => ({ ...city, schemaVersion: 2 as const }));

export const legacyCitySchema = z
  .union([versionOneCitySchema, previousCitySchema])
  .transform((city): City => ({
    ...city,
    schemaVersion: 3,
    roads: Object.fromEntries(
      Object.entries(city.roads).map(([id, road]) => [
        id,
        {
          ...road,
          lanes: road.lanes.map((lane) => ({
            ...lane,
            allowed: lane.allowed.flatMap<VehicleClass>((value) =>
              value === 'car' && !lane.allowed.includes('van') ? ['car', 'van'] : [value],
            ),
          })),
        },
      ]),
    ),
  }));
