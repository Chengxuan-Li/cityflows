// Prototype (not for main): makes a part of the page what its new HTML says, and leaves alone all that says
// the same: a list that is open, a slider that is dragged and a number that is half typed stay as they are
// while the lines round them change.

const controls = new Set(['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA']);
const isElement = (node: Node): node is Element => 'getAttribute' in node;

/** What a node is known by from one HTML to the next: the controls in it, by their names, or its own
 * `data-section`. Text and what holds no control has none. */
function keyOf(node: Node): string {
  if (!isElement(node)) return '';
  const section = node.getAttribute('data-section');
  if (section !== null) return `#${section}`;
  if (!controls.has(node.nodeName))
    return [...node.childNodes].map(keyOf).filter(Boolean).join(' ');
  const isRadio = node.getAttribute('type') === 'radio';
  const names = [...node.attributes].filter(
    ({ name }) => name === 'name' || name.startsWith('data-') || (isRadio && name === 'value'),
  );
  return [node.nodeName, ...names.map(({ name, value }) => `${name}=${value}`)].join(',');
}

/** Sets an attribute, or takes it away. A control that was used goes by its properties, which its
 * attributes no longer reach. */
function put(element: Element, name: string, value: string | null) {
  if (value === null) element.removeAttribute(name);
  else element.setAttribute(name, value);
  if (name === 'checked') (element as HTMLInputElement).checked = value !== null;
  else if (name === 'selected') (element as HTMLOptionElement).selected = value !== null;
  else if (name === 'value' && element.nodeName === 'INPUT') {
    const input = element as HTMLInputElement;
    if (input.value !== (value ?? '')) input.value = value ?? '';
  }
}

function morphNode(live: Node, next: Node) {
  if (!isElement(live) || !isElement(next)) {
    if (live.nodeValue !== next.nodeValue) live.nodeValue = next.nodeValue;
    return;
  }
  for (const { name } of [...live.attributes])
    if (next.getAttribute(name) === null) put(live, name, null);
  for (const { name, value } of [...next.attributes])
    if (live.getAttribute(name) !== value) put(live, name, value);
  morph(live, next);
}

/** Makes the children of `live` those of `next`, which gives up what is new in it. */
export function morph(live: Node, next: Node) {
  const left = [...live.childNodes];
  for (const child of [...next.childNodes]) {
    const key = keyOf(child);
    const alike = (node: Node) => node.nodeName === child.nodeName && keyOf(node) === key;
    // What has no name stands where it stood; a control is looked for further on.
    const at = key ? left.findIndex(alike) : left[0] && alike(left[0]) ? 0 : -1;
    if (at < 0) live.insertBefore(child, left[0] ?? null);
    else {
      const passed = left.splice(0, at + 1);
      const found = passed.pop()!;
      for (const gone of passed) live.removeChild(gone);
      morphNode(found, child);
    }
  }
  for (const gone of left) live.removeChild(gone);
}
