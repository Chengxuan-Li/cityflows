import { createGeoReference, localToLonLat } from '../geo/projection';
import type { Vec2 } from '../geo/vec2';
import { geographicCountry } from '../importers/country';
import type { RailGraph } from '../network/rail';
import { trainTimetable } from '../network/trains';
import type { CityGeometry } from './types';

export type RailBrand = 'db' | 'vgf' | 'generic';
export const liveries = {
  db: { plate: 0x10265c, metal: 0x515e6b, accent: 0xe30620 },
  vgf: { plate: 0x005a60, metal: 0x17696d, accent: 0x70c4bc },
  generic: { plate: 0x587f77, metal: 0x46605a, accent: 0xeab856 },
};

/** The brand of what stands at `point` (the place's middle by default): a region's frame may
 * reach well past Frankfurt, to the trams of Mainz and Darmstadt. */
export function railBrand(
  source: Pick<CityGeometry, 'country' | 'geo'>,
  mode: 'rail' | 'metro' | 'tram',
  point?: Vec2,
): RailBrand {
  const { geo, country } = source;
  if ((country ?? geographicCountry(geo ?? null)) !== 'de') return 'generic';
  const at = geo && (point ? localToLonLat(createGeoReference(geo.origin), point) : geo.origin);
  // Frankfurt's urban network, including the northern branches to the Taunus.
  const frankfurt = at && at.lon >= 8.45 && at.lon <= 8.83 && at.lat >= 50.01 && at.lat <= 50.26;
  if (mode !== 'rail' && frankfurt) return 'vgf';
  return mode === 'tram' ? 'generic' : 'db';
}

export function platformServices(rail: RailGraph) {
  const tracks = new Map(rail.tracks.map((t) => [t.id, t.kind]));
  const calls = new Map(
    rail.platforms.map((p) => {
      const kinds = p.tracks.map((id) => tracks.get(id));
      return [
        p.id,
        {
          metro:
            kinds.includes('subway') || (kinds.includes('light_rail') && !kinds.includes('rail')),
          tram: kinds.includes('tram'),
          sbahn: false,
          mainline: false,
        },
      ];
    }),
  );
  for (const route of trainTimetable(rail).routes)
    for (const stop of route.stops) {
      const s = calls.get(stop.platform);
      // The synthetic timetable calls all stopping trains S-Bahn, even on metro tracks.
      if (s && !(s.metro && route.kind === 'sbahn')) s[route.kind] = true;
    }
  for (const stop of rail.tramStops ?? [])
    if (stop.platform?.kind === 'mapped') {
      const s = calls.get(stop.platform.platform);
      if (s) s.tram = true;
    }
  return calls;
}
