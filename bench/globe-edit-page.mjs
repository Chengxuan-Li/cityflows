// Prototype (not for main): makes an edit in a page of the globe prototype, for the benches that measure
// one (globe-edits.mjs, globe-freeze.mjs). It runs in the page, so it uses nothing from out here.

/** Makes edits one after the other, `pauseMs` apart. Each is one of
 *   { patches: [{ at: [x, y] | ref and anchor, set }] }   at: a place on the screen, 0 to 1
 *   { rules: { 'height.default': 20 } }                   of the world sheet
 *   { region: { sheet, halfM, offsetM } }                 a square, `offsetM` east of the camera's place
 * Gives them with the buildings that were found, so that another page can make the very same, and what the
 * page's main thread was held up for by each. */
export async function makeEdits([edits, pauseMs]) {
  const { globe } = window;
  const { tiles, view } = globe;
  const WORLD = 4096 * 2 ** 14;
  const lonLatOf = (ux, uy) => [
    (ux / WORLD) * 360 - 180,
    (Math.atan(Math.sinh(Math.PI * (1 - (2 * uy) / WORLD))) * 180) / Math.PI,
  ];
  const { patchSet, readPatchFile } = await import('/dev/globe/patches.ts');
  const find = (patch) => {
    if (patch.ref) return patch;
    const { left, top, width, height } = document.querySelector('#view').getBoundingClientRect();
    const [x, y] = patch.at;
    const ray = view.ray(left + x * width, top + y * height);
    const found = tiles.pick(ray.origin, ray.direction);
    if (!found) throw new Error(`no building at ${patch.at}`);
    return {
      ref: found.ref.replace(/#\d+$/, ''),
      anchor: lonLatOf(...tiles.toUnit(found.at.x, found.at.z)),
      set: patch.set,
    };
  };
  const made = edits.map((edit) =>
    edit.patches ? { ...edit, patches: edit.patches.map(find) } : edit,
  );
  const syncMs = [];
  for (const [i, { patches, rules, region }] of made.entries()) {
    if (i) await new Promise((done) => setTimeout(done, pauseMs));
    const start = performance.now();
    if (patches) {
      const header = { id: 'bench', licence: 'CC0-1.0', credit: 'a bench', source: 'a bench' };
      const file = { header: { ...header, date: '2026-12-28' }, patches };
      const set = patchSet([readPatchFile(JSON.stringify(file))]);
      // As main.ts `setPatches` does.
      tiles.clearBefore();
      tiles.setSheets(tiles.sheets, set);
    }
    if (rules) {
      const sheets = globe.sheets();
      globe.setSheets({ ...sheets, world: { ...sheets.world, ...rules } });
    }
    if (region) {
      const { lon, lat } = region.centre ?? globe.centreLonLat();
      region.centre = { lon, lat };
      const north = region.halfM / 111_320,
        east = north / Math.cos((lat * Math.PI) / 180),
        middle = lon + ((region.offsetM ?? 0) / region.halfM) * east;
      const polygon = [
        [middle - east, lat - north],
        [middle + east, lat - north],
        [middle + east, lat + north],
        [middle - east, lat + north],
      ];
      globe.setSheets({
        ...globe.sheets(),
        region: { name: 'Bench', polygon, sheet: region.sheet },
      });
    }
    syncMs.push(performance.now() - start);
  }
  return { made, syncMs };
}
