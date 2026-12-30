/** Reads a glTF file that a visitor dropped. It is anyone's file: its size is limited, and it may
 * name no other address, so that opening it asks nothing of any server. */
import { LoadingManager, type Object3D } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const MAX_MB = 100;

/** Whether an address inside a file is the file's own data. */
export const isOwnData = (url: string) => /^(data|blob):/i.test(url);

export async function readModel(file: Pick<File, 'name' | 'size' | 'arrayBuffer'>) {
  if (!/\.(glb|gltf)$/i.test(file.name))
    throw new Error('Only .glb and .gltf files can be shown here.');
  if (file.size > MAX_MB * 2 ** 20)
    throw new Error(`The file is too large: at most ${MAX_MB} MB can be shown here.`);
  let outside = false;
  const manager = new LoadingManager();
  manager.setURLModifier((url) => {
    if (isOwnData(url)) return url;
    outside = true;
    return 'data:,';
  });
  let scene: Object3D | undefined;
  let reason = '';
  try {
    ({ scene } = await new GLTFLoader(manager).parseAsync(await file.arrayBuffer(), ''));
  } catch (error) {
    reason = String(error);
  }
  if (outside)
    throw new Error('The file needs others beside it. Save it as one .glb with everything in it.');
  if (/DRACO|KTX2|Meshopt/i.test(reason))
    throw new Error('The file is compressed in a way that cannot be read here. Save it without.');
  if (!scene) throw new Error('The file is not a glTF file that can be read.');
  return scene;
}
