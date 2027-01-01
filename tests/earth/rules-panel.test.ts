import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Rules } from '../../src/earth/contract';
import { applyEdit, named, plain } from '../../src/earth/rules';
import { mountRulesPanel } from '../../src/earth/rules/panel';

vi.mock('../../src/earth/rules/panel.css', () => ({}));

/** As much of an element as the panel uses. */
class Node {
  [key: string]: unknown;
  children: (Node | string)[] = [];
  value = '';
  constructor(readonly tag: string) {}
  get valueAsNumber() {
    return Number(this.value);
  }
  append(...children: (Node | string)[]) {
    this.children.push(...children);
  }
  replaceChildren(...children: (Node | string)[]) {
    this.children = children;
  }
  setAttribute(key: string, value: string) {
    this[key] = value;
  }
  remove() {}
  all(): Node[] {
    return this.children.flatMap((c) => (typeof c === 'string' ? [] : [c, ...c.all()]));
  }
}

beforeEach(() => void vi.stubGlobal('document', { createElement: (tag: string) => new Node(tag) }));
afterEach(() => void vi.unstubAllGlobals());

/** The panel of `rules`: the slider with a label, what it says, and a way to drag it. */
function open(rules: Rules) {
  const root = new Node('div');
  const onChange = vi.fn<(rules: Rules) => void>();
  const { set } = mountRulesPanel(root as unknown as HTMLElement, rules, onChange);
  const row = (label: string) => {
    const [input, output] = root
      .all()
      .find((n) => n.children[0] === label)!
      .all() as [Node, Node];
    return {
      input,
      says: () => output.textContent,
      drag(to: string) {
        input.value = to;
        (input.oninput as () => void)();
        (input.onchange as () => void)();
      },
    };
  };
  return { row, set, last: () => onChange.mock.lastCall?.[0] };
}

it('houses stop at 30 m on the slider, blocks do not', () => {
  const { row, last } = open(plain);
  const houses = row('Houses');
  houses.drag(houses.input.max as string);
  expect([houses.says(), last()!.defaultHeightM]).toEqual(['30 m', 30]);
  const blocks = row('Blocks');
  blocks.drag(blocks.input.max as string);
  expect(blocks.says()).toBe('150 m');
});

it('shows a higher house of a file or an agent as it is, and leaves it', () => {
  const tall = named({ ...plain, defaultHeightM: 80 });
  const { row, last, set } = open(tall);
  expect(row('Houses').says()).toBe('80 m');
  row('Slope').drag('40');
  expect(last()).toMatchObject({ defaultHeightM: 80, roofPitchDeg: 40 });
  // So it does when it is set from outside, after a slider was moved.
  row('Houses').drag('3');
  set(named({ ...tall, defaultHeightM: 45 }));
  expect(row('Houses').says()).toBe('45 m');
});

it('drops what was said for a rule that the visitor moves, and keeps the rest', () => {
  const said = applyEdit(plain, {
    ...{ set: { roofPitchDeg: 38, defaultHeightM: 5, apartmentHeightM: 15 } },
    why: 'Steep slate roofs',
  });
  const { row, last } = open(said);
  row('Slope').drag('20');
  expect(Object.keys(last()!.reasons!)).toEqual(['defaultHeightM', 'apartmentHeightM']);
  row('Houses').drag('2');
  expect(Object.keys(last()!.reasons!)).toEqual(['apartmentHeightM']);
});
