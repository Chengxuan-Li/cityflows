// Prototype (not for main): the few parts of a page's tree that the panel needs (dev/globe/morph.ts), for
// tests in node: elements, text, attributes, and controls that keep what a person did to them, as a
// browser's do.

class FakeNode {
  parent?: FakeElement;
  nodeValue: string | null = null;
  readonly childNodes: FakeNode[] = [];
  constructor(readonly nodeName: string) {}
}

export class FakeElement extends FakeNode {
  readonly attributes: { name: string; value: string }[] = [];
  /** Set by hand, or by code; until then the attribute's. */
  private typed?: string;
  private ticked?: boolean;

  getAttribute(name: string) {
    return this.attributes.find((attribute) => attribute.name === name)?.value ?? null;
  }
  setAttribute(name: string, value: string) {
    const had = this.attributes.find((attribute) => attribute.name === name);
    if (had) had.value = value;
    else this.attributes.push({ name, value });
  }
  removeAttribute(name: string) {
    const at = this.attributes.findIndex((attribute) => attribute.name === name);
    if (at >= 0) this.attributes.splice(at, 1);
  }
  get value() {
    return this.typed ?? this.getAttribute('value') ?? '';
  }
  set value(value: string) {
    this.typed = value;
  }
  get checked() {
    return this.ticked ?? this.getAttribute('checked') !== null;
  }
  set checked(on: boolean) {
    this.ticked = on;
  }
  get dataset(): Record<string, string> {
    return Object.fromEntries(
      this.attributes
        .filter(({ name }) => name.startsWith('data-'))
        .map(({ name, value }) => [name.slice(5), value]),
    );
  }

  insertBefore(node: FakeNode, before: FakeNode | null) {
    node.parent?.removeChild(node);
    this.childNodes.splice(
      before ? this.childNodes.indexOf(before) : this.childNodes.length,
      0,
      node,
    );
    node.parent = this;
  }
  removeChild(node: FakeNode) {
    const at = this.childNodes.indexOf(node);
    if (at < 0) throw new Error(`no such child: ${node.nodeName}`);
    this.childNodes.splice(at, 1);
    node.parent = undefined;
  }

  get text(): string {
    return this.childNodes
      .map((node) => (node instanceof FakeElement ? node.text : node.nodeValue))
      .join('');
  }
  /** The elements in it of which `is` holds, in order. */
  all(is: (element: FakeElement) => boolean): FakeElement[] {
    return this.childNodes.flatMap((node) =>
      node instanceof FakeElement ? [...(is(node) ? [node] : []), ...node.all(is)] : [],
    );
  }
}

const alone = new Set(['input', 'br', 'link', 'meta']);

/** Reads HTML as the panel writes it: every element closed, attributes in double quotes. */
export function parseHtml(html: string): FakeElement {
  const root = new FakeElement('#fragment');
  const open = [root];
  const at = () => open.at(-1)!;
  for (const [all, end, name, attributes, text] of html.matchAll(
    /<(\/?)([a-z]\w*)((?:\s+[\w-]+(?:="[^"]*")?)*)\s*\/?>|([^<]+)/g,
  )) {
    if (text !== undefined) {
      const node = new FakeNode('#text');
      node.nodeValue = text;
      at().insertBefore(node, null);
    } else if (end) {
      const closed = open.pop()!;
      if (closed.nodeName !== name!.toUpperCase())
        throw new Error(`${all} closes ${closed.nodeName}`);
    } else {
      const element = new FakeElement(name!.toUpperCase());
      for (const [, key, value] of attributes!.matchAll(/([\w-]+)(?:="([^"]*)")?/g))
        element.setAttribute(key!, value ?? '');
      at().insertBefore(element, null);
      if (!alone.has(name!)) open.push(element);
    }
  }
  if (open.length > 1) throw new Error(`${at().nodeName} is not closed`);
  return root;
}
