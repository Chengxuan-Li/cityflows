import { builders as airfield } from './airfield/build';
import { builders as decks } from './decks/build';
import { builders as ground } from './ground/build';
import { builders as groundRaster } from './ground/raster';
import { builders as labels } from './labels/build';
import { builders as landforms } from './landforms/build';
import { builders as power } from './power/build';
import { builders as monorail } from './monorail/build';
import { builders as plumes } from './plumes/build';
import { builders as waterworks } from './waterworks/build';
import { builders as roofs } from './roofs/build';
import { builders as street } from './street/build';
import { builders as structures } from './structures/build';
import { builders as terrain } from './terrain/build';
import { builders as transit } from './transit/build';
import { builders as turbines } from './turbines/build';
import { builders as vegetation } from './vegetation/build';
import { builders as water } from './water/build';
import type { LayerBuilder } from './types';

/** Tiled region, phase D: every layer's builder, for bench/tiles-build-layers.ts (node only: the
 * page imports `views.ts`, never this). */
export const layerBuilders: LayerBuilder[] = [
  ...ground,
  ...groundRaster,
  ...water,
  ...vegetation,
  ...street,
  ...transit,
  ...airfield,
  ...roofs,
  ...labels,
  ...decks,
  ...monorail,
  ...waterworks,
  ...plumes,
  ...terrain,
  ...power,
  ...structures,
  ...landforms,
  ...turbines,
];
