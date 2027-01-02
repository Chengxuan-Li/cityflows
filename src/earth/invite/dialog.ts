/** The two invitations at the foot of the rules panel, and the dialog of the first: copy a prompt,
 * paste the agent's answer, see it, propose it. main.ts gives it the page's parts. */
import './invite.css';
import type { Rules } from '../contract';
import type { Place } from '../page/address';
import { AWAY_KM, awayKm } from '../page/arrival';
import { copied } from '../page/copy';
import { nameToTell, placeToTell, withCodes } from '../page/place-words';
import type { Whose } from '../page/whose';
import { agentPrompt, type Mapped } from '../rules';
import { readAnswer } from './answer';
import { creditLine } from './credit';
import { RULES_OFFER, rulesIssue } from './issue';

/** What it needs of the page's rules (page/rules-wire.ts). */
export interface PageRules {
  /** The rules on screen. */
  shown(): Rules | undefined;
  /** Whose they are, by where they came from. */
  told(): { whose: Whose; fromAgent?: boolean } | undefined;
  /** What they were made from, for a proposal of them. */
  basis(): string | undefined;
  /** Sets an agent's answer as the panel does; `edited`: they are those on screen with an edit made to
   * them; else a whole set, made from `basis`. */
  apply(rules: Rules, edited?: boolean, basis?: string): void;
  /** Takes the last change back. */
  undo(): void;
  /** How many buildings in view have what mapped. */
  mappedInView(): Mapped;
  /** The buildings in view that the last change drew otherwise. */
  counted(): { changed: number; counting: boolean; atLeast?: true } | undefined;
  /** What the address holds of them: nothing while they are the place's own. */
  inAddress(): string | undefined;
}

interface Parts {
  /** The rules panel: the invitations stand at its foot. */
  panel: HTMLElement;
  rules: PageRules;
  /** The place, if one was chosen by name. */
  place(): Place | undefined;
  /** The country and subdivision the page found for the view, named or not. */
  codes(): Pick<Place, 'country' | 'subdivision'> | undefined;
  /** The middle of the view. */
  at(): { lon: number; lat: number };
  /** The address as it would be now, whole. */
  link(): string;
}

/** While the dialog is open it looks this often at the count, the rules and the place, ms. */
const LOOK_MS = 300;
/** The most reasons shown for a refusal. */
const REASONS = 6;

const foot = `
  <button type="button" class="invite-fix" aria-haspopup="dialog">Fix this place with your agent</button>
  <a class="invite-bring" href="./earth-bring.html">Bring your reconstruction</a>`;

const markup = `
  <header>
    <h2 id="fix-title">Fix this place with your agent</h2>
    <button type="button" class="fix-close" aria-label="Close">×</button>
  </header>
  <ol>
    <li class="fix-ask">
      <h3><label for="fix-prompt">Copy this prompt to your AI agent</label></h3>
      <textarea id="fix-prompt" class="fix-prompt" readonly rows="6"></textarea>
      <button type="button" class="fix-copy">Copy the prompt</button>
    </li>
    <li class="fix-answer">
      <h3><label for="fix-paste">Paste what it answers</label></h3>
      <textarea id="fix-paste" class="fix-paste" rows="4" spellcheck="false" autocomplete="off"
        aria-describedby="fix-refusal"></textarea>
      <button type="button" class="fix-read">Show it on the map</button>
      <div id="fix-refusal" class="fix-refusal" role="alert"></div>
    </li>
    <li class="fix-result">
      <h3>See it, then propose it</h3>
      <div class="fix-done" hidden>
        <p class="fix-name"></p>
        <p class="fix-count" role="status"></p>
        <div class="fix-long" hidden>
          <label for="fix-body">These rules are too long for a link. Copy this text, then paste it into the issue.</label>
          <textarea id="fix-body" class="fix-body" readonly rows="3"></textarea>
          <button type="button" class="fix-copy-body">Copy the text</button>
        </div>
        <a class="fix-propose" target="_blank" rel="noopener noreferrer"></a>
        <p class="fix-note">It opens a filled-in issue on GitHub, where you need an account. Nothing is posted until you submit it there. The issue says: “${RULES_OFFER}”</p>
        <div class="fix-last">
          <button type="button" class="fix-undo">Undo</button>
          <button type="button" class="fix-again">Paste another answer</button>
        </div>
      </div>
    </li>
  </ol>`;

/** Puts the text on the clipboard; where that is not allowed, marks it for the visitor to copy. */
export async function copy(
  box: Pick<HTMLTextAreaElement, 'value' | 'select'>,
  button: Pick<HTMLButtonElement, 'textContent' | 'disabled'>,
) {
  const said = button.textContent;
  const done = await copied(box.value);
  if (!done) box.select();
  button.textContent = done ? 'Copied' : 'Marked: copy it with your keyboard';
  button.disabled = true;
  setTimeout(() => {
    button.textContent = said;
    button.disabled = false;
  }, 2500);
}

export function wireInvitations({ panel, rules, place, codes, at, link }: Parts) {
  const invitations = document.createElement('div');
  invitations.className = 'invites';
  invitations.innerHTML = foot;
  panel.append(invitations);
  const opener = invitations.querySelector<HTMLButtonElement>('.invite-fix')!;

  const dialog = document.createElement('dialog');
  dialog.className = 'fix';
  dialog.setAttribute('aria-labelledby', 'fix-title');
  dialog.innerHTML = markup;
  document.body.append(dialog);
  const part = <T extends HTMLElement>(name: string) => dialog.querySelector<T>(`.fix-${name}`)!;
  const prompt = part<HTMLTextAreaElement>('prompt');
  const paste = part<HTMLTextAreaElement>('paste');
  const body = part<HTMLTextAreaElement>('body');

  /** The name of the place the dialog was opened for, and where the view was. */
  let opened: { name?: string; at: { lon: number; lat: number } } | undefined;
  const isElsewhere = () =>
    opened?.name !== place()?.name || (!!opened && awayKm(opened.at, at()) > AWAY_KM);
  /** What the rules in the prompt were made from: an answer to it does not say. */
  let basis: string | undefined;
  /** The last thing pasted was an answer: its proposal shows whenever an agent's rules are on screen. */
  let answered = false;
  /** The names of the types of buildings at a place; the library comes when the dialog first opens. */
  let typesAt: typeof import('../types/here').typeNamesAt | undefined;
  /** The rules that the prompt tells of. */
  let asked: Rules | undefined;
  let looking: ReturnType<typeof setInterval> | undefined;

  function setDone(done: boolean) {
    part('done').hidden = !done;
    dialog.toggleAttribute('data-done', done);
  }

  /** The prompt for the rules on screen: an edit in the answer is made to those. */
  function ask(now: Rules) {
    asked = now;
    // Over an answer, the prompt still goes back to what that was made from.
    basis = rules.basis();
    prompt.value = agentPrompt(placeToTell(withCodes(place(), codes()), at()), now, {
      link: link(),
      mapped: rules.mappedInView(),
      types: now.types === 'none' ? undefined : typesAt?.(at()),
    });
  }

  function open() {
    const now = rules.shown();
    if (!now) return;
    answered = false;
    opened = { name: place()?.name, at: at() };
    ask(now);
    if (!typesAt)
      void import('../types/here').then(({ typeNamesAt }) => {
        typesAt = typeNamesAt;
        if (asked) ask(asked);
      });
    paste.value = '';
    part('refusal').replaceChildren();
    setDone(false);
    // Not modal: the town stays in reach beside it.
    if (!dialog.open) dialog.show();
    prompt.scrollTop = 0;
    look();
    clearInterval(looking);
    looking = setInterval(look, LOOK_MS);
  }

  function read() {
    const now = rules.shown();
    if (!now) return;
    answered = false;
    const answer = readAnswer(paste.value, now);
    part('refusal').replaceChildren();
    paste.ariaInvalid = `${!answer.ok}`;
    if (!answer.ok) {
      setDone(false);
      const reasons = answer.errors.slice(0, REASONS);
      const more = answer.errors.length - reasons.length;
      if (more) reasons.push(`And ${more} more.`);
      const list = document.createElement('ul');
      list.append(
        ...reasons.map((reason) =>
          Object.assign(document.createElement('li'), { textContent: reason }),
        ),
      );
      part('refusal').append('Not used. Nothing has changed.', list);
      return;
    }
    rules.apply(answer.rules, answer.edited, basis);
    if (!rules.inAddress()) {
      setDone(false);
      part('refusal').append('These are the rules this place has already.');
      return;
    }
    answered = true;
    look();
    part('result').scrollIntoView({ block: 'nearest' });
  }

  /** Follows the page: the count, rules changed further in the panel, another place. */
  function look() {
    if (isElsewhere()) return dialog.close();
    // On a phone it stands on the credits, not over them.
    const credits = document.querySelector<HTMLElement>('.credits')?.offsetHeight ?? 0;
    dialog.style.setProperty('--credits', `${credits}px`);
    const chosen = withCodes(place(), codes());
    const now = rules.shown();
    const told = rules.told();
    // Undone, redone or changed in the panel, they are others than the prompt says.
    if (now && now !== asked) ask(now);
    // Back at the rules before the answer, by a reset or undone, there is nothing to propose; with
    // the answer redone there is again.
    const proposes = answered && !!told?.fromAgent && !!now;
    setDone(proposes);
    if (!proposes) return;
    part('name').textContent = creditLine(told.whose);
    const count = rules.counted();
    const buildings = count?.changed === 1 ? 'building' : 'buildings';
    part('count').textContent = !count
      ? ''
      : count.counting
        ? 'Counting the buildings changed in view'
        : `${count.atLeast ? 'At least ' : ''}${count.changed.toLocaleString('en')} ${buildings} changed in view`;
    const issue = rulesIssue({
      ...{ place: chosen, at: at(), rules: now, link: link() },
      basis: rules.basis(),
    });
    const propose = part<HTMLAnchorElement>('propose');
    propose.href = issue.url;
    propose.textContent = `Propose these rules for ${nameToTell(chosen) ?? 'this place'}`;
    part('long').hidden = !issue.paste;
    if (body.value !== (issue.paste ?? '')) body.value = issue.paste ?? '';
  }

  opener.addEventListener('click', open);
  part('close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    clearInterval(looking);
    opener.focus();
  });
  dialog.addEventListener('keydown', ({ key }) => {
    if (key === 'Escape') dialog.close();
  });
  part('copy').addEventListener('click', () => void copy(prompt, part<HTMLButtonElement>('copy')));
  part('copy-body').addEventListener(
    'click',
    () => void copy(body, part<HTMLButtonElement>('copy-body')),
  );
  part('read').addEventListener('click', read);
  // The box holds the pasted text once the event is over.
  paste.addEventListener('paste', () => setTimeout(read));
  // The town is what shows that it is undone.
  part('undo').addEventListener('click', () => {
    rules.undo();
    dialog.close();
  });
  part('again').addEventListener('click', () => {
    answered = false;
    setDone(false);
    paste.value = '';
    paste.focus();
  });
}
