/** The link from a town on the globe to its simulation in the app. A view has it by where it is, not
 * by the place's name: one that was reached by hand, or by a link that names nothing, has it too. */
import { awayKm } from './arrival';

/** The bundled cities that have the link, one line each: `city` is the app's id of it
 * (src/ui/real-places.ts), the position the middle of what is simulated. */
export const simulated = [
  { city: 'freiburg', name: 'Freiburg', lat: 47.9952, lon: 7.8459 },
] as const;

/** So near the middle a view is of that city, km. What is simulated is about 2 km across. */
const NEAR_KM = 3;

export const simulatedAt = (at: { lon: number; lat: number }) =>
  simulated.find((one) => awayKm(one, at) <= NEAR_KM);

/** The app's page lies beside this one, under whatever path the site stands. */
export const simulationLink = (city: string) => `./?city=${city}`;

/** Shows the line of the place card, or hides it. */
export function showSimulated(line: HTMLElement, at: { lon: number; lat: number }) {
  const found = simulatedAt(at);
  line.hidden = !found;
  if (!found) return;
  line.querySelector('span')!.textContent = found.name;
  line.querySelector('a')!.href = simulationLink(found.city);
}
