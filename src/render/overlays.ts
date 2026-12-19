/**
 * Plan v2, step 7 (owner, 2026-12-19): the 3D view's data overlays, under Show > Overlays, all off
 * by default. Road speeds and building use colour the white model (the 3D view draws in it while
 * one of them, or the parking overlay, is on); bus lines and the airport's refs go over any style.
 * This module holds what the overlays show and their legends; src/render3d/overlays.ts draws them.
 */

export const overlayLayers = [
  'lineOverlay',
  'speedOverlay',
  'parkingOverlay',
  'useOverlay',
  'airportOverlay',
] as const;
export type OverlayLayer = (typeof overlayLayers)[number];

/** The overlays that colour the model: the 3D view draws the white model while one is on. */
export const modelOverlays: readonly OverlayLayer[] = [
  'speedOverlay',
  'parkingOverlay',
  'useOverlay',
];

/** Road speeds against the limit: free flow, slowed, stopped. */
export const speedStops = [
  { ratio: 0.2, colour: 0xff2d3c, label: 'Under 20% of the limit' },
  { ratio: 0.55, colour: 0xffb100, label: 'About half' },
  { ratio: 0.9, colour: 0x00c46a, label: 'At the limit' },
] as const;

const mix = (a: number, b: number, t: number) => {
  let colour = 0;
  for (const shift of [16, 8, 0]) {
    const x = (a >> shift) & 255,
      y = (b >> shift) & 255;
    colour |= Math.round(x + (y - x) * t) << shift;
  }
  return colour;
};

/** A road's colour for its mean speed over its limit; null with no traffic to say (NaN). */
export function speedColour(ratio: number): number | null {
  if (!Number.isFinite(ratio)) return null;
  const stops = speedStops;
  if (ratio <= stops[0].ratio) return stops[0].colour;
  for (let i = 1; i < stops.length; i++)
    if (ratio <= stops[i]!.ratio) {
      const a = stops[i - 1]!,
        b = stops[i]!;
      return mix(a.colour, b.colour, (ratio - a.ratio) / (b.ratio - a.ratio));
    }
  return stops.at(-1)!.colour;
}

/** Building use, from the OSM `building` value: the groups the overlay colours, in legend order. */
export const buildingUses = [
  { use: 'residential', colour: 0xffb300, label: 'Residential' },
  { use: 'retail', colour: 0xff3d5e, label: 'Retail' },
  { use: 'office', colour: 0x2f7dff, label: 'Office and commercial' },
  { use: 'industrial', colour: 0x9b5cff, label: 'Industrial' },
  { use: 'civic', colour: 0x00c9b1, label: 'Civic and transport' },
  { use: 'religious', colour: 0xff6fcf, label: 'Religious' },
  { use: 'education', colour: 0x4fd43a, label: 'Education' },
  { use: 'other', colour: 0xc9cbcf, label: 'Other or untagged' },
] as const;
export type BuildingUse = (typeof buildingUses)[number]['use'];

const usesBySub: Record<string, BuildingUse> = {};
const group = (use: BuildingUse, subs: string) => {
  for (const sub of subs.split(' ')) usesBySub[sub] = use;
};
group(
  'residential',
  'house residential apartments detached semidetached_house terrace bungalow dormitory farm cabin houseboat static_caravan villa',
);
group('retail', 'retail supermarket kiosk shop mall department_store');
group('office', 'office commercial bank hotel');
group('industrial', 'industrial warehouse manufacture factory hangar storage_tank service depot');
group(
  'civic',
  'civic public government hospital train_station transportation fire_station townhall museum library courthouse police',
);
group('religious', 'church cathedral chapel mosque synagogue temple religious monastery shrine');
group('education', 'school university college kindergarten');

export function buildingUse(sub: string | undefined): BuildingUse {
  return (sub && usesBySub[sub]) || 'other';
}
export const colourOfUse = (use: BuildingUse) => buildingUses.find((u) => u.use === use)!.colour;

export const hex = (colour: number) => `#${colour.toString(16).padStart(6, '0')}`;
