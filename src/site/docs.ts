// TASK-530: the docs page: the light/dark switch, and the contents mark the section being read.
import { themeSwitch } from './theme';

themeSwitch();

const links = [...document.querySelectorAll<HTMLAnchorElement>('.toc > ol > li > a')];
const sections = links.map((link) => document.querySelector(link.hash)!);
const mark = () => {
  const line = innerHeight / 3;
  let current = 0;
  sections.forEach((section, index) => {
    if (section.getBoundingClientRect().top <= line) current = index;
  });
  // The last sections are short: at the end of the page, the last one is being read.
  if (innerHeight + scrollY >= document.documentElement.scrollHeight - 2)
    current = links.length - 1;
  links.forEach((link, index) => link.setAttribute('aria-current', String(index === current)));
};
addEventListener('scroll', mark, { passive: true });
mark();
