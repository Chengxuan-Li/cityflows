import { pointInPolygon } from '../../geo/polyline';
import type { Vec2 } from '../../geo/vec2';
import type { Diagnostic } from '../../network';
import type { ContextFeature } from '../../schema';
import type { LandCover } from './land-cover';
import type { OsmTags } from './parse';
import { polygonCenter } from './places';

/**
 * Ground solar (query version 17, docs/architecture.md's land cover): a solar park
 * (`power=plant` + `plant:source=solar`) is the land cover `solar`, or `solar:floating` on a lake;
 * a mapped array of panels (`power=generator` + `generator:source=solar`) not on a roof is
 * `solar:array`. Roof panels, carports and generator nodes stay out: the roofs draw their own.
 */

const listed = (value: string | undefined, wanted: string) =>
  (value ?? '').split(';').some((v) => v.trim() === wanted);

/** Whether a solar element sits on a roof or over a car park: `location=roof`, `rooftop`,
 * `roof;...`, `overhead`, `generator:place=roof`, a building tag, or a car park's (`amenity=parking`
 * or any `parking=*`), which keeps it the car park it is. */
export const onRoof = (tag: OsmTags) =>
  /roof|overhead/.test(tag.location ?? '') ||
  tag['generator:place'] === 'roof' ||
  (!!tag.building && tag.building !== 'no') ||
  tag.amenity === 'parking' ||
  !!tag.parking;

/** The land cover of a ground solar element, or none. A park tagged `landuse=industrial` (or
 * meadow, grass) is a solar park all the same. */
export function solarCover(tag: OsmTags): LandCover | undefined {
  if (onRoof(tag)) return;
  if (tag.power === 'plant' && listed(tag['plant:source'], 'solar'))
    return { class: 'landuse', key: tag.floating === 'yes' ? 'solar:floating' : 'solar' };
  if (tag.power === 'generator' && listed(tag['generator:source'], 'solar'))
    return { class: 'landuse', key: 'solar:array' };
}

type Area = Extract<ContextFeature, { kind: 'area' }>;

const ringArea = (ring: readonly Vec2[]) => {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i]!,
      q = ring[(i + 1) % ring.length]!;
    sum += p.x * q.y - q.x * p.y;
  }
  return Math.abs(sum / 2);
};
const areaOf = (rings: readonly Vec2[][]) =>
  ringArea(rings[0]!) - rings.slice(1).reduce((sum, hole) => sum + ringArea(hole), 0);
const inside = (p: Vec2, rings: readonly Vec2[][]) =>
  pointInPolygon(p, rings[0]!) && !rings.slice(1).some((hole) => pointInPolygon(p, hole));

/**
 * After the context's areas are read: an array centred in a building outline or over a car park is
 * a roof or carport array mapped without its tags, and a park lying within a building (its centre
 * and the points halfway from it to each corner) a roof plant: each is left out, with one info
 * diagnostic. Each park then takes the arrays centred in it: where they cover at least a tenth of
 * it they are its panels, and the park becomes `solar:grounds` (its fenced meadow); else they go
 * and the park's own rows cover it (a landfill park with a few blocks mapped is filled). A
 * floating park always keeps its own pattern. `inParking` holds the car parks the context leaves
 * to the lots importer. Changes `features` in place.
 */
export function settleSolar(
  features: ContextFeature[],
  inBuilding: (p: Vec2) => boolean,
  diagnostics: Diagnostic[],
  inParking: (p: Vec2) => boolean = () => false,
) {
  const drop = new Set<ContextFeature>();
  const arrays: { feature: Area; centre: Vec2; area: number }[] = [];
  const parkings = features.filter((f): f is Area => f.kind === 'area' && f.class === 'parking');
  const overParking = (p: Vec2) => inParking(p) || parkings.some((f) => inside(p, f.rings));
  let roofs = 0;
  for (const f of features) {
    if (f.kind !== 'area' || f.class !== 'landuse' || !f.sub?.startsWith('solar')) continue;
    const centre = polygonCenter(f.rings[0]!);
    if (!centre) continue;
    const covered =
      f.sub === 'solar:array'
        ? inBuilding(centre) || overParking(centre)
        : inBuilding(centre) &&
          f.rings[0]!.every((p) =>
            inBuilding({ x: (centre.x + p.x) / 2, y: (centre.y + p.y) / 2 }),
          );
    if (covered) {
      drop.add(f);
      roofs++;
    } else if (f.sub === 'solar:array') arrays.push({ feature: f, centre, area: areaOf(f.rings) });
  }
  if (roofs)
    diagnostics.push({
      severity: 'info',
      code: 'osm_solar_roof',
      refs: [],
      message: `Left out ${roofs} solar ${roofs === 1 ? 'area' : 'areas'} on building roofs or over car parks`,
    });
  const taken = new Set<(typeof arrays)[number]>();
  for (const park of features) {
    if (park.kind !== 'area' || (park.sub !== 'solar' && park.sub !== 'solar:floating')) continue;
    if (drop.has(park)) continue;
    let x0 = Infinity,
      y0 = Infinity,
      x1 = -Infinity,
      y1 = -Infinity;
    for (const p of park.rings[0]!) {
      x0 = Math.min(x0, p.x);
      y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x);
      y1 = Math.max(y1, p.y);
    }
    const mine = arrays.filter(
      (a) =>
        !taken.has(a) &&
        a.centre.x >= x0 &&
        a.centre.x <= x1 &&
        a.centre.y >= y0 &&
        a.centre.y <= y1 &&
        inside(a.centre, park.rings),
    );
    if (!mine.length) continue;
    for (const a of mine) taken.add(a);
    const covered = mine.reduce((sum, a) => sum + a.area, 0);
    if (park.sub === 'solar' && covered >= 0.1 * areaOf(park.rings)) park.sub = 'solar:grounds';
    else for (const a of mine) drop.add(a.feature);
  }
  if (!drop.size) return;
  let kept = 0;
  for (const f of features) if (!drop.has(f)) features[kept++] = f;
  features.length = kept;
}
