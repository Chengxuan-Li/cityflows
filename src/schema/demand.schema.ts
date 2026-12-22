import { z } from 'zod';
import { vehicleClasses } from './city';
import {
  DEFAULT_CLASS_SHARES,
  vehiclePurposes,
  type DemandConfig,
  type Person,
  type Scenario,
  type TripRequest,
} from './demand';
import type { SimParams } from './sim';

const placeId = z.string().regex(/^p:\d+$/);
const seconds = z.number().nonnegative();
const mode = z.enum(['car', 'walk', 'bus', 'rail']);

/** TASK-129: files saved before households have no `householdId`; opening a project assigns it
 * (`withHouseholds`), so the parsed person is not yet a `Person`. */
export const personSchema = z.object({
  id: z.string(),
  homePlaceId: placeId,
  householdId: z.string().optional(),
  workPlaceId: placeId.nullable(),
  hasCar: z.boolean(),
  agenda: z.array(
    z.object({
      kind: z.enum(['home', 'work', 'school', 'shop', 'leisure', 'other']),
      placeId,
      startS: seconds,
      durationS: seconds,
    }),
  ),
}) satisfies z.ZodType<Omit<Person, 'householdId'> & { householdId?: string }>;

export const tripRequestSchema = z
  .object({
    id: z.string(),
    personId: z.string().nullable(),
    originPlaceId: placeId,
    destinationPlaceId: placeId,
    departS: seconds,
    mode,
    legs: z.array(z.object({ mode, fromPlaceId: placeId, toPlaceId: placeId })),
    carId: z.string().optional(),
    vehicleClass: z.enum(vehicleClasses).default('car'),
    purpose: z.enum(vehiclePurposes).optional(),
  })
  .transform((trip): TripRequest => ({
    ...trip,
    purpose: trip.purpose ?? (trip.id.startsWith('through:') ? 'through' : 'private'),
  })) satisfies z.ZodType<TripRequest>;

const distribution = z.object({ meanS: seconds, sdS: seconds });
const classShares = z
  .record(z.enum(vehicleClasses), z.number().min(0).max(1))
  .refine(
    (shares) => Math.abs(Object.values(shares).reduce((sum, share) => sum + share, 0) - 1) < 1e-9,
    'Vehicle class shares must sum to 1',
  );

export const demandConfigSchema = z.object({
  seed: z.int(),
  personsPerResident: z.number().nonnegative(),
  carShare: z.number().min(0).max(1),
  workStart: distribution,
  workDuration: distribution,
  gravityScaleM: z.number().positive(),
  throughTripsPerHour: z.array(z.number().nonnegative()).length(24),
  classShares: z.object({ local: classShares, through: classShares }).default(() => ({
    local: { ...DEFAULT_CLASS_SHARES.local },
    through: { ...DEFAULT_CLASS_SHARES.through },
  })),
  chains: z
    .object({
      schoolShare: z.number().min(0).max(1).optional(),
      shopShare: z.number().min(0).max(1).optional(),
      leisureShare: z.number().min(0).max(1).optional(),
    })
    .optional(),
  modeChoice: z
    .object({
      enabled: z.boolean().optional(),
      walkPreferenceMin: z.number().optional(),
      valueOfTimePerH: z.number().positive().optional(),
      carCostPerKm: z.number().nonnegative().optional(),
      sensitivityPerMin: z.number().nonnegative().optional(),
    })
    .optional(),
}) satisfies z.ZodType<DemandConfig>;

export const simParamsSchema = z
  .object({
    streetParkingShare: z.number().min(0).max(1),
    lotSpeedMps: z.number().positive(),
    stallChoiceSlackM: z.number().nonnegative(),
    parkManoeuvreS: z.object({
      parallel: z.number().nonnegative(),
      angled: z.number().nonnegative(),
      perpendicular: z.number().nonnegative(),
    }),
    leaveManoeuvreS: z.number().nonnegative(),
    parkingSearchRadiusM: z.number().nonnegative(),
    homeParkingRadiusM: z.number().nonnegative(),
    dtS: z.number(),
    vehicleClasses: z.record(
      z.enum(vehicleClasses),
      z.object({
        lengthM: z.number().positive(),
        widthM: z.number().positive(),
        maxSpeedMps: z
          .union([z.number().positive(), z.literal(Infinity), z.null()])
          .transform((speed) => speed ?? Infinity),
        accelFactor: z.number().positive(),
        decelFactor: z.number().positive(),
      }),
    ),
    idm: z.object({
      aMps2: z.number(),
      bMps2: z.number(),
      headwayS: z.number(),
      minGapM: z.number(),
      desiredSpeedSd: z.number(),
    }),
    driver: z.object({
      stopLineBraking: z.boolean().default(true),
      signalLineBraking: z.boolean().default(true),
      anticipation: z.boolean().default(false),
      waitingHeadKeepsClaim: z.boolean().default(false),
      letWaitingHeadIn: z.boolean().default(true),
    }),
    mobil: z.object({
      politeness: z.number(),
      thresholdMps2: z.number(),
      safeDecelMps2: z.number(),
    }),
    laneChangeDistanceM: z.number(),
    laneChangeDurationS: z.number(),
    mandatoryUrgencyM: z.number(),
    cooperativeYieldS: z.number().nonnegative(),
    missedTurnAfterS: z.number().nonnegative(),
    headDetourS: z.number().nonnegative().default(45),
    intersection: z.object({
      decisionDistanceM: z.number(),
      gapS: z.number(),
      creepSpeedMps: z.number(),
      zoneMarginS: z.number().nonnegative().default(1),
      boxWaitS: z.number().nonnegative().default(10),
    }),
    spawnMinGapM: z.number(),
    gridlock: z.object({
      respawnS: z.number().positive().default(180),
      fadeS: z.number().nonnegative().default(5),
      maxRespawns: z.int().nonnegative().default(3),
    }),
    linkCostAlpha: z.number().positive().max(1),
    linkCostIntervalS: z.number().positive(),
    rerouteIntervalS: z.number().positive(),
    rerouteHysteresis: z.number().min(0).max(1),
    maxReplans: z.int().nonnegative(),
    routeNoise: z.number().min(0).max(1),
    walkSpeedMps: z.number().positive(),
    walkStepsFactor: z.number().positive().max(1),
    walkClearanceS: z.number().nonnegative(),
    crossingClearM: z.number().nonnegative(),
    trains: z.enum(['timetable', 'stateful']),
    farField: z.enum(['micro', 'meso', 'cells']),
    multiRate: z.enum(['off', 'core']),
    router: z.enum(['search', 'overlay']),
  })
  .partial() satisfies z.ZodType<Partial<SimParams>>;

export const scenarioSchema: z.ZodType<Scenario> = z.object({
  id: z.string(),
  name: z.string(),
  seed: z.int(),
  startS: seconds,
  endS: seconds,
  demand: demandConfigSchema,
  simParams: simParamsSchema,
  walkers: z
    .array(
      z.object({ fromPlaceId: placeId, toPlaceId: placeId, perHour: z.number().nonnegative() }),
    )
    .optional(),
});
