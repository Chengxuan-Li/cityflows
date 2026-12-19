import { useEffect, useRef } from 'react';
import { MenuItem } from './controls';
import { useAppStore } from './store';

type State = ReturnType<typeof useAppStore.getState>;

interface Step {
  title: string;
  text: () => string;
  /** The control the step is about: a ring marks it and the card's arrow points at it. */
  target: () => Element | null;
  /** Whether the viewer has done what the step shows since it appeared. */
  done: (state: State, start: State, clicked: Element | null) => boolean;
}

/** TASK-534: the tour's "seen" mark. The 8-step hints' key (`cityflows.hints`) is read, never
 *  written: a viewer who finished or skipped them does not get the tour either. */
const key = 'cityflows.tour';
const oldKey = 'cityflows.hints';

const visible = (selector: string) =>
  [...document.querySelectorAll(selector)].find(
    (element) =>
      element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden',
  ) ?? null;
const touch = () => matchMedia('(pointer: coarse)').matches;

/** TASK-534 (lead's defaults, owner-delegated): three short steps, the same on the public and the
 *  preview build, on a computer and on a phone. */
const steps: Step[] = [
  {
    title: 'Watch',
    text: () => 'The day runs from 07:00. Pause, change the speed, or step.',
    target: () => visible('.run-controls'),
    done: (_state, _start, clicked) => clicked?.closest('.run-controls') != null,
  },
  {
    title: 'Look around',
    text: () =>
      touch()
        ? 'Drag to move, pinch to zoom. Tap a car, bus, train or person to see where it is going and why it waits.'
        : 'Drag to move, scroll to zoom. Click a car, bus, train or person to see where it is going and why it waits.',
    target: () => visible('.runbar .segmented'),
    done: (state, start) =>
      (state.selection !== null && state.selection !== start.selection) ||
      state.viewMode !== start.viewMode,
  },
  {
    title: 'Panels',
    text: () =>
      'Look sets the style, light and weather; Show picks what is drawn; Data has the day’s counts.',
    target: () => visible('.panel-tabs'),
    done: (state) => state.panel !== null,
  },
];

// Storage can throw in private windows or when blocked; the tour then simply shows again.
function read(name: string) {
  try {
    return localStorage.getItem(name);
  } catch {
    return null;
  }
}

function write(value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    return;
  }
}

/** The step on load: `?hints` opens the tour, a first visit gets it, anyone else does not. Test
 *  builds start without it so scenarios see the map unobstructed; `?hints`, Help › Show the tour
 *  or `window.cityflows.resetTour()` opens it. */
function initialStep() {
  if (new URLSearchParams(location.search).has('hints')) return 0;
  if (read(key) === 'done' || read(oldKey) === 'done') return null;
  return import.meta.env.MODE === 'test' ? null : 0;
}

/** Puts the card under its control, or over it where there is no room below (a phone's run
 *  controls and tab bar sit at the foot of the screen), and the ring around the control. */
function place(card: HTMLElement, ring: HTMLElement, target: Element) {
  const rect = target.getBoundingClientRect();
  const { width, height } = card.getBoundingClientRect();
  // Clear of the ring, which stands 3 px off the control.
  const gap = 12;
  const inset = 12;
  const below = rect.bottom + gap + height <= innerHeight - inset;
  const left = Math.max(
    inset,
    Math.min(rect.left + (rect.width - width) / 2, innerWidth - inset - width),
  );
  const top = below ? rect.bottom + gap : rect.top - gap - height;
  card.style.left = `${left}px`;
  card.style.top = `${Math.max(inset, top)}px`;
  card.dataset.side = below ? 'below' : 'above';
  card.style.setProperty('--arrow', `${rect.left + rect.width / 2 - left}px`);
  ring.hidden = false;
  ring.style.left = `${rect.left - 3}px`;
  ring.style.top = `${rect.top - 3}px`;
  ring.style.width = `${rect.width + 6}px`;
  ring.style.height = `${rect.height + 6}px`;
}

function go(next: number | null) {
  const finished = next === null || next >= steps.length;
  if (finished) write('done');
  useAppStore.setState({ tourStep: finished ? null : next });
}

/** Help › Show the tour. */
export function ShowTourItem() {
  const step = useAppStore((state) => state.tourStep);
  // While the tour shows, there is nothing to reopen.
  if (step !== null) return null;
  return <MenuItem icon="help" label="Show the tour" onClick={() => go(0)} />;
}

/** TASK-534: the first visit's tour, a card beside the control each step is about. It waits for
 *  the city to open (never over the loading screen) and hides while its control is off screen
 *  (a phone's run controls under a sheet). Doing what a step shows moves on to the next. */
export function Tour() {
  const step = useAppStore((state) => state.tourStep);
  const card = useRef<HTMLElement>(null);
  const ring = useRef<HTMLDivElement>(null);

  useEffect(() => {
    useAppStore.setState({ tourStep: initialStep() });
    if (window.cityflows) window.cityflows.resetTour = () => go(0);
  }, []);

  useEffect(() => {
    if (step === null) return;
    const current = steps[step]!;
    let start: State | null = null;
    let clicked: Element | null = null;
    let frame = 0;
    const click = (event: MouseEvent) => {
      clicked = event.target as Element;
    };
    // Controls move as sheets open and the window resizes, so the card follows them each frame.
    // The loop stops when the step is done; the next step's effect starts its own.
    const follow = () => {
      const state = useAppStore.getState();
      const target = state.session && !state.opening ? current.target() : null;
      card.current!.hidden = !target;
      if (!target) ring.current!.hidden = true;
      else {
        start ??= state;
        if (current.done(state, start, clicked)) return go(step + 1);
        place(card.current!, ring.current!, target);
      }
      frame = requestAnimationFrame(follow);
    };
    document.addEventListener('click', click, true);
    follow();
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('click', click, true);
    };
  }, [step]);

  if (step === null) return null;
  const { title, text } = steps[step]!;
  const last = step === steps.length - 1;
  return (
    <>
      <div ref={ring} className="tour-ring" aria-hidden="true" hidden />
      <section ref={card} className="tour" aria-label="Tour" aria-live="polite" hidden>
        <h2 className="ui-label">
          <span>
            {step + 1} / {steps.length}
          </span>{' '}
          {title}
        </h2>
        <p>{text()}</p>
        <div className="tour-actions">
          {!last && <button onClick={() => go(null)}>Skip</button>}
          <button className="primary" onClick={() => go(step + 1)}>
            {last ? 'Done' : 'Next'}
          </button>
        </div>
      </section>
    </>
  );
}
