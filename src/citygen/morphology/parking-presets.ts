import type { MorphologyId, ParkingForm, ParkingRules } from './types';

/**
 * TASK-560: each morphology's parking, from its references (TASK-562, `fixtures/reference`:
 * `parking.areaShare` and the form mix; `street.parkingShare` where kerbs are tagged). A
 * morphology's file takes its row (`...PARKING_PRESETS.grid`); its forms run in the order listed,
 * kerb parking last. Shares of the ground in car parks (amenity=parking and garages), reference
 * by reference:
 *
 * | Morphology | References: area share, forms | Here |
 * | --- | --- | --- |
 * | medieval | Regensburg 0.8 % (surface 76 %, kerb 20 %), Siena 0.9 % (surface) | small lots on vacant plots; no kerb parking in the narrow streets and lanes |
 * | grid | Portland 6.5 % (surface 93 %, multistorey 7 %), Manhattan 0.2 % (multistorey), Philadelphia 0.2 % | shop lots, basements under flats, kerb parking on arterials and collectors |
 * | superblock | Sant Antoni 0.2 % (multistorey), Cheryomushki 3.1 % (surface, garages, multistorey), Poblenou 0.5 % (underground) | a few mapped basements and kerb parking on the through streets (TASK-557); none inside the superilla; the microdistrict's garage rows are its footprints |
 * | haussmann | Paris 8e 0.1 %, 17e 0 % (kerb parking tagged on 7-16 % of streets) | kerb parking everywhere, basements (public car parks under the avenues) |
 * | uk-terrace | Harehills 7.4 % (surface), Walthamstow 1.4 % (surface, garages; kerbs tagged on 24 %) | kerb parking on every street; lots and garages on vacant plots |
 * | uk-postwar | Thamesmead 2.3 % (surface, garages), Aylesbury 0.7 % (surface) | garage courts and lots on sites |
 * | sprawl | Plano 3.1 %, 2.5 % (surface: the strip malls; driveways are not mapped) | strip-mall lots, a driveway at every garage |
 * | gated | Punggol 4.4 %, Sengkang 4.5 % (multistorey only) | a multistorey car park a precinct, basements under condominiums |
 * | japanese | Suginami 0.5 %, Nishijin 5.7 % (surface: coin lots) | coin lots on vacant plots, one-car pads; no kerb parking |
 */
export const PARKING_PRESETS: Record<
  MorphologyId,
  { parking: ParkingForm[]; parkingRules: ParkingRules }
> = {
  medieval: {
    parking: ['surface-lot', 'coin', 'on-street'],
    parkingRules: {
      onStreet: { street: 'none', lane: 'none', alley: 'none' },
      sites: { 'surface-lot': 1, coin: 1 },
      vacant: 0.6,
    },
  },
  grid: {
    parking: ['surface-lot', 'multistorey', 'underground', 'on-street'],
    parkingRules: {
      onStreet: { arterial: 'parallel', collector: 'parallel' },
      sites: { 'surface-lot': 3, multistorey: 1 },
      vacant: 0.5,
      underground: 0.15,
      storeys: [4, 7],
    },
  },
  superblock: {
    // TASK-557: Barcelona parks under its blocks and at the kerb of the through streets; few of its
    // basements are mapped (Sant Antoni 0.2 %, Poblenou 0.5 % of the ground), so few are drawn.
    // The microdistrict's garages are its own footprints.
    parking: ['underground', 'on-street'],
    parkingRules: {
      onStreet: { local: 'none', street: 'none', lane: 'none', alley: 'none' },
      underground: 0.02,
    },
  },
  haussmann: {
    parking: ['underground', 'on-street'],
    parkingRules: {
      onStreet: {
        arterial: 'parallel',
        collector: 'parallel',
        local: 'parallel',
        street: 'parallel',
      },
      underground: 0.2,
    },
  },
  'uk-terrace': {
    parking: ['surface-lot', 'garage', 'on-street'],
    parkingRules: {
      onStreet: {
        local: 'parallel',
        street: 'parallel',
        'cul-de-sac': 'parallel',
        lane: 'none',
        alley: 'none',
      },
      sites: { 'surface-lot': 2, garage: 1 },
      vacant: 0.5,
    },
  },
  'uk-postwar': {
    parking: ['garage', 'surface-lot', 'on-street'],
    parkingRules: {
      onStreet: { lane: 'none', alley: 'none' },
      sites: { garage: 2, 'surface-lot': 1 },
      vacant: 0.6,
    },
  },
  sprawl: {
    parking: ['surface-lot', 'driveway', 'on-street'],
    parkingRules: {
      onStreet: { arterial: 'none' },
      driveways: 0.3,
      treeEvery: 10,
    },
  },
  gated: {
    parking: ['multistorey', 'underground', 'surface-lot', 'on-street'],
    parkingRules: {
      onStreet: { local: 'none', 'cul-de-sac': 'none', lane: 'none', alley: 'none' },
      sites: { multistorey: 4, 'surface-lot': 1 },
      vacant: 0.4,
      underground: 0.4,
      storeys: [5, 8],
    },
  },
  japanese: {
    parking: ['coin', 'driveway', 'on-street'],
    parkingRules: {
      onStreet: {
        arterial: 'none',
        collector: 'none',
        local: 'none',
        'cul-de-sac': 'none',
        street: 'none',
        lane: 'none',
        alley: 'none',
      },
      sites: { coin: 1 },
      vacant: 0.5,
      driveways: 0.4,
    },
  },
};
