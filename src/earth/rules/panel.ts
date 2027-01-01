import './panel.css';
import { roofOrder } from '../../render3d/building-look';
import type { RuleColour, RuleName, RuleRoof, Rules } from '../contract';
import { changedName } from './edit';
import { named } from './index';
import { limits } from './validate';

export interface RulesPanel {
  /** Shows other rules, which its reset button then goes back to. Does not call `onChange`. */
  set(rules: Rules): void;
  /** Takes the panel away. */
  remove(): void;
}

/** At most this often while a slider is dragged, ms; and once more when it is let go. */
const EVERY_MS = 200;

const shapeNames: Record<RuleRoof, string> = {
  ...{ flat: 'Flat', gabled: 'Gabled', hipped: 'Hipped', skillion: 'Lean-to' },
  ...{ 'half-hipped': 'Half-hipped', pyramidal: 'Pyramid', gambrel: 'Gambrel', mansard: 'Mansard' },
};
let panels = 0;
const usual: RuleRoof[] = ['flat', 'gabled', 'hipped'];
/** The slider's scale for heights: fine steps for houses, coarse ones for towers. */
const heights = [
  ...Array.from({ length: 17 }, (_, i) => 2 + i * 0.5),
  ...Array.from({ length: 20 }, (_, i) => 11 + i),
  ...Array.from({ length: 24 }, (_, i) => 35 + i * 5),
];
/** Houses stop here on their slider; a file, a link or an agent may say more (validate.ts `limits`). */
const HOUSE_M = 30;
const nearest = (heightM: number) =>
  heights.reduce((best, h, i) => {
    return Math.abs(h - heightM) < Math.abs(heights[best]! - heightM) ? i : best;
  }, 0);

function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  set: { [P in keyof HTMLElementTagNameMap[K]]?: HTMLElementTagNameMap[K][P] } = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  Object.assign(node, set);
  node.append(...children);
  return node;
}

/** Controls for the five rules, in `element`. `onChange` gets a new set of rules with its own
 * version at each change; the reset button goes back to the rules the panel was given. */
export function mountRulesPanel(
  element: HTMLElement,
  rules: Rules,
  onChange: (rules: Rules) => void,
): RulesPanel {
  let first = rules,
    now = rules,
    sent = rules.version,
    last = -Infinity;
  let waiting: ReturnType<typeof setTimeout> | undefined;
  const radios = `rule-roofs-${++panels}`;
  const panel = make('div', { className: 'rules-panel' });
  const reset = make('button', {
    ...{ type: 'button', className: 'rules-reset', textContent: 'Reset the rules' },
    onclick: () => {
      now = first;
      draw();
      tell(true);
    },
  });

  function tell(atOnce: boolean) {
    clearTimeout(waiting);
    waiting = undefined;
    const wait = last + EVERY_MS - performance.now();
    if (!atOnce && wait > 0) {
      waiting = setTimeout(() => tell(true), wait);
      return;
    }
    if (now.version === sent) return;
    [sent, last] = [now.version, performance.now()];
    onChange(now);
  }
  function change(values: Partial<Rules>, atOnce = false) {
    const next = named({ ...now, ...values });
    if (now.reasons) {
      // What was said for a value does not hold for the visitor's own.
      const kept = Object.entries(now.reasons) as [RuleName, object][];
      const still = kept.filter(([key]) => JSON.stringify(next[key]) === JSON.stringify(now[key]));
      next.reasons = Object.fromEntries(still);
    }
    // Back at the first values, it is the first set again, with its name and credit.
    now = next.version === first.version ? first : { ...next, name: changedName(first.name) };
    reset.disabled = now === first;
    tell(atOnce);
  }

  function slider(
    label: string,
    [min, max, step, value]: readonly [number, number, number, number],
    say: (value: number) => string,
    onInput: (value: number) => void,
  ) {
    const output = make('output', { textContent: say(value) });
    const input = make('input', { type: 'range' });
    Object.assign(input, { min: `${min}`, max: `${max}`, step: `${step}`, value: `${value}` });
    input.setAttribute('aria-valuetext', say(value));
    input.oninput = () => {
      onInput(input.valueAsNumber);
      write();
    };
    input.onchange = () => tell(true);
    const write = () => {
      output.textContent = say(input.valueAsNumber);
      input.setAttribute('aria-valuetext', output.textContent);
    };
    return { row: make('label', { className: 'rule-row' }, label, input, output), write };
  }

  const group = (title: string, ...children: Node[]) =>
    make('fieldset', {}, make('legend', { textContent: title }), ...children);
  const metres = (i: number) => `${heights[i]} m`;

  function heightRules() {
    const row = (label: string, key: 'defaultHeightM' | 'apartmentHeightM', mostM: number) => {
      const heightM = now[key] ?? now.defaultHeightM;
      const last = heights.indexOf(mostM);
      let moved = false;
      return slider(
        label,
        [0, last, 1, Math.min(last, nearest(heightM))],
        // A height beyond the slider's end is told as it is until the slider is moved.
        (i) => (!moved && heightM > mostM ? `${heightM} m` : metres(i)),
        (i) => {
          moved = true;
          change({
            // A set with one height for all gets its second when either is moved.
            apartmentHeightM: now.apartmentHeightM ?? now.defaultHeightM,
            [key]: heights[i]!,
          });
        },
      ).row;
    };
    return group(
      'Height',
      row('Houses', 'defaultHeightM', HOUSE_M),
      row('Blocks', 'apartmentHeightM', heights.at(-1)!),
    );
  }

  /** The houses' roofs and the blocks' share one group of sliders: these are shown in it. */
  let blocks = false;
  function roofRules() {
    const box = make('div');
    const choice = (label: string, value: boolean) => {
      const input = make('input', { type: 'radio', name: radios, checked: blocks === value });
      input.onchange = () => {
        blocks = value;
        box.replaceChildren(...shapeRows());
      };
      return make('label', {}, input, make('span', { textContent: label }));
    };
    const pick = make('div', { className: 'rule-switch' });
    pick.append(choice('Houses', false), choice('Blocks', true));
    box.append(...shapeRows());
    return group('Roof shapes', pick, box);
  }

  function shapeRows() {
    const key = blocks ? 'apartmentRoofShapes' : 'roofShapes';
    const shares = () => now[key] ?? now.roofShapes;
    const total = () => roofOrder.reduce((sum, shape) => sum + (shares()[shape] ?? 0), 0);
    // Shares count by their proportions only: the sliders hold them in hundredths of the first sum.
    const scale = 100 / (total() || 1);
    const note = make('p', { className: 'rule-note' });
    const writes: (() => void)[] = [];
    const rows = (shapes: readonly RuleRoof[]) =>
      shapes.map((shape) => {
        const share = () => (shares()[shape] ?? 0) / (total() || 1);
        const { row, write } = slider(
          shapeNames[shape],
          [0, 100, 1, Math.round((shares()[shape] ?? 0) * scale)],
          () => (total() ? `${Math.round(share() * 100)} %` : ''),
          (value) => {
            const moved = { ...shares(), [shape]: value / scale };
            if (!value) delete moved[shape];
            // As with the heights: one mix for all becomes two when either is moved.
            change({
              apartmentRoofShapes: now.apartmentRoofShapes ?? now.roofShapes,
              [key]: moved,
            });
            said();
          },
        );
        writes.push(write);
        return row;
      });
    const said = () => {
      writes.forEach((write) => write());
      note.textContent = total() ? '' : 'Mixed by the region, the size and the age.';
      note.hidden = !!total();
    };
    const other = roofOrder.filter((shape) => !usual.includes(shape));
    const shown = [...rows(usual), note];
    const more = make(
      'details',
      { open: other.some((shape) => shares()[shape]) },
      make('summary', { textContent: 'More shapes' }),
      ...rows(other),
    );
    said();
    return [...shown, more];
  }

  const pitchRule = () =>
    group(
      'Roof pitch',
      slider(
        'Slope',
        [0, limits.pitchDeg[1], 1, Math.round(now.roofPitchDeg)],
        (deg) => (deg ? `${deg}°` : 'Mixed'),
        (roofPitchDeg) => change({ roofPitchDeg }),
      ).row,
    );

  function colourRule(title: string, key: 'roofColours' | 'wallColours', start: string) {
    const box = make('div', { className: 'rule-colours' });
    const put = (list: RuleColour[], atOnce: boolean) =>
      // A colour chosen for roofs is for all of them.
      change(
        key === 'roofColours' ? { roofColours: list, flatRoofColours: undefined } : { [key]: list },
        atOnce,
      );
    const fill = () => {
      const list = now[key];
      const swatches = list.map(({ colour }, i) => {
        const input = make('input', { type: 'color', value: colour });
        input.setAttribute('aria-label', `${title} ${i + 1}`);
        input.oninput = () =>
          put(
            now[key].map((c, k) => (k === i ? { ...c, colour: input.value } : c)),
            false,
          );
        input.onchange = () => tell(true);
        return make('span', { className: 'rule-colour' }, input);
      });
      const button = (textContent: string, onclick: () => void) =>
        make('button', { type: 'button', textContent, onclick });
      const add = button(list.length ? 'Add' : 'Choose a colour', () => {
        put([...now[key], { colour: now[key].at(-1)?.colour ?? start, share: 1 }], true);
        fill();
        box.querySelector<HTMLInputElement>('.rule-colour:last-of-type input')?.focus();
      });
      const drop = button('Remove', () => {
        put(now[key].slice(0, -1), true);
        fill();
      });
      drop.setAttribute('aria-label', `Remove the last of the ${title.toLowerCase()}`);
      box.replaceChildren(
        ...swatches,
        ...(list.length < limits.colours ? [add] : []),
        ...(list.length ? [drop] : []),
        ...(list.length
          ? []
          : [make('p', { className: 'rule-note', textContent: 'Mixed by the region.' })]),
      );
    };
    fill();
    return group(title, box);
  }

  function draw() {
    reset.disabled = now === first;
    panel.replaceChildren(
      heightRules(),
      roofRules(),
      pitchRule(),
      colourRule('Roof colours', 'roofColours', '#a5492f'),
      colourRule('Wall colours', 'wallColours', '#e8e2d6'),
      reset,
    );
  }
  draw();
  element.append(panel);
  return {
    set(rules) {
      clearTimeout(waiting);
      first = now = rules;
      sent = rules.version;
      draw();
    },
    remove() {
      clearTimeout(waiting);
      panel.remove();
    },
  };
}
