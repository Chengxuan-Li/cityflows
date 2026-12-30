/** A visitor drops a glTF file on the page and sees it stand in the town. The file is read here, in
 * the browser, and goes nowhere. What it takes to read and draw it is loaded with the first file. */
import './drop.css';
import type { Map as GlMap } from 'maplibre-gl';
import { FIRST_NAMES } from '../page/map-style';
import type { Standing } from './standing';
import type { ModelLayer } from './layer';

/** Below this zoom there is no town to stand in. */
const MIN_ZOOM = 14;

const markup = `
  <header>
    <strong class="drop-name"></strong>
    <button type="button" class="drop-close" aria-label="Remove the model">×</button>
  </header>
  <p class="drop-said" role="status"></p>
  <div class="drop-fields" hidden>
    <label>East, m <input type="number" name="east" step="1" /></label>
    <label>North, m <input type="number" name="north" step="1" /></label>
    <label>Up, m <input type="number" name="up" step="0.5" /></label>
    <label>Turn, ° <input type="number" name="turn" step="5" /></label>
    <label>Size, × <input type="number" name="size" step="any" min="0.0001" max="10000" /></label>
    <button type="button" class="drop-here">Bring to the middle of the view</button>
  </div>`;

const start: Standing = { east: 0, north: 0, up: 0, turn: 0, size: 1 };
const metres = (n: number) => (n < 10 ? n.toFixed(1) : Math.round(n).toLocaleString('en'));

export function wireDrop(map: GlMap) {
  const box = document.createElement('section');
  box.className = 'drop';
  box.hidden = true;
  box.setAttribute('aria-label', 'Your model');
  box.innerHTML = markup;
  const hint = document.createElement('div');
  hint.className = 'drop-hint';
  hint.hidden = true;
  hint.textContent = 'Drop a glTF file to stand it in the middle of the view. It is not uploaded.';
  document.body.append(box, hint);
  const part = <T extends HTMLElement>(name: string) => box.querySelector<T>(`.drop-${name}`)!;
  const inputs = [...box.querySelectorAll('input')];

  let layer: ModelLayer | undefined;
  let standing = start;
  let extent = { x: 0, y: 0, z: 0 };
  let triangles = 0;
  /** The last file dropped: an earlier one that is read later is thrown away. */
  let turn = 0;

  const say = (text: string) => (part('said').textContent = text);
  function tell() {
    const [x, y, z] = [extent.x, extent.y, extent.z].map((n) => metres(n * standing.size));
    say(`${x} × ${z} m, ${y} m high. ${triangles.toLocaleString('en')} triangles. Not uploaded.`);
  }
  function write() {
    for (const input of inputs) input.value = `${standing[input.name as keyof Standing]}`;
  }
  function stand(next: Partial<Standing>) {
    standing = { ...standing, ...next };
    layer?.stand(standing);
    tell();
  }
  function here() {
    layer?.moveTo(map.getCenter());
    stand({ east: 0, north: 0 });
    write();
  }
  function remove() {
    turn++;
    layer?.clear();
    box.hidden = true;
  }

  async function show(file: File) {
    const mine = ++turn;
    layer?.clear();
    box.hidden = false;
    part('fields').hidden = true;
    part('name').textContent = file.name;
    if (map.getZoom() < MIN_ZOOM) return say('Go to a town first, then drop the file again.');
    say('Reading the file');
    try {
      const [{ readModel }, { ModelLayer }] = await Promise.all([
        import('./read'),
        import('./layer'),
      ]);
      const model = await readModel(file);
      if (mine !== turn) return;
      if (!layer) map.addLayer((layer = new ModelLayer()), FIRST_NAMES);
      ({ extent, triangles } = layer.show(model));
      standing = start;
      here();
      part('fields').hidden = false;
    } catch (error) {
      if (mine === turn) say(error instanceof Error ? error.message : 'The file cannot be read.');
    }
  }

  for (const input of inputs)
    input.addEventListener('input', () => {
      const value = input.valueAsNumber;
      if (Number.isFinite(value) && input.validity.valid) stand({ [input.name]: value });
    });
  part('here').addEventListener('click', here);
  part('close').addEventListener('click', remove);

  const withFile = (event: DragEvent) => event.dataTransfer?.types.includes('Files');
  window.addEventListener('dragover', (event) => {
    if (!withFile(event)) return;
    // Without this the browser would open the file in the page's place.
    event.preventDefault();
    hint.hidden = false;
  });
  window.addEventListener('dragleave', ({ relatedTarget }) => {
    if (!relatedTarget) hint.hidden = true;
  });
  window.addEventListener('drop', (event) => {
    if (!withFile(event)) return;
    event.preventDefault();
    hint.hidden = true;
    const file = event.dataTransfer!.files[0];
    if (file) void show(file);
  });
}
