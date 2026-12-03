import { z } from 'zod';
import { MIN_HEADWAY_S, transitModes, unusedStopReasons, type OperationsPlan } from './transit';

// Shapes only: a plan that cannot be served (a dangling id, a negative dwell, a window outside the
// day) opens, and the compile turns its line off with a warning (`network/transit.ts`).

const stopId = z.string().regex(/^sp:\d+$/);
const lineId = z.string().regex(/^ln:\d+$/);
const patternId = z.string().regex(/^pt:\d+$/);
const vehicleTypeId = z.string().regex(/^vt:\d+$/);
const depotId = z.string().regex(/^dp:\d+$/);
const roadId = z.string().regex(/^r:\d+$/);
const placeId = z.string().regex(/^p:\d+$/);
const count = z.int().nonnegative();
const positive = z.number().positive();
const vec2 = z.object({ x: z.number(), y: z.number() });
const provenance = z
  .object({
    source: z.enum(['osm', 'authored', 'generated']),
    osmIds: z.array(z.int()).optional(),
    inferred: z.array(z.string()).optional(),
  })
  .optional();
const mode = z.enum(transitModes);
const lanePoint = { roadId, lane: count, positionM: z.number() };
const period = { fromS: z.number(), toS: z.number() };

const stop = z.object({
  id: stopId,
  name: z.string(),
  at: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('road'), ...lanePoint }),
    z.object({ kind: z.literal('tramStop'), id: z.string() }),
    z.object({ kind: z.literal('platform'), id: z.string() }),
    z.object({ kind: z.literal('unused'), pos: vec2, reason: z.enum(unusedStopReasons) }),
  ]),
  bay: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('lane') }),
    z.object({
      kind: z.literal('layby'),
      lengthM: positive,
      capacity: z.int().positive().optional(),
    }),
    z.object({ kind: z.literal('bulge') }),
  ]),
  capacity: z.int().positive().optional(),
  letOut: z.boolean().optional(),
  places: z.array(placeId).optional(),
  shelter: z.boolean().optional(),
  osmIds: z.array(z.int()).optional(),
  provenance,
});

const pattern = z.object({
  id: patternId,
  stops: z.array(
    z.object({
      stop: stopId,
      minDwellS: z.number().optional(),
      timingPoint: z.boolean().optional(),
    }),
  ),
  path: z
    .discriminatedUnion('kind', [
      z.object({ kind: z.literal('roads'), roads: z.array(roadId) }),
      z.object({
        kind: z.literal('rail'),
        over: z
          .object({
            from: z.string().regex(/^rn:\d+$/),
            tracks: z.array(z.string().regex(/^rt:\d+$/)),
          })
          .optional(),
      }),
    ])
    .optional(),
  service: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('headway'),
      windows: z.array(z.object({ ...period, headwayS: z.number().min(MIN_HEADWAY_S) })),
    }),
    z.object({ kind: z.literal('trips'), departS: z.array(z.number()) }),
  ]),
  turn: z
    .discriminatedUnion('kind', [
      z.object({ kind: z.literal('sameStop') }),
      z.object({ kind: z.literal('loop'), roads: z.array(roadId).optional() }),
      z.object({ kind: z.literal('gateway'), out: placeId, in: placeId }),
    ])
    .optional(),
  layoverS: z.number().nonnegative().optional(),
});

const line = z.object({
  id: lineId,
  name: z.string(),
  mode,
  color: z.string().optional(),
  patterns: z.array(pattern),
  vehicleType: vehicleTypeId,
  depot: depotId.optional(),
  provenance,
});

const vehicleType = z.object({
  id: vehicleTypeId,
  mode,
  lengthM: positive,
  widthM: positive,
  maxSpeedMps: positive,
  accelMps2: positive,
  brakeMps2: positive,
  doors: z.int().positive(),
  seats: count,
  places: count,
  boardSPerPerson: z.number().nonnegative(),
  alightSPerPerson: z.number().nonnegative(),
  provenance,
});

const depot = z.object({
  id: depotId,
  at: z.union([z.object({ placeId }), z.object(lanePoint)]),
  capacity: count.nullable(),
  provenance,
});

const disruption = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('cancelTrips'), line: lineId, ...period }),
  z.object({ kind: z.literal('closeStop'), stop: stopId, ...period }),
  z.object({ kind: z.literal('blockTrack'), track: z.string(), ...period }),
  z.object({ kind: z.literal('speedLimit'), line: lineId, factor: positive, ...period }),
  z.object({ kind: z.literal('dwell'), line: lineId, stop: stopId, extraS: positive, ...period }),
]);

export const operationsPlanSchema = z
  .object({
    stops: z.record(stopId, stop),
    lines: z.record(lineId, line),
    vehicleTypes: z.record(vehicleTypeId, vehicleType),
    depots: z.record(depotId, depot),
    disruptions: z.array(disruption).optional(),
    source: z.enum(['generated', 'authored', 'imported']),
  })
  .superRefine((plan, context) => {
    for (const key of ['stops', 'lines', 'vehicleTypes', 'depots'] as const)
      for (const [id, entity] of Object.entries(plan[key]))
        if (id !== entity.id)
          context.addIssue({
            code: 'custom',
            path: [key, id, 'id'],
            message: 'Record key must match entity id',
          });
    const patterns = new Set<string>();
    for (const { id, patterns: own } of Object.values(plan.lines))
      for (const pattern of own) {
        if (patterns.has(pattern.id))
          context.addIssue({
            code: 'custom',
            path: ['lines', id, 'patterns'],
            message: `Pattern ${pattern.id} exists twice`,
          });
        patterns.add(pattern.id);
      }
  }) satisfies z.ZodType<OperationsPlan>;
