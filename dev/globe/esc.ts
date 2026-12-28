// Prototype (not for main): text of others in the page's HTML.

/** A text as HTML shows it, in an element or in an attribute's quotes. */
export const esc = (text: unknown) =>
  String(text).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
