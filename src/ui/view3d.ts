import type { Bounds } from '../render/camera';
import type { Scene3D } from '../render3d/scene';
import type { Editor } from '../editor';

/** TASK-547: the map's 3D view for the Building lab (src/ui/lab): its camera presets, and the view
 *  it keeps when it opens its town again. The map sets it while its 3D view is up, with the part
 *  of the map the panels leave visible. TASK-548: `drawn`, the editor of the session whose city
 *  the 3D view draws, set as its build ends. */
export const view3D: { scene: Scene3D | null; area: () => Bounds; drawn: Editor | null } = {
  scene: null,
  area: () => ({ minX: 0, minY: 0, maxX: 0, maxY: 0 }),
  drawn: null,
};
