import type { Vec2 } from '../geo/vec2';
import type { ContextFeature, Node } from '../schema';
import { buildCity } from './build-city';

/** Every land cover kind (src/render/land-cover.ts), in the sampler's order: a row of eight a
 * street. land-cover.test.ts keeps it equal to the renderer's table. */
export const landCoverSamplerKeys = [
  ...['park', 'garden', 'grass', 'village_green', 'recreation_ground', 'pitch', 'playground'],
  ...['flowerbed', 'greenfield', 'animal_keeping', 'meadow', 'grassland', 'farmland'],
  ...['farmland:cereal', 'farmland:maize', 'farmland:rapeseed', 'farmland:vegetables'],
  ...['farmland:grass', 'farmland:flowers', 'farmland:ploughed', 'farmland:young', 'orchard'],
  ...['orchard:meadow', 'vineyard', 'plant_nursery', 'allotments', 'cemetery', 'forest'],
  ...['forest:broadleaved', 'forest:needleleaved', 'forest:mixed', 'scrub', 'heath', 'wetland'],
  ...['wetland:marsh', 'wetland:reedbed', 'wetland:swamp', 'wetland:bog', 'wetland:wet_meadow'],
  ...['golf_course', 'golf:rough', 'golf:fairway', 'golf:tee', 'golf:green', 'golf:bunker'],
  ...['farmyard', 'greenhouse_horticulture', 'brownfield', 'quarry', 'landfill', 'beach', 'sand'],
  ...[
    'shingle',
    'dune',
    'mud',
    'rock',
    'allotments:plot',
    'allotments:bed',
    'allotments:path',
    'allotments:terrace',
    'allotments:bed:potatoes',
    'allotments:bed:beans',
    'allotments:flowers',
  ],
  ...['solar', 'solar:array', 'solar:grounds', 'solar:floating'],
];
/** Bare and hard kinds are land use; the rest green (src/importers/osm/land-cover.ts). */
const bare = new Set([
  'golf:bunker',
  'farmyard',
  'greenhouse_horticulture',
  'brownfield',
  'quarry',
  'landfill',
  'beach',
  'sand',
  'shingle',
  'dune',
  'mud',
  'rock',
  'solar',
  'solar:array',
  'solar:grounds',
  'solar:floating',
]);

export const samplerColumns = 8;
/** Cell pitch and patch size, metres: each patch a 60 by 40 m rectangle turned 37° more than the
 * one before, so rows and furrows show they follow the long axis. */
const pitchM = 80;

/** The centre of the patch of the `i`th kind. */
export const samplerCentre = (i: number): Vec2 => ({
  x: (i % samplerColumns) * pitchM + pitchM / 2,
  y: Math.floor(i / samplerColumns) * pitchM + pitchM / 2,
});

/** A patch of every land cover kind in a grid, streets between the rows, a hedge and a tree row
 * along the last street: the land cover sampler (docs/findings/2026-12-12-land-cover). */
export function landCoverSampler(seed = 1) {
  const { city, node, road, place } = buildCity('Land cover sampler', seed);
  const rows = Math.ceil(landCoverSamplerKeys.length / samplerColumns);
  const width = samplerColumns * pitchM;
  // A ladder of streets: one above each row and one below the last, joined at both ends.
  const west: Node[] = [],
    east: Node[] = [];
  for (let row = 0; row <= rows; row++) {
    west.push(node(-6, row * pitchM - 2));
    east.push(node(width + 6, row * pitchM - 2));
  }
  const streets = west.map((w, row) => road(w, east[row]!));
  for (let row = 0; row < rows; row++) {
    road(west[row]!, west[row + 1]!);
    road(east[row + 1]!, east[row]!);
  }
  place('Homes', 'residential', { x: -20, y: 10 }, [{ road: streets[0]!, direction: 'out' }]);
  place('Work', 'work', { x: width + 20, y: rows * pitchM }, [
    { road: streets[rows]!, direction: 'in', positionM: 40 },
  ]);
  const features: ContextFeature[] = landCoverSamplerKeys.map((sub, i) => {
    const c = samplerCentre(i);
    const angle = ((i * 37) % 180) * (Math.PI / 180);
    const u = { x: Math.cos(angle), y: Math.sin(angle) },
      v = { x: -u.y, y: u.x };
    const corner = (a: number, b: number) => ({
      x: Math.round((c.x + u.x * a + v.x * b) * 10) / 10,
      y: Math.round((c.y + u.y * a + v.y * b) * 10) / 10,
    });
    const ring = [corner(-30, -20), corner(30, -20), corner(30, 20), corner(-30, 20)];
    return {
      kind: 'area',
      class: bare.has(sub) ? 'landuse' : 'green',
      sub,
      rings: [[...ring, ring[0]!]],
    };
  });
  const y = rows * pitchM + 6;
  features.push(
    {
      kind: 'line',
      class: 'tree_row',
      sub: 'hedge',
      line: [
        { x: 0, y },
        { x: width / 2 - 10, y },
      ],
    },
    {
      kind: 'line',
      class: 'tree_row',
      line: [
        { x: width / 2 + 10, y },
        { x: width, y },
      ],
    },
  );
  city.context = { features };
  return city;
}
