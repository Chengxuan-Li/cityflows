import { expect, test } from 'vitest';
import { landCover, landCoverSinceV16 } from './land-cover';
import type { OsmTags } from './parse';

test.each<[OsmTags, string | undefined, 'green' | 'landuse' | undefined]>([
  [{ landuse: 'farmland' }, 'farmland', 'green'],
  [{ landuse: 'farmland', crop: 'winter_wheat;barley' }, 'farmland', 'green'],
  [{ landuse: 'farmland', crop: 'barley' }, 'farmland:cereal', 'green'],
  [{ landuse: 'farmland', crop: 'Maize' }, 'farmland:maize', 'green'],
  [{ landuse: 'farmland', produce: 'flowers' }, 'farmland:flowers', 'green'],
  [{ landuse: 'farmland', crop: 'rape' }, 'farmland:rapeseed', 'green'],
  [{ landuse: 'orchard', trees: 'apple_trees' }, 'orchard', 'green'],
  [{ landuse: 'orchard', orchard: 'meadow_orchard' }, 'orchard:meadow', 'green'],
  [{ landuse: 'meadow', meadow: 'meadow_orchard' }, 'orchard:meadow', 'green'],
  [{ landuse: 'meadow', meadow: 'agricultural' }, 'meadow', 'green'],
  [{ landuse: 'forest', leaf_type: 'needleleaved' }, 'forest:needleleaved', 'green'],
  [{ natural: 'wood', leaf_type: 'mixed' }, 'wood:mixed', 'green'],
  [{ natural: 'wood', leaf_type: 'leafless' }, 'wood', 'green'],
  [{ natural: 'wetland', wetland: 'reedbed' }, 'wetland:reedbed', 'green'],
  [{ natural: 'wetland', wetland: 'string_bog' }, 'wetland:bog', 'green'],
  [{ natural: 'wetland', wetland: 'tidalflat' }, 'mud', 'landuse'],
  [{ natural: 'wetland' }, 'wetland', 'green'],
  [{ natural: 'heath' }, 'heath', 'green'],
  [{ natural: 'moor' }, 'heath', 'green'],
  [{ natural: 'bare_rock' }, 'rock', 'landuse'],
  [{ natural: 'shingle' }, 'shingle', 'landuse'],
  // A fairway is often `landuse=grass` too; the golf part wins.
  [{ golf: 'fairway', landuse: 'grass' }, 'golf:fairway', 'green'],
  [{ golf: 'driving_range' }, 'golf:fairway', 'green'],
  [{ golf: 'bunker', natural: 'sand' }, 'golf:bunker', 'landuse'],
  [{ golf: 'hole' }, undefined, undefined],
  [{ leisure: 'golf_course' }, 'golf_course', 'green'],
  [{ leisure: 'dog_park' }, 'grass', 'green'],
  [{ amenity: 'grave_yard' }, 'cemetery', 'green'],
  [{ landuse: 'farmyard' }, 'farmyard', 'landuse'],
  [{ landuse: 'greenhouse_horticulture' }, 'greenhouse_horticulture', 'landuse'],
  // Built land use is not land cover: a park on it is.
  [{ landuse: 'residential' }, undefined, undefined],
  [{ landuse: 'residential', leisure: 'park' }, 'park', 'green'],
])('land cover of %o is %s', (tag, key, kind) => {
  const cover = landCover(tag);
  expect(cover?.key).toBe(key);
  expect(cover?.class).toBe(kind);
});

// Land cover fetched only since the query of version 16 makes no places and owns no parking, so a
// field's multipolygon cannot take a place's way as its member; what was fetched before still can.
test.each<[OsmTags, boolean]>([
  [{ landuse: 'farmland', type: 'multipolygon' }, true],
  [{ natural: 'heath' }, true],
  [{ natural: 'wetland', wetland: 'reedbed' }, true],
  [{ leisure: 'golf_course' }, true],
  [{ golf: 'hole' }, true],
  [{ amenity: 'grave_yard' }, true],
  [{ landuse: 'farmland', building: 'yes' }, false],
  [{ landuse: 'meadow' }, false],
  [{ natural: 'wood' }, false],
  [{ leisure: 'park' }, false],
  [{ leisure: 'nature_reserve' }, false],
  [{ landuse: 'industrial' }, false],
  [{ amenity: 'parking' }, false],
])('%o is land cover since version 16: %s', (tag, since) => {
  expect(landCoverSinceV16(tag)).toBe(since);
});
