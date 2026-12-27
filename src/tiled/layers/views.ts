import { views as aircraft } from './aircraft/view';
import { views as airfield } from './airfield/view';
import { views as clumps } from './clumps/view';
import { views as decks } from './decks/view';
import { groundMode } from './ground/raster-format';
import { views as groundRaster } from './ground/raster-view';
import { views as ground } from './ground/view';
import { views as labels } from './labels/view';
import { views as landforms } from './landforms/view';
import { views as power } from './power/view';
import { views as monorail } from './monorail/view';
import { views as plumes } from './plumes/view';
import { views as waterworks } from './waterworks/view';
import { views as roofs } from './roofs/view';
import { views as street } from './street/view';
import { views as structures } from './structures/view';
import { views as trains } from './trains/view';
import { views as transit } from './transit/view';
import { views as turbines } from './turbines/view';
import { views as vegetation } from './vegetation/view';
import { views as water } from './water/view';
import type { LayerViewModule } from './types';

const { mode } = groundMode();

/** Tiled region, phase D: every layer's view, for the tiled 3D view. The raster ground's unless the
 * page asks for the mesh alone (`&ground=mesh`: raster-format.ts `groundMode`; view3d.ts then wants
 * the `ground` layer's tiles where the near tier shows, near the target, or where there is no
 * raster tile). */
export const layerViews: LayerViewModule[] = [
  ...ground,
  ...(mode === 'mesh' ? [] : groundRaster),
  ...water,
  ...vegetation,
  ...clumps,
  ...street,
  ...transit,
  ...airfield,
  ...trains,
  ...roofs,
  ...labels,
  ...decks,
  ...power,
  ...structures,
  ...landforms,
  ...turbines,
  ...monorail,
  ...waterworks,
  ...plumes,
  ...aircraft,
];
