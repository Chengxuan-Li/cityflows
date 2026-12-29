import { aircraftTypes, type AircraftClass } from '../schema/aircraft';

/**
 * TASK-711: who flies an aircraft of the synthetic flight day, and where from or to. The schedules
 * (`flight-schedule.ts`) are synthetic and name no airline, flight or route, so each aircraft is
 * given a plausible identity, the same on every run: an airline that flies its type and serves the
 * airport (its share there roughly as in a real day), a flight number for its arrival and one for
 * its departure, the airport at the other end of each, and a registration of the airline's country
 * in the airline's own series. It is drawn from the airport, the aircraft's id and type alone, so
 * a replay that kept those (the A2 day files) is given the same identity as the sim gives.
 *
 * The tables are a small sample of real airlines and routes, not a timetable: an airline's flight
 * to a city it does not serve from this airport is possible, and numbers are not real flights'.
 *
 * TASK-719: a business jet flies for an operator of its registration's country where the table
 * knows some (`jetOperators`, its callsign the operator's), or else privately, under its
 * registration (ICAO: the callsign is the registration without its hyphen, which the label
 * writes: `describeAircraft`). Helicopters fly under their registrations. The registrations are
 * drawn as before, so the sim's and the A2 replay's stay the same.
 */

/** A registration's pattern: `?` takes the next of the aircraft's drawn letters, `#` a digit. */
type RegistrationPattern = string;

interface Airline {
  name: string;
  /** Its registrations: by aircraft type, by class, or `_` for the rest. */
  reg: Partial<Record<string, RegistrationPattern>> & { _: RegistrationPattern };
  /** The aircraft types it flies. */
  types: readonly string[];
  /** Where its flights come from and go to, by haul, at an airport that is not one of its own. */
  short: readonly string[];
  long?: readonly string[];
  /** A low-cost airline's callsigns are a number and two letters ("EZY47HN"). */
  letters?: boolean;
  /** Its flight numbers' range, where it is not the usual (a regional airline's 3000s). */
  numbers?: readonly [number, number];
}

const narrow = ['A20N', 'A21N', 'B738'];
const airbusNarrow = ['A20N', 'A21N'];

const airlines: Record<string, Airline> = {
  DLH: {
    name: 'Lufthansa',
    reg: {
      _: 'D-AI??',
      B748: 'D-ABY?',
      A388: 'D-AIM?',
      A359: 'D-AIX?',
      A333: 'D-AIK?',
      CRJ9: 'D-ACN?',
      E190: 'D-AEM?',
      B789: 'D-ABP?',
      BCS3: 'D-AJ??',
    },
    types: ['A388', 'B748', 'A359', 'A333', 'B789', 'A20N', 'A21N', 'CRJ9', 'E190', 'BCS3'],
    short: ['FRA', 'MUC'],
    long: ['FRA', 'MUC'],
  },
  CFG: {
    name: 'Condor',
    reg: { _: 'D-A???' },
    types: ['A20N', 'A21N', 'A333'],
    short: ['FRA', 'DUS', 'HAM', 'MUC'],
    long: ['FRA'],
  },
  DLA: {
    name: 'Air Dolomiti',
    reg: { _: 'I-AD??' },
    types: ['E190', 'E175'],
    short: ['VRN', 'FLR', 'BLQ', 'TRN', 'VCE'],
  },
  EWG: {
    name: 'Eurowings',
    reg: { _: 'D-A???' },
    types: narrow,
    short: ['DUS', 'CGN', 'HAM', 'STR', 'PMI'],
    letters: true,
  },
  BAW: {
    name: 'British Airways',
    reg: { _: 'G-????', A388: 'G-XLE?', B77W: 'G-STB?', A359: 'G-XWB?', B789: 'G-ZBK?' },
    types: ['A388', 'B77W', 'A359', 'B789', 'A20N', 'A21N'],
    short: ['LHR'],
    long: ['LHR'],
  },
  CFE: { name: 'BA CityFlyer', reg: { _: 'G-LC??' }, types: ['E190'], short: ['LCY'] },
  VIR: {
    name: 'Virgin Atlantic',
    reg: { _: 'G-V???' },
    types: ['A359', 'B789', 'A333'],
    short: ['LHR'],
    long: ['LHR'],
  },
  EZY: {
    name: 'easyJet',
    reg: { _: 'G-EZ??' },
    types: airbusNarrow,
    short: ['LGW', 'LTN', 'STN', 'BRS', 'MAN'],
    letters: true,
  },
  EZS: {
    name: 'easyJet Switzerland',
    reg: { _: 'HB-J??' },
    types: airbusNarrow,
    short: ['GVA', 'BSL'],
    letters: true,
  },
  RYR: {
    name: 'Ryanair',
    reg: { _: 'EI-???' },
    types: ['B738'],
    short: ['STN', 'DUB', 'BGY', 'CRL', 'BVA'],
    letters: true,
  },
  EIN: {
    name: 'Aer Lingus',
    reg: { _: 'EI-???' },
    types: ['A20N', 'A21N', 'A333', 'AT76'],
    short: ['DUB', 'ORK', 'SNN'],
    long: ['DUB'],
  },
  LOG: {
    name: 'Loganair',
    reg: { _: 'G-L???' },
    types: ['SF34', 'AT76', 'E190'],
    short: ['GLA', 'EDI', 'ABZ', 'IOM', 'DND'],
  },
  LGL: { name: 'Luxair', reg: { _: 'LX-L??' }, types: ['DH8D', 'B738'], short: ['LUX'] },
  KLM: {
    name: 'KLM',
    reg: { _: 'PH-B??', B77W: 'PH-BV?', B789: 'PH-BH?', A333: 'PH-AK?' },
    types: ['B77W', 'B789', 'A333', 'B738'],
    short: ['AMS'],
    long: ['AMS'],
  },
  KLC: { name: 'KLM Cityhopper', reg: { _: 'PH-EX?' }, types: ['E190', 'E175'], short: ['AMS'] },
  AFR: {
    name: 'Air France',
    reg: { _: 'F-H???', B77W: 'F-GSQ?', A359: 'F-HTY?', B789: 'F-HRB?', A388: 'F-HPJ?' },
    types: ['B77W', 'A359', 'B789', 'A20N', 'A21N', 'BCS3'],
    short: ['CDG', 'ORY'],
    long: ['CDG'],
  },
  SWR: {
    name: 'Swiss',
    reg: { _: 'HB-J??', BCS3: 'HB-JC?', B77W: 'HB-JN?', A333: 'HB-JH?', A359: 'HB-JQ?' },
    types: ['BCS3', 'A20N', 'A21N', 'A333', 'B77W', 'A359'],
    short: ['ZRH', 'GVA'],
    long: ['ZRH'],
  },
  EDW: {
    name: 'Edelweiss',
    reg: { _: 'HB-J??' },
    types: ['A20N', 'A333', 'A359'],
    short: ['ZRH'],
    long: ['ZRH'],
  },
  AUA: {
    name: 'Austrian',
    reg: { _: 'OE-L??' },
    types: ['A20N', 'A21N', 'B789', 'E190', 'DH8D'],
    short: ['VIE'],
    long: ['VIE'],
  },
  IBE: {
    name: 'Iberia',
    reg: { _: 'EC-???' },
    types: ['A20N', 'A21N', 'A359', 'A333'],
    short: ['MAD'],
    long: ['MAD'],
  },
  TAP: {
    name: 'TAP Air Portugal',
    reg: { _: 'CS-T??' },
    types: ['A20N', 'A21N', 'A333'],
    short: ['LIS', 'OPO'],
    long: ['LIS'],
  },
  SAS: {
    name: 'SAS',
    reg: { _: 'SE-R??' },
    types: ['A20N', 'A21N', 'A333', 'CRJ9'],
    short: ['CPH', 'ARN', 'OSL'],
    long: ['CPH'],
  },
  LOT: {
    name: 'LOT',
    reg: { _: 'SP-L??' },
    types: ['B738', 'E190', 'E175', 'B789'],
    short: ['WAW'],
    long: ['WAW'],
  },
  AEE: { name: 'Aegean', reg: { _: 'SX-N??' }, types: airbusNarrow, short: ['ATH', 'SKG'] },
  ITY: {
    name: 'ITA Airways',
    reg: { _: 'EI-I??' },
    types: ['A20N', 'E190', 'A359'],
    short: ['FCO', 'LIN'],
    long: ['FCO'],
  },
  THY: {
    name: 'Turkish Airlines',
    reg: { _: 'TC-L??', B77W: 'TC-JJ?', A333: 'TC-JN?', B789: 'TC-LL?' },
    types: ['B77W', 'A333', 'B789', 'A21N', 'B738'],
    short: ['IST', 'SAW'],
    long: ['IST'],
  },
  UAE: {
    name: 'Emirates',
    reg: { _: 'A6-E??' },
    types: ['A388', 'B77W'],
    short: ['DXB'],
    long: ['DXB'],
  },
  QTR: {
    name: 'Qatar Airways',
    reg: { _: 'A7-B??', A359: 'A7-AL?', A388: 'A7-AP?' },
    types: ['A359', 'B77W', 'B789', 'A388'],
    short: ['DOH'],
    long: ['DOH'],
  },
  ETD: {
    name: 'Etihad',
    reg: { _: 'A6-B??' },
    types: ['B789', 'B77W', 'A388'],
    short: ['AUH'],
    long: ['AUH'],
  },
  SIA: {
    name: 'Singapore Airlines',
    reg: { _: '9V-S??' },
    types: ['A359', 'A388', 'B77W'],
    short: ['SIN'],
    long: ['SIN'],
  },
  CPA: {
    name: 'Cathay Pacific',
    reg: { _: 'B-L??', B77W: 'B-KP?' },
    types: ['A359', 'B77W'],
    short: ['HKG'],
    long: ['HKG'],
  },
  CCA: {
    name: 'Air China',
    reg: { _: 'B-####' },
    types: ['B748', 'A359', 'B77W', 'A333'],
    short: ['PEK'],
    long: ['PEK'],
  },
  ANA: {
    name: 'All Nippon Airways',
    reg: { _: 'JA###A' },
    types: ['B789', 'B77W'],
    short: ['HND'],
    long: ['HND'],
  },
  JAL: {
    name: 'Japan Airlines',
    reg: { _: 'JA###J' },
    types: ['B789', 'A359'],
    short: ['HND', 'NRT'],
    long: ['HND', 'NRT'],
  },
  AIC: {
    name: 'Air India',
    reg: { _: 'VT-A??' },
    types: ['B77W', 'B789'],
    short: ['DEL'],
    long: ['DEL', 'BOM'],
  },
  UAL: {
    name: 'United',
    reg: { _: 'N###UA' },
    types: ['B789', 'B77W', 'B738'],
    short: ['EWR', 'ORD', 'IAD', 'DEN', 'SFO'],
    long: ['EWR', 'IAD', 'ORD', 'SFO', 'IAH'],
  },
  DAL: {
    name: 'Delta',
    reg: { _: 'N###DN', A333: 'N8##NW' },
    types: ['A359', 'A333', 'B738', 'A21N'],
    short: ['ATL', 'DTW', 'MSP', 'JFK', 'LGA', 'SLC'],
    long: ['ATL', 'JFK', 'DTW', 'MSP'],
  },
  AAL: {
    name: 'American',
    reg: { _: 'N###AN' },
    types: ['B789', 'B77W', 'B738', 'A21N'],
    short: ['DFW', 'CLT', 'PHL', 'MIA', 'ORD', 'DCA'],
    long: ['DFW', 'PHL', 'CLT', 'MIA'],
  },
  JBU: {
    name: 'JetBlue',
    reg: { _: 'N###JB' },
    types: ['A20N', 'A21N', 'E190'],
    short: ['JFK', 'FLL', 'MCO'],
    letters: false,
  },
  SWA: {
    name: 'Southwest',
    reg: { _: 'N8##?' },
    types: ['B738'],
    short: ['BWI', 'MDW', 'DEN', 'BNA', 'MCO'],
  },
  ASA: {
    name: 'Alaska',
    reg: { _: 'N###AK' },
    types: ['B738'],
    short: ['SEA', 'PDX', 'SFO', 'LAX', 'SAN'],
  },
  ACA: {
    name: 'Air Canada',
    reg: { _: 'C-F???' },
    types: ['B789', 'B77W', 'A333', 'BCS3', 'E175'],
    short: ['YYZ', 'YUL'],
    long: ['YYZ', 'YUL', 'YVR'],
  },
  POE: { name: 'Porter', reg: { _: 'C-G???' }, types: ['DH8D', 'E190'], short: ['YTZ', 'YOW'] },
  RPA: {
    name: 'Republic',
    reg: { _: 'N###YX' },
    types: ['E175'],
    short: ['LGA', 'DCA', 'PHL', 'ORD', 'EWR', 'IAD'],
    numbers: [3300, 4999],
  },
  EDV: {
    name: 'Endeavor',
    reg: { _: 'N###PQ' },
    types: ['CRJ9'],
    short: ['DTW', 'MSP', 'LGA', 'JFK', 'RDU'],
    numbers: [4800, 5499],
  },
  SKW: {
    name: 'SkyWest',
    reg: { _: 'N###SY' },
    types: ['E175', 'CRJ9'],
    short: ['ORD', 'DEN', 'SLC', 'DTW'],
    numbers: [5500, 6299],
  },
};

interface AirportProfile {
  /** The airlines based here: their departures are even numbers, and they fly routes of `routes`. */
  home: readonly string[];
  /** Each airline's share of the day's aircraft. */
  mix: Readonly<Record<string, number>>;
  /** A based airline's routes from here, by haul. */
  routes: Readonly<Record<string, { short: readonly string[]; long?: readonly string[] }>>;
  /** Where business jets come from and go to. */
  business: readonly string[];
  /** The country's registrations for business jets, a heavy one, and helicopters. */
  privateReg: {
    jet: RegistrationPattern;
    heavy: RegistrationPattern;
    helicopter: RegistrationPattern;
  };
}

/** A list of airports' IATA codes, written as one string. */
const codes = (list: string) => list.split(' ');
/** Airlines' shares, written as one string of codes and numbers ("DLH 52 CFG 8"). */
const shares = (list: string) => {
  const parts = list.split(' ');
  const out: Record<string, number> = {};
  for (let i = 0; i < parts.length; i += 2) out[parts[i]!] = Number(parts[i + 1]);
  return out;
};

const german = { jet: 'D-C???', heavy: 'D-A???', helicopter: 'D-H???' };
const british = { jet: 'G-????', heavy: 'G-????', helicopter: 'G-????' };
const swiss = { jet: 'HB-V??', heavy: 'HB-J??', helicopter: 'HB-Z??' };
const american = { jet: 'N###??', heavy: 'N###??', helicopter: 'N###??' };

const profiles: Record<string, AirportProfile> = {
  EDDF: {
    home: codes('DLH CFG'),
    mix: shares(
      'DLH 52 CFG 8 DLA 3 EWG 2 UAE 2 QTR 1.5 ETD 0.5 UAL 3 DAL 1.5 AAL 1 ACA 1.5 SIA 1 CCA 1 ANA 1 CPA 1 AIC 0.5 THY 2 AFR 1.5 KLM 1.5 BAW 2 IBE 1 AUA 1 SWR 1.5 LOT 1 SAS 1 TAP 1 AEE 1 ITY 0.5 LGL 0.5 LOG 0.3',
    ),
    routes: {
      DLH: {
        long: codes(
          'JFK EWR ORD IAD SFO LAX MIA BOS YYZ YUL GRU EZE MEX PEK PVG HND KIX ICN SIN BKK DEL BOM DXB JNB CPT NBO RUH',
        ),
        short: codes(
          'LHR CDG AMS BRU MAD BCN LIS FCO MXP VCE VIE ZRH GVA CPH ARN OSL HEL WAW PRG BUD ATH IST BER HAM MUC DUS LEJ DRS NUE BRE OTP SOF DUB MAN EDI NCE LYS BLQ NAP TLV',
        ),
      },
      CFG: {
        long: codes('JFK SEA MCO LAS PUJ CUN WDH MRU MLE BGI'),
        short: codes('PMI HRG SSH LPA TFS FUE ACE AYT DLM HER RHO KGS FAO MLA FNC CTA OLB'),
      },
    },
    business: codes('LBG GVA NCE FAB OLB IBZ MUC ZRH VIE LTN'),
    privateReg: german,
  },
  EGLL: {
    home: codes('BAW VIR'),
    mix: shares(
      'BAW 50 VIR 6 AAL 3 UAL 3 DAL 2 UAE 2 QTR 2 ETD 1 SIA 1 CPA 1 AIC 1 ACA 1.5 DLH 1.5 AFR 1.5 KLM 1.5 EIN 2 SWR 1 IBE 1.5 THY 1 SAS 0.5 JAL 0.5',
    ),
    routes: {
      BAW: {
        long: codes(
          'JFK BOS ORD IAD MIA LAX SFO SEA DFW YYZ YVR MEX GRU DXB DOH HKG SIN BKK DEL BOM HND JNB CPT NBO LOS',
        ),
        short: codes(
          'CDG AMS FRA MUC BRU MAD BCN LIS FCO MXP GVA ZRH CPH ARN OSL HEL DUB EDI GLA MAN ATH IST NCE VIE PRG BUD WAW TLV BER HAM',
        ),
      },
      VIR: {
        long: codes('JFK BOS LAX SFO MCO ATL SEA LAS IAD JNB LOS DEL BOM BGI'),
        short: [],
      },
    },
    business: codes('LBG GVA NCE TEB FAB ZRH DUB'),
    privateReg: british,
  },
  EGLC: {
    home: codes('CFE'),
    mix: shares('CFE 45 KLC 12 LGL 8 SWR 5 LOG 6 ITY 3 EIN 4 LOT 2'),
    routes: {
      CFE: {
        short: codes('AMS EDI GLA DUB FLR MAD BER ZRH GVA IBZ PMI NCE BCN'),
      },
    },
    business: codes('LBG GVA NCE ZRH DUB EDI'),
    privateReg: british,
  },
  LSZH: {
    home: codes('SWR EDW'),
    mix: shares(
      'SWR 55 EDW 6 EZS 2 DLH 3 BAW 2 AFR 1.5 KLM 1.5 AUA 1.5 UAE 1.5 QTR 1 UAL 1.5 SIA 1 THY 1.5 SAS 1 TAP 1 IBE 1 AEE 0.5 CPA 0.5 DAL 0.5 ACA 1 LOT 0.5',
    ),
    routes: {
      SWR: {
        long: codes('JFK EWR BOS ORD MIA LAX SFO IAD YUL GRU BKK SIN HKG NRT PVG BOM DEL DXB JNB'),
        short: codes(
          'LHR LCY CDG AMS FRA MUC BER HAM DUS VIE MAD BCN LIS FCO MXP VCE NAP ATH IST PRG BUD WAW CPH ARN OSL HEL DUB MAN EDI NCE PMI GVA',
        ),
      },
      EDW: {
        long: codes('PUJ CUN HAV MLE CPT LAS SEA TPA BOG'),
        short: codes('PMI HER RHO LPA TFS FAO MLA OLB AGP HRG'),
      },
    },
    business: codes('LBG NCE OLB FAB GVA MUC VIE LTN SIO'),
    privateReg: swiss,
  },
  KBOS: {
    home: codes('JBU DAL'),
    mix: shares(
      'JBU 25 DAL 12 AAL 10 UAL 8 SWA 4 ASA 3 RPA 6 EDV 3 SKW 2 ACA 2 POE 1 BAW 2 VIR 1 AFR 1 DLH 1 EIN 2 IBE 0.5 UAE 0.5 QTR 0.5 TAP 0.5 JAL 0.5 CPA 0.3 SWR 0.3',
    ),
    routes: {
      JBU: {
        short: codes(
          'JFK FLL MCO TPA RSW PBI DCA BWI RDU AUS DEN LAS PHX SFO LAX SEA SJU CUN PUJ MBJ NAS BDA LHR CDG AMS DUB',
        ),
      },
      DAL: {
        short: codes('ATL DTW MSP JFK LGA SLC SEA LAX'),
        long: codes('CDG AMS LHR FCO ATH EDI'),
      },
    },
    business: codes('TEB HPN PBI VNY ACK MVY ASE'),
    privateReg: american,
  },
};

/** An airport the tables do not know: the big international airlines, from and to their hubs. */
const genericProfile: AirportProfile = {
  home: [],
  mix: shares(
    'DLH 6 AFR 5 KLM 5 BAW 5 IBE 3 SWR 3 AUA 2 SAS 2 TAP 2 THY 4 UAE 4 QTR 3 SIA 2 UAL 4 DAL 4 AAL 4 ACA 2 EZY 4 RYR 4 EWG 2 KLC 2 CFE 1 DLA 1 LGL 1 LOG 1 RPA 1 EDV 1',
  ),
  routes: {},
  business: codes('LBG GVA NCE TEB FAB ZRH'),
  privateReg: american,
};

/** The registrations of a country for an airport: the first letter or two of its ICAO code. */
const privateByCountry: [string, AirportProfile['privateReg']][] = [
  ['ED', german],
  ['ET', german],
  ['EG', british],
  ['LS', swiss],
  ['K', american],
];

const profileOf = (icao: string | null | undefined): AirportProfile => {
  const known = icao ? profiles[icao] : undefined;
  if (known) return known;
  const country = privateByCountry.find(([p]) => icao?.startsWith(p))?.[1];
  return country ? { ...genericProfile, privateReg: country } : genericProfile;
};

/** An airline's home continent, by its registrations' country. */
const continentOfAirline = (a: Airline) =>
  /^(N|C-)/.test(a.reg._) ? 'NA' : /^(A6|A7|9V|B-|JA|VT)/.test(a.reg._) ? 'AS' : 'EU';
/** An airport's continent by its ICAO code's first letter, where the code says. */
const continentOfAirport = (icao: string | null | undefined) =>
  /^[KCP]/.test(icao ?? '') ? 'NA' : /^[EL]/.test(icao ?? '') ? 'EU' : null;

const classOf = new Map(aircraftTypes.map((t) => [t.id, t.class] as const));
const longHaul = (cls: AircraftClass | undefined) => cls === 'widebody' || cls === 'double_decker';

/** A seeded unsigned 32-bit hash of a string (FNV-1a, then mixed). */
function hash(text: string) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  return h >>> 0;
}

const pick = <T>(list: readonly T[], h: number) => list[h % list.length]!;

/** Business-jet operators by their registrations' prefix: ICAO code and name. A jet of a country
 * with none here, or one drawn the extra slot, flies privately under its registration. */
const jetOperators: [string, readonly (readonly [string, string])[]][] = [
  [
    'D-',
    [
      ['AHO', 'Air Hamburg'],
      ['DCS', 'DC Aviation'],
    ],
  ],
  [
    'N',
    [
      ['EJA', 'NetJets'],
      ['LXJ', 'Flexjet'],
    ],
  ],
];

/** Fills a registration pattern: `?` the drawn letters in turn, then more from `h`; `#` digits. */
export function fillRegistration(pattern: RegistrationPattern, letters: string, h: number) {
  let i = 0;
  let out = '';
  for (const c of pattern) {
    if (c === '?') {
      const drawn = letters[i];
      out +=
        drawn && /[A-Z]/.test(drawn) ? drawn : String.fromCharCode(65 + (hash(`${h}?${i}`) % 26));
      i++;
    } else if (c === '#') {
      // A US or Japanese number never begins with 0.
      const d = hash(`${h}#${out.length}`) % 10;
      out += /[A-Z-]$/.test(out) && d === 0 ? '1' : String(d);
    } else out += c;
  }
  return out;
}

export interface FlightLeg {
  /** The callsign ("DLH401", "AHO512"); null for a private flight, whose callsign is its
   * registration (ICAO: without its hyphen). */
  callsign: string | null;
  /** The airport at the other end (IATA), or null where none is known (a local flight). */
  airport: string | null;
}

export interface FlightIdentity {
  /** The airline's (or a business jet's operator's) ICAO code and name; null for a private
   * aircraft. */
  airline: string | null;
  airlineName: string | null;
  registration: string;
  arrival: FlightLeg;
  departure: FlightLeg;
}

/** Whether a registration is the bare letters the sim drew before TASK-711 ("ZZKT"). */
export const bareRegistration = (registration: string) => /^[A-Z]{4}$/.test(registration);

/** The identity of aircraft `id` of type `typeId` at the airport `icao`, with the letters the
 * sim drew for it (`letters`, used in its registration). */
export function flightIdentity(input: {
  icao: string | null | undefined;
  id: number;
  typeId: string;
  letters: string;
}): FlightIdentity {
  const { icao, id, typeId, letters } = input;
  const profile = profileOf(icao);
  const seed = `${icao ?? ''}|${id}|${typeId}`;
  const h = (salt: string) => hash(`${seed}|${salt}`);
  const cls = classOf.get(typeId);
  if (cls === 'private' || cls === 'helicopter' || cls === undefined) {
    const pattern =
      cls === 'helicopter'
        ? profile.privateReg.helicopter
        : typeId === 'GLF6'
          ? profile.privateReg.heavy
          : profile.privateReg.jet;
    const elsewhere = cls === 'private' ? pick(profile.business, h('to')) : null;
    const from = cls === 'private' ? pick(profile.business, h('from')) : null;
    const registration = fillRegistration(pattern, letters, h('reg'));
    const operators =
      cls === 'private' ? (jetOperators.find(([p]) => registration.startsWith(p))?.[1] ?? []) : [];
    const operator = operators[h('operator') % (operators.length + 1)] ?? null;
    const callsign = (salt: string) => (operator ? `${operator[0]}${100 + (h(salt) % 900)}` : null);
    return {
      airline: operator?.[0] ?? null,
      airlineName: operator?.[1] ?? null,
      registration,
      arrival: { callsign: callsign('arr'), airport: from },
      departure: { callsign: callsign('dep'), airport: elsewhere },
    };
  }
  // The airline: by its share here, among those that fly the type (a short-haul one only from
  // the airport's own continent); else any that flies it.
  const here = continentOfAirport(icao);
  const flies = (code: string) => {
    const a = airlines[code];
    if (!a?.types.includes(typeId)) return false;
    return longHaul(cls) || !here || continentOfAirline(a) === here;
  };
  let candidates = Object.entries(profile.mix).filter(([code]) => flies(code));
  if (!candidates.length)
    candidates = Object.entries(genericProfile.mix).filter(([code]) => flies(code));
  if (!candidates.length)
    candidates = Object.entries(airlines)
      .filter(([code]) => flies(code))
      .map(([code]) => [code, 1]);
  if (!candidates.length)
    candidates = Object.entries(airlines)
      .filter(([, a]) => a.types.includes(typeId))
      .map(([code]) => [code, 1]);
  const total = candidates.reduce((s, [, w]) => s + w, 0);
  let draw = (h('airline') / 2 ** 32) * total;
  let code = candidates[0]![0];
  for (const [c, w] of candidates) {
    code = c;
    draw -= w;
    if (draw < 0) break;
  }
  const airline = airlines[code]!;
  const long = longHaul(cls);
  const home = profile.home.includes(code);
  const routes = home ? profile.routes[code] : undefined;
  const list = (long ? (routes?.long ?? airline.long) : routes?.short) ?? airline.short;
  const ends = list?.length ? list : airline.short;
  // A long-haul aircraft flies there and back; a short-haul one of a based airline flies on.
  const from = pick(ends, h('from'));
  const to = long || !home ? from : pick(ends, h('to'));
  const number = (salt: string) => {
    const [lo, hi] = airline.numbers ?? (long ? [100, 998] : [900, 2998]);
    return lo + 2 * Math.floor((h(salt) % (hi - lo + 1)) / 2);
  };
  const callsign = (n: number, salt: string) =>
    airline.letters
      ? `${code}${1 + (h(salt) % 99)}${String.fromCharCode(65 + (h(`${salt}a`) % 26))}${String.fromCharCode(65 + (h(`${salt}b`) % 26))}`
      : `${code}${n}`;
  // A based airline's departures have even numbers and its arrivals odd; a visitor's the other way.
  const out = number(long ? 'flight' : 'out');
  const back = long || !home ? out : number('back');
  const pattern = airline.reg[typeId] ?? airline.reg[cls] ?? airline.reg._;
  return {
    airline: code,
    airlineName: airline.name,
    registration: fillRegistration(pattern, letters, h('reg')),
    arrival: { callsign: callsign(home ? back + 1 : back, 'arr'), airport: from },
    departure: { callsign: callsign(home ? out : out + 1, 'dep'), airport: to },
  };
}
