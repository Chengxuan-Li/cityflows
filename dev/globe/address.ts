// Prototype (not for main): the numbers that the page's address gives.

/** A number of the address, held between a least and a most; `fallback` where there is none. `whole`: rounded
 * to a whole one. */
export function numberOf(
  params: URLSearchParams,
  name: string,
  fallback: number,
  [least, most]: readonly [number, number],
  whole = false,
) {
  const text = params.get(name)?.trim();
  const given = text ? Number(text) : NaN;
  if (Number.isNaN(given)) return fallback;
  const held = Math.min(most, Math.max(least, given));
  return whole ? Math.round(held) : held;
}
