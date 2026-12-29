import { expect, test } from 'vitest';
import { flightIdentity } from '../../src/demand/flight-identity';
import { describeAircraft, plainLabel } from '../../src/render/vehicle-describe';

// TASK-719: every flight has a callsign; an aircraft on no flight shows its registration alone and
// says so.

const airports = ['EDDF', 'EGLL', 'EGLC', 'LSZH', 'KBOS'];

test('T719 a business jet flies for an operator or under its registration, as drawn before', () => {
  for (const icao of airports) {
    const jets = Array.from({ length: 60 }, (_, i) =>
      flightIdentity({ icao, id: i + 1, typeId: i % 2 ? 'GLF6' : 'C25C', letters: 'ABCD' }),
    );
    for (const f of jets) {
      // An operator's flights have its callsigns; a private one none (its registration).
      if (f.airline) {
        expect(f.arrival.callsign).toMatch(new RegExp(`^${f.airline}[0-9]{3}$`));
        expect(f.departure.callsign).toMatch(new RegExp(`^${f.airline}[0-9]{3}$`));
      } else expect([f.arrival.callsign, f.departure.callsign]).toEqual([null, null]);
      expect(f.departure.airport).toMatch(/^[A-Z]{3}$/);
    }
    // Germany's and the United States' jets: some for each operator, some privately.
    if (icao === 'EDDF' || icao === 'KBOS') {
      const by = new Set(jets.map((f) => f.airline));
      expect(by.size).toBe(3);
    }
  }
  // The registration is the one drawn before TASK-719 (the sim's and the A2 replay's).
  expect(
    flightIdentity({ icao: 'EDDF', id: 28, typeId: 'GLF6', letters: 'ODQX' }).registration,
  ).toBe('D-AODQ');
});

test('T719 every flight has a callsign in its label; no flight says so', () => {
  for (const icao of airports)
    for (let id = 1; id <= 40; id++)
      for (const typeId of ['A20N', 'B77W', 'GLF6', 'C25C', 'EC45'])
        for (const movement of ['arrival', 'departure'] as const) {
          const words = describeAircraft(
            { id, typeId, registration: 'ABCD', state: 'taxi', movement },
            { icao },
          );
          // The callsign leads and the registration follows it (a US registration flown
          // privately is the callsign itself).
          if (!/^N\d/.test(words.text)) expect(words.aside).toBeTruthy();
          expect(words.text).not.toBe(words.aside);
          expect(words.text).not.toContain('-');
          expect(words.detail).not.toMatch(/no flight/);
        }
  // A private jet's callsign is its registration without the hyphen.
  const privately = Array.from({ length: 30 }, (_, i) =>
    describeAircraft(
      { id: i + 1, typeId: 'GLF6', registration: 'ABCD', state: 'parked', movement: 'departure' },
      { icao: 'EGLL' },
    ),
  );
  for (const w of privately) expect(w.text).toBe(w.aside!.replace('-', ''));
  // A tow: the registration alone, on no flight.
  const tow = describeAircraft(
    { id: 7, typeId: 'A21N', registration: 'EMXB', state: 'tow' },
    { icao: 'EDDF' },
  );
  expect(tow.aside).toBeNull();
  expect(plainLabel(tow)).toMatch(/^D-A[A-Z]{3} \/ Under tow · no flight$/);
});
