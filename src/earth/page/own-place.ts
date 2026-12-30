/** The place that the visitor chose here, kept for a reload of this tab: an address does not tell
 * one's own from one that someone sent (`Place.fromLink`). It counts for the very same address
 * only. */
import type { Address, Place } from './address';

const KEY = 'earth-own-place';

/** `hash` is the address as it stands now. */
export function keepOwn(hash: string, place: Place | undefined) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(place && !place.fromLink ? { hash, place } : {}));
  } catch {
    // Without a store a reload takes the place as a link's.
  }
}

/** The address as read from `hash`, with the visitor's own place where it is that. */
export function withOwn(hash: string, address: Address | undefined): Address | undefined {
  try {
    const kept = JSON.parse(sessionStorage.getItem(KEY) ?? '{}') as {
      hash?: string;
      place?: Place;
    };
    if (address?.place && kept.place && kept.hash === hash)
      return { ...address, place: kept.place };
  } catch {
    // As above.
  }
  return address;
}
