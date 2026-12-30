/** The bar over the town in the app's scene: the app's own look (src/ui/app.css), without its tools. */
import { copied } from '../page/copy';

export interface BarParts {
  /** The address as it is now, whole. */
  link(): string;
  /** Flies back to the whole globe. */
  toGlobe(): void;
}

/** "Link copied" stands this long, ms. */
const COPIED_MS = 2000;

/** Words for a wide window, and fewer for a phone's (scene.css shows one of them). */
const words = (long: string, short: string) =>
  Object.entries({ long, short }).map(([className, textContent]) =>
    Object.assign(document.createElement('span'), { className, textContent }),
  );

export function wireBar({ link, toGlobe }: BarParts) {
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
  tools.append(
    button(words('Back to the globe', 'Back to globe'), toGlobe),
    copy,
    // The dialog is the rules panel's own; the panel itself is not shown here.
    button(
      words('Fix this place with your agent', 'Fix with your agent'),
      () => document.querySelector<HTMLButtonElement>('.invite-fix')?.click(),
      'primary',
    ),
  );
  bar.append(tools);

  const news = document.createElement('p');
  news.className = 'scene-news';
  news.setAttribute('role', 'status');
  document.querySelector('.ask')!.append(news);
  return {
    say: (text: string) => (news.textContent = text),
    remove() {
      tools.remove();
      news.remove();
    },
  };
}
