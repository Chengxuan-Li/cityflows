/** Has the map's shaders for its flat form ready before the globe turns into it. Maplibre compiles
 * them all in the one frame in which that happens, at zoom 12, and the picture stops. So whatever
 * it compiles for the globe is compiled for the flat map too, one at a time and when the page has
 * nothing to do. This reads what maplibre keeps to itself: where that is not as expected, nothing
 * is done, and the map compiles as it always did. */
import type { Map as GlMap } from 'maplibre-gl';

interface Projection {
  shaderVariantName: string;
  shaderDefine: string;
  shaderPreludeCode: unknown;
}
interface Variant {
  name: string;
  programConfiguration?: { cacheKey: string } | null;
  projectionShaderVariant?: { name: string; define: string; prelude: unknown };
  showOverdrawInspector: boolean;
  useTerrain: boolean;
  defines: string[];
}
interface Inside {
  painter?: { programCache?: { getProgram(variant: Variant): unknown } };
  style?: { projection?: { _mercatorProjection?: Projection } };
}

const idle = (then: () => void) =>
  'requestIdleCallback' in window
    ? requestIdleCallback(then, { timeout: 4000 })
    : setTimeout(then, 60);

/** Gives how many were compiled ahead. */
export function warmPrograms(map: GlMap): () => number {
  const { painter, style } = map as unknown as Inside;
  const cache = painter?.programCache;
  const flat = style?.projection?._mercatorProjection;
  let made = 0;
  if (typeof cache?.getProgram !== 'function' || !flat?.shaderVariantName) return () => made;
  const variant = {
    name: flat.shaderVariantName,
    define: flat.shaderDefine,
    prelude: flat.shaderPreludeCode,
  };
  const usual = cache.getProgram.bind(cache);
  const known = new Set<string>();
  const waiting: Variant[] = [];
  const next = () => {
    const one = waiting.shift();
    if (!one) return;
    try {
      usual({ ...one, projectionShaderVariant: variant });
      made++;
    } catch {
      // The map will say so itself if it needs this one.
      waiting.length = 0;
    }
    if (waiting.length) idle(next);
  };
  cache.getProgram = (asked) => {
    const { name, programConfiguration, defines, projectionShaderVariant } = asked;
    if (projectionShaderVariant && projectionShaderVariant.name !== variant.name) {
      const key = [name, programConfiguration?.cacheKey, ...(defines ?? [])].join('/');
      if (!known.has(key)) {
        known.add(key);
        waiting.push({ ...asked });
        if (waiting.length === 1) idle(next);
      }
    }
    return usual(asked);
  };
  return () => made;
}
