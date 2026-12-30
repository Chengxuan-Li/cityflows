/** The countries and territories that drive on the left, ISO 3166-1. */
const left = new Set(
  (
    'AG AI AU BB BD BM BN BS BT BW CC CK CX CY DM FJ FK GB GD GG GY HK ID IE IM IN JE JM JP KE KI KN KY ' +
    'LC LK LS MO MS MT MU MV MW MY MZ NA NF NP NR NU NZ PG PK PN SB SC SG SH SR SZ TC TH TK TL TO TT TV ' +
    'TZ UG VC VG VI WS ZA ZM ZW'
  ).split(' '),
);
/** Whether a country (ISO 3166-1 alpha-2, upper case) drives on the left. Unknown, on the right. */
export const drivesLeft = (country: string | undefined) => !!country && left.has(country);
