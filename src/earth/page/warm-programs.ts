/** Has the map's shaders for its flat form ready before the globe turns into it, and those of the
 * globe before the way out. Maplibre compiles them all in the one frame in which that happens, at
 * zoom 12, and the picture stops. So whatever it compiles for one form is compiled for the other
 * too, one at a time and when the page has nothing to do. This reads what maplibre keeps to itself: where that is not as expected, nothing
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
  style?: {
    projection?: { _mercatorProjection?: Projection; _verticalPerspectiveProjection?: Projection };
  };
}

/** What the globe alone draws with: the flat map never asks for it. */
const OF_THE_GLOBE = ['depth', 'atmosphere'];

const idle = (then: () => void, timeout?: number) =>
  'requestIdleCallback' in window
    ? requestIdleCallback(then, timeout ? { timeout } : {})
    : setTimeout(then, 60);

/** Gives how many were compiled ahead. */
export function warmPrograms(map: GlMap): () => number {
  const { painter, style } = map as unknown as Inside;
  const cache = painter?.programCache;
  const { _mercatorProjection, _verticalPerspectiveProjection } = style?.projection ?? {};
  const forms = [_mercatorProjection, _verticalPerspectiveProjection].flatMap((form) =>
    form?.shaderVariantName
      ? [
          {
            name: form.shaderVariantName,
            define: form.shaderDefine,
            prelude: form.shaderPreludeCode,
          },
        ]
      : [],
  );
  let made = 0;
  const [flat, globe] = forms;
  if (typeof cache?.getProgram !== 'function' || !flat || !globe) return () => made;
  const usual = cache.getProgram.bind(cache);
  const known = new Set<string>();
  const waiting: Variant[] = [];
  // The flat map's come before the visitor is there. The globe's have time, and each stops the
  // picture for a moment: they are made while it stands still.
  const soon = () => idle(next, waiting[0]?.projectionShaderVariant === flat ? 4000 : undefined);
  const next = () => {
    if (waiting[0]?.projectionShaderVariant === globe && map.isMoving())
      return void map.once('moveend', soon);
    const one = waiting.shift();
    if (!one) return;
    try {
      usual(one);
      made++;
    } catch {
      // The map will say so itself if it needs this one.
      waiting.length = 0;
    }
    if (waiting.length) soon();
  };
  const keyOf = ({ name, programConfiguration, defines }: Variant, form: { name: string }) =>
    [form.name, name, programConfiguration?.cacheKey, ...(defines ?? [])].join('/');
  const want = (one: Variant, form: typeof flat) => {
    const key = keyOf(one, form);
    if (known.has(key)) return;
    known.add(key);
    waiting.push({ ...one, projectionShaderVariant: form });
    if (waiting.length === 1) soon();
  };
  // It is asked for with every draw: what was seen once is passed on at once.
  const seen = new Set<unknown>();
  cache.getProgram = (asked) => {
    const program = usual(asked);
    if (seen.has(program)) return program;
    seen.add(program);
    const form = asked.projectionShaderVariant;
    if (form && (form.name === flat.name || form.name === globe.name)) {
      known.add(keyOf(asked, form));
      if (form.name === globe.name) want(asked, flat);
      else {
        for (const name of OF_THE_GLOBE)
          want({ ...asked, name, programConfiguration: undefined, defines: [] }, globe);
        want(asked, globe);
      }
    }
    return program;
  };
  return () => made;
}
