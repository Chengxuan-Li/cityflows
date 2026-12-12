/** Browser storage of a viewer who keeps the Standard style. A viewer with nothing stored starts in
 * the model city (TASK-525); the specs and review tools written for Standard open with this. It
 * uses the key from before TASK-341, so what a test stores under `cityflows.visual` still wins. */
export const standardLook = (...urls: string[]) => ({
  cookies: [],
  origins: urls.map((url) => ({
    origin: new URL(url).origin,
    localStorage: [{ name: 'cityflows.lighting', value: '{}' }],
  })),
});
