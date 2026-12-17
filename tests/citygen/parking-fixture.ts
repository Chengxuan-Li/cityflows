import { morphologyOf } from '../../src/citygen/morphology/generate';
import type {
  MorphologyBuild,
  MorphologyId,
  ParkingForm,
  ParkingRules,
  StreetRole,
} from '../../src/citygen/morphology/types';

const ALL_ROLES: StreetRole[] = [
  'arterial',
  'collector',
  'local',
  'cul-de-sac',
  'street',
  'lane',
  'alley',
];

/**
 * TASK-560: a built morphology with other parking: its forms and rules replaced and, when
 * `every` is given, every `every`-th perimeter block zoned `parking` (split into sites, left
 * without buildings), until `restore` puts the morphology back. For the tests and the lab's
 * screenshots only; a morphology's own file chooses its parking.
 */
export function withParking(
  id: MorphologyId,
  parking: ParkingForm[],
  rules: ParkingRules,
  every = 0,
): () => void {
  const m = morphologyOf(id);
  const original = m.build!;
  const build: MorphologyBuild = {
    ...original,
    parking,
    parkingRules: rules,
    zone(ctx, blocks, network) {
      const zoning = original.zone(ctx, blocks, network);
      if (!every) return zoning;
      let n = 0;
      return zoning.map((z) =>
        z.use === 'perimeter' && n++ % every === every - 1
          ? {
              use: 'parking',
              subdivision: { kind: 'split', area: 2500, minWidth: 20, fronting: ALL_ROLES },
            }
          : z,
      );
    },
    footprints: (ctx, plot, block) =>
      plot.use === 'parking' ? [] : original.footprints(ctx, plot, block),
  };
  m.build = build;
  return () => {
    m.build = original;
  };
}
