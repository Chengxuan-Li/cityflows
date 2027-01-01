/** The bar over the town in the app's scene: the app's own look (src/ui/app.css), without its tools. */
import { copied } from '../page/copy';
import type { Page } from './look-panel';

export interface BarParts {
  /** The address as it is now, whole. */
  link(): string;
  /** Flies back to the whole globe. */
  toGlobe(): void;
  /** Opens the same place where its rules are changed. */
  toEditor(): void;
  /** The place the light is for. */
  at(): { lon: number; lat: number };
  /** Only the plain town comes here, no full piece. */
  weak(): boolean;
}

/** "Link copied" stands this long, ms. */
const COPIED_MS = 2000;

/** Words for a wide window, and fewer where the bar is short of room (scene.css shows one of them). */
const words = (long: string, short: string) =>
  Object.entries({ long, short }).map(([className, textContent]) =>
    Object.assign(document.createElement('span'), { className, textContent }),
  );

export function wireBar({ link, toGlobe, toEditor, at, weak }: BarParts) {
  const bar = document.querySelector('.bar')!;
  const button = (text: (string | Node)[], onClick: () => void, className = '') => {
    const made = document.createElement('button');
    Object.assign(made, { type: 'button', className: `tool ${className}` });
    made.append(...text);
    made.addEventListener('click', onClick);
    return made;
  };
  const tools = document.createElement('div');
  tools.className = 'tools';
  let saying: ReturnType<typeof setTimeout> | undefined;
  const copy = button(['Copy link'], () => {
    void copied(link()).then((done) => {
      copy.textContent = done ? 'Link copied' : 'Copy it from the address bar';
      clearTimeout(saying);
      saying = setTimeout(() => (copy.textContent = 'Copy link'), COPIED_MS);
    });
  });
  // The app's own panel, loaded as it is first asked for: its Look page, for the light, the weather and the
  // quality, and its Show page, for what is drawn. The button of the page that is open closes it.
  const panel = document.createElement('div');
  panel.className = 'look';
  panel.hidden = true;
  let mounted: ReturnType<(typeof import('./look'))['mountLook']> | undefined;
  let shown: Page | undefined;
  const pageButton = (page: Page, text: string) => {
    const made = button([text], () => void open(shown === page ? undefined : page));
    made.setAttribute('aria-expanded', 'false');
    return made;
  };
  const pages = { look: pageButton('look', 'Look'), show: pageButton('show', 'Show') };
  const open = async (page: Page | undefined) => {
    if (page) {
      mounted ??= (await import('./look')).mountLook(panel);
      mounted.show({ page, origin: at(), pieces: !weak(), onClose: () => void open(undefined) });
      document.querySelector<HTMLButtonElement>('.fix-close')?.click();
    } else if (shown && panel.contains(document.activeElement)) pages[shown].focus();
    shown = page;
    panel.hidden = !page;
    for (const [name, made] of Object.entries(pages))
      made.setAttribute('aria-expanded', String(name === page));
  };
  panel.addEventListener('keydown', ({ key }) => {
    if (key === 'Escape') void open(undefined);
  });
  document.body.append(panel);
  tools.append(
    button(words('Back to the globe', 'Globe'), toGlobe),
    copy,
    pages.look,
    pages.show,
    // The dialog is the rules panel's own; the panel itself is not shown here.
    button(
      words('Fix this place with your agent', 'Fix with agent'),
      () => {
        void open(undefined);
        document.querySelector<HTMLButtonElement>('.invite-fix')?.click();
      },
      'primary',
    ),
    // Where the editor has the way here (../page/switch-view.ts).
    button(words('Edit rules', 'Rules'), toEditor, 'edit'),
  );
  bar.append(tools);

  const news = document.createElement('p');
  news.className = 'scene-news';
  news.setAttribute('role', 'status');
  document.querySelector('.ask')!.append(news);

  // As the app says that a city opens (src/ui/loading-screen.css, the caption).
  const loading = document.createElement('p');
  loading.className = 'scene-loading';
  loading.setAttribute('role', 'status');
  document.body.append(loading);
  return {
    say: (text: string) => (news.textContent = text),
    /** A look that is on its way, by its name; none, that it is there. */
    prepare(what?: string) {
      const part = (tag: string, textContent: string) =>
        Object.assign(document.createElement(tag), { textContent });
      loading.replaceChildren(
        ...(what
          ? [
              part('strong', what),
              part('span', 'The first time takes a few seconds'),
              part('em', 'Loading'),
            ]
          : []),
      );
    },
    remove() {
      tools.remove();
      panel.remove();
      mounted?.remove();
      news.remove();
      loading.remove();
    },
  };
}
