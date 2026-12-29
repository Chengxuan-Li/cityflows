// Prototype (not for main): text of others in the page's HTML.

/** A text as HTML shows it, in an element or in an attribute's quotes. */
export const esc = (text: unknown) =>
  String(text).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

/** What an error says, without the stack that follows it: that names places in the page's own files. */
export const firstLine = (error: string) => error.split('\n')[0]!.trim();
